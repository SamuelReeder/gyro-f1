import * as THREE from 'three';

export type TimeOfDay = 'day' | 'sunset' | 'night';

interface AtmospherePreset {
  background: number;
  fogColor: number;
  fogDensity: number;
  exposure: number;
  hemiSky: number;
  hemiGround: number;
  hemiIntensity: number;
  sunColor: number;
  sunIntensity: number;
  sunOffset: THREE.Vector3;
  /** Vertical gradient stops (0 = zenith, 0.5 = horizon, 1 = nadir). */
  skyStops: Array<[number, string]>;
  sunDisc: { core: string; halo: string; radius: number } | null;
  clouds: { count: number; color: string; alpha: number } | null;
  stars: number;
  horizonGlow: string | null;
}

const PRESETS: Record<TimeOfDay, AtmospherePreset> = {
  day: {
    background: 0x7eb4e6,
    fogColor: 0xa5cce9,
    fogDensity: 0.00042,
    exposure: 1.14,
    hemiSky: 0xe4f2ff,
    hemiGround: 0x3b523b,
    hemiIntensity: 1.05,
    sunColor: 0xfff5e0,
    sunIntensity: 2.35,
    sunOffset: new THREE.Vector3(18, 28, 12),
    skyStops: [
      [0.0, '#123e84'],
      [0.32, '#3d7fc6'],
      [0.47, '#89bee8'],
      [0.515, '#e8f1fa'],
      [0.54, '#6e846e'],
      [1.0, '#273828'],
    ],
    sunDisc: { core: 'rgba(255, 252, 232, 0.95)', halo: 'rgba(255, 238, 195, 0.45)', radius: 68 },
    clouds: { count: 34, color: '255, 255, 255', alpha: 0.45 },
    stars: 0,
    horizonGlow: null,
  },
  sunset: {
    background: 0xe39a72,
    fogColor: 0xe8a27a,
    fogDensity: 0.00052,
    exposure: 1.06,
    hemiSky: 0xffc89a,
    hemiGround: 0x3d3446,
    hemiIntensity: 0.82,
    sunColor: 0xffb56b,
    sunIntensity: 2.6,
    sunOffset: new THREE.Vector3(32, 13, -18),
    skyStops: [
      [0.0, '#1c1a4a'],
      [0.18, '#3b2d6e'],
      [0.32, '#8a4f86'],
      [0.41, '#e9746a'],
      [0.465, '#ffa25e'],
      [0.505, '#ffd6a0'],
      [0.53, '#5a4a48'],
      [1.0, '#1e1c22'],
    ],
    sunDisc: { core: 'rgba(255, 236, 170, 1.0)', halo: 'rgba(255, 158, 84, 0.6)', radius: 84 },
    clouds: { count: 22, color: '255, 170, 130', alpha: 0.4 },
    stars: 0,
    horizonGlow: null,
  },
  night: {
    background: 0x050b1c,
    fogColor: 0x0b1426,
    fogDensity: 0.0006,
    exposure: 1.0,
    hemiSky: 0x5a7ba8,
    hemiGround: 0x1a2232,
    hemiIntensity: 0.95,
    sunColor: 0xdceaff,
    sunIntensity: 1.85,
    sunOffset: new THREE.Vector3(10, 34, 8),
    skyStops: [
      [0.0, '#02040d'],
      [0.25, '#061030'],
      [0.42, '#0d1d48'],
      [0.49, '#1c2d5c'],
      [0.52, '#141a24'],
      [1.0, '#07090d'],
    ],
    sunDisc: null,
    clouds: null,
    stars: 420,
    horizonGlow: 'rgba(255, 196, 140, 0.32)',
  },
};

const SKY_W = 512;
const SKY_H = 256;

/** Deterministic PRNG so the starfield/clouds are stable across mode switches. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Map a world direction to SphereGeometry equirect canvas coordinates. */
function dirToCanvas(dir: THREE.Vector3): { x: number; y: number } {
  const d = dir.clone().normalize();
  const theta = Math.acos(THREE.MathUtils.clamp(d.y, -1, 1));
  let phi = Math.atan2(d.z, -d.x);
  if (phi < 0) phi += Math.PI * 2;
  return { x: (phi / (Math.PI * 2)) * SKY_W, y: (theta / Math.PI) * SKY_H };
}

function paintSky(p: AtmospherePreset): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = SKY_W;
  canvas.height = SKY_H;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const grad = ctx.createLinearGradient(0, 0, 0, SKY_H);
  for (const [stop, color] of p.skyStops) grad.addColorStop(stop, color);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, SKY_W, SKY_H);

  const rand = mulberry32(0xf1);
  const horizonY = SKY_H * 0.5;

  // Starfield (upper hemisphere only, denser toward zenith)
  for (let i = 0; i < p.stars; i++) {
    const x = rand() * SKY_W;
    const y = Math.pow(rand(), 1.4) * horizonY * 0.94;
    const r = rand() < 0.08 ? 1.3 : 0.6 + rand() * 0.5;
    ctx.fillStyle = `rgba(235, 242, 255, ${(0.35 + rand() * 0.65).toFixed(3)})`;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }

  // City / floodlight stadium glow hugging the horizon
  if (p.horizonGlow) {
    const g = ctx.createLinearGradient(0, horizonY - 34, 0, horizonY + 4);
    g.addColorStop(0.0, 'rgba(255, 196, 140, 0)');
    g.addColorStop(1.0, p.horizonGlow);
    ctx.fillStyle = g;
    ctx.fillRect(0, horizonY - 34, SKY_W, 38);
    for (let i = 0; i < 9; i++) {
      const cx = rand() * SKY_W;
      const rg = ctx.createRadialGradient(cx, horizonY, 2, cx, horizonY, 26 + rand() * 30);
      rg.addColorStop(0.0, 'rgba(220, 234, 255, 0.35)');
      rg.addColorStop(1.0, 'rgba(220, 234, 255, 0)');
      ctx.fillStyle = rg;
      ctx.fillRect(cx - 60, horizonY - 60, 120, 64);
    }
  }

  // Sun disc + halo placed along the preset's real sun direction
  if (p.sunDisc) {
    const { x, y } = dirToCanvas(p.sunOffset);
    const halo = ctx.createRadialGradient(x, y, 3, x, y, p.sunDisc.radius);
    halo.addColorStop(0.0, p.sunDisc.core);
    halo.addColorStop(0.25, p.sunDisc.halo);
    halo.addColorStop(1.0, p.sunDisc.halo.replace(/[\d.]+\)$/, '0)'));
    ctx.fillStyle = halo;
    ctx.fillRect(x - p.sunDisc.radius, y - p.sunDisc.radius, p.sunDisc.radius * 2, p.sunDisc.radius * 2);
  }

  // Soft high-altitude cloud streaks
  if (p.clouds) {
    for (let c = 0; c < p.clouds.count; c++) {
      const cx = (c * 97) % SKY_W;
      const cy = 62 + ((c * 31) % 52);
      const rx = 24 + ((c * 17) % 44);
      const ry = 4 + ((c * 7) % 9);
      const cg = ctx.createRadialGradient(cx, cy, 2, cx, cy, rx);
      cg.addColorStop(0.0, `rgba(${p.clouds.color}, ${p.clouds.alpha})`);
      cg.addColorStop(1.0, `rgba(${p.clouds.color}, 0)`);
      ctx.save();
      ctx.translate(cx, cy);
      ctx.scale(1, ry / rx);
      ctx.fillStyle = cg;
      ctx.beginPath();
      ctx.arc(0, 0, rx, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }

  return canvas;
}

export class AtmosphereManager {
  public readonly skyDome: THREE.Mesh;
  public currentMode: TimeOfDay = 'day';

  private readonly scene: THREE.Scene;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly hemiLight: THREE.HemisphereLight;
  private readonly sunLight: THREE.DirectionalLight;
  private readonly skyMaterial: THREE.MeshBasicMaterial;
  private skyTexture: THREE.Texture | null = null;
  private readonly sunOffset = new THREE.Vector3();
  private readonly targetSunOffset = new THREE.Vector3();

  constructor(
    scene: THREE.Scene,
    renderer: THREE.WebGLRenderer,
    hemiLight: THREE.HemisphereLight,
    sunLight: THREE.DirectionalLight
  ) {
    this.scene = scene;
    this.renderer = renderer;
    this.hemiLight = hemiLight;
    this.sunLight = sunLight;

    this.skyMaterial = new THREE.MeshBasicMaterial({ side: THREE.BackSide, fog: false, depthWrite: false });
    this.skyDome = new THREE.Mesh(new THREE.SphereGeometry(2200, 32, 20), this.skyMaterial);
    this.skyDome.renderOrder = -1;
    this.skyDome.frustumCulled = false;
    scene.add(this.skyDome);

    this.setTimeOfDay('day');
    this.sunOffset.copy(this.targetSunOffset);
  }

  public setTimeOfDay(mode: TimeOfDay): void {
    const p = PRESETS[mode];
    this.currentMode = mode;

    // Sky dome texture
    const prevSky = this.skyTexture;
    const canvas = paintSky(p);
    this.skyTexture = null;
    if (canvas) {
      const tex = new THREE.CanvasTexture(canvas);
      tex.colorSpace = THREE.SRGBColorSpace;
      this.skyTexture = tex;
      this.skyMaterial.map = tex;
      this.skyMaterial.color.set(0xffffff);
    } else {
      this.skyMaterial.map = null;
      this.skyMaterial.color.set(p.background);
    }
    this.skyMaterial.needsUpdate = true;
    prevSky?.dispose();

    // Background, fog, exposure
    if (this.scene.background instanceof THREE.Color) this.scene.background.set(p.background);
    else this.scene.background = new THREE.Color(p.background);
    if (this.scene.fog instanceof THREE.FogExp2) {
      this.scene.fog.color.set(p.fogColor);
      this.scene.fog.density = p.fogDensity;
    } else {
      this.scene.fog = new THREE.FogExp2(p.fogColor, p.fogDensity);
    }
    this.renderer.toneMappingExposure = p.exposure;

    // Lights
    this.hemiLight.color.set(p.hemiSky);
    this.hemiLight.groundColor.set(p.hemiGround);
    this.hemiLight.intensity = p.hemiIntensity;
    this.sunLight.color.set(p.sunColor);
    this.sunLight.intensity = p.sunIntensity;
    this.targetSunOffset.copy(p.sunOffset);

    this.regenerateEnvironment();
  }

  public followCar(x: number, y: number, z: number): void {
    // Ease the sun direction toward the active preset so mode switches sweep smoothly
    this.sunOffset.lerp(this.targetSunOffset, 0.08);
    this.skyDome.position.set(x, y, z);
    this.sunLight.position.set(x + this.sunOffset.x, y + this.sunOffset.y, z + this.sunOffset.z);
    this.sunLight.target.position.set(x, y, z);
    this.sunLight.target.updateMatrixWorld();
  }

  private regenerateEnvironment(): void {
    const prevEnv = this.scene.environment;
    let pmrem: THREE.PMREMGenerator | null = null;
    let envGeo: THREE.SphereGeometry | null = null;
    let envMat: THREE.MeshBasicMaterial | null = null;
    try {
      pmrem = new THREE.PMREMGenerator(this.renderer);
      const envScene = new THREE.Scene();
      envGeo = new THREE.SphereGeometry(50, 20, 12);
      envMat = new THREE.MeshBasicMaterial({ side: THREE.BackSide });
      if (this.skyTexture) envMat.map = this.skyTexture;
      else envMat.color.set(PRESETS[this.currentMode].background);
      envScene.add(new THREE.Mesh(envGeo, envMat));
      const next = pmrem.fromScene(envScene, 0.04).texture;
      this.scene.environment = next;
      if (prevEnv && prevEnv !== next) prevEnv.dispose();
    } catch {
      // PMREM unsupported (headless / stub renderer) — keep previous environment
    } finally {
      pmrem?.dispose();
      envGeo?.dispose();
      envMat?.dispose();
    }
  }
}

export type StartLightsPhase = 'idle' | 'lighting' | 'hold' | 'go';

/**
 * F1 5-red-lights race start sequence: one light per second, then a random
 * 0.2–3.0 s hold before all lights go out (GO!).
 */
export class RaceStartLights {
  public phase: StartLightsPhase = 'idle';
  public litCount = 0;
  private timer = 0;
  private holdTime = 0;
  private readonly rng: () => number;

  constructor(rng: () => number = Math.random) {
    this.rng = rng;
  }

  public start(): void {
    this.phase = 'lighting';
    this.litCount = 0;
    this.timer = 0;
    this.holdTime = 0.2 + this.rng() * 2.8;
  }

  public reset(): void {
    this.phase = 'idle';
    this.litCount = 0;
    this.timer = 0;
  }

  /** Advance the sequence; returns true on the exact frame the lights go out. */
  public update(dt: number): boolean {
    if (this.phase === 'lighting') {
      this.timer += dt;
      this.litCount = Math.min(5, 1 + Math.floor(this.timer));
      if (this.timer >= 4) {
        this.phase = 'hold';
        this.timer = 0;
      }
    } else if (this.phase === 'hold') {
      this.timer += dt;
      if (this.timer >= this.holdTime) {
        this.phase = 'go';
        this.litCount = 0;
        return true;
      }
    }
    return false;
  }
}
