/**
 * 2026 Pirelli slick tire thermal/wear model + 2026 ERS MGU-K battery deployment/harvesting.
 * Wheel order everywhere: FL, FR, RL, RR.
 */

export type TireCompound = 'soft' | 'medium' | 'hard';

export interface TireThermalState {
  compound: TireCompound;
  tempC: [number, number, number, number];
  wear: [number, number, number, number]; // 0 = fresh .. 1 = fully worn
  gripMul: [number, number, number, number];
}

export interface ERSState {
  battery: number; // 0..1
  overtakeActive: boolean;
  harvesting: boolean;
  powerBoostKw: number;
}

/** Per-wheel slip inputs (structurally matches F1Physics WheelTelemetry). */
export interface TireSlipInput {
  slipRatio: number;
  slipAngleRad: number;
  loadN: number;
}

const AMBIENT_C = 26;
const BLANKET_TEMP_C: Record<TireCompound, number> = { soft: 82, medium: 80, hard: 78 };
const COMPOUND_PEAK_GRIP: Record<TireCompound, number> = { soft: 1.045, medium: 1.0, hard: 0.96 };
// Soft wears ~2.2x faster than hard
const COMPOUND_WEAR_RATE: Record<TireCompound, number> = { soft: 1.0, medium: 0.68, hard: 1 / 2.2 };

const ERS_BOOST_KW = 135;
const ERS_FULL_DEPLOY_S = 18;
const ERS_BRAKE_HARVEST_PER_S = 0.1; // full brake ~10s to recharge from empty
const ERS_COAST_HARVEST_PER_S = 0.025;

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/** Thermal grip factor: cold dips to 0.90x, 85–108°C window = 1.00x, overheated degrades to 0.86x. */
function thermalGrip(tempC: number): number {
  if (tempC < 85) return 0.9 + 0.1 * smoothstep(45, 85, tempC);
  if (tempC > 108) return 1 - 0.14 * smoothstep(108, 145, tempC);
  return 1;
}

function computeGripMul(compound: TireCompound, tempC: number, wear: number): number {
  const wearGrip = 1 - 0.1 * Math.pow(clamp(wear, 0, 1), 1.3);
  return COMPOUND_PEAK_GRIP[compound] * thermalGrip(tempC) * wearGrip;
}

export function createFreshTireState(compound: TireCompound): TireThermalState {
  const t = BLANKET_TEMP_C[compound];
  const g = computeGripMul(compound, t, 0);
  return { compound, tempC: [t, t, t, t], wear: [0, 0, 0, 0], gripMul: [g, g, g, g] };
}

export function createFreshErsState(): ERSState {
  return { battery: 1.0, overtakeActive: false, harvesting: false, powerBoostKw: 0 };
}

/** Advance per-wheel tire temperature, wear and resulting grip multiplier. */
export function stepTireThermal(
  state: TireThermalState,
  dt: number,
  wheels: ReadonlyArray<TireSlipInput>,
  speedMs: number
): void {
  const compound = state.compound;
  const wearRate = COMPOUND_WEAR_RATE[compound];
  const spd = Math.abs(speedMs);
  for (let i = 0; i < 4; i++) {
    const w = wheels[i];
    const loadFactor = clamp(w.loadN / 4000, 0.1, 3.5);
    const absSr = Math.abs(w.slipRatio);
    // Sliding speed at the contact patch (m/s), matching the physics low-speed slip regularization
    const slipSpeed = Math.min(60, Math.max(spd, 2.5) * (absSr + Math.abs(Math.tan(clamp(w.slipAngleRad, -1.2, 1.2)))));

    // Heat: carcass flex (rolling under load) + slip friction energy (super-linear so lockups/slides
    // overheat quickly); cool toward ambient proportional to airflow.
    // Equilibrium ~88°C on straights, ~100–108°C in fast corners.
    const heatIn = (0.0148 * spd + 0.012 * Math.pow(slipSpeed, 1.7)) * loadFactor;
    const coolK = 0.004 + 0.00035 * spd;
    const temp = state.tempC[i] + (heatIn - (state.tempC[i] - AMBIENT_C) * coolK) * dt;
    state.tempC[i] = clamp(temp, AMBIENT_C - 5, 165);

    // Wear: gentle distance/slip based, accelerated when overheated; flat-spotting from lockups/wheelspin
    const overheatMul = 1 + 2 * smoothstep(110, 135, state.tempC[i]);
    const flatSpot = absSr > 0.3 ? (absSr - 0.3) * spd * 1e-3 : 0;
    const dWear = wearRate * ((spd * 4e-6 + slipSpeed * loadFactor * 3e-5) * overheatMul + flatSpot) * dt;
    state.wear[i] = clamp(state.wear[i] + dWear, 0, 1);

    state.gripMul[i] = computeGripMul(compound, state.tempC[i], state.wear[i]);
  }
}

/** Advance the MGU-K battery: Manual Override deploy, braking & lift-and-coast harvest. */
export function stepErs(state: ERSState, dt: number, throttle: number, brake: number, speedMs: number): void {
  // Auto-disable overtake on depleted battery or heavy braking
  if (state.battery <= 0.01 || brake > 0.5) state.overtakeActive = false;

  const deploying = state.overtakeActive && throttle > 0.45 && speedMs > 18 && state.battery > 0.02;
  state.powerBoostKw = deploying ? ERS_BOOST_KW : 0;
  if (deploying) {
    state.battery = Math.max(0, state.battery - dt / ERS_FULL_DEPLOY_S);
  }

  let harvestRate = 0;
  if (brake > 0.15 && speedMs > 12) {
    harvestRate = ERS_BRAKE_HARVEST_PER_S * clamp(brake, 0, 1);
  } else if (!deploying && throttle < 0.05 && speedMs > 25) {
    harvestRate = ERS_COAST_HARVEST_PER_S; // lift-and-coast
  }
  state.harvesting = harvestRate > 0 && state.battery < 1;
  if (state.harvesting) {
    state.battery = Math.min(1, state.battery + harvestRate * dt);
  }
}
