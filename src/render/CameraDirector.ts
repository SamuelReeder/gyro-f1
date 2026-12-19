import * as THREE from 'three';
import type { TrackNode } from '../sim/Circuit';
import type { CarTelemetry } from '../sim/F1Physics';

export type ExtendedCameraMode = 'tcam' | 'cockpit' | 'nose' | 'chase';

/** Per-mode rig parameters. Nearby mounts spring-blend on mode change. */
interface CameraPose {
  y: number; // mount height (m, car-local)
  z: number; // mount fore/aft (m, forward = -Z)
  pitch: number; // base pitch (rad)
  gScale: number; // G-force head-shift gain
  lookIn: number; // apex look-in yaw at full steer (rad)
  chassisFollow: number; // share of suspension dive/squat the camera rides with
}

const MOUNTS: Record<ExtendedCameraMode, CameraPose> = {
  tcam: { y: 1.46, z: 0.28, pitch: -0.165, gScale: 0.55, lookIn: 0.045, chassisFollow: 0.45 },
  cockpit: { y: 0.84, z: -0.2, pitch: -0.055, gScale: 1, lookIn: 0.075, chassisFollow: 0.45 },
  nose: { y: 0.56, z: -2.18, pitch: -0.04, gScale: 0.2, lookIn: 0.02, chassisFollow: 1 },
  chase: { y: 2.13, z: 5.55, pitch: -0.165, gScale: 0.3, lookIn: 0.062, chassisFollow: 0 },
};
const MODE_ORDER: ExtendedCameraMode[] = ['tcam', 'cockpit', 'nose', 'chase'];
const POSE_KEYS = Object.keys(MOUNTS.tcam) as Array<keyof CameraPose>;

const POSE_OMEGA = 36; // critically damped: ~99% settled after 180 ms
const CHASE_OMEGA = 12; // steady-state lag = 2 * yawRate / omega
const CHASE_MAX_LAG = 0.21; // rad
const YAW_TELEPORT = 0.5; // rad in one frame = car reset, not a real turn

const IMPACT_SHAKE_DUR = 0.35;

const { clamp, damp } = THREE.MathUtils;

interface Spring {
  x: number;
  v: number;
}

/** Exact critically damped spring step (stable for any dt). */
function stepSpring(s: Spring, target: number, omega: number, dt: number): void {
  const d = s.x - target;
  const k = (s.v + omega * d) * dt;
  const decay = Math.exp(-omega * dt);
  s.x = target + (d + k) * decay;
  s.v = (s.v - omega * k) * decay;
}

/** Drives the car-mounted camera rig: 4 F1 views, G-force sway, impact jolt, speed FOV, horizon lock. */
export class CameraDirector {
  public mode: ExtendedCameraMode = 'tcam';

  private readonly camera: THREE.PerspectiveCamera;
  private readonly cameraRig: THREE.Group;

  private readonly pose: Record<keyof CameraPose, Spring>;
  private readonly chaseLag: Spring = { x: 0, v: 0 }; // chase yaw relative to car yaw
  private prevYaw: number | null = null;
  private readonly wreckReveal: Spring = { x: 0, v: 0 };
  private revealSide = 0;
  private impactLateral = 0;
  private impactLongitudinal = 0;

  private headX = 0;
  private headY = 0;
  private headZ = 0;
  private lookYaw = 0;

  private impactShake = 0;
  private impactShakeAge = IMPACT_SHAKE_DUR;

  private baseFov: number;
  private fovBoost = 0;

  constructor(camera: THREE.PerspectiveCamera, cameraRig: THREE.Group) {
    this.camera = camera;
    this.cameraRig = cameraRig;
    this.baseFov = camera.fov;
    camera.rotation.order = 'YXZ';

    const m = MOUNTS[this.mode];
    this.pose = Object.fromEntries(
      POSE_KEYS.map((k) => [k, { x: m[k], v: 0 }])
    ) as Record<keyof CameraPose, Spring>;
    cameraRig.position.set(0, m.y, m.z);
    camera.rotation.x = m.pitch;
  }

  /** Viewport-derived vertical FOV; applied immediately, keeping the current speed boost. */
  public setBaseFov(fov: number): void {
    this.baseFov = fov;
    this.applyFov();
  }

  public setMode(mode: ExtendedCameraMode): void {
    // Cut over long distances instead of flying through the helmet,
    // engine cover and rear wing on the way to the next mount.
    const mount = MOUNTS[mode];
    if (Math.abs(mount.z - this.pose.z.x) > 1) {
      for (const k of POSE_KEYS) {
        this.pose[k].x = mount[k];
        this.pose[k].v = 0;
      }
    }
    this.mode = mode;
  }

  public cycleMode(): ExtendedCameraMode {
    this.setMode(MODE_ORDER[(MODE_ORDER.indexOf(this.mode) + 1) % MODE_ORDER.length]);
    return this.mode;
  }

  /** 'cockpit' hides the center Halo column and driver; every external view shows the full car. */
  public getCockpitVisibilityMode(): 'tcam' | 'cockpit' {
    return this.mode === 'cockpit' ? 'cockpit' : 'tcam';
  }

  public triggerImpactShake(severity: number): void {
    this.impactShake = Math.max(this.shakeAmplitude(), 0.3 + 0.7 * clamp(severity, 0, 1));
    this.impactShakeAge = 0;
  }

  public update(
    t: CarTelemetry,
    steerNorm: number,
    horizonRollRad: number,
    gradePitch: number,
    dt: number,
    node?: TrackNode
  ): void {
    const p = this.pose;
    const mount = MOUNTS[this.mode];
    for (const k of POSE_KEYS) stepSpring(p[k], mount[k], POSE_OMEGA, dt);

    const yawRate = this.updateChaseLag(t.yaw, dt);

    // G-force head shift + apex look-in
    const g = p.gScale.x;
    this.headX = damp(this.headX, clamp(-t.gLat * 0.011 * g, -0.04, 0.04), 12, dt);
    this.headY = damp(this.headY, clamp(t.kerbVibration * 0.012, -0.02, 0.02), 12, dt);
    this.headZ = damp(this.headZ, clamp(t.gLong * 0.008 * g, -0.035, 0.035), 12, dt);
    // Follow the actual change of heading through a bend. Small corrections
    // and opposite lock should not whip the driver's gaze across the track.
    const moving = THREE.MathUtils.smoothstep(t.speedKmh, 5, 55);
    const gaze = clamp(yawRate * 0.98 - steerNorm * 0.45, -1, 1);
    this.lookYaw = damp(this.lookYaw, gaze * p.lookIn.x * moving, 9, dt);

    // Impact jolt: quadratic-decay multi-frequency shake (no roll, so the horizon stays locked)
    if (this.impactShakeAge === 0) {
      const impact = t.damage.lastImpact;
      const sin = Math.sin(t.yaw);
      const cos = Math.cos(t.yaw);
      // Inertia sends the head opposite the incoming impulse, in car space.
      this.impactLateral = impact ? -impact.normalX * cos + impact.normalZ * sin : 0;
      this.impactLongitudinal = impact ? -impact.normalX * sin - impact.normalZ * cos : 0;
    }
    this.impactShakeAge = Math.min(IMPACT_SHAKE_DUR, this.impactShakeAge + dt);
    const amp = this.shakeAmplitude();
    const st = this.impactShakeAge;
    const kick = amp * Math.sin(st * 29) * g;
    const shakeX = kick * this.impactLateral * 0.065 + amp * 0.026 * Math.sin(st * 66);
    const shakeY = amp * 0.032 * Math.sin(st * 72 + 1.3);
    const shakeZ = kick * this.impactLongitudinal * 0.078;
    const shakePitch = amp * 0.017 * Math.sin(st * 69 + 0.7) + kick * this.impactLongitudinal * 0.024;
    const shakeYaw = amp * 0.012 * Math.sin(st * 60 + 2.1) - kick * this.impactLateral * 0.025;

    // Swing the mount with the chassis pitch on gradients.
    const tilt = gradePitch + t.pitchVisualRad * p.chassisFollow.x;
    const sinT = Math.sin(tilt);
    const cosT = Math.cos(tilt);
    const y = p.y.x * cosT - p.z.x * sinT;
    const z = p.y.x * sinT + p.z.x * cosT;
    if (!t.damage.terminalCrash && this.revealSide) {
      this.revealSide = 0;
      this.wreckReveal.x = this.wreckReveal.v = 0;
    }
    if (this.mode === 'chase') {
      this.frameChase(t, node, y, z, tilt, dt);
    } else {
      this.cameraRig.position.set(0, y, z);
      this.camera.rotation.y = this.lookYaw;
      this.camera.rotation.x = p.pitch.x + tilt;
    }
    this.cameraRig.position.x += this.headX + shakeX;
    this.cameraRig.position.y += this.headY + shakeY;
    this.cameraRig.position.z += this.headZ + shakeZ;
    this.camera.rotation.y += shakeYaw;
    this.camera.rotation.x += shakePitch;
    this.camera.rotation.z = horizonRollRad; // Exact, never smoothed or shaken.

    // Start widening through the lower gears. An ERS/DRS toggle on the
    // grid shouldn't move the horizon or change the apparent braking point.
    const pace = THREE.MathUtils.smoothstep(t.speedKmh, 42, 340);
    const boost = pace * (4.8 + (t.ers.overtakeActive || t.drsActive ? 1.7 : 0));
    this.fovBoost = damp(this.fovBoost, boost, 6, dt);
    this.applyFov();
  }

  private frameChase(t: CarTelemetry, node: TrackNode | undefined, y: number, z: number, tilt: number, dt: number): void {
    // Project the track's lateral axis into the car's (right, rear) frame.
    const { right, lateralOffset } = t.trackSample;
    const cos = Math.cos(t.yaw);
    const sin = Math.sin(t.yaw);
    const rx = right.x * cos - right.z * sin;
    const rz = right.x * sin + right.z * cos;
    const left = node ? -node.leftBarrierDist - lateralOffset + 0.55 : -Infinity;
    const rightEdge = node ? node.rightBarrierDist - lateralOffset - 0.55 : Infinity;

    // Let the crash play out in motion, then inspect the struck flank. Lock
    // in the side once so a sliding wreck cannot flip the shot back and forth.
    if (t.damage.terminalCrash && !this.revealSide && t.speedKmh < 22) {
      const zone = t.damage.lastImpact?.zone;
      const side = zone?.endsWith('left') ? -1 : 1;
      const lateral = z * (side * 0.84 * rx + 0.54 * rz);
      this.revealSide = lateral < left || lateral > rightEdge ? -side : side;
    }
    stepSpring(this.wreckReveal, this.revealSide ? 1 : 0, 3.6, dt);
    const reveal = this.wreckReveal.x;
    const orbit = THREE.MathUtils.lerp(this.chaseLag.x, this.revealSide, reveal);
    let armX = z * Math.sin(orbit);
    let armZ = z * Math.cos(orbit);

    // Slide the camera along the local barrier plane instead of letting it
    // disappear behind the fence when the car spins or backs into the wall.
    const lateral = armX * rx + armZ * rz;
    const correction = clamp(lateral, left, rightEdge) - lateral;
    armX += correction * rx;
    armZ += correction * rz;
    const obstruction = THREE.MathUtils.smoothstep(Math.abs(correction), 0, 2.5);
    const height = y + reveal * 0.48 + obstruction * 0.94;
    this.cameraRig.position.set(armX, height, armZ);
    const focus = Math.max(reveal, obstruction);
    const overhead = -Math.atan2(height - 0.46, Math.hypot(armX, armZ));
    this.camera.rotation.x = THREE.MathUtils.lerp(this.pose.pitch.x + tilt, overhead, focus);
    this.camera.rotation.y = Math.atan2(armX, armZ) + this.lookYaw * (1 - focus);
  }

  /** Spring the chase heading after the car's yaw, stored relative to the car. */
  private updateChaseLag(yaw: number, dt: number): number {
    const raw = yaw - (this.prevYaw ?? yaw);
    const dYaw = Math.atan2(Math.sin(raw), Math.cos(raw));
    this.prevYaw = yaw;

    const lag = this.chaseLag;
    if (Math.abs(dYaw) > YAW_TELEPORT) {
      lag.x = 0;
      lag.v = 0;
      return 0;
    }
    lag.x -= dYaw;
    stepSpring(lag, 0, CHASE_OMEGA, dt);
    lag.x = clamp(lag.x, -CHASE_MAX_LAG, CHASE_MAX_LAG);
    return dYaw / Math.max(dt, 0.001);
  }

  private shakeAmplitude(): number {
    const residual = 1 - this.impactShakeAge / IMPACT_SHAKE_DUR;
    return this.impactShake * residual * residual;
  }

  private applyFov(): void {
    const fov = this.baseFov + this.fovBoost;
    if (Math.abs(this.camera.fov - fov) < 0.01) return;
    this.camera.fov = fov;
    this.camera.updateProjectionMatrix();
  }
}
