export type SectorStatus = 'purple' | 'green' | 'yellow' | 'none';

export interface LapRecord {
  lapNumber: number;
  totalSec: number;
  /** A split that was never recorded (e.g. skipped sector) is 0 and the lap is invalid. */
  sectors: [number, number, number];
  topSpeedKmh: number;
  maxG: number;
  valid: boolean;
}

export interface SectorSplitEvent {
  sector: 1 | 2 | 3;
  timeSec: number;
  status: SectorStatus;
  /** Delta vs the personal best that stood before this split; null if there was none. */
  deltaSec: number | null;
}

const STORAGE_PREFIX = 'f1gyro.sectors.v1.';
const MAX_LAPS = 8;

function asTime(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null;
}

/**
 * Sector splits, speed trap and peak G per lap. Personal bests persist per track;
 * sectors with an off-track excursion never count towards them.
 */
export class TelemetryTracker {
  public bestSectors: [number | null, number | null, number | null] = [null, null, null];
  public bestLapSec: number | null = null;
  public bestSpeedTrapKmh = 0;
  /** Oldest first, newest last. */
  public laps: LapRecord[] = [];

  private trackId: string | null = null;
  private liveSector: 1 | 2 | 3 = 1;
  /** Sector seen on the previous update; 0 until the first update of a lap. */
  private prevSector: 0 | 1 | 2 | 3 = 0;
  private sectorStartSec = 0;
  private lastTimeSec = 0;
  private sectors: [number, number, number] = [0, 0, 0];
  private clean: [boolean, boolean, boolean] = [true, true, true];
  private topSpeedKmh = 0;
  private maxG = 0;

  constructor() {}

  public resetForTrack(trackId: string): void {
    this.loadTrack(trackId);
    this.startLap();
  }

  /** Call once per frame; returns an event on the frame S1 or S2 is completed. */
  public update(
    sector: 1 | 2 | 3,
    lapTimeSec: number,
    speedKmh: number,
    totalG: number,
    offTrack: boolean
  ): SectorSplitEvent | null {
    // Lap clock ran backwards: the lap was restarted without completeLap()
    if (lapTimeSec < this.lastTimeSec) this.startLap();
    this.lastTimeSec = lapTimeSec;

    // Only a forward crossing out of the live sector counts: the grid sits in S3 before
    // the line, and the car can reverse back over a boundary.
    let event: SectorSplitEvent | null = null;
    if (this.prevSector === this.liveSector && sector === this.liveSector + 1) {
      event = this.closeSector(lapTimeSec);
      this.liveSector = sector;
      if (event.status === 'purple') this.save();
    }
    this.prevSector = sector;

    if (offTrack) this.clean[this.liveSector - 1] = false;
    if (speedKmh > this.topSpeedKmh) this.topSpeedKmh = speedKmh;
    if (speedKmh > this.bestSpeedTrapKmh) this.bestSpeedTrapKmh = speedKmh;
    if (totalG > this.maxG) this.maxG = totalG;

    return event;
  }

  /** Closes Sector 3, stores the lap and starts the next one. */
  public completeLap(lapNumber: number, lapTimeSec: number, trackId: string): LapRecord {
    if (trackId !== this.trackId) {
      // resetForTrack() was not called for this track: re-judge S1/S2 against its stored bests
      this.loadTrack(trackId);
      this.bestSpeedTrapKmh = this.topSpeedKmh;
      this.creditBest(0);
      this.creditBest(1);
    }

    const complete = this.liveSector === 3;
    if (complete) this.closeSector(lapTimeSec);

    const record: LapRecord = {
      lapNumber,
      totalSec: lapTimeSec,
      sectors: this.sectors,
      topSpeedKmh: this.topSpeedKmh,
      maxG: this.maxG,
      valid: complete && this.clean.every(Boolean),
    };
    if (record.valid && (this.bestLapSec === null || lapTimeSec < this.bestLapSec)) {
      this.bestLapSec = lapTimeSec;
    }
    this.laps.push(record);
    if (this.laps.length > MAX_LAPS) this.laps.shift();

    this.save();
    this.startLap();
    return record;
  }

  /** `28.412` under a minute, `1:23.456` above. */
  public formatTime(sec: number): string {
    if (!Number.isFinite(sec) || sec < 0) return '--.---';
    const ms = Math.round(sec * 1000);
    const mins = Math.floor(ms / 60000);
    const rem = ((ms % 60000) / 1000).toFixed(3);
    return mins > 0 ? `${mins}:${rem.padStart(6, '0')}` : rem;
  }

  private startLap(): void {
    this.liveSector = 1;
    this.prevSector = 0;
    this.sectorStartSec = 0;
    this.lastTimeSec = 0;
    this.sectors = [0, 0, 0];
    this.clean = [true, true, true];
    this.topSpeedKmh = 0;
    this.maxG = 0;
  }

  private closeSector(lapTimeSec: number): SectorSplitEvent {
    const i = this.liveSector - 1;
    const timeSec = lapTimeSec - this.sectorStartSec;
    const best = this.bestSectors[i];
    const prevLapSec = this.laps.at(-1)?.sectors[i] ?? 0;
    this.sectors[i] = timeSec;
    this.sectorStartSec = lapTimeSec;

    const status: SectorStatus = this.creditBest(i)
      ? 'purple'
      : prevLapSec > 0 && timeSec < prevLapSec
        ? 'green'
        : 'yellow';
    return { sector: this.liveSector, timeSec, status, deltaSec: best === null ? null : timeSec - best };
  }

  /** Takes the current lap's sector `i` as the new best if it is clean and faster. */
  private creditBest(i: number): boolean {
    const timeSec = this.sectors[i];
    const best = this.bestSectors[i];
    if (!this.clean[i] || timeSec <= 0 || (best !== null && timeSec >= best)) return false;
    this.bestSectors[i] = timeSec;
    return true;
  }

  private loadTrack(trackId: string): void {
    this.trackId = trackId;
    this.laps = [];
    this.bestSpeedTrapKmh = 0;
    this.bestSectors = [null, null, null];
    this.bestLapSec = null;
    try {
      const raw = localStorage.getItem(STORAGE_PREFIX + trackId);
      if (!raw) return;
      const parsed = JSON.parse(raw) as { sectors?: unknown[]; lap?: unknown };
      const s = parsed.sectors;
      if (Array.isArray(s)) this.bestSectors = [asTime(s[0]), asTime(s[1]), asTime(s[2])];
      this.bestLapSec = asTime(parsed.lap);
    } catch {
      // Corrupt / inaccessible storage: start without persisted bests.
    }
  }

  private save(): void {
    if (this.trackId === null) return;
    try {
      localStorage.setItem(
        STORAGE_PREFIX + this.trackId,
        JSON.stringify({ sectors: this.bestSectors, lap: this.bestLapSec })
      );
    } catch {
      // Quota exceeded / private mode: keep in-memory bests only.
    }
  }
}
