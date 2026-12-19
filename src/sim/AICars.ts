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

/** One AI crash, in the shape DestructionPhysics.spawnDetachedParts() needs (`parts` uses its part names). */
export interface AIDebrisEvent {
  worldX: number;
  worldY: number;
  worldZ: number;
  /** Unit contact normal, pointing from the player into the struck rival (the way its debris is thrown) */
  normalX: number;
  normalZ: number;
  /** Rival velocity right after the hit (m/s) */
  vx: number;
  vz: number;
  colorHex: number;
  parts: string[];
}

/** Live race state of one rival, comparable with the player's `(lap - 1) + trackSample.progress`. */
export interface AIRaceSnapshot {
  id: number;
  /** FIA three-letter driver code */
  code: string;
  name: string;
  colorHex: number;
  /** Current lap, starting at 1 */
  lap: number;
  /** 0..1 around the current lap */
  progress: number;
  /** Laps completed plus progress: sort descending for race order */
  totalProgress: number;
  speedKmh: number;
  damaged: boolean;
}

interface Livery {
  primary: string;
  secondary: string;
  accent: string;
  helmet: string;
}

interface AIDriver {
  code: string;
  name: string;
  number: number;
  livery: Livery;
  gridOffsetM: number;
  skill: number;
}

/**
 * 5 rival 2026 cars, pole position first: free-running gap ahead of the player + pace scaling vs. Circuit.idealSpeedMs.
 * Team-mates share a paint scheme but differ in accent and helmet, like the real cars.
 */
const DRIVERS: AIDriver[] = [
  {
    code: 'VER', name: 'Max Verstappen', number: 3, gridOffsetM: 185, skill: 0.97,
    livery: { primary: '#10235f', secondary: '#e3122b', accent: '#ffc61a', helmet: '#f4f6fa' },
  },
  {
    code: 'NOR', name: 'Lando Norris', number: 1, gridOffsetM: 135, skill: 0.955,
    livery: { primary: '#ff7a00', secondary: '#17191d', accent: '#d7ff1f', helmet: '#d7ff1f' },
  },
  {
    code: 'LEC', name: 'Charles Leclerc', number: 16, gridOffsetM: 90, skill: 0.935,
    livery: { primary: '#dc0817', secondary: '#f6f6f6', accent: '#17191d', helmet: '#ffffff' },
  },
  {
    code: 'HAM', name: 'Lewis Hamilton', number: 44, gridOffsetM: 55, skill: 0.91,
    livery: { primary: '#b80514', secondary: '#f6f6f6', accent: '#ffe100', helmet: '#ffe100' },
  },
  {
    code: 'PIA', name: 'Oscar Piastri', number: 81, gridOffsetM: 25, skill: 0.89,
    livery: { primary: '#ff8f1c', secondary: '#17191d', accent: '#18b4ff', helmet: '#18b4ff' },
  },
];

const ACCEL_MAX = 14; // m/s²
const BRAKE_MAX = 38; // m/s²
const BRAKE_PLAN = 31; // planning decel (margin under BRAKE_MAX)
const LOOKAHEAD_M = 170;
const WHEELBASE = 3.4; // 2026 maximum
const FRONT_R = 0.35;
const REAR_R = 0.36;
const FRONT_W = 0.28; // 2026 tyres: 25 mm narrower front, 30 mm narrower rear
const REAR_W = 0.375;
const FRONT_X = 0.81; // wheel centres for a 1.90 m overall width
const REAR_X = 0.762;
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

const DAMAGE_HIT_MS = 10; // closing speed above which a contact breaks parts
const HUGE_HIT_MS = 22; // ... bends a wheel and spins the car right round
const WHEEL_OFF_MS = 32; // ... tears the wheel off
const HIT_COOLDOWN = 0.4; // s: one crash is one damage event, even while the cars stay tangled
const KNOCK_VEL_MAX = 9; // m/s sideways
const KNOCK_DAMPING = 1.9; // 1/s
const SPIN_DRAG = 11; // m/s² scrubbed off by a sliding car
const LIMP_SPEED_MS = 42; // three-wheeled / bent-suspension pace
const MAX_DEBRIS_EVENTS = 12;

// Starting grid, shared with TrackBuilder so the painted boxes and the cars always agree
export const GRID_LINE_NODE = 0; // start/finish line
export const GRID_PLAYER_SLOT = 5; // the player starts P6
export const GRID_LATERAL_M = 3.1;
/** Front line of a painted box sits this far ahead of the centre of the car parked in it */
export const GRID_NOSE_M = 2.95;

/** Arc length (m, unwrapped: may be negative) of the car centre in a grid slot; slot 0 = pole. */
export function gridSlotDistance(circuit: Circuit, slot: number): number {
  const playerS = circuit.nodes[circuit.gridIndex].dist - circuit.totalLength;
  const lineS = circuit.nodes[GRID_LINE_NODE].dist;
  // The FIA 8 m stagger, closed up slightly where pole would otherwise sit over the line
  const spacing = Math.min(8, (lineS - playerS - GRID_NOSE_M - 1) / GRID_PLAYER_SLOT);
  return playerS + (GRID_PLAYER_SLOT - slot) * spacing;
}

/** Lateral offset (m, + right) of a grid slot: pole on the left, then alternating. */
export function gridSlotLateral(slot: number): number {
  return slot % 2 === 0 ? -GRID_LATERAL_M : GRID_LATERAL_M;
}

/** Corner order used for wheels throughout: front-left, front-right, rear-left, rear-right */
const WHEEL_PARTS = ['wheelFL', 'wheelFR', 'wheelRL', 'wheelRR'] as const;
type WheelState = 'ok' | 'bent' | 'off';

interface CarState {
  driver: AIDriver;
  colorHex: number;
  root: THREE.Group;
  frontWing: THREE.Object3D;
  rearWing: THREE.Object3D;
  wheelPivots: THREE.Object3D[]; // WHEEL_PARTS order
  spinners: THREE.Mesh[];
  ledMat: THREE.MeshBasicMaterial;
  s: number; // distance along circuit (m), [0, L)
  lap: number;
  lat: number; // lateral offset (m, + right)
  latVel: number;
  v: number; // m/s
  accel: number; // last longitudinal accel (m/s²)
  nodeIdx: number;
  heading: number; // heading offset vs. track tangent (rad, + = right)
  trackYaw: number; // world yaw of the track tangent under the car
  steer: number;
  wheelAngle: number;
  blinkT: number;
  passSide: number; // committed overtaking side (-1 / +1), 0 = none
  launchDelay: number; // remaining reaction time on a standing start (s)
  // --- Crash state
  damage: number; // 0..1
  wingLost: boolean;
  wheelDamaged: boolean;
  wheels: WheelState[];
  spinTimer: number; // s left in the current spin / wobble
  spinDuration: number;
  spinAngle: number; // signed total rotation; whole turns, or the amplitude of a wobble
  spinFull: boolean;
  spinYaw: number; // current extra yaw (rad)
  latOffsetVel: number; // sideways knockback (m/s, + right)
  smokeLevel: number; // 0..1
  smokeAccum: number;
  hitCooldown: number;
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
  private wet = false;
  private playerHint = -1;
  private readonly tmpTan = new THREE.Vector3();
  private readonly tmpRight = new THREE.Vector3();
  private readonly tmpPos = new THREE.Vector3();
  private readonly smoke = new CrashSmoke();
  private debrisEvents: AIDebrisEvent[] = [];
  private gridStart = false;

  constructor(circuit: Circuit) {
    this.circuit = circuit;
    this.group = new THREE.Group();
    this.group.name = 'AICars';

    for (const driver of DRIVERS) {
      const car = buildCar(driver);
      this.group.add(car.root);
      this.cars.push(car);
      this.dots.push({ x: 0, z: 0, color: driver.livery.primary });
      this.obstacles.push({ s: 0, lat: 0, v: 0, self: car });
    }
    this.obstacles.push({ s: 0, lat: 0, v: 0, self: null }); // player
    this.group.add(this.smoke.points);
    this.resetGrid();
  }

  public setCircuit(circuit: Circuit): void {
    this.circuit = circuit;
    this.playerHint = -1;
    this.resetGrid();
  }

  /**
   * Repairs all cars and lines them up stationary ahead of the player start (node 10) until the player launches:
   * in the painted P1-P5 boxes in grid-start mode, otherwise strung out along the straight for free running.
   */
  public resetGrid(): void {
    const c = this.circuit;
    const L = c.totalLength;
    const startS = c.nodes[c.gridIndex].dist;
    const maxLat = c.halfWidth - 1.2;
    this.launched = false;
    this.debrisEvents = [];
    this.smoke.clear();
    this.cars.forEach((car, i) => {
      car.s = wrap(this.gridStart ? gridSlotDistance(c, i) : startS + car.driver.gridOffsetM, L);
      car.lap = 1;
      car.nodeIdx = this.findNode(car.s, -1);
      // Alternate grid sides like a real F1 grid
      const lat = this.gridStart ? gridSlotLateral(i) : c.nodes[car.nodeIdx].racingLineOffset + (i % 2 === 0 ? -1.6 : 1.6);
      car.lat = clamp(lat, -maxLat, maxLat);
      car.latVel = 0;
      car.v = 0;
      car.accel = 0;
      car.heading = 0;
      car.steer = 0;
      car.passSide = 0;
      car.blinkT = 0;
      car.launchDelay = this.gridStart ? 0.12 + Math.random() * 0.22 : 0;
      this.repairCar(car);
      this.placeCar(car);
      this.animateCar(car, 0);
    });
  }

  /**
   * Grand Prix standing start. `true` lines all 5 cars up in grid slots P1-P5 ahead of the player (P6) and holds them
   * there; they go when the player pulls away, or on `launch()` at lights out. `false` returns to free running, which
   * takes effect at the next `resetGrid()` / `setCircuit()` so cars already racing are never teleported.
   */
  public setGridStart(enabled: boolean): void {
    this.gridStart = enabled;
    if (enabled) this.resetGrid();
  }

  /** Same as `setGridStart(true)`. */
  public resetForRace(): void {
    this.setGridStart(true);
  }

  /** Lights out: releases the field without waiting for the player to move. */
  public launch(): void {
    this.launched = true;
  }

  /** Live race state of every rival, in fixed driver order (not sorted by position). */
  public getRaceSnapshot(): AIRaceSnapshot[] {
    const L = this.circuit.totalLength;
    return this.cars.map((car, id) => {
      const progress = car.s / L;
      return {
        id,
        code: car.driver.code,
        name: car.driver.name,
        colorHex: car.colorHex,
        lap: car.lap,
        progress,
        totalProgress: car.lap - 1 + progress,
        speedKmh: car.v * 3.6,
        damaged: car.damage > 0,
      };
    });
  }

  /** Returns the crashes since the last call and clears the queue. */
  public consumeAIDebrisEvents(): AIDebrisEvent[] {
    const events = this.debrisEvents;
    if (events.length > 0) this.debrisEvents = [];
    return events;
  }

  public update(dt: number, playerX: number, playerZ: number, playerSpeedMs: number, wet = false, playerY?: number): AIDot[] {
    if (this.wet !== wet) {
      this.wet = wet;
      const parts = getSharedParts();
      for (const car of this.cars) {
        car.spinners.forEach((wheel, i) => {
          const front = i < 2;
          wheel.geometry = wet ? (front ? parts.interFront : parts.interRear)
            : (front ? parts.frontWheel : parts.rearWheel);
        });
      }
    }
    this.group.visible = this.enabled;
    if (!this.enabled) return [];
    dt = clamp(dt, 0, MAX_DT);
    if (dt <= 0) return this.collectDots();

    const c = this.circuit;
    const L = c.totalLength;

    // Player track position
    const ps = c.samplePoint(playerX, playerZ, this.playerHint, playerY);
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
      this.stepDamage(car, dt);
      this.placeCar(car);
      this.animateCar(car, dt);
    }
    this.smoke.update(dt);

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
      const trackYaw = car.trackYaw;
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
      const trackYaw = hitCar.trackYaw;
      const nFwd = -hit.normalX * Math.sin(trackYaw) - hit.normalZ * Math.cos(trackYaw);
      const nRight = hit.normalX * Math.cos(trackYaw) - hit.normalZ * Math.sin(trackYaw);
      const maxLat = Math.max(this.circuit.halfWidth - CAR_HALF_WIDTH - 0.15, Math.abs(hitCar.lat));
      const latBefore = hitCar.lat;
      hitCar.lat = clamp(hitCar.lat - nRight * hitDepth * 0.5, -maxLat, maxLat);
      const playerPush = hitDepth + (hitCar.lat - latBefore) * nRight;
      hit.pushX = hit.normalX * playerPush;
      hit.pushZ = hit.normalZ * playerPush;
      hitCar.v = Math.max(0, hitCar.v - nFwd * hit.relSpeedMs * HIT_AI_DV);
      const kick = -nRight * hit.relSpeedMs * HIT_AI_DV;
      if (hit.relSpeedMs > DAMAGE_HIT_MS) {
        // Too hard to steer out of: the sideways share becomes knockback that ignores the driving line
        hitCar.latOffsetVel = clamp(hitCar.latOffsetVel + kick, -KNOCK_VEL_MAX, KNOCK_VEL_MAX);
        if (hitCar.hitCooldown <= 0) this.crashCar(hitCar, hit);
      } else {
        hitCar.latVel += kick;
      }
      this.placeCar(hitCar);
    }
    return result;
  }

  // ---------------------------------------------------------------------------------------------
  // Crash damage
  // ---------------------------------------------------------------------------------------------

  private repairCar(car: CarState): void {
    car.damage = 0;
    car.wingLost = false;
    car.wheelDamaged = false;
    car.wheels.fill('ok');
    car.spinTimer = 0;
    car.spinYaw = 0;
    car.latOffsetVel = 0;
    car.smokeLevel = 0;
    car.smokeAccum = 0;
    car.hitCooldown = 0;
    car.frontWing.visible = true;
    car.rearWing.visible = true;
    for (const p of car.wheelPivots) {
      p.visible = true;
      p.rotation.set(0, 0, 0);
    }
  }

  /** Breaks parts off a hard-hit rival, upsets its balance and queues the debris. */
  private crashCar(car: CarState, hit: NonNullable<AIInteractionResult['collision']>): void {
    const rel = hit.relSpeedMs;
    const severity = clamp((rel - DAMAGE_HIT_MS) / 25, 0, 1);
    car.hitCooldown = HIT_COOLDOWN;
    car.damage = Math.min(1, car.damage + 0.15 + 0.55 * severity);

    // Contact point in the rival's own frame decides what breaks
    const yaw = car.root.rotation.y;
    const dx = hit.hitWorldX - car.x;
    const dz = hit.hitWorldZ - car.z;
    const localFwd = -dx * Math.sin(yaw) - dz * Math.cos(yaw);
    const localRight = dx * Math.cos(yaw) - dz * Math.sin(yaw);
    const front = localFwd >= 0;
    const parts: string[] = [];
    if (front && car.frontWing.visible) {
      car.frontWing.visible = false; // wing and nose cone are one assembly, as on the real car
      parts.push('frontWingLeft', 'frontWingRight', 'noseCone');
    } else if (!front && car.rearWing.visible) {
      car.rearWing.visible = false;
      parts.push('rearWing');
    }
    car.wingLost ||= parts.length > 0;

    if (rel > HUGE_HIT_MS) {
      const w = (front ? 0 : 2) + (localRight >= 0 ? 1 : 0);
      if (car.wheels[w] !== 'off' && (rel > WHEEL_OFF_MS || car.wheels[w] === 'bent')) {
        car.wheels[w] = 'off';
        car.wheelPivots[w].visible = false;
        parts.push(WHEEL_PARTS[w]);
      } else if (car.wheels[w] === 'ok') {
        car.wheels[w] = 'bent';
      }
      car.wheelDamaged = true;
    }

    // Push at the tail turns the nose toward the contact side, push at the nose turns it away
    const tTurn = (localRight >= 0 ? 1 : -1) * (front ? 1 : -1); // + = counter-clockwise (yaw increases)
    car.spinFull = rel > HUGE_HIT_MS;
    car.spinAngle = tTurn * (car.spinFull ? Math.PI * 2 * (rel > WHEEL_OFF_MS + 8 ? 2 : 1) : 0.22 + 0.5 * severity);
    car.spinDuration = car.spinFull ? 1.7 + severity * 0.9 : 0.9 + severity * 0.7;
    car.spinTimer = car.spinDuration;
    car.v *= 1 - 0.3 * severity;

    if (this.debrisEvents.length >= MAX_DEBRIS_EVENTS) this.debrisEvents.shift(); // nobody is consuming them
    const fX = -Math.sin(car.trackYaw);
    const fZ = -Math.cos(car.trackYaw);
    this.debrisEvents.push({
      worldX: hit.hitWorldX,
      worldY: hit.hitWorldY,
      worldZ: hit.hitWorldZ,
      normalX: -hit.normalX,
      normalZ: -hit.normalZ,
      vx: fX * car.v - fZ * car.latOffsetVel,
      vz: fZ * car.v + fX * car.latOffsetVel,
      colorHex: car.colorHex,
      parts,
    });
  }

  /** Knockback slide, spin recovery and smoke; runs after the driving model so it has the last word on `lat`. */
  private stepDamage(car: CarState, dt: number): void {
    car.hitCooldown = Math.max(0, car.hitCooldown - dt);

    if (car.latOffsetVel !== 0) {
      const nd = this.circuit.nodes[car.nodeIdx];
      const wall = (car.lat > 0 ? nd.rightBarrierDist : nd.leftBarrierDist) - CAR_HALF_WIDTH - 0.2;
      const limit = Math.max(this.circuit.halfWidth - CAR_HALF_WIDTH - 0.15, Math.min(wall, this.circuit.halfWidth + 4));
      car.lat += car.latOffsetVel * dt;
      if (Math.abs(car.lat) > limit) {
        car.lat = Math.sign(car.lat) * limit;
        car.latOffsetVel = 0;
      }
      car.latOffsetVel *= Math.exp(-KNOCK_DAMPING * dt);
      if (Math.abs(car.latOffsetVel) < 0.05) car.latOffsetVel = 0;
    }

    if (car.spinTimer > 0) {
      car.spinTimer = Math.max(0, car.spinTimer - dt);
      const t = 1 - car.spinTimer / car.spinDuration;
      // Whole turns ease out to the original heading; a wobble is a decaying tank-slapper
      car.spinYaw = car.spinFull
        ? car.spinAngle * (1 - (1 - t) ** 3)
        : car.spinAngle * Math.sin(t * Math.PI * 3) * (1 - t);
      if (car.spinTimer === 0) car.spinYaw = 0;
    }

    const sliding = car.spinTimer > 0 && car.v > 4;
    const target = Math.max(sliding ? 0.7 : 0, clamp((car.damage - 0.3) * 1.3, 0, 1));
    car.smokeLevel += (target - car.smokeLevel) * Math.min(1, dt * 5);
    if (car.smokeLevel < 0.05) return;
    car.smokeAccum += car.smokeLevel * 26 * dt;
    while (car.smokeAccum >= 1) {
      car.smokeAccum -= 1;
      const back = sliding ? (Math.random() - 0.5) * 3 : 1.5; // tyre smoke all round, otherwise from the engine cover
      const yaw = car.root.rotation.y;
      this.smoke.spawn(
        car.x + Math.sin(yaw) * back + (Math.random() - 0.5) * 0.6,
        car.root.position.y + (sliding ? 0.2 : 0.7),
        car.z + Math.cos(yaw) * back + (Math.random() - 0.5) * 0.6,
        -Math.sin(car.trackYaw) * car.v * 0.35,
        -Math.cos(car.trackYaw) * car.v * 0.35,
        sliding ? 0.78 : 0.2,
        car.smokeLevel
      );
    }
  }

  // ---------------------------------------------------------------------------------------------
  // AI driving
  // ---------------------------------------------------------------------------------------------

  private stepCar(car: CarState, dt: number, L: number): void {
    const c = this.circuit;
    const nodes = c.nodes;
    const n = nodes.length;
    const stepLen = L / n;
    // A car knocked onto the run-off drives back; it is not snapped onto the road
    const maxLat = Math.max(c.halfWidth - CAR_HALF_WIDTH - 0.15, Math.abs(car.lat));
    const roadLat = c.halfWidth - CAR_HALF_WIDTH - 0.15;
    const skill = car.driver.skill * (this.wet ? 0.88 : 1) * (1 - 0.14 * car.damage - (car.wingLost ? 0.06 : 0));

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
    targetLat = clamp(targetLat, -roadLat, roadLat);

    // --- Standing start: react to the lights, then hold the grid lane until up to speed
    if (this.gridStart && car.lap === 1 && car.v < 16 && car.launchDelay > -4) {
      car.launchDelay -= dt;
      if (car.launchDelay > 0) return;
      if (primaryGap > 9) targetLat = clamp(car.lat, -roadLat, roadLat);
    }

    // --- Integrate speed
    target = Math.min(target * slip, lookMin * Math.max(1, slip * 0.995), Math.max(0, followCap));
    if (car.wheelDamaged) target = Math.min(target, LIMP_SPEED_MS);
    const vPrev = car.v;
    const spinning = car.spinTimer > 0 && (car.spinFull || car.spinTimer > car.spinDuration * 0.6);
    if (spinning) target = Math.min(target, Math.max(0, car.v - SPIN_DRAG * dt)); // sliding: no drive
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
    const nextS = car.s + car.v * dt;
    if (nextS >= L) car.lap++;
    car.s = wrap(nextS, L);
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
    car.trackYaw = trackYaw;
    const yaw = trackYaw - car.heading + car.spinYaw; // moving right => yaw decreases
    const pitch = Math.asin(clamp(tan.y, -1, 1));
    const roll = Math.asin(clamp(right.y, -1, 1));
    // Sag toward a missing corner until the floor touches
    const [fl, fr, rl, rr] = car.wheels.map((w) => (w === 'off' ? 1 : 0));
    const sagPitch = (rl + rr - fl - fr) * 0.018;
    const sagRoll = (fl + rl - fr - rr) * 0.03;
    car.root.position.set(pos.x, pos.y, pos.z);
    // Gradient and camber are measured along the track, so turn them with the car while it spins
    const cosSpin = Math.cos(car.spinYaw);
    const sinSpin = Math.sin(car.spinYaw);
    car.root.rotation.set(
      pitch * cosSpin - roll * sinSpin + sagPitch,
      yaw,
      roll * cosSpin + pitch * sinSpin + sagRoll,
      'YXZ'
    );
  }

  private animateCar(car: CarState, dt: number): void {
    // Wheels roll forward (-Z) => negative rotation about +X
    car.wheelAngle = (car.wheelAngle - (car.v / ((FRONT_R + REAR_R) * 0.5)) * dt) % (Math.PI * 2);
    for (const sp of car.spinners) sp.rotation.x = car.wheelAngle;
    for (let w = 0; w < 4; w++) {
      const pivot = car.wheelPivots[w];
      // Steering right decreases yaw
      pivot.rotation.y = w < 2 ? -car.steer : 0;
      if (car.wheels[w] === 'bent') {
        // Broken wishbone: top of the wheel folded in, toe wandering as it turns
        pivot.rotation.z = (w % 2 === 0 ? -1 : 1) * 0.3;
        pivot.rotation.y += 0.16 + Math.sin(car.wheelAngle) * 0.07;
      }
    }

    // 2026 rear LED: rapid blink while braking/harvesting, steady glow otherwise
    const braking = car.accel < -2.5;
    if (braking) {
      car.blinkT += dt;
      const on = Math.floor(car.blinkT * 8) % 2 === 0;
      car.ledMat.color.setHex(on ? 0xff1a1a : 0x4a0606);
    } else {
      car.blinkT = 0;
      car.ledMat.color.setHex(0x6a0808);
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
// Crash smoke: one pooled point cloud shared by the whole field (a single draw call while anything burns)
// -----------------------------------------------------------------------------------------------

class CrashSmoke {
  public readonly points: THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private static readonly CAP = 96;
  private readonly pos = new THREE.BufferAttribute(new Float32Array(CrashSmoke.CAP * 3), 3);
  private readonly look = new THREE.BufferAttribute(new Float32Array(CrashSmoke.CAP * 3), 3); // size (m), alpha, shade
  private readonly vel = new Float32Array(CrashSmoke.CAP * 3);
  private readonly age = new Float32Array(CrashSmoke.CAP).fill(Infinity);
  private readonly life = new Float32Array(CrashSmoke.CAP).fill(1);
  private readonly strength = new Float32Array(CrashSmoke.CAP);
  private next = 0;

  constructor() {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', this.pos.setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('aLook', this.look.setUsage(THREE.DynamicDrawUsage));
    const mat = new THREE.ShaderMaterial({
      uniforms: { uPxPerM: { value: 600 }, uLight: { value: 1 } },
      vertexShader: /* glsl */ `
        attribute vec3 aLook;
        uniform float uPxPerM;
        varying vec2 vLook;
        void main() {
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          vLook = aLook.yz;
          gl_Position = projectionMatrix * mv;
          gl_PointSize = aLook.x * uPxPerM / max(0.5, -mv.z);
        }`,
      fragmentShader: /* glsl */ `
        uniform float uLight;
        varying vec2 vLook;
        void main() {
          float d = length(gl_PointCoord - 0.5) * 2.0;
          float a = vLook.x * (1.0 - smoothstep(0.1, 1.0, d));
          if (a < 0.004) discard;
          gl_FragColor = vec4(vec3(vLook.y * uLight), a);
        }`,
      transparent: true,
      depthWrite: false,
    });
    this.points = new THREE.Points(geo, mat);
    this.points.name = 'AICrashSmoke';
    this.points.frustumCulled = false;
    this.points.visible = false;
    this.points.renderOrder = 6;
    const size = new THREE.Vector2();
    this.points.onBeforeRender = (renderer, scene, camera) => {
      renderer.getDrawingBufferSize(size);
      mat.uniforms.uPxPerM.value = camera.projectionMatrix.elements[5] * size.y * 0.5;
      mat.uniforms.uLight.value = 1 - 0.6 * Number(scene.userData.floodlightLevel ?? 0);
    };
  }

  public spawn(x: number, y: number, z: number, vx: number, vz: number, shade: number, strength: number): void {
    const i = this.next;
    this.next = (i + 1) % CrashSmoke.CAP;
    this.pos.setXYZ(i, x, y, z);
    this.vel.set([vx + Math.random() - 0.5, 1.1 + Math.random(), vz + Math.random() - 0.5], i * 3);
    this.age[i] = 0;
    this.life[i] = 1.1 + Math.random() * 0.9;
    this.strength[i] = strength;
    this.look.setXYZ(i, 0, 0, shade * (0.85 + Math.random() * 0.3));
    this.points.visible = true;
  }

  public update(dt: number): void {
    if (!this.points.visible) return;
    let alive = false;
    const drag = Math.exp(-1.6 * dt);
    for (let i = 0; i < CrashSmoke.CAP; i++) {
      if (this.age[i] >= this.life[i]) continue;
      this.age[i] += dt;
      const t = Math.min(1, this.age[i] / this.life[i]);
      const v = i * 3;
      this.pos.setXYZ(
        i,
        this.pos.getX(i) + this.vel[v] * dt,
        this.pos.getY(i) + this.vel[v + 1] * dt,
        this.pos.getZ(i) + this.vel[v + 2] * dt
      );
      this.vel[v] *= drag;
      this.vel[v + 2] *= drag;
      this.look.setX(i, 0.5 + 2.6 * t);
      this.look.setY(i, 0.42 * this.strength[i] * Math.min(1, t * 8) * (1 - t));
      alive ||= t < 1;
    }
    this.pos.needsUpdate = true;
    this.look.needsUpdate = true;
    this.points.visible = alive;
  }

  public clear(): void {
    this.age.fill(Infinity);
    this.points.visible = false;
    for (let i = 0; i < CrashSmoke.CAP; i++) this.look.setY(i, 0);
  }
}

// -----------------------------------------------------------------------------------------------
// 2026 F1 car geometry. Every assembly is one vertex-coloured mesh sharing positions between cars, so a whole rival
// costs 10 draw calls: chassis, decals, rain light, front wing, rear wing + its lights, four wheels.
// Car space: -Z forward, +Y up, ground at 0, origin midway between the axles.
// -----------------------------------------------------------------------------------------------

type Paint = 'primary' | 'secondary' | 'accent' | 'helmet' | 'carbon' | 'dark' | 'visor' | 'metal' | 'rubber' | 'soft' | 'intermediate';
type Vec3 = [number, number, number];

const FIXED_PAINT: Record<Exclude<Paint, keyof Livery>, number> = {
  carbon: 0x15171b,
  dark: 0x040506,
  visor: 0x0a0f1a,
  metal: 0x83898f,
  rubber: 0x121214,
  intermediate: 0x18b84e,
  soft: 0xe8202a, // Pirelli soft sidewall band
};

interface Assembly {
  geometry: THREE.BufferGeometry;
  /** Paint of each run of vertices, in order */
  runs: Array<{ paint: Paint; count: number }>;
}

class AssemblyBuilder {
  private readonly geoms: THREE.BufferGeometry[] = [];
  private readonly runs: Assembly['runs'] = [];

  public add(paint: Paint, geom: THREE.BufferGeometry): void {
    geom.deleteAttribute('uv');
    this.geoms.push(geom);
    this.runs.push({ paint, count: geom.attributes.position.count });
  }

  public build(): Assembly {
    const geometry = mergeGeometries(this.geoms, false)!;
    for (const g of this.geoms) g.dispose();
    return { geometry, runs: this.runs };
  }
}

/** Shares the assembly's positions, normals and index; only the colours belong to this car. */
function paintAssembly(assembly: Assembly, livery: Livery): THREE.BufferGeometry {
  const { geometry, runs } = assembly;
  const colors = new Float32Array(geometry.attributes.position.count * 3);
  const col = new THREE.Color();
  let v = 0;
  for (const { paint, count } of runs) {
    col.set(paint in livery ? livery[paint as keyof Livery] : FIXED_PAINT[paint as keyof typeof FIXED_PAINT]);
    for (let i = 0; i < count; i++, v++) col.toArray(colors, v * 3);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', geometry.attributes.position);
  geo.setAttribute('normal', geometry.attributes.normal);
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.setIndex(geometry.index);
  return geo;
}

function xf(geom: THREE.BufferGeometry, pos: Vec3, rot: Vec3 = [0, 0, 0], scale: Vec3 = [1, 1, 1]): THREE.BufferGeometry {
  const m = new THREE.Matrix4().compose(
    new THREE.Vector3(...pos),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(...rot)),
    new THREE.Vector3(...scale)
  );
  geom.applyMatrix4(m);
  return geom;
}

const box = (sx: number, sy: number, sz: number, pos: Vec3, rot?: Vec3): THREE.BufferGeometry =>
  xf(new THREE.BoxGeometry(sx, sy, sz), pos, rot);

/** Body cross-section: [z, half width, bottom y, top y, centre x = 0, undercut 0..1 = 0] */
type Section = [number, number, number, number, number?, number?];

/** Smooth body shell lofted through superellipse sections ordered front to rear, capped at both ends. */
function loft(sections: Section[], squareness = 2.6, segs = 16): THREE.BufferGeometry {
  const pos: number[] = [];
  const idx: number[] = [];
  const ringPoint = ([z, hw, y0, y1, cx = 0, under = 0]: Section, j: number): Vec3 => {
    const a = (j / segs) * Math.PI * 2;
    const c = Math.cos(a);
    const s = Math.sin(a);
    const ex = Math.sign(c) * Math.abs(c) ** (2 / squareness);
    const ey = Math.sign(s) * Math.abs(s) ** (2 / squareness);
    const tuck = ey < 0 ? 1 + under * ey : 1; // undercut: narrower toward the bottom
    return [cx + hw * ex * tuck, (y0 + y1) / 2 + ((y1 - y0) / 2) * ey, z];
  };
  for (const sec of sections) for (let j = 0; j < segs; j++) pos.push(...ringPoint(sec, j));
  for (let i = 0; i < sections.length - 1; i++) {
    for (let j = 0; j < segs; j++) {
      const a = i * segs + j;
      const b = i * segs + ((j + 1) % segs);
      idx.push(a, b, a + segs, b, b + segs, a + segs);
    }
  }
  for (const end of [0, sections.length - 1]) {
    const sec = sections[end];
    const centre = pos.length / 3;
    pos.push(sec[4] ?? 0, (sec[2] + sec[3]) / 2, sec[0]);
    for (let j = 0; j < segs; j++) pos.push(...ringPoint(sec, j));
    for (let j = 0; j < segs; j++) {
      const p = centre + 1 + j;
      const q = centre + 1 + ((j + 1) % segs);
      if (end === 0) idx.push(centre, q, p);
      else idx.push(centre, p, q);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
}

/** Cambered wing element. `sweep` pulls the tips rearward, `droop` lowers them (both in m at the tip). */
function foil(
  span: number, chord: number, thick: number, pos: Vec3, pitch: number,
  camber = 0.02, sweep = 0, droop = 0
): THREE.BufferGeometry {
  const geo = new THREE.BoxGeometry(span, thick, chord, 10, 1, 4);
  const p = geo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < p.count; i++) {
    const u = (2 * p.getX(i)) / span;
    const w = (2 * p.getZ(i)) / chord;
    const taper = 1 - 0.55 * Math.max(0, w); // thin trailing edge
    p.setY(i, p.getY(i) * taper - camber * (1 - w * w) - droop * u * u);
    p.setZ(i, p.getZ(i) + sweep * u * u);
  }
  geo.computeVertexNormals();
  return xf(geo, pos, [pitch, 0, 0]);
}

function rod(a: Vec3, b: Vec3, r: number, flat = 1): THREE.BufferGeometry {
  const from = new THREE.Vector3(...a);
  const dir = new THREE.Vector3(...b).sub(from);
  const geo = new THREE.CylinderGeometry(r, r, dir.length(), 6, 1);
  geo.scale(1, 1, flat);
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.clone().normalize());
  geo.applyMatrix4(new THREE.Matrix4().compose(from.addScaledVector(dir, 0.5), q, new THREE.Vector3(1, 1, 1)));
  return geo;
}

function buildChassis(): Assembly {
  const b = new AssemblyBuilder();
  // Monocoque, from the exposed nose bulkhead to the cockpit
  b.add('dark', loft([[-2.0, 0.13, 0.2, 0.43], [-1.93, 0.145, 0.2, 0.45]]));
  b.add('primary', loft([
    [-1.94, 0.15, 0.19, 0.455], [-1.6, 0.2, 0.2, 0.55], [-1.2, 0.255, 0.17, 0.63], [-0.8, 0.3, 0.14, 0.66],
    [-0.35, 0.345, 0.11, 0.665], [0.1, 0.36, 0.1, 0.67], [0.5, 0.34, 0.1, 0.66],
  ], 3));
  b.add('secondary', loft([[-1.9, 0.045, 0.43, 0.472], [-1.2, 0.075, 0.6, 0.646], [-0.8, 0.09, 0.62, 0.674]], 4, 8));
  // Cockpit opening, padded headrest and the driver
  b.add('dark', xf(new THREE.SphereGeometry(1, 14, 8), [0, 0.655, -0.22], [0, 0, 0], [0.235, 0.035, 0.44]));
  b.add('dark', loft([[-0.02, 0.2, 0.6, 0.79], [0.22, 0.17, 0.6, 0.84]], 3, 10));
  b.add('helmet', xf(new THREE.SphereGeometry(0.135, 16, 12), [0, 0.79, -0.19], [0, 0, 0], [0.94, 1.02, 1.1]));
  b.add('visor', xf(
    new THREE.SphereGeometry(0.139, 12, 3, Math.PI * 1.5 - 1.05, 2.1, 1.2, 0.5),
    [0, 0.79, -0.19], [0, 0, 0], [0.95, 1.02, 1.1]
  ));
  b.add('carbon', box(0.5, 0.12, 0.2, [0, 0.64, -0.02])); // shoulders
  // Airbox, engine cover and shark fin
  b.add('dark', loft([[0.2, 0.105, 0.8, 0.945], [0.235, 0.105, 0.8, 0.945]], 2.2, 12));
  b.add('primary', loft([
    [0.215, 0.125, 0.66, 0.965], [0.5, 0.2, 0.5, 0.955], [0.9, 0.235, 0.3, 0.87], [1.35, 0.19, 0.24, 0.72],
    [1.8, 0.12, 0.22, 0.55], [2.12, 0.07, 0.24, 0.42],
  ], 2.2));
  b.add('secondary', loft([[0.75, 0.012, 0.8, 0.925], [1.4, 0.012, 0.6, 0.915], [2.02, 0.01, 0.44, 0.84]], 5, 8));
  b.add('accent', box(0.11, 0.045, 0.09, [0, 1.0, 0.33])); // T-cam
  for (const side of [-1, 1]) {
    // Sidepods: letterbox inlet, deep undercut, shoulder washing down to the coke-bottle waist
    b.add('dark', loft([[-0.62, 0.2, 0.42, 0.6, side * 0.515], [-0.58, 0.2, 0.42, 0.6, side * 0.515]], 3.4));
    b.add('primary', loft([
      [-0.6, 0.235, 0.39, 0.63, side * 0.51, 0.1], [-0.3, 0.27, 0.27, 0.64, side * 0.52, 0.5],
      [0.2, 0.275, 0.18, 0.62, side * 0.5, 0.62], [0.75, 0.24, 0.13, 0.53, side * 0.42, 0.55],
      [1.25, 0.18, 0.11, 0.4, side * 0.3, 0.35], [1.75, 0.1, 0.12, 0.28, side * 0.17, 0.1],
    ], 2.7));
    b.add('secondary', loft([
      [-0.52, 0.01, 0.44, 0.5, side * 0.765], [0.15, 0.01, 0.4, 0.5, side * 0.787], [0.7, 0.01, 0.35, 0.41, side * 0.668],
    ], 4, 8));
    // Halo rear leg, mirrors, floor edge and fences
    b.add('accent', box(0.15, 0.075, 0.07, [side * 0.53, 0.735, -0.72]));
    b.add('carbon', rod([side * 0.3, 0.62, -0.68], [side * 0.48, 0.72, -0.7], 0.012));
    b.add('carbon', box(0.03, 0.09, 1.7, [side * 0.765, 0.085, 0.35], [0, 0, side * -0.25]));
    b.add('carbon', box(0.018, 0.2, 0.55, [side * 0.6, 0.17, -0.92], [0, side * -0.2, 0]));
    // Suspension wishbones, pushrod / pullrod and track rod
    const front: Array<[Vec3, Vec3]> = [
      [[0.2, 0.46, -1.95], [0.68, 0.5, -1.72]], [[0.23, 0.5, -1.42], [0.68, 0.5, -1.68]],
      [[0.17, 0.22, -1.95], [0.68, 0.2, -1.74]], [[0.22, 0.2, -1.38], [0.68, 0.2, -1.66]],
      [[0.22, 0.55, -1.6], [0.66, 0.24, -1.7]],
    ];
    const rear: Array<[Vec3, Vec3]> = [
      [[0.12, 0.42, 1.45], [0.58, 0.5, 1.68]], [[0.09, 0.4, 1.95], [0.58, 0.5, 1.72]],
      [[0.14, 0.18, 1.4], [0.58, 0.2, 1.66]], [[0.08, 0.2, 2.0], [0.58, 0.2, 1.74]],
      [[0.13, 0.22, 1.6], [0.56, 0.46, 1.7]],
    ];
    for (const [p, q] of [...front, ...rear]) {
      b.add('carbon', rod([p[0] * side, p[1], p[2]], [q[0] * side, q[1], q[2]], 0.02, 0.5));
    }
  }
  const halo = new THREE.CatmullRomCurve3(
    ([[-0.25, 0.7, 0.2], [-0.29, 0.87, 0.0], [-0.27, 0.92, -0.35], [0, 0.915, -0.66], [0.27, 0.92, -0.35], [0.29, 0.87, 0.0],
      [0.25, 0.7, 0.2]] as Vec3[]).map((p) => new THREE.Vector3(...p))
  );
  b.add('carbon', new THREE.TubeGeometry(halo, 28, 0.026, 8));
  b.add('carbon', rod([0, 0.915, -0.66], [0, 0.63, -0.9], 0.02, 1.7));
  // Floor, plank, diffuser, gearbox crash structure
  b.add('carbon', loft([[-1.05, 0.36, 0.045, 0.08], [-0.75, 0.72, 0.045, 0.08], [1.35, 0.74, 0.045, 0.08], [1.5, 0.54, 0.05, 0.085], [1.75, 0.52, 0.06, 0.1]], 8));
  b.add('carbon', loft([[1.7, 0.5, 0.05, 0.11], [2.2, 0.5, 0.2, 0.3]], 8));
  for (const x of [-0.5, -0.17, 0.17, 0.5]) b.add('carbon', box(0.014, 0.2, 0.5, [x, 0.15, 1.97], [-0.18, 0, 0]));
  b.add('carbon', loft([[1.9, 0.075, 0.27, 0.43], [2.36, 0.05, 0.29, 0.6]], 3, 10));
  return b.build();
}

/** Nose cone and 2026 front wing: the assembly that comes away together in a frontal hit. */
function buildFrontWing(): Assembly {
  const b = new AssemblyBuilder();
  b.add('primary', loft([[-2.68, 0.055, 0.17, 0.25], [-2.6, 0.085, 0.155, 0.285], [-2.3, 0.115, 0.17, 0.36], [-1.94, 0.148, 0.19, 0.452]], 2.6));
  b.add('accent', loft([[-2.64, 0.03, 0.225, 0.283], [-2.3, 0.045, 0.32, 0.372], [-1.95, 0.05, 0.42, 0.468]], 4, 8));
  b.add('carbon', foil(1.72, 0.3, 0.024, [0, 0.115, -2.56], 0.04, 0.025, 0.1, -0.03));
  b.add('primary', foil(1.7, 0.2, 0.018, [0, 0.165, -2.36], 0.28, 0.018, 0.08, -0.02));
  b.add('secondary', foil(1.68, 0.15, 0.015, [0, 0.235, -2.22], 0.48, 0.014, 0.07, -0.015));
  for (const side of [-1, 1]) {
    b.add('carbon', rod([side * 0.1, 0.11, -2.5], [side * 0.08, 0.24, -2.44], 0.014, 3));
    b.add('secondary', box(0.018, 0.21, 0.52, [side * 0.868, 0.175, -2.34], [0, side * -0.06, 0]));
    b.add('accent', box(0.02, 0.035, 0.5, [side * 0.87, 0.29, -2.33], [0, side * -0.06, 0]));
    b.add('carbon', box(0.14, 0.012, 0.42, [side * 0.8, 0.065, -2.3])); // footplate
  }
  return b.build();
}

/** 2026 rear wing: three elements between full endplates on a central pylon, and no beam wing below. */
function buildRearWing(): Assembly {
  const b = new AssemblyBuilder();
  b.add('carbon', foil(0.96, 0.26, 0.026, [0, 0.8, 2.2], -0.1, 0.03));
  b.add('primary', foil(0.96, 0.17, 0.02, [0, 0.875, 2.4], -0.5, 0.016));
  b.add('secondary', foil(0.96, 0.12, 0.016, [0, 0.965, 2.51], -0.8, 0.01));
  b.add('accent', box(0.94, 0.012, 0.016, [0, 1.012, 2.555]));
  for (const side of [-1, 1]) {
    b.add('primary', box(0.02, 0.36, 0.54, [side * 0.49, 0.84, 2.31]));
    b.add('carbon', box(0.02, 0.34, 0.34, [side * 0.48, 0.5, 2.38], [0, 0, side * 0.06]));
    b.add('accent', box(0.024, 0.035, 0.54, [side * 0.49, 1.0, 2.31]));
  }
  b.add('carbon', rod([0, 0.42, 2.1], [0, 0.8, 2.22], 0.02, 3.2));
  return b.build();
}

/** Tyre, coloured sidewall band, rim and spokes, axle along X. `outer` faces are identical, so one wheel fits both sides. */
function buildWheel(r: number, w: number, wet = false): Assembly {
  const b = new AssemblyBuilder();
  const axle: Vec3 = [0, 0, Math.PI / 2];
  const h = w / 2;
  const rim = 0.238;
  const profile: Array<[number, number]> = [
    [rim, -h * 0.82], [rim + 0.02, -h * 0.97], [r - 0.045, -h], [r - 0.012, -h * 0.9], [r, -h * 0.68],
    [r, h * 0.68], [r - 0.012, h * 0.9], [r - 0.045, h], [rim + 0.02, h * 0.97], [rim, h * 0.82],
  ];
  b.add('rubber', xf(new THREE.LatheGeometry(profile.map(([x, y]) => new THREE.Vector2(x, y)), 28), [0, 0, 0], axle));
  b.add('dark', xf(new THREE.CylinderGeometry(rim, rim, w * 0.72, 24, 1), [0, 0, 0], axle));
  for (const side of [-1, 1]) {
    const face = side * Math.PI / 2;
    b.add(wet ? 'intermediate' : 'soft', xf(new THREE.RingGeometry(r - 0.066, r - 0.046, 28), [side * (h + 0.003), 0, 0], [0, face, 0]));
    b.add('metal', xf(new THREE.RingGeometry(rim - 0.016, rim + 0.004, 28), [side * h * 0.84, 0, 0], [0, face, 0]));
    for (let k = 0; k < 5; k++) {
      const a = (k / 5) * Math.PI * 2;
      b.add('metal', box(0.012, rim * 0.9, 0.034, [side * h * 0.78, Math.cos(a) * rim * 0.5, Math.sin(a) * rim * 0.5], [a, 0, 0]));
    }
    b.add('soft', xf(new THREE.CylinderGeometry(0.028, 0.034, 0.03, 8), [side * h * 0.82, 0, 0], axle));
  }
  return b.build();
}

interface SharedCarParts {
  chassis: Assembly;
  frontWing: Assembly;
  rearWing: Assembly;
  frontWheel: THREE.BufferGeometry;
  rearWheel: THREE.BufferGeometry;
  interFront: THREE.BufferGeometry;
  interRear: THREE.BufferGeometry;
  wheelMat: THREE.Material;
  bodyMat: THREE.Material;
  decalMat: THREE.Material | null;
  rainLight: THREE.BufferGeometry;
  wingLights: THREE.BufferGeometry;
}

let sharedCache: SharedCarParts | null = null;

/** Glossy clearcoat over the paint; bare carbon (the near-black vertex colours) stays satin. */
function createBodyMaterial(): THREE.Material {
  const mat = new THREE.MeshPhysicalMaterial({
    vertexColors: true, roughness: 0.42, metalness: 0.12, clearcoat: 1, clearcoatRoughness: 0.07,
  });
  mat.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <lights_physical_fragment>',
      /* glsl */ `#include <lights_physical_fragment>
      float painted = smoothstep( 0.014, 0.05, max( vColor.r, max( vColor.g, vColor.b ) ) );
      material.clearcoat *= mix( 0.12, 1.0, painted );
      material.roughness = mix( 0.62, material.roughness, painted );`
    );
  };
  return mat;
}

/** Race numbers and driver codes, one row per driver: [number | code] */
function createDecalMaterial(): THREE.Material | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 128 * DRIVERS.length;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  ctx.font = 'italic 900 104px system-ui, sans-serif';
  DRIVERS.forEach((d, i) => {
    const dark = new THREE.Color(d.livery.secondary).getHSL({ h: 0, s: 0, l: 0 }).l > 0.6;
    [String(d.number), d.code].forEach((text, k) => {
      ctx.lineWidth = 12;
      ctx.strokeStyle = k === 0 || !dark ? '#101216' : '#ffffff';
      ctx.fillStyle = k === 0 || !dark ? '#ffffff' : '#101216';
      ctx.strokeText(text, 128 + k * 256, 68 + i * 128, 230);
      ctx.fillText(text, 128 + k * 256, 68 + i * 128, 230);
    });
  });
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 4;
  return new THREE.MeshStandardMaterial({
    map, transparent: true, alphaTest: 0.35, roughness: 0.4, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
  });
}

function getSharedParts(): SharedCarParts {
  if (sharedCache) return sharedCache;
  const noLivery: Livery = { primary: '#fff', secondary: '#fff', accent: '#fff', helmet: '#fff' };
  const led = (parts: THREE.BufferGeometry[]): THREE.BufferGeometry => {
    const merged = mergeGeometries(parts, false)!;
    for (const p of parts) p.dispose();
    return merged;
  };
  sharedCache = {
    chassis: buildChassis(),
    frontWing: buildFrontWing(),
    rearWing: buildRearWing(),
    interFront: paintAssembly(buildWheel(FRONT_R, FRONT_W, true), noLivery),
    interRear: paintAssembly(buildWheel(REAR_R, REAR_W, true), noLivery),
    frontWheel: paintAssembly(buildWheel(FRONT_R, FRONT_W), noLivery),
    rearWheel: paintAssembly(buildWheel(REAR_R, REAR_W), noLivery),
    wheelMat: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.72, metalness: 0.1 }),
    bodyMat: createBodyMaterial(),
    decalMat: createDecalMaterial(),
    rainLight: led([box(0.07, 0.3, 0.03, [0, 0.44, 2.375])]), // FIA vertical rain light on the crash structure
    wingLights: led([-1, 1].map((side) => box(0.022, 0.26, 0.02, [side * 0.49, 0.84, 2.588]))),
  };
  return sharedCache;
}

/** Number on the nose, driver code on both flanks of the shark fin. */
function buildDecals(row: number): THREE.BufferGeometry {
  const quad = (w: number, h: number, col: number, pos: Vec3, rot: Vec3): THREE.BufferGeometry => {
    const geo = new THREE.PlaneGeometry(w, h);
    const uv = geo.attributes.uv as THREE.BufferAttribute;
    for (let i = 0; i < uv.count; i++) {
      uv.setXY(i, (col + uv.getX(i)) / 2, 1 - (row + 1 - uv.getY(i)) / DRIVERS.length);
    }
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(...rot, 'YXZ'));
    geo.applyMatrix4(new THREE.Matrix4().compose(new THREE.Vector3(...pos), q, new THREE.Vector3(1, 1, 1)));
    return geo;
  };
  const merged = [
    quad(0.4, 0.2, 1, [0.018, 0.775, 1.42], [0, Math.PI / 2, 0]),
    quad(0.4, 0.2, 1, [-0.018, 0.775, 1.42], [0, -Math.PI / 2, 0]),
    quad(0.34, 0.2, 0, [0, 0.632, -1.32], [-Math.PI / 2 - 0.19, 0, 0]),
  ];
  const geo = mergeGeometries(merged, false)!;
  for (const g of merged) g.dispose();
  return geo;
}

function buildCar(driver: AIDriver): CarState {
  const shared = getSharedParts();
  const root = new THREE.Group();
  root.name = `AICar_${driver.code}`;
  root.rotation.order = 'YXZ';

  const addBody = (assembly: Assembly): THREE.Mesh => {
    const mesh = new THREE.Mesh(paintAssembly(assembly, driver.livery), shared.bodyMat);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    root.add(mesh);
    return mesh;
  };
  addBody(shared.chassis);
  const frontWing = addBody(shared.frontWing);
  const rearWing = addBody(shared.rearWing);
  if (shared.decalMat) root.add(new THREE.Mesh(buildDecals(DRIVERS.indexOf(driver)), shared.decalMat));

  // Unlit, so they glow at night
  const ledMat = new THREE.MeshBasicMaterial({ color: 0x6a0808, toneMapped: false });
  root.add(new THREE.Mesh(shared.rainLight, ledMat));
  rearWing.add(new THREE.Mesh(shared.wingLights, ledMat));

  const wheelPivots: THREE.Object3D[] = [];
  const spinners: THREE.Mesh[] = [];
  for (const front of [true, false]) {
    for (const side of [-1, 1]) {
      const pivot = new THREE.Group();
      pivot.position.set(side * (front ? FRONT_X : REAR_X), front ? FRONT_R : REAR_R, (front ? -0.5 : 0.5) * WHEELBASE);
      pivot.rotation.order = 'ZYX'; // camber (Z) applied outside steering
      const wheel = new THREE.Mesh(front ? shared.frontWheel : shared.rearWheel, shared.wheelMat);
      wheel.castShadow = true;
      pivot.add(wheel);
      root.add(pivot);
      wheelPivots.push(pivot);
      spinners.push(wheel);
    }
  }

  return {
    driver,
    colorHex: new THREE.Color(driver.livery.primary).getHex(),
    root,
    frontWing,
    rearWing,
    wheelPivots,
    spinners,
    ledMat,
    s: 0,
    lap: 1,
    lat: 0,
    latVel: 0,
    v: 0,
    accel: 0,
    nodeIdx: 0,
    heading: 0,
    trackYaw: 0,
    steer: 0,
    wheelAngle: 0,
    blinkT: 0,
    passSide: 0,
    launchDelay: 0,
    damage: 0,
    wingLost: false,
    wheelDamaged: false,
    wheels: ['ok', 'ok', 'ok', 'ok'],
    spinTimer: 0,
    spinDuration: 1,
    spinAngle: 0,
    spinFull: false,
    spinYaw: 0,
    latOffsetVel: 0,
    smokeLevel: 0,
    smokeAccum: 0,
    hitCooldown: 0,
    x: 0,
    z: 0,
  };
}
