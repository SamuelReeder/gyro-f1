/**
 * F1 crash & component damage model.
 *
 * All component damage values are in [0..1]; >= DETACH_THRESHOLD (0.78) means visibly broken / detached.
 * Local impact coordinates follow F1Physics convention: x = +right, fwd = +forward from CG (metres).
 */

export type DamageMode = 'off' | 'reduced' | 'sim';

export type ImpactZone = 'front-left' | 'front-right' | 'front-center' | 'side-left' | 'side-right' | 'rear';

export type DetachedPartTag =
  | 'frontWingLeft'
  | 'frontWingRight'
  | 'noseCone'
  | 'rearWing'
  | 'sidepodLeft'
  | 'sidepodRight'
  | 'wheelFL'
  | 'wheelFR'
  | 'wheelRL'
  | 'wheelRR';

export interface ImpactEvent {
  severity: number; // 0..1 physical impact severity (independent of damage mode)
  speedDeltaMs: number; // normal impact speed into the barrier (m/s)
  worldX: number;
  worldY: number;
  worldZ: number;
  normalX: number; // barrier normal (points back toward track)
  normalZ: number;
  zone: ImpactZone;
  detachedParts: string[]; // parts that crossed the detach threshold during this impact
  id: number;
}

export interface CarDamageState {
  frontWingLeft: number;
  frontWingRight: number;
  noseCone: number;
  suspensionFL: number;
  suspensionFR: number;
  suspensionRL: number;
  suspensionRR: number;
  floor: number;
  sidepodLeft: number;
  sidepodRight: number;
  rearWing: number;
  overall: number;
  terminalCrash: boolean;
  steerPull: number; // normalized steer offset (+ = pulls right)
  frontAeroMul: number; // 0.38..1
  rearAeroMul: number; // 0.50..1
  dragAdd: number; // added aero drag coefficient (same units as rho*Cd*A/2)
  lastImpact: ImpactEvent | null;
  // Extended destructibility state
  wheelDetachedFL: boolean;
  wheelDetachedFR: boolean;
  wheelDetachedRL: boolean;
  wheelDetachedRR: boolean;
  hangingWingLeft: number; // 0..1: [0.35..0.78) hangs crooked & vibrates; >= 0.78 snaps clean off (0)
  hangingWingRight: number; // 0..1: [0.35..0.78) hangs crooked & vibrates; >= 0.78 snaps clean off (0)
  chassisBuckle: number; // 0..1: progressive crumple/scorch intensity on severe front/side hits
  radiatorSteam: number; // 0..1: triggered when sidepod or floor damage >= 0.55
  engineFire: number; // 0..1: triggered on severe rear/terminal impacts >= 0.80
  hitstopSec: number; // 0.055..0.075 micro-crunch impulse timer on severe impacts >= 0.55
}

type ComponentKey =
  | 'frontWingLeft'
  | 'frontWingRight'
  | 'noseCone'
  | 'suspensionFL'
  | 'suspensionFR'
  | 'suspensionRL'
  | 'suspensionRR'
  | 'floor'
  | 'sidepodLeft'
  | 'sidepodRight'
  | 'rearWing';

const COMPONENT_KEYS: ComponentKey[] = [
  'frontWingLeft',
  'frontWingRight',
  'noseCone',
  'suspensionFL',
  'suspensionFR',
  'suspensionRL',
  'suspensionRR',
  'floor',
  'sidepodLeft',
  'sidepodRight',
  'rearWing',
];

const WHEEL_OF: Partial<Record<ComponentKey, DetachedPartTag>> = {
  suspensionFL: 'wheelFL',
  suspensionFR: 'wheelFR',
  suspensionRL: 'wheelRL',
  suspensionRR: 'wheelRR',
};

const DETACHABLE_BODY_PART: Partial<Record<ComponentKey, DetachedPartTag>> = {
  frontWingLeft: 'frontWingLeft',
  frontWingRight: 'frontWingRight',
  noseCone: 'noseCone',
  rearWing: 'rearWing',
  sidepodLeft: 'sidepodLeft',
  sidepodRight: 'sidepodRight',
};

/** Suspension damage at which the wheel is considered torn off (tether failure). */
export const WHEEL_DETACH_THRESHOLD = 0.92;
/** Wing / bodywork damage at which the part snaps clean off. */
export const DETACH_THRESHOLD = 0.78;
/** Minimum damage at which a front wing half starts hanging crooked & vibrating. */
export const HANGING_WING_MIN = 0.35;
/** Single-impact effective severity that tears off a struck corner's wheel immediately. */
export const WHEEL_IMPACT_SEVERITY_THRESHOLD = 0.72;

const MIN_IMPACT_MS = 3.5; // ~12.6 km/h grazing touches are ignored
const MODERATE_MS = 8.0; // ~29 km/h
const HEAVY_MS = 18.0; // ~65 km/h (bends/snaps endplates & wing halves in sim)
const MASSIVE_MS = 33.3; // ~120 km/h (rips off wings, nose cone, sidepods, or wheels in sim)
const SEVERITY_MAX_MS = 41.0; // ~148 km/h -> severity = 1.0 (30.5 m/s -> 0.72, 33.5 m/s -> 0.80)

// 'reduced' takes ~2x more force to detach parts; 'off' keeps car pristine.
const MODE_SCALE: Record<DamageMode, number> = { off: 0, reduced: 0.48, sim: 1.0 };

let nextImpactId = 1;

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

export function createHealthyDamageState(): CarDamageState {
  return {
    frontWingLeft: 0,
    frontWingRight: 0,
    noseCone: 0,
    suspensionFL: 0,
    suspensionFR: 0,
    suspensionRL: 0,
    suspensionRR: 0,
    floor: 0,
    sidepodLeft: 0,
    sidepodRight: 0,
    rearWing: 0,
    overall: 0,
    terminalCrash: false,
    steerPull: 0,
    frontAeroMul: 1,
    rearAeroMul: 1,
    dragAdd: 0,
    lastImpact: null,
    wheelDetachedFL: false,
    wheelDetachedFR: false,
    wheelDetachedRL: false,
    wheelDetachedRR: false,
    hangingWingLeft: 0,
    hangingWingRight: 0,
    chassisBuckle: 0,
    radiatorSteam: 0,
    engineFire: 0,
    hitstopSec: 0,
  };
}

function classifyZone(localImpactX: number, localImpactFwd: number): ImpactZone {
  if (localImpactFwd > 1.4) {
    if (Math.abs(localImpactX) < 0.3) return 'front-center';
    return localImpactX < 0 ? 'front-left' : 'front-right';
  }
  if (localImpactFwd < -1.2) return 'rear';
  return localImpactX < 0 ? 'side-left' : 'side-right';
}

/** Per-component damage increments (before mode scaling) for a given zone & normal impact speed. */
function zoneDamage(zone: ImpactZone, v: number): Partial<Record<ComponentKey, number>> {
  const out: Partial<Record<ComponentKey, number>> = {};
  const add = (k: ComponentKey, amt: number): void => {
    out[k] = (out[k] ?? 0) + amt;
  };

  // Tier progress factors
  const light = clamp01((v - MIN_IMPACT_MS) / (MODERATE_MS - MIN_IMPACT_MS));
  const tMod = clamp01((v - MODERATE_MS) / (HEAVY_MS - MODERATE_MS));
  const tHeavy = clamp01((v - HEAVY_MS) / (MASSIVE_MS - HEAVY_MS));
  const isMod = v >= MODERATE_MS;
  const isHeavy = v >= HEAVY_MS;
  const isMassive = v >= MASSIVE_MS;

  const left = zone === 'front-left' || zone === 'side-left';
  const wingStruck: ComponentKey = left ? 'frontWingLeft' : 'frontWingRight';
  const wingOther: ComponentKey = left ? 'frontWingRight' : 'frontWingLeft';
  const suspFStruck: ComponentKey = left ? 'suspensionFL' : 'suspensionFR';
  const suspRStruck: ComponentKey = left ? 'suspensionRL' : 'suspensionRR';
  const podStruck: ComponentKey = left ? 'sidepodLeft' : 'sidepodRight';

  if (zone === 'front-left' || zone === 'front-right') {
    // 29..65 km/h bends & hangs the struck wing; > 65 km/h snaps struck wing/endplate clean off;
    // > 100-120 km/h rips off nose cone, opposite wing, sidepod, and struck wheel!
    add(wingStruck, isMod ? 0.36 + 0.44 * tMod : 0.24 * light);
    add(suspFStruck, isMod ? 0.16 + 0.18 * tMod : 0.05 * light);
    if (isMod) {
      add('noseCone', 0.12 + 0.18 * tMod);
    }
    if (isHeavy) {
      add(wingStruck, 0.25);
      add('noseCone', 0.22 + 0.48 * tHeavy);
      add(wingOther, 0.36 + 0.52 * tHeavy);
      add(suspFStruck, 0.2 + 0.4 * tHeavy);
      add('floor', 0.24 + 0.44 * tHeavy);
      add(podStruck, 0.24 + 0.56 * tHeavy);
    }
    if (isMassive) {
      add(suspFStruck, 0.95);
      add('noseCone', 0.45);
      add(wingOther, 0.45);
      add('floor', 0.32);
      add(podStruck, 0.4);
    }
  } else if (zone === 'front-center') {
    add('noseCone', isMod ? 0.28 + 0.32 * tMod : 0.18 * light);
    add('frontWingLeft', isMod ? 0.4 + 0.4 * tMod : 0.18 * light);
    add('frontWingRight', isMod ? 0.4 + 0.4 * tMod : 0.18 * light);
    if (isMod) {
      add('suspensionFL', 0.12 + 0.14 * tMod);
      add('suspensionFR', 0.12 + 0.14 * tMod);
    }
    if (isHeavy) {
      add('noseCone', 0.2 + 0.55 * tHeavy);
      add('frontWingLeft', 0.28);
      add('frontWingRight', 0.28);
      add('suspensionFL', 0.24 + 0.44 * tHeavy);
      add('suspensionFR', 0.24 + 0.44 * tHeavy);
      add('floor', 0.28 + 0.44 * tHeavy);
      add('sidepodLeft', 0.18 + 0.38 * tHeavy);
      add('sidepodRight', 0.18 + 0.38 * tHeavy);
    }
    if (isMassive) {
      add('noseCone', 0.5);
      add('suspensionFL', 0.95);
      add('suspensionFR', 0.95);
      add('floor', 0.35);
      add('sidepodLeft', 0.38);
      add('sidepodRight', 0.38);
    }
  } else if (zone === 'side-left' || zone === 'side-right') {
    add(podStruck, isMod ? 0.28 + 0.34 * tMod : 0.14 * light);
    add(wingStruck, isMod ? 0.36 + 0.44 * tMod : 0.12 * light);
    if (isMod) {
      add(suspFStruck, 0.16 + 0.18 * tMod);
      add(suspRStruck, 0.14 + 0.16 * tMod);
      add('floor', 0.12 + 0.18 * tMod);
    }
    if (isHeavy) {
      add(podStruck, 0.42 + 0.45 * tHeavy);
      add(wingStruck, 0.3);
      add(suspFStruck, 0.28 + 0.38 * tHeavy);
      add(suspRStruck, 0.24 + 0.36 * tHeavy);
      add('floor', 0.28 + 0.42 * tHeavy);
    }
    if (isMassive) {
      add(podStruck, 0.45);
      add(suspFStruck, 0.95);
      add(suspRStruck, 0.95);
      add('floor', 0.35);
    }
  } else {
    // rear
    add('rearWing', isMod ? 0.34 + 0.44 * tMod : 0.14 * light);
    if (isMod) {
      add('suspensionRL', 0.14 + 0.14 * tMod);
      add('suspensionRR', 0.14 + 0.14 * tMod);
      add('floor', 0.12 + 0.16 * tMod);
    }
    if (isHeavy) {
      add('rearWing', 0.45 + 0.4 * tHeavy);
      add('floor', 0.32 + 0.42 * tHeavy);
      add('suspensionRL', 0.28 + 0.42 * tHeavy);
      add('suspensionRR', 0.28 + 0.42 * tHeavy);
    }
    if (isMassive) {
      add('suspensionRL', 0.95);
      add('suspensionRR', 0.95);
      add('rearWing', 1.0);
      add('floor', 0.35);
    }
  }
  return out;
}

function computeHangingWing(wingDamage: number, noseDetached: boolean): number {
  if (noseDetached || wingDamage >= DETACH_THRESHOLD || wingDamage < HANGING_WING_MIN) {
    return 0;
  }
  const t = clamp01((wingDamage - HANGING_WING_MIN) / (DETACH_THRESHOLD - HANGING_WING_MIN));
  return 0.12 + 0.88 * t;
}

/** Recomputes aero/handling and visual destructibility consequences from component damage. */
export function recomputeDamageEffects(s: CarDamageState): void {
  // Sync wheel detachment flags with cumulative suspension damage >= WHEEL_DETACH_THRESHOLD (0.92)
  if (s.suspensionFL >= WHEEL_DETACH_THRESHOLD) s.wheelDetachedFL = true;
  if (s.suspensionFR >= WHEEL_DETACH_THRESHOLD) s.wheelDetachedFR = true;
  if (s.suspensionRL >= WHEEL_DETACH_THRESHOLD) s.wheelDetachedRL = true;
  if (s.suspensionRR >= WHEEL_DETACH_THRESHOLD) s.wheelDetachedRR = true;

  // Ensure detached wheels always keep suspension >= threshold so visuals & physics stay consistent
  if (s.wheelDetachedFL) s.suspensionFL = Math.max(s.suspensionFL, WHEEL_DETACH_THRESHOLD);
  if (s.wheelDetachedFR) s.suspensionFR = Math.max(s.suspensionFR, WHEEL_DETACH_THRESHOLD);
  if (s.wheelDetachedRL) s.suspensionRL = Math.max(s.suspensionRL, WHEEL_DETACH_THRESHOLD);
  if (s.wheelDetachedRR) s.suspensionRR = Math.max(s.suspensionRR, WHEEL_DETACH_THRESHOLD);

  const noseOff = s.noseCone >= DETACH_THRESHOLD;
  s.hangingWingLeft = computeHangingWing(s.frontWingLeft, noseOff);
  s.hangingWingRight = computeHangingWing(s.frontWingRight, noseOff);

  // Front: nose snapped off takes the whole front wing assembly with it
  const noseLoss = noseOff ? 1 : s.noseCone * 0.5;
  const wingLoss =
    ((s.frontWingLeft >= DETACH_THRESHOLD ? 1 : s.frontWingLeft * 0.6) +
      (s.frontWingRight >= DETACH_THRESHOLD ? 1 : s.frontWingRight * 0.6)) *
    0.5;
  const frontLoss = clamp01(Math.max(noseLoss, wingLoss) + s.floor * 0.1);
  s.frontAeroMul = 1 - 0.62 * frontLoss; // -> 0.38 with no front wing (massive understeer)

  // Rear: rear wing + ground-effect floor (diffuser/edge damage)
  const rearWingLoss = s.rearWing >= DETACH_THRESHOLD ? 1 : s.rearWing * 0.6;
  const rearLoss = clamp01(rearWingLoss * 0.62 + s.floor * 0.38 + (s.sidepodLeft + s.sidepodRight) * 0.05);
  s.rearAeroMul = 1 - 0.5 * rearLoss; // -> 0.50 (high-speed instability)

  // Drag: broken/hanging bodywork flapping in the airflow + detached/bent wheels scraping tarmac
  const suspSum = s.suspensionFL + s.suspensionFR + s.suspensionRL + s.suspensionRR;
  const detachedWheels =
    (s.wheelDetachedFL ? 1 : 0) +
    (s.wheelDetachedFR ? 1 : 0) +
    (s.wheelDetachedRL ? 1 : 0) +
    (s.wheelDetachedRR ? 1 : 0);
  s.dragAdd =
    0.035 * (s.frontWingLeft + s.frontWingRight) +
    0.04 * (s.hangingWingLeft + s.hangingWingRight) +
    0.06 * s.noseCone +
    0.05 * (s.sidepodLeft + s.sidepodRight) +
    0.05 * s.floor +
    0.04 * s.rearWing +
    0.06 * suspSum +
    0.14 * detachedWheels;

  // Asymmetric suspension, detached wheels, and missing wing halves pull strongly toward the broken side (+ = right)
  const wingAsym =
    (s.frontWingRight >= DETACH_THRESHOLD ? 0.14 : s.hangingWingRight * 0.07) -
    (s.frontWingLeft >= DETACH_THRESHOLD ? 0.14 : s.hangingWingLeft * 0.07);
  const wheelPull =
    (s.wheelDetachedFR ? 0.48 : 0) -
    (s.wheelDetachedFL ? 0.48 : 0) +
    (s.wheelDetachedRR ? 0.24 : 0) -
    (s.wheelDetachedRL ? 0.24 : 0);
  s.steerPull = clamp((s.suspensionFR - s.suspensionFL) * 0.32 + wingAsym + wheelPull, -0.95, 0.95);

  s.terminalCrash =
    s.terminalCrash ||
    s.wheelDetachedFL ||
    s.wheelDetachedFR ||
    s.wheelDetachedRL ||
    s.wheelDetachedRR;

  // Radiator steam: triggered when sidepod or floor damage >= 0.55
  const radiatorMax = Math.max(s.sidepodLeft, s.sidepodRight, s.floor);
  if (radiatorMax >= 0.55) {
    const steamTarget = clamp01(0.28 + 0.72 * ((radiatorMax - 0.55) / 0.45));
    s.radiatorSteam = Math.max(s.radiatorSteam, steamTarget);
  }

  // Chassis buckle floor from structural front/side damage
  const structural = clamp01(s.noseCone * 0.46 + Math.max(s.sidepodLeft, s.sidepodRight) * 0.38 + s.floor * 0.28);
  if (structural >= 0.35) {
    s.chassisBuckle = Math.max(s.chassisBuckle, clamp01((structural - 0.35) / 0.65));
  }

  // Engine fire escalation if terminal crash with severe rear/floor destruction
  const rearCore = Math.max(s.rearWing, s.floor);
  if (s.terminalCrash && rearCore >= 0.8) {
    s.engineFire = Math.max(s.engineFire, clamp01(0.4 + 0.6 * ((rearCore - 0.8) / 0.2)));
  }

  s.overall = clamp01(
    0.07 * (s.frontWingLeft + s.frontWingRight) +
      0.08 * s.noseCone +
      0.1 * suspSum +
      0.1 * s.floor +
      0.06 * (s.sidepodLeft + s.sidepodRight) +
      0.08 * s.rearWing +
      (s.terminalCrash ? 0.25 : 0)
  );
}

/**
 * Applies a barrier or car-to-car impact. Returns the impact event, or null for grazing touches (< 3.5 m/s normal speed).
 * In 'off' mode the event is still reported (for audio/FX) but no component damage is applied.
 */
export function applyImpactToDamage(
  state: CarDamageState,
  mode: DamageMode,
  impactSpeedMs: number,
  localImpactX: number,
  localImpactFwd: number,
  worldPos: { x: number; y: number; z: number },
  normalXZ: { x: number; z: number }
): ImpactEvent | null {
  if (!(impactSpeedMs >= MIN_IMPACT_MS)) return null;

  const zone = classifyZone(localImpactX, localImpactFwd);
  const scale = MODE_SCALE[mode];
  const rawSeverity = (impactSpeedMs - MIN_IMPACT_MS) / (SEVERITY_MAX_MS - MIN_IMPACT_MS);
  const severity = clamp01(rawSeverity);
  // Mode-scaled severity so 'reduced' requires ~2x impact force to rip off wheels/trigger fire
  const effectiveSeverity = rawSeverity * scale;
  const detachedParts: string[] = [];

  const pushUnique = (tag: string): void => {
    if (!detachedParts.includes(tag)) detachedParts.push(tag);
  };

  if (scale > 0) {
    const wheelBefore = {
      FL: state.wheelDetachedFL,
      FR: state.wheelDetachedFR,
      RL: state.wheelDetachedRL,
      RR: state.wheelDetachedRR,
    };

    const inc = zoneDamage(zone, impactSpeedMs);
    for (const k of COMPONENT_KEYS) {
      const amt = inc[k];
      if (!amt) continue;
      const before = state[k];
      const after = clamp01(before + amt * scale);
      state[k] = after;

      const bodyTag = DETACHABLE_BODY_PART[k];
      if (bodyTag && before < DETACH_THRESHOLD && after >= DETACH_THRESHOLD) {
        pushUnique(bodyTag);
      } else if (!bodyTag && !WHEEL_OF[k] && before < DETACH_THRESHOLD && after >= DETACH_THRESHOLD) {
        pushUnique(k);
      }

      // Suspension tether failure from cumulative damage >= 0.92
      const wheelTag = WHEEL_OF[k];
      if (wheelTag && before < WHEEL_DETACH_THRESHOLD && after >= WHEEL_DETACH_THRESHOLD) {
        pushUnique(wheelTag);
      }
    }

    // Severe single wheel/corner impact >= 0.72 effective severity tears the struck wheel straight off
    if (effectiveSeverity >= WHEEL_IMPACT_SEVERITY_THRESHOLD) {
      if (zone === 'front-left') {
        state.wheelDetachedFL = true;
        state.suspensionFL = Math.max(state.suspensionFL, WHEEL_DETACH_THRESHOLD);
      } else if (zone === 'front-right') {
        state.wheelDetachedFR = true;
        state.suspensionFR = Math.max(state.suspensionFR, WHEEL_DETACH_THRESHOLD);
      } else if (zone === 'front-center') {
        const hitLeft = localImpactX <= 0;
        if (hitLeft || effectiveSeverity >= 0.84) {
          state.wheelDetachedFL = true;
          state.suspensionFL = Math.max(state.suspensionFL, WHEEL_DETACH_THRESHOLD);
        }
        if (!hitLeft || effectiveSeverity >= 0.84) {
          state.wheelDetachedFR = true;
          state.suspensionFR = Math.max(state.suspensionFR, WHEEL_DETACH_THRESHOLD);
        }
      } else if (zone === 'side-left') {
        state.wheelDetachedFL = true;
        state.suspensionFL = Math.max(state.suspensionFL, WHEEL_DETACH_THRESHOLD);
        if (effectiveSeverity >= 0.82 || localImpactFwd < 0) {
          state.wheelDetachedRL = true;
          state.suspensionRL = Math.max(state.suspensionRL, WHEEL_DETACH_THRESHOLD);
        }
      } else if (zone === 'side-right') {
        state.wheelDetachedFR = true;
        state.suspensionFR = Math.max(state.suspensionFR, WHEEL_DETACH_THRESHOLD);
        if (effectiveSeverity >= 0.82 || localImpactFwd < 0) {
          state.wheelDetachedRR = true;
          state.suspensionRR = Math.max(state.suspensionRR, WHEEL_DETACH_THRESHOLD);
        }
      } else if (zone === 'rear') {
        if (localImpactX <= 0 || effectiveSeverity >= 0.8) {
          state.wheelDetachedRL = true;
          state.suspensionRL = Math.max(state.suspensionRL, WHEEL_DETACH_THRESHOLD);
        }
        if (localImpactX >= 0 || effectiveSeverity >= 0.8) {
          state.wheelDetachedRR = true;
          state.suspensionRR = Math.max(state.suspensionRR, WHEEL_DETACH_THRESHOLD);
        }
      }
    }

    // Progressive chassis crumple/scorch on severe front/side impacts
    if (zone !== 'rear' && effectiveSeverity >= 0.35) {
      const buckleInc = clamp01((effectiveSeverity - 0.3) * 0.85);
      state.chassisBuckle = clamp01(state.chassisBuckle + buckleInc * 0.65);
    }

    // Recompute derived wheel detachment, hanging wings, terminalCrash, radiatorSteam, aero & pull
    recomputeDamageEffects(state);

    // Report any newly detached wheels via concrete tags
    if (!wheelBefore.FL && state.wheelDetachedFL) pushUnique('wheelFL');
    if (!wheelBefore.FR && state.wheelDetachedFR) pushUnique('wheelFR');
    if (!wheelBefore.RL && state.wheelDetachedRL) pushUnique('wheelRL');
    if (!wheelBefore.RR && state.wheelDetachedRR) pushUnique('wheelRR');

    // Engine fire on severe rear or terminal impacts >= 0.80 effective severity
    if (effectiveSeverity >= 0.8 && (zone === 'rear' || state.terminalCrash)) {
      const fireIntensity = clamp01(0.5 + (effectiveSeverity - 0.8) * 2.5);
      state.engineFire = Math.max(state.engineFire, fireIntensity);
    }
  }

  // Micro-crunch hitstop timer (0.055..0.075s) on severe impacts >= 0.55
  if (severity >= 0.55) {
    const hsT = clamp01((severity - 0.55) / 0.45);
    state.hitstopSec = Math.max(state.hitstopSec, 0.055 + 0.02 * hsT);
  }

  const event: ImpactEvent = {
    severity,
    speedDeltaMs: impactSpeedMs,
    worldX: worldPos.x,
    worldY: worldPos.y,
    worldZ: worldPos.z,
    normalX: normalXZ.x,
    normalZ: normalXZ.z,
    zone,
    detachedParts,
    id: nextImpactId++,
  };
  state.lastImpact = event;
  return event;
}
