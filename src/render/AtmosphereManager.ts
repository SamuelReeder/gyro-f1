import * as THREE from 'three';

export type TimeOfDay = 'day' | 'sunset' | 'night';

/** Emissive "studio" panel baked into the reflection environment (direction + angular size in degrees). */
interface EnvPanel {
  azimuthDeg: number;
  elevationDeg: number;
  widthDeg: number;
  heightDeg: number;
  color: number;
  /** HDR multiplier: values above 1 survive into the half-float PMREM target and read as specular highlights */
  intensity: number;
}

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
  /** Additive billboards locked to the dome: [colour, opacity] for the sun halo and the horizon scattering band */
  flare: { halo: number; haloOpacity: number; haloScale: number; scatter: number; scatterOpacity: number } | null;
  /** How far the trackside floodlights are switched on (0 = off at midday, 1 = full night race) */
  floodlightLevel: number;
  env: { ground: number; horizon: number; horizonIntensity: number; sunIntensity: number; panels: EnvPanel[] };
}

const ring = (count: number, elevationDeg: number, panel: Omit<EnvPanel, 'azimuthDeg' | 'elevationDeg'>): EnvPanel[] =>
  Array.from({ length: count }, (_, i) => ({ ...panel, azimuthDeg: ((i + 0.5) / count) * 360, elevationDeg }));

const PRESETS: Record<TimeOfDay, AtmospherePreset> = {
  day: {
    background: 0x7eb4e6,
    fogColor: 0xb4cfe4,
    fogDensity: 0.0004,
    exposure: 1.08,
    hemiSky: 0xdcecff,
    hemiGround: 0x4a5540,
    hemiIntensity: 0.78,
    sunColor: 0xfff1d6,
    sunIntensity: 3.0,
    sunOffset: new THREE.Vector3(18, 28, 12),
    skyStops: [
      [0.0, '#0f3a80'],
      [0.28, '#2f72c0'],
      [0.43, '#79b2e4'],
      [0.485, '#c4def2'],
      [0.505, '#f0f2ee'],
      [0.53, '#8d9a8c'],
      [1.0, '#273828'],
    ],
    sunDisc: { core: 'rgba(255, 252, 236, 1.0)', halo: 'rgba(255, 240, 205, 0.4)', radius: 120 },
    clouds: { count: 26, color: '255, 255, 255', alpha: 0.34 },
    stars: 0,
    horizonGlow: null,
    flare: { halo: 0xfff0cc, haloOpacity: 0.5, haloScale: 1500, scatter: 0xfff3dc, scatterOpacity: 0.14 },
    floodlightLevel: 0,
    env: {
      ground: 0x1d1f20,
      horizon: 0xffe9c8,
      horizonIntensity: 1.25,
      sunIntensity: 42,
      panels: [
        { azimuthDeg: 20, elevationDeg: 58, widthDeg: 64, heightDeg: 8, color: 0xffffff, intensity: 3.4 },
        { azimuthDeg: 200, elevationDeg: 58, widthDeg: 64, heightDeg: 8, color: 0xeaf4ff, intensity: 2.8 },
      ],
    },
  },
  sunset: {
    background: 0xe0905e,
    fogColor: 0xdf9c74,
    fogDensity: 0.00054,
    exposure: 1.06,
    hemiSky: 0x9585e0,
    hemiGround: 0x4b3540,
    hemiIntensity: 1.3,
    sunColor: 0xffa44a,
    sunIntensity: 4.3,
    sunOffset: new THREE.Vector3(32, 10.5, -18),
    skyStops: [
      [0.0, '#16163f'],
      [0.16, '#2f2868'],
      [0.29, '#6a4387'],
      [0.385, '#c9617a'],
      [0.445, '#f58b54'],
      [0.485, '#ffbc6c'],
      [0.505, '#ffe0a6'],
      [0.53, '#5d4743'],
      [1.0, '#1e1a22'],
    ],
    sunDisc: { core: 'rgba(255, 240, 184, 1.0)', halo: 'rgba(255, 166, 84, 0.6)', radius: 150 },
    clouds: { count: 20, color: '255, 158, 124', alpha: 0.34 },
    stars: 0,
    horizonGlow: null,
    flare: { halo: 0xffa650, haloOpacity: 0.72, haloScale: 2000, scatter: 0xff8a3c, scatterOpacity: 0.34 },
    floodlightLevel: 0.45,
    env: {
      ground: 0x17131a,
      horizon: 0xff9a48,
      horizonIntensity: 2.6,
      sunIntensity: 55,
      panels: [
        { azimuthDeg: 150, elevationDeg: 52, widthDeg: 70, heightDeg: 9, color: 0xb4a6ff, intensity: 1.9 },
        { azimuthDeg: 330, elevationDeg: 40, widthDeg: 60, heightDeg: 7, color: 0xffc07a, intensity: 3.2 },
      ],
    },
  },
  night: {
    background: 0x030818,
    fogColor: 0x0a1226,
    fogDensity: 0.00052,
    exposure: 1.08,
    hemiSky: 0x86a6e0,
    hemiGround: 0x1b2433,
    hemiIntensity: 0.72,
    sunColor: 0xeaf2ff,
    sunIntensity: 2.9,
    sunOffset: new THREE.Vector3(10, 34, 8),
    skyStops: [
      [0.0, '#010208'],
      [0.24, '#030a20'],
      [0.4, '#071536'],
      [0.48, '#12234e'],
      [0.505, '#1d2c50'],
      [0.53, '#0c1018'],
      [1.0, '#040508'],
    ],
    sunDisc: null,
    clouds: null,
    stars: 900,
    horizonGlow: 'rgba(255, 190, 132, 0.3)',
    flare: null,
    floodlightLevel: 1,
    env: {
      ground: 0x08090c,
      horizon: 0x6f8fd0,
      horizonIntensity: 0.5,
      sunIntensity: 0,
      panels: [
        // Stadium floodlight banks ringing the circuit, plus two long cool strips raking the bodywork for rim light
        ...ring(8, 34, { widthDeg: 13, heightDeg: 6, color: 0xf2f7ff, intensity: 11 }),
        { azimuthDeg: 90, elevationDeg: 68, widthDeg: 74, heightDeg: 5, color: 0xffffff, intensity: 5 },
        { azimuthDeg: 270, elevationDeg: 14, widthDeg: 80, heightDeg: 3, color: 0x8db4ff, intensity: 2.6 },
      ],
    },
  },
};

const SKY_W = 1024;
const SKY_H = 512;
const DOME_RADIUS = 2200;

// Car shadow rig: the light sits a fixed distance away, so depth precision never depends on the preset
const SHADOW_LIGHT_DIST = 48;
const SHADOW_HALF_EXTENT = 6.5; // covers the car plus a rival running wheel to wheel
const SHADOW_NEAR = 4; // still reaches the Monaco tunnel roof along a low sun
const SHADOW_FAR = 78;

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
  /** Runs `draw` at x and again one canvas width either side, so nothing is cut off at the dome's seam */
  const wrapped = (x: number, draw: (x: number) => void): void => {
    for (const dx of [-SKY_W, 0, SKY_W]) draw(x + dx);
  };

  // City / floodlight stadium glow hugging the horizon
  if (p.horizonGlow) {
    const g = ctx.createLinearGradient(0, horizonY - 60, 0, horizonY + 6);
    g.addColorStop(0.0, 'rgba(255, 190, 132, 0)');
    g.addColorStop(1.0, p.horizonGlow);
    ctx.fillStyle = g;
    ctx.fillRect(0, horizonY - 60, SKY_W, 66);
    for (let i = 0; i < 9; i++) {
      const r = 60 + rand() * 60;
      wrapped(rand() * SKY_W, (cx) => {
        const rg = ctx.createRadialGradient(cx, horizonY, 2, cx, horizonY, r);
        rg.addColorStop(0.0, 'rgba(206, 224, 255, 0.28)');
        rg.addColorStop(1.0, 'rgba(206, 224, 255, 0)');
        ctx.fillStyle = rg;
        ctx.fillRect(cx - r, horizonY - r, r * 2, r + 6);
      });
    }
  }

  // Sun disc + halo placed along the preset's real sun direction
  const disc = p.sunDisc;
  if (disc) {
    const { x, y } = dirToCanvas(p.sunOffset);
    wrapped(x, (cx) => {
      const halo = ctx.createRadialGradient(cx, y, 4, cx, y, disc.radius);
      halo.addColorStop(0.0, disc.core);
      halo.addColorStop(0.05, disc.halo);
      halo.addColorStop(1.0, disc.halo.replace(/[\d.]+\)$/, '0)'));
      ctx.fillStyle = halo;
      ctx.fillRect(cx - disc.radius, y - disc.radius, disc.radius * 2, disc.radius * 2);
    });
  }

  // High-altitude cloud streaks, each a short run of overlapping soft puffs
  if (p.clouds) {
    for (let c = 0; c < p.clouds.count; c++) {
      const cx = rand() * SKY_W;
      const cy = 128 + rand() * 92;
      const spread = 40 + rand() * 80;
      for (let k = 0; k < 5; k++) {
        const rx = 22 + rand() * 46;
        const ry = 3 + rand() * 6;
        const px = cx + (rand() - 0.5) * spread * 2;
        const py = cy + (rand() - 0.5) * 9;
        wrapped(px, (x) => {
          ctx.save();
          ctx.translate(x, py);
          ctx.scale(1, ry / rx);
          const cg = ctx.createRadialGradient(0, 0, 1, 0, 0, rx);
          cg.addColorStop(0.0, `rgba(${p.clouds!.color}, ${p.clouds!.alpha})`);
          cg.addColorStop(1.0, `rgba(${p.clouds!.color}, 0)`);
          ctx.fillStyle = cg;
          ctx.beginPath();
          ctx.arc(0, 0, rx, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        });
      }
    }
  }

  return canvas;
}

/** Soft radial falloff shared by the sun halo and the horizon scattering band */
function createGlowTexture(): THREE.Texture | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 128;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const g = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
  g.addColorStop(0.0, 'rgba(255, 255, 255, 1)');
  g.addColorStop(0.07, 'rgba(255, 255, 255, 0.72)');
  g.addColorStop(0.2, 'rgba(255, 255, 255, 0.3)');
  g.addColorStop(0.5, 'rgba(255, 255, 255, 0.08)');
  g.addColorStop(1.0, 'rgba(255, 255, 255, 0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(canvas);
}

/** Night canopy: a single point cloud on the dome whose stars twinkle independently in the vertex shader */
function createStarfield(count: number): THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial> {
  const rand = mulberry32(0x57a2);
  const pos = new Float32Array(count * 3);
  const star = new Float32Array(count * 3); // size (px), phase, warmth
  for (let i = 0; i < count; i++) {
    const az = rand() * Math.PI * 2;
    const y = 0.05 + 0.95 * rand();
    const r = Math.sqrt(1 - y * y);
    pos.set([Math.cos(az) * r * DOME_RADIUS * 0.97, y * DOME_RADIUS * 0.97, Math.sin(az) * r * DOME_RADIUS * 0.97], i * 3);
    star.set([rand() < 0.07 ? 3.4 + rand() * 1.6 : 1.5 + rand() * 1.1, rand() * Math.PI * 2, rand()], i * 3);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('aStar', new THREE.BufferAttribute(star, 3));
  const mat = new THREE.ShaderMaterial({
    uniforms: { uTime: { value: 0 }, uScale: { value: 1 }, uOpacity: { value: 1 } },
    vertexShader: /* glsl */ `
      attribute vec3 aStar;
      uniform float uTime;
      uniform float uScale;
      varying vec4 vStar;
      void main() {
        float twinkle = 0.68 + 0.32 * sin(uTime * (1.1 + aStar.z * 2.6) + aStar.y);
        float altitude = smoothstep(80.0, 700.0, position.y);
        vStar = vec4(mix(vec3(0.8, 0.9, 1.15), vec3(1.15, 1.02, 0.86), aStar.z * aStar.z), twinkle * altitude);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        gl_PointSize = aStar.x * uScale;
      }`,
    fragmentShader: /* glsl */ `
      uniform float uOpacity;
      varying vec4 vStar;
      void main() {
        float d = length(gl_PointCoord - 0.5) * 2.0;
        gl_FragColor = vec4(vStar.rgb, vStar.a * uOpacity * (1.0 - smoothstep(0.35, 1.0, d)));
      }`,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const stars = new THREE.Points(geo, mat);
  stars.frustumCulled = false;
  stars.renderOrder = -0.5;
  return stars;
}

export class AtmosphereManager {
  public readonly skyDome: THREE.Mesh;
  public currentMode: TimeOfDay = 'day';

  private readonly scene: THREE.Scene;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly hemiLight: THREE.HemisphereLight;
  private readonly sunLight: THREE.DirectionalLight;
  private readonly skyMaterial: THREE.MeshBasicMaterial;
  private readonly sunHalo: THREE.Sprite;
  private readonly horizonScatter: THREE.Sprite;
  private readonly stars: THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private skyTexture: THREE.Texture | null = null;
  private envTarget: THREE.WebGLRenderTarget | null = null;
  /** Mode the sky texture and reflection environment were last baked for (a weather toggle re-applies the same one) */
  private bakedMode: TimeOfDay | null = null;
  private readonly sunOffset = new THREE.Vector3();
  private readonly targetSunOffset = new THREE.Vector3();
  private readonly sunDir = new THREE.Vector3();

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
    this.skyDome = new THREE.Mesh(new THREE.SphereGeometry(DOME_RADIUS, 48, 28), this.skyMaterial);
    this.skyDome.renderOrder = -1;
    this.skyDome.frustumCulled = false;
    scene.add(this.skyDome);

    // Billboards ride on the dome; depth testing lets hills, stands and trees occlude the sun naturally
    const glowTex = createGlowTexture();
    const makeGlow = (): THREE.Sprite => {
      const sprite = new THREE.Sprite(
        new THREE.SpriteMaterial({
          map: glowTex,
          blending: THREE.AdditiveBlending,
          transparent: true,
          depthWrite: false,
          fog: false,
          toneMapped: false,
        })
      );
      sprite.renderOrder = -0.5;
      this.skyDome.add(sprite);
      return sprite;
    };
    this.sunHalo = makeGlow();
    this.horizonScatter = makeGlow();
    this.stars = createStarfield(PRESETS.night.stars);
    this.skyDome.add(this.stars);

    this.configureShadow();
    this.setTimeOfDay('day');
    this.sunOffset.copy(this.targetSunOffset);
  }

  public setTimeOfDay(mode: TimeOfDay): void {
    const p = PRESETS[mode];
    this.currentMode = mode;
    const rebake = this.bakedMode !== mode;

    // Sky dome texture
    if (rebake) {
      const prevSky = this.skyTexture;
      const canvas = paintSky(p);
      this.skyTexture = null;
      if (canvas) {
        const tex = new THREE.CanvasTexture(canvas);
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.wrapS = THREE.RepeatWrapping;
        this.skyTexture = tex;
      }
      this.skyMaterial.map = this.skyTexture;
      this.skyMaterial.needsUpdate = true;
      prevSky?.dispose();
    }
    this.skyMaterial.color.set(this.skyTexture ? 0xffffff : p.background);

    // Sun halo + horizon scattering, and the star canopy
    const flare = p.flare;
    this.sunHalo.visible = this.horizonScatter.visible = flare !== null;
    if (flare) {
      const dir = p.sunOffset.clone().normalize();
      this.sunHalo.material.color.set(flare.halo);
      this.sunHalo.position.copy(dir).multiplyScalar(DOME_RADIUS * 0.96);
      this.sunHalo.scale.setScalar(flare.haloScale);
      this.horizonScatter.material.color.set(flare.scatter);
      this.horizonScatter.position.set(dir.x, 0.04, dir.z).normalize().multiplyScalar(DOME_RADIUS * 0.95);
      this.horizonScatter.scale.set(4200, 760, 1);
    }
    this.stars.visible = p.stars > 0;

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
    // Read by TrackBuilder's floodlight towers, LED panels and lit windows
    this.scene.userData.floodlightLevel = p.floodlightLevel;

    // Lights
    this.hemiLight.color.set(p.hemiSky);
    this.hemiLight.groundColor.set(p.hemiGround);
    this.hemiLight.intensity = p.hemiIntensity;
    this.sunLight.color.set(p.sunColor);
    this.sunLight.intensity = p.sunIntensity;
    this.targetSunOffset.copy(p.sunOffset);

    if (rebake) {
      this.regenerateEnvironment(p);
      this.bakedMode = mode;
    }
  }

  public followCar(x: number, y: number, z: number): void {
    // Ease the sun direction toward the active preset so mode switches sweep smoothly, then lock it: a direction that
    // never changes keeps the car on the same shadow-map texels, which is what stops its outline crawling
    if (this.sunOffset.distanceToSquared(this.targetSunOffset) < 1e-4) this.sunOffset.copy(this.targetSunOffset);
    else this.sunOffset.lerp(this.targetSunOffset, 0.08);
    this.skyDome.position.set(x, y, z);

    this.sunDir.copy(this.sunOffset).normalize();
    this.sunLight.position.set(x, y, z).addScaledVector(this.sunDir, SHADOW_LIGHT_DIST);
    this.sunLight.target.position.set(x, y, z);
    this.sunLight.target.updateMatrixWorld();

    // The wet-weather overcast tints the dome material darker; the sun and stars fade behind the same cloud deck
    const overcast = this.skyTexture !== null && this.skyMaterial.color.r < 0.99;
    const flare = PRESETS[this.currentMode].flare;
    if (flare) {
      this.sunHalo.material.opacity = flare.haloOpacity * (overcast ? 0.12 : 1);
      this.horizonScatter.material.opacity = flare.scatterOpacity * (overcast ? 0.3 : 1);
    }
    if (this.stars.visible) {
      const u = this.stars.material.uniforms;
      u.uTime.value = (performance.now() * 0.001) % 3600;
      u.uScale.value = this.renderer.getPixelRatio();
      u.uOpacity.value = overcast ? 0.15 : 1;
    }
  }

  /** Tight, high-density shadow frustum: ~6 mm texels on desktop, ~8 mm on touch devices (was ~18 mm). */
  private configureShadow(): void {
    const shadow = this.sunLight.shadow;
    const touch = typeof matchMedia !== 'undefined' && matchMedia('(pointer: coarse)').matches;
    const size = touch ? 1536 : 2048;
    shadow.mapSize.set(size, size);
    const cam = shadow.camera;
    cam.left = cam.bottom = -SHADOW_HALF_EXTENT;
    cam.right = cam.top = SHADOW_HALF_EXTENT;
    cam.near = SHADOW_NEAR;
    cam.far = SHADOW_FAR;
    cam.updateProjectionMatrix();
    // Offsetting along the receiver's normal clears acne at grazing sun angles without the depth bias that
    // detaches a shadow from the tyres casting it
    shadow.bias = -0.00008;
    shadow.normalBias = 0.016;
    shadow.map?.dispose();
    shadow.map = null;
  }

  /**
   * Bakes the image-based lighting environment. The painted sky only reaches 1.0, so genuinely bright emitters (sun,
   * floodlight banks, studio strips, horizon band) are added as HDR geometry over a dark ground: that contrast is what
   * puts crisp highlights in clearcoat paint.
   */
  private regenerateEnvironment(p: AtmospherePreset): void {
    const disposables: Array<{ dispose(): void }> = [];
    let pmrem: THREE.PMREMGenerator | null = null;
    try {
      pmrem = new THREE.PMREMGenerator(this.renderer);
      const envScene = new THREE.Scene();
      const add = (geo: THREE.BufferGeometry, color: number, intensity: number, map: THREE.Texture | null = null): THREE.Mesh => {
        const mat = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide, map, toneMapped: false });
        mat.color.set(color).multiplyScalar(intensity);
        disposables.push(geo, mat);
        const mesh = new THREE.Mesh(geo, mat);
        envScene.add(mesh);
        return mesh;
      };

      add(new THREE.SphereGeometry(50, 32, 20), this.skyTexture ? 0xffffff : p.background, 1, this.skyTexture);
      add(new THREE.SphereGeometry(48, 32, 10, 0, Math.PI * 2, Math.PI * 0.512, Math.PI * 0.488), p.env.ground, 1);
      add(new THREE.CylinderGeometry(47, 47, 4.2, 40, 1, true), p.env.horizon, p.env.horizonIntensity).position.y = 1.2;

      if (p.env.sunIntensity > 0) {
        const sun = add(new THREE.SphereGeometry(1.7, 16, 12), p.sunColor, p.env.sunIntensity);
        sun.position.copy(p.sunOffset).setLength(44);
      }
      const perDeg = (44 * Math.PI) / 180;
      for (const panel of p.env.panels) {
        const mesh = add(
          new THREE.PlaneGeometry(panel.widthDeg * perDeg, panel.heightDeg * perDeg),
          panel.color,
          panel.intensity
        );
        mesh.position.setFromSphericalCoords(
          44,
          THREE.MathUtils.degToRad(90 - panel.elevationDeg),
          THREE.MathUtils.degToRad(panel.azimuthDeg)
        );
        mesh.lookAt(0, 0, 0);
      }

      const next = pmrem.fromScene(envScene, 0.02);
      this.scene.environment = next.texture;
      this.envTarget?.dispose();
      this.envTarget = next;
    } catch {
      // PMREM unsupported (headless / stub renderer): keep the previous environment
    } finally {
      pmrem?.dispose();
      for (const d of disposables) d.dispose();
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
