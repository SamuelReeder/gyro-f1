import * as THREE from 'three';
import type { CarTelemetry } from '../sim/F1Physics';

export type ExtendedCameraMode = 'tcam' | 'cockpit' | 'nose' | 'chase';

/** Per-mode rig parameters. Every field is spring-blended on mode change. */
interface CameraPose {
  y: number; // mount height (m, car-local)
  z: number; // mount fore/aft (m, forward = -Z)
  pitch: number; // base pitch (rad)
  gScale: number; // G-force head-shift gain
  lookIn: number; // apex look-in yaw at full steer (rad)
  chassisFollow: number; // share of suspension dive/squat the camera rides with
  orbit: number; // 0 = bolted to the car, 1 = swings with the lagged chase yaw
}

const MOUNTS: Record<ExtendedCameraMode, CameraPose> = {
  tcam: { y: 1.46, z: 0.28, pitch: -0.165, gScale: 0.55, lookIn: 0.045, chassisFollow: 0.45, orbit: 0 },
  cockpit: { y: 0.84, z: -0.2, pitch: -0.055, gScale: 1, lookIn: 0.075, chassisFollow: 0.45, orbit: 0 },
  nose: { y: 0.56, z: -2.18, pitch: -0.04, gScale: 0.2, lookIn: 0.02, chassisFollow: 1, orbit: 0 },
  chase: { y: 1.95, z: 5.15, pitch: -0.14, gScale: 0.3, lookIn: 0.025, chassisFollow: 0, orbit: 1 },
};
const MODE_ORDER: ExtendedCameraMode[] = ['tcam', 'cockpit', 'nose', 'chase'];
const POSE_KEYS = Object.keys(MOUNTS.tcam) as Array<keyof CameraPose>;

const POSE_OMEGA = 36; // critically damped: ~99% settled after 180 ms
const CHASE_OMEGA = 9; // steady-state lag = 2 * yawRate / omega
const CHASE_MAX_LAG = 0.32; // rad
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
    dt: number
  ): void {
    const p = this.pose;
    const mount = MOUNTS[this.mode];
    for (const k of POSE_KEYS) stepSpring(p[k], mount[k], POSE_OMEGA, dt);

    this.updateChaseLag(t.yaw, dt);

    // G-force head shift + apex look-in
    const g = p.gScale.x;
    this.headX = damp(this.headX, clamp(-t.gLat * 0.011 * g, -0.04, 0.04), 12, dt);
    this.headY = damp(this.headY, clamp(t.kerbVibration * 0.012, -0.02, 0.02), 12, dt);
    this.headZ = damp(this.headZ, clamp(t.gLong * 0.008 * g, -0.035, 0.035), 12, dt);
    this.lookYaw = damp(this.lookYaw, -steerNorm * p.lookIn.x, 8, dt);

    // Impact jolt: quadratic-decay multi-frequency shake (no roll, so the horizon stays locked)
    this.impactShakeAge = Math.min(IMPACT_SHAKE_DUR, this.impactShakeAge + dt);
    const amp = this.shakeAmplitude();
    const st = this.impactShakeAge;
    const shakeX = amp * 0.055 * Math.sin(st * 83);
    const shakeY = amp * 0.04 * Math.sin(st * 97 + 1.3);
    const shakePitch = amp * 0.028 * Math.sin(st * 89 + 0.7);
    const shakeYaw = amp * 0.02 * Math.sin(st * 71 + 2.1);

    // The rig hangs off the untilted car root, so swing the mount with the chassis pitch;
    // otherwise the long nose/chase arms sink into the bodywork or road on gradients.
    const tilt = gradePitch + t.pitchVisualRad * p.chassisFollow.x;
    const sinT = Math.sin(tilt);
    const cosT = Math.cos(tilt);
    const y = p.y.x * cosT - p.z.x * sinT;
    const z = p.y.x * sinT + p.z.x * cosT;
    const orbit = this.chaseLag.x * p.orbit.x;

    this.cameraRig.position.set(
      z * Math.sin(orbit) + this.headX + shakeX,
      y + this.headY + shakeY,
      z * Math.cos(orbit) + this.headZ
    );

    this.camera.rotation.y = this.lookYaw + orbit + shakeYaw;
    this.camera.rotation.x = p.pitch.x + tilt + shakePitch;
    this.camera.rotation.z = horizonRollRad; // HORIZON LOCK: exact, never smoothed or shaken

    // +4.8 deg at 330 km/h, +2 deg more on ERS Overtake or DRS
    const boost =
      clamp((t.speedKmh - 130) / 200, 0, 1) * 4.8 + (t.ers.overtakeActive || t.drsActive ? 2 : 0);
    this.fovBoost = damp(this.fovBoost, boost, 8, dt);
    this.applyFov();
  }

  /** Spring the chase heading after the car's yaw, stored relative to the car. */
  private updateChaseLag(yaw: number, dt: number): void {
    const raw = yaw - (this.prevYaw ?? yaw);
    const dYaw = Math.atan2(Math.sin(raw), Math.cos(raw));
    this.prevYaw = yaw;

    const lag = this.chaseLag;
    if (Math.abs(dYaw) > YAW_TELEPORT) {
      lag.x = 0;
      lag.v = 0;
      return;
    }
    lag.x -= dYaw;
    stepSpring(lag, 0, CHASE_OMEGA, dt);
    lag.x = clamp(lag.x, -CHASE_MAX_LAG, CHASE_MAX_LAG);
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
