import type { TrackId } from './Circuit';
import type { WeatherMode } from './F1Physics';

/**
 * Persistent driver career: XP -> level -> licence rank, credits, medals, liveries and achievements.
 *
 * Every `record*` call applies its rewards, saves, and returns what changed plus ready-to-show toasts.
 * The XP / credits on the toasts always add up to `xpGained` / `creditsGained`.
 */

// ---------------------------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------------------------

export type MedalTier = 'none' | 'bronze' | 'silver' | 'gold' | 'platinum';
export type EarnedMedalTier = Exclude<MedalTier, 'none'>;

export type LicenseRank =
  | 'ROOKIE'
  | 'F4'
  | 'F3'
  | 'F2'
  | 'F1 ROOKIE'
  | 'POINTS SCORER'
  | 'PODIUM CONTENDER'
  | 'GP WINNER'
  | 'WORLD CHAMPION';

export interface RankInfo {
  rank: LicenseRank;
  minLevel: number;
  colorHex: string;
}

export interface CareerProfile {
  /** Lifetime XP; `level` and `rank` are always derived from it */
  xp: number;
  level: number;
  rank: LicenseRank;
  credits: number;
  trackMedals: Record<TrackId, MedalTier>;
  trackBestLaps: Record<TrackId, number | null>;
  gpWins: Record<TrackId, number>;
  unlockedLiveries: string[];
  achievements: string[];
  totalLaps: number;
  totalOvertakes: number;
  totalDistanceKm: number;
  highestSpeedKmh: number;
  cleanLaps: number;
  crashesSurvived: number;
}

export type RewardToastKind = 'lap' | 'overtake' | 'race' | 'medal' | 'achievement' | 'level' | 'rank' | 'livery' | 'info';

export interface RewardToast {
  kind: RewardToastKind;
  title: string;
  detail: string;
  colorHex: string;
  xp: number;
  credits: number;
}

export interface RewardResult {
  readonly xpGained: number;
  readonly creditsGained: number;
  /** Credits paid by a successful `unlockLivery` purchase */
  readonly creditsSpent: number;
  readonly leveledUp: boolean;
  readonly newRank: LicenseRank | null;
  readonly newMedal: EarnedMedalTier | null;
  readonly newAchievements: readonly AchievementId[];
  readonly newLiveries: readonly PrestigeLiveryId[];
  readonly toasts: readonly RewardToast[];
}

/** `LapEvent` from RaceDirector can be passed straight in. */
export interface LapCompletedOpts {
  trackId: TrackId;
  lapTimeSec: number;
  /** No significant off-track time and no heavy impact */
  clean: boolean;
  weather: WeatherMode;
  /** Lap length (circuit.totalLength / 1000) */
  distanceKm: number;
}

/** `RaceResult` from RaceDirector can be passed straight in. */
export interface RaceFinishedOpts {
  trackId: TrackId;
  finishPos: number;
  cleanRace: boolean;
}

export interface NextMedalTarget {
  tier: EarnedMedalTier;
  targetSec: number;
  colorHex: string;
  /** Seconds still to find versus the personal best (null until a lap is set) */
  gapSec: number | null;
}

export interface LevelProgress {
  level: number;
  xpIntoLevel: number;
  /** XP needed to clear this level (0 at the level cap) */
  xpForLevel: number;
  /** 0..1 bar fill */
  fraction: number;
}

// ---------------------------------------------------------------------------------------------
// Tuning tables
// ---------------------------------------------------------------------------------------------

export const MAX_LEVEL = 50;
const BASE_LEVEL_XP = 400;
const LEVEL_XP_STEP = 180;

export const LICENSE_RANKS: readonly RankInfo[] = [
  { rank: 'ROOKIE', minLevel: 1, colorHex: '#9aa5b1' },
  { rank: 'F4', minLevel: 3, colorHex: '#4ade80' },
  { rank: 'F3', minLevel: 6, colorHex: '#22d3ee' },
  { rank: 'F2', minLevel: 10, colorHex: '#3b82f6' },
  { rank: 'F1 ROOKIE', minLevel: 15, colorHex: '#a78bfa' },
  { rank: 'POINTS SCORER', minLevel: 20, colorHex: '#f472b6' },
  { rank: 'PODIUM CONTENDER', minLevel: 26, colorHex: '#fb923c' },
  { rank: 'GP WINNER', minLevel: 33, colorHex: '#ef4444' },
  { rank: 'WORLD CHAMPION', minLevel: 42, colorHex: '#ffd700' },
];

const MEDAL_ORDER: readonly MedalTier[] = ['none', 'bronze', 'silver', 'gold', 'platinum'];

export const MEDAL_COLORS: Readonly<Record<EarnedMedalTier, string>> = {
  bronze: '#cd7f32',
  silver: '#c8d2dc',
  gold: '#ffc83d',
  platinum: '#8ef0ff',
};

/** Lap time to beat per tier (seconds). */
export const TRACK_MEDAL_TARGETS: Readonly<Record<TrackId, Readonly<Record<EarnedMedalTier, number>>>> = {
  monza: { bronze: 102, silver: 91, gold: 83, platinum: 78 },
  redbullring: { bronze: 84, silver: 74, gold: 67, platinum: 63 },
  spa: { bronze: 132, silver: 118, gold: 108, platinum: 103 },
  monaco: { bronze: 96, silver: 84, gold: 75, platinum: 70 },
  silverstone: { bronze: 108, silver: 96, gold: 88, platinum: 83 },
  suzuka: { bronze: 112, silver: 100, gold: 91, platinum: 86 },
};
const TRACK_IDS = Object.keys(TRACK_MEDAL_TARGETS) as TrackId[];

interface Reward {
  xp: number;
  credits: number;
}

const LAP_REWARD: Reward = { xp: 120, credits: 50 };
const CLEAN_LAP_BONUS: Reward = { xp: 60, credits: 25 };
const PERSONAL_BEST_BONUS: Reward = { xp: 60, credits: 25 };
const OVERTAKE_REWARD: Reward = { xp: 50, credits: 25 };
const CLEAN_RACE_BONUS: Reward = { xp: 100, credits: 50 };
const ACHIEVEMENT_REWARD: Reward = { xp: 150, credits: 100 };
/** Paid per tier, so jumping straight to gold also pays bronze and silver. */
const MEDAL_REWARDS: Record<EarnedMedalTier, Reward> = {
  bronze: { xp: 100, credits: 75 },
  silver: { xp: 200, credits: 125 },
  gold: { xp: 350, credits: 200 },
  platinum: { xp: 600, credits: 400 },
};
/** Index = finishing position - 1; anything lower is paid like the last entry. */
const RACE_REWARDS: readonly Reward[] = [
  { xp: 500, credits: 400 },
  { xp: 350, credits: 250 },
  { xp: 275, credits: 180 },
  { xp: 175, credits: 100 },
  { xp: 125, credits: 70 },
  { xp: 100, credits: 50 },
];

export const STARTER_LIVERIES = ['scuderia', 'papaya', 'silver', 'bull'] as const;

export type PrestigeLiveryId = 'stealth-carbon' | 'monza-special' | 'gulf-heritage' | 'championship-gold';

export interface PrestigeLivery {
  id: PrestigeLiveryId;
  name: string;
  flavor: string;
  costCredits: number;
  /** Earned free at this many medals; every tier counts, so one gold = 3 medals (24 in total) */
  medalsRequired: number;
  /** Also earned free by winning any Grand Prix */
  gpWinUnlocks: boolean;
  colorHex: string;
}

export const PRESTIGE_LIVERIES: readonly PrestigeLivery[] = [
  {
    id: 'stealth-carbon',
    name: 'Stealth Carbon',
    flavor: 'Exposed Matte Carbon · Acid-Lime',
    costCredits: 600,
    medalsRequired: 2,
    gpWinUnlocks: false,
    colorHex: '#c6ff00',
  },
  {
    id: 'monza-special',
    name: 'Monza Special',
    flavor: 'Rosso Tricolore Heritage',
    costCredits: 1000,
    medalsRequired: 4,
    gpWinUnlocks: false,
    colorHex: '#e10600',
  },
  {
    id: 'gulf-heritage',
    name: 'Gulf Heritage',
    flavor: 'Powder Blue & Racing Orange',
    costCredits: 1500,
    medalsRequired: 6,
    gpWinUnlocks: false,
    colorHex: '#8ecae6',
  },
  {
    id: 'championship-gold',
    name: 'Championship Gold',
    flavor: 'Obsidian & 24K Gold',
    costCredits: 2500,
    medalsRequired: 10,
    gpWinUnlocks: true,
    colorHex: '#ffd700',
  },
];

export type AchievementId =
  | 'first_lap'
  | 'clean_lap'
  | 'speed_330'
  | 'rain_master'
  | 'first_overtake'
  | 'gp_podium'
  | 'gp_winner'
  | 'gold_medal'
  | 'crash_survivor'
  | 'world_tour';

export interface Achievement {
  id: AchievementId;
  title: string;
  description: string;
}

export const ACHIEVEMENTS: readonly Achievement[] = [
  { id: 'first_lap', title: 'Out Lap Complete', description: 'Complete your first lap' },
  { id: 'clean_lap', title: 'Precision Driver', description: 'Complete a lap with no off-tracks and no crashes' },
  { id: 'speed_330', title: '330 KM/H Club', description: 'Reach 330 km/h' },
  { id: 'rain_master', title: 'Rain Master', description: 'Complete a lap in the wet' },
  { id: 'first_overtake', title: 'Late Braker', description: 'Overtake a rival in a Grand Prix' },
  { id: 'gp_podium', title: 'Podium Champagne', description: 'Finish a Grand Prix in the top 3' },
  { id: 'gp_winner', title: 'Grand Prix Winner', description: 'Win a Grand Prix' },
  { id: 'gold_medal', title: 'Golden Pace', description: 'Earn a gold medal on any circuit' },
  { id: 'crash_survivor', title: 'Walked Away', description: 'Survive a terminal crash' },
  { id: 'world_tour', title: 'World Tour', description: 'Set a lap on 3 different circuits' },
];

const WORLD_TOUR_TRACKS = 3;
const SPEED_CLUB_KMH = 330;
const MAX_PLAUSIBLE_KMH = 450; // anything faster is a physics glitch, not a record
const SPEED_SAVE_STEP_KMH = 5;

const COLOR_XP = '#4ade80';
const COLOR_PB = '#c77dff';
const COLOR_OVERTAKE = '#22d3ee';
const COLOR_ACHIEVEMENT = '#ffc83d';
const COLOR_INFO = '#9aa5b1';

const STORAGE_KEY = 'f1gyro.career.v1';

// ---------------------------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------------------------

/** XP needed to go from `level` to `level + 1`: 400, 580, 760, ... */
export function xpToNextLevel(level: number): number {
  return BASE_LEVEL_XP + LEVEL_XP_STEP * (level - 1);
}

export function getLevelProgress(totalXp: number): LevelProgress {
  let level = 1;
  let rest = totalXp;
  while (level < MAX_LEVEL && rest >= xpToNextLevel(level)) {
    rest -= xpToNextLevel(level);
    level++;
  }
  if (level === MAX_LEVEL) return { level, xpIntoLevel: rest, xpForLevel: 0, fraction: 1 };
  const xpForLevel = xpToNextLevel(level);
  return { level, xpIntoLevel: rest, xpForLevel, fraction: rest / xpForLevel };
}

export function getRankForLevel(level: number): RankInfo {
  let info = LICENSE_RANKS[0];
  for (const r of LICENSE_RANKS) if (level >= r.minLevel) info = r;
  return info;
}

/** Times are judged at the displayed 1/100 s, so a lap shown as 1:23.00 does beat a 1:23.00 target. */
export function getMedalForLap(trackId: TrackId, lapTimeSec: number): MedalTier {
  const shown = Math.floor(lapTimeSec * 100) / 100;
  const targets = TRACK_MEDAL_TARGETS[trackId];
  if (shown <= targets.platinum) return 'platinum';
  if (shown <= targets.gold) return 'gold';
  if (shown <= targets.silver) return 'silver';
  if (shown <= targets.bronze) return 'bronze';
  return 'none';
}

function formatLapTime(sec: number): string {
  const hundredths = Math.floor(sec * 100);
  const mins = Math.floor(hundredths / 6000);
  const rest = hundredths - mins * 6000;
  return `${mins}:${String(Math.floor(rest / 100)).padStart(2, '0')}.${String(rest % 100).padStart(2, '0')}`;
}

// ---------------------------------------------------------------------------------------------
// Storage
// ---------------------------------------------------------------------------------------------

type CareerStorage = Pick<Storage, 'getItem' | 'setItem'>;

function getDefaultStorage(): CareerStorage | null {
  try {
    // Merely reading the global throws when the browser blocks site data
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

function perTrack<T>(make: (id: TrackId) => T): Record<TrackId, T> {
  return Object.fromEntries(TRACK_IDS.map((id) => [id, make(id)])) as Record<TrackId, T>;
}

function asObject(v: unknown): Record<string, unknown> {
  return typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : {};
}

function asAmount(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0;
}

/** Builds a valid profile from anything: missing or corrupt fields fall back to a fresh career. */
function parseProfile(data: unknown): CareerProfile {
  const raw = asObject(data);
  const medals = asObject(raw.trackMedals);
  const laps = asObject(raw.trackBestLaps);
  const wins = asObject(raw.gpWins);
  const liveries: unknown[] = Array.isArray(raw.unlockedLiveries) ? raw.unlockedLiveries : [];
  const achievements: unknown[] = Array.isArray(raw.achievements) ? raw.achievements : [];
  const xp = Math.floor(asAmount(raw.xp));
  const { level } = getLevelProgress(xp);
  return {
    xp,
    level,
    rank: getRankForLevel(level).rank,
    credits: Math.floor(asAmount(raw.credits)),
    trackMedals: perTrack((id) => MEDAL_ORDER.find((tier) => tier === medals[id]) ?? 'none'),
    trackBestLaps: perTrack((id) => asAmount(laps[id]) || null),
    gpWins: perTrack((id) => Math.floor(asAmount(wins[id]))),
    unlockedLiveries: [
      ...STARTER_LIVERIES,
      ...PRESTIGE_LIVERIES.filter((l) => liveries.includes(l.id)).map((l) => l.id),
    ],
    // Known IDs only, without duplicates, in the order they were unlocked
    achievements: ACHIEVEMENTS
      .map((a) => a.id)
      .filter((id) => achievements.includes(id))
      .sort((a, b) => achievements.indexOf(a) - achievements.indexOf(b)),
    totalLaps: Math.floor(asAmount(raw.totalLaps)),
    totalOvertakes: Math.floor(asAmount(raw.totalOvertakes)),
    totalDistanceKm: asAmount(raw.totalDistanceKm),
    highestSpeedKmh: asAmount(raw.highestSpeedKmh),
    cleanLaps: Math.floor(asAmount(raw.cleanLaps)),
    crashesSurvived: Math.floor(asAmount(raw.crashesSurvived)),
  };
}

// ---------------------------------------------------------------------------------------------
// Progression system
// ---------------------------------------------------------------------------------------------

/** Shared "nothing happened" result, so per-frame calls never allocate. */
const NO_REWARD: RewardResult = Object.freeze({
  xpGained: 0,
  creditsGained: 0,
  creditsSpent: 0,
  leveledUp: false,
  newRank: null,
  newMedal: null,
  newAchievements: Object.freeze([]),
  newLiveries: Object.freeze([]),
  toasts: Object.freeze([]),
});

/** Rewards collected while one event is being processed. */
interface Draft extends Reward {
  creditsSpent: number;
  newMedal: EarnedMedalTier | null;
  newAchievements: AchievementId[];
  newLiveries: PrestigeLiveryId[];
  toasts: RewardToast[];
}

export class ProgressionSystem {
  private readonly storage: CareerStorage | null;
  private readonly state: CareerProfile;
  private savedTopSpeedKmh: number;

  /** Pass a custom storage for tests, or null to keep the career in memory only. */
  constructor(storage: CareerStorage | null = getDefaultStorage()) {
    this.storage = storage;
    let saved: unknown = null;
    try {
      saved = JSON.parse(storage?.getItem(STORAGE_KEY) ?? 'null');
    } catch {
      // Corrupt or blocked storage: start a fresh career
    }
    this.state = parseProfile(saved);
    this.savedTopSpeedKmh = this.state.highestSpeedKmh;
  }

  /** Live view of the career (treat as read-only). */
  public get profile(): Readonly<CareerProfile> {
    return this.state;
  }

  public get rankInfo(): RankInfo {
    return getRankForLevel(this.state.level);
  }

  public get levelProgress(): LevelProgress {
    return getLevelProgress(this.state.xp);
  }

  /** Medals earned across all circuits; every tier counts (gold = bronze + silver + gold = 3). */
  public get medalCount(): number {
    return TRACK_IDS.reduce((sum, id) => sum + MEDAL_ORDER.indexOf(this.state.trackMedals[id]), 0);
  }

  public isLiveryUnlocked(id: string): boolean {
    return this.state.unlockedLiveries.includes(id);
  }

  /** The next medal to chase on this circuit, or null once platinum is won. */
  public getNextMedalTarget(trackId: TrackId): NextMedalTarget | null {
    const tier = MEDAL_ORDER[MEDAL_ORDER.indexOf(this.state.trackMedals[trackId]) + 1];
    if (tier === undefined || tier === 'none') return null;
    const targetSec = TRACK_MEDAL_TARGETS[trackId][tier];
    const best = this.state.trackBestLaps[trackId];
    return { tier, targetSec, colorHex: MEDAL_COLORS[tier], gapSec: best === null ? null : best - targetSec };
  }

  public recordLapCompleted(opts: LapCompletedOpts): RewardResult {
    const { trackId, lapTimeSec, clean, weather } = opts;
    if (!Number.isFinite(lapTimeSec) || lapTimeSec <= 0) return NO_REWARD;
    const s = this.state;
    const d = createDraft();

    s.totalLaps++;
    s.totalDistanceKm += asAmount(opts.distanceKm);
    if (clean) s.cleanLaps++;

    const best = s.trackBestLaps[trackId];
    const isBest = best === null || lapTimeSec < best;
    if (isBest) s.trackBestLaps[trackId] = lapTimeSec;

    const bonuses = [LAP_REWARD];
    if (clean) bonuses.push(CLEAN_LAP_BONUS);
    if (isBest) bonuses.push(PERSONAL_BEST_BONUS);
    const title = isBest ? 'PERSONAL BEST' : clean ? 'CLEAN LAP' : 'LAP COMPLETE';
    grant(d, 'lap', title, formatLapTime(lapTimeSec), isBest ? COLOR_PB : COLOR_XP, sumRewards(bonuses));

    this.awardMedal(d, trackId, lapTimeSec);

    this.achieve(d, 'first_lap');
    if (clean) this.achieve(d, 'clean_lap');
    if (weather === 'wet') this.achieve(d, 'rain_master');
    if (TRACK_IDS.filter((id) => s.trackBestLaps[id] !== null).length >= WORLD_TOUR_TRACKS) {
      this.achieve(d, 'world_tour');
    }
    return this.commit(d);
  }

  /** Pass the RaceDirector overtake event for a "P3 · PASSED HAM" toast. */
  public recordOvertake(pass?: { newPos: number; passedCode: string }): RewardResult {
    const d = createDraft();
    this.state.totalOvertakes++;
    const detail = pass ? `P${pass.newPos} · PASSED ${pass.passedCode}` : 'POSITION GAINED';
    grant(d, 'overtake', 'OVERTAKE', detail, COLOR_OVERTAKE, OVERTAKE_REWARD);
    this.achieve(d, 'first_overtake');
    return this.commit(d);
  }

  /** Grand Prix finish bonus. The final lap is still reported through `recordLapCompleted`. */
  public recordRaceFinished(opts: RaceFinishedOpts): RewardResult {
    const { trackId, finishPos, cleanRace } = opts;
    if (!Number.isInteger(finishPos) || finishPos < 1) return NO_REWARD;
    const d = createDraft();
    const isWin = finishPos === 1;
    const isPodium = finishPos <= 3;
    if (isWin) this.state.gpWins[trackId]++;

    const bonuses = [RACE_REWARDS[Math.min(finishPos, RACE_REWARDS.length) - 1]];
    if (cleanRace) bonuses.push(CLEAN_RACE_BONUS);
    const title = isWin ? 'VICTORY' : isPodium ? 'PODIUM FINISH' : 'CHECKERED FLAG';
    const color = isWin ? MEDAL_COLORS.gold : finishPos === 2 ? MEDAL_COLORS.silver : isPodium ? MEDAL_COLORS.bronze : COLOR_XP;
    grant(d, 'race', title, `P${finishPos}${cleanRace ? ' · CLEAN RACE' : ''}`, color, sumRewards(bonuses));

    if (isPodium) this.achieve(d, 'gp_podium');
    if (isWin) this.achieve(d, 'gp_winner');
    return this.commit(d);
  }

  /** Cheap enough to call every frame: only writes to storage on meaningful new records. */
  public recordSpeedSample(kmh: number): RewardResult {
    const s = this.state;
    if (!(kmh > s.highestSpeedKmh) || kmh > MAX_PLAUSIBLE_KMH) return NO_REWARD;
    s.highestSpeedKmh = kmh;
    if (kmh >= SPEED_CLUB_KMH && !s.achievements.includes('speed_330')) {
      const d = createDraft();
      this.achieve(d, 'speed_330');
      return this.commit(d);
    }
    if (kmh >= this.savedTopSpeedKmh + SPEED_SAVE_STEP_KMH) this.save();
    return NO_REWARD;
  }

  /** Call once per crash, not per frame. Crashing only ever pays the one-off achievement. */
  public recordCrash(terminal: boolean): RewardResult {
    if (!terminal) return NO_REWARD;
    const d = createDraft();
    this.state.crashesSurvived++;
    this.achieve(d, 'crash_survivor');
    return this.commit(d);
  }

  /** Buys a prestige livery. `newLiveries` is empty when it is already owned or not affordable. */
  public unlockLivery(id: string): RewardResult {
    const livery = PRESTIGE_LIVERIES.find((l) => l.id === id);
    if (!livery || this.isLiveryUnlocked(id)) return NO_REWARD;
    const d = createDraft();
    // Liveries earned through medals or a GP win are free
    if (!this.hasEarnedLivery(livery)) {
      const missing = livery.costCredits - this.state.credits;
      if (missing > 0) {
        addToast(d, 'info', `${missing} CR TO GO`, livery.name, COLOR_INFO);
        return { ...NO_REWARD, toasts: d.toasts };
      }
      this.state.credits -= livery.costCredits;
      d.creditsSpent = livery.costCredits;
    }
    this.addLivery(d, livery);
    return this.commit(d);
  }

  // -------------------------------------------------------------------------------------------

  private awardMedal(d: Draft, trackId: TrackId, lapTimeSec: number): void {
    const tier = getMedalForLap(trackId, lapTimeSec);
    const before = MEDAL_ORDER.indexOf(this.state.trackMedals[trackId]);
    const after = MEDAL_ORDER.indexOf(tier);
    if (tier === 'none' || after <= before) return;

    this.state.trackMedals[trackId] = tier;
    d.newMedal = tier;
    const earned = MEDAL_ORDER.slice(before + 1, after + 1) as EarnedMedalTier[];
    const next = this.getNextMedalTarget(trackId);
    const detail = next ? `NEXT: ${next.tier.toUpperCase()} ${formatLapTime(next.targetSec)}` : 'CIRCUIT MASTERED';
    const reward = sumRewards(earned.map((t) => MEDAL_REWARDS[t]));
    grant(d, 'medal', `${tier.toUpperCase()} MEDAL`, detail, MEDAL_COLORS[tier], reward);
    if (tier === 'gold' || tier === 'platinum') this.achieve(d, 'gold_medal');
  }

  private achieve(d: Draft, id: AchievementId): void {
    if (this.state.achievements.includes(id)) return;
    this.state.achievements.push(id);
    d.newAchievements.push(id);
    const title = ACHIEVEMENTS.find((a) => a.id === id)!.title;
    grant(d, 'achievement', title, 'ACHIEVEMENT UNLOCKED', COLOR_ACHIEVEMENT, ACHIEVEMENT_REWARD);
  }

  private hasEarnedLivery(livery: PrestigeLivery): boolean {
    if (this.medalCount >= livery.medalsRequired) return true;
    return livery.gpWinUnlocks && TRACK_IDS.some((id) => this.state.gpWins[id] > 0);
  }

  private addLivery(d: Draft, livery: PrestigeLivery): void {
    this.state.unlockedLiveries.push(livery.id);
    d.newLiveries.push(livery.id);
    addToast(d, 'livery', `${livery.name.toUpperCase()} UNLOCKED`, livery.flavor, livery.colorHex);
  }

  /** Banks the collected rewards, resolves level / rank / earned liveries, and saves. */
  private commit(d: Draft): RewardResult {
    const s = this.state;
    const levelBefore = s.level;
    const rankBefore = s.rank;
    s.xp += d.xp;
    s.credits += d.credits;
    s.level = getLevelProgress(s.xp).level;
    const rank = getRankForLevel(s.level);
    s.rank = rank.rank;

    // Medals and GP wins hand over their liveries straight away
    for (const livery of PRESTIGE_LIVERIES) {
      if (!this.isLiveryUnlocked(livery.id) && this.hasEarnedLivery(livery)) this.addLivery(d, livery);
    }

    const leveledUp = s.level > levelBefore;
    const newRank = s.rank !== rankBefore ? s.rank : null;
    // A promotion already implies the level-up: one toast, not two
    if (newRank) addToast(d, 'rank', `${newRank} LICENSE`, `LEVEL ${s.level}`, rank.colorHex);
    else if (leveledUp) addToast(d, 'level', `LEVEL ${s.level}`, rank.rank, rank.colorHex);

    this.save();
    return {
      xpGained: d.xp,
      creditsGained: d.credits,
      creditsSpent: d.creditsSpent,
      leveledUp,
      newRank,
      newMedal: d.newMedal,
      newAchievements: d.newAchievements,
      newLiveries: d.newLiveries,
      toasts: d.toasts,
    };
  }

  private save(): void {
    this.savedTopSpeedKmh = this.state.highestSpeedKmh;
    try {
      this.storage?.setItem(STORAGE_KEY, JSON.stringify(this.state));
    } catch {
      // Private mode or quota: the career just lasts for this session
    }
  }
}

function createDraft(): Draft {
  return { xp: 0, credits: 0, creditsSpent: 0, newMedal: null, newAchievements: [], newLiveries: [], toasts: [] };
}

function sumRewards(rewards: readonly Reward[]): Reward {
  return rewards.reduce((a, b) => ({ xp: a.xp + b.xp, credits: a.credits + b.credits }));
}

function addToast(d: Draft, kind: RewardToastKind, title: string, detail: string, colorHex: string): void {
  d.toasts.push({ kind, title, detail, colorHex, xp: 0, credits: 0 });
}

function grant(d: Draft, kind: RewardToastKind, title: string, detail: string, colorHex: string, reward: Reward): void {
  d.xp += reward.xp;
  d.credits += reward.credits;
  d.toasts.push({ kind, title, detail, colorHex, xp: reward.xp, credits: reward.credits });
}
