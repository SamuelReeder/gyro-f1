import * as THREE from 'three';
import { Circuit, TrackSample } from './Circuit';
import {
  DamageMode,
  CarDamageState,
  ImpactEvent,
  DetachedPartTag,
  createHealthyDamageState,
  applyImpactToDamage,
  DETACH_THRESHOLD,
  WHEEL_DETACH_THRESHOLD,
} from './DamageModel';
import {
  TireCompound,
  TireThermalState,
  ERSState,
  createFreshTireState,
  createFreshErsState,
  stepTireThermal,
  stepErs,
} from './TireERSModel';

export type { DamageMode, CarDamageState, ImpactEvent, DetachedPartTag };
export type { TireCompound, TireThermalState, ERSState };

export type TcLevel = 'off' | 'med' | 'full';
export type BrakingAssistLevel = 'off' | 'low' | 'high';
export type WeatherMode = 'dry' | 'wet';

export interface PhysicsSettings {
  autoShift: boolean;
  tractionControl: TcLevel;
  abs: boolean;
  brakingAssist: BrakingAssistLevel;
  steeringAssist: boolean;
  damageMode: DamageMode; // 'off' | 'reduced' | 'sim' (default 'sim')
  tireCompound: TireCompound; // 'soft' | 'medium' | 'hard' (default 'soft')
  weather: WeatherMode; // 'dry' | 'wet' (default 'dry')
}

export type AeroBalance = 'low' | 'balanced' | 'high';

/** Garage setup, adjustable live from the Pit Wall. */
export interface CarSetup {
  aeroBalance: AeroBalance;
  brakeBias: number; // % front, BRAKE_BIAS_RANGE
  diffLock: number; // % on-throttle lock, DIFF_LOCK_RANGE
}

export const BRAKE_BIAS_RANGE = { min: 50, max: 64 } as const;
export const DIFF_LOCK_RANGE = { min: 50, max: 90 } as const;

export const DEFAULT_CAR_SETUP: Readonly<CarSetup> = {
  aeroBalance: 'balanced',
  brakeBias: 56,
  diffLock: 65,
};

/** Wing package multipliers on the baseline downforce and drag coefficients. */
const AERO_PACKAGES: Record<AeroBalance, { downforce: number; drag: number }> = {
  low: { downforce: 0.92, drag: 0.9 }, // Monza spec
  balanced: { downforce: 1, drag: 1 },
  high: { downforce: 1.12, drag: 1.09 }, // Monaco / Silverstone spec
};

export interface WheelTelemetry {
  omega: number; // rad/s
  slipRatio: number;
  slipAngleRad: number;
  loadN: number;
  steerRad: number;
  locked: boolean;
  spinning: boolean;
  onKerb: boolean;
  spinAngle: number; // accumulated visual spin radians
}

export interface CarTelemetry {
  x: number;
  y: number;
  z: number;
  yaw: number;
  speedKmh: number;
  speedMs: number;
  rpm: number;
  maxRpm: number;
  gear: number; // -1 = R, 0 = N, 1..8
  throttleApplied: number;
  brakeApplied: number;
  steerAngleRad: number; // road wheel steer angle
  gLat: number;
  gLong: number;
  pitchVisualRad: number;
  rollVisualRad: number;
  kerbVibration: number;
  drsActive: boolean;
  drsAvailable: boolean;
  peakSlipRatio: number;
  peakSlipAngleDeg: number;
  frontLockup: number; // 0..1
  rearWheelspin: number; // 0..1
  onKerb: boolean;
  offTrack: boolean;
  tcIntervening: boolean;
  absIntervening: boolean;
  shiftPop: number; // brief impulse on gear shift for audio/visual kick
  wheels: [WheelTelemetry, WheelTelemetry, WheelTelemetry, WheelTelemetry]; // FL, FR, RL, RR
  trackSample: TrackSample;
  damage: CarDamageState;
  tires: TireThermalState;
  ers: ERSState;
  weather: WeatherMode;
  slipstream: number; // 0..1 tow from a car ahead
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

/**
 * 240 Hz 4-Wheel Ground-Effect F1 Vehicle Dynamics Model.
 *
 * Coordinate Convention (Car Local Space, right-handed Three.js):
 * - Forward = -Z (so local speed forward `vf > 0` moves along car forward vector)
 * - Right   = +X (so local lateral speed `vr > 0` drifts right)
 * - Up      = +Y
 * - Yaw `yaw` rotates around +Y: yaw = 0 faces -Z; turning RIGHT decreases yaw (clockwise from above).
 */
export class F1Physics {
  public settings: PhysicsSettings = {
    autoShift: true,
    tractionControl: 'full',
    abs: true,
    brakingAssist: 'low',
    steeringAssist: true,
    damageMode: 'sim',
    tireCompound: 'soft',
    weather: 'dry',
  };

  /** Read every physics step, so changes apply immediately. Use applySetup() for unvalidated input. */
  public setup: CarSetup = { ...DEFAULT_CAR_SETUP };

  // F1 Car physical parameters (modern 2025/2026 spec)
  private readonly mass = 798; // kg
  private readonly gravity = 9.81;
  private readonly wheelbase = 3.6; // m
  private readonly cgFrontDist = 1.94; // a: CG to front axle (46% front weight static)
  private readonly cgRearDist = 1.66; // b: CG to rear axle (54% rear weight static)
  private readonly halfTrackF = 0.8; // m
  private readonly halfTrackR = 0.78; // m
  private readonly cgHeight = 0.29; // m
  private readonly yawInertia = 1280; // kg*m^2
  private readonly wheelRadius = 0.36; // 18-inch Pirelli F1 tire (~720mm diameter)
  private readonly wheelInertia = 1.35; // kg*m^2


  private readonly barrierFriction = 0.55; // carbon bodywork vs barrier Coulomb friction

  // Aero parameters (rho * C * A / 2)
  private readonly aeroDownforceK = 2.95; // ~17,800 N downforce at 280 km/h (77.8 m/s)
  private readonly aeroFrontSplit = 0.44;
  private readonly aeroDragK = 0.54; // ~335 km/h top speed
  private readonly aeroDragDrsK = 0.41; // ~355 km/h with DRS
  private readonly slipstreamDragCut = 0.22; // max drag reduction in a full tow
  private readonly dirtyAirFrontLoss = 0.08; // max front downforce loss in a full tow

  // Steering: ±180° steering wheel maps to ±21° front road wheel lock (authentic ~8.6:1 F1 rack)
  private readonly maxRoadSteerRad = (21.5 * Math.PI) / 180;

  // 8-speed F1 seamless-shift gearbox + Reverse (calibrated for ~345 km/h in 8th gear)
  private readonly finalDrive = 4.85;
  private readonly gearRatios: Record<number, number> = {
    [-1]: -3.0,
    0: 0,
    1: 2.85,
    2: 2.3,
    3: 1.9,
    4: 1.6,
    5: 1.38,
    6: 1.21,
    7: 1.08,
    8: 0.97,
  };

  public readonly idleRpm = 4500;
  public readonly maxRpm = 13200;

  // Dynamic state
  private x = 0;
  private y = 0;
  private z = 0;
  private yaw = 0;
  private vf = 0; // forward velocity (m/s)
  private vr = 0; // rightward lateral velocity (m/s)
  private yawRate = 0; // rad/s (+ = turning right / clockwise from above)

  // Filtered accelerations for realistic weight transfer without algebraic loop
  private axFilt = 0; // forward accel (m/s^2)
  private ayFilt = 0; // rightward accel (m/s^2)

  // 4 wheels: 0=FL, 1=FR, 2=RL, 3=RR
  private wheelOmega: [number, number, number, number] = [0, 0, 0, 0];
  private wheelSpinAngle: [number, number, number, number] = [0, 0, 0, 0];

  private gear = 1;
  private rpm = 4800;
  private shiftCutTimer = 0;
  private manualOverrideTimer = 0;
  private shiftPop = 0;

  private drsActive = false;
  private pitchVisual = 0;
  private rollVisual = 0;
  private kerbPhase = 0;
  private lastTrackIdx = -1;

  // Smooth filtered assist & hydraulic brake envelopes (prevents 240Hz throttle/brake stutter!)
  private tcCutSmoothed = 0;
  private autoBrakeSmoothed = 0;
  private brakePressureSmoothed = 0;

  public telemetry: CarTelemetry;
  private circuit: Circuit;

  constructor(circuit: Circuit) {
    this.circuit = circuit;
    this.telemetry = this.createEmptyTelemetry();
    this.resetToStart();
  }

  public setCircuit(circuit: Circuit): void {
    this.circuit = circuit;
    this.resetToStart();
  }

  private createEmptyTelemetry(): CarTelemetry {
    const mkWheel = (): WheelTelemetry => ({
      omega: 0,
      slipRatio: 0,
      slipAngleRad: 0,
      loadN: 1950,
      steerRad: 0,
      locked: false,
      spinning: false,
      onKerb: false,
      spinAngle: 0,
    });
    return {
      x: 0,
      y: 0,
      z: 0,
      yaw: 0,
      speedKmh: 0,
      speedMs: 0,
      rpm: this.idleRpm,
      maxRpm: this.maxRpm,
      gear: 1,
      throttleApplied: 0,
      brakeApplied: 0,
      steerAngleRad: 0,
      gLat: 0,
      gLong: 0,
      pitchVisualRad: 0,
      rollVisualRad: 0,
      kerbVibration: 0,
      drsActive: false,
      drsAvailable: false,
      peakSlipRatio: 0,
      peakSlipAngleDeg: 0,
      frontLockup: 0,
      rearWheelspin: 0,
      onKerb: false,
      offTrack: false,
      tcIntervening: false,
      absIntervening: false,
      shiftPop: 0,
      wheels: [mkWheel(), mkWheel(), mkWheel(), mkWheel()],
      trackSample: this.circuit.samplePoint(0, 0),
      damage: createHealthyDamageState(),
      tires: createFreshTireState(this.settings.tireCompound),
      ers: createFreshErsState(),
      weather: this.settings.weather,
      slipstream: 0,
    };
  }

  public resetToStart(): void {
    const start = this.circuit.getStartTransform();
    this.x = start.pos.x;
    this.y = start.pos.y;
    this.z = start.pos.z;
    this.yaw = start.yaw;
    this.vf = 0;
    this.vr = 0;
    this.yawRate = 0;
    this.axFilt = 0;
    this.ayFilt = 0;
    this.wheelOmega = [0, 0, 0, 0];
    this.gear = 1;
    this.rpm = this.idleRpm;
    this.shiftCutTimer = 0;
    this.manualOverrideTimer = 0;
    this.drsActive = false;
    this.pitchVisual = 0;
    this.rollVisual = 0;
    this.tcCutSmoothed = 0;
    this.autoBrakeSmoothed = 0;
    this.brakePressureSmoothed = 0;
    this.lastTrackIdx = -1;
    this.telemetry.damage = createHealthyDamageState();
    this.telemetry.tires = createFreshTireState(this.settings.tireCompound);
    this.telemetry.ers = createFreshErsState();
    this.telemetry.slipstream = 0;
    const sample = this.circuit.samplePoint(this.x, this.z);
    this.lastTrackIdx = sample.index;
    this.telemetry.trackSample = sample;
    this.telemetry.x = this.x;
    this.telemetry.y = this.y;
    this.telemetry.z = this.z;
    this.telemetry.yaw = this.yaw;
  }

  public resetToNearestTrack(): void {
    const sample = this.circuit.samplePoint(this.x, this.z, this.lastTrackIdx, this.y);
    this.x = sample.center.x;
    this.y = sample.center.y;
    this.z = sample.center.z;
    this.yaw = Math.atan2(-sample.tangent.x, -sample.tangent.z);
    this.vf = Math.max(0, Math.min(this.vf, 15));
    this.vr = 0;
    this.yawRate = 0;
    const w = this.vf / this.wheelRadius;
    this.wheelOmega = [w, w, w, w];
    this.gear = Math.max(1, Math.min(this.gear, 2));
    this.drsActive = false;
    this.brakePressureSmoothed = 0;
    this.telemetry.damage = createHealthyDamageState();
  }

  public shiftUp(): void {
    if (this.gear < 8) {
      this.gear += 1;
      if (this.gear === 0) this.gear = 1;
      this.shiftCutTimer = 0.045;
      this.shiftPop = 1.0;
      this.manualOverrideTimer = 3.5;
    }
  }

  public shiftDown(): void {
    if (this.gear > 1) {
      // Prevent catastrophic mechanical over-rev
      const nextRatio = this.gearRatios[this.gear - 1];
      const rearSpeed = Math.max(0, this.vf);
      const projectedRpm = (rearSpeed / this.wheelRadius) * Math.abs(nextRatio) * this.finalDrive * (60 / (2 * Math.PI));
      if (projectedRpm < this.maxRpm + 700) {
        this.gear -= 1;
        this.shiftCutTimer = 0.04;
        this.shiftPop = 0.85;
        this.manualOverrideTimer = 3.5;
      }
    } else if (this.gear === 1 && this.vf < 2.0) {
      this.gear = -1; // Reverse
      this.manualOverrideTimer = 4.0;
    }
  }

  public toggleDrs(): void {
    if (this.telemetry.drsAvailable) {
      this.drsActive = !this.drsActive;
    }
  }

  /** Merges a partial setup: numbers are clamped to their range, invalid fields are ignored. */
  public applySetup(patch: Partial<Record<keyof CarSetup, unknown>>): void {
    const { aeroBalance: aero, brakeBias, diffLock } = patch;
    if (aero === 'low' || aero === 'balanced' || aero === 'high') this.setup.aeroBalance = aero;
    if (typeof brakeBias === 'number' && Number.isFinite(brakeBias)) {
      this.setup.brakeBias = clamp(brakeBias, BRAKE_BIAS_RANGE.min, BRAKE_BIAS_RANGE.max);
    }
    if (typeof diffLock === 'number' && Number.isFinite(diffLock)) {
      this.setup.diffLock = clamp(diffLock, DIFF_LOCK_RANGE.min, DIFF_LOCK_RANGE.max);
    }
  }

  /** Fit a fresh, blanket-warmed set of the given compound. */
  public setTireCompound(compound: TireCompound): void {
    this.settings.tireCompound = compound;
    this.telemetry.tires = createFreshTireState(compound);
  }

  /** Toggle 2026 MGU-K Manual Override (overtake) mode. */
  public toggleErsOvertake(): void {
    const ers = this.telemetry.ers;
    ers.overtakeActive = !ers.overtakeActive && ers.battery > 0.02;
  }

  /** Tow strength (0..1) from a car ahead; holds until the next call. */
  public setExternalSlipstream(factor: number): void {
    this.telemetry.slipstream = clamp(factor, 0, 1);
  }

  /**
   * Resolves contact with another car of equal mass. The normal points from the other car toward this one;
   * `relSpeedMs` is the closing speed along it (0 = resting contact: push-out only).
   */
  public applyExternalCollision(
    pushX: number,
    pushZ: number,
    normalX: number,
    normalZ: number,
    relSpeedMs: number,
    hitWorldX: number,
    hitWorldY: number,
    hitWorldZ: number
  ): void {
    const sinY = Math.sin(this.yaw);
    const cosY = Math.cos(this.yaw);
    const dx = hitWorldX - this.x;
    const dz = hitWorldZ - this.z;
    const localImpactFwd = dx * -sinY + dz * -cosY;
    const localImpactX = dx * cosY + dz * -sinY;
    const t = this.telemetry;

    this.x += pushX;
    this.z += pushZ;
    t.x = this.x;
    t.z = this.z;
    if (!(relSpeedMs > 0)) return;

    const nF = normalX * -sinY + normalZ * -cosY;
    const nR = normalX * cosY + normalZ * -sinY;
    const restitution = clamp(0.4 - relSpeedMs * 0.0055, 0.14, 0.4);
    const invMass = 1 / this.mass;
    const armN = localImpactFwd * nR - localImpactX * nF; // yaw lever (+ = clockwise)
    const jN = ((1 + restitution) * relSpeedMs) / (2 * invMass + (armN * armN) / this.yawInertia);
    // Off-centre hits mostly spin the car; still shed half the closing speed so the cars separate
    const dvN = Math.max(jN * invMass, relSpeedMs * 0.5);
    this.vf += nF * dvN;
    this.vr += nR * dvN;
    this.yawRate = clamp(this.yawRate + ((armN * jN) / this.yawInertia) * 1.15, -9, 9);
    t.speedMs = Math.hypot(this.vf, this.vr);
    t.speedKmh = Math.abs(this.vf) * 3.6;

    const imp = applyImpactToDamage(
      t.damage,
      this.settings.damageMode,
      relSpeedMs,
      localImpactX,
      localImpactFwd,
      { x: hitWorldX, y: hitWorldY, z: hitWorldZ },
      { x: normalX, z: normalZ }
    );
    if (imp && imp.detachedParts.some((p) => p.startsWith('wheel'))) {
      const spinSign = localImpactX >= 0 ? 1 : -1;
      this.yawRate = clamp(this.yawRate + spinSign * clamp(relSpeedMs * 0.09, 1.4, 3.2), -9, 9);
    }
  }

  /** Engine torque curve (N·m) for 1.6L V6 Turbo-Hybrid + MGU-K (~1000 hp peak) */
  private getEngineTorqueNm(rpm: number): number {
    const r = clamp(rpm, this.idleRpm, this.maxRpm);
    // Flat-ish electric MGU-K boosted torque across mid-high rev range (~745 kW at 11,500 RPM)
    if (r < 6500) {
      return 390 + ((r - this.idleRpm) / 2000) * 165;
    }
    if (r < 11400) {
      return 555 + Math.sin(((r - 6500) / 4900) * Math.PI) * 55;
    }
    // Taper gently toward rev limiter
    const t = (r - 11400) / (this.maxRpm - 11400);
    return 555 * (1 - 0.3 * t);
  }

  /**
   * Combined-slip Pacejka-inspired Magic Formula curve.
   * Returns normalized force [0 .. ~1.0] as function of normalized slip magnitude `s`.
   */
  private pacejkaNormalized(s: number): number {
    // Tuned for slick F1 tires: crisp bite with progressive, catchable breakaway past the peak
    const B = 1.42;
    const C = 1.32;
    const E = -0.25;
    const x = B * s;
    const raw = Math.sin(C * Math.atan(x - E * (x - Math.atan(x))));
    return raw;
  }

  /** Test surviving bodywork against the same banked, flared wall segments as TrackBuilder. */
  private wallContact(sample: TrackSample, sinY: number, cosY: number) {
    if (Math.abs(sample.lateralOffset) < this.circuit.halfWidth - 3.8) return null;
    const side = sample.lateralOffset > 0 ? 1 : -1;
    const nodes = this.circuit.nodes;
    const d = this.telemetry.damage;
    const nose = d.noseCone < DETACH_THRESHOLD;
    let penetration = 0;
    let hitR = 0, hitF = 0, nx = 0, nz = 0;
    let sx = 0, sz = 0, tx = 0, tz = 0, length = 0;
    const testPoint = (r: number, f: number) => {
      const x = this.x + cosY * r - sinY * f - sx;
      const z = this.z - sinY * r - cosY * f - sz;
      const along = x * tx + z * tz;
      if (along < -0.04 || along > length + 0.04) return;
      const depth = side * (z * tx - x * tz);
      if (depth <= penetration) return;
      penetration = depth;
      hitR = r;
      hitF = f;
      nx = side * tz;
      nz = -side * tx;
    };
    for (let offset = -3; offset < 3; offset++) {
      const i = (sample.index + offset + nodes.length) % nodes.length;
      const a = nodes[i], b = nodes[(i + 1) % nodes.length];
      const da = side === 1 ? a.rightBarrierDist + 0.5 : -a.leftBarrierDist - 0.5;
      const db = side === 1 ? b.rightBarrierDist + 0.5 : -b.leftBarrierDist - 0.5;
      sx = a.pos.x + a.right.x * da;
      sz = a.pos.z + a.right.z * da;
      tx = b.pos.x + b.right.x * db - sx;
      tz = b.pos.z + b.right.z * db - sz;
      length = Math.hypot(tx, tz);
      if (length < 0.01) continue;
      tx /= length;
      tz /= length;
      // Very tight hairpins can fold the outer runoff ribbon back on itself.
      if (tx * a.tangent.x + tz * a.tangent.z <= 0) continue;
      const clearance = side * ((this.x - sx) * tz - (this.z - sz) * tx);
      if (clearance > 3.8 || clearance < -0.75) continue;

      testPoint(0, nose ? 3.62 : 2.45);
      testPoint(0, -2.05);
      for (let sign = -1; sign <= 1; sign += 2) {
        const left = sign === -1;
        if (nose && (left ? d.frontWingLeft : d.frontWingRight) < DETACH_THRESHOLD)
          testPoint(sign * 0.95, 3.48);
        if (!(left ? d.wheelDetachedFL : d.wheelDetachedFR))
          testPoint(sign * 0.95, 1.90);
        if (!(left ? d.wheelDetachedRL : d.wheelDetachedRR))
          testPoint(sign * 0.95, -1.50);
        if (d.rearWing < DETACH_THRESHOLD) testPoint(sign * 0.52, -2.04);
        testPoint(sign * 0.79, 0);
      }
    }
    if (!penetration) {
      // Recover a car already pushed through the boundary by another car.
      if (!(sample.wallPenetration > 0.5)) return null;
      nx = sample.wallPushDirX;
      nz = sample.wallPushDirZ;
      penetration = sample.wallPenetration - 0.5;
    }
    // A square nose strike and a parallel side swipe load the car symmetrically.
    const alignment = -sinY * nx - cosY * nz;
    if (Math.abs(alignment) > 0.998 && Math.abs(hitF) > 2) hitR = 0;
    if (Math.abs(alignment) < 0.01) hitF = 0;
    return { nx, nz, penetration, hitR, hitF };
  }

  public step(dt: number, steerNorm: number, throttleIn: number, brakeIn: number): void {
    const sample = this.circuit.samplePoint(this.x, this.z, this.lastTrackIdx, this.y);
    this.lastTrackIdx = sample.index;

    // Decay micro-crunch hitstop timer so severe impacts never lock up physics or rendering
    if (this.telemetry.damage.hitstopSec > 0) {
      this.telemetry.damage.hitstopSec = Math.max(0, this.telemetry.damage.hitstopSec - dt);
    }

    // --- Driving Assists (Braking Assist & Steering Assist) ---
    let assistedThrottle = throttleIn;
    let assistedBrake = brakeIn;
    let assistedSteer = steerNorm;
    const wet = this.settings.weather === 'wet';

    if (this.settings.brakingAssist !== 'off' && this.vf > 12) {
      const nodes = this.circuit.nodes;
      const n = nodes.length;
      const isHigh = this.settings.brakingAssist === 'high';
      // Dynamic speed-proportional braking lookahead so heavy chicanes & hairpins brake in time
      const lookMax = clamp(Math.round(this.vf * (isHigh ? 0.16 : 0.12)), 4, 15);
      let requiredBrake = 0;
      const wetMulBrake = wet ? 0.85 : 1;
      const paceMul = isHigh ? 0.94 : 1.06;
      const comfortDecel = (isHigh ? 17.5 : 22.0) * wetMulBrake; // m/s^2 target deceleration

      for (let step = 2; step <= lookMax; step++) {
        const idx = (sample.index + step) % n;
        const targetSpd = nodes[idx].idealSpeedMs * paceMul * wetMulBrake;
        if (this.vf > targetSpd + 1.0) {
          const distM = Math.max(8, step * 10);
          const neededDecel = (this.vf * this.vf - targetSpd * targetSpd) / (2 * distM);
          const ratio = clamp((neededDecel - comfortDecel * 0.45) / comfortDecel, 0, 1);
          if (ratio > requiredBrake) requiredBrake = ratio;
        }
      }

      const targetAutoBrake = clamp(requiredBrake, 0, isHigh ? 0.95 : 0.78);
      const bAlpha = 1 - Math.exp(-dt / (targetAutoBrake > this.autoBrakeSmoothed ? 0.055 : 0.14));
      this.autoBrakeSmoothed += (targetAutoBrake - this.autoBrakeSmoothed) * bAlpha;

      assistedBrake = Math.max(assistedBrake, this.autoBrakeSmoothed);
      assistedThrottle *= clamp(1 - this.autoBrakeSmoothed * 1.35, 0, 1);
    } else {
      this.autoBrakeSmoothed = 0;
    }

    if (this.settings.steeringAssist && this.vf > 5) {
      // Smooth heading alignment + proactive track-edge guard (stays natural and never fights hard turns)
      const nodes = this.circuit.nodes;
      const lookNode = nodes[(sample.index + 2) % nodes.length];
      const trackYaw = Math.atan2(-lookNode.tangent.x, -lookNode.tangent.z);
      let yawErr = trackYaw - this.yaw;
      while (yawErr > Math.PI) yawErr -= Math.PI * 2;
      while (yawErr < -Math.PI) yawErr += Math.PI * 2;
      const alignNudge = clamp(-yawErr * 0.65, -0.45, 0.45);

      const safeHalf = this.circuit.halfWidth * 0.56;
      let edgeNudge = 0;
      if (Math.abs(sample.lateralOffset) > safeHalf) {
        const excess = (Math.abs(sample.lateralOffset) - safeHalf) / 4.2;
        edgeNudge = -Math.sign(sample.lateralOffset) * clamp(excess * 0.55, 0, 0.58);
      }

      assistedSteer = clamp(assistedSteer + alignNudge * 0.58 + edgeNudge * 0.68, -1, 1);
    }

    // Auto-close DRS under braking or outside DRS zone
    const drsAvailable = sample.inDrsZone && this.vf > 35;
    if (!drsAvailable || assistedBrake > 0.08) {
      this.drsActive = false;
    }

    this.shiftCutTimer = Math.max(0, this.shiftCutTimer - dt);
    this.manualOverrideTimer = Math.max(0, this.manualOverrideTimer - dt);
    this.shiftPop = Math.max(0, this.shiftPop - dt * 10);

    // Reverse logic when stopped in Auto mode
    if (this.settings.autoShift && this.manualOverrideTimer <= 0) {
      if (this.gear === -1 && assistedThrottle > 0.1) {
        this.gear = 1;
      }
    }

    // Engine RPM from rear axle average speed + clutch slip at launch
    const avgRearOmega = (this.wheelOmega[2] + this.wheelOmega[3]) * 0.5;
    const gearRatio = this.gearRatios[this.gear] ?? 0;
    const totalRatio = Math.abs(gearRatio) * this.finalDrive;
    const wheelLinkedRpm = Math.abs(avgRearOmega) * totalRatio * (60 / (2 * Math.PI));

    // Clutch engagement smoothly blends launch RPM into locked driveline
    const launchSlip = clamp(1 - Math.abs(this.vf) / 14, 0, 1);
    const clutchTargetRpm = this.idleRpm + assistedThrottle * 5800;
    const targetRpm =
      this.gear === 0
        ? this.idleRpm + assistedThrottle * (this.maxRpm - this.idleRpm)
        : Math.max(wheelLinkedRpm, this.idleRpm + launchSlip * (clutchTargetRpm - this.idleRpm));

    this.rpm += (clamp(targetRpm, this.idleRpm, this.maxRpm) - this.rpm) * Math.min(1, dt * 28);

    // Automatic shifting (unless user recently tapped manual shift paddles)
    if (this.settings.autoShift && this.manualOverrideTimer <= 0 && this.shiftCutTimer <= 0 && this.gear >= 1) {
      // Rear wheelspin can hit the limiter while the car has barely moved.
      // Require enough road speed to sustain the next ratio before upshifting.
      const roadRpm = Math.abs(this.vf) / this.wheelRadius * totalRatio * 60 / (2 * Math.PI);
      if (this.rpm > 12350 && roadRpm > 10500 && this.gear < 8 && assistedThrottle > 0.25) {
        this.gear += 1;
        this.shiftCutTimer = 0.042;
        this.shiftPop = 1.0;
      } else if (this.gear > 1) {
        // Smart downshift threshold (higher under heavy braking for engine braking!)
        const downThresh = assistedBrake > 0.35 ? 8700 : 7200;
        const lowerRatio = this.gearRatios[this.gear - 1] * this.finalDrive;
        const lowerRpm = Math.max(0, avgRearOmega) * lowerRatio * (60 / (2 * Math.PI));
        if (this.rpm < downThresh && lowerRpm < 11600) {
          this.gear -= 1;
          this.shiftCutTimer = 0.038;
          this.shiftPop = 0.75;
        }
      }
    }

    // Speed-sensitive road wheel steering: full 21.5° lock in slow hairpins, calmer & rock-stable at 300+ km/h
    const speedNormSteer = clamp((Math.abs(this.vf) - 22) / 68, 0, 1);
    const minHighSpeedScale = this.settings.steeringAssist ? 0.44 : 0.58;
    const speedSteerScale = 1 - speedNormSteer * (1 - minHighSpeedScale);
    // The Fairmont hairpin needs extra rack travel. Fade it out above 50 km/h.
    const hairpinLock = this.circuit.def.id === 'monaco' ? clamp((21 - Math.abs(this.vf)) / 7, 0, 1) * 0.10 : 0;
    const baseSteerRad = clamp(assistedSteer, -1, 1) * (this.maxRoadSteerRad + hairpinLock) * speedSteerScale;
    const ackermannBoost = 1.08;
    const steerFLBase = baseSteerRad < 0 ? baseSteerRad * ackermannBoost : baseSteerRad;
    const steerFRBase = baseSteerRad > 0 ? baseSteerRad * ackermannBoost : baseSteerRad;
    // Bent front suspension / toe links: constant toe offset pulling toward the damaged side
    const damage = this.telemetry.damage;
    const pullRad = damage.steerPull * this.maxRoadSteerRad;
    const steerFL = steerFLBase + pullRad;
    const steerFR = steerFRBase + pullRad;
    const suspDamage: [number, number, number, number] = [
      damage.suspensionFL,
      damage.suspensionFR,
      damage.suspensionRL,
      damage.suspensionRR,
    ];
    const wheelDetachedFlags: [boolean, boolean, boolean, boolean] = [
      damage.wheelDetachedFL,
      damage.wheelDetachedFR,
      damage.wheelDetachedRL,
      damage.wheelDetachedRR,
    ];

    // Aerodynamic forces
    const vSq = this.vf * Math.abs(this.vf);
    const speedSq = this.vf * this.vf;
    const aeroPackage = AERO_PACKAGES[this.setup.aeroBalance];
    const downforceTotal = this.aeroDownforceK * aeroPackage.downforce * speedSq;
    const slipstream = this.telemetry.slipstream;
    const downforceFront =
      downforceTotal * this.aeroFrontSplit * damage.frontAeroMul * (1 - this.dirtyAirFrontLoss * slipstream);
    const downforceRear = downforceTotal * (1 - this.aeroFrontSplit) * damage.rearAeroMul;
    // Wet: standing-water hydrodynamic drag on the tires (+0.08 * v^2)
    const dragForce =
      (((this.drsActive ? this.aeroDragDrsK : this.aeroDragK) * aeroPackage.drag + damage.dragAdd) *
        (1 - this.slipstreamDragCut * slipstream) +
        (wet ? 0.08 : 0)) *
      vSq;

    // Dynamic vertical load transfer (static + aero + longitudinal + lateral)
    const staticFront = this.mass * this.gravity * (this.cgRearDist / this.wheelbase);
    const staticRear = this.mass * this.gravity * (this.cgFrontDist / this.wheelbase);
    const longTransfer = (this.mass * this.axFilt * this.cgHeight) / this.wheelbase;

    const axleFrontLoad = Math.max(300, staticFront + downforceFront - longTransfer);
    const axleRearLoad = Math.max(300, staticRear + downforceRear + longTransfer);

    // Lateral load transfer (52% front roll stiffness / 48% rear)
    const latTransferFront = (this.mass * this.ayFilt * this.cgHeight * 0.52) / (2 * this.halfTrackF);
    const latTransferRear = (this.mass * this.ayFilt * this.cgHeight * 0.48) / (2 * this.halfTrackR);

    // When turning right (ayFilt > 0, accelerating rightward), weight transfers to LEFT wheels!
    // Wait: centripetal accel turning right is +ayFilt (rightward), so inertial force pushes weight LEFT (+FL, +RL)
    const fz: [number, number, number, number] = [
      Math.max(180, axleFrontLoad * 0.5 + latTransferFront), // FL
      Math.max(180, axleFrontLoad * 0.5 - latTransferFront), // FR
      Math.max(180, axleRearLoad * 0.5 + latTransferRear), // RL
      Math.max(180, axleRearLoad * 0.5 - latTransferRear), // RR
    ];

    // Traction Control (Off / Med / Full): smoothly filtered envelope so throttle NEVER chatters!
    // Terminal crash: power unit cut (driver can only coast/brake until Reset Car)
    let effectiveThrottle = this.shiftCutTimer > 0 || damage.terminalCrash ? 0 : assistedThrottle;
    let tcIntervening = false;
    if (this.settings.tractionControl !== 'off' && effectiveThrottle > 0.05 && this.vf > 5) {
      const prevSlipR = Math.max(
        this.telemetry.wheels[2].slipRatio,
        this.telemetry.wheels[3].slipRatio
      );
      const prevLatSlipR = Math.max(
        Math.abs(this.telemetry.wheels[2].slipAngleRad),
        Math.abs(this.telemetry.wheels[3].slipAngleRad)
      );
      const isFull = this.settings.tractionControl === 'full';
      // Wet: intervene slightly earlier (lower peak slip on a wet track)
      const slipThresh = (isFull ? 0.11 : 0.16) * (wet ? 0.85 : 1);
      const latThresh = (isFull ? 0.13 : 0.21) + (wet ? (1.5 * Math.PI) / 180 : 0);
      let targetCut = 0;
      if (prevSlipR > slipThresh || prevLatSlipR > latThresh) {
        const cutLong = clamp((prevSlipR - slipThresh) / (isFull ? 0.16 : 0.22), 0, isFull ? 0.65 : 0.5);
        const cutLat = clamp((prevLatSlipR - latThresh) / 0.16, 0, isFull ? 0.5 : 0.3);
        targetCut = Math.max(cutLong, cutLat);
      }
      const tcAlpha = 1 - Math.exp(-dt / (targetCut > this.tcCutSmoothed ? 0.035 : 0.14));
      this.tcCutSmoothed += (targetCut - this.tcCutSmoothed) * tcAlpha;
      if (this.tcCutSmoothed > 0.03) {
        effectiveThrottle *= 1 - this.tcCutSmoothed;
        tcIntervening = true;
      }
    } else {
      this.tcCutSmoothed *= Math.max(0, 1 - dt * 10);
    }

    // Rev limiter cut
    if (this.rpm >= this.maxRpm - 80) {
      effectiveThrottle *= 0.15;
    }

    // 2026 ERS MGU-K: Manual Override deploy / harvest, then add boost torque (P / omega) at the crank,
    // scaled by any TC / shift-cut / rev-limiter throttle reduction
    const ers = this.telemetry.ers;
    stepErs(ers, dt, assistedThrottle, assistedBrake, Math.hypot(this.vf, this.vr));
    const engineOmega = (Math.max(this.rpm, this.idleRpm) * 2 * Math.PI) / 60;
    const ersTorque =
      ers.powerBoostKw > 0 && this.gear >= 1
        ? ((ers.powerBoostKw * 1000) / engineOmega) * clamp(effectiveThrottle / Math.max(assistedThrottle, 1e-3), 0, 1)
        : 0;

    // Engine drive torque delivered to rear axle
    const engineTorque = this.getEngineTorqueNm(this.rpm) * effectiveThrottle + ersTorque;
    const engineBrakeTorque = (1 - effectiveThrottle) * (35 + (this.rpm / this.maxRpm) * 95);
    const driveTorqueTotal =
      this.gear !== 0 && !damage.terminalCrash
        ? (engineTorque - engineBrakeTorque * Math.sign(this.vf || 1)) * gearRatio * this.finalDrive * 0.92
        : 0;

    // Limited-slip differential torque split between RL & RR
    const diffSpeed = this.wheelOmega[2] - this.wheelOmega[3];
    // Setup lock ramps in with throttle, relative to the 65% baseline; coasting keeps the baseline
    const onThrottle = clamp(effectiveThrottle * 2, 0, 1);
    const diffLockMul = 1 + (this.setup.diffLock / DEFAULT_CAR_SETUP.diffLock - 1) * onThrottle;
    const diffLockMax = 550 * diffLockMul;
    const diffLockTorque = clamp(diffSpeed * 42 * diffLockMul, -diffLockMax, diffLockMax);
    const rearTorqueL = driveTorqueTotal * 0.5 - diffLockTorque;
    const rearTorqueR = driveTorqueTotal * 0.5 + diffLockTorque;

    // Smooth hydraulic brake pressure build-up (~42ms to 100 bar, ~18ms release)
    const brakeTau = assistedBrake > this.brakePressureSmoothed ? 0.042 : 0.018;
    this.brakePressureSmoothed += (assistedBrake - this.brakePressureSmoothed) * (1 - Math.exp(-dt / brakeTau));

    // Carbon-carbon F1 brake torque calibrated to authentic F1 braking:
    // ~4.9–5.1G initial hit at 330 km/h tapering to ~2.4–2.5G at low speed (~106–111m / ~2.2s from 330 -> 75 km/h),
    // locking fronts before rears as aero bleeds off (requiring real trail-braking when ABS is off).
    const maxTotalBrakeTorque = 6800 + 0.98 * speedSq; // N·m total across all 4 corners (~15,100 at 330 km/h -> ~7,400 at 90 km/h)
    const brakeBiasFront = this.setup.brakeBias / 100;
    const frontBrakePerWheel = maxTotalBrakeTorque * brakeBiasFront * 0.5 * this.brakePressureSmoothed;
    // Authentic F1 Brake-By-Wire (BBW): automatically trims rear hydraulic caliper pressure to compensate for
    // engine/MGU-K braking torque so rear axle never snaps into early lockup ahead of the fronts!
    const rearEngineBrakeAbs = driveTorqueTotal < 0 && this.vf > 1 ? -driveTorqueTotal : 0;
    const rearBrakeTotalRaw = maxTotalBrakeTorque * (1 - brakeBiasFront) * this.brakePressureSmoothed;
    const rearBrakePerWheel = Math.max(0, rearBrakeTotalRaw - rearEngineBrakeAbs * 0.92) * 0.5;

    // Wheel mounting positions in car local frame: (x = +right, z = +forward for math)
    const wheelCoords: Array<{ x: number; fwd: number; steer: number; driveT: number; brakeT: number }> = [
      { x: -this.halfTrackF, fwd: this.cgFrontDist, steer: steerFL, driveT: 0, brakeT: frontBrakePerWheel },
      { x: this.halfTrackF, fwd: this.cgFrontDist, steer: steerFR, driveT: 0, brakeT: frontBrakePerWheel },
      { x: -this.halfTrackR, fwd: -this.cgRearDist, steer: 0, driveT: rearTorqueL, brakeT: rearBrakePerWheel },
      { x: this.halfTrackR, fwd: -this.cgRearDist, steer: 0, driveT: rearTorqueR, brakeT: rearBrakePerWheel },
    ];

    // Car forward/right unit vectors in world XZ
    const sinY = Math.sin(this.yaw);
    const cosY = Math.cos(this.yaw);
    const fwdWorldX = -sinY;
    const fwdWorldZ = -cosY;
    const rightWorldX = cosY;
    const rightWorldZ = -sinY;

    let sumForceFwd = -dragForce;
    let sumForceRight = 0;
    let sumYawTorque = 0; // + = clockwise (turning right)

    let peakSlipRatio = 0;
    let peakSlipAngle = 0;
    let frontLockup = 0;
    let rearWheelspin = 0;
    let anyKerb = false;
    let absIntervening = false;

    for (let i = 0; i < 4; i++) {
      const wc = wheelCoords[i];

      // Sample per-wheel surface friction (so riding a kerb on the inside tires feels real!)
      const wx = this.x + fwdWorldX * wc.fwd + rightWorldX * wc.x;
      const wz = this.z + fwdWorldZ * wc.fwd + rightWorldZ * wc.x;
      const wSample = this.circuit.samplePoint(wx, wz, sample.index);
      if (wSample.onKerb) anyKerb = true;

      // Wheel hub velocity in car local frame:
      // Turning right (+yawRate): front moves +right (+yawRate * fwd), right-side moves slower (-yawRate * x)
      const vHubFwd = this.vf - this.yawRate * wc.x;
      const vHubRight = this.vr + this.yawRate * wc.fwd;

      // Rotate hub velocity into wheel-aligned frame (steer > 0 rotates wheel clockwise toward +right)
      const cosS = Math.cos(wc.steer);
      const sinS = Math.sin(wc.steer);
      const vLong = vHubFwd * cosS + vHubRight * sinS;
      const vLat = -vHubFwd * sinS + vHubRight * cosS;

      // Slip ratio & slip angle with smooth low-speed regularization (prevents numerical oscillation near 0 m/s)
      const vWheelSurface = this.wheelOmega[i] * this.wheelRadius;
      const vRefLong = Math.max(Math.abs(vLong), 2.5);
      const slipRatio = clamp((vWheelSurface - vLong) / vRefLong, -1.5, 1.5);

      const vRefLat = Math.max(Math.abs(vLong), 3.0);
      const slipAngle = Math.atan2(vLat, vRefLat);

      // Load-sensitive Pirelli F1 slick friction coefficient
      const loadN = fz[i];
      // Bent suspension loses camber/toe alignment; a torn-off wheel leaves the corner scraping on its upright
      const wheelDetached = wheelDetachedFlags[i] || suspDamage[i] >= WHEEL_DETACH_THRESHOLD;
      const damageGripMul = wheelDetached ? 0.22 : 1 - 0.25 * suspDamage[i];
      const damageRollMul = wheelDetached ? 22 : 1 + 3.5 * suspDamage[i];
      // Wet track: 0.77x on asphalt, 0.62x on slippery painted kerbs
      const wetMul = wet ? (wSample.onKerb ? 0.62 : 0.77) : 1;
      const baseMu = 2.02 * wSample.frictionMul * wetMul * damageGripMul * this.telemetry.tires.gripMul[i];
      const loadSens = Math.pow(clamp(loadN / 3500, 0.35, 3.5), -0.11);
      const mu = baseMu * loadSens;

      // Combined-slip friction circle
      const peakKappa = 0.125; // ~12.5% peak longitudinal slip
      const peakAlpha = ((wet ? 10.6 : 9.4) * Math.PI) / 180; // progressive, catchable F1 slip angle window
      const sx = slipRatio / peakKappa;
      const sy = Math.tan(clamp(slipAngle, -1.2, 1.2)) / Math.tan(peakAlpha);
      const sMag = Math.hypot(sx, sy);

      let fLong = 0;
      let fLat = 0;
      if (sMag > 1e-4) {
        const fTotal = mu * loadN * this.pacejkaNormalized(sMag);
        // Realistic high-downforce tire carcass load saturation under heavy longitudinal braking
        const brakeLoadDrop = sx < 0 ? Math.pow(clamp(loadN / 2500, 1.0, 4.5), -0.19) : 1.0;
        fLong = (sx / sMag) * fTotal * brakeLoadDrop;
        fLat = -(sy / sMag) * fTotal;
      }

      // Rolling / scraping resistance (massive drag & violent corner pull when a wheel is torn off)
      const rollingRes = (0.015 * wSample.rollingDragMul * damageRollMul) * loadN * Math.tanh(vLong * 2);
      fLong -= rollingRes;

      // Detached corner upright catches tarmac imperfections, adding violent lateral pull/spin
      if (wheelDetached && Math.abs(vLong) > 3.5) {
        const cornerSign = wc.x < 0 ? -1 : 1; // -1 = left corner, +1 = right corner
        const scrapeSnag = cornerSign * clamp(Math.abs(vLong) * 0.04, 0.2, 1.2) * loadN * 0.28;
        fLat += scrapeSnag;
      }

      // Optional ABS modulation when braking hard (tracks right near peak Pacejka braking slip)
      let appliedBrakeT = wheelDetached ? 0 : wc.brakeT;
      if (this.settings.abs && appliedBrakeT > 50 && slipRatio < -0.125 && Math.abs(vLong) > 4) {
        const cut = clamp((-slipRatio - 0.125) / 0.11, 0, 0.94);
        appliedBrakeT *= 1 - cut;
        absIntervening = true;
      }

      // Integrate wheel angular velocity omega[i]
      if (wheelDetached) {
        this.wheelOmega[i] *= Math.max(0, 1 - dt * 10);
      } else {
        const brakeDir = Math.abs(this.wheelOmega[i]) > 0.25 ? Math.sign(this.wheelOmega[i]) : Math.sign(vLong);
        const brakeTorqueSigned = -appliedBrakeT * brakeDir;
        const netWheelTorque = wc.driveT + brakeTorqueSigned - fLong * this.wheelRadius;
        const nextOmega = this.wheelOmega[i] + (netWheelTorque / this.wheelInertia) * dt;

        // Prevent brake torque from reversing wheel spin past zero
        if (appliedBrakeT > 10 && Math.sign(nextOmega) !== Math.sign(this.wheelOmega[i]) && Math.abs(vLong) < 1.2) {
          this.wheelOmega[i] = 0;
        } else {
          this.wheelOmega[i] = clamp(nextOmega, -80, 340);
        }
      }

      this.wheelSpinAngle[i] += this.wheelOmega[i] * dt;

      // Rotate tire forces back to car local frame
      const fCarFwd = fLong * cosS - fLat * sinS;
      const fCarRight = fLong * sinS + fLat * cosS;

      sumForceFwd += fCarFwd;
      sumForceRight += fCarRight;

      // Yaw torque (+ = clockwise / right turn):
      // Front force right (+fCarRight at +fwd) turns car RIGHT (+yawTorque)
      // Left tire forward force (+fCarFwd at -x) turns car RIGHT (+yawTorque => -wc.x * fCarFwd)
      sumYawTorque += wc.fwd * fCarRight - wc.x * fCarFwd;

      // Telemetry tracking
      const absSlipR = Math.abs(slipRatio);
      const absSlipA = Math.abs(slipAngle);
      if (absSlipR > peakSlipRatio) peakSlipRatio = absSlipR;
      if (absSlipA > peakSlipAngle) peakSlipAngle = absSlipA;

      const isLocked = assistedBrake > 0.15 && vLong > 7 && slipRatio < -0.24;
      const isSpinning = effectiveThrottle > 0.2 && i >= 2 && slipRatio > 0.22;

      if (i < 2 && isLocked) {
        frontLockup = Math.max(frontLockup, clamp((-slipRatio - 0.2) / 0.65, 0, 1));
      }
      if (i >= 2 && isSpinning) {
        rearWheelspin = Math.max(rearWheelspin, clamp((slipRatio - 0.18) / 0.65, 0, 1));
      }

      const wt = this.telemetry.wheels[i];
      wt.omega = this.wheelOmega[i];
      wt.slipRatio = slipRatio;
      wt.slipAngleRad = slipAngle;
      wt.loadN = loadN;
      wt.steerRad = wc.steer;
      wt.locked = isLocked;
      wt.spinning = isSpinning;
      wt.onKerb = wSample.onKerb;
      wt.spinAngle = this.wheelSpinAngle[i];
    }

    // Tire thermal/wear update from this step's slip energy (grip applies next step)
    stepTireThermal(this.telemetry.tires, dt, this.telemetry.wheels, Math.hypot(this.vf, this.vr));

    // Electronic Stability Control (anti-spin yaw damping when TC is active — stops sudden snap-spins)
    if (this.settings.tractionControl !== 'off' && this.vf > 10 && !damage.terminalCrash) {
      const escGain = this.settings.tractionControl === 'full' ? 1.0 : 0.5;
      const bodySlipAngle = Math.atan2(this.vr, Math.max(this.vf, 8));
      // Dampen excessive sideways slide & counter-damp runaway yaw velocity
      sumForceRight -= this.vr * (2400 * escGain);
      sumYawTorque -= (this.yawRate * 950 + bodySlipAngle * 2600) * escGain;
    }

    // Asymmetric aerodynamic & damaged bodywork drag pull when missing a wing, sidepod, or wheel
    const asymLeft =
      (damage.frontWingLeft >= DETACH_THRESHOLD ? 0.14 : damage.hangingWingLeft * 0.11) +
      damage.sidepodLeft * 0.09 +
      (damage.wheelDetachedFL ? 0.22 : 0) +
      (damage.wheelDetachedRL ? 0.16 : 0);
    const asymRight =
      (damage.frontWingRight >= DETACH_THRESHOLD ? 0.14 : damage.hangingWingRight * 0.11) +
      damage.sidepodRight * 0.09 +
      (damage.wheelDetachedFR ? 0.22 : 0) +
      (damage.wheelDetachedRR ? 0.16 : 0);
    const asymDelta = asymRight - asymLeft; // + = more drag on right side -> pulls/yaws right (+yawTorque)
    if (Math.abs(asymDelta) > 1e-4 && speedSq > 4) {
      sumYawTorque += asymDelta * speedSq * 0.95;
      sumForceRight += asymDelta * speedSq * 0.18;
    }

    // Track grade component along car forward direction (gravity slows uphill, aids downhill!)
    const gradeSin = clamp(fwdWorldX * sample.tangent.x + fwdWorldZ * sample.tangent.z, -1, 1) * sample.tangent.y;
    sumForceFwd -= this.mass * this.gravity * gradeSin;

    // Equations of motion in rotating car frame:
    // dvf/dt = Fx/m + yawRate * vr
    // dvr/dt = Fy/m - yawRate * vf
    const ax = sumForceFwd / this.mass;
    const ay = sumForceRight / this.mass;

    this.vf += (ax + this.yawRate * this.vr) * dt;
    this.vr += (ay - this.yawRate * this.vf) * dt;

    // Gentle low-speed lateral/yaw settling so stopped car sits dead-still
    const speed = Math.hypot(this.vf, this.vr);
    if (speed < 0.35 && effectiveThrottle < 0.02 && assistedBrake > 0.05) {
      this.vf *= 0.85;
      this.vr *= 0.7;
      this.yawRate *= 0.7;
    }

    const yawAccel = sumYawTorque / this.yawInertia;
    this.yawRate += yawAccel * dt;
    // Slight aero yaw damping (+ extra yaw stability when TC Full is enabled!)
    const baseYawDamp = 0.35;
    // A tighter diff ties the rear wheels together, so the axle resists yaw on throttle: -0.35 at 50% lock
    // (free rotation, net damping never below zero), 0 at 65%, about +1.2 at 90% (planted exits)
    const lockSpan =
      (this.setup.diffLock - DIFF_LOCK_RANGE.min) / (DEFAULT_CAR_SETUP.diffLock - DIFF_LOCK_RANGE.min);
    const diffYawDamp = baseYawDamp * (Math.pow(lockSpan, 1.5) - 1) * onThrottle;
    const yawDamp = baseYawDamp + (this.settings.tractionControl === 'full' ? 1 : 0) + diffYawDamp;
    this.yawRate *= 1 - Math.min(0.08, dt * yawDamp);

    // Integrate world position & heading (yaw decreases when turning right)
    this.yaw -= this.yawRate * dt;
    const newSin = Math.sin(this.yaw);
    const newCos = Math.cos(this.yaw);
    const worldVx = -newSin * this.vf + newCos * this.vr;
    const worldVz = -newCos * this.vf - newSin * this.vr;

    this.x += worldVx * dt;
    this.z += worldVz * dt;

    // Soft barrier collision at runoff edge: authentic bounce restitution, off-center yaw spin kick, no wall-sticking
    let postSample = this.circuit.samplePoint(this.x, this.z, sample.index, this.y);
    const contact = this.wallContact(postSample, newSin, newCos);
    if (contact) {
      const { nx: nX, nz: nZ, hitF: localImpactFwd, hitR: localImpactX } = contact;
      this.x += nX * (contact.penetration + 0.015);
      this.z += nZ * (contact.penetration + 0.015);
      postSample = this.circuit.samplePoint(this.x, this.z, postSample.index, this.y);
      const nF = nX * -newSin + nZ * -newCos;
      const nR = nX * newCos + nZ * -newSin;
      const vpF = this.vf - this.yawRate * localImpactX;
      const vpR = this.vr + this.yawRate * localImpactFwd;
      const vpN = vpF * nF + vpR * nR;
      if (vpN < 0) {
        const impactSpeedMs = -vpN;
        const restitution = clamp(0.28 - impactSpeedMs * 0.0055, 0.045, 0.28);
        const invMass = 1 / this.mass;
        const armN = localImpactFwd * nR - localImpactX * nF; // yaw lever (+ = clockwise)
        const jN = (-(1 + restitution) * vpN) / (invMass + (armN * armN) / this.yawInertia);

        // Coulomb scrape friction along the barrier (tuned so angled glances spin cleanly off instead of sticking)
        const tF = -nR;
        const tR = nF;
        const vpT = vpF * tF + vpR * tR;
        const armT = localImpactFwd * tR - localImpactX * tF;
        const jTStick = -(vpT + armT * armN * jN / this.yawInertia) / (invMass + (armT * armT) / this.yawInertia);
        const effectiveBarrierFric = damage.terminalCrash ? this.barrierFriction : 0.36;
        const jTMax = effectiveBarrierFric * jN;
        const jT = clamp(jTStick, -jTMax, jTMax);

        const impF = nF * jN + tF * jT;
        const impR = nR * jN + tR * jT;
        this.vf += impF * invMass;
        this.vr += impR * invMass;

        this.yawRate = clamp(this.yawRate + (armN * jN + armT * jT) / this.yawInertia, -9.5, 9.5);

        const worldImpactX = this.x + -newSin * localImpactFwd + newCos * localImpactX;
        const worldImpactZ = this.z + -newCos * localImpactFwd - newSin * localImpactX;
        const impEvent = applyImpactToDamage(
          this.telemetry.damage,
          this.settings.damageMode,
          impactSpeedMs,
          localImpactX,
          localImpactFwd,
          { x: worldImpactX, y: postSample.height + 0.3, z: worldImpactZ },
          { x: nX, z: nZ }
        );

        // Immediate visceral physical feedback on heavy barrier hits & wheel tears
        if (impEvent) {
          const jolt = impEvent.severity;
          this.pitchVisual = clamp(this.pitchVisual - Math.sign(localImpactFwd || 1) * jolt * 0.045, -0.15, 0.12);
          this.rollVisual = clamp(this.rollVisual + Math.sign(localImpactX || 1) * jolt * 0.055, -0.16, 0.16);
        }
      }
    }

    // Broken suspension & detached wheels drop that corner's ride height and tilt the chassis toward the tarmac
    const dropFL = damage.wheelDetachedFL ? 0.22 : damage.suspensionFL * 0.055;
    const dropFR = damage.wheelDetachedFR ? 0.22 : damage.suspensionFR * 0.055;
    const dropRL = damage.wheelDetachedRL ? 0.22 : damage.suspensionRL * 0.055;
    const dropRR = damage.wheelDetachedRR ? 0.22 : damage.suspensionRR * 0.055;
    const avgCornerDrop = (dropFL + dropFR + dropRL + dropRR) * 0.25;
    this.y = postSample.height - avgCornerDrop * 0.52;

    // Smooth filtered G-forces & suspension pitch/roll for cockpit immersion
    const gFilter = Math.min(1, dt * 16);
    this.axFilt += (ax - this.axFilt) * gFilter;
    this.ayFilt += (ay - this.ayFilt) * gFilter;

    // Suspension visual pitch (braking ax < 0 dives nose down; dropped front corners dip nose toward tarmac)
    const damagePitch = (dropRL + dropRR - (dropFL + dropFR)) * 0.18;
    const damageRoll = (dropFL + dropRL - (dropFR + dropRR)) * 0.22;
    const targetPitch = clamp(this.axFilt * 0.0011 + damagePitch, -0.14, 0.1);
    const targetRoll = clamp(this.ayFilt * 0.0014 + damageRoll, -0.16, 0.16);
    this.pitchVisual += (targetPitch - this.pitchVisual) * Math.min(1, dt * 14);
    this.rollVisual += (targetRoll - this.rollVisual) * Math.min(1, dt * 14);

    // Kerb vibration pulse
    let kerbVib = 0;
    if (anyKerb && speed > 3) {
      this.kerbPhase += speed * dt * 5.2;
      kerbVib = Math.sin(this.kerbPhase) * clamp(speed / 45, 0.2, 1.0);
    }

    // Publish telemetry snapshot
    const t = this.telemetry;
    t.x = this.x;
    t.y = this.y;
    t.z = this.z;
    t.yaw = this.yaw;
    t.speedMs = speed;
    t.speedKmh = Math.abs(this.vf) * 3.6;
    t.rpm = this.rpm;
    t.gear = this.gear;
    t.throttleApplied = effectiveThrottle;
    t.brakeApplied = assistedBrake;
    t.steerAngleRad = baseSteerRad;
    t.gLong = this.axFilt / this.gravity;
    t.gLat = this.ayFilt / this.gravity;
    t.pitchVisualRad = this.pitchVisual;
    t.rollVisualRad = this.rollVisual;
    t.kerbVibration = kerbVib;
    t.drsActive = this.drsActive;
    t.drsAvailable = drsAvailable;
    t.peakSlipRatio = peakSlipRatio;
    t.peakSlipAngleDeg = (peakSlipAngle * 180) / Math.PI;
    t.frontLockup = frontLockup;
    t.rearWheelspin = rearWheelspin;
    t.onKerb = anyKerb;
    t.offTrack = postSample.surface === 'offtrack';
    t.tcIntervening = tcIntervening;
    t.absIntervening = absIntervening;
    t.shiftPop = this.shiftPop;
    t.trackSample = postSample;
    t.weather = this.settings.weather;
  }
}
