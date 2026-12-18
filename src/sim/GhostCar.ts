import * as THREE from 'three';
import type { CarTelemetry } from './F1Physics';

export interface GhostSample {
  timeSec: number;
  progress: number;
  x: number;
  y: number;
  z: number;
  yaw: number;
}

interface GhostLap {
  lapTimeSec: number;
  samples: GhostSample[];
  /** Running max of samples[i].progress so progress→time lookup stays monotonic (handles brief reversing). */
  monoProgress: Float64Array;
}

const SAMPLE_INTERVAL_SEC = 1 / 20;
const MIN_SAMPLES_FOR_LAP = 20;
const STORAGE_PREFIX = 'f1gyro.ghost.v1.';
const STORAGE_MAX_BYTES = 120 * 1024;
const HIDE_RADIUS_M = 4;
const FADE_RANGE_M = 6;
const TWO_PI = Math.PI * 2;

function wrapAngle(a: number): number {
  a = (a + Math.PI) % TWO_PI;
  if (a < 0) a += TWO_PI;
  return a - Math.PI;
}

function lerpAngle(a: number, b: number, t: number): number {
  return a + wrapAngle(b - a) * t;
}

/**
 * Personal-best ghost car + live time delta.
 *
 * Coordinates follow F1Physics: world XZ ground plane, `y` = road height,
 * yaw = 0 faces -Z, rotation about +Y. `progress` is unwrapped while recording so a lap
 * runs continuously (e.g. -0.002 → 1.001) even when the sample straddles the S/F line.
 */
export class GhostCar {
  public readonly mesh: THREE.Group;
  public enabled = true;

  private trackId: string | null = null;
  private recording: GhostSample[] = [];
  private lastSampleTime = -Infinity;
  private bestLap: GhostLap | null = null;
  private playerX = NaN;
  private playerZ = NaN;
  private readonly fadeMaterials: Array<{ mat: THREE.Material; base: number }> = [];

  constructor() {
    this.mesh = this.buildMesh();
    this.mesh.visible = false;
  }

  public get bestLapTimeSec(): number | null {
    return this.bestLap ? this.bestLap.lapTimeSec : null;
  }

  public get hasBestLap(): boolean {
    return this.bestLap !== null;
  }

  /** Clears current recording & best lap (call when switching tracks). */
  public resetTrack(): void {
    this.recording = [];
    this.lastSampleTime = -Infinity;
    this.bestLap = null;
    this.mesh.visible = false;
  }

  /** Resets state and restores any persisted PB ghost for `trackId`. */
  public loadForTrack(trackId: string): void {
    this.resetTrack();
    this.trackId = trackId;
    try {
      if (typeof localStorage === 'undefined') return;
      const raw = localStorage.getItem(STORAGE_PREFIX + trackId);
      if (!raw) return;
      const parsed = JSON.parse(raw) as { v?: number; lapTimeSec?: number; s?: number[] };
      if (parsed.v !== 1 || typeof parsed.lapTimeSec !== 'number' || !Array.isArray(parsed.s)) return;
      const flat = parsed.s;
      const samples: GhostSample[] = [];
      for (let i = 0; i + 5 < flat.length; i += 6) {
        samples.push({
          timeSec: flat[i],
          progress: flat[i + 1],
          x: flat[i + 2],
          y: flat[i + 3],
          z: flat[i + 4],
          yaw: flat[i + 5],
        });
      }
      if (samples.length >= MIN_SAMPLES_FOR_LAP && samples.every((s) => Number.isFinite(s.timeSec + s.x + s.y + s.z + s.yaw + s.progress))) {
        this.bestLap = GhostCar.makeLap(parsed.lapTimeSec, samples);
      }
    } catch {
      // Corrupt / inaccessible storage: run without a persisted ghost.
    }
  }

  /** Call every physics/render frame during a valid lap; internally throttled to ~20 Hz. */
  public recordSample(lapTimeSec: number, t: CarTelemetry): void {
    this.playerX = t.x;
    this.playerZ = t.z;

    // Lap timer restarted (reset / new lap without onLapCompleted) → start a fresh recording.
    if (lapTimeSec < this.lastSampleTime) {
      this.recording = [];
      this.lastSampleTime = -Infinity;
    }
    if (lapTimeSec - this.lastSampleTime < SAMPLE_INTERVAL_SEC) return;

    let p = t.trackSample.progress;
    const prev = this.recording[this.recording.length - 1];
    if (prev) {
      while (p - prev.progress < -0.5) p += 1;
      while (p - prev.progress > 0.5) p -= 1;
    } else if (p > 0.5) {
      p -= 1; // lap started just before the S/F node
    }

    this.recording.push({ timeSec: lapTimeSec, progress: p, x: t.x, y: t.y, z: t.z, yaw: t.yaw });
    this.lastSampleTime = lapTimeSec;
  }

  public onLapCompleted(lapTimeSec: number, isNewBest: boolean, trackId: string): void {
    if (this.trackId !== trackId) {
      // Recording belongs to whichever track is active now; drop a stale PB from another track.
      if (this.trackId !== null) this.bestLap = null;
      this.trackId = trackId;
    }

    const rec = this.recording;
    this.recording = [];
    this.lastSampleTime = -Infinity;

    if (!isNewBest || rec.length < MIN_SAMPLES_FOR_LAP) return;
    // Never replace a faster persisted ghost with a slower session PB.
    if (this.bestLap && this.bestLap.lapTimeSec <= lapTimeSec) return;

    // Close the lap at its exact finish time so the delta resolves cleanly at the line.
    const last = rec[rec.length - 1];
    if (lapTimeSec > last.timeSec) {
      rec.push({ ...last, timeSec: lapTimeSec, progress: Math.max(last.progress, 1) });
    }

    this.bestLap = GhostCar.makeLap(lapTimeSec, rec);
    this.save(trackId);
  }

  /**
   * Advances the ghost to `lapTimeSec` and returns the live delta vs PB at `currentProgress`
   * (negative = ahead of PB, positive = behind). Optional `playerPos` overrides the last
   * recorded player position used for proximity fade.
   */
  public update(
    lapTimeSec: number,
    currentProgress: number,
    playerPos?: { x: number; z: number }
  ): { deltaSec: number | null; ghostPos: { x: number; z: number } | null } {
    const lap = this.bestLap;
    if (!lap) {
      this.mesh.visible = false;
      return { deltaSec: null, ghostPos: null };
    }

    const samples = lap.samples;
    const first = samples[0];
    const last = samples[samples.length - 1];

    // --- Ghost pose at lapTimeSec ---
    let ghostPos: { x: number; z: number } | null = null;
    let ghostProgress: number;
    if (lapTimeSec >= first.timeSec && lapTimeSec <= last.timeSec) {
      const i = GhostCar.upperIndexByTime(samples, lapTimeSec);
      const a = samples[Math.max(0, i - 1)];
      const b = samples[i];
      const span = b.timeSec - a.timeSec;
      const k = span > 1e-6 ? (lapTimeSec - a.timeSec) / span : 0;
      const gx = a.x + (b.x - a.x) * k;
      const gy = a.y + (b.y - a.y) * k;
      const gz = a.z + (b.z - a.z) * k;
      this.mesh.position.set(gx, gy, gz);
      this.mesh.rotation.set(0, lerpAngle(a.yaw, b.yaw, k), 0, 'YXZ');
      ghostPos = { x: gx, z: gz };
      ghostProgress = a.progress + (b.progress - a.progress) * k;
    } else {
      ghostProgress = lapTimeSec < first.timeSec ? first.progress : last.progress;
    }

    // --- Proximity fade (never obstruct the cockpit view) ---
    const px = playerPos ? playerPos.x : this.playerX;
    const pz = playerPos ? playerPos.z : this.playerZ;
    let fade = 1;
    if (ghostPos && Number.isFinite(px) && Number.isFinite(pz)) {
      const d = Math.hypot(ghostPos.x - px, ghostPos.z - pz);
      fade = Math.min(1, Math.max(0, (d - HIDE_RADIUS_M) / FADE_RANGE_M));
    }
    const visible = this.enabled && ghostPos !== null && fade > 0.01;
    this.mesh.visible = visible;
    if (visible) {
      for (const f of this.fadeMaterials) f.mat.opacity = f.base * fade;
    }

    // --- Live delta ---
    // Unwrap raw [0,1) progress to whichever lap-relative value is nearest the ghost's progress.
    let p = currentProgress;
    let bestDiff = Math.abs(p - ghostProgress);
    for (const cand of [currentProgress - 1, currentProgress + 1]) {
      const diff = Math.abs(cand - ghostProgress);
      if (diff < bestDiff) {
        bestDiff = diff;
        p = cand;
      }
    }
    const pbTime = GhostCar.timeAtProgress(lap, p);
    const deltaSec = pbTime === null ? null : lapTimeSec - pbTime;

    return { deltaSec, ghostPos: this.enabled ? ghostPos : null };
  }

  public dispose(): void {
    this.mesh.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.geometry) m.geometry.dispose();
    });
    for (const f of this.fadeMaterials) f.mat.dispose();
  }

  // ---------------------------------------------------------------------------

  private static makeLap(lapTimeSec: number, samples: GhostSample[]): GhostLap {
    const mono = new Float64Array(samples.length);
    let m = -Infinity;
    for (let i = 0; i < samples.length; i++) {
      m = Math.max(m, samples[i].progress);
      mono[i] = m;
    }
    return { lapTimeSec, samples, monoProgress: mono };
  }

  /** First index whose timeSec >= t (clamped to [1, n-1] for interpolation with i-1). */
  private static upperIndexByTime(samples: GhostSample[], t: number): number {
    let lo = 1;
    let hi = samples.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (samples[mid].timeSec < t) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  private static timeAtProgress(lap: GhostLap, p: number): number | null {
    const mono = lap.monoProgress;
    const s = lap.samples;
    const n = mono.length;
    if (n < 2 || p < mono[0] || p > mono[n - 1]) return null;
    let lo = 1;
    let hi = n - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (mono[mid] < p) lo = mid + 1;
      else hi = mid;
    }
    const a = lo - 1;
    const span = mono[lo] - mono[a];
    const k = span > 1e-9 ? (p - mono[a]) / span : 1;
    return s[a].timeSec + (s[lo].timeSec - s[a].timeSec) * k;
  }

  private save(trackId: string): void {
    const lap = this.bestLap;
    if (!lap) return;
    try {
      if (typeof localStorage === 'undefined') return;
      const r = (v: number, d: number): number => Math.round(v * d) / d;
      let samples = lap.samples;
      // Decimate (keeping endpoints) until the payload fits the storage budget.
      for (let attempt = 0; attempt < 4; attempt++) {
        const flat: number[] = [];
        for (const s of samples) {
          flat.push(r(s.timeSec, 1000), r(s.progress, 100000), r(s.x, 100), r(s.y, 100), r(s.z, 100), r(s.yaw, 1000));
        }
        const json = JSON.stringify({ v: 1, lapTimeSec: lap.lapTimeSec, s: flat });
        // ASCII-only JSON: 1 char == 1 byte.
        if (json.length <= STORAGE_MAX_BYTES) {
          localStorage.setItem(STORAGE_PREFIX + trackId, json);
          return;
        }
        const last = samples[samples.length - 1];
        samples = samples.filter((_, i) => i % 2 === 0);
        if (samples[samples.length - 1] !== last) samples.push(last);
        if (samples.length < MIN_SAMPLES_FOR_LAP) return;
      }
    } catch {
      // Quota exceeded / private mode: keep the in-memory ghost only.
    }
  }

  private buildMesh(): THREE.Group {
    const group = new THREE.Group();
    group.name = 'PBGhostCar';

    const bodyMat = new THREE.MeshBasicMaterial({
      color: 0x2fe6ff,
      transparent: true,
      opacity: 0.34,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const tyreMat = new THREE.MeshBasicMaterial({
      color: 0x1ab8d8,
      transparent: true,
      opacity: 0.26,
      depthWrite: false,
    });
    const edgeMat = new THREE.LineBasicMaterial({
      color: 0xa8f8ff,
      transparent: true,
      opacity: 0.8,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.fadeMaterials.push({ mat: bodyMat, base: bodyMat.opacity }, { mat: tyreMat, base: tyreMat.opacity }, { mat: edgeMat, base: edgeMat.opacity });

    const add = (
      geom: THREE.BufferGeometry,
      mat: THREE.Material,
      pos: [number, number, number],
      rot: [number, number, number] = [0, 0, 0],
      scale: [number, number, number] = [1, 1, 1],
      edgeThresholdDeg = 28
    ): void => {
      const mesh = new THREE.Mesh(geom, mat);
      mesh.position.set(...pos);
      mesh.rotation.set(...rot);
      mesh.scale.set(...scale);
      mesh.renderOrder = 10;
      const edges = new THREE.LineSegments(new THREE.EdgesGeometry(geom, edgeThresholdDeg), edgeMat);
      edges.renderOrder = 11;
      mesh.add(edges);
      group.add(mesh);
    };

    const toFront: [number, number, number] = [-Math.PI / 2, 0, 0]; // cylinder +Y → -Z (car forward)

    // Curved, tapering nose cone
    add(new THREE.CylinderGeometry(0.07, 0.26, 1.7, 14, 1), bodyMat, [0, 0.34, -1.95], [-Math.PI / 2 - 0.07, 0, 0], [1, 1, 0.62]);
    // Monocoque / cockpit tub
    add(new THREE.BoxGeometry(0.62, 0.46, 1.9), bodyMat, [0, 0.42, -0.3]);
    // Engine cover tapering to the rear
    add(new THREE.CylinderGeometry(0.1, 0.34, 1.9, 14, 1), bodyMat, [0, 0.55, 1.35], [Math.PI / 2, 0, 0], [1, 1, 0.9]);
    // Airbox intake above the driver
    add(new THREE.CylinderGeometry(0.12, 0.16, 0.42, 10), bodyMat, [0, 0.86, 0.4]);
    // Sidepods (sculpted with slight inward taper)
    for (const side of [-1, 1]) {
      add(new THREE.CylinderGeometry(0.18, 0.27, 1.55, 10, 1), bodyMat, [side * 0.56, 0.34, 0.55], [Math.PI / 2, 0, side * 0.05], [1.25, 1, 0.75]);
    }
    // Floor
    add(new THREE.BoxGeometry(1.45, 0.03, 3.3), bodyMat, [0, 0.07, 0.35]);

    // Halo: arc opening to the rear + central pillar
    add(new THREE.TorusGeometry(0.36, 0.028, 6, 22, Math.PI), bodyMat, [0, 0.86, -0.25], toFront);
    add(new THREE.BoxGeometry(0.05, 0.3, 0.05), bodyMat, [0, 0.74, -0.65], [-0.45, 0, 0]);

    // Front wing: mainplane, flap, endplates
    add(new THREE.BoxGeometry(1.86, 0.035, 0.42), bodyMat, [0, 0.11, -2.62]);
    add(new THREE.BoxGeometry(1.7, 0.03, 0.2), bodyMat, [0, 0.2, -2.45], [0.35, 0, 0]);
    for (const side of [-1, 1]) {
      add(new THREE.BoxGeometry(0.03, 0.22, 0.52), bodyMat, [side * 0.93, 0.17, -2.58]);
    }

    // Rear wing: mainplane, DRS flap, endplates, pylon
    add(new THREE.BoxGeometry(0.98, 0.035, 0.3), bodyMat, [0, 0.9, 2.45]);
    add(new THREE.BoxGeometry(0.98, 0.03, 0.18), bodyMat, [0, 1.0, 2.34], [-0.4, 0, 0]);
    for (const side of [-1, 1]) {
      add(new THREE.BoxGeometry(0.03, 0.5, 0.56), bodyMat, [side * 0.5, 0.82, 2.42]);
    }
    add(new THREE.BoxGeometry(0.05, 0.42, 0.08), bodyMat, [0, 0.66, 2.42]);

    // Wheels (axle along X)
    const wheelRot: [number, number, number] = [0, 0, Math.PI / 2];
    const frontWheel = new THREE.CylinderGeometry(0.33, 0.33, 0.36, 20, 1);
    const rearWheel = new THREE.CylinderGeometry(0.36, 0.36, 0.44, 20, 1);
    for (const side of [-1, 1]) {
      add(frontWheel, tyreMat, [side * 0.82, 0.33, -1.6], wheelRot, [1, 1, 1], 40);
      add(rearWheel, tyreMat, [side * 0.8, 0.36, 1.85], wheelRot, [1, 1, 1], 40);
    }

    return group;
  }
}
