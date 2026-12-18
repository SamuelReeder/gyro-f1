/**
 * F1 crash & component damage model.
 *
 * All component damage values are in [0..1]; >= DETACH_THRESHOLD (0.75) means visibly broken / detached.
 * Local impact coordinates follow F1Physics convention: x = +right, fwd = +forward from CG (metres).
 */

export type DamageMode = 'off' | 'reduced' | 'sim';

export type ImpactZone = 'front-left' | 'front-right' | 'front-center' | 'side-left' | 'side-right' | 'rear';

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

const WHEEL_OF: Partial<Record<ComponentKey, string>> = {
  suspensionFL: 'wheelFL',
  suspensionFR: 'wheelFR',
  suspensionRL: 'wheelRL',
  suspensionRR: 'wheelRR',
};

/** Suspension damage at which the wheel is considered torn off (tether failure). */
export const WHEEL_DETACH_THRESHOLD = 0.95;
export const DETACH_THRESHOLD = 0.75;

const MIN_IMPACT_MS = 3.5; // ~12 km/h grazing touches are ignored
const MODERATE_MS = 8; // ~30 km/h
const HEAVY_MS = 18; // ~65 km/h
const MASSIVE_MS = 36; // ~130 km/h

const MODE_SCALE: Record<DamageMode, number> = { off: 0, reduced: 0.45, sim: 1.0 };

let nextImpactId = 1;

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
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
    add(wingStruck, isMod ? 0.78 + 0.22 * tMod : 0.25 * light);
    add(suspFStruck, isMod ? 0.16 + 0.14 * tMod : 0.03 * light);
    if (isHeavy) {
      add('noseCone', 0.8 + 0.2 * tHeavy);
      add(wingOther, 0.8 + 0.2 * tHeavy);
      add(suspFStruck, 0.3 + 0.25 * tHeavy); // heavy bend (<0.95: wheel stays on)
      add('floor', 0.3 + 0.3 * tHeavy);
      add(podStruck, 0.25 + 0.35 * tHeavy);
    }
    if (isMassive) {
      add(suspFStruck, 1.0);
      add('floor', 0.25);
      add(podStruck, 0.3);
    }
  } else if (zone === 'front-center') {
    add('noseCone', isMod ? 0.45 + 0.3 * tMod : 0.2 * light);
    add('frontWingLeft', isMod ? 0.78 + 0.22 * tMod : 0.15 * light);
    add('frontWingRight', isMod ? 0.78 + 0.22 * tMod : 0.15 * light);
    if (isMod) {
      add('suspensionFL', 0.1 + 0.1 * tMod);
      add('suspensionFR', 0.1 + 0.1 * tMod);
    }
    if (isHeavy) {
      add('noseCone', 0.6);
      add('suspensionFL', 0.3 + 0.35 * tHeavy);
      add('suspensionFR', 0.3 + 0.35 * tHeavy);
      add('floor', 0.3 + 0.3 * tHeavy);
      add('sidepodLeft', 0.15 + 0.2 * tHeavy);
      add('sidepodRight', 0.15 + 0.2 * tHeavy);
    }
    if (isMassive) {
      add('suspensionFL', 1.0);
      add('suspensionFR', 1.0);
      add('floor', 0.25);
    }
  } else if (zone === 'side-left' || zone === 'side-right') {
    add(podStruck, isMod ? 0.3 + 0.3 * tMod : 0.12 * light);
    add(wingStruck, isMod ? 0.45 + 0.3 * tMod : 0.1 * light);
    if (isMod) {
      add(suspFStruck, 0.12 + 0.12 * tMod);
      add(suspRStruck, 0.1 + 0.1 * tMod);
    }
    if (isHeavy) {
      add(podStruck, 0.5);
      add(wingStruck, 0.3);
      add(suspFStruck, 0.3 + 0.3 * tHeavy);
      add(suspRStruck, 0.3 + 0.3 * tHeavy);
      add('floor', 0.25 + 0.3 * tHeavy);
    }
    if (isMassive) {
      add(suspFStruck, 1.0);
      add(suspRStruck, 1.0);
      add('floor', 0.3);
    }
  } else {
    // rear
    add('rearWing', isMod ? 0.3 + 0.3 * tMod : 0.12 * light);
    if (isMod) {
      add('suspensionRL', 0.1 + 0.08 * tMod);
      add('suspensionRR', 0.1 + 0.08 * tMod);
      add('floor', 0.08 + 0.1 * tMod);
    }
    if (isHeavy) {
      add('rearWing', 0.5 + 0.2 * tHeavy);
      add('floor', 0.3 + 0.3 * tHeavy);
      add('suspensionRL', 0.3 + 0.35 * tHeavy);
      add('suspensionRR', 0.3 + 0.35 * tHeavy);
    }
    if (isMassive) {
      add('suspensionRL', 1.0);
      add('suspensionRR', 1.0);
      add('rearWing', 1.0);
    }
  }
  return out;
}

/** Recomputes aero/handling consequences from component damage. */
export function recomputeDamageEffects(s: CarDamageState): void {
  // Front: nose snapped off takes the whole front wing assembly with it
  const noseLoss = s.noseCone >= DETACH_THRESHOLD ? 1 : s.noseCone * 0.5;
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

  // Drag: broken bodywork flapping in the airflow + toe/camber-scrubbing bent wheels
  const suspSum = s.suspensionFL + s.suspensionFR + s.suspensionRL + s.suspensionRR;
  s.dragAdd =
    0.03 * (s.frontWingLeft + s.frontWingRight) +
    0.05 * s.noseCone +
    0.04 * (s.sidepodLeft + s.sidepodRight) +
    0.04 * s.floor +
    0.03 * s.rearWing +
    0.05 * suspSum;

  // Asymmetric front suspension damage pulls toward the damaged side (+ = right)
  s.steerPull = (s.suspensionFR - s.suspensionFL) * 0.28;

  s.terminalCrash =
    s.terminalCrash ||
    s.suspensionFL >= WHEEL_DETACH_THRESHOLD ||
    s.suspensionFR >= WHEEL_DETACH_THRESHOLD ||
    s.suspensionRL >= WHEEL_DETACH_THRESHOLD ||
    s.suspensionRR >= WHEEL_DETACH_THRESHOLD;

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
 * Applies a barrier impact. Returns the impact event, or null for grazing touches (< 3.5 m/s normal speed).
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
  const detachedParts: string[] = [];

  if (scale > 0) {
    const inc = zoneDamage(zone, impactSpeedMs);
    for (const k of COMPONENT_KEYS) {
      const amt = inc[k];
      if (!amt) continue;
      const before = state[k];
      const after = clamp01(before + amt * scale);
      state[k] = after;
      if (before < DETACH_THRESHOLD && after >= DETACH_THRESHOLD) detachedParts.push(k);
      // Suspension tether failure: report the wheel on the impact that tore it off
      const wheel = WHEEL_OF[k];
      if (wheel && before < WHEEL_DETACH_THRESHOLD && after >= WHEEL_DETACH_THRESHOLD) detachedParts.push(wheel);
    }
    recomputeDamageEffects(state);
  }

  const event: ImpactEvent = {
    severity: clamp01((impactSpeedMs - MIN_IMPACT_MS) / (MASSIVE_MS + 10 - MIN_IMPACT_MS)),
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
