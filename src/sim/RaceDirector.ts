import type { TrackId } from './Circuit';
import type { WeatherMode } from './F1Physics';
import { TRACK_MEDAL_TARGETS } from './ProgressionSystem';

/**
 * Referee for the two game modes: a short Grand Prix against 5 rivals, or unlimited Time Attack laps.
 *
 * Usage: `start(config)` puts everyone on the grid, `lightsOut()` starts the clock, then call `update()`
 * once per simulated frame with raw lap progress (0..1, e.g. `trackSample.progress`). Lap counting,
 * positions, gaps, overtakes and the checkered flag are all worked out here.
 */

export type GameMode = 'gp' | 'time-attack';
export type RacePhase = 'idle' | 'grid' | 'racing' | 'finished';

export interface DriverInfo {
  code: string;
  name: string;
  colorHex: string;
}

export interface RaceConfig {
  mode: GameMode;
  trackId: TrackId;
  /** circuit.totalLength (m) */
  lapLengthM: number;
  weather: WeatherMode;
  /** Grand Prix distance (default 3) */
  totalLaps?: number;
  player?: DriverInfo;
  /** One entry per AI car, in `AICarManager` car order (default `DEFAULT_RIVALS`) */
  rivals?: readonly DriverInfo[];
}

export interface PlayerSample {
  /** Raw lap progress 0..1 */
  progress: number;
  offTrack: boolean;
  damaged?: boolean;
}

export interface RivalSample {
  /** Raw lap progress 0..1 */
  progress: number;
  /** Matches the rival by driver code; without it the array index is used */
  code?: string;
  damaged?: boolean;
}

export interface RaceStanding {
  id: string;
  code: string;
  name: string;
  colorHex: string;
  isPlayer: boolean;
  position: number;
  /** Current lap, 1-based */
  lap: number;
  /** Fraction of the current lap, 0..1 */
  progress: number;
  /** Laps covered since the start line (2.5 = halfway round lap 3) */
  totalProgress: number;
  /** Seconds behind the race leader (0 for the leader) */
  gapSec: number;
  damaged: boolean;
}

export interface OvertakeEvent {
  gainedPosition: true;
  newPos: number;
  passedCode: string;
}

/** Can be passed straight to `ProgressionSystem.recordLapCompleted`. */
export interface LapEvent {
  trackId: TrackId;
  lap: number;
  lapTimeSec: number;
  clean: boolean;
  /** Best lap of this session so far */
  isBest: boolean;
  /** 'wet' only when the whole lap was wet */
  weather: WeatherMode;
  distanceKm: number;
}

/** Can be passed straight to `ProgressionSystem.recordRaceFinished`. */
export interface RaceResult {
  trackId: TrackId;
  weather: WeatherMode;
  finishPos: number;
  totalTimeSec: number;
  bestLapSec: number;
  overtakes: number;
  cleanRace: boolean;
  standings: RaceStanding[];
  isPodium: boolean;
  isWin: boolean;
}

/** What happened this frame. The last lap of a GP reports both `lapCompleted` and `raceFinished`. */
export interface RaceUpdate {
  readonly overtakes: readonly OvertakeEvent[];
  readonly lapCompleted: LapEvent | null;
  readonly raceFinished: RaceResult | null;
}

/**
 * Colours match the on-track AICars liveries, so the timing tower identifies the car ahead.
 * AICars parks its cars front-to-back in reverse order: the last entry here (VER) starts on pole.
 */
export const DEFAULT_RIVALS: readonly DriverInfo[] = [
  { code: 'PIA', name: 'Oscar Piastri', colorHex: '#ff7a00' },
  { code: 'HAM', name: 'Lewis Hamilton', colorHex: '#14234a' },
  { code: 'LEC', name: 'Charles Leclerc', colorHex: '#c8d2dc' },
  { code: 'NOR', name: 'Lando Norris', colorHex: '#00594f' },
  { code: 'VER', name: 'Max Verstappen', colorHex: '#1e64e8' },
];
const DEFAULT_PLAYER: DriverInfo = { code: 'YOU', name: 'You', colorHex: '#e10600' };
const DEFAULT_LAPS = 3;

const GRID_SPACING_M = 30; // placeholder grid until the first real positions arrive
const PASS_MARGIN_M = 5; // a pass counts once the player is a full car length clear
const PASS_COOLDOWN_SEC = 2; // per rival, so wheel-to-wheel fights do not spam
const OFF_TRACK_LIMIT_SEC = 1.5; // total per lap
const HEAVY_IMPACT_SEVERITY = 0.3; // ImpactEvent.severity; roughly a 60 km/h hit
// Moving further than this in one frame is a teleport (car reset), never driving
const JUMP_BASE_M = 40;
const JUMP_SPEED_MS = 120;

const NO_EVENTS: RaceUpdate = Object.freeze({
  overtakes: Object.freeze([]),
  lapCompleted: null,
  raceFinished: null,
});

interface Car {
  standing: RaceStanding;
  /** Last raw progress; null until the first sample */
  raw: number | null;
  /** Race clock at the checkered flag */
  finishTimeSec: number | null;
  /** Rivals: which side of the player they are on as far as overtakes go */
  aheadOfPlayer: boolean;
  lastSwapSec: number;
}

export class RaceDirector {
  private phaseState: RacePhase = 'idle';
  private gameMode: GameMode = 'time-attack';
  private trackId: TrackId = 'monza';
  private lapLengthM = 5000;
  private laps = DEFAULT_LAPS;
  private refLapSec = 90;
  private weather: WeatherMode = 'dry';

  private player: Car = createCar(DEFAULT_PLAYER, true, 0);
  private rivals: Car[] = [];
  private order: RaceStanding[] = [this.player.standing];
  private finishTimes = new Map<RaceStanding, number>();

  private clockSec = 0;
  private lapStartSec = 0;
  private lapsDone = 0;
  private lapClean = true;
  private lapWet = false;
  private raceClean = true;
  private offTrackSec = 0;
  private overtakeCount = 0;
  private best: number | null = null;
  private finalResult: RaceResult | null = null;

  public get phase(): RacePhase {
    return this.phaseState;
  }

  public get mode(): GameMode {
    return this.gameMode;
  }

  /** Grand Prix distance, or Infinity in Time Attack. */
  public get totalLaps(): number {
    return this.gameMode === 'gp' ? this.laps : Infinity;
  }

  /** Sorted P1 first; the same objects are updated in place every frame. Only the player in Time Attack. */
  public get standings(): readonly Readonly<RaceStanding>[] {
    return this.order;
  }

  public get playerStanding(): Readonly<RaceStanding> {
    return this.player.standing;
  }

  public get elapsedSec(): number {
    return this.clockSec;
  }

  public get currentLapSec(): number {
    return this.clockSec - this.lapStartSec;
  }

  public get bestLapSec(): number | null {
    return this.best;
  }

  public get overtakes(): number {
    return this.overtakeCount;
  }

  /** Whether the current lap is still clean. */
  public get cleanLap(): boolean {
    return this.lapClean;
  }

  /** Final classification, once the checkered flag is out. */
  public get result(): RaceResult | null {
    return this.finalResult;
  }

  /** Resets everything and lines the cars up. Also use it to restart or to change track / mode. */
  public start(config: RaceConfig): void {
    this.gameMode = config.mode;
    this.trackId = config.trackId;
    this.lapLengthM = config.lapLengthM;
    this.laps = Math.max(1, Math.floor(config.totalLaps ?? DEFAULT_LAPS));
    this.refLapSec = TRACK_MEDAL_TARGETS[config.trackId].gold;
    this.weather = config.weather;

    const spacing = GRID_SPACING_M / this.lapLengthM;
    this.player = createCar(config.player ?? DEFAULT_PLAYER, true, 0);
    this.rivals =
      config.mode === 'gp'
        ? (config.rivals ?? DEFAULT_RIVALS).map((info, i) => createCar(info, false, (i + 1) * spacing))
        : [];
    this.order = [this.player, ...this.rivals].map((car) => car.standing);
    this.finishTimes.clear();

    this.clockSec = 0;
    this.lapsDone = 0;
    this.raceClean = true;
    this.overtakeCount = 0;
    this.best = null;
    this.finalResult = null;
    this.beginLap(0);
    this.phaseState = 'grid';
    this.refreshStandings();
  }

  public lightsOut(): void {
    if (this.phaseState === 'grid') this.phaseState = 'racing';
  }

  public setWeather(weather: WeatherMode): void {
    this.weather = weather;
    // Before the start the choice covers lap 1; after it, a shower only counts from the next full lap
    if (this.phaseState === 'grid') this.lapWet = weather === 'wet';
    else if (weather === 'dry') this.lapWet = false;
  }

  /** Report each `ImpactEvent.severity` (0..1) once; heavy hits spoil the clean lap. */
  public reportImpact(severity: number): void {
    if (this.phaseState === 'racing' && severity >= HEAVY_IMPACT_SEVERITY) this.spoilLap();
  }

  public update(dt: number, player: PlayerSample, rivals: readonly RivalSample[] = []): RaceUpdate {
    if (this.phaseState === 'grid') {
      // Nobody moves before lights out: keep following wherever the cars are parked
      this.seat(this.player, player.progress);
      this.forEachRival(rivals, (car, sample) => this.seat(car, sample.progress));
      this.refreshStandings();
      return NO_EVENTS;
    }
    if (this.phaseState !== 'racing' || !(dt > 0)) return NO_EVENTS;

    this.clockSec += dt;
    this.player.standing.damaged = player.damaged ?? false;
    if (player.offTrack) {
      this.offTrackSec += dt;
      if (this.offTrackSec > OFF_TRACK_LIMIT_SEC) this.spoilLap();
    }

    const before = this.player.standing.totalProgress;
    this.advance(this.player, player.progress, dt);
    this.forEachRival(rivals, (car, sample) => {
      car.standing.damaged = sample.damaged ?? false;
      this.advance(car, sample.progress, dt);
    });
    this.refreshStandings();

    const overtakes = this.detectOvertakes();
    const lapCompleted = this.detectLap(before, dt);
    const raceFinished = this.player.finishTimeSec !== null ? this.finishRace(this.player.finishTimeSec) : null;
    if (overtakes.length === 0 && !lapCompleted) return NO_EVENTS;
    return { overtakes, lapCompleted, raceFinished };
  }

  // -------------------------------------------------------------------------------------------

  private forEachRival(samples: readonly RivalSample[], visit: (car: Car, sample: RivalSample) => void): void {
    for (let i = 0; i < samples.length; i++) {
      const sample = samples[i];
      const car =
        sample.code === undefined ? this.rivals[i] : this.rivals.find((r) => r.standing.code === sample.code);
      if (car) visit(car, sample);
    }
  }

  /** Places a car from its raw progress alone: a grid slot just before the line is lap 0, not a full lap. */
  private seat(car: Car, progress: number): void {
    if (!Number.isFinite(progress)) return;
    car.raw = progress;
    car.standing.totalProgress = progress > 0.5 ? progress - 1 : progress;
    if (!car.standing.isPlayer) {
      car.aheadOfPlayer = car.standing.totalProgress > this.player.standing.totalProgress;
    }
  }

  /** Unwraps raw progress into total laps. Crossing the line backwards takes the lap away again. */
  private advance(car: Car, progress: number, dt: number): void {
    if (car.finishTimeSec !== null || !Number.isFinite(progress)) return;
    if (car.raw === null) {
      this.seat(car, progress);
      return;
    }
    const st = car.standing;
    let delta = progress - car.raw;
    if (delta > 0.5) delta -= 1;
    else if (delta < -0.5) delta += 1;
    car.raw = progress;

    if (Math.abs(delta) * this.lapLengthM > JUMP_BASE_M + JUMP_SPEED_MS * dt) {
      // Teleported: stay on the same lap, so a reset can never score one
      st.totalProgress = Math.max(0, Math.floor(st.totalProgress)) + progress;
      return;
    }
    const before = st.totalProgress;
    st.totalProgress += delta;
    if (this.gameMode === 'gp' && st.totalProgress >= this.laps) {
      car.finishTimeSec = this.crossingTime(before, st.totalProgress, this.laps, dt);
      this.finishTimes.set(st, car.finishTimeSec);
      st.totalProgress = this.laps;
    }
  }

  /** Race clock at which `line` was crossed within the last frame. */
  private crossingTime(before: number, after: number, line: number, dt: number): number {
    const frac = after > before ? (after - line) / (after - before) : 0;
    return this.clockSec - dt * Math.min(1, Math.max(0, frac));
  }

  private refreshStandings(): void {
    const order = this.order;
    const finishOf = (s: RaceStanding): number => this.finishTimes.get(s) ?? Infinity;
    order.sort((a, b) => {
      if (a.totalProgress !== b.totalProgress) return b.totalProgress - a.totalProgress;
      return finishOf(a) < finishOf(b) ? -1 : finishOf(a) > finishOf(b) ? 1 : 0;
    });
    const leaderTime = this.projectedTime(order[0]);
    for (let i = 0; i < order.length; i++) {
      const s = order[i];
      const lapIdx = Math.min(Math.max(0, Math.floor(s.totalProgress)), this.totalLaps - 1);
      s.position = i + 1;
      s.lap = lapIdx + 1;
      s.progress = s.totalProgress < 0 ? s.totalProgress + 1 : s.totalProgress - lapIdx;
      s.gapSec = Math.max(0, this.projectedTime(s) - leaderTime);
    }
  }

  /** Finish time: the real one, or an estimate at reference pace (steady, unlike distance / speed). */
  private projectedTime(s: RaceStanding): number {
    return this.finishTimes.get(s) ?? this.clockSec + (this.laps - s.totalProgress) * this.refLapSec;
  }

  private detectOvertakes(): OvertakeEvent[] {
    const events: OvertakeEvent[] = [];
    const margin = PASS_MARGIN_M / this.lapLengthM;
    for (const car of this.rivals) {
      if (car.raw === null) continue; // never on track (AI switched off): nothing to pass
      if (this.clockSec - car.lastSwapSec < PASS_COOLDOWN_SEC) continue;
      const lead = this.player.standing.totalProgress - car.standing.totalProgress;
      if (car.aheadOfPlayer ? lead <= margin : lead >= -margin) continue;
      if (car.aheadOfPlayer) {
        events.push({ gainedPosition: true, newPos: this.player.standing.position, passedCode: car.standing.code });
      }
      car.aheadOfPlayer = !car.aheadOfPlayer;
      car.lastSwapSec = this.clockSec;
    }
    this.overtakeCount += events.length;
    return events;
  }

  private detectLap(before: number, dt: number): LapEvent | null {
    const after = this.player.standing.totalProgress;
    const line = this.lapsDone + 1;
    if (after < line) return null;

    const crossedAt = this.player.finishTimeSec ?? this.crossingTime(before, after, line, dt);
    const lapTimeSec = crossedAt - this.lapStartSec;
    const isBest = this.best === null || lapTimeSec < this.best;
    if (isBest) this.best = lapTimeSec;
    this.lapsDone = line;
    const event: LapEvent = {
      trackId: this.trackId,
      lap: line,
      lapTimeSec,
      clean: this.lapClean,
      isBest,
      weather: this.lapWet ? 'wet' : 'dry',
      distanceKm: this.lapLengthM / 1000,
    };
    this.beginLap(crossedAt);
    return event;
  }

  private beginLap(startSec: number): void {
    this.lapStartSec = startSec;
    this.lapClean = true;
    this.lapWet = this.weather === 'wet';
    this.offTrackSec = 0;
  }

  private spoilLap(): void {
    this.lapClean = false;
    this.raceClean = false;
  }

  private finishRace(totalTimeSec: number): RaceResult {
    const finishPos = this.player.standing.position;
    this.phaseState = 'finished';
    this.clockSec = totalTimeSec;
    this.finalResult = {
      trackId: this.trackId,
      weather: this.weather,
      finishPos,
      totalTimeSec,
      bestLapSec: this.best ?? totalTimeSec,
      overtakes: this.overtakeCount,
      cleanRace: this.raceClean,
      standings: this.order.map((s) => ({ ...s })),
      isPodium: finishPos <= 3,
      isWin: finishPos === 1,
    };
    return this.finalResult;
  }
}

function createCar(info: DriverInfo, isPlayer: boolean, totalProgress: number): Car {
  return {
    standing: {
      id: isPlayer ? 'player' : info.code.toLowerCase(),
      code: info.code,
      name: info.name,
      colorHex: info.colorHex,
      isPlayer,
      position: 1,
      lap: 1,
      progress: 0,
      totalProgress,
      gapSec: 0,
      damaged: false,
    },
    raw: null,
    finishTimeSec: null,
    aheadOfPlayer: !isPlayer,
    lastSwapSec: -Infinity,
  };
}
