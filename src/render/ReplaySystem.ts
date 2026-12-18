import * as THREE from 'three';
import type { Circuit } from '../sim/Circuit';

/** One car snapshot. Same conventions as CarTelemetry: yaw 0 faces -Z, +Y up, angles in radians. */
export interface ReplayFrame {
  x: number;
  y: number;
  z: number;
  heading: number;
  pitch: number;
  roll: number;
  speed: number; // m/s
  steerAngle: number; // rad
  rpm: number;
  gear: number; // -1 = R, 0 = N, 1..8
  drsActive: boolean;
  ersActive: boolean;
  brakeLight: boolean;
}

// --- Ring buffer ---
const RECORD_HZ = 30;
const RECORD_DT = 1 / RECORD_HZ;
const CAPACITY = 450; // 15 s
const MIN_REPLAY_FRAMES = 30;
const MAX_RECORD_GAP = 0.25; // s: a longer gap is a discontinuity, not motion to interpolate
const TELEPORT_M = 8; // between adjacent samples (240 m/s at 30 Hz) = car reset
const PLAYBACK_SPEEDS = [1, 0.5, 0.25];

// --- TV cameras ---
const LEAD_MIN_M = 18;
const LEAD_MAX_M = 35;
const LEAD_FULL_SPEED = 75; // m/s at which the camera sits LEAD_MAX_M ahead
const CUT_BEHIND_M = 22;
const LOST_AHEAD_M = 20; // car this much further away than the shot began (spun / reversed)
const LATERAL_MIN_M = 7;
const LATERAL_MAX_M = 12;
const FOV_WIDE = 48;
const FOV_TIGHT = 24;
const TUNNEL_CAM_HEIGHT = 3.2; // below the Monaco tunnel arch (4.7 m at the springing)
const TUNNEL_CLEAR_NODES = 8;
const CORNER_CURVATURE = 0.003; // 1/m
const FOCUS_JUMP_M = 25; // car moved this far in one update: cut straight to a new camera
const NODE_WINDOW = 14;
const NODE_LOST_DIST_SQ = 4500;

/** Alternating crane / tower set-ups. All stay below the 6.25 m underside of the sponsor bridges. */
const CAMERA_SETUPS: ReadonlyArray<{ height: number; lateralMix: number }> = [
  { height: 4.6, lateralMix: 0.35 },
  { height: 5.9, lateralMix: 1 },
  { height: 4.2, lateralMix: 0 },
  { height: 5.4, lateralMix: 0.7 },
];

const { clamp, lerp, smoothstep } = THREE.MathUtils;

function createFrame(): ReplayFrame {
  return {
    x: 0,
    y: 0,
    z: 0,
    heading: 0,
    pitch: 0,
    roll: 0,
    speed: 0,
    steerAngle: 0,
    rpm: 0,
    gear: 0,
    drsActive: false,
    ersActive: false,
    brakeLight: false,
  };
}

function copyFrame(out: ReplayFrame, src: ReplayFrame): void {
  out.x = src.x;
  out.y = src.y;
  out.z = src.z;
  out.heading = src.heading;
  out.pitch = src.pitch;
  out.roll = src.roll;
  out.speed = src.speed;
  out.steerAngle = src.steerAngle;
  out.rpm = src.rpm;
  out.gear = src.gear;
  out.drsActive = src.drsActive;
  out.ersActive = src.ersActive;
  out.brakeLight = src.brakeLight;
}

/** Shortest-path angle interpolation. */
function lerpAngle(a: number, b: number, t: number): number {
  const d = b - a;
  return a + Math.atan2(Math.sin(d), Math.cos(d)) * t;
}

/** Interpolates a -> b into `out`; discrete fields (and car resets) switch at the midpoint. */
function lerpFrame(out: ReplayFrame, a: ReplayFrame, b: ReplayFrame, t: number): void {
  const nearest = t < 0.5 ? a : b;
  copyFrame(out, nearest);

  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const dz = b.z - a.z;
  if (dx * dx + dy * dy + dz * dz > TELEPORT_M * TELEPORT_M) return;

  out.x = a.x + dx * t;
  out.y = a.y + dy * t;
  out.z = a.z + dz * t;
  out.heading = lerpAngle(a.heading, b.heading, t);
  out.pitch = lerpAngle(a.pitch, b.pitch, t);
  out.roll = lerpAngle(a.roll, b.roll, t);
  out.speed = lerp(a.speed, b.speed, t);
  out.steerAngle = lerpAngle(a.steerAngle, b.steerAngle, t);
  out.rpm = lerp(a.rpm, b.rpm, t);
}

/**
 * 15-second instant replay with automatic trackside TV cameras.
 *
 * All storage is preallocated: record() and updatePlayback() never allocate.
 *
 * While a replay runs, the camera is detached from its car-mounted rig and placed in world space.
 * Its parent, local pose and FOV are restored when the replay ends, so don't run CameraDirector.update()
 * on frames where updatePlayback() returned a frame.
 */
export class ReplaySystem {
  private readonly frames: ReplayFrame[] = Array.from({ length: CAPACITY }, createFrame);
  private head = 0; // next write slot
  private count = 0;

  private readonly prevSample = createFrame();
  private readonly tickFrame = createFrame();
  private hasPrevSample = false;
  private sinceTick = 0;

  private active = false;
  private paused = false;
  private speedIndex = 0;
  private cursor = 0; // fractional frame index, 0 = oldest
  private readonly outFrame = createFrame();

  // Current TV camera
  private hasShot = false;
  private shotCount = 0;
  private shotSide: 1 | -1 = 1;
  private shotDist = 0; // camera position along the lap (m)
  private shotLead = LEAD_MAX_M;
  private readonly shotPos = new THREE.Vector3();
  private readonly focus = new THREE.Vector3();
  private carNode = -1;

  // Camera state to hand back after the replay
  private camera: THREE.PerspectiveCamera | null = null;
  private savedParent: THREE.Object3D | null = null;
  private readonly savedPosition = new THREE.Vector3();
  private readonly savedQuaternion = new THREE.Quaternion();
  private savedFov = 0;

  /**
   * Feed once per rendered frame while driving. Samples are resampled onto an exact 30 Hz grid so
   * playback stays smooth whatever the display rate.
   */
  public record(dt: number, sample: ReplayFrame): void {
    if (this.active || !(dt > 0)) return;

    if (!this.hasPrevSample || dt > MAX_RECORD_GAP) {
      this.push(sample);
      this.sinceTick = 0;
    } else {
      let tick = RECORD_DT - this.sinceTick; // time from the previous sample to the next grid point
      while (tick <= dt) {
        lerpFrame(this.tickFrame, this.prevSample, sample, tick / dt);
        this.push(this.tickFrame);
        tick += RECORD_DT;
      }
      this.sinceTick = dt - (tick - RECORD_DT);
    }
    copyFrame(this.prevSample, sample);
    this.hasPrevSample = true;
  }

  /** Drops all recorded frames (call when switching tracks). Ends any running replay. */
  public clear(): void {
    this.stopReplay();
    this.head = 0;
    this.count = 0;
    this.hasPrevSample = false;
  }

  /** Plays from the oldest buffered frame at 1x. Restarts if a replay is already running. */
  public startReplay(): boolean {
    if (this.count < MIN_REPLAY_FRAMES) return false;
    this.active = true;
    this.paused = false;
    this.speedIndex = 0;
    this.cursor = 0;
    this.hasShot = false;
    this.shotCount = 0;
    this.carNode = -1;
    return true;
  }

  /** Ends playback and returns the camera to the rig it was taken from. */
  public stopReplay(): void {
    if (!this.active) return;
    this.active = false;
    this.paused = false;
    this.hasPrevSample = false; // live driving resumes after a gap: don't interpolate across it
    this.releaseCamera();
  }

  public togglePause(): void {
    if (this.active) this.paused = !this.paused;
  }

  /** 1x -> 0.5x -> 0.25x -> 1x. Returns the new speed. */
  public cycleSpeed(): number {
    this.speedIndex = (this.speedIndex + 1) % PLAYBACK_SPEEDS.length;
    return this.getSpeed();
  }

  public isActive(): boolean {
    return this.active;
  }

  public isPaused(): boolean {
    return this.paused;
  }

  public getSpeed(): number {
    return PLAYBACK_SPEEDS[this.speedIndex];
  }

  /** Playback position, 0..1 (0 when no replay is running). */
  public getProgress(): number {
    return this.active ? this.cursor / (this.count - 1) : 0;
  }

  /**
   * Advances playback and frames the car with the current TV camera.
   * Returns the interpolated car state (a reused object: copy it to keep it), or null when no replay
   * is running. The replay stops itself on the update after its last frame has been shown.
   */
  public updatePlayback(dt: number, camera: THREE.PerspectiveCamera, circuit: Circuit): ReplayFrame | null {
    if (!this.active) return null;

    const last = this.count - 1;
    if (!this.paused && dt > 0) {
      if (this.cursor >= last) {
        this.stopReplay();
        return null;
      }
      this.cursor = Math.min(last, this.cursor + dt * RECORD_HZ * this.getSpeed());
    }

    const i = Math.min(Math.floor(this.cursor), last - 1);
    lerpFrame(this.outFrame, this.frameAt(i), this.frameAt(i + 1), this.cursor - i);

    this.takeCamera(camera);
    this.updateCamera(camera, circuit, this.outFrame);
    return this.outFrame;
  }

  // --- Ring buffer ---

  private push(sample: ReplayFrame): void {
    copyFrame(this.frames[this.head], sample);
    this.head = (this.head + 1) % CAPACITY;
    if (this.count < CAPACITY) this.count++;
  }

  /** i = 0 is the oldest buffered frame. */
  private frameAt(i: number): ReplayFrame {
    return this.frames[(this.head - this.count + i + CAPACITY) % CAPACITY];
  }

  // --- Camera ownership ---

  private takeCamera(camera: THREE.PerspectiveCamera): void {
    if (this.camera === camera) return;
    this.releaseCamera();
    this.camera = camera;
    this.savedParent = camera.parent;
    this.savedPosition.copy(camera.position);
    this.savedQuaternion.copy(camera.quaternion);
    this.savedFov = camera.fov;

    if (camera.parent) {
      let root: THREE.Object3D = camera.parent;
      while (root.parent) root = root.parent;
      root.add(camera);
    }
  }

  private releaseCamera(): void {
    const camera = this.camera;
    if (!camera) return;
    if (this.savedParent) this.savedParent.add(camera);
    camera.position.copy(this.savedPosition);
    camera.quaternion.copy(this.savedQuaternion);
    camera.fov = this.savedFov;
    camera.updateProjectionMatrix();
    this.camera = null;
    this.savedParent = null;
  }

  // --- TV direction ---

  private updateCamera(camera: THREE.PerspectiveCamera, circuit: Circuit, car: ReplayFrame): void {
    const jumpX = car.x - this.focus.x;
    const jumpZ = car.z - this.focus.z;
    if (jumpX * jumpX + jumpZ * jumpZ > FOCUS_JUMP_M * FOCUS_JUMP_M) {
      this.hasShot = false;
      this.carNode = -1;
    }
    this.focus.set(car.x, car.y + 0.5, car.z);

    this.carNode = this.findNode(circuit, car.x, car.z, this.carNode);
    const node = circuit.nodes[this.carNode];
    const carDist =
      node.dist + (car.x - node.pos.x) * node.tangent.x + (car.z - node.pos.z) * node.tangent.z;

    // Distance the car still has to cover to reach the camera (negative once it has gone past)
    let toCamera = this.hasShot ? this.lapDelta(circuit, this.shotDist - carDist) : 0;
    if (!this.hasShot || toCamera < -CUT_BEHIND_M || toCamera > this.shotLead + LOST_AHEAD_M) {
      this.cutToNextCamera(circuit, carDist, car.speed);
      toCamera = this.shotLead;
    }

    camera.position.copy(this.shotPos);
    camera.up.set(0, 1, 0);
    camera.lookAt(this.focus);

    // Zoom follows the car through the shot, so slow motion and pause need no special handling
    const through = (this.shotLead - toCamera) / (this.shotLead + CUT_BEHIND_M);
    camera.fov = lerp(FOV_WIDE, FOV_TIGHT, smoothstep(through, 0, 1));
    camera.updateProjectionMatrix();
  }

  private cutToNextCamera(circuit: Circuit, carDist: number, speed: number): void {
    const nodes = circuit.nodes;
    const n = nodes.length;
    const total = circuit.totalLength;

    this.shotLead = lerp(LEAD_MIN_M, LEAD_MAX_M, clamp(Math.abs(speed) / LEAD_FULL_SPEED, 0, 1));
    this.shotDist = (((carDist + this.shotLead) % total) + total) % total;

    // Nodes are evenly spaced along the lap; step to the exact segment containing the camera
    let i = Math.min(n - 1, Math.floor((this.shotDist / total) * n));
    while (i > 0 && nodes[i].dist > this.shotDist) i--;
    while (i < n - 1 && nodes[i + 1].dist <= this.shotDist) i++;
    const a = nodes[i];
    const b = nodes[(i + 1) % n];
    const segLen = (i === n - 1 ? total : b.dist) - a.dist;
    const t = clamp((this.shotDist - a.dist) / Math.max(0.01, segLen), 0, 1);

    // Outside of a bend the car sweeps toward the lens with a clear sight line; alternate on straights
    let curvature = 0;
    for (let k = this.carNode; ; k = (k + 1) % n) {
      if (Math.abs(nodes[k].curvature) > Math.abs(curvature)) curvature = nodes[k].curvature;
      if (k === i) break;
    }
    if (Math.abs(curvature) > CORNER_CURVATURE) this.shotSide = curvature > 0 ? -1 : 1;
    else this.shotSide = this.shotSide === 1 ? -1 : 1;

    let inTunnel = false;
    for (let k = -TUNNEL_CLEAR_NODES; k <= TUNNEL_CLEAR_NODES; k++) {
      if (nodes[(i + k + n) % n].isTunnel) inTunnel = true;
    }

    // Stand clear of the tarmac, but always on the track side of the barrier
    const setup = CAMERA_SETUPS[this.shotCount % CAMERA_SETUPS.length];
    const barrier =
      this.shotSide === 1
        ? Math.min(a.rightBarrierDist, b.rightBarrierDist)
        : Math.min(a.leftBarrierDist, b.leftBarrierDist);
    const maxLateral = Math.min(LATERAL_MAX_M, barrier - 0.8);
    const minLateral = Math.min(maxLateral, Math.max(LATERAL_MIN_M, circuit.halfWidth + 1.5));
    const lateral = this.shotSide * lerp(minLateral, maxLateral, setup.lateralMix);

    this.shotPos.lerpVectors(a.pos, b.pos, t);
    this.shotPos.x += lerp(a.right.x, b.right.x, t) * lateral;
    this.shotPos.z += lerp(a.right.z, b.right.z, t) * lateral;
    this.shotPos.y += inTunnel ? TUNNEL_CAM_HEIGHT : setup.height;

    this.hasShot = true;
    this.shotCount++;
  }

  /** Signed shortest distance along the closed lap. */
  private lapDelta(circuit: Circuit, d: number): number {
    const total = circuit.totalLength;
    return d - Math.round(d / total) * total;
  }

  /** Nearest track node, searched around `hint` first (Circuit.samplePoint allocates, so it isn't used here). */
  private findNode(circuit: Circuit, x: number, z: number, hint: number): number {
    const n = circuit.nodes.length;
    let best = 0;
    let bestSq = Infinity;
    if (hint >= 0 && hint < n) {
      for (let k = -NODE_WINDOW; k <= NODE_WINDOW; k++) {
        const i = (hint + k + n) % n;
        const p = circuit.nodes[i].pos;
        const dSq = (x - p.x) * (x - p.x) + (z - p.z) * (z - p.z);
        if (dSq < bestSq) {
          bestSq = dSq;
          best = i;
        }
      }
      if (bestSq <= NODE_LOST_DIST_SQ) return best;
      bestSq = Infinity;
    }
    for (let i = 0; i < n; i++) {
      const p = circuit.nodes[i].pos;
      const dSq = (x - p.x) * (x - p.x) + (z - p.z) * (z - p.z);
      if (dSq < bestSq) {
        bestSq = dSq;
        best = i;
      }
    }
    return best;
  }
}
