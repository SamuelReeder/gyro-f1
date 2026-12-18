import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { Circuit, TrackNode } from './Circuit';

export interface AIDot {
  x: number;
  z: number;
  color: string;
}

export interface AIInteractionResult {
  /** 0..1 aerodynamic tow strength when drafting 3–35m directly behind a rival car */
  slipstream: number;
  /** Optional collision impulse if player car overlaps a rival AI car */
  collision: {
    /** World push-out that separates the player from the rival (m) */
    pushX: number;
    pushZ: number;
    /** Unit contact normal, pointing from the rival toward the player */
    normalX: number;
    normalZ: number;
    /** Closing speed along the normal (m/s); 0 when resting or already separating */
    relSpeedMs: number;
    hitWorldX: number;
    hitWorldY: number;
    hitWorldZ: number;
  } | null;
}

interface Livery {
  primary: string;
  secondary: string;
  accent: string;
  helmet: string;
}

interface AIDriver {
  livery: Livery;
  gridOffsetM: number;
  skill: number;
}

/** 5 rival 2026 cars: grid slot ahead of the player + pace scaling vs. Circuit.idealSpeedMs. */
const DRIVERS: AIDriver[] = [
  { livery: { primary: '#ff7a00', secondary: '#16181c', accent: '#2a8cff', helmet: '#ffd000' }, gridOffsetM: 25, skill: 0.9 },
  { livery: { primary: '#14234a', secondary: '#e10600', accent: '#facc15', helmet: '#f4f4f4' }, gridOffsetM: 55, skill: 0.86 },
  { livery: { primary: '#c8d2dc', secondary: '#00d2be', accent: '#16181c', helmet: '#e8eef4' }, gridOffsetM: 90, skill: 0.95 },
  { livery: { primary: '#00594f', secondary: '#16181c', accent: '#cedc00', helmet: '#cedc00' }, gridOffsetM: 135, skill: 0.84 },
  { livery: { primary: '#1e64e8', secondary: '#ff87bc', accent: '#f4f4f4', helmet: '#ff87bc' }, gridOffsetM: 185, skill: 0.97 },
];

const ACCEL_MAX = 14; // m/s²
const BRAKE_MAX = 38; // m/s²
const BRAKE_PLAN = 31; // planning decel (margin under BRAKE_MAX)
const LOOKAHEAD_M = 170;
const WHEELBASE = 3.6;
const FRONT_R = 0.33;
const REAR_R = 0.36;
const CAR_HALF_WIDTH = 0.95;
const CAR_LENGTH = 5.4;
const SIDE_CLEARANCE = 2.7; // lateral centre-to-centre spacing when passing/alongside
const OVERLAP_LAT = 2.2; // |Δlat| below which two cars are on a collision line
const LAUNCH_SPEED_MS = 1.5;
const MAX_DT = 0.1;
const HIT_HALF_WIDTH = 2.15 / 2; // player <-> AI contact envelope (wheel-to-wheel)
const HIT_HALF_LENGTH = 4.8 / 2;
const HIT_MAX_HEIGHT_DIFF = 2.5; // ignore cars on the other level of a flyover
const HIT_ENTRY_WINDOW = 0.05; // s: overlap deeper than this much closing travel did not start on that axis
const HIT_SLOP = 0.01; // m: touching is not overlapping (keeps a just-resolved contact from re-triggering on another axis)
const HIT_AI_DV = 0.6; // AI share of the closing speed (equal masses, restitution ~0.2)

type MatKey = 'primary' | 'secondary' | 'accent' | 'carbon' | 'helmet' | 'visor' | 'halo';

interface Part {
  geom: THREE.BufferGeometry;
  mat: MatKey;
}

interface CarState {
  driver: AIDriver;
  root: THREE.Group;
  steerPivots: THREE.Object3D[];
  spinners: THREE.Object3D[];
  ledMat: THREE.MeshBasicMaterial;
  s: number; // distance along circuit (m), [0, L)
  lat: number; // lateral offset (m, + right)
  latVel: number;
  v: number; // m/s
  accel: number; // last longitudinal accel (m/s²)
  nodeIdx: number;
  heading: number; // heading offset vs. track tangent (rad, + = right)
  steer: number;
  wheelAngle: number;
  blinkT: number;
  passSide: number; // committed overtaking side (-1 / +1), 0 = none
  x: number;
  z: number;
}

interface Obstacle {
  s: number;
  lat: number;
  v: number;
  self: CarState | null;
}

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

/**
 * AI Formula 1 traffic.
 *
 * Coordinates follow F1Physics / Circuit: +X right, +Y up, -Z forward, car yaw = 0 faces -Z,
 * yaw = Math.atan2(-tangent.x, -tangent.z), turning right decreases yaw.
 * Each car tracks arc-length `s` along `circuit.nodes` plus a lateral offset along `node.right`.
 */
export class AICarManager {
  public readonly group: THREE.Group;
  public enabled = true;

  private circuit: Circuit;
  private readonly cars: CarState[] = [];
  private readonly obstacles: Obstacle[] = [];
  private readonly dots: AIDot[] = [];
  private launched = false;
  private playerHint = -1;
  private readonly tmpTan = new THREE.Vector3();
  private readonly tmpRight = new THREE.Vector3();
  private readonly tmpPos = new THREE.Vector3();

  constructor(circuit: Circuit) {
    this.circuit = circuit;
    this.group = new THREE.Group();
    this.group.name = 'AICars';

    const shared = buildSharedGeometry();
    for (const driver of DRIVERS) {
      const car = buildCar(driver, shared);
      this.group.add(car.root);
      this.cars.push(car);
      this.dots.push({ x: 0, z: 0, color: driver.livery.primary });
      this.obstacles.push({ s: 0, lat: 0, v: 0, self: car });
    }
    this.obstacles.push({ s: 0, lat: 0, v: 0, self: null }); // player
    this.resetGrid();
  }

  public setCircuit(circuit: Circuit): void {
    this.circuit = circuit;
    this.playerHint = -1;
    this.resetGrid();
  }

  /** Places all cars on the staggered grid ahead of the player start (node 10), stationary until the player launches. */
  public resetGrid(): void {
    const c = this.circuit;
    const L = c.totalLength;
    const startS = c.nodes[10].dist;
    this.launched = false;
    for (const car of this.cars) {
      car.s = wrap(startS + car.driver.gridOffsetM, L);
      car.nodeIdx = this.findNode(car.s, -1);
      const nd = c.nodes[car.nodeIdx];
      // Alternate grid sides like a real F1 grid
      car.lat = clamp(nd.racingLineOffset + (this.cars.indexOf(car) % 2 === 0 ? -1.6 : 1.6), -c.halfWidth + 1.2, c.halfWidth - 1.2);
      car.latVel = 0;
      car.v = 0;
      car.accel = 0;
      car.heading = 0;
      car.steer = 0;
      car.passSide = 0;
      car.blinkT = 0;
      this.placeCar(car);
    }
  }

  public update(dt: number, playerX: number, playerZ: number, playerSpeedMs: number): AIDot[] {
    this.group.visible = this.enabled;
    if (!this.enabled) return [];
    dt = clamp(dt, 0, MAX_DT);
    if (dt <= 0) return this.collectDots();

    const c = this.circuit;
    const L = c.totalLength;

    // Player track position
    const ps = c.samplePoint(playerX, playerZ, this.playerHint);
    this.playerHint = ps.index;
    const player = this.obstacles[this.obstacles.length - 1];
    player.s = ps.progress * L;
    player.lat = ps.lateralOffset;
    player.v = Math.max(0, playerSpeedMs);

    if (!this.launched && player.v > LAUNCH_SPEED_MS) this.launched = true;

    for (let i = 0; i < this.cars.length; i++) {
      const car = this.cars[i];
      const ob = this.obstacles[i];
      ob.s = car.s;
      ob.lat = car.lat;
      ob.v = car.v;
    }

    for (const car of this.cars) {
      if (this.launched) this.stepCar(car, dt, L);
      this.placeCar(car);
      this.animateCar(car, dt);
    }

    return this.collectDots();
  }

  /**
   * Slipstream + car-to-car contact for the player. Call once per simulated frame after `update()`:
   * a contact also nudges the struck AI car (position, speed and lateral velocity).
   */
  public queryPlayerInteraction(
    playerX: number,
    playerY: number,
    playerZ: number,
    playerYaw: number,
    playerVx: number,
    playerVz: number
  ): AIInteractionResult {
    const result: AIInteractionResult = { slipstream: 0, collision: null };
    if (!this.enabled) return result;

    const { smoothstep } = THREE.MathUtils;
    const fX = -Math.sin(playerYaw);
    const fZ = -Math.cos(playerYaw);
    const rX = -fZ;
    const rZ = fX;
    let hitCar: CarState | null = null;
    let hitDepth = 0;

    for (const car of this.cars) {
      if (Math.abs(car.root.position.y - playerY) > HIT_MAX_HEIGHT_DIFF) continue;
      const dx = car.x - playerX;
      const dz = car.z - playerZ;
      const ahead = dx * fX + dz * fZ;
      const side = dx * rX + dz * rZ;
      const yaw = car.root.rotation.y;
      const aiFX = -Math.sin(yaw);
      const aiFZ = -Math.cos(yaw);
      const cosRel = fX * aiFX + fZ * aiFZ;

      // Tow: builds from 3 m, full at 8–16 m, gone by 36 m; none from cars facing the other way
      const tow =
        smoothstep(ahead, 3, 8) *
        (1 - smoothstep(ahead, 16, 36)) *
        (1 - smoothstep(Math.abs(side), 0.8, 2.4)) *
        Math.max(0, cosRel);
      result.slipstream = Math.max(result.slipstream, tow);

      if (Math.hypot(dx, dz) > 2 * Math.hypot(HIT_HALF_WIDTH, HIT_HALF_LENGTH)) continue;

      // Oriented-box overlap (separating axis test on both cars' forward/right axes)
      const trackYaw = yaw + car.heading;
      const tX = -Math.sin(trackYaw);
      const tZ = -Math.cos(trackYaw);
      const relVx = playerVx - (tX * car.v - tZ * car.latVel);
      const relVz = playerVz - (tZ * car.v + tX * car.latVel);
      const absCos = Math.abs(cosRel);
      const absSin = Math.abs(rX * aiFX + rZ * aiFZ);
      const projLength = HIT_HALF_LENGTH * absCos + HIT_HALF_WIDTH * absSin;
      const projWidth = HIT_HALF_WIDTH * absCos + HIT_HALF_LENGTH * absSin;
      let depth = Infinity;
      let entryT = Infinity;
      let nX = 0;
      let nZ = 0;
      let closing = 0;
      let separated = false;
      for (let i = 0; i < 4; i++) {
        let aX = i === 0 ? fX : i === 1 ? rX : i === 2 ? aiFX : -aiFZ;
        let aZ = i === 0 ? fZ : i === 1 ? rZ : i === 2 ? aiFZ : aiFX;
        const dist = dx * aX + dz * aZ;
        const overlap = (i % 2 === 0 ? HIT_HALF_LENGTH + projLength : HIT_HALF_WIDTH + projWidth) - Math.abs(dist);
        if (overlap <= HIT_SLOP) {
          separated = true;
          break;
        }
        if (dist > 0) {
          aX = -aX;
          aZ = -aZ;
        }
        // Prefer the axis the cars met on most recently, so a fast offset rear-end shunt is not
        // mistaken for a side rub; resting contacts fall back to the shallowest axis.
        const vClose = -(relVx * aX + relVz * aZ);
        let t = vClose > 0 ? overlap / vClose : Infinity;
        if (t > HIT_ENTRY_WINDOW) t = Infinity;
        if (t < entryT || (t === entryT && overlap < depth)) {
          entryT = t;
          depth = overlap;
          nX = aX;
          nZ = aZ;
          closing = Math.max(0, vClose);
        }
      }
      if (separated || depth <= hitDepth) continue;

      // Contact point: centre of the overlap region in the player's frame
      const hitF =
        (Math.max(-HIT_HALF_LENGTH, ahead - projLength) + Math.min(HIT_HALF_LENGTH, ahead + projLength)) * 0.5;
      const hitR = (Math.max(-HIT_HALF_WIDTH, side - projWidth) + Math.min(HIT_HALF_WIDTH, side + projWidth)) * 0.5;
      hitCar = car;
      hitDepth = depth;
      result.collision = {
        pushX: nX * depth,
        pushZ: nZ * depth,
        normalX: nX,
        normalZ: nZ,
        relSpeedMs: closing,
        hitWorldX: playerX + fX * hitF + rX * hitR,
        hitWorldY: playerY + 0.3,
        hitWorldZ: playerZ + fZ * hitF + rZ * hitR,
      };
    }

    const hit = result.collision;
    if (hitCar && hit) {
      // Rival gives way sideways by up to half the overlap and takes its share of the impulse
      const trackYaw = hitCar.root.rotation.y + hitCar.heading;
      const nFwd = -hit.normalX * Math.sin(trackYaw) - hit.normalZ * Math.cos(trackYaw);
      const nRight = hit.normalX * Math.cos(trackYaw) - hit.normalZ * Math.sin(trackYaw);
      const maxLat = this.circuit.halfWidth - CAR_HALF_WIDTH - 0.15;
      const latBefore = hitCar.lat;
      hitCar.lat = clamp(hitCar.lat - nRight * hitDepth * 0.5, -maxLat, maxLat);
      const playerPush = hitDepth + (hitCar.lat - latBefore) * nRight;
      hit.pushX = hit.normalX * playerPush;
      hit.pushZ = hit.normalZ * playerPush;
      hitCar.v = Math.max(0, hitCar.v - nFwd * hit.relSpeedMs * HIT_AI_DV);
      hitCar.latVel -= nRight * hit.relSpeedMs * HIT_AI_DV;
      this.placeCar(hitCar);
    }
    return result;
  }

  // ---------------------------------------------------------------------------------------------
  // AI driving
  // ---------------------------------------------------------------------------------------------

  private stepCar(car: CarState, dt: number, L: number): void {
    const c = this.circuit;
    const nodes = c.nodes;
    const n = nodes.length;
    const stepLen = L / n;
    const maxLat = c.halfWidth - CAR_HALF_WIDTH - 0.15;
    const skill = car.driver.skill;

    // --- Longitudinal target speed: local ideal + braking lookahead
    const idx = car.nodeIdx;
    const frac = (car.s - nodes[idx].dist) / stepLen;
    let target = nodes[idx].idealSpeedMs * skill;
    const k = Math.ceil(LOOKAHEAD_M / stepLen);
    let lookMin = Infinity;
    for (let j = 1; j <= k; j++) {
      const vj = nodes[(idx + j) % n].idealSpeedMs * skill;
      const d = Math.max(0, (j - frac) * stepLen);
      const vAllow = Math.sqrt(vj * vj + 2 * BRAKE_PLAN * d);
      if (vAllow < lookMin) lookMin = vAllow;
    }

    // --- Base lateral target: racing line slightly ahead
    let targetLat = nodes[(idx + 3) % n].racingLineOffset;
    let followCap = Infinity;
    let slip = 1;
    let primaryAhead: Obstacle | null = null;
    let primaryGap = Infinity;
    // Scan far enough ahead to stop or change line behind slow/stationary traffic
    const scanRange = Math.max(45, (car.v * car.v) / (2 * BRAKE_PLAN) + 25);

    for (const ob of this.obstacles) {
      if (ob.self === car) continue;
      const ds = wrapSigned(ob.s - car.s, L);
      if (ds < -CAR_LENGTH * 1.2 || ds > scanRange) continue;
      const dLat = ob.lat - car.lat;

      // Slipstream: tucked in behind a car on a straight
      if (ds > 6 && ds < 45 && Math.abs(dLat) < 1.6 && nodes[idx].brakeZoneIntensity < 0.05) {
        slip = Math.max(slip, 1 + 0.035 * (1 - ds / 45));
      }

      // Rear-end protection: follow while laterally overlapping a car ahead
      if (ds > 0 && Math.abs(dLat) < OVERLAP_LAT) {
        const cap = ob.v + (ds - CAR_LENGTH - 2) * 0.9;
        if (cap < followCap) followCap = cap;
        if (ds < primaryGap && (car.v > ob.v - 1 || ds < 14) && (ds < 45 || car.v > ob.v + 8)) {
          primaryGap = ds;
          primaryAhead = ob;
        }
      }
    }

    // Choose an overtaking / avoidance line around the closest car ahead on our line
    if (primaryAhead) {
      const ob = primaryAhead;
      let side = car.passSide;
      if (side === 0) {
        const rel = car.lat - ob.lat;
        if (Math.abs(rel) > 0.4) side = Math.sign(rel);
        else side = maxLat - ob.lat > ob.lat + maxLat ? 1 : -1; // more room
      }
      let cand = ob.lat + side * SIDE_CLEARANCE;
      if (Math.abs(cand) > maxLat) {
        const alt = ob.lat - side * SIDE_CLEARANCE;
        if (Math.abs(alt) <= maxLat && primaryGap > CAR_LENGTH) {
          side = -side;
          cand = alt;
        } else {
          cand = clamp(cand, -maxLat, maxLat);
        }
      }
      car.passSide = side;
      targetLat = cand;
    } else {
      car.passSide = 0;
    }

    // Keep side-by-side spacing with anything alongside (never swap across another car)
    for (const ob of this.obstacles) {
      if (ob.self === car) continue;
      const ds = wrapSigned(ob.s - car.s, L);
      if (Math.abs(ds) > CAR_LENGTH * 1.2) continue;
      const rel = car.lat - ob.lat;
      const side = Math.abs(rel) > 0.05 ? Math.sign(rel) : ob.self && this.cars.indexOf(ob.self) < this.cars.indexOf(car) ? 1 : -1;
      const minLat = ob.lat + side * SIDE_CLEARANCE;
      if (side > 0 ? targetLat < minLat : targetLat > minLat) targetLat = minLat;
    }
    targetLat = clamp(targetLat, -maxLat, maxLat);

    // --- Integrate speed
    target = Math.min(target * slip, lookMin * Math.max(1, slip * 0.995), Math.max(0, followCap));
    const vPrev = car.v;
    if (car.v < target) {
      const aero = 1 - 0.55 * (car.v / 95) * (car.v / 95);
      car.v = Math.min(target, car.v + ACCEL_MAX * Math.max(0.25, aero) * dt);
    } else {
      car.v = Math.max(target, car.v - BRAKE_MAX * dt);
    }
    car.accel = (car.v - vPrev) / dt;

    // --- Lateral: critically-damped spring toward target line
    const kLat = 3.2;
    const cLat = 2 * Math.sqrt(kLat);
    car.latVel += (kLat * (targetLat - car.lat) - cLat * car.latVel) * dt;
    const latVelMax = 2 + car.v * 0.06;
    car.latVel = clamp(car.latVel, -latVelMax, latVelMax);
    car.lat = clamp(car.lat + car.latVel * dt, -maxLat, maxLat);

    // Hard overlap resolution so cars never visually interpenetrate
    for (const ob of this.obstacles) {
      if (ob.self === car) continue;
      const ds = wrapSigned(ob.s - car.s, L);
      const dLat = car.lat - ob.lat;
      if (Math.abs(ds) < CAR_LENGTH && Math.abs(dLat) < CAR_HALF_WIDTH * 2.05) {
        const push = (CAR_HALF_WIDTH * 2.05 - Math.abs(dLat)) * Math.min(1, dt * 8);
        car.lat = clamp(car.lat + (dLat >= 0 ? push : -push), -maxLat, maxLat);
        if (ds > 0 && car.v > ob.v) car.v = Math.max(ob.v * 0.98, car.v - BRAKE_MAX * dt);
      }
    }

    // --- Advance along track
    const prevHeading = car.heading;
    car.heading = Math.atan2(car.latVel, Math.max(car.v, 4));
    car.s = wrap(car.s + car.v * dt, L);
    car.nodeIdx = this.findNode(car.s, car.nodeIdx);

    // Visual steering: path curvature (+ right) from track + lateral line changes
    const nd = nodes[car.nodeIdx];
    const kPath = nd.curvature + (car.heading - prevHeading) / dt / Math.max(car.v, 5);
    const steerTarget = clamp(Math.atan(WHEELBASE * kPath) * 1.8, -0.42, 0.42);
    car.steer += (steerTarget - car.steer) * Math.min(1, dt * 10);
  }

  // ---------------------------------------------------------------------------------------------
  // Placement & animation
  // ---------------------------------------------------------------------------------------------

  /** Finds node index i with nodes[i].dist <= s < nodes[i+1].dist (wrapping). */
  private findNode(s: number, hint: number): number {
    const nodes = this.circuit.nodes;
    const n = nodes.length;
    let i = hint >= 0 && hint < n ? hint : clamp(Math.floor((s / this.circuit.totalLength) * n), 0, n - 1);
    for (let guard = 0; guard < n; guard++) {
      const d0 = nodes[i].dist;
      const d1 = i + 1 < n ? nodes[i + 1].dist : this.circuit.totalLength;
      if (s < d0) i = (i - 1 + n) % n;
      else if (s >= d1) i = (i + 1) % n;
      else break;
    }
    return i;
  }

  private placeCar(car: CarState): void {
    const c = this.circuit;
    const nodes = c.nodes;
    const n = nodes.length;
    const a: TrackNode = nodes[car.nodeIdx];
    const b: TrackNode = nodes[(car.nodeIdx + 1) % n];
    const segEnd = car.nodeIdx + 1 < n ? b.dist : c.totalLength;
    const t = clamp((car.s - a.dist) / Math.max(0.01, segEnd - a.dist), 0, 1);

    const tan = this.tmpTan.lerpVectors(a.tangent, b.tangent, t).normalize();
    const right = this.tmpRight.lerpVectors(a.right, b.right, t).normalize();
    const pos = this.tmpPos.lerpVectors(a.pos, b.pos, t).addScaledVector(right, car.lat);

    car.x = pos.x;
    car.z = pos.z;
    const trackYaw = Math.atan2(-tan.x, -tan.z);
    const yaw = trackYaw - car.heading; // moving right => yaw decreases
    const pitch = Math.asin(clamp(tan.y, -1, 1));
    const roll = Math.asin(clamp(right.y, -1, 1));
    car.root.position.set(pos.x, pos.y, pos.z);
    car.root.rotation.set(pitch, yaw, roll, 'YXZ');
  }

  private animateCar(car: CarState, dt: number): void {
    // Wheels roll forward (-Z) => negative rotation about +X
    car.wheelAngle = (car.wheelAngle - (car.v / ((FRONT_R + REAR_R) * 0.5)) * dt) % (Math.PI * 2);
    for (const sp of car.spinners) sp.rotation.x = car.wheelAngle;
    // Steering right decreases yaw
    for (const pv of car.steerPivots) pv.rotation.y = -car.steer;

    // 2026 rear LED: rapid blink while braking/harvesting, dim otherwise
    const braking = car.accel < -2.5;
    if (braking) {
      car.blinkT += dt;
      const on = Math.floor(car.blinkT * 8) % 2 === 0;
      car.ledMat.color.setHex(on ? 0xff1a1a : 0x4a0606);
    } else {
      car.blinkT = 0;
      car.ledMat.color.setHex(0x3a0505);
    }
  }

  private collectDots(): AIDot[] {
    for (let i = 0; i < this.cars.length; i++) {
      this.dots[i].x = this.cars[i].x;
      this.dots[i].z = this.cars[i].z;
    }
    return this.dots;
  }
}

function wrap(s: number, L: number): number {
  s %= L;
  return s < 0 ? s + L : s;
}

function wrapSigned(d: number, L: number): number {
  d = wrap(d + L * 0.5, L) - L * 0.5;
  return d;
}

// -----------------------------------------------------------------------------------------------
// Low-poly 2026 F1 car geometry (shared across cars; merged per material => few draw calls)
// -----------------------------------------------------------------------------------------------

interface SharedGeometry {
  body: Map<MatKey, THREE.BufferGeometry>;
  frontTyre: THREE.BufferGeometry;
  rearTyre: THREE.BufferGeometry;
  frontRim: THREE.BufferGeometry;
  rearRim: THREE.BufferGeometry;
  frontWall: THREE.BufferGeometry;
  rearWall: THREE.BufferGeometry;
  led: THREE.BufferGeometry;
}

let sharedCache: SharedGeometry | null = null;

function xf(
  geom: THREE.BufferGeometry,
  pos: [number, number, number],
  rot: [number, number, number] = [0, 0, 0],
  scale: [number, number, number] = [1, 1, 1]
): THREE.BufferGeometry {
  const m = new THREE.Matrix4().compose(
    new THREE.Vector3(...pos),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(...rot)),
    new THREE.Vector3(...scale)
  );
  geom.applyMatrix4(m);
  return geom;
}

function buildSharedGeometry(): SharedGeometry {
  if (sharedCache) return sharedCache;
  const parts: Part[] = [];
  const add = (mat: MatKey, geom: THREE.BufferGeometry): void => {
    parts.push({ mat, geom });
  };
  const toFront = -Math.PI / 2; // cylinder +Y -> -Z (car forward)
  const toRear = Math.PI / 2;

  // Tapered nose cone (narrow tip forward), slightly drooping
  add('primary', xf(new THREE.CylinderGeometry(0.06, 0.25, 1.75, 8, 1), [0, 0.33, -1.95], [toFront - 0.07, 0, 0], [1, 1, 0.6]));
  // Nose tip accent
  add('accent', xf(new THREE.CylinderGeometry(0.035, 0.065, 0.22, 6, 1), [0, 0.27, -2.86], [toFront - 0.07, 0, 0], [1, 1, 0.6]));
  // Monocoque / cockpit tub
  add('primary', xf(new THREE.BoxGeometry(0.6, 0.44, 1.9), [0, 0.42, -0.3]));
  // Centre stripe along the tub
  add('secondary', xf(new THREE.BoxGeometry(0.16, 0.02, 1.7), [0, 0.645, -0.45]));
  // Engine cover tapering to the rear (shark fin + cover)
  add('primary', xf(new THREE.CylinderGeometry(0.1, 0.33, 1.9, 10, 1), [0, 0.55, 1.35], [toRear, 0, 0], [1, 1, 0.9]));
  add('secondary', xf(new THREE.BoxGeometry(0.02, 0.26, 1.1), [0, 0.78, 1.25]));
  // Airbox / roll hoop
  add('carbon', xf(new THREE.CylinderGeometry(0.11, 0.16, 0.42, 8, 1), [0, 0.86, 0.38]));
  // Curved sidepods with downwash taper + carbon undercut
  for (const side of [-1, 1]) {
    add('primary', xf(new THREE.CylinderGeometry(0.17, 0.27, 1.55, 10, 1), [side * 0.55, 0.36, 0.55], [toRear, 0, side * 0.06], [1.25, 1, 0.72]));
    add('secondary', xf(new THREE.BoxGeometry(0.06, 0.12, 0.9), [side * 0.86, 0.36, 0.25], [0, side * 0.05, 0]));
    add('carbon', xf(new THREE.BoxGeometry(0.34, 0.08, 0.5), [side * 0.58, 0.2, -0.1]));
    // Wing mirrors
    add('carbon', xf(new THREE.BoxGeometry(0.16, 0.06, 0.04), [side * 0.42, 0.72, -0.72]));
  }
  // Floor
  add('carbon', xf(new THREE.BoxGeometry(1.45, 0.03, 3.3), [0, 0.07, 0.35]));
  // Halo: arc opening to rear + centre pillar
  add('halo', xf(new THREE.TorusGeometry(0.36, 0.028, 4, 12, Math.PI), [0, 0.85, -0.25], [toFront, 0, 0]));
  add('halo', xf(new THREE.BoxGeometry(0.05, 0.3, 0.05), [0, 0.74, -0.64], [-0.45, 0, 0]));
  // Driver helmet + visor
  add('helmet', xf(new THREE.SphereGeometry(0.15, 10, 7), [0, 0.8, -0.22]));
  add('visor', xf(new THREE.BoxGeometry(0.24, 0.06, 0.06), [0, 0.82, -0.36]));

  // Front wing: mainplane, flaps, endplates
  add('carbon', xf(new THREE.BoxGeometry(1.86, 0.035, 0.42), [0, 0.11, -2.62]));
  add('primary', xf(new THREE.BoxGeometry(1.7, 0.03, 0.2), [0, 0.2, -2.45], [0.35, 0, 0]));
  add('accent', xf(new THREE.BoxGeometry(1.5, 0.025, 0.12), [0, 0.27, -2.36], [0.55, 0, 0]));
  for (const side of [-1, 1]) {
    add('secondary', xf(new THREE.BoxGeometry(0.03, 0.22, 0.52), [side * 0.93, 0.17, -2.58]));
  }

  // Rear wing: mainplane, DRS flap, endplates, pylon
  add('carbon', xf(new THREE.BoxGeometry(0.98, 0.035, 0.3), [0, 0.9, 2.45]));
  add('primary', xf(new THREE.BoxGeometry(0.98, 0.03, 0.18), [0, 1.0, 2.34], [-0.4, 0, 0]));
  for (const side of [-1, 1]) {
    add('secondary', xf(new THREE.BoxGeometry(0.03, 0.5, 0.56), [side * 0.5, 0.82, 2.42]));
  }
  add('carbon', xf(new THREE.BoxGeometry(0.05, 0.42, 0.08), [0, 0.66, 2.42]));
  // Diffuser
  add('carbon', xf(new THREE.BoxGeometry(1.0, 0.16, 0.3), [0, 0.15, 2.05], [-0.35, 0, 0]));

  // Suspension wishbones (front & rear)
  for (const side of [-1, 1]) {
    add('carbon', xf(new THREE.BoxGeometry(0.5, 0.025, 0.06), [side * 0.55, 0.34, -1.6], [0, 0, side * -0.08]));
    add('carbon', xf(new THREE.BoxGeometry(0.42, 0.025, 0.06), [side * 0.55, 0.4, 1.85], [0, 0, side * -0.08]));
  }

  const grouped = new Map<MatKey, THREE.BufferGeometry[]>();
  for (const p of parts) {
    const list = grouped.get(p.mat) ?? [];
    list.push(p.geom);
    grouped.set(p.mat, list);
  }
  const body = new Map<MatKey, THREE.BufferGeometry>();
  for (const [key, list] of grouped) {
    const merged = mergeGeometries(list, false);
    if (merged) body.set(key, merged);
    for (const g of list) g.dispose();
  }

  // Wheels: axle along X (cylinder +Y rotated about Z)
  const axle: [number, number, number] = [0, 0, Math.PI / 2];
  const rimGeom = (r: number, w: number): THREE.BufferGeometry => {
    const hub = xf(new THREE.CylinderGeometry(r * 0.62, r * 0.62, w * 1.04, 8, 1), [0, 0, 0], axle);
    // Spokes make rotation visible
    const s1 = xf(new THREE.BoxGeometry(w * 1.08, r * 1.15, 0.05), [0, 0, 0]);
    const s2 = xf(new THREE.BoxGeometry(w * 1.08, 0.05, r * 1.15), [0, 0, 0]);
    const merged = mergeGeometries([hub, s1, s2], false)!;
    hub.dispose();
    s1.dispose();
    s2.dispose();
    return merged;
  };
  const wallGeom = (r: number, w: number): THREE.BufferGeometry => {
    const a = xf(new THREE.TorusGeometry(r * 0.78, 0.022, 3, 12), [w * 0.53, 0, 0], [0, Math.PI / 2, 0]);
    const b = xf(new THREE.TorusGeometry(r * 0.78, 0.022, 3, 12), [-w * 0.53, 0, 0], [0, Math.PI / 2, 0]);
    const merged = mergeGeometries([a, b], false)!;
    a.dispose();
    b.dispose();
    return merged;
  };

  sharedCache = {
    body,
    frontTyre: xf(new THREE.CylinderGeometry(FRONT_R, FRONT_R, 0.36, 12, 1), [0, 0, 0], axle),
    rearTyre: xf(new THREE.CylinderGeometry(REAR_R, REAR_R, 0.44, 12, 1), [0, 0, 0], axle),
    frontRim: rimGeom(FRONT_R, 0.36),
    rearRim: rimGeom(REAR_R, 0.44),
    frontWall: wallGeom(FRONT_R, 0.36),
    rearWall: wallGeom(REAR_R, 0.44),
    led: new THREE.BoxGeometry(0.2, 0.07, 0.04),
  };
  return sharedCache;
}

interface TyreMats {
  tyre: THREE.MeshStandardMaterial;
  rim: THREE.MeshStandardMaterial;
  wall: THREE.MeshStandardMaterial;
}

let tyreMatsCache: TyreMats | null = null;

function getTyreMats(): TyreMats {
  if (!tyreMatsCache) {
    tyreMatsCache = {
      tyre: new THREE.MeshStandardMaterial({ color: 0x141414, roughness: 0.92, metalness: 0 }),
      rim: new THREE.MeshStandardMaterial({ color: 0x2a2d33, roughness: 0.45, metalness: 0.7 }),
      wall: new THREE.MeshStandardMaterial({ color: 0xe8262b, roughness: 0.6, metalness: 0 }), // Pirelli soft red sidewall
    };
  }
  return tyreMatsCache;
}

function buildCar(driver: AIDriver, shared: SharedGeometry): CarState {
  const lv = driver.livery;
  const mats: Record<MatKey, THREE.Material> = {
    primary: new THREE.MeshStandardMaterial({ color: lv.primary, roughness: 0.32, metalness: 0.45 }),
    secondary: new THREE.MeshStandardMaterial({ color: lv.secondary, roughness: 0.35, metalness: 0.4 }),
    accent: new THREE.MeshStandardMaterial({ color: lv.accent, roughness: 0.35, metalness: 0.35 }),
    carbon: new THREE.MeshStandardMaterial({ color: 0x15171a, roughness: 0.5, metalness: 0.3 }),
    helmet: new THREE.MeshStandardMaterial({ color: lv.helmet, roughness: 0.25, metalness: 0.2 }),
    visor: new THREE.MeshStandardMaterial({ color: 0x0b0d12, roughness: 0.1, metalness: 0.8 }),
    halo: new THREE.MeshStandardMaterial({ color: 0x1b1d21, roughness: 0.4, metalness: 0.5 }),
  };

  const root = new THREE.Group();
  root.name = `AICar_${lv.primary}`;
  root.rotation.order = 'YXZ';

  for (const [key, geom] of shared.body) {
    const m = new THREE.Mesh(geom, mats[key]);
    m.castShadow = true;
    root.add(m);
  }

  const tm = getTyreMats();
  const steerPivots: THREE.Object3D[] = [];
  const spinners: THREE.Object3D[] = [];
  const makeWheel = (front: boolean, side: number): void => {
    const r = front ? FRONT_R : REAR_R;
    const pivot = new THREE.Group();
    pivot.position.set(side * (front ? 0.82 : 0.8), r, front ? -1.6 : 1.85);
    const spinner = new THREE.Group();
    const tyre = new THREE.Mesh(front ? shared.frontTyre : shared.rearTyre, tm.tyre);
    tyre.castShadow = true;
    spinner.add(tyre);
    spinner.add(new THREE.Mesh(front ? shared.frontRim : shared.rearRim, tm.rim));
    spinner.add(new THREE.Mesh(front ? shared.frontWall : shared.rearWall, tm.wall));
    pivot.add(spinner);
    root.add(pivot);
    spinners.push(spinner);
    if (front) steerPivots.push(pivot);
  };
  for (const side of [-1, 1]) {
    makeWheel(true, side);
    makeWheel(false, side);
  }

  // 2026 rear rain / harvest LED (unlit => glows)
  const ledMat = new THREE.MeshBasicMaterial({ color: 0x3a0505 });
  const led = new THREE.Mesh(shared.led, ledMat);
  led.position.set(0, 0.58, 2.6);
  root.add(led);
  const led2 = new THREE.Mesh(shared.led, ledMat);
  led2.position.set(0, 0.28, 2.22);
  root.add(led2);

  return {
    driver,
    root,
    steerPivots,
    spinners,
    ledMat,
    s: 0,
    lat: 0,
    latVel: 0,
    v: 0,
    accel: 0,
    nodeIdx: 0,
    heading: 0,
    steer: 0,
    wheelAngle: 0,
    blinkT: 0,
    passSide: 0,
    x: 0,
    z: 0,
  };
}
