import * as THREE from 'three';
import { Circuit, RunoffType, TrackId } from '../sim/Circuit';
import { GRID_LINE_NODE, GRID_NOSE_M, gridSlotDistance, gridSlotLateral } from '../sim/AICars';

export interface BuiltTrackScene {
  group: THREE.Group;
  racingLineMesh: THREE.Mesh;
  setStartLights: (count: number) => void;
  /** Updates the 3D racing line colors dynamically based on car's live speed vs ideal cornering/braking curve (F1 25 style!) */
  updateDynamicRacingLine: (carNodeIdx: number, carSpeedMs: number) => void;
}

// -----------------------------------------------------------------------------
// PBR tarmac
// -----------------------------------------------------------------------------

const ASPHALT_SIZE = 1024; // texture covers one road width x 16 m, so ~15 mm per texel

/** Smooth value noise, periodic in both axes so the road texture tiles along the lap. */
function tileNoise(cellsX: number, cellsY: number, rand: () => number): Float32Array {
  const S = ASPHALT_SIZE;
  const grid = Float32Array.from({ length: cellsX * cellsY }, () => rand());
  const out = new Float32Array(S * S);
  const smooth = (t: number): number => t * t * (3 - 2 * t);
  for (let y = 0; y < S; y++) {
    const gy = (y / S) * cellsY;
    const y0 = Math.floor(gy);
    const ty = smooth(gy - y0);
    const r0 = y0 * cellsX;
    const r1 = ((y0 + 1) % cellsY) * cellsX;
    for (let x = 0; x < S; x++) {
      const gx = (x / S) * cellsX;
      const x0 = Math.floor(gx);
      const x1 = (x0 + 1) % cellsX;
      const tx = smooth(gx - x0);
      const a = grid[r0 + x0] + (grid[r0 + x1] - grid[r0 + x0]) * tx;
      const b = grid[r1 + x0] + (grid[r1 + x1] - grid[r1 + x0]) * tx;
      out[y * S + x] = a + (b - a) * ty;
    }
  }
  return out;
}

interface AsphaltCanvases {
  albedo: HTMLCanvasElement;
  normal: HTMLCanvasElement;
  /** G = roughness (what three.js reads), R = large-scale patchiness sampled separately by the road shader */
  surface: HTMLCanvasElement;
}

let asphaltCache: AsphaltCanvases | null = null;

/** Paints the aggregate once as a height field, then derives albedo, normal and roughness from it so they line up. */
function getAsphaltCanvases(): AsphaltCanvases {
  if (asphaltCache) return asphaltCache;
  const S = ASPHALT_SIZE;
  let seed = 0x2026;
  const rand = (): number => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };

  // Stone chips bedded in bitumen: many small chips, each with its own tone and height
  const height = new Float32Array(S * S);
  const tone = new Float32Array(S * S);
  for (let i = 0; i < S * S; i++) height[i] = rand() * 0.22;
  for (let k = 0; k < 150000; k++) {
    const cx = Math.floor(rand() * S);
    const cy = Math.floor(rand() * S);
    const r = 0.7 + rand() * rand() * 1.0;
    const h = 0.4 + rand() * 0.6;
    const t = (rand() - 0.46) * (rand() < 0.05 ? 1.9 : 1); // the odd pale granite chip
    const R = Math.ceil(r);
    for (let dy = -R; dy <= R; dy++) {
      for (let dx = -R; dx <= R; dx++) {
        const d = Math.sqrt(dx * dx + dy * dy) / r;
        const x = cx + dx;
        if (d >= 1 || x < 0 || x >= S) continue;
        const i = ((cy + dy + S) % S) * S + x;
        const dome = h * (1 - d * d * 0.6);
        if (dome > height[i]) {
          height[i] = dome;
          tone[i] = t;
        }
      }
    }
  }

  const blotch = tileNoise(9, 10, rand);
  const wear = tileNoise(96, 110, rand);
  const patches = tileNoise(14, 14, rand);
  const patches2 = tileNoise(37, 37, rand);

  // Fine cracks wandering along the road, and the paver's sealed longitudinal joint
  const crack = new Float32Array(S * S);
  for (let c = 0; c < 9; c++) {
    let x = c === 0 ? S * 0.5 : S * (0.1 + rand() * 0.8);
    let y = rand() * S;
    const len = c === 0 ? S : 90 + rand() * 260;
    for (let s = 0; s < len; s++) {
      x += c === 0 ? (rand() - 0.5) * 0.5 + (S * 0.5 - x) * 0.05 : (rand() - 0.5) * 2.2;
      y += 1;
      const i = (Math.floor(y) % S) * S + Math.max(1, Math.min(S - 2, Math.round(x)));
      crack[i] = Math.max(crack[i], c === 0 ? 0.5 : 0.8);
    }
  }

  const make = (): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D; img: ImageData } => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = S;
    const ctx = canvas.getContext('2d')!;
    return { canvas, ctx, img: ctx.createImageData(S, S) };
  };
  const albedo = make();
  const normal = make();
  const surface = make();

  // White boundary line (u measured from either road edge, in texels), weathered by tyres and grit
  const LINE_IN = 20;
  const LINE_OUT = 44;
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const i = y * S + x;
      const edge = Math.min(x, S - 1 - x);
      let v = 59 + tone[i] * 27 + (height[i] - 0.5) * 16 + (blotch[i] - 0.5) * 9 - crack[i] * 26;
      let rough = 0.9 + (0.5 - height[i]) * 0.12;
      let r = v;
      let g = v * 0.998;
      let b = v * 1.004;
      if (edge >= LINE_IN && edge < LINE_OUT) {
        const border = Math.min(edge - LINE_IN, LINE_OUT - 1 - edge);
        const worn = wear[i] * 0.75 + patches2[i] * 0.45 + height[i] * 0.2 - Math.min(border, 3) * 0.06;
        const cover = Math.max(0, Math.min(1, (0.98 - worn) * 6)) * 0.94;
        v = 222 + (height[i] - 0.5) * 16 - blotch[i] * 16;
        r += (v - r) * cover;
        g += (v * 0.995 - g) * cover;
        b += (v * 0.965 - b) * cover;
        rough += (0.62 - rough) * cover;
        height[i] = height[i] * (1 - cover * 0.55) + cover * 0.5; // paint fills the texture
      }
      height[i] -= crack[i] * 0.6;
      const o = i * 4;
      albedo.img.data[o] = r;
      albedo.img.data[o + 1] = g;
      albedo.img.data[o + 2] = b;
      albedo.img.data[o + 3] = 255;
      surface.img.data[o] = (patches[i] * 0.65 + patches2[i] * 0.35) * 255;
      surface.img.data[o + 1] = rough * 255;
      surface.img.data[o + 2] = 0;
      surface.img.data[o + 3] = 255;
    }
  }
  for (let y = 0; y < S; y++) {
    const up = ((y - 1 + S) % S) * S; // canvas rows run opposite to V
    const down = ((y + 1) % S) * S;
    for (let x = 0; x < S; x++) {
      const nx = height[y * S + Math.max(0, x - 1)] - height[y * S + Math.min(S - 1, x + 1)];
      const ny = height[down + x] - height[up + x];
      const inv = 127.5 / Math.sqrt(nx * nx + ny * ny + 1);
      const o = (y * S + x) * 4;
      normal.img.data[o] = 127.5 + nx * inv;
      normal.img.data[o + 1] = 127.5 + ny * inv;
      normal.img.data[o + 2] = 127.5 + inv;
      normal.img.data[o + 3] = 255;
    }
  }
  for (const t of [albedo, normal, surface]) t.ctx.putImageData(t.img, 0, 0);
  asphaltCache = { albedo: albedo.canvas, normal: normal.canvas, surface: surface.canvas };
  return asphaltCache;
}

/**
 * Road ribbon material: aggregate albedo + normal + roughness maps, with the rubbered-in groove drawn in the shader so it
 * follows the real racing line. The geometry supplies `aLane` = (lateral position, racing-line offset) in metres.
 * main.ts re-tunes roughness / metalness / colour on this material in the wet; everything here multiplies on top.
 */
function createRoadMaterial(): THREE.MeshStandardMaterial {
  const src = getAsphaltCanvases();
  const wrap = (canvas: HTMLCanvasElement): THREE.CanvasTexture => {
    const tex = new THREE.CanvasTexture(canvas);
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.anisotropy = 8;
    return tex;
  };
  const map = wrap(src.albedo);
  map.colorSpace = THREE.SRGBColorSpace;
  const surface = wrap(src.surface);
  surface.wrapS = THREE.RepeatWrapping; // also sampled at a large scale, past u = 1
  const mat = new THREE.MeshStandardMaterial({
    map,
    normalMap: wrap(src.normal),
    normalScale: new THREE.Vector2(0.45, 0.45),
    roughnessMap: surface,
    roughness: 0.72,
    metalness: 0.08,
  });
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec2 aLane;\nvarying vec2 vLane;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvLane = aLane;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vLane;')
      .replace(
        '#include <map_fragment>',
        /* glsl */ `#include <map_fragment>
        float laneOffset = vLane.x - vLane.y;
        float patchiness = texture2D( roughnessMap, vRoughnessMapUv * vec2( 0.31, 0.037 ) ).r;
        float tyreTracks = exp( - pow( ( abs( laneOffset ) - 0.8 ) / 0.5, 2.0 ) );
        float rubber = ( 0.55 * exp( - pow( laneOffset / 1.9, 2.0 ) ) + 0.5 * tyreTracks ) * ( 0.7 + 0.5 * patchiness );
        diffuseColor.rgb *= ( 0.8 + 0.4 * patchiness ) * ( 1.0 - 0.5 * min( rubber, 1.0 ) );`
      )
      .replace(
        '#include <roughnessmap_fragment>',
        /* glsl */ `#include <roughnessmap_fragment>
        // Laid rubber polishes the line; patchy binder breaks the sheen up so wet highlights shimmer
        roughnessFactor = clamp( roughnessFactor * ( 0.78 + 0.44 * patchiness ) * ( 1.0 - 0.2 * min( rubber, 1.0 ) ), 0.05, 1.0 );`
      );
  };
  return mat;
}

/** Tyre-mark strip: streaky rubber, opaque in the middle and feathered at the edges (U across, V along) */
function createSkidTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(64, 256);
  const column = Array.from({ length: 64 }, () => 0.5 + Math.random() * 0.5);
  for (let y = 0; y < 256; y++) {
    for (let x = 0; x < 64; x++) {
      const edge = Math.min(1, Math.min(x, 63 - x) / 12);
      const o = (y * 64 + x) * 4;
      img.data[o] = img.data[o + 1] = img.data[o + 2] = 255;
      img.data[o + 3] = 255 * edge * column[x] * (0.72 + Math.random() * 0.28);
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 8;
  return tex;
}

// -----------------------------------------------------------------------------
// Trackside lighting
// -----------------------------------------------------------------------------

/** FIA light-panel face: a dot matrix of LEDs with a soft glow between them (white; tinted by the material) */
function createLedMatrixTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 192;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#4c4c4c';
  ctx.fillRect(0, 0, 256, 192);
  ctx.fillStyle = '#ffffff';
  for (let y = 8; y < 192; y += 16) {
    for (let x = 8; x < 256; x += 16) {
      ctx.beginPath();
      ctx.arc(x, y, 5.4, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/** Floodlight bank: 4 x 3 round lamps in dark reflectors */
function createLampBankTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 192;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#14161a';
  ctx.fillRect(0, 0, 256, 192);
  for (let y = 0; y < 3; y++) {
    for (let x = 0; x < 4; x++) {
      const cx = 32 + x * 64;
      const cy = 32 + y * 64;
      const g = ctx.createRadialGradient(cx, cy, 4, cx, cy, 28);
      g.addColorStop(0, '#ffffff');
      g.addColorStop(0.6, '#eef4ff');
      g.addColorStop(1, '#59616e');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(cx, cy, 28, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createHaloTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 64;
  const ctx = canvas.getContext('2d')!;
  const g = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.15, 'rgba(255,255,255,0.5)');
  g.addColorStop(0.45, 'rgba(255,255,255,0.12)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(canvas);
}

/** Additive light shaft that fades out along its length and toward its silhouette, so the cone never shows an edge */
function createBeamMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { uStrength: { value: 0 } },
    vertexShader: /* glsl */ `
      varying float vFade;
      varying vec3 vN;
      varying vec3 vView;
      void main() {
        vFade = uv.y;
        vec4 mv = modelViewMatrix * instanceMatrix * vec4(position, 1.0);
        vN = normalize(normalMatrix * mat3(instanceMatrix) * normal);
        vView = normalize(-mv.xyz);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      uniform float uStrength;
      varying float vFade;
      varying vec3 vN;
      varying vec3 vView;
      void main() {
        float facing = abs(dot(normalize(vN), normalize(vView)));
        gl_FragColor = vec4(vec3(0.86, 0.93, 1.0), uStrength * vFade * vFade * facing * facing);
      }`,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    forceSinglePass: true, // additive: draw order is irrelevant
    blending: THREE.AdditiveBlending,
  });
}

// -----------------------------------------------------------------------------
// Distant horizon
// -----------------------------------------------------------------------------

const SKYLINE_RADIUS = 1850;
/** Share of the camera's movement the horizon follows: it reads as several km away and stays inside the far plane */
const SKYLINE_FOLLOW = 0.62;

interface SkylineLayer {
  radius: number;
  /** Horizontal run from foot to ridge (m): small = cliff, large = rolling hill */
  depth: number;
  low: number;
  high: number;
  /** Vertex colours at the foot, the ridge and above `snowLine` */
  foot: number;
  ridge: number;
  snowLine?: number;
  /** Ridge height (m) by compass bearing */
  profile: (bearing: number) => number;
}

/** Periodic ridge noise in 0..1; higher `sharp` gives jagged alpine peaks, 0 gives rounded hills. */
function ridgeNoise(bearing: number, baseFreq: number, octaves: number, sharp: number, seed: number): number {
  let sum = 0;
  let norm = 0;
  let amp = 1;
  let freq = baseFreq;
  for (let o = 0; o < octaves; o++) {
    const phase = Math.sin(seed * 12.9898 + o * 78.233) * 43758.5453;
    const s = Math.sin(bearing * freq + phase);
    sum += amp * (sharp * (1 - Math.abs(s)) + (1 - sharp) * (0.5 + 0.5 * s));
    norm += amp;
    amp *= 0.52;
    freq = freq * 2 + 1;
  }
  return sum / norm;
}

function skylineLayers(trackId: TrackId): SkylineLayer[] {
  const R = SKYLINE_RADIUS;
  const lift = (lo: number, hi: number, f: number, oct: number, sharp: number, seed: number) => (b: number): number =>
    lo + (hi - lo) * ridgeNoise(b, f, oct, sharp, seed);
  const bump = (b: number, centre: number, width: number): number => {
    const d = Math.atan2(Math.sin(b - centre), Math.cos(b - centre)) / width;
    return Math.exp(-d * d);
  };
  switch (trackId) {
    case 'monza': {
      // Snow-capped Alps filling the north (the main straight runs toward them); low Brianza hills elsewhere
      const north = -Math.PI / 2;
      const alps = lift(45, 145, 7, 5, 0.55, 3);
      return [
        { radius: R, depth: 620, low: -60, high: 420, foot: 0x68808f, ridge: 0x8b99ac, snowLine: 215, profile: (b) => 20 + alps(b) * (0.1 + 0.9 * bump(b, north, 1.15)) },
        { radius: R - 130, depth: 300, low: -60, high: 200, foot: 0x3e5a3c, ridge: 0x4e6b50, profile: lift(20, 65, 6, 4, 0.2, 9) },
      ];
    }
    case 'redbullring':
      return [
        { radius: R, depth: 620, low: -60, high: 500, foot: 0x3f5c48, ridge: 0x868d8c, snowLine: 365, profile: lift(220, 530, 7, 5, 0.65, 5) },
        { radius: R - 160, depth: 420, low: -60, high: 360, foot: 0x2f5233, ridge: 0x44683f, profile: lift(170, 360, 7, 4, 0.3, 11) },
      ];
    case 'spa':
      return [
        { radius: R, depth: 380, low: -70, high: 320, foot: 0x385546, ridge: 0x4d6c5c, profile: lift(190, 330, 5, 3, 0.05, 2) },
        { radius: R - 110, depth: 320, low: -70, high: 250, foot: 0x2a4a33, ridge: 0x3a5c41, profile: lift(130, 250, 7, 4, 0.1, 8) },
        { radius: R - 230, depth: 260, low: -70, high: 190, foot: 0x1f3d27, ridge: 0x2d4f31, profile: lift(80, 185, 9, 5, 0.2, 14) },
      ];
    case 'monaco':
      return [
        { radius: R, depth: 240, low: -40, high: 620, foot: 0x7b806c, ridge: 0xb9b09b, profile: lift(330, 640, 4, 5, 0.6, 6) },
        { radius: R - 150, depth: 150, low: -40, high: 380, foot: 0x66704e, ridge: 0xa89f86, profile: lift(160, 380, 6, 5, 0.5, 13) },
      ];
    case 'silverstone': {
      // Flat Northamptonshire: a hazy rise, then a ragged continuous treeline
      const rise = lift(44, 78, 4, 3, 0, 4);
      return [
        { radius: R, depth: 300, low: -40, high: 90, foot: 0x5f7a58, ridge: 0x6c8868, profile: rise },
        { radius: R - 120, depth: 26, low: -40, high: 62, foot: 0x274527, ridge: 0x3d6035, profile: (b) => 34 + 26 * ridgeNoise(b, 41, 4, 0.1, 7) * (0.55 + 0.45 * Math.sin(b * 7 + 1)) },
      ];
    }
    case 'suzuka':
      return [
        { radius: R, depth: 400, low: -60, high: 330, foot: 0x3f5f50, ridge: 0x5a7a68, profile: lift(120, 320, 6, 4, 0.35, 10) },
        { radius: R - 150, depth: 320, low: -60, high: 190, foot: 0x2c4d33, ridge: 0x416442, profile: lift(70, 185, 8, 4, 0.2, 17) },
      ];
  }
}

/**
 * One merged low-poly horizon mesh per circuit (a single draw call), drifting with the camera so ridges show the slow
 * parallax of real distance. `seaSide` marks bearings left open to the water.
 */
function buildSkyline(trackId: TrackId, cx: number, cz: number, baseY: number, seaSide: (bearing: number) => boolean): THREE.Mesh {
  const SEGS = 320;
  const ROWS = 6;
  const pos: number[] = [];
  const col: number[] = [];
  const idx: number[] = [];
  const foot = new THREE.Color();
  const ridge = new THREE.Color();
  const c = new THREE.Color();
  const snow = new THREE.Color(0xf3f6fb);
  const hash = (a: number, b: number): number => {
    const h = Math.sin(a * 127.1 + b * 311.7) * 43758.5453;
    return h - Math.floor(h);
  };
  // Land fades in over a few degrees either side of the open sea
  const land = Array.from({ length: SEGS }, (_, i) => (seaSide((i / SEGS) * Math.PI * 2) ? 0 : 1));
  const landAt = (i: number): number => {
    let sum = 0;
    for (let k = -4; k <= 4; k++) sum += land[(i + k + SEGS) % SEGS];
    return land[i] * (sum / 9) ** 2;
  };

  skylineLayers(trackId).forEach((layer, li) => {
    const start = pos.length / 3;
    foot.set(layer.foot);
    ridge.set(layer.ridge);
    for (let i = 0; i < SEGS; i++) {
      const bearing = (i / SEGS) * Math.PI * 2;
      const top = layer.low + (layer.profile(bearing) - layer.low) * landAt(i);
      for (let r = 0; r <= ROWS; r++) {
        const t = r / ROWS;
        const inner = r > 0 && r < ROWS ? 1 : 0;
        const jr = (hash(i + li * 997, r) - 0.5) * layer.depth * 0.34 * inner; // spurs and gullies
        const jy = (hash(i + li * 613, r + 31) - 0.5) * (top - layer.low) * 0.16 * inner;
        const rad = layer.radius - layer.depth * (1 - t) + jr;
        const y = layer.low + (top - layer.low) * t ** 1.25 + jy;
        pos.push(Math.cos(bearing) * rad, y, Math.sin(bearing) * rad);
        c.copy(foot).lerp(ridge, Math.min(1, Math.max(0, (y - layer.low) / (layer.high - layer.low)))); // by altitude
        c.multiplyScalar(0.9 + 0.2 * hash(i, r + li * 17));
        if (layer.snowLine !== undefined) {
          c.lerp(snow, THREE.MathUtils.smoothstep(y + (hash(i, r * 3) - 0.5) * 110, layer.snowLine, layer.snowLine + 70));
        }
        col.push(c.r, c.g, c.b);
      }
    }
    for (let i = 0; i < SEGS; i++) {
      if (land[i] === 0 && land[(i + 1) % SEGS] === 0) continue;
      for (let r = 0; r < ROWS; r++) {
        const a = start + i * (ROWS + 1) + r;
        const b = start + ((i + 1) % SEGS) * (ROWS + 1) + r;
        idx.push(a, b, a + 1, b, b + 1, a + 1); // front faces look inward
      }
    }
  });

  if (trackId === 'suzuka') {
    // Mt. Fuji: a lone concave cone with a ragged snow cap, hazy blue beyond the hills ahead of the main straight
    const bearing = -Math.PI / 2 - 0.68;
    const fx = Math.cos(bearing) * 2150;
    const fz = Math.sin(bearing) * 2150;
    const start = pos.length / 3;
    const around = 40;
    const up = 10;
    const slope = new THREE.Color(0x6f86a8);
    for (let r = 0; r <= up; r++) {
      const t = r / up;
      const rad = 36 + 620 * (1 - t) ** 1.75; // concave, so only the foot dips behind the nearer hills
      for (let i = 0; i < around; i++) {
        const a = (i / around) * Math.PI * 2;
        const y = -40 + 600 * t + (r === up ? (hash(i, 5) - 0.5) * 14 : 0);
        pos.push(fx + Math.cos(a) * rad, y, fz + Math.sin(a) * rad);
        c.copy(slope).lerp(snow, THREE.MathUtils.smoothstep(t + (hash(i, 77) - 0.5) * 0.2, 0.6, 0.7));
        col.push(c.r, c.g, c.b);
      }
    }
    for (let r = 0; r < up; r++) {
      for (let i = 0; i < around; i++) {
        const a = start + r * around + i;
        const b = start + r * around + ((i + 1) % around);
        idx.push(a, a + around, b, b, a + around, b + around);
      }
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  const mat = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'horizon-skyline';
  mesh.frustumCulled = false;
  mesh.position.set(cx, baseY, cz);
  // three.js derives modelViewMatrix right after this hook, so the follow takes effect the same frame
  mesh.onBeforeRender = (_renderer, scene, camera) => {
    mat.color.setScalar(1 - 0.8 * Number(scene.userData.floodlightLevel ?? 0) ** 2); // stadium lights don't reach the hills
    const e = camera.matrixWorld.elements;
    mesh.matrixWorld.makeTranslation(cx + (e[12] - cx) * SKYLINE_FOLLOW, baseY, cz + (e[14] - cz) * SKYLINE_FOLLOW);
  };
  return mesh;
}

function createRunoffAsphaltTexture(trackId: TrackId): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext('2d')!;

  // Lighter weathered paved escape-road tarmac (visually distinct from the main racing line tarmac!)
  ctx.fillStyle = '#4a4b4d';
  ctx.fillRect(0, 0, 512, 512);

  const img = ctx.getImageData(0, 0, 512, 512);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const n = (Math.random() - 0.5) * 26;
    d[i] = Math.max(0, Math.min(255, d[i] + n));
    d[i + 1] = Math.max(0, Math.min(255, d[i + 1] + n));
    d[i + 2] = Math.max(0, Math.min(255, d[i + 2] + n));
  }
  ctx.putImageData(img, 0, 0);

  if (trackId === 'spa') {
    // Iconic Spa-Francorchamps painted Belgian red/yellow striped runoff aprons!
    for (let y = 0; y < 512; y += 96) {
      ctx.fillStyle = 'rgba(214, 26, 32, 0.74)';
      ctx.fillRect(0, y, 160, 48);
      ctx.fillStyle = 'rgba(246, 196, 0, 0.74)';
      ctx.fillRect(0, y + 48, 160, 48);
    }
  } else if (trackId === 'redbullring') {
    // Iconic Red Bull Ring painted Austrian red/white runoff chevron stripes!
    ctx.fillStyle = 'rgba(218, 28, 34, 0.72)';
    for (let y = 0; y < 512; y += 96) {
      ctx.fillRect(0, y, 160, 48);
    }
    ctx.fillStyle = 'rgba(244, 247, 250, 0.65)';
    for (let y = 48; y < 512; y += 96) {
      ctx.fillRect(0, y, 160, 48);
    }
  } else if (trackId === 'monaco') {
    // Plain city-street tarmac with a thin white edge line (the strip to the Armco is only a couple of metres wide)
    ctx.fillStyle = 'rgba(244, 247, 250, 0.5)';
    ctx.fillRect(4, 0, 5, 512);
  } else if (trackId === 'silverstone') {
    // Silverstone painted royal-blue edge band with white dashes on pale airfield tarmac
    ctx.fillStyle = 'rgba(28, 63, 148, 0.7)';
    ctx.fillRect(0, 0, 64, 512);
    ctx.fillStyle = 'rgba(244, 247, 250, 0.6)';
    ctx.fillRect(64, 0, 10, 512);
    for (let y = 0; y < 512; y += 128) ctx.fillRect(118, y, 12, 64);
  } else if (trackId === 'suzuka') {
    // Suzuka: slim white edge line and worn red dashes on weathered 1960s tarmac
    ctx.fillStyle = 'rgba(244, 247, 250, 0.55)';
    ctx.fillRect(0, 0, 14, 512);
    ctx.fillStyle = 'rgba(200, 30, 38, 0.6)';
    for (let y = 0; y < 512; y += 128) ctx.fillRect(22, y, 40, 64);
  } else {
    // Authentic Monza painted subtle green/white escape-lane edge band & weathered tarmac
    ctx.fillStyle = 'rgba(22, 118, 58, 0.65)';
    ctx.fillRect(0, 0, 56, 512);
    ctx.fillStyle = 'rgba(244, 247, 250, 0.45)';
    for (let y = 0; y < 512; y += 128) {
      ctx.fillRect(110, y, 12, 64);
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 4;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createKerbTexture(trackId: TrackId): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 384;
  const ctx = canvas.getContext('2d')!;

  if (trackId === 'monza') {
    ctx.fillStyle = '#0f8c43';
    ctx.fillRect(0, 0, 128, 128);
    ctx.fillStyle = '#f4f6fa';
    ctx.fillRect(0, 128, 128, 128);
    ctx.fillStyle = '#d91a21';
    ctx.fillRect(0, 256, 128, 128);
  } else if (trackId === 'spa') {
    // Belgian red-and-yellow FIA kerbs
    ctx.fillStyle = '#d8161e';
    ctx.fillRect(0, 0, 128, 192);
    ctx.fillStyle = '#f5c400';
    ctx.fillRect(0, 192, 128, 192);
  } else if (trackId === 'silverstone') {
    // Silverstone red / white / black FIA kerbs
    ['#d3151f', '#f4f6fa', '#15171c'].forEach((c, i) => {
      ctx.fillStyle = c;
      ctx.fillRect(0, i * 128, 128, 128);
    });
  } else {
    ctx.fillStyle = '#e0161e';
    ctx.fillRect(0, 0, 128, 192);
    ctx.fillStyle = '#f4f6fa';
    ctx.fillRect(0, 192, 128, 192);
  }

  ctx.fillStyle = 'rgba(0,0,0,0.22)';
  for (let y = 0; y < 384; y += 24) {
    ctx.fillRect(0, y, 128, 4);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 8;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createApronTexture(trackId: TrackId): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#434447';
  ctx.fillRect(0, 0, 128, 256);

  ctx.fillStyle = trackId === 'monza' || trackId === 'silverstone' || trackId === 'suzuka' ? '#1c6d3b' : trackId === 'monaco' ? '#8d8a82' : '#b81c22';
  ctx.fillRect(88, 0, 40, 256);
  if (trackId === 'spa') {
    // Alternating red/yellow painted verge blocks
    ctx.fillStyle = '#e0b400';
    for (let y = 32; y < 256; y += 64) ctx.fillRect(88, y, 40, 32);
  }

  ctx.fillStyle = 'rgba(255,255,255,0.12)';
  for (let y = 0; y < 256; y += 64) {
    ctx.fillRect(88, y, 40, 10);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 4;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createGrassTexture(base = '#31622c'): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = base;
  ctx.fillRect(0, 0, 256, 256);

  for (let y = 0; y < 256; y += 32) {
    ctx.fillStyle = (y / 32) % 2 === 0 ? 'rgba(255,255,255,0.045)' : 'rgba(0,0,0,0.045)';
    ctx.fillRect(0, y, 256, 32);
  }

  const img = ctx.getImageData(0, 0, 256, 256);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const n = (Math.random() - 0.5) * 20;
    d[i] = Math.max(0, Math.min(255, d[i] + n));
    d[i + 1] = Math.max(0, Math.min(255, d[i + 1] + n));
    d[i + 2] = Math.max(0, Math.min(255, d[i + 2] + n));
  }
  ctx.putImageData(img, 0, 0);

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 4;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createGravelTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#b9a88c';
  ctx.fillRect(0, 0, 256, 256);

  const img = ctx.getImageData(0, 0, 256, 256);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const n = (Math.random() - 0.5) * 46;
    d[i] = Math.max(0, Math.min(255, d[i] + n));
    d[i + 1] = Math.max(0, Math.min(255, d[i + 1] + n));
    d[i + 2] = Math.max(0, Math.min(255, d[i + 2] + n));
  }
  ctx.putImageData(img, 0, 0);

  ctx.fillStyle = 'rgba(0,0,0,0.08)';
  for (let x = 0; x < 256; x += 12) {
    ctx.fillRect(x, 0, 2, 256);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createBarkTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#4a3525';
  ctx.fillRect(0, 0, 64, 128);
  for (let x = 0; x < 64; x += 6) {
    ctx.fillStyle = x % 12 === 0 ? 'rgba(20,12,6,0.35)' : 'rgba(110,85,60,0.22)';
    ctx.fillRect(x, 0, 3, 128);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createBarrierTexture(trackName: string): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 1024;
  canvas.height = 160;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#161b24';
  ctx.fillRect(0, 0, 1024, 160);

  for (let x = 0; x < 1024; x += 128) {
    ctx.fillStyle = (x / 128) % 2 === 0 ? '#e10600' : '#f2f5fa';
    ctx.fillRect(x, 0, 128, 34);
  }

  ctx.fillStyle = '#facc15';
  ctx.fillRect(20, 52, 220, 76);
  ctx.fillStyle = '#11141a';
  ctx.font = '900 42px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('GYRO F1', 130, 92);

  ctx.fillStyle = '#e10600';
  ctx.fillRect(280, 52, 230, 76);
  ctx.fillStyle = '#ffffff';
  ctx.fillText(trackName, 395, 92);

  ctx.fillStyle = '#0ea5e9';
  ctx.fillRect(550, 52, 210, 76);
  ctx.fillStyle = '#ffffff';
  ctx.fillText('F1 SIM', 655, 92);

  ctx.fillStyle = '#f4f6fa';
  ctx.fillRect(796, 52, 206, 76);
  ctx.fillStyle = '#11141a';
  ctx.fillText('P-ZERO', 899, 92);

  const tex = new THREE.CanvasTexture(canvas);
  tex.flipY = false; // barrier wall UVs run v = 0 at the top rail
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Silverstone trackside hoardings: navy boards under a red/white/blue top rail */
function createSilverstoneBarrierTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 1024;
  canvas.height = 160;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#101a33';
  ctx.fillRect(0, 0, 1024, 160);
  for (let x = 0; x < 1024; x += 64) {
    ctx.fillStyle = ['#c8102e', '#f4f6fa', '#1c3f94', '#f4f6fa'][(x / 64) % 4];
    ctx.fillRect(x, 0, 64, 30);
  }
  const boards: Array<[number, number, string, string, string]> = [
    [16, 330, '#1c3f94', '#ffffff', 'SILVERSTONE'],
    [362, 206, '#f4f6fa', '#11141a', 'GYRO F1'],
    [584, 246, '#c8102e', '#ffffff', 'BRITISH GP'],
    [846, 162, '#0b5d3b', '#ffffff', 'F1 SIM'],
  ];
  ctx.font = '900 42px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (const [x, w, bg, fg, label] of boards) {
    ctx.fillStyle = bg;
    ctx.fillRect(x, 48, w, 84);
    ctx.fillStyle = fg;
    ctx.fillText(label, x + w / 2, 92, w - 20);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.flipY = false; // the barrier wall's V axis runs downward
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** The Silverstone Wing curtain wall: slanted mullions over sky-reflecting glass with warm lit suites */
function createWingGlassTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;
  const sky = ctx.createLinearGradient(0, 0, 0, 256);
  sky.addColorStop(0, '#9fb9cc');
  sky.addColorStop(0.5, '#4d6c86');
  sky.addColorStop(1, '#1f3448');
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, 512, 256);
  for (let i = 0; i < 16; i++) {
    if ((i * 7) % 5 > 1) continue;
    ctx.fillStyle = 'rgba(255, 226, 170, 0.28)';
    ctx.fillRect(i * 32, i % 2 === 0 ? 134 : 14, 32, 106);
  }
  ctx.fillStyle = '#e9edf2';
  ctx.fillRect(0, 122, 512, 12);
  ctx.strokeStyle = 'rgba(233, 237, 242, 0.85)';
  ctx.lineWidth = 3;
  for (let x = 0; x <= 512; x += 32) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, 256);
    ctx.stroke();
  }
  ctx.lineWidth = 7;
  for (let x = -128; x < 512; x += 128) {
    ctx.beginPath();
    ctx.moveTo(x, 256);
    ctx.lineTo(x + 128, 0);
    ctx.stroke();
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Silver birch bark: chalk white with dark horizontal lenticels */
function createBirchBarkTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#dedbd1';
  ctx.fillRect(0, 0, 64, 128);
  ctx.fillStyle = '#3a3733';
  for (let k = 0; k < 26; k++) ctx.fillRect((k * 23) % 58, (k * 41) % 126, 6 + ((k * 5) % 11), 2);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Monaco triple-beam steel Armco with bolted posts, red/white top rail and small sponsor plates */
function createArmcoTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 1024;
  canvas.height = 160;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#3a3f47';
  ctx.fillRect(0, 0, 1024, 160);
  for (let x = 0; x < 1024; x += 64) {
    ctx.fillStyle = (x / 64) % 2 === 0 ? '#e0161e' : '#f4f6fa';
    ctx.fillRect(x, 0, 64, 14);
  }
  for (const y of [20, 64, 108]) {
    const beam = ctx.createLinearGradient(0, y, 0, y + 38);
    beam.addColorStop(0, '#dfe4ea');
    beam.addColorStop(0.3, '#9aa3ad');
    beam.addColorStop(0.5, '#59616b');
    beam.addColorStop(0.7, '#cfd5dc');
    beam.addColorStop(1, '#727b86');
    ctx.fillStyle = beam;
    ctx.fillRect(0, y, 1024, 38);
  }
  ctx.fillStyle = '#2a2e35';
  for (let x = 0; x < 1024; x += 80) ctx.fillRect(x, 16, 6, 144);
  ctx.font = '900 30px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const plates: Array<[number, string, string, string]> = [
    [200, '#e10600', '#ffffff', 'MONACO'],
    [680, '#f4f6fa', '#11141a', 'GYRO F1'],
  ];
  for (const [x, bg, fg, label] of plates) {
    ctx.fillStyle = bg;
    ctx.fillRect(x, 62, 190, 42);
    ctx.fillStyle = fg;
    ctx.fillText(label, x + 95, 84);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.flipY = false; // barrier wall UVs run v = 0 at the top rail
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Riviera apartment facade: shuttered windows and balconies on white plaster (tinted pastel per instance) */
function createApartmentTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, 512, 512);
  const floorH = 64;
  for (let fl = 0; fl < 8; fl++) {
    const y = fl * floorH;
    for (let c = 0; c < 6; c++) {
      const x = c * 85 + 24;
      ctx.fillStyle = '#4f7f78';
      ctx.fillRect(x - 11, y + 12, 11, 38);
      ctx.fillRect(x + 36, y + 12, 11, 38);
      ctx.fillStyle = (fl * 5 + c * 3) % 7 === 0 ? '#ffe2a0' : '#2c4256';
      ctx.fillRect(x, y + 12, 36, 38);
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(x + 16, y + 12, 3, 38);
    }
    ctx.fillStyle = 'rgba(0,0,0,0.3)';
    ctx.fillRect(0, y + 59, 512, 5);
    ctx.fillStyle = 'rgba(60,60,60,0.55)';
    for (let x = 4; x < 512; x += 8) ctx.fillRect(x, y + 44, 2, 15);
    ctx.fillRect(0, y + 43, 512, 2);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.anisotropy = 4;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Belle Epoque casino front: arched windows between pilasters under a balustrade */
function createCasinoTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 1024;
  canvas.height = 320;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#f0dfba';
  ctx.fillRect(0, 0, 1024, 320);
  ctx.fillStyle = '#d8bf8c';
  ctx.fillRect(0, 0, 1024, 26);
  ctx.fillRect(0, 290, 1024, 30);
  for (let x = 0; x < 1024; x += 93) {
    ctx.fillStyle = '#fbf2dc';
    ctx.fillRect(x, 26, 18, 264);
    ctx.fillStyle = '#4b3a28';
    ctx.beginPath();
    ctx.arc(x + 56, 130, 25, Math.PI, 0);
    ctx.lineTo(x + 81, 280);
    ctx.lineTo(x + 31, 280);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = '#ffd98a';
    ctx.fillRect(x + 37, 136, 17, 138);
    ctx.fillRect(x + 59, 136, 17, 138);
    ctx.fillStyle = '#b98a35';
    ctx.beginPath();
    ctx.arc(x + 56, 68, 15, 0, Math.PI * 2);
    ctx.fill();
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Deep azure Mediterranean swell with sun glints */
function createWaterTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#0b5c9c';
  ctx.fillRect(0, 0, 256, 256);
  for (let k = 0; k < 420; k++) {
    ctx.fillStyle = k % 9 === 0 ? 'rgba(225,245,255,0.55)' : k % 2 === 0 ? 'rgba(60,160,205,0.35)' : 'rgba(4,48,98,0.4)';
    ctx.fillRect(Math.random() * 256, Math.random() * 256, 6 + Math.random() * 22, 1 + Math.random() * 2);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 8;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createBridgeBannerTexture(label: string): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 1024;
  canvas.height = 192;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#10141c';
  ctx.fillRect(0, 0, 1024, 192);
  ctx.fillStyle = '#e10600';
  ctx.fillRect(0, 0, 1024, 18);
  ctx.fillRect(0, 174, 1024, 18);

  ctx.fillStyle = '#ffffff';
  ctx.font = '900 72px system-ui, -apple-system, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, 512, 98);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createCrowdTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;

  for (let row = 0; row < 12; row++) {
    const y = row * 21;
    ctx.fillStyle = row % 2 === 0 ? '#2b323d' : '#353d4a';
    ctx.fillRect(0, y, 512, 21);

    const colors = ['#e10600', '#ff8000', '#00d2be', '#f4f6fa', '#ffd000', '#2563eb', '#e10600', '#e2e8f0'];
    for (let x = 6; x < 508; x += 11) {
      if ((row * 17 + x * 7) % 5 === 0) continue;
      ctx.fillStyle = colors[(row * 13 + x) % colors.length];
      ctx.fillRect(x, y + 6, 7, 11);
      ctx.fillStyle = '#f1d0b5';
      ctx.fillRect(x + 1.5, y + 2, 4, 4);
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createPitBuildingTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 1024;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#1a1f28';
  ctx.fillRect(0, 0, 1024, 256);

  ctx.fillStyle = '#253952';
  ctx.fillRect(0, 26, 1024, 72);
  ctx.fillStyle = 'rgba(255,255,255,0.16)';
  for (let x = 0; x < 1024; x += 48) {
    ctx.fillRect(x, 26, 4, 72);
  }

  ctx.fillStyle = '#e10600';
  ctx.fillRect(0, 104, 1024, 14);

  for (let x = 16; x < 1008; x += 96) {
    ctx.fillStyle = '#0d1016';
    ctx.fillRect(x, 134, 76, 122);
    ctx.fillStyle = '#fff3c4';
    ctx.fillRect(x + 10, 142, 56, 8);
    const teamColors = ['#e10600', '#00d2be', '#1e40af', '#ff8000', '#16a34a'];
    ctx.fillStyle = teamColors[Math.floor(x / 96) % teamColors.length];
    ctx.fillRect(x, 124, 76, 8);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createBrakingBoardTexture(meters: number): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 192;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#f7f9fc';
  ctx.fillRect(0, 0, 256, 192);
  ctx.strokeStyle = '#e10600';
  ctx.lineWidth = 16;
  ctx.strokeRect(8, 8, 240, 176);

  ctx.fillStyle = '#101318';
  ctx.font = '900 108px system-ui, -apple-system, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(String(meters), 128, 102);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createStartLineTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;
  const size = 32;
  for (let y = 0; y < 128; y += size) {
    for (let x = 0; x < 512; x += size) {
      ctx.fillStyle = (x / size + y / size) % 2 === 0 ? '#f4f6f8' : '#181a1f';
      ctx.fillRect(x, y, size, size);
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createMonzaSlalomBlockTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#ff6a00';
  ctx.fillRect(0, 0, 256, 128);
  ctx.fillStyle = '#f8fafc';
  for (let x = -64; x < 320; x += 64) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x + 32, 0);
    ctx.lineTo(x + 64, 128);
    ctx.lineTo(x + 32, 128);
    ctx.closePath();
    ctx.fill();
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Weathered Parco di Monza rubble-stone boundary wall with mossy base */
function createStoneWallTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#5a5346';
  ctx.fillRect(0, 0, 256, 128);
  for (let row = 0; row < 8; row++) {
    let x = row % 2 === 0 ? 0 : -14;
    while (x < 256) {
      const w = 22 + Math.abs((row * 31 + x * 7) % 17);
      const tone = 122 + Math.abs((row * 53 + x * 13) % 42);
      ctx.fillStyle = `rgb(${tone + 10},${tone},${tone - 22})`;
      ctx.fillRect(x + 1, row * 16 + 1, w - 2, 14);
      x += w;
    }
  }
  const moss = ctx.createLinearGradient(0, 128, 0, 56);
  moss.addColorStop(0, 'rgba(46,76,32,0.6)');
  moss.addColorStop(1, 'rgba(46,76,32,0)');
  ctx.fillStyle = moss;
  ctx.fillRect(0, 56, 256, 72);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Stacked-tyre barrier column: light paint bands (tinted per instance) with dark tread seams */
function createTireStackTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#f2f2f2';
  ctx.fillRect(0, 0, 64, 256);
  for (let t = 0; t < 4; t++) {
    const y = t * 64;
    ctx.fillStyle = '#16181c';
    ctx.fillRect(0, y, 64, 9);
    ctx.fillRect(0, y + 55, 64, 9);
    ctx.fillStyle = 'rgba(0,0,0,0.12)';
    ctx.fillRect(0, y + 9, 64, 6);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Glowing pit-wall telemetry monitor (speed/throttle/brake traces) */
function createTelemetryScreenTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 144;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#04101e';
  ctx.fillRect(0, 0, 256, 144);
  ctx.fillStyle = '#0b2a4a';
  ctx.fillRect(0, 0, 256, 16);
  ctx.strokeStyle = 'rgba(80,140,200,0.25)';
  ctx.lineWidth = 1;
  for (let x = 0; x < 256; x += 32) {
    ctx.beginPath();
    ctx.moveTo(x, 16);
    ctx.lineTo(x, 144);
    ctx.stroke();
  }
  const traces: Array<[string, number, number]> = [
    ['#22ff88', 48, 0.05],
    ['#ffcc00', 88, 0.09],
    ['#ff3344', 122, 0.13],
  ];
  ctx.lineWidth = 3;
  for (const [col, base, f] of traces) {
    ctx.strokeStyle = col;
    ctx.beginPath();
    for (let x = 0; x <= 256; x += 4) {
      const y = base + Math.sin(x * f) * 12 + Math.sin(x * f * 2.7) * 5;
      if (x === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Tall vertical trackside sponsor pylon artwork */
function createSponsorTowerTexture(trackName: string): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 1024;
  const ctx = canvas.getContext('2d')!;
  const panels: Array<[string, string, string]> = [
    ['#e10600', '#ffffff', trackName],
    ['#facc15', '#11141a', 'GYRO F1'],
    ['#0ea5e9', '#ffffff', 'F1 SIM'],
    ['#f4f6fa', '#11141a', 'P-ZERO'],
  ];
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = '900 30px system-ui, sans-serif';
  panels.forEach(([bg, fg, label], i) => {
    ctx.fillStyle = bg;
    ctx.fillRect(0, i * 256, 128, 256);
    ctx.fillStyle = fg;
    ctx.fillText(label, 64, i * 256 + 128, 116);
  });
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Austrian red-white-red banner flag */
function createAustrianFlagTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 96;
  canvas.height = 64;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#d91a21';
  ctx.fillRect(0, 0, 96, 64);
  ctx.fillStyle = '#f7f8fa';
  ctx.fillRect(0, 21, 96, 22);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Belgian black-yellow-red vertical tricolour flag */
function createBelgianFlagTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 96;
  canvas.height = 64;
  const ctx = canvas.getContext('2d')!;
  ['#111111', '#f6d000', '#e0202a'].forEach((c, i) => {
    ctx.fillStyle = c;
    ctx.fillRect(i * 32, 0, 32, 64);
  });
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Monegasque red-over-white bicolour flag */
function createMonacoFlagTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 96;
  canvas.height = 64;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#ce1126';
  ctx.fillRect(0, 0, 96, 32);
  ctx.fillStyle = '#f7f8fa';
  ctx.fillRect(0, 32, 96, 32);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Union Flag (2:1 canvas with the counterchanged St Patrick's saltire) */
function createUnionFlagTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 192;
  canvas.height = 96;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#012169';
  ctx.fillRect(0, 0, 192, 96);
  const line = (x0: number, y0: number, x1: number, y1: number, w: number, c: string): void => {
    ctx.strokeStyle = c;
    ctx.lineWidth = w;
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.stroke();
  };
  line(0, 0, 192, 96, 19, '#ffffff');
  line(0, 96, 192, 0, 19, '#ffffff');
  // Each red arm sits on the anticlockwise half of its white diagonal
  const arms: Array<[number, number, number, number]> = [[0, 0, -1.4, 2.9], [192, 0, -1.4, -2.9], [192, 96, 1.4, -2.9], [0, 96, 1.4, 2.9]];
  for (const [x, y, ox, oy] of arms) line(x + ox, y + oy, 96 + ox, 48 + oy, 6.4, '#c8102e');
  line(96, 0, 96, 96, 32, '#ffffff');
  line(0, 48, 192, 48, 32, '#ffffff');
  line(96, 0, 96, 96, 19, '#c8102e');
  line(0, 48, 192, 48, 19, '#c8102e');
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Japanese Hinomaru: crimson sun disc on white */
function createJapaneseFlagTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 96;
  canvas.height = 64;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#f9fafb';
  ctx.fillRect(0, 0, 96, 64);
  ctx.fillStyle = '#bc002d';
  ctx.beginPath();
  ctx.arc(48, 32, 19, 0, Math.PI * 2);
  ctx.fill();
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Monza podium crimson/white backdrop */
function createPodiumBackdropTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 192;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#a3111f';
  ctx.fillRect(0, 0, 512, 192);
  ctx.fillStyle = '#f7f8fa';
  ctx.fillRect(0, 14, 512, 10);
  ctx.fillRect(0, 168, 512, 10);
  ctx.font = '900 54px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('GRAN PREMIO', 256, 70, 480);
  ctx.fillText("D'ITALIA", 256, 126, 480);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Italian tricolore grandstand fascia band */
function createTricoloreTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 192;
  canvas.height = 16;
  const ctx = canvas.getContext('2d')!;
  ['#0f8c43', '#f4f6fa', '#d91a21'].forEach((c, i) => {
    ctx.fillStyle = c;
    ctx.fillRect(i * 64, 0, 64, 16);
  });
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.repeat.set(8, 1);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Distant tower block facade plus a matching emissive map of randomly lit windows */
function createTowerWindowTextures(): { facade: THREE.CanvasTexture; lit: THREE.CanvasTexture } {
  const make = (): [HTMLCanvasElement, CanvasRenderingContext2D] => {
    const canvas = document.createElement('canvas');
    canvas.width = 128;
    canvas.height = 256;
    return [canvas, canvas.getContext('2d')!];
  };
  const [facade, fc] = make();
  const [lit, lc] = make();
  fc.fillStyle = '#ffffff';
  fc.fillRect(0, 0, 128, 256);
  lc.fillStyle = '#000000';
  lc.fillRect(0, 0, 128, 256);
  for (let row = 0; row < 16; row++) {
    fc.fillStyle = 'rgba(0, 0, 0, 0.22)'; // balcony shadow
    fc.fillRect(0, row * 16 + 13, 128, 3);
    for (let c = 0; c < 8; c++) {
      fc.fillStyle = '#4a5a6b';
      fc.fillRect(c * 16 + 4, row * 16 + 4, 8, 8);
      const h = Math.abs(Math.sin(row * 12.9 + c * 78.2) * 43758.5) % 1;
      if (h < 0.5) continue;
      lc.fillStyle = h > 0.92 ? '#cfe2ff' : h > 0.7 ? '#ffd48a' : '#b98748';
      lc.fillRect(c * 16 + 4, row * 16 + 4, 8, 8);
    }
  }
  const tex = (canvas: HTMLCanvasElement): THREE.CanvasTexture => {
    const t = new THREE.CanvasTexture(canvas);
    t.colorSpace = THREE.SRGBColorSpace;
    return t;
  };
  return { facade: tex(facade), lit: tex(lit) };
}

/** Creates an organic irregular leafy foliage cluster (zero sharp cones or smooth plastic spheres!) */
function createOrganicLeafClusterGeometry(radius: number, seed: number): THREE.BufferGeometry {
  const geo = new THREE.IcosahedronGeometry(radius, 1);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    const dir = v.clone().normalize();
    const bump =
      0.86 +
      0.16 * Math.sin(dir.x * 4.3 + seed) * Math.cos(dir.y * 3.7 - seed) +
      0.11 * Math.cos(dir.z * 5.1 + seed * 1.7);
    // Slightly flatten bottom & widen canopy like real mature European oaks / park trees!
    v.multiplyScalar(bump);
    v.y *= 0.84;
    pos.setXYZ(i, v.x, v.y, v.z);
  }
  geo.computeVertexNormals();
  return geo;
}

/** Creates an irregular organic layered evergreen bough cluster (non-triangular!) */
function createEvergreenBoughGeometry(radius: number, height: number): THREE.BufferGeometry {
  const geo = new THREE.CylinderGeometry(radius * 0.28, radius, height, 9, 2);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const ang = Math.atan2(z, x);
    const radialScale = 0.82 + 0.24 * Math.sin(ang * 5.0 + y * 1.4) + 0.1 * Math.cos(ang * 3.0);
    pos.setXYZ(i, x * radialScale, y + Math.sin(ang * 4) * 0.16, z * radialScale);
  }
  geo.computeVertexNormals();
  return geo;
}

/** Strictly upward-facing quad winding (+Y normal when viewed from above) */
function pushUpwardQuad(idx: number[], a: number, b: number, c: number, d: number): void {
  idx.push(a, b, c, b, d, c);
}

/** Grandstand run: [corner, first progress, side, number of 44 m blocks, depth/height scale (default 1)] */
type StandDef = [string, number, 1 | -1, number, number?];

export function buildCircuitScene(circuit: Circuit): BuiltTrackScene {
  const group = new THREE.Group();
  const nodes = circuit.nodes;
  const n = nodes.length;
  const hw = circuit.halfWidth;
  const kw = circuit.kerbWidth;
  const apronW = 2.4;

  // Shared prop helpers: instanced batching + placement guards (keep props off asphalt & escape zones)
  const tmpObj = new THREE.Object3D();
  const composeMatrix = (
    x: number, y: number, z: number,
    rx: number, ry: number, rz: number,
    sx = 1, sy = 1, sz = 1
  ): THREE.Matrix4 => {
    tmpObj.position.set(x, y, z);
    tmpObj.rotation.set(rx, ry, rz);
    tmpObj.scale.set(sx, sy, sz);
    tmpObj.updateMatrix();
    return tmpObj.matrix.clone();
  };
  const addInstanced = (
    geo: THREE.BufferGeometry,
    mat: THREE.Material | THREE.Material[],
    matrices: THREE.Matrix4[],
    parent: THREE.Object3D = group,
    colors?: THREE.Color[]
  ): void => {
    if (matrices.length === 0) return;
    const mesh = new THREE.InstancedMesh(geo, mat, matrices.length);
    matrices.forEach((m, i) => mesh.setMatrixAt(i, m));
    colors?.forEach((c, i) => mesh.setColorAt(i, c));
    parent.add(mesh);
  };
  const occupied: Array<{ x: number; z: number; r: number }> = [];
  const isFree = (x: number, z: number, r: number): boolean =>
    occupied.every((o) => (o.x - x) * (o.x - x) + (o.z - z) * (o.z - z) > (o.r + r) * (o.r + r));
  /** True when (x,z) lies at least `margin` beyond the barrier line of the nearest track section */
  const clearOfTrack = (x: number, z: number, margin: number): boolean => {
    const s = circuit.samplePoint(x, z);
    const nb = s.lateralOffset >= 0 ? nodes[s.index].rightBarrierDist : nodes[s.index].leftBarrierDist;
    if (Math.abs(s.lateralOffset) < nb + margin) return false;
    if (!circuit.crossover) return true;
    // Figure-8: the nearest section is not enough where two roads run close together, so test them all
    const halfStep = circuit.totalLength / n / 2;
    return nodes.every((nd) => {
      const dx = x - nd.pos.x;
      const dz = z - nd.pos.z;
      const lat = dx * nd.right.x + dz * nd.right.z;
      if (Math.abs(lat) >= (lat >= 0 ? nd.rightBarrierDist : nd.leftBarrierDist) + margin) return true;
      const along = Math.abs(dx * nd.tangent.x + dz * nd.tangent.z);
      return along > halfStep * (1 + Math.abs(lat * nd.curvature)) + 1;
    });
  };
  const unitBox = new THREE.BoxGeometry(1, 1, 1);
  const isMonacoTrack = circuit.def.id === 'monaco';
  const isSilverstoneTrack = circuit.def.id === 'silverstone';
  const isSuzukaTrack = circuit.def.id === 'suzuka';
  const pitSide: 1 | -1 = isSilverstoneTrack || isSuzukaTrack || circuit.def.id === 'redbullring' ? 1 : -1;
  const displayName = circuit.def.name.toUpperCase();
  const seaY = -0.6;
  /** Monaco only: everything on the driver's left from Portier to La Rascasse is the Mediterranean / Port Hercule */
  const inSea = (x: number, z: number): boolean => {
    if (!isMonacoTrack) return false;
    const s = circuit.samplePoint(x, z);
    return s.lateralOffset < -hw && s.progress > 0.45 && s.progress < 0.895;
  };

  // --- 1. Main Asphalt Road Ribbon (100% Upward Winding + Specular Groove Sheen) ---
  const roadPos: number[] = [];
  const roadNorm: number[] = [];
  const roadUv: number[] = [];
  const roadLane: number[] = []; // (lateral position, racing-line offset) for the rubbered-in groove
  const roadTiles = Math.round(circuit.totalLength / 16); // whole tiles, so the texture closes seamlessly at the line
  const roadIdx: number[] = [];

  for (let i = 0; i <= n; i++) {
    const nd = nodes[i % n];
    const vDist = i === n ? circuit.totalLength : nd.dist;
    const leftP = nd.pos.clone().addScaledVector(nd.right, -hw);
    const rightP = nd.pos.clone().addScaledVector(nd.right, hw);

    roadPos.push(leftP.x, leftP.y, leftP.z);
    roadPos.push(rightP.x, rightP.y, rightP.z);

    roadNorm.push(nd.normal.x, nd.normal.y, nd.normal.z);
    roadNorm.push(nd.normal.x, nd.normal.y, nd.normal.z);

    const v = (vDist / circuit.totalLength) * roadTiles;
    roadUv.push(0, v, 1, v);
    roadLane.push(-hw, nd.racingLineOffset, hw, nd.racingLineOffset);

    if (i < n) {
      const a = i * 2;
      pushUpwardQuad(roadIdx, a, a + 1, a + 2, a + 3);
    }
  }

  const roadGeo = new THREE.BufferGeometry();
  roadGeo.setAttribute('position', new THREE.Float32BufferAttribute(roadPos, 3));
  roadGeo.setAttribute('normal', new THREE.Float32BufferAttribute(roadNorm, 3));
  roadGeo.setAttribute('uv', new THREE.Float32BufferAttribute(roadUv, 2));
  roadGeo.setAttribute('aLane', new THREE.Float32BufferAttribute(roadLane, 2));
  roadGeo.setIndex(roadIdx);

  const roadMesh = new THREE.Mesh(roadGeo, createRoadMaterial());
  roadMesh.receiveShadow = true;
  roadMesh.renderOrder = 2;
  group.add(roadMesh);
  // Animated trackside lighting. The road is drawn every frame, so its render hook drives them all:
  // `level` is how far the floodlights are on (published by AtmosphereManager), `time` in seconds.
  const lightUpdaters: Array<(level: number, time: number) => void> = [];
  roadMesh.onBeforeRender = (_renderer, scene) => {
    const level = Number(scene.userData.floodlightLevel ?? 0);
    const time = performance.now() * 0.001;
    for (const update of lightUpdaters) update(level, time);
  };

  // --- 1b. Heavy-Braking Rubber: skid marks laid along the racing line into every real braking zone (one mesh) ---
  interface BrakeZone { start: number; end: number; apex: number; speedDrop: number }
  const brakeZones: BrakeZone[] = [];
  for (let i = 0; i < n; i++) {
    if (nodes[i].brakeZoneIntensity < 0.35) continue;
    const prev = brakeZones[brakeZones.length - 1];
    if (prev && i - prev.end <= 4) prev.end = i;
    else brakeZones.push({ start: i, end: i, apex: i, speedDrop: 0 });
  }
  for (const z of brakeZones) {
    for (let i = z.start; i <= z.end + 8; i++) {
      if (nodes[i % n].idealSpeedMs < nodes[z.apex].idealSpeedMs) z.apex = i % n;
    }
    z.speedDrop = nodes[z.start].idealSpeedMs - nodes[z.apex].idealSpeedMs;
  }
  const skidPos: number[] = [];
  const skidUv: number[] = [];
  const skidCol: number[] = [];
  const skidIdx: number[] = [];
  const jitter = (a: number, b: number): number => {
    const h = Math.sin(a * 12.9898 + b * 78.233) * 43758.5453;
    return h - Math.floor(h);
  };
  brakeZones.forEach((z, zi) => {
    if (z.speedDrop < 9) return; // a lift, not a stop
    const strength = Math.min(1, 0.45 + z.speedDrop / 70);
    const span = z.end - z.start + 4;
    // [offset from racing line, width, alpha]: one broad stained lane, then individual cars' tyre pairs
    const strips: Array<[number, number, number]> = [[0, 3.1, 0.2]];
    for (let k = 0; k < 4; k++) {
      const line = (jitter(zi, k) - 0.5) * 3.2;
      for (const wheel of [-0.79, 0.79]) strips.push([line + wheel, k % 2 === 0 ? 0.34 : 0.26, 0.24 + 0.46 * jitter(zi, k + 9)]);
    }
    strips.forEach(([offset, width, alpha], si) => {
      const pair = Math.floor((si + 1) / 2);
      const from = z.start - 4 + Math.floor(jitter(zi * 7 + pair, 3) * span * 0.6);
      const to = z.end + 2 - Math.floor(jitter(zi * 5 + pair, 4) * span * 0.25);
      if (to - from < 4) return;
      const base = skidPos.length / 3;
      for (let i = from; i <= to; i++) {
        const nd = nodes[(i + n) % n];
        const t = (i - from) / (to - from);
        const lat = Math.max(-hw + 0.8, Math.min(hw - 0.8, nd.racingLineOffset + offset));
        const a = alpha * strength * Math.min(1, t * 3.2) * Math.min(1, (1 - t) * 4);
        for (const edge of [-0.5, 0.5]) {
          const p = nd.pos.clone().addScaledVector(nd.right, lat + edge * width);
          skidPos.push(p.x, p.y + 0.018, p.z);
          skidUv.push(edge + 0.5, ((i - from) * circuit.totalLength) / n / 9 + jitter(zi, si));
          skidCol.push(0.012, 0.012, 0.014, a);
        }
        if (i < to) {
          const v = base + (i - from) * 2;
          pushUpwardQuad(skidIdx, v, v + 1, v + 2, v + 3);
        }
      }
    });
  });
  if (skidIdx.length > 0) {
    const skidGeo = new THREE.BufferGeometry();
    skidGeo.setAttribute('position', new THREE.Float32BufferAttribute(skidPos, 3));
    skidGeo.setAttribute('uv', new THREE.Float32BufferAttribute(skidUv, 2));
    skidGeo.setAttribute('color', new THREE.Float32BufferAttribute(skidCol, 4));
    skidGeo.setIndex(skidIdx);
    const skidMesh = new THREE.Mesh(
      skidGeo,
      new THREE.MeshBasicMaterial({
        map: createSkidTexture(),
        vertexColors: true,
        transparent: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
      })
    );
    skidMesh.name = 'braking-rubber';
    skidMesh.renderOrder = 2.5;
    group.add(skidMesh);
  }

  // --- 2. Truly Dynamic Speed-Reactive F1 25 Racing Line ---
  const rlPos: number[] = [];
  const rlColor = new Float32Array((n + 1) * 2 * 3);
  const rlIdx: number[] = [];
  const rlHalfW = 0.56;
  const colGreen = new THREE.Color(0x16e065);
  const colYellow = new THREE.Color(0xffcc00);
  const colRed = new THREE.Color(0xff1822);
  const tmpCol = new THREE.Color();

  const writeNodeColor = (vertRow: number, severity: number) => {
    const s = Math.max(0, Math.min(1, severity));
    if (s < 0.42) {
      tmpCol.lerpColors(colGreen, colYellow, s / 0.42);
    } else {
      tmpCol.lerpColors(colYellow, colRed, Math.min(1, (s - 0.42) / 0.4));
    }
    const base = vertRow * 6;
    rlColor[base] = tmpCol.r;
    rlColor[base + 1] = tmpCol.g;
    rlColor[base + 2] = tmpCol.b;
    rlColor[base + 3] = tmpCol.r;
    rlColor[base + 4] = tmpCol.g;
    rlColor[base + 5] = tmpCol.b;
  };

  for (let i = 0; i <= n; i++) {
    const nd = nodes[i % n];
    const center = nd.pos.clone().addScaledVector(nd.right, nd.racingLineOffset);
    const leftP = center.clone().addScaledVector(nd.right, -rlHalfW);
    const rightP = center.clone().addScaledVector(nd.right, rlHalfW);

    rlPos.push(leftP.x, leftP.y + 0.045, leftP.z);
    rlPos.push(rightP.x, rightP.y + 0.045, rightP.z);
    writeNodeColor(i, nd.brakeZoneIntensity);

    if (i < n) {
      const a = i * 2;
      pushUpwardQuad(rlIdx, a, a + 1, a + 2, a + 3);
    }
  }

  const rlGeo = new THREE.BufferGeometry();
  rlGeo.setAttribute('position', new THREE.Float32BufferAttribute(rlPos, 3));
  const rlColorAttr = new THREE.BufferAttribute(rlColor, 3);
  rlColorAttr.setUsage(THREE.DynamicDrawUsage);
  rlGeo.setAttribute('color', rlColorAttr);
  rlGeo.setIndex(rlIdx);

  const racingLineMesh = new THREE.Mesh(
    rlGeo,
    new THREE.MeshBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.78,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -4,
    })
  );
  racingLineMesh.renderOrder = 4;
  group.add(racingLineMesh);

  let lastDynCarIdx = -1;
  let lastDynSpeed = -1;
  const updateDynamicRacingLine = (carNodeIdx: number, carSpeedMs: number): void => {
    if (!racingLineMesh.visible) return;
    if (carNodeIdx === lastDynCarIdx && Math.abs(carSpeedMs - lastDynSpeed) < 0.7) return;
    lastDynCarIdx = carNodeIdx;
    lastDynSpeed = carSpeedMs;

    // Compare car's live current speed against the exact physics-synced ideal speed ahead!
    // When carSpeedMs exceeds idealSpeedMs[i] at node i, that is the EXACT last braking moment!
    const lookBehind = 8;
    const lookAhead = 120;
    for (let offset = -lookBehind; offset <= lookAhead; offset++) {
      const idx = (carNodeIdx + offset + n) % n;
      const nd = nodes[idx];
      let severity = nd.brakeZoneIntensity;

      if (offset >= 0 && offset <= 75) {
        // Dynamic F1 25 speed-reactive coloring within ~420m ahead of car:
        // If going faster than idealSpeedMs here, turn YELLOW -> BRIGHT RED!
        // If already slowed down below idealSpeedMs, immediately turn GREEN!
        const overspeed = carSpeedMs - nd.idealSpeedMs;
        // Blend smoothly back toward static preview past ~280m so upcoming distant braking zones stay visible
        const dynSev = overspeed <= -2.5 ? 0 : Math.max(0, Math.min(1, (overspeed + 2.5) / 7.5));
        const distBlend = offset > 48 ? (offset - 48) / (75 - 48) : 0;
        severity = dynSev * (1 - distBlend) + Math.max(dynSev, nd.brakeZoneIntensity) * distBlend;
      }

      writeNodeColor(idx, severity);
      if (idx === 0) writeNodeColor(n, severity);
    }
    rlColorAttr.needsUpdate = true;
  };

  // --- 3. Non-Overlapping Aprons + Per-Section Authentic Runoffs (Open Asphalt / Gravel / Grass) ---
  const apronMat = new THREE.MeshStandardMaterial({
    map: createApronTexture(circuit.def.id),
    roughness: 0.85,
  });
  const grassTex = createGrassTexture(isSilverstoneTrack ? '#467534' : undefined);
  const grassMat = new THREE.MeshStandardMaterial({ map: grassTex, roughness: 0.94 });
  const runoffAsphaltMat = new THREE.MeshStandardMaterial({
    map: createRunoffAsphaltTexture(circuit.def.id),
    roughness: 0.86,
  });
  const gravelMat = new THREE.MeshStandardMaterial({
    map: createGravelTexture(),
    roughness: 0.96,
  });

  const buildContinuousStrip = (
    side: 1 | -1,
    innerFn: (idx: number) => number,
    outerFn: (idx: number) => number,
    innerDropY: number,
    outerDropY: number | ((idx: number) => number),
    mat: THREE.Material,
    uvScaleU: number,
    uvScaleV: number,
    skipSegment?: (idx: number) => boolean
  ) => {
    const pos: number[] = [];
    const norm: number[] = [];
    const uv: number[] = [];
    const idx: number[] = [];

    for (let i = 0; i <= n; i++) {
      const ndIdx = i % n;
      const nd = nodes[ndIdx];
      const vDist = i === n ? circuit.totalLength : nd.dist;
      const offInner = side * innerFn(ndIdx);
      const offOuter = side * outerFn(ndIdx);

      const offL = side === 1 ? offInner : offOuter;
      const offR = side === 1 ? offOuter : offInner;
      const outerDrop = typeof outerDropY === 'number' ? outerDropY : outerDropY(ndIdx);
      const dropL = side === 1 ? innerDropY : outerDrop;
      const dropR = side === 1 ? outerDrop : innerDropY;
      const uL = side === 1 ? 0 : Math.abs(offOuter - offInner) / uvScaleU;
      const uR = side === 1 ? Math.abs(offOuter - offInner) / uvScaleU : 0;

      const pL = nd.pos.clone().addScaledVector(nd.right, offL);
      const pR = nd.pos.clone().addScaledVector(nd.right, offR);
      pL.y -= dropL;
      pR.y -= dropR;

      pos.push(pL.x, pL.y, pL.z, pR.x, pR.y, pR.z);
      norm.push(nd.normal.x, nd.normal.y, nd.normal.z, nd.normal.x, nd.normal.y, nd.normal.z);
      uv.push(uL, vDist / uvScaleV, uR, vDist / uvScaleV);

      if (i < n && !skipSegment?.(i)) {
        const a = i * 2;
        pushUpwardQuad(idx, a, a + 1, a + 2, a + 3);
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(norm, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    geo.setIndex(idx);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.receiveShadow = true;
    mesh.renderOrder = 1;
    group.add(mesh);
  };

  // Segmented runoff builder: renders exact per-section 'asphalt' | 'gravel' | 'grass' out to leftBarrierDist/rightBarrierDist!
  const buildTypedRunoff = (side: 1 | -1, targetType: RunoffType, mat: THREE.Material, uvScale: number) => {
    const pos: number[] = [];
    const norm: number[] = [];
    const uv: number[] = [];
    const idx: number[] = [];
    let vc = 0;

    for (let i = 0; i < n; i++) {
      const nd = nodes[i];
      const next = nodes[(i + 1) % n];
      const rType = side === 1 ? nd.rightRunoffType : nd.leftRunoffType;
      const gravelFrom = side === 1 ? nd.rightGravelFrom : nd.leftGravelFrom;
      const isOuterTrap = targetType === 'gravel' && rType !== 'gravel';
      if (isOuterTrap ? !Number.isFinite(gravelFrom) : rType !== targetType) continue;

      // Paved runoffs stop at gravelFrom, where the outer gravel trap takes over up to the barrier
      const roadside = hw + apronW;
      const wall0 = (side === 1 ? nd.rightBarrierDist : nd.leftBarrierDist) + 1.4;
      const wall1 = (side === 1 ? next.rightBarrierDist : next.leftBarrierDist) + 1.4;
      if (isOuterTrap && wall0 <= gravelFrom && wall1 <= gravelFrom) continue;
      const inner0 = isOuterTrap ? Math.min(gravelFrom, wall0) : roadside;
      const inner1 = isOuterTrap ? Math.min(gravelFrom, wall1) : roadside;
      const outer0 = isOuterTrap ? wall0 : Math.min(gravelFrom, wall0);
      const outer1 = isOuterTrap ? wall1 : Math.min(gravelFrom, wall1);

      const offL0 = side === 1 ? inner0 : -outer0;
      const offR0 = side === 1 ? outer0 : -inner0;
      const offL1 = side === 1 ? inner1 : -outer1;
      const offR1 = side === 1 ? outer1 : -inner1;

      const a = nd.pos.clone().addScaledVector(nd.right, offL0);
      const b = nd.pos.clone().addScaledVector(nd.right, offR0);
      const c = next.pos.clone().addScaledVector(next.right, offL1);
      const d = next.pos.clone().addScaledVector(next.right, offR1);

      const dropAt = (off: number, wall: number) => 0.02 + (0.12 * (Math.abs(off) - roadside)) / (wall - roadside);
      a.y -= dropAt(offL0, wall0);
      b.y -= dropAt(offR0, wall0);
      c.y -= dropAt(offL1, wall1);
      d.y -= dropAt(offR1, wall1);

      pos.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z, d.x, d.y, d.z);
      for (let k = 0; k < 4; k++) norm.push(0, 1, 0);

      const w0 = Math.abs(outer0 - inner0) / uvScale;
      const w1 = Math.abs(outer1 - inner1) / uvScale;
      const v0 = nd.dist / uvScale;
      const v1 = (nd.dist + nd.pos.distanceTo(next.pos)) / uvScale;
      if (side === 1) {
        uv.push(0, v0, w0, v0, 0, v1, w1, v1);
      } else {
        uv.push(w0, v0, 0, v0, w1, v1, 0, v1);
      }

      pushUpwardQuad(idx, vc, vc + 1, vc + 2, vc + 3);
      vc += 4;
    }

    if (vc > 0) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      geo.setAttribute('normal', new THREE.Float32BufferAttribute(norm, 3));
      geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
      geo.setIndex(idx);
      const mesh = new THREE.Mesh(geo, mat);
      mesh.receiveShadow = true;
      mesh.renderOrder = 1;
      group.add(mesh);
    }
  };

  for (const side of [-1, 1] as const) {
    // Immediate painted FIA verge apron right beside road
    buildContinuousStrip(side, () => hw, () => hw + apronW, 0.005, 0.02, apronMat, apronW, 18);

    // Authentic per-corner runoff surfaces (wide open paved escape roads at Monza T1/Roggia/Parabolica, gravel traps at Lesmos/Ascari!)
    buildTypedRunoff(side, 'asphalt', runoffAsphaltMat, 14);
    buildTypedRunoff(side, 'gravel', gravelMat, 12);
    buildTypedRunoff(side, 'grass', grassMat, 14);

    if (isMonacoTrack) {
      // Steep concrete retaining / quay wall (kept inside the corner radius so tight hairpins never fold over)
      const wallInner = (i: number) => (side === 1 ? nodes[i].rightBarrierDist : nodes[i].leftBarrierDist) + 1.4;
      buildContinuousStrip(
        side,
        wallInner,
        (i) => {
          const c = nodes[i].curvature * side;
          return c > 0.002 ? Math.max(wallInner(i) + 0.1, Math.min(wallInner(i) + 2.1, 0.85 / c)) : wallInner(i) + 2.1;
        },
        0.14,
        9,
        new THREE.MeshStandardMaterial({ color: 0xb4ada0, roughness: 0.9 }),
        18,
        18
      );
      continue;
    }

    if (isSuzukaTrack) continue; // embankments, retaining walls and the bridge follow the finished terrain (section 6b)

    // Outer sloped embankment skirt hiding the seam into the conforming terrain below
    buildContinuousStrip(
      side,
      (i) => (side === 1 ? nodes[i].rightBarrierDist : nodes[i].leftBarrierDist) + 1.4,
      (i) => (side === 1 ? nodes[i].rightBarrierDist : nodes[i].leftBarrierDist) + 7.0,
      0.14,
      3.8,
      grassMat,
      18,
      18
    );
  }

  // --- 4. Raised 3D FIA Apex Kerbs ---
  const kerbTex = createKerbTexture(circuit.def.id);
  const kerbMat = new THREE.MeshStandardMaterial({
    map: kerbTex,
    roughness: 0.68,
    polygonOffset: true,
    polygonOffsetFactor: -3,
    polygonOffsetUnits: -3,
  });

  const buildKerbs = (side: 1 | -1) => {
    const pos: number[] = [];
    const norm: number[] = [];
    const uv: number[] = [];
    const idx: number[] = [];
    let vc = 0;

    for (let i = 0; i < n; i++) {
      const nd = nodes[i];
      const next = nodes[(i + 1) % n];
      const hasK = side === 1 ? nd.rightKerb : nd.leftKerb;
      if (!hasK) continue;

      const offL = side === 1 ? hw - 0.1 : -(hw + kw);
      const offR = side === 1 ? hw + kw : -(hw - 0.1);
      const liftL = side === 1 ? 0.045 : 0.095;
      const liftR = side === 1 ? 0.095 : 0.045;

      const a = nd.pos.clone().addScaledVector(nd.right, offL);
      const b = nd.pos.clone().addScaledVector(nd.right, offR);
      const c = next.pos.clone().addScaledVector(next.right, offL);
      const d = next.pos.clone().addScaledVector(next.right, offR);

      pos.push(
        a.x, a.y + liftL, a.z,
        b.x, b.y + liftR, b.z,
        c.x, c.y + liftL, c.z,
        d.x, d.y + liftR, d.z
      );
      for (let k = 0; k < 4; k++) norm.push(nd.normal.x, nd.normal.y, nd.normal.z);
      const u0 = nd.dist / 3.6;
      const u1 = (nd.dist + nd.pos.distanceTo(next.pos)) / 3.6;
      uv.push(0, u0, 1, u0, 0, u1, 1, u1);
      pushUpwardQuad(idx, vc, vc + 1, vc + 2, vc + 3);
      vc += 4;
    }

    if (vc > 0) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      geo.setAttribute('normal', new THREE.Float32BufferAttribute(norm, 3));
      geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
      geo.setIndex(idx);
      const mesh = new THREE.Mesh(geo, kerbMat);
      mesh.receiveShadow = true;
      mesh.renderOrder = 3;
      group.add(mesh);
    }
  };
  buildKerbs(1);
  buildKerbs(-1);

  // --- 5. Open-Runoff FIA Safety Barriers (Pushed Far Back at Monza T1/Roggia/Parabolica!) ---
  const barrierTex = isMonacoTrack
    ? createArmcoTexture()
    : isSilverstoneTrack
      ? createSilverstoneBarrierTexture()
      : createBarrierTexture(isSuzukaTrack ? 'SUZUKA' : circuit.def.name);
  barrierTex.flipY = false; // upright lettering: the wall's V axis runs downward
  const barrierMat = new THREE.MeshStandardMaterial({
    map: barrierTex,
    roughness: 0.55,
    metalness: 0.2,
    side: THREE.DoubleSide,
  });

  const fencePosts: Array<{ pos: THREE.Vector3; yaw: number }> = [];
  const buildBarrierWall = (side: 1 | -1) => {
    const pos: number[] = [];
    const uv: number[] = [];
    const idx: number[] = [];
    const wallHeight = 1.45;

    for (let i = 0; i <= n; i++) {
      const nd = nodes[i % n];
      const offset = side * ((side === 1 ? nd.rightBarrierDist : nd.leftBarrierDist) + 0.5);
      const base = nd.pos.clone().addScaledVector(nd.right, offset);
      const dist = i === n ? circuit.totalLength : nd.dist;
      pos.push(base.x, base.y - 0.35, base.z);
      pos.push(base.x, base.y + wallHeight, base.z);
      const u = (dist / 26) * (side === 1 ? -1 : 1); // keep lettering readable on both sides
      uv.push(u, 1, u, 0);

      if (i < n && i % 5 === 0 && !nd.isTunnel) {
        fencePosts.push({
          pos: new THREE.Vector3(base.x, base.y + 1.85, base.z),
          yaw: Math.atan2(-nd.tangent.x, -nd.tangent.z),
        });
      }

      if (i < n) {
        const a = i * 2;
        idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    group.add(new THREE.Mesh(geo, barrierMat));
  };
  buildBarrierWall(1);
  buildBarrierWall(-1);

  const postMesh = new THREE.InstancedMesh(
    new THREE.BoxGeometry(0.11, 3.7, 0.11),
    new THREE.MeshStandardMaterial({ color: 0x566070, metalness: 0.65, roughness: 0.4 }),
    fencePosts.length
  );
  const pDummy = new THREE.Object3D();
  fencePosts.forEach((fp, i) => {
    pDummy.position.copy(fp.pos);
    pDummy.rotation.set(0, fp.yaw, 0);
    pDummy.updateMatrix();
    postMesh.setMatrixAt(i, pDummy.matrix);
  });
  group.add(postMesh);

  // --- 5b. Iconic Monza Landmarks (T1 & Roggia Orange/White Foam Escape Slalom Blocks + Old Banking Overpass!) ---
  if (circuit.def.id === 'monza') {
    const slalomMat = new THREE.MeshStandardMaterial({ map: createMonzaSlalomBlockTexture(), roughness: 0.65 });
    const slalomGeo = new THREE.BoxGeometry(3.2, 0.88, 0.55);
    // Place authentic staggered polystyrene escape slalom boards in the wide-open T1 & Roggia escape asphalt!
    for (let i = 0; i < n; i += 10) {
      const nd = nodes[i];
      if (!nd.isMonzaEscapeZone) continue;
      const side: 1 | -1 = nd.leftRunoffType === 'asphalt' && nd.leftBarrierDist > 34 ? -1 : 1;
      const distOut = hw + 10 + ((i % 20) === 0 ? 6 : 0);
      if (distOut > (side === 1 ? nd.rightBarrierDist : nd.leftBarrierDist) - 6) continue;
      const blk = new THREE.Mesh(slalomGeo, slalomMat);
      blk.position.copy(nd.pos).addScaledVector(nd.right, side * distOut);
      blk.position.y += 0.44;
      blk.rotation.y = Math.atan2(-nd.tangent.x, -nd.tangent.z);
      group.add(blk);
    }

    // Iconic Historic Old Monza Oval Banking Concrete Bridge over Serraglio Straight (~progress 0.546)!
    const oldBridgeNd = nodes[Math.floor(0.546 * n) % n];
    const oldBridge = new THREE.Group();
    oldBridge.position.copy(oldBridgeNd.pos);
    oldBridge.rotation.y = Math.atan2(-oldBridgeNd.tangent.x, -oldBridgeNd.tangent.z) + 0.24;

    const agedConcreteMat = new THREE.MeshStandardMaterial({ color: 0x9c988e, roughness: 0.92 });
    const deck = new THREE.Mesh(new THREE.BoxGeometry(46, 2.2, 11.5), agedConcreteMat);
    deck.position.y = 7.8;
    const parapetL = new THREE.Mesh(new THREE.BoxGeometry(46, 1.4, 0.65), agedConcreteMat);
    parapetL.position.set(0, 9.4, 5.4);
    const parapetR = parapetL.clone();
    parapetR.position.z = -5.4;
    const abutmentL = new THREE.Mesh(new THREE.BoxGeometry(8, 9.5, 12.2), agedConcreteMat);
    abutmentL.position.set(-19, 4.4, 0);
    const abutmentR = abutmentL.clone();
    abutmentR.position.x = 19;
    oldBridge.add(deck, parapetL, parapetR, abutmentL, abutmentR);
    group.add(oldBridge);
  }

  // --- 6. Conforming Seamless Countryside Terrain Heightfield ---
  const centerX = (circuit.boundsMin.x + circuit.boundsMax.x) * 0.5;
  const centerZ = (circuit.boundsMin.z + circuit.boundsMax.z) * 0.5;
  const spanX = circuit.boundsMax.x - circuit.boundsMin.x + 1450;
  const spanZ = circuit.boundsMax.z - circuit.boundsMin.z + 1450;
  const terrainSize = Math.max(spanX, spanZ, 2700);
  const segs = isMonacoTrack || isSuzukaTrack ? 200 : 92; // finer grid so stacked streets at different heights never poke through

  const terrainGeo = new THREE.PlaneGeometry(terrainSize, terrainSize, segs, segs);
  terrainGeo.rotateX(-Math.PI / 2);
  const tPos = terrainGeo.attributes.position as THREE.BufferAttribute;

  const stride = 4;
  /**
   * Suzuka: hills blended from every nearby section of road, then capped by a cone around each one. The cap keeps the
   * ground below both roads at the crossover (so it follows the underpass) and eases back up as an embankment.
   */
  const figureEightHeightAt = (wx: number, wz: number): number => {
    const cellDiag = (terrainSize / segs) * Math.SQRT2;
    let sumW = 0;
    let sumY = 0;
    let cap = Infinity;
    let nearestDistSq = Infinity;
    for (let k = 0; k < n; k += 2) {
      const nd = nodes[k];
      const dx = wx - nd.pos.x;
      const dz = wz - nd.pos.z;
      const dSq = dx * dx + dz * dz;
      const w = 1 / (dSq * dSq + 1e4);
      sumW += w;
      sumY += w * nd.pos.y;
      nearestDistSq = Math.min(nearestDistSq, dSq);
      const onRight = dx * nd.right.x + dz * nd.right.z >= 0;
      const verge = onRight ? nd.rightBarrierDist : nd.leftBarrierDist;
      const camberDrop = Math.min(0, nd.right.y * (onRight ? verge : -verge)); // wide runoffs fall away with the road's camber
      cap = Math.min(cap, nd.pos.y + camberDrop - 1.9 + 0.35 * Math.max(0, Math.sqrt(dSq) - verge - 2 - cellDiag));
    }
    const farT = Math.max(0, Math.min(1, (Math.sqrt(nearestDistSq) - 74) / 380));
    const roll = Math.sin(wx * 0.0045) * Math.cos(wz * 0.0045) * 9 + Math.sin((wx + wz) * 0.009) * 3;
    return Math.min(cap, sumY / sumW - 1.8 + farT * (roll + farT * 14));
  };
  const terrainHeightAt = (wx: number, wz: number): number => {
    if (isSuzukaTrack) return figureEightHeightAt(wx, wz);
    if (inSea(wx, wz)) return seaY - 5.4;
    let nearestDistSq = Infinity;
    let nearestY = 0;
    let lowestNearbyY = Infinity; // Monaco: follow the lower of two close-by streets
    for (let k = 0; k < n; k += stride) {
      const p = nodes[k].pos;
      const dx = wx - p.x;
      const dz = wz - p.z;
      const dSq = dx * dx + dz * dz;
      if (dSq < nearestDistSq) {
        nearestDistSq = dSq;
        nearestY = p.y;
      }
      if (isMonacoTrack && dSq < 900 && p.y < lowestNearbyY) lowestNearbyY = p.y;
    }
    nearestY = Math.min(nearestY, lowestNearbyY);

    const d = Math.sqrt(nearestDistSq);
    let y = nearestY - 1.9;
    if (d >= 74) {
      const farT = Math.min(1, (d - 74) / 380);
      const gentleRoll =
        Math.sin(wx * 0.0045) * Math.cos(wz * 0.0045) * (circuit.def.alpineMountains ? 26 : 5) +
        Math.sin((wx + wz) * 0.009) * (circuit.def.alpineMountains ? 10 : 2);
      const mountainRise = circuit.def.alpineMountains ? farT * farT * 58 : farT * farT * 8;
      if (isMonacoTrack) {
        // Ground only ever rises away from the streets (steep hills above town), easing down to the shore at either end
        const p = circuit.samplePoint(wx, wz).progress;
        const inland = Math.max(0, Math.min(1, p > 0.7 ? (p - 0.895) / 0.012 : (0.45 - p) / 0.025));
        y = nearestY - 1.8 + farT * inland * (Math.abs(gentleRoll) + farT * 120);
      } else {
        // Silverstone is a near-flat former airfield: only a whisper of roll beyond the circuit
        y = nearestY - 1.8 + farT * (gentleRoll + mountainRise) * (isSilverstoneTrack ? 0.4 : 1);
      }
    }
    return y;
  };
  for (let vi = 0; vi < tPos.count; vi++) {
    const wx = tPos.getX(vi) + centerX;
    const wz = tPos.getZ(vi) + centerZ;
    tPos.setX(vi, wx);
    tPos.setZ(vi, wz);
    tPos.setY(vi, terrainHeightAt(wx, wz));
  }
  terrainGeo.computeVertexNormals();

  const terrainTex = createGrassTexture(isSilverstoneTrack ? '#467534' : undefined);
  terrainTex.repeat.set(95, 95);
  const terrainMesh = new THREE.Mesh(
    terrainGeo,
    new THREE.MeshStandardMaterial({
      map: terrainTex,
      color: isMonacoTrack ? 0xb8ab8c : isSilverstoneTrack ? 0xe2ecd4 : circuit.def.alpineMountains ? 0x6f9464 : 0x628a58,
      roughness: 0.98,
    })
  );
  terrainMesh.renderOrder = 0;
  group.add(terrainMesh);

  /** Height of the rendered terrain triangles, as opposed to terrainHeightAt's exact field */
  const cell = terrainSize / segs;
  const groundY = (x: number, z: number): number => {
    const gx = Math.max(0, Math.min(segs - 1e-6, (x - centerX) / cell + segs / 2));
    const gz = Math.max(0, Math.min(segs - 1e-6, (z - centerZ) / cell + segs / 2));
    const ix = Math.floor(gx);
    const iz = Math.floor(gz);
    const fx = gx - ix;
    const fz = gz - iz;
    const at = (a: number, b: number) => tPos.getY(b * (segs + 1) + a);
    return fx + fz <= 1
      ? at(ix, iz) + (at(ix + 1, iz) - at(ix, iz)) * fx + (at(ix, iz + 1) - at(ix, iz)) * fz
      : at(ix + 1, iz + 1) + (at(ix, iz + 1) - at(ix + 1, iz + 1)) * (1 - fx) + (at(ix + 1, iz) - at(ix + 1, iz + 1)) * (1 - fz);
  };
  if (isSuzukaTrack) {
    // --- 6b. Embankments, retaining walls and the figure-8 Crossover Bridge ---
    const concreteMat = new THREE.MeshStandardMaterial({ color: 0x86847d, roughness: 0.92, side: THREE.DoubleSide });
    const over = circuit.crossover?.overIdx ?? -1000;
    const onRamp = (i: number): boolean => i >= over - 16 && i <= over + 11; // too tight against the lower road for a grass bank
    const overOpening = (i: number): boolean => nodes[i].isBridge || nodes[(i + 1) % n].isBridge;
    for (const side of [-1, 1] as const) {
      const verge = (i: number): number => (side === 1 ? nodes[i].rightBarrierDist : nodes[i].leftBarrierDist) + 1.4;
      const bankFoot = (i: number): number => {
        const c = nodes[i].curvature * side;
        return c > 0.002 ? Math.max(verge(i) + 0.3, Math.min(verge(i) + 7, 0.85 / c)) : verge(i) + 7;
      };
      const dropToGround = (i: number, lat: number, bury: number): number => {
        const p = nodes[i].pos.clone().addScaledVector(nodes[i].right, side * lat);
        return Math.max(3.8, p.y - groundY(p.x, p.z) + bury);
      };
      buildContinuousStrip(
        side, verge, bankFoot, 0.14, (i) => dropToGround(i, bankFoot(i), 0.7), grassMat, 18, 18,
        (i) => onRamp(i) && onRamp(i + 1)
      );
      buildContinuousStrip(
        side, verge, (i) => verge(i) + 0.3, 0.14, (i) => dropToGround(i, verge(i) + 0.3, 2), concreteMat, 18, 18,
        (i) => !(onRamp(i) && onRamp(i + 1)) || overOpening(i)
      );
    }

    if (circuit.crossover) {
      const under = nodes[circuit.crossover.underIdx];
      const deckNodes: number[] = [];
      for (let i = over - 16; i <= over + 16; i++) {
        if (nodes[i].isBridge || nodes[i - 1].isBridge || nodes[i + 1].isBridge) deckNodes.push(i);
      }
      const first = deckNodes[0];
      const last = deckNodes[deckNodes.length - 1];
      const deckHalf = (i: number): number => Math.max(nodes[i].leftBarrierDist, nodes[i].rightBarrierDist) + 1.75;

      // Deck: one swept box-girder following the road's curve, gradient and camber
      const ring = (i: number): THREE.Vector3[] => {
        const w = deckHalf(i);
        const profile = [[-w, -0.26], [w, -0.26], [w, -0.95], [w - 3, -1.5], [3 - w, -1.5], [-w, -0.95]];
        return profile.map(([lat, dy]) => nodes[i].pos.clone().addScaledVector(nodes[i].right, lat).add(new THREE.Vector3(0, dy, 0)));
      };
      const deckPos: number[] = [];
      for (let i = first; i < last; i++) {
        const a = ring(i);
        const b = ring(i + 1);
        for (let k = 0; k < a.length; k++) {
          const k1 = (k + 1) % a.length;
          for (const v of [a[k], b[k], a[k1], a[k1], b[k], b[k1]]) deckPos.push(v.x, v.y, v.z);
        }
      }
      const deckGeo = new THREE.BufferGeometry();
      deckGeo.setAttribute('position', new THREE.Float32BufferAttribute(deckPos, 3));
      deckGeo.computeVertexNormals();
      const deck = new THREE.Mesh(deckGeo, concreteMat);
      deck.name = 'suzuka-crossover-deck';
      group.add(deck);

      // Abutments closing the embankment at each end, and two pier bents standing behind the lower road's barriers
      const concreteBoxes: THREE.Matrix4[] = [];
      for (const i of [first, last]) {
        const nd = nodes[i];
        const foot = groundY(nd.pos.x, nd.pos.z) - 3;
        const top = nd.pos.y - 1.2;
        concreteBoxes.push(composeMatrix(
          nd.pos.x, (top + foot) / 2, nd.pos.z, 0, Math.atan2(-nd.tangent.x, -nd.tangent.z), 0, deckHalf(i) * 2, top - foot, 0.9
        ));
      }
      const along = new THREE.Vector3(under.tangent.x, 0, under.tangent.z).normalize();
      const across = new THREE.Vector3(-along.z, 0, along.x);
      const overDir = new THREE.Vector3(nodes[over].tangent.x, 0, nodes[over].tangent.z).normalize();
      const skew = overDir.dot(along) / overDir.dot(across);
      const underYaw = Math.atan2(-along.x, -along.z);
      const pierMats: THREE.Matrix4[] = [];
      for (const side of [-1, 1] as const) {
        const lat = side * ((side === 1 ? under.rightBarrierDist : under.leftBarrierDist) + 2.1);
        const base = under.pos.clone().addScaledVector(across, lat).addScaledVector(along, lat * skew);
        const soffit = circuit.samplePoint(base.x, base.z, over).center.y - 1.45;
        concreteBoxes.push(composeMatrix(base.x, soffit - 0.55, base.z, 0, underYaw, 0, 1.7, 1.1, 25));
        for (const offset of [-10.5, -3.5, 3.5, 10.5]) {
          const p = base.clone().addScaledVector(along, offset);
          const foot = Math.min(under.pos.y - 4, groundY(p.x, p.z) - 1);
          pierMats.push(composeMatrix(p.x, (soffit - 0.6 + foot) / 2, p.z, 0, 0, 0, 1, soffit - 0.6 - foot, 1));
        }
      }
      addInstanced(unitBox, concreteMat, concreteBoxes);
      addInstanced(new THREE.CylinderGeometry(0.7, 0.7, 1, 14), concreteMat, pierMats);

      // Guardrails and posts topping the parapet along the whole elevated section
      const railMats: THREE.Matrix4[] = [];
      for (let i = over - 14; i < over + 10; i++) {
        for (const side of [-1, 1] as const) {
          const a = nodes[i];
          const b = nodes[i + 1];
          const p0 = a.pos.clone().addScaledVector(a.right, side * ((side === 1 ? a.rightBarrierDist : a.leftBarrierDist) + 0.5));
          const p1 = b.pos.clone().addScaledVector(b.right, side * ((side === 1 ? b.rightBarrierDist : b.leftBarrierDist) + 0.5));
          const d = p1.clone().sub(p0);
          const mid = p0.clone().lerp(p1, 0.5);
          const pitch = -Math.atan2(d.y, Math.hypot(d.x, d.z));
          const yaw = Math.atan2(d.x, d.z);
          tmpObj.rotation.order = 'YXZ';
          for (const h of [1.5, 2.2, 2.9]) railMats.push(composeMatrix(mid.x, mid.y + h, mid.z, pitch, yaw, 0, 0.1, h < 2 ? 0.26 : 0.1, d.length() + 0.05));
          tmpObj.rotation.order = 'XYZ';
          for (const p of [p0, mid]) railMats.push(composeMatrix(p.x, p.y + 2.15, p.z, 0, yaw, 0, 0.12, 1.6, 0.12));
        }
      }
      addInstanced(unitBox, new THREE.MeshStandardMaterial({ color: 0xc9d0d8, metalness: 0.7, roughness: 0.35 }), railMats);

      // Circuit banner on both faces of the deck, read by cars approaching on the lower road
      const bannerMats = ([-1, 1] as const).map((side) => {
        const nd = nodes[over];
        const lat = side * (deckHalf(over) + 0.12);
        const p = nd.pos.clone().addScaledVector(nd.right, lat);
        // Slide along the deck so the sign is centred over the lower road
        const toAxis = p.clone().sub(under.pos).dot(across) / overDir.dot(across);
        p.addScaledVector(overDir, -toAxis);
        const y = circuit.samplePoint(p.x, p.z, over).center.y;
        return composeMatrix(p.x, y, p.z, 0, Math.atan2(nd.right.x * side, nd.right.z * side), 0);
      });
      addInstanced(
        new THREE.PlaneGeometry(17, 3),
        new THREE.MeshStandardMaterial({ map: createBridgeBannerTexture('SUZUKA CIRCUIT'), roughness: 0.45, side: THREE.DoubleSide }),
        bannerMats
      );
      occupied.push({ x: under.pos.x, z: under.pos.z, r: 34 });
    }
  }
  // --- 7. Start/Finish Line, Grid Boxes, Start Gantry & DRS Lines ---
  const startIdx = GRID_LINE_NODE;
  const startNode = nodes[startIdx];
  /** Rotation laying a +Z-facing plane on the road at `nd`, following its gradient and camber, with +Y down the track */
  const onRoad = (nd: (typeof nodes)[number]): THREE.Matrix4 => {
    const up = new THREE.Vector3().crossVectors(nd.right, nd.tangent).normalize();
    return new THREE.Matrix4().makeBasis(nd.right, nd.tangent, up);
  };
  const startLineTex = createStartLineTexture();
  startLineTex.anisotropy = 8;
  const sfMesh = new THREE.Mesh(
    new THREE.PlaneGeometry(hw * 1.94, 3.4),
    new THREE.MeshStandardMaterial({
      map: startLineTex,
      roughness: 0.78,
      polygonOffset: true,
      polygonOffsetFactor: -5,
      polygonOffsetUnits: -5,
    })
  );
  sfMesh.position.copy(startNode.pos).add(new THREE.Vector3(0, 0.055, 0));
  sfMesh.quaternion.setFromRotationMatrix(onRoad(startNode));
  sfMesh.renderOrder = 5;
  group.add(sfMesh);

  // Painted grid boxes, placed by the same functions that park the AI field
  const gridPaint: THREE.Matrix4[] = [];
  for (let slot = 0; slot < 12; slot++) {
    const s = gridSlotDistance(circuit, slot) + GRID_NOSE_M;
    const dist = (s + circuit.totalLength) % circuit.totalLength;
    let i = n - 1;
    while (i > 0 && nodes[i].dist > dist) i--;
    const gnd = nodes[i];
    const box = onRoad(gnd);
    box.setPosition(
      gnd.pos.clone().addScaledVector(gnd.tangent, dist - gnd.dist).addScaledVector(gnd.right, gridSlotLateral(slot))
    );
    const bar = (x: number, y: number, w: number, l: number): THREE.Matrix4 =>
      box.clone().multiply(composeMatrix(x, y, 0.04, 0, 0, 0, w, l, 1));
    gridPaint.push(bar(0, 0, 2.6, 0.22), bar(-1.22, -0.65, 0.18, 1.3), bar(1.22, -0.65, 0.18, 1.3));
  }
  addInstanced(
    new THREE.PlaneGeometry(1, 1),
    new THREE.MeshStandardMaterial({
      color: 0xeef0f3,
      roughness: 0.7,
      polygonOffset: true,
      polygonOffsetFactor: -5,
      polygonOffsetUnits: -5,
    }),
    gridPaint
  );

  const gantry = new THREE.Group();
  gantry.position.copy(startNode.pos);
  gantry.rotation.y = Math.atan2(-startNode.tangent.x, -startNode.tangent.z);

  const pillarMat = new THREE.MeshStandardMaterial({ color: 0x191e27, metalness: 0.55, roughness: 0.38 });
  const leftPillar = new THREE.Mesh(new THREE.BoxGeometry(0.95, 8.6, 0.95), pillarMat);
  leftPillar.position.set(-(hw + 2.6), 4.3, 0);
  const rightPillar = new THREE.Mesh(new THREE.BoxGeometry(0.95, 8.6, 0.95), pillarMat);
  rightPillar.position.set(hw + 2.6, 4.3, 0);
  const crossBeam = new THREE.Mesh(new THREE.BoxGeometry((hw + 3.0) * 2, 1.5, 1.2), pillarMat);
  crossBeam.position.set(0, 7.9, 0);
  const redStrip = new THREE.Mesh(
    new THREE.BoxGeometry((hw + 2.9) * 2, 0.28, 1.26),
    new THREE.MeshStandardMaterial({ color: 0xe10600, emissive: 0x5c0000 })
  );
  redStrip.position.set(0, 8.55, 0);

  const startLamps: THREE.MeshBasicMaterial[] = [];
  for (let p = -2; p <= 2; p++) {
    const pod = new THREE.Mesh(new THREE.BoxGeometry(0.68, 1.2, 0.42), pillarMat);
    pod.position.set(p * 1.48, 6.85, 0.38);
    const bulb = new THREE.Mesh(
      new THREE.CircleGeometry(0.2, 12),
      new THREE.MeshBasicMaterial({ color: 0x361012, toneMapped: false })
    );
    startLamps.push(bulb.material);
    bulb.position.set(p * 1.48, 6.62, 0.61);
    gantry.add(pod, bulb);
  }
  gantry.add(leftPillar, rightPillar, crossBeam, redStrip);
  if (isSilverstoneTrack || isSuzukaTrack) {
    // Grand Prix header board flanked by national flag panels, facing both directions
    const headerLabel = isSuzukaTrack ? 'JAPANESE GRAND PRIX' : 'BRITISH GRAND PRIX';
    const headerMat = new THREE.MeshStandardMaterial({ map: createBridgeBannerTexture(headerLabel), roughness: 0.4 });
    const header = new THREE.Mesh(new THREE.BoxGeometry(13.4, 2.4, 0.5), headerMat);
    header.position.y = 9.95;
    gantry.add(header);
    addInstanced(
      new THREE.BoxGeometry(3.9, 2.0, 0.4),
      new THREE.MeshStandardMaterial({ map: isSuzukaTrack ? createJapaneseFlagTexture() : createUnionFlagTexture(), roughness: 0.6 }),
      [-8.8, 8.8].map((x) => composeMatrix(x, 9.85, 0, 0, 0, 0)),
      gantry
    );
  }
  group.add(gantry);

  // Overhead F1 Sponsor Bridges
  const bridgeLabels = [
    `${displayName} · ${circuit.def.country.toUpperCase()}`,
    'GYRO F1 · FORMULA SIM',
    'PIRELLI · DRS ZONE',
  ];
  const bridgeFracs = isMonacoTrack
    ? [0.085, 0.66, 0.985]
    : isSilverstoneTrack
      ? [0.064, 0.49, 0.79]
      : isSuzukaTrack
        ? [0.962, 0.426, 0.735]
        : [0.085, 0.51, 0.81];
  const wideGantries = isSilverstoneTrack || isSuzukaTrack;
  bridgeFracs.forEach((frac, bIdx) => {
    const nd = nodes[Math.floor(frac * n) % n];
    const bridge = new THREE.Group();
    bridge.position.copy(nd.pos);
    bridge.rotation.y = Math.atan2(-nd.tangent.x, -nd.tangent.z);

    // Silverstone's and Suzuka's gantries clear the whole verge, with both legs standing behind the barriers
    const legLeft = wideGantries ? nd.leftBarrierDist + 2.2 : hw + 4.2;
    const legRight = wideGantries ? nd.rightBarrierDist + 2.2 : hw + 4.2;
    const spanW = wideGantries ? legLeft + legRight + 1.4 : (hw + 4.5) * 2;
    const bannerTex = createBridgeBannerTexture(bridgeLabels[bIdx]);
    if (wideGantries) {
      bannerTex.wrapS = THREE.RepeatWrapping;
      bannerTex.repeat.x = 3;
    }
    const bMat = new THREE.MeshStandardMaterial({ map: bannerTex, roughness: 0.4 });
    const deck = new THREE.Mesh(new THREE.BoxGeometry(spanW, 2.3, 2.2), [
      pillarMat, pillarMat, pillarMat, pillarMat, bMat, bMat,
    ]);
    deck.position.set((legRight - legLeft) / 2, 7.4, 0);

    const legL = new THREE.Mesh(new THREE.BoxGeometry(1.4, 8.5, 2.2), pillarMat);
    legL.position.set(-legLeft, 4.25, 0);
    const legR = new THREE.Mesh(new THREE.BoxGeometry(1.4, 8.5, 2.2), pillarMat);
    legR.position.set(legRight, 4.25, 0);
    bridge.add(deck, legL, legR);
    group.add(bridge);
  });

  // --- 8. Pit Lane Complex, Pit Wall, FIA Flag Panels & DRS Tarmac Lines ---
  const pitNode = nodes[isSilverstoneTrack ? 0 : circuit.def.id === 'spa' ? 3 : circuit.def.id === 'redbullring' ? 26 : 12];
  const pitBuilding = new THREE.Group();
  pitBuilding.position.copy(pitNode.pos).addScaledVector(pitNode.right, pitSide * (hw + 16));
  // Local +X always faces the track, whichever side the pits are on
  const pitYaw = Math.atan2(-pitNode.tangent.x, -pitNode.tangent.z) + (pitSide === 1 ? Math.PI : 0);
  pitBuilding.rotation.set(-pitSide * Math.asin(pitNode.tangent.y), pitYaw, 0, 'YXZ');

  const pitTex = createPitBuildingTexture();
  pitTex.repeat.set(2.5, 1);
  const pitFacadeMat = new THREE.MeshStandardMaterial({ map: pitTex, roughness: 0.5 });
  const pitSideMat = new THREE.MeshStandardMaterial({ color: 0x1d222c, roughness: 0.7 });
  const pitBox = new THREE.Mesh(new THREE.BoxGeometry(14, 13.5, 175), [
    pitFacadeMat, pitSideMat, pitSideMat, pitSideMat, pitSideMat, pitSideMat,
  ]);
  pitBox.position.y = 3.75; // buried footing on rolling pit straights
  const pitRoof = new THREE.Mesh(
    new THREE.BoxGeometry(18.5, 0.7, 179),
    new THREE.MeshStandardMaterial({ color: 0xe6ebf2, roughness: 0.45 })
  );
  pitRoof.position.set(2.2, 10.8, 0);
  const pitWall = new THREE.Mesh(
    new THREE.BoxGeometry(0.65, 1.35, 195),
    new THREE.MeshStandardMaterial({ color: 0x1b2029, roughness: 0.5, metalness: 0.3 })
  );
  pitWall.position.set(7.6, 0.68, 0);
  const pitWallStripe = new THREE.Mesh(
    new THREE.BoxGeometry(0.7, 0.22, 195),
    new THREE.MeshStandardMaterial({ color: 0xe10600 })
  );
  pitWallStripe.position.set(7.6, 1.28, 0);
  if (isSilverstoneTrack || isSuzukaTrack) {
    if (isSilverstoneTrack) pitWall.scale.z = pitWallStripe.scale.z = 1.72; // runs the full length of The Wing (section 9h)
    pitBuilding.add(pitWall, pitWallStripe);
  } else {
    pitBuilding.add(pitBox, pitRoof, pitWall, pitWallStripe);
  }
  group.add(pitBuilding);

  // Pit-wall team command gantries (instanced, pit-building local frame) cantilevered over the wall with glowing telemetry
  const gCabin: THREE.Matrix4[] = [];
  const gRoof: THREE.Matrix4[] = [];
  const gLegs: THREE.Matrix4[] = [];
  const gScreens: THREE.Matrix4[] = [];
  const gTeamCols: THREE.Color[] = [];
  const teamPalette = [0xe10600, 0x00d2be, 0x1e40af, 0xff8000, 0x16a34a, 0xf4f6fa, 0x7c3aed, 0x0ea5e9, 0xfacc15, 0x64748b];
  for (let g = 0; g < teamPalette.length; g++) {
    const gz = -76 + g * 16.8;
    gCabin.push(composeMatrix(7.75, 3.3, gz, 0, 0, 0, 1.3, 2.0, 7.6));
    gRoof.push(composeMatrix(7.7, 4.45, gz, 0, 0, 0, 2.1, 0.3, 8.4));
    gTeamCols.push(new THREE.Color(teamPalette[g]));
    for (const lz of [-3.4, 3.4]) gLegs.push(composeMatrix(7.25, 1.15, gz + lz, 0, 0, 0, 0.16, 2.3, 0.16));
    for (let k = -1; k <= 1; k++) gScreens.push(composeMatrix(8.42, 3.35, gz + k * 2.4, 0, Math.PI / 2, 0, 2.1, 1.2, 1));
  }
  const gantrySteelMat = new THREE.MeshStandardMaterial({ color: 0x23272f, metalness: 0.6, roughness: 0.4 });
  addInstanced(unitBox, gantrySteelMat, gCabin, pitBuilding);
  addInstanced(unitBox, gantrySteelMat, gLegs, pitBuilding);
  addInstanced(unitBox, new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.45 }), gRoof, pitBuilding, gTeamCols);
  addInstanced(
    new THREE.PlaneGeometry(1, 1),
    new THREE.MeshBasicMaterial({ map: createTelemetryScreenTexture(), toneMapped: false }),
    gScreens,
    pitBuilding
  );

  pitBuilding.updateMatrix();
  for (let lz = -80; lz <= 80; lz += 40) {
    const c = new THREE.Vector3(0, 0, lz).applyMatrix4(pitBuilding.matrix);
    occupied.push({ x: c.x, z: c.z, r: 24 });
  }

  // FIA digital marshal light panels: one facing the drivers at every real corner, more at regular posts in between
  const ledHousings: THREE.Matrix4[] = [];
  const ledFaces: THREE.Matrix4[] = [];
  const ledYellow: THREE.Matrix4[] = [];
  const ledWhite: THREE.Matrix4[] = [];
  const ledNodes: number[] = [];
  const placeLedPanel = (i: number, side: 1 | -1): boolean => {
    const nd = nodes[i];
    if (nd.isTunnel || nd.isBridge) return false;
    if (nd.isMonzaEscapeZone) return false; // Keep Monza T1/Roggia escape zones wide open!
    if (ledNodes.some((k) => Math.min(Math.abs(k - i), n - Math.abs(k - i)) < 14)) return false;
    const barrier = side === 1 ? nd.rightBarrierDist : nd.leftBarrierDist;
    const onVerge = barrier > hw + 6.2;
    if (!onVerge && isSuzukaTrack) return false; // no room at the crossover
    // Without a verge (Monaco) the panel looks over the top of the barrier instead
    const p = nd.pos.clone().addScaledVector(nd.right, side * (onVerge ? hw + 4.6 : barrier + 1.1));
    if (!onVerge && !clearOfTrack(p.x, p.z, 0.4)) return false;
    const h = onVerge ? 2.35 : 3.3;
    const base = composeMatrix(p.x, p.y, p.z, 0, Math.atan2(-nd.tangent.x, -nd.tangent.z), 0);
    const part = (x: number, y: number, z: number, sx: number, sy: number, sz: number): THREE.Matrix4 =>
      base.clone().multiply(composeMatrix(x, y, z, 0, 0, 0, sx, sy, sz));
    ledHousings.push(
      part(0, h, 0, 2.0, 1.3, 0.16),
      part(0, h + 0.7, 0.1, 2.1, 0.08, 0.36), // sun hood
      part(0, h / 2 - 0.75, -0.04, 0.14, h + 0.2, 0.14)
    );
    ledFaces.push(part(0, h, 0.09, 1.36, 1.1, 1));
    ledYellow.push(part(-0.83, h, 0.09, 0.2, 1.1, 1));
    ledWhite.push(part(0.83, h, 0.09, 0.2, 1.1, 1));
    ledNodes.push(i);
    return true;
  };
  for (const z of brakeZones) {
    if (z.speedDrop < 6) continue;
    const outside: 1 | -1 = nodes[z.apex].curvature > 0 ? -1 : 1;
    // Past the apex on the outside, straight ahead of a braking driver; walk back up the road if that spot is taken
    for (let back = -1; back <= 12; back += 2) if (placeLedPanel((z.apex - back + n) % n, outside)) break;
  }
  for (let i = 0; i < n; i += 48) placeLedPanel(i, nodes[i].curvature >= 0 ? -1 : 1);
  addInstanced(unitBox, new THREE.MeshStandardMaterial({ color: 0x0c0e12, metalness: 0.5, roughness: 0.32 }), ledHousings);
  const ledTex = createLedMatrixTexture();
  const ledMatrixMat = (): THREE.MeshBasicMaterial => new THREE.MeshBasicMaterial({ map: ledTex, toneMapped: false, fog: false });
  const ledGreenMat = ledMatrixMat();
  const ledYellowMat = ledMatrixMat();
  const ledWhiteMat = ledMatrixMat();
  const ledPlane = new THREE.PlaneGeometry(1, 1);
  const ledStripPlane = new THREE.PlaneGeometry(1, 1);
  const stripUv = ledStripPlane.attributes.uv as THREE.BufferAttribute;
  for (let k = 0; k < stripUv.count; k++) stripUv.setX(k, stripUv.getX(k) * 0.125); // two LED columns
  addInstanced(ledPlane, ledGreenMat, ledFaces);
  addInstanced(ledStripPlane, ledYellowMat, ledYellow);
  addInstanced(ledStripPlane, ledWhiteMat, ledWhite);
  lightUpdaters.push((_level, time) => {
    const wave = Math.sin(time * 4.2);
    ledGreenMat.color.setRGB(0.02, 1.0, 0.32).multiplyScalar(0.93 + 0.07 * Math.sin(time * 1.7));
    ledYellowMat.color.setRGB(1.0, 0.72, 0.02).multiplyScalar(0.16 + 0.84 * Math.max(0, wave) ** 0.6);
    ledWhiteMat.color.setRGB(0.95, 0.97, 1.0).multiplyScalar(0.16 + 0.84 * Math.max(0, -wave) ** 0.6);
  });

  const drsLineMat = new THREE.MeshBasicMaterial({
    color: 0x16e065,
    polygonOffset: true,
    polygonOffsetFactor: -5,
    polygonOffsetUnits: -5,
  });
  for (const dz of circuit.def.drsZones) {
    const dIdx = Math.floor(dz.startProgress * n) % n;
    const dnd = nodes[dIdx];
    const line = new THREE.Mesh(new THREE.PlaneGeometry(hw * 1.9, 0.75), drsLineMat);
    line.position.copy(dnd.pos).add(new THREE.Vector3(0, 0.055, 0));
    line.quaternion.setFromRotationMatrix(onRoad(dnd));
    line.renderOrder = 5;
    group.add(line);
  }

  // --- 9. Detailed Tiered Spectator Grandstands ---
  const crowdTex = createCrowdTexture();
  crowdTex.repeat.set(3, 1);
  const crowdMat = new THREE.MeshStandardMaterial({ map: crowdTex, roughness: 0.85 });
  const standShellMat = new THREE.MeshStandardMaterial({ color: 0x222833, roughness: 0.7 });
  const canopyMat = new THREE.MeshStandardMaterial({ color: 0xedf2f7, roughness: 0.45 });

  const isMonzaTrack = circuit.def.id === 'monza';
  const isSpaTrack = circuit.def.id === 'spa';
  const steelMat = new THREE.MeshStandardMaterial({ color: 0x8b95a3, metalness: 0.7, roughness: 0.35 });
  const fasciaMat = new THREE.MeshStandardMaterial({ map: createTricoloreTexture(), roughness: 0.5 });
  const columnMats: THREE.Matrix4[] = [];
  const trussMats: THREE.Matrix4[] = [];
  const upperDeckMats: THREE.Matrix4[] = [];
  const fasciaMats: THREE.Matrix4[] = [];
  const upperWallMats: THREE.Matrix4[] = [];
  // Monza: taller two-tier Italian stands; RBR keeps the single-tier footprint
  const tierH = isMonzaTrack ? 6.6 : 0;
  const tierBack = isMonzaTrack ? 3.8 : 0;

  const standFracs = isSilverstoneTrack || isSuzukaTrack
    ? [] // Silverstone's and Suzuka's stands are fully instanced (sections 9i / 9m)
    : isMonacoTrack ? [0.02, 0.045, 0.07] : [0.025, 0.07, 0.125, 0.68, 0.915];
  for (let s = 0; s < standFracs.length; s++) {
    const sIdx = Math.floor(standFracs[s] * n) % n;
    const nd = nodes[sIdx];
    const side: 1 | -1 = s < 3 ? (pitSide === 1 ? -1 : 1) : s % 2 === 0 ? 1 : -1;
    const barrierDist = side === 1 ? nd.rightBarrierDist : nd.leftBarrierDist;
    const standPos = nd.pos.clone().addScaledVector(nd.right, side * (barrierDist + 11));
    const check = circuit.samplePoint(standPos.x, standPos.z);
    if (Math.abs(check.lateralOffset) < barrierDist + 4) continue;

    const stand = new THREE.Group();
    stand.position.copy(standPos);
    stand.rotation.y = Math.atan2(-nd.tangent.x, -nd.tangent.z);

    const deck = new THREE.Mesh(new THREE.PlaneGeometry(60, 13.5), crowdMat);
    deck.position.set(0, 5.4, 0);
    deck.rotation.order = 'YXZ';
    deck.rotation.y = side === 1 ? -Math.PI / 2 : Math.PI / 2;
    deck.rotation.x = -0.56;

    const backWall = new THREE.Mesh(new THREE.BoxGeometry(2.2, 10.6, 61), standShellMat);
    backWall.position.set(side * 5.3, 5.3, 0);

    const canopyW = 15.5 + tierBack;
    const canopyY = 11.6 + tierH;
    const canopy = new THREE.Mesh(new THREE.BoxGeometry(canopyW, 0.55, 62), canopyMat);
    canopy.position.set(side * (-0.8 + tierBack / 2), canopyY, 0);
    canopy.rotation.z = side * 0.08;

    const accentTrim = new THREE.Mesh(
      new THREE.BoxGeometry(0.4, 0.85, 62),
      new THREE.MeshStandardMaterial({ color: 0xe10600 })
    );
    accentTrim.position.set(side * -8.3, 11.1 + tierH, 0);

    stand.add(deck, backWall, canopy, accentTrim);
    stand.updateMatrix();

    if (isMonzaTrack) {
      // Upper tier deck, tricolore mid-fascia and a taller rear wall (instanced across stands)
      tmpObj.position.set(side * 6.4, 14.3, 0);
      tmpObj.rotation.copy(deck.rotation);
      tmpObj.scale.set(1, 1, 1);
      tmpObj.updateMatrix();
      upperDeckMats.push(stand.matrix.clone().multiply(tmpObj.matrix));
      tmpObj.rotation.order = 'XYZ';
      fasciaMats.push(stand.matrix.clone().multiply(composeMatrix(side * 4.0, 10.9, 0, 0, 0, 0, 1.4, 0.9, 61)));
      upperWallMats.push(stand.matrix.clone().multiply(composeMatrix(side * (5.3 + tierBack), 8.7, 0, 0, 0, 0, 2.2, 17.4, 61)));
    }

    // Steel roof trusses (rib + two diagonals + king post per bay, top chord) and slender front columns
    const canopyM = composeMatrix(side * (-0.8 + tierBack / 2), canopyY, 0, 0, 0, side * 0.08);
    const rise = 1.5;
    const half = canopyW / 2;
    const diagLen = Math.hypot(half, rise);
    const diagAng = Math.atan2(rise, half);
    const toWorld = (local: THREE.Matrix4) => stand.matrix.clone().multiply(canopyM).multiply(local);
    for (let bz = -27; bz <= 27; bz += 9) {
      trussMats.push(toWorld(composeMatrix(0, 0.4, bz, 0, 0, 0, canopyW, 0.22, 0.22)));
      trussMats.push(toWorld(composeMatrix(-half / 2, 0.4 + rise / 2, bz, 0, 0, diagAng, diagLen, 0.2, 0.2)));
      trussMats.push(toWorld(composeMatrix(half / 2, 0.4 + rise / 2, bz, 0, 0, -diagAng, diagLen, 0.2, 0.2)));
      trussMats.push(toWorld(composeMatrix(0, 0.4 + rise / 2, bz, 0, 0, Math.PI / 2, rise, 0.2, 0.2)));
      const colH = canopyY - 0.75 + 2;
      columnMats.push(
        stand.matrix.clone().multiply(composeMatrix(side * -7.6, colH / 2 - 2, bz, 0, 0, 0, 1, colH, 1))
      );
    }
    trussMats.push(toWorld(composeMatrix(0, 0.4 + rise, 0, 0, Math.PI / 2, 0, 62, 0.24, 0.24)));

    occupied.push({ x: standPos.x, z: standPos.z, r: 34 });
    group.add(stand);
  }
  addInstanced(unitBox, steelMat, trussMats);
  addInstanced(new THREE.PlaneGeometry(60, 7.5), crowdMat, upperDeckMats);
  addInstanced(unitBox, fasciaMat, fasciaMats);
  addInstanced(unitBox, standShellMat, upperWallMats);
  addInstanced(new THREE.CylinderGeometry(0.2, 0.26, 1, 8), steelMat, columnMats);

  if (isSpaTrack) {
    // --- 9b. Towering covered Eau Rouge / Raidillon hillside grandstand (terraced segments stepping up the climb) ---
    const segLen = 36;
    const tiers = 10;
    const tierStep = 2.6;
    const tierRise = 1.64;
    const deckDepth = Math.hypot(tiers * tierStep, tiers * tierRise);
    const standTop = tiers * tierRise;
    const erDeckGeo = new THREE.PlaneGeometry(segLen, deckDepth);
    const erBannerTex = createBridgeBannerTexture('EAU ROUGE · RAIDILLON');
    erBannerTex.wrapS = THREE.RepeatWrapping;
    erBannerTex.repeat.set(0.5, 1);
    const erBannerMat = new THREE.MeshStandardMaterial({ map: erBannerTex, roughness: 0.4 });
    const erTierMats: THREE.Matrix4[] = [];
    const erRoofMats: THREE.Matrix4[] = [];
    const erColMats: THREE.Matrix4[] = [];
    const erStart = Math.floor(0.125 * n);
    for (let k = 0; k < 5; k++) {
      const nd = nodes[(erStart + k * 5) % n];
      const lat = nd.rightBarrierDist + 14;
      const sp = nd.pos.clone().addScaledVector(nd.right, lat);
      if (!clearOfTrack(sp.x, sp.z, 10) || !isFree(sp.x, sp.z, 12)) continue;
      const seg = new THREE.Group();
      seg.position.set(sp.x, terrainHeightAt(sp.x, sp.z) - 0.4, sp.z);
      seg.rotation.y = Math.atan2(-nd.tangent.x, -nd.tangent.z);
      seg.updateMatrix();
      const toSeg = (m: THREE.Matrix4) => seg.matrix.clone().multiply(m);
      for (let t = 0; t < tiers; t++) {
        const h = (t + 1) * tierRise + 4;
        erTierMats.push(toSeg(composeMatrix(t * tierStep, h / 2 - 4, 0, 0, 0, 0, tierStep, h, segLen)));
      }
      const deck = new THREE.Mesh(erDeckGeo, crowdMat);
      deck.rotation.order = 'YXZ';
      deck.rotation.set(-Math.atan2(tierRise, tierStep), -Math.PI / 2, 0);
      deck.position.set((tiers * tierStep) / 2 - 1.3, standTop / 2 + 0.35, 0);
      // Rear wall + cantilevered roof canopy + banner fascia facing the track
      erTierMats.push(toSeg(composeMatrix(tiers * tierStep + 1, (standTop + 10) / 2 - 2, 0, 0, 0, 0, 2, standTop + 12, segLen)));
      erRoofMats.push(toSeg(composeMatrix(tiers * tierStep / 2, standTop + 9.6, 0, 0, 0, 0.05, tiers * tierStep + 8, 0.7, segLen + 0.4)));
      for (const cz of [-segLen / 2 + 2, 0, segLen / 2 - 2]) {
        erColMats.push(toSeg(composeMatrix(tiers * tierStep - 0.5, standTop / 2 + 4.5, cz, 0, 0, 0, 1, standTop + 9, 1)));
      }
      const fascia = new THREE.Mesh(new THREE.BoxGeometry(0.4, 2.6, segLen), [
        standShellMat, erBannerMat, standShellMat, standShellMat, standShellMat, standShellMat,
      ]);
      fascia.position.set(-4.0, standTop + 8.6, 0);
      seg.add(deck, fascia);
      group.add(seg);
      occupied.push({ x: sp.x, z: sp.z, r: 24 });
      const back = new THREE.Vector3(tiers * tierStep, 0, 0).applyMatrix4(seg.matrix);
      occupied.push({ x: back.x, z: back.z, r: 20 });
    }
    addInstanced(unitBox, standShellMat, erTierMats);
    addInstanced(unitBox, canopyMat, erRoofMats);
    addInstanced(new THREE.CylinderGeometry(0.35, 0.45, 1, 8), steelMat, erColMats);

    // --- 9c. Spa endurance pit complex: glazed paddock-club upper level, race-control tower & banner ---
    const spaGlassMat = new THREE.MeshStandardMaterial({ color: 0x1d3550, metalness: 0.6, roughness: 0.15 });
    const spaBannerTex = createBridgeBannerTexture('SPA-FRANCORCHAMPS');
    spaBannerTex.wrapS = THREE.RepeatWrapping;
    spaBannerTex.repeat.set(4, 1);
    const spaBannerMat = new THREE.MeshStandardMaterial({ map: spaBannerTex, roughness: 0.4 });
    const clubLevel = new THREE.Mesh(new THREE.BoxGeometry(12, 5, 175), [
      spaGlassMat, pitSideMat, pitSideMat, pitSideMat, pitSideMat, pitSideMat,
    ]);
    clubLevel.position.set(-1, 13.7, 0);
    const clubRoof = new THREE.Mesh(new THREE.BoxGeometry(20, 0.8, 182), canopyMat);
    clubRoof.position.set(1, 16.6, 0);
    const clubBanner = new THREE.Mesh(new THREE.BoxGeometry(0.4, 2.2, 170), [
      spaBannerMat, pitSideMat, pitSideMat, pitSideMat, pitSideMat, pitSideMat,
    ]);
    clubBanner.position.set(5.4, 17.9, 0);
    const tower = new THREE.Mesh(new THREE.BoxGeometry(9, 28, 9), pitSideMat);
    tower.position.set(-3, 14, -96);
    const towerCab = new THREE.Mesh(new THREE.BoxGeometry(11, 4, 11), spaGlassMat);
    towerCab.position.set(-3, 30, -96);
    const towerCap = new THREE.Mesh(new THREE.BoxGeometry(12, 0.8, 12), canopyMat);
    towerCap.position.set(-3, 32.4, -96);
    pitBuilding.add(clubLevel, clubRoof, clubBanner, tower, towerCab, towerCap);
  }

  if (isMonacoTrack) {
    // --- 9d. The Monaco Tunnel: arched concrete roof, solid hillside wall, open sea-side pillars, LED strips ---
    const tun = nodes.filter((nd) => nd.isTunnel);
    const springH = 4.7;
    const archRise = 1.5;
    const roofH = 7.4;
    const wallL = (nd: (typeof nodes)[number]) => -(nd.leftBarrierDist + 0.9);
    const wallR = (nd: (typeof nodes)[number]) => nd.rightBarrierDist + 0.9;
    const archH = (f: number) => springH + archRise * Math.sqrt(Math.max(0, 1 - f * f)); // f = -1..1 across
    const tunnelInnerMat = new THREE.MeshStandardMaterial({
      color: 0xc9c1b0, roughness: 0.85, emissive: 0x4a3a20, side: THREE.DoubleSide,
    });
    const tunnelOuterMat = new THREE.MeshStandardMaterial({ color: 0xb9b2a4, roughness: 0.92, side: THREE.DoubleSide });
    type Section = (nd: (typeof nodes)[number]) => Array<[number, number]>;
    /** Lofts a cross-section of [lateral, height] points (ordered left to right, so flat spans face +Y) */
    const loft = (rows: typeof nodes, section: Section, mat: THREE.Material): THREE.Mesh => {
      const pos: number[] = [];
      const idx: number[] = [];
      let cols = 0;
      rows.forEach((nd, i) => {
        const pts = section(nd);
        cols = pts.length;
        for (const [lat, h] of pts) pos.push(nd.pos.x + nd.right.x * lat, nd.pos.y + h, nd.pos.z + nd.right.z * lat);
        if (i === 0) return;
        for (let k = 0; k < cols - 1; k++) {
          const a = (i - 1) * cols + k;
          pushUpwardQuad(idx, a, a + 1, a + cols, a + cols + 1);
        }
      });
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      geo.setIndex(idx);
      geo.computeVertexNormals();
      const mesh = new THREE.Mesh(geo, mat);
      group.add(mesh);
      return mesh;
    };
    const archFracs = Array.from({ length: 13 }, (_, k) => -Math.cos((k / 12) * Math.PI));
    const latAt = (nd: (typeof nodes)[number], f: number) => wallL(nd) + ((f + 1) / 2) * (wallR(nd) - wallL(nd));
    loft(tun, (nd) => archFracs.map((f) => [latAt(nd, f), archH(f)] as [number, number]), tunnelInnerMat);
    loft(tun, (nd) => [[wallR(nd), -0.5], [wallR(nd), springH]], tunnelInnerMat);
    const roof = loft(tun, (nd) => [[wallL(nd) - 0.5, roofH], [wallR(nd) + 0.5, roofH]], tunnelOuterMat);
    roof.castShadow = true;
    loft(tun, (nd) => [[wallL(nd) - 0.5, springH - 0.3], [wallL(nd) - 0.5, roofH]], tunnelOuterMat);
    loft(tun, (nd) => [[wallR(nd) + 0.5, -4], [wallR(nd) + 0.5, roofH]], tunnelOuterMat);

    const tunnelBannerMat = new THREE.MeshStandardMaterial({
      map: createBridgeBannerTexture('TUNNEL · MONTE-CARLO'), roughness: 0.4,
    });
    for (const nd of [tun[0], tun[tun.length - 1]]) {
      // Portal face closing the gap between the arch and the roof slab, with a banner on top
      const face = new THREE.Shape();
      face.moveTo(wallL(nd) - 0.5, roofH);
      face.lineTo(wallL(nd) - 0.5, springH);
      for (const f of archFracs) face.lineTo(latAt(nd, f), archH(f));
      face.lineTo(wallR(nd) + 0.5, springH);
      face.lineTo(wallR(nd) + 0.5, roofH);
      const portal = new THREE.Group();
      portal.position.copy(nd.pos);
      portal.rotation.y = Math.atan2(-nd.tangent.x, -nd.tangent.z);
      const banner = new THREE.Mesh(new THREE.BoxGeometry(14, 1.9, 0.5), [
        pillarMat, pillarMat, pillarMat, pillarMat, tunnelBannerMat, tunnelBannerMat,
      ]);
      banner.position.y = roofH + 0.95;
      portal.add(new THREE.Mesh(new THREE.ShapeGeometry(face), tunnelOuterMat), banner);
      group.add(portal);
    }

    const tunPillars: THREE.Matrix4[] = [];
    const tunLeds: THREE.Matrix4[] = [];
    tun.forEach((nd, i) => {
      const yaw = Math.atan2(-nd.tangent.x, -nd.tangent.z);
      const at = (lat: number, h: number, sx: number, sy: number, sz: number) =>
        composeMatrix(nd.pos.x + nd.right.x * lat, nd.pos.y + h, nd.pos.z + nd.right.z * lat, 0, yaw, 0, sx, sy, sz);
      if (i % 2 === 0) {
        tunPillars.push(at(wallL(nd), springH / 2 - 1, 0.9, springH + 2, 1.1));
        tunPillars.push(at(wallR(nd), springH / 2, 0.5, springH, 0.9));
      }
      for (const f of [-0.36, 0.36]) tunLeds.push(at(latAt(nd, f), archH(f) - 0.1, 0.5, 0.12, 2.5));
    });
    addInstanced(unitBox, tunnelOuterMat, tunPillars);
    addInstanced(unitBox, new THREE.MeshBasicMaterial({ color: 0xfff0cf, toneMapped: false }), tunLeds);

    // --- 9e. Port Hercule & the Mediterranean: drifting azure water with moored multi-deck superyachts ---
    const waterTex = createWaterTexture();
    waterTex.repeat.set(terrainSize / 34, terrainSize / 34);
    const waterGeo = new THREE.PlaneGeometry(terrainSize, terrainSize);
    waterGeo.rotateX(-Math.PI / 2);
    const water = new THREE.Mesh(
      waterGeo,
      new THREE.MeshStandardMaterial({ map: waterTex, color: 0xcfeaff, roughness: 0.16, metalness: 0.3 })
    );
    water.position.set(centerX, seaY, centerZ);
    water.onBeforeRender = () => {
      const t = performance.now() * 0.001;
      waterTex.offset.set((t * 0.012) % 1, Math.sin(t * 0.35) * 0.03);
    };
    group.add(water);

    // Hull outline in plan view (+Y = bow), extruded upward
    const hullShape = new THREE.Shape();
    hullShape.moveTo(-4, -20);
    hullShape.lineTo(4, -20);
    hullShape.lineTo(4.3, 2);
    hullShape.quadraticCurveTo(3.8, 14, 0, 22);
    hullShape.quadraticCurveTo(-3.8, 14, -4.3, 2);
    hullShape.closePath();
    const hullGeo = new THREE.ExtrudeGeometry(hullShape, { depth: 1, bevelEnabled: false, curveSegments: 8 });
    hullGeo.rotateX(-Math.PI / 2);
    const yHull: THREE.Matrix4[] = [];
    const yStripe: THREE.Matrix4[] = [];
    const yTeak: THREE.Matrix4[] = [];
    const yDecks: THREE.Matrix4[] = [];
    const yGlass: THREE.Matrix4[] = [];
    for (const f of [0.725, 0.742, 0.759, 0.776, 0.828, 0.85, 0.872, 0.894, 0.91]) {
      if (yHull.length === 8) break;
      const nd = nodes[Math.floor(f * n)];
      const s = 0.85 + ((yHull.length * 37) % 5) * 0.08;
      const lat = -(nd.leftBarrierDist + 9 + 20 * s); // stern-to against the quay, bow out to sea
      const c = nd.pos.clone().addScaledVector(nd.right, lat);
      const ends = [-14 * s, 0, 14 * s].map((o) => c.clone().addScaledVector(nd.right, o));
      if (ends.some((e) => !inSea(e.x, e.z) || !clearOfTrack(e.x, e.z, 8) || !isFree(e.x, e.z, 8))) continue;
      ends.forEach((e) => occupied.push({ x: e.x, z: e.z, r: 8 }));
      const base = composeMatrix(c.x, seaY, c.z, 0, Math.atan2(nd.right.x, nd.right.z), 0, s, s, s);
      const part = (y: number, z: number, sx: number, sy: number, sz: number) =>
        base.clone().multiply(composeMatrix(0, y, z, 0, 0, 0, sx, sy, sz));
      yHull.push(part(-0.8, 0, 1, 4, 1));
      yStripe.push(part(0.25, 0, 1.015, 0.4, 1.008));
      yTeak.push(part(3.2, 0, 0.94, 0.08, 0.95));
      // Three stepped decks (local -Z = bow), each with a wrap-around dark glass band, plus radar arch and mast
      yDecks.push(part(4.4, 3, 7, 2.4, 23), part(6.8, 4.5, 6, 2.2, 16), part(8.9, 5.5, 4.8, 1.8, 9));
      yDecks.push(part(10.5, 7, 4.2, 0.3, 1.4), part(11.6, 7, 0.3, 3.4, 0.5));
      yGlass.push(part(4.6, 2.9, 7.1, 1.0, 23.1), part(7.0, 4.4, 6.1, 1.0, 16.1), part(9.1, 5.4, 4.9, 0.8, 9.1));
    }
    const yachtMat = new THREE.MeshStandardMaterial({ color: 0xfafcff, roughness: 0.22, metalness: 0.1 });
    addInstanced(hullGeo, yachtMat, yHull);
    addInstanced(hullGeo, new THREE.MeshStandardMaterial({ color: 0x14305c, roughness: 0.4 }), yStripe);
    addInstanced(hullGeo, new THREE.MeshStandardMaterial({ color: 0xb98a56, roughness: 0.8 }), yTeak);
    addInstanced(unitBox, yachtMat, yDecks);
    addInstanced(unitBox, new THREE.MeshStandardMaterial({ color: 0x0e1a28, roughness: 0.1, metalness: 0.6 }), yGlass);

    // --- 9f. Belle Epoque casino facing the hilltop plaza (outside of T4) ---
    const casNd = nodes[Math.floor(0.28 * n)];
    const casLat = -(casNd.leftBarrierDist + 20);
    const casino = new THREE.Group();
    casino.position.copy(casNd.pos).addScaledVector(casNd.right, casLat);
    casino.position.y = casNd.pos.y - 1.2;
    casino.rotation.y = Math.atan2(-casNd.tangent.x, -casNd.tangent.z);
    const creamMat = new THREE.MeshStandardMaterial({ color: 0xf0dfba, roughness: 0.8 });
    const copperMat = new THREE.MeshStandardMaterial({ color: 0x5fa08a, roughness: 0.5, metalness: 0.35 });
    const casFrontMat = new THREE.MeshStandardMaterial({ map: createCasinoTexture(), roughness: 0.75 });
    const casSignMat = new THREE.MeshStandardMaterial({ map: createBridgeBannerTexture('CASINO · MONTE-CARLO'), roughness: 0.4 });
    const addCas = (geo: THREE.BufferGeometry, mat: THREE.Material | THREE.Material[], x: number, y: number, z: number) => {
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.set(x, y, z);
      casino.add(mesh);
    };
    addCas(new THREE.BoxGeometry(22, 12, 50), creamMat, -0.5, -6, 0);
    addCas(new THREE.BoxGeometry(20, 14, 46), [casFrontMat, creamMat, creamMat, creamMat, creamMat, creamMat], 0, 7, 0);
    addCas(new THREE.BoxGeometry(21.5, 1, 47.5), creamMat, 0, 14.5, 0);
    addCas(new THREE.BoxGeometry(0.5, 2.6, 20), [casSignMat, creamMat, creamMat, creamMat, creamMat, creamMat], 10.4, 16.3, 0);
    const domeGeo = new THREE.SphereGeometry(4, 16, 8, 0, Math.PI * 2, 0, Math.PI / 2);
    for (const tz of [-15, 15]) {
      addCas(new THREE.BoxGeometry(7, 22, 7), creamMat, 7, 11, tz);
      addCas(domeGeo, copperMat, 7, 22, tz);
      addCas(new THREE.CylinderGeometry(0.1, 0.4, 5, 8), copperMat, 7, 27.5, tz);
    }
    group.add(casino);
    casino.updateMatrix();
    for (const cz of [-16, 0, 16]) {
      const c = new THREE.Vector3(0, 0, cz).applyMatrix4(casino.matrix);
      occupied.push({ x: c.x, z: c.z, r: 13 });
    }

    // --- 9g. Pastel Riviera apartment blocks terraced up the hillside (instanced, terracotta hip roofs) ---
    const pastels = [0xf6e3bd, 0xe9bd78, 0xdf9a72, 0xf0c5ae, 0xf7eab4, 0xf5f0e6, 0xd9a05b].map((c) => new THREE.Color(c));
    const aptBodies: THREE.Matrix4[] = [];
    const aptRoofs: THREE.Matrix4[] = [];
    const aptCols: THREE.Color[] = [];
    const aptRanges: Array<[number, number, 1 | -1]> = [
      [0.12, 0.485, -1], [0.12, 0.485, 1], [0.49, 0.8, 1], [0, 0.11, -1],
    ];
    for (let row = 0; row < 4; row++) {
      for (const [p0, p1, side] of aptRanges) {
        for (let i = Math.floor(p0 * n); i < p1 * n; i += 2) {
          const nd = nodes[i];
          const hash = Math.sin(i * 12.9898 + side * 78.233 + row * 37.719) * 43758.5453;
          const rnd = hash - Math.floor(hash);
          const frontage = 15 + rnd * 9;
          const depth = 12 + ((rnd * 7) % 1) * 5;
          const height = 15 + ((rnd * 13) % 1) * 17;
          const lat = side * ((side === 1 ? nd.rightBarrierDist : nd.leftBarrierDist) + 6 + depth / 2 + row * 25);
          const c = nd.pos.clone().addScaledVector(nd.right, lat);
          if (!isFree(c.x, c.z, frontage / 2)) continue;
          let clear = true;
          for (let k = 0; k < 9 && clear; k++) {
            const a = ((k % 3) - 1) * depth * 0.5;
            const b = (Math.floor(k / 3) - 1) * frontage * 0.5;
            const x = c.x + nd.right.x * a + nd.tangent.x * b;
            const z = c.z + nd.right.z * a + nd.tangent.z * b;
            clear = clearOfTrack(x, z, 4.5) && !inSea(x, z);
          }
          if (!clear) continue;
          occupied.push({ x: c.x, z: c.z, r: frontage / 2 });
          const yaw = Math.atan2(-nd.tangent.x, -nd.tangent.z);
          const gy = terrainHeightAt(c.x, c.z);
          const below = 7; // foundations sunk into the slope
          aptBodies.push(composeMatrix(c.x, gy + (height - below) / 2, c.z, 0, yaw, 0, depth, height + below, frontage));
          aptRoofs.push(composeMatrix(c.x, gy + height + 1.5, c.z, 0, yaw, 0, depth + 1.4, 3, frontage + 1.4));
          aptCols.push(pastels[Math.floor(rnd * 97) % pastels.length]);
        }
      }
    }
    const aptFacadeMat = new THREE.MeshStandardMaterial({ map: createApartmentTexture(), roughness: 0.85 });
    const aptRoofGeo = new THREE.CylinderGeometry(0.28, Math.SQRT1_2, 1, 4);
    aptRoofGeo.rotateY(Math.PI / 4);
    addInstanced(unitBox, aptFacadeMat, aptBodies, group, aptCols);
    addInstanced(aptRoofGeo, new THREE.MeshStandardMaterial({ color: 0xb65a38, roughness: 0.85, flatShading: true }), aptRoofs);
  }

  // Shared modelling helpers for the Silverstone and Suzuka venues
  const addTo = (
    parent: THREE.Object3D, geo: THREE.BufferGeometry, mat: THREE.Material | THREE.Material[],
    x: number, y: number, z: number
  ): THREE.Mesh => {
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(x, y, z);
    parent.add(mesh);
    return mesh;
  };
  /** Banner texture repeated along a long fascia */
  const bannerMat = (label: string, repeat: number): THREE.MeshStandardMaterial => {
    const tex = createBridgeBannerTexture(label);
    tex.wrapS = THREE.RepeatWrapping;
    tex.repeat.x = repeat;
    return new THREE.MeshStandardMaterial({ map: tex, roughness: 0.4 });
  };
  /** Box with separate artwork on its +X face: two draw calls instead of the six a multi-material box costs */
  const addFronted = (
    parent: THREE.Object3D, sx: number, sy: number, sz: number,
    front: THREE.Material, rest: THREE.Material, x: number, y: number, z: number
  ): void => {
    addTo(parent, new THREE.BoxGeometry(sx, sy, sz), rest, x, y, z);
    addTo(parent, new THREE.PlaneGeometry(sz, sy), front, x + sx / 2 + 0.04, y, z).rotation.y = Math.PI / 2;
  };
  /** Group on the terrain beside the track, local +X facing it; returns null when the spot is not clear */
  const placeBeside = (p: number, side: 1 | -1, beyond: number, radius: number): THREE.Group | null => {
    const nd = nodes[Math.floor(p * n) % n];
    const lat = side * ((side === 1 ? nd.rightBarrierDist : nd.leftBarrierDist) + beyond);
    const c = nd.pos.clone().addScaledVector(nd.right, lat);
    if (!clearOfTrack(c.x, c.z, radius * 0.5) || !isFree(c.x, c.z, radius * 0.6)) return null;
    const g = new THREE.Group();
    g.position.set(c.x, terrainHeightAt(c.x, c.z), c.z);
    g.rotation.y = Math.atan2(-nd.tangent.x, -nd.tangent.z) + (side === 1 ? Math.PI : 0);
    g.updateMatrix();
    occupied.push({ x: c.x, z: c.z, r: radius });
    group.add(g);
    return g;
  };
  /** Instanced grandstands with upswept canopies (local frame: +X away from the track), `bandHex` colouring the trim */
  const buildInstancedStands = (stands: StandDef[], bandHex: number[]): void => {
    const standW = 44;
    const rake = 0.6;
    const sDecks: THREE.Matrix4[] = [];
    const sDeckCols: THREE.Color[] = [];
    const sWalls: THREE.Matrix4[] = [];
    const sEnds: THREE.Matrix4[] = [];
    const sCanopies: THREE.Matrix4[] = [];
    const sBands: THREE.Matrix4[] = [];
    const sBandCols: THREE.Color[] = [];
    const sStruts: THREE.Matrix4[] = [];
    const crowdTints = [0xffffff, 0xffe9e0, 0xe2ecff, 0xfff6da].map((c) => new THREE.Color(c));
    const bandCols = bandHex.map((c) => new THREE.Color(c));
    for (const [label, startP, side, blocks, scale = 1] of stands) {
      const standPoint = (i: number): THREE.Vector3 => {
        const nd = nodes[i % n];
        return nd.pos.clone().addScaledVector(nd.right, side * ((side === 1 ? nd.rightBarrierDist : nd.leftBarrierDist) + 14 * scale));
      };
      let placed = 0;
      let prev: THREE.Vector3 | null = null;
      for (let i = Math.floor(startP * n); placed < blocks && i < startP * n + 80; i++) {
        const c = standPoint(i);
        if (prev && Math.hypot(c.x - prev.x, c.z - prev.z) < standW + 1.5) continue;
        const nd = nodes[i % n];
        const yaw = Math.atan2(-nd.tangent.x, -nd.tangent.z) + (side === 1 ? 0 : Math.PI);
        const base = composeMatrix(c.x, nd.pos.y, c.z, 0, yaw, 0, scale, scale, 1);
        const footprint = [[-8, -22], [-8, 0], [-8, 22], [9, -22], [9, 0], [9, 22]].map(([x, z]) =>
          new THREE.Vector3(x, 0, z).applyMatrix4(base)
        );
        if (!footprint.every((q) => clearOfTrack(q.x, q.z, 3) && occupied.every((o) => Math.hypot(o.x - q.x, o.z - q.z) > o.r * 0.8))) continue;
        prev = c;
        const part = (m: THREE.Matrix4) => base.clone().multiply(m);

        tmpObj.position.set(0, 6.6, 0);
        tmpObj.rotation.set(-rake, -Math.PI / 2, 0, 'YXZ');
        tmpObj.scale.set(1, 1, 1);
        tmpObj.updateMatrix();
        tmpObj.rotation.order = 'XYZ';
        sDecks.push(part(tmpObj.matrix));
        sDeckCols.push(crowdTints[sDecks.length % crowdTints.length]);
        sWalls.push(part(composeMatrix(-7.2, -1, 0, 0, 0, 0, 0.5, 6.4, standW)));
        sWalls.push(part(composeMatrix(7.5, 6, 0, 0, 0, 0, 0.8, 20, standW)));
        if (isSuzukaTrack) sWalls.push(part(composeMatrix(0.2, -6, 0, 0, 0, 0, 14.6, 6, standW))); // footing down the hillside
        for (const ez of [-standW / 2, standW / 2 - 0.3]) sEnds.push(part(composeMatrix(0, 0, ez, 0, 0, 0)));
        sCanopies.push(part(composeMatrix(-0.6, 17.6, 0, 0, 0, -0.2, 20, 0.45, standW + 0.6)));
        // Coloured bands: canopy lip, mid-stand gangway and front parapet
        const col = bandCols[placed % 3];
        sBands.push(part(composeMatrix(-10.5, 19.5, 0, 0, 0, 0, 0.35, 1.1, standW + 0.6)));
        sBands.push(part(composeMatrix(-0.3, 6.9, 0, 0, 0, 0, 0.5, 1.0, standW)));
        sBands.push(part(composeMatrix(-7.5, 1.7, 0, 0, 0, 0, 0.2, 1.2, standW)));
        sBandCols.push(col, col, col);
        for (let z = -20; z <= 20; z += 10) {
          sStruts.push(part(composeMatrix(2.2, 14.1, z, 0, 0, 1.0, 0.35, 11.6, 0.35)));
        }
        occupied.push({ x: c.x, z: c.z, r: 24 * Math.sqrt(scale) });
        if (placed === Math.floor(blocks / 2)) {
          const sign = new THREE.Mesh(new THREE.PlaneGeometry(14, 2.6), bannerMat(label, 1));
          sign.applyMatrix4(part(composeMatrix(-10.4, 21.4, 0, 0, -Math.PI / 2, 0)));
          group.add(sign);
          sWalls.push(part(composeMatrix(-10.2, 21.4, 0, 0, 0, 0, 0.3, 2.6, 14)));
        }
        placed++;
      }
    }
    const standEndShape = new THREE.Shape();
    standEndShape.moveTo(-7.2, -4);
    standEndShape.lineTo(7.5, -4);
    standEndShape.lineTo(7.5, 11.8);
    standEndShape.lineTo(-7.2, 1.9);
    standEndShape.closePath();
    addInstanced(new THREE.PlaneGeometry(standW, 17), crowdMat, sDecks, group, sDeckCols);
    addInstanced(unitBox, standShellMat, sWalls);
    addInstanced(new THREE.ExtrudeGeometry(standEndShape, { depth: 0.3, bevelEnabled: false }), standShellMat, sEnds);
    addInstanced(unitBox, canopyMat, sCanopies);
    addInstanced(unitBox, new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.5 }), sBands, group, sBandCols);
    addInstanced(unitBox, steelMat, sStruts);
  };

  if (isSilverstoneTrack) {
    const whiteMat = new THREE.MeshStandardMaterial({ color: 0xf1f4f8, roughness: 0.38, metalness: 0.12 });
    const darkGlassMat = new THREE.MeshStandardMaterial({ color: 0x1d3550, metalness: 0.6, roughness: 0.15 });
    // --- 9h. The Silverstone Wing: garages, raked glass curtain wall and soaring angular roof blades (pit-local frame) ---
    const wingLen = 324;
    const garageTex = createPitBuildingTexture();
    garageTex.repeat.set(5, 0.54); // lower part of the artwork: just the garage doors
    addFronted(pitBuilding, 30, 8.2, wingLen, new THREE.MeshStandardMaterial({ map: garageTex, roughness: 0.5 }), pitSideMat, -8, 2.1, 0);
    const wingGlassTex = createWingGlassTexture();
    wingGlassTex.repeat.x = 16;
    const curtainMat = new THREE.MeshStandardMaterial({
      map: wingGlassTex, roughness: 0.16, metalness: 0.1, emissive: 0xffffff, emissiveMap: wingGlassTex, emissiveIntensity: 0.22,
    });
    addFronted(pitBuilding, 27, 9, wingLen - 6, curtainMat, darkGlassMat, -8, 11.4, 0);
    addFronted(pitBuilding, 3.4, 1.0, wingLen + 2, bannerMat('THE SILVERSTONE WING', 20), whiteMat, 7.2, 6.6, 0);

    // Roof blades: [z0, z1, front height at z0, front height at z1]; each slopes down toward the paddock
    const roofPos: number[] = [];
    const blades: Array<[number, number, number, number]> = [[-176, -52, 25.5, 17.2], [-62, 58, 17.4, 20.4], [48, 178, 18.2, 27]];
    for (const [z0, z1, h0, h1] of blades) {
      const thick = 1.1;
      // Plan view tapers: the trackside edge overruns the back edge for the pointed wing-tip silhouette
      const top = [[12.5, h0, z0], [12.5, h1, z1], [-25, h1 * 0.35 + 10.4, z1 - 12], [-25, h0 * 0.35 + 10.4, z0 + 12]];
      const bottom = top.map(([x, y, z]) => [x, y - thick, z]);
      const quad = (a: number[], b: number[], c: number[], d: number[]) => roofPos.push(...a, ...b, ...c, ...a, ...c, ...d);
      quad(top[1], top[0], top[3], top[2]);
      quad(bottom[0], bottom[1], bottom[2], bottom[3]);
      for (let k = 0; k < 4; k++) {
        const m = (k + 1) % 4;
        quad(top[k], top[m], bottom[m], bottom[k]);
      }
    }
    const wingRoofGeo = new THREE.BufferGeometry();
    wingRoofGeo.setAttribute('position', new THREE.Float32BufferAttribute(roofPos, 3));
    wingRoofGeo.computeVertexNormals();
    addTo(
      pitBuilding,
      wingRoofGeo,
      new THREE.MeshStandardMaterial({ color: 0xe9eef4, roughness: 0.3, metalness: 0.3, side: THREE.DoubleSide }),
      0, 0, 0
    );
    const roofFrontAt = (z: number): number => {
      const [z0, z1, h0, h1] = blades.find((b) => z <= b[1] - 5) ?? blades[2];
      return h0 + ((h1 - h0) * (z - z0)) / (z1 - z0);
    };
    // Raking white struts carrying the overhang, and parked team trucks in the paddock behind
    const wingStruts: THREE.Matrix4[] = [];
    for (let z = -150; z <= 150; z += 15) {
      const y1 = roofFrontAt(z) - 1.2;
      const rise = y1 - 7;
      wingStruts.push(composeMatrix(9.2, 7 + rise / 2, z, 0, 0, -Math.atan2(4.4, rise), 0.36, Math.hypot(4.4, rise), 0.5));
    }
    addInstanced(unitBox, whiteMat, wingStruts, pitBuilding);
    const trucks: THREE.Matrix4[] = [];
    const truckCols: THREE.Color[] = [];
    for (let k = 0; k < 20; k++) {
      trucks.push(composeMatrix(-36, 0.4, -143 + k * 15, 0, 0, 0, 14, 4.2, 3));
      truckCols.push(new THREE.Color(teamPalette[Math.floor(k / 2) % teamPalette.length]));
    }
    addInstanced(unitBox, new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.4 }), trucks, pitBuilding, truckCols);

    // Race control tower closing off the Club end (pit-local -Z, because the pit group is turned to face the track)
    const towerZ = -wingLen / 2 - 9;
    addTo(pitBuilding, new THREE.BoxGeometry(10, 30, 10), whiteMat, -2, 12.5, towerZ);
    addTo(pitBuilding, new THREE.BoxGeometry(14, 4.4, 14), darkGlassMat, -1, 29.4, towerZ);
    const towerCap = addTo(pitBuilding, new THREE.BoxGeometry(17, 0.8, 16), whiteMat, -0.5, 32.4, towerZ);
    towerCap.rotation.z = 0.1;
    addFronted(pitBuilding, 0.3, 3.2, 9.4, bannerMat('RACE CONTROL', 1), whiteMat, 3.2, 23.6, towerZ);
    addTo(pitBuilding, new THREE.CylinderGeometry(0.08, 0.2, 9, 6), steelMat, -3, 37, towerZ);
    pitBuilding.updateMatrix();
    for (let lz = -180; lz <= 170; lz += 25) {
      const c = new THREE.Vector3(-16, 0, lz).applyMatrix4(pitBuilding.matrix);
      occupied.push({ x: c.x, z: c.z, r: 30 });
    }

    // --- 9i. Grandstands in red, white and blue ---
    buildInstancedStands(
      [
        ['HAMILTON STRAIGHT', 0.012, -1, 6],
        ['ABBEY', 0.08, -1, 4],
        ['VILLAGE', 0.16, -1, 3],
        ['BROOKLANDS', 0.326, 1, 2],
        ['LUFFIELD', 0.378, -1, 4],
        ['WOODCOTE', 0.43, -1, 4],
        ['COPSE', 0.526, -1, 5],
        ['BECKETTS', 0.688, -1, 4],
        ['STOWE', 0.858, -1, 5],
        ['CLUB', 0.96, -1, 4],
      ],
      [0xc8102e, 0xf4f6fa, 0x1c3f94]
    );

    // --- 9j. BRDC Clubhouse overlooking Woodcote from the infield: stacked glazed terraces under a floating roof ---
    const club = placeBeside(0.444, 1, 30, 32);
    if (club) {
      addTo(club, new THREE.BoxGeometry(22, 5.5, 46), whiteMat, 0, 2.2, 0);
      addTo(club, new THREE.BoxGeometry(18, 4.2, 42), darkGlassMat, -1, 7, 0);
      addTo(club, new THREE.BoxGeometry(27, 0.6, 50), whiteMat, 1, 9.4, 0);
      addTo(club, new THREE.BoxGeometry(11, 3.4, 22), darkGlassMat, -3, 11.2, -6);
      addTo(club, new THREE.BoxGeometry(17, 0.5, 27), whiteMat, -2, 13.2, -6).rotation.z = 0.06;
      addFronted(club, 0.3, 2, 14, bannerMat('BRDC CLUBHOUSE', 1), whiteMat, 11.3, 3.2, 0);
      const rails: THREE.Matrix4[] = [composeMatrix(10.8, 6.1, 0, 0, 0, 0, 0.08, 0.08, 45)];
      for (let z = -22.5; z <= 22.5; z += 2.5) rails.push(composeMatrix(10.8, 5.5, z, 0, 0, 0, 0.07, 1.2, 0.07));
      for (const z of [-22, -11, 0, 11, 22]) rails.push(composeMatrix(10.4, 7.2, z, 0, 0, 0, 0.3, 4.4, 0.3));
      addInstanced(unitBox, steelMat, rails, club);
    }

    // Historic National Pits: the long, low former pit row on the old start straight
    const oldPits = placeBeside(0.487, 1, 13, 40);
    if (oldPits) {
      const oldPitTex = createPitBuildingTexture();
      oldPitTex.repeat.set(2, 0.54);
      addFronted(oldPits, 11, 7, 96, new THREE.MeshStandardMaterial({ map: oldPitTex, roughness: 0.6 }), whiteMat, 0, 2.8, 0);
      addTo(oldPits, new THREE.BoxGeometry(14, 0.5, 98), whiteMat, 1, 6.6, 0);
    }

    // --- 9k. RAF Silverstone heritage: arched wartime hangars, the watch office and the old runways ---
    const hangarProfile = new THREE.Shape();
    hangarProfile.moveTo(-18, -3);
    hangarProfile.lineTo(18, -3);
    hangarProfile.lineTo(18, 4.5);
    hangarProfile.quadraticCurveTo(13, 13.5, 0, 13.5);
    hangarProfile.quadraticCurveTo(-13, 13.5, -18, 4.5);
    hangarProfile.closePath();
    const hangarGeo = new THREE.ExtrudeGeometry(hangarProfile, { depth: 52, bevelEnabled: false, curveSegments: 8 });
    hangarGeo.translate(0, 0, -26);
    hangarGeo.rotateY(Math.PI / 2); // doors face local +X (the track)
    const hangarMats: THREE.Matrix4[] = [];
    const hangarDoors: THREE.Matrix4[] = [];
    for (const [p, side, beyond] of [
      [0.752, -1, 78], [0.764, -1, 78], [0.776, -1, 78], [0.806, -1, 92], [0.268, 1, 84], [0.282, 1, 84],
    ] as const) {
      const h = placeBeside(p, side, beyond, 34);
      if (!h) continue;
      hangarMats.push(h.matrix.clone());
      for (let k = -2; k <= 2; k++) {
        hangarDoors.push(h.matrix.clone().multiply(composeMatrix(26.1 + (k % 2 === 0 ? 0.25 : 0), 3.6, k * 5.6, 0, 0, 0, 0.3, 9.4, 5.4)));
      }
      group.remove(h); // only its transform is needed
    }
    addInstanced(hangarGeo, new THREE.MeshStandardMaterial({ color: 0x5f6b5a, roughness: 0.85, metalness: 0.15 }), hangarMats);
    addInstanced(unitBox, new THREE.MeshStandardMaterial({ color: 0x3f4a42, roughness: 0.8 }), hangarDoors);

    const watch = placeBeside(0.791, -1, 62, 16);
    if (watch) {
      const renderMat = new THREE.MeshStandardMaterial({ color: 0xd9d6c8, roughness: 0.9 });
      const watchParts: Array<[THREE.Material, number, number, number, number, number, number]> = [
        [renderMat, 0, 3, 0, 11, 9, 13], // two-storey block
        [darkGlassMat, 0.1, 5.4, 0, 11.1, 1.6, 11], // first-floor window band
        [renderMat, 1, 7.6, 0, 14, 0.3, 16], // balcony
        [darkGlassMat, 0, 9.4, 0, 6, 3.2, 7], // glazed visual control room
        [renderMat, 0, 11.2, 0, 7.4, 0.4, 8.4],
      ];
      for (const [mat, x, y, z, sx, sy, sz] of watchParts) addTo(watch, unitBox, mat, x, y, z).scale.set(sx, sy, sz);
      addTo(watch, new THREE.CylinderGeometry(0.06, 0.12, 9, 6), steelMat, 9, 4, 9);
      const sock = addTo(
        watch,
        new THREE.CylinderGeometry(0.5, 0.2, 3.2, 8, 1, true),
        new THREE.MeshStandardMaterial({ color: 0xff6a13, roughness: 0.8, side: THREE.DoubleSide }),
        9, 8.2, 10.6
      );
      sock.rotation.x = -Math.PI / 2 + 0.2;
    }

    // Remnants of the crossed wartime runways on the infield, draped over the actual terrain triangles
    const runPos: number[] = [];
    const runUv: number[] = [];
    const runIdx: number[] = [];
    const runways: Array<[number, number, number, number, number]> = [[130, 40, 470, -660, 40], [520, -90, 110, -560, 34]];
    runways.forEach(([x0, z0, x1, z1, width], layer) => {
      const len = Math.hypot(x1 - x0, z1 - z0);
      const dx = (x1 - x0) / len;
      const dz = (z1 - z0) / len;
      const cols = 8;
      const step = 5;
      for (let d = 0; d + step <= len; d += step) {
        for (let k = 0; k < cols; k++) {
          const corners = [[d, k], [d, k + 1], [d + step, k], [d + step, k + 1]].map(([along, col]) => {
            const lat = (col / cols - 0.5) * width;
            return [x0 + dx * along - dz * lat, z0 + dz * along + dx * lat, along, lat];
          });
          if (!corners.every(([x, z]) => clearOfTrack(x, z, 22) && isFree(x, z, 2))) continue;
          const v = runPos.length / 3;
          for (const [x, z, along, lat] of corners) {
            runPos.push(x, groundY(x, z) + 0.5 + layer * 0.08, z);
            runUv.push(lat / 14, along / 14);
          }
          pushUpwardQuad(runIdx, v, v + 1, v + 2, v + 3);
        }
      }
    });
    // Registered only now, so the two runways can cross while trees and hedges stay off them
    for (const [x0, z0, x1, z1, width] of runways) {
      for (let t = 0; t <= 1; t += 0.03) occupied.push({ x: x0 + (x1 - x0) * t, z: z0 + (z1 - z0) * t, r: width * 0.6 });
    }
    if (runIdx.length > 0) {
      const runGeo = new THREE.BufferGeometry();
      runGeo.setAttribute('position', new THREE.Float32BufferAttribute(runPos, 3));
      runGeo.setAttribute('uv', new THREE.Float32BufferAttribute(runUv, 2));
      runGeo.setIndex(runIdx);
      runGeo.computeVertexNormals();
      group.add(new THREE.Mesh(runGeo, new THREE.MeshStandardMaterial({ map: gravelMat.map, color: 0xa9b9d4, roughness: 0.95 })));
    }

    // --- 9l. Hedgerows enclosing the surrounding fields (instanced, irregularly clipped) ---
    const hedges: THREE.Matrix4[] = [];
    const hedgeAng = 0.38;
    const hedgeLen = 20;
    const fieldReach = terrainSize / 2 - 40;
    for (const dir of [0, 1]) {
      const ux = Math.cos(hedgeAng + (dir * Math.PI) / 2);
      const uz = Math.sin(hedgeAng + (dir * Math.PI) / 2);
      for (let line = -5; line <= 5; line++) {
        for (let d = -fieldReach; d <= fieldReach; d += hedgeLen) {
          const off = line * 250 + (dir === 0 ? 60 : -40);
          const x = centerX + ux * d - uz * off;
          const z = centerZ + uz * d + ux * off;
          if (Math.max(Math.abs(x - centerX), Math.abs(z - centerZ)) > fieldReach) continue;
          if (Math.abs(Math.sin(d * 0.011 + line * 2.3)) < 0.12) continue; // field gateways
          if (!clearOfTrack(x, z, 34) || !isFree(x, z, 7)) continue;
          const wob = Math.sin(d * 1.7 + line);
          hedges.push(composeMatrix(x, groundY(x, z) + 0.9, z, 0, -Math.atan2(uz, ux), 0, hedgeLen + 1.5, 2.9 + wob * 0.4, 2.3 + wob * 0.3));
        }
      }
    }
    const hedgeGeo = new THREE.BoxGeometry(1, 1, 1, 6, 1, 1);
    const hPos = hedgeGeo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < hPos.count; i++) {
      const x = hPos.getX(i);
      const top = hPos.getY(i) > 0;
      hPos.setY(i, hPos.getY(i) + (top ? Math.sin(x * 23) * 0.12 : 0));
      hPos.setZ(i, hPos.getZ(i) * ((top ? 0.72 : 1) + Math.cos(x * 17) * 0.12));
    }
    hedgeGeo.computeVertexNormals();
    addInstanced(
      hedgeGeo,
      new THREE.MeshStandardMaterial({ color: 0x2c5a2a, roughness: 0.92, flatShading: true }),
      hedges
    );
  }

  const ferrisWheelPos = { x: -82, z: -300 }; // Suzuka only
  if (isSuzukaTrack) {
    const whiteMat = new THREE.MeshStandardMaterial({ color: 0xf1f4f8, roughness: 0.42, metalness: 0.1 });
    const darkGlassMat = new THREE.MeshStandardMaterial({ color: 0x1d3550, metalness: 0.6, roughness: 0.15 });

    // --- 9m. Suzuka pit building: garages, glazed hospitality deck, roof canopy and race-control tower (pit-local frame) ---
    const garageTex = createPitBuildingTexture();
    garageTex.repeat.set(3, 0.54); // lower part of the artwork: just the garage doors
    addFronted(pitBuilding, 14, 5.6, 175, new THREE.MeshStandardMaterial({ map: garageTex, roughness: 0.5 }), whiteMat, 0, 2.8, 0);
    addTo(pitBuilding, new THREE.BoxGeometry(17, 7, 178), standShellMat, -1.6, -3.6, 0); // foundations down the bank
    addTo(pitBuilding, new THREE.BoxGeometry(11.5, 4.6, 168), darkGlassMat, -1, 8.2, 0);
    addTo(pitBuilding, new THREE.BoxGeometry(10, 22, 10), whiteMat, -2, 11, -78);
    addTo(pitBuilding, new THREE.BoxGeometry(12, 3.6, 12), darkGlassMat, -2, 23.4, -78);
    addInstanced(unitBox, canopyMat, [
      composeMatrix(0.6, 5.85, 0, 0, 0, 0, 15.4, 0.5, 177),
      composeMatrix(0.4, 10.9, 0, 0, 0, 0.05, 18, 0.5, 177),
      composeMatrix(-2, 25.5, -78, 0, 0, 0, 13.4, 0.6, 13.4),
    ], pitBuilding);
    addFronted(pitBuilding, 0.3, 1.9, 168, bannerMat('SUZUKA CIRCUIT', 12), standShellMat, 7.4, 12.2, 0);
    for (const lz of [-80, -40, 0, 40, 80]) {
      const c = new THREE.Vector3(-4, 0, lz).applyMatrix4(pitBuilding.matrix);
      occupied.push({ x: c.x, z: c.z, r: 26 });
    }

    // --- 9n. Glazed pedestrian bridge over the Main Straight, joining the grandstand to the paddock ---
    const footNode = nodes[44];
    const footbridge = new THREE.Group();
    footbridge.name = 'suzuka-pedestrian-bridge';
    footbridge.position.copy(footNode.pos);
    footbridge.rotation.y = Math.atan2(-footNode.tangent.x, -footNode.tangent.z);
    const fbL = -(footNode.leftBarrierDist + 4.6);
    const fbR = footNode.rightBarrierDist + 4.6;
    const fbMid = (fbL + fbR) / 2;
    const fbLen = fbR - fbL;
    const fbFrame: THREE.Matrix4[] = [
      composeMatrix(fbMid, 7.2, 0, 0, 0, 0, fbLen, 0.7, 5), // deck
      composeMatrix(fbMid, 11, 0, 0, 0, 0, fbLen + 2, 0.4, 6), // roof
      composeMatrix(fbL, 2.6, 0, 0, 0, 0, 4.6, 16.4, 6.4), // stair towers
      composeMatrix(fbR, 2.6, 0, 0, 0, 0, 4.6, 16.4, 6.4),
    ];
    for (let k = 0; k <= 10; k++) {
      for (const z of [-2.45, 2.45]) fbFrame.push(composeMatrix(fbL + 2.4 + ((fbLen - 4.8) * k) / 10, 9.2, z, 0, 0, 0, 0.16, 3.4, 0.16));
    }
    addInstanced(unitBox, whiteMat, fbFrame, footbridge);
    addTo(footbridge, new THREE.BoxGeometry(fbLen - 4.8, 2.4, 4.6), darkGlassMat, fbMid, 9.7, 0);
    addInstanced(
      new THREE.PlaneGeometry(22, 1.5),
      bannerMat('鈴鹿  SUZUKA', 1),
      [composeMatrix(0, 7.55, 2.62, 0, 0, 0), composeMatrix(0, 7.55, -2.62, 0, Math.PI, 0)],
      footbridge
    );
    group.add(footbridge);
    footbridge.updateMatrix();
    for (const x of [fbL, fbR]) {
      const c = new THREE.Vector3(x, 0, 0).applyMatrix4(footbridge.matrix);
      occupied.push({ x: c.x, z: c.z, r: 6 });
    }

    // --- 9o. Grandstands in red and white; the Main Grandstand is half as big again ---
    buildInstancedStands(
      [
        ['MAIN GRANDSTAND', 0.974, -1, 6, 1.5],
        ['FIRST CURVE', 0.083, -1, 4],
        ['S CURVES', 0.157, -1, 4],
        ['DUNLOP', 0.25, 1, 2],
        ['DEGNER', 0.345, -1, 2],
        ['HAIRPIN', 0.446, 1, 4],
        ['SPOON', 0.612, 1, 4],
        ['130R', 0.826, 1, 2],
        ['CASIO TRIANGLE', 0.872, -1, 4, 1.15],
      ],
      [0xd7141f, 0xf4f6fa, 0xd7141f]
    );

    // --- 9p. The Suzuka Circuit Ferris wheel, west of the Main Straight just past the Main Grandstand ---
    const wheelR = 27;
    const hubY = wheelR + 5.5;
    const wheel = new THREE.Group();
    wheel.name = 'suzuka-ferris-wheel';
    wheel.position.set(ferrisWheelPos.x, groundY(ferrisWheelPos.x, ferrisWheelPos.z), ferrisWheelPos.z);
    wheel.rotation.y = 0.35; // open face toward cars coming down the Main Straight
    const spokeCount = 24;
    const frameMats: THREE.Matrix4[] = [composeMatrix(0, hubY, 0, 0, 0, 0, 1.1, 1.1, 9.4)]; // axle
    const bulbMats: THREE.Matrix4[] = [];
    const bulbCols: THREE.Color[] = [];
    const cabinMats: THREE.Matrix4[] = [];
    const cabinCols: THREE.Color[] = [];
    const cabinPalette = [0xe4002b, 0xffb3cc, 0xffd23f, 0x2fb5e8, 0x58c472, 0xf7f8fa].map((c) => new THREE.Color(c));
    const bulbPalette = [0xff5fa2, 0xffe9a8, 0x66e0ff].map((c) => new THREE.Color(c));
    for (let k = 0; k < spokeCount; k++) {
      const ang = (k / spokeCount) * Math.PI * 2;
      const cx = Math.cos(ang);
      const cy = Math.sin(ang);
      for (const z of [-1.7, 1.7]) frameMats.push(composeMatrix((cx * wheelR) / 2, hubY + (cy * wheelR) / 2, z, 0, 0, ang, wheelR, 0.16, 0.16));
      frameMats.push(composeMatrix(cx * wheelR, hubY + cy * wheelR, 0, 0, 0, ang, 0.2, 0.2, 3.5));
      frameMats.push(composeMatrix(cx * wheelR * 0.62, hubY + cy * wheelR * 0.62, 0, 0, 0, ang, 0.14, 0.14, 3.4));
      for (let b = 2; b <= 8; b++) {
        bulbMats.push(composeMatrix((cx * wheelR * b) / 8, hubY + (cy * wheelR * b) / 8, 1.95, 0, 0, 0));
        bulbCols.push(bulbPalette[b % 3]);
      }
      cabinMats.push(composeMatrix(cx * (wheelR + 0.3), hubY + cy * (wheelR + 0.3) - 1.5, 0, 0, 0, 0)); // gondolas hang upright
      cabinCols.push(cabinPalette[k % cabinPalette.length]);
    }
    // Splayed A-frame legs either side, braced at mid height
    const legRun = 13;
    const legLen = Math.hypot(legRun, hubY + 1.5);
    for (const z of [-4.2, 4.2]) {
      for (const sx of [-1, 1]) {
        frameMats.push(composeMatrix((sx * legRun) / 2, (hubY - 1.5) / 2, z, 0, 0, sx * Math.atan2(legRun, hubY + 1.5), 0.9, legLen, 0.9));
      }
      frameMats.push(composeMatrix(0, hubY * 0.42, z, 0, 0, 0, legRun * 1.2, 0.5, 0.5));
    }
    addInstanced(unitBox, whiteMat, frameMats, wheel);
    addInstanced(
      new THREE.TorusGeometry(1, 0.011, 6, 72),
      whiteMat,
      [-1.7, 1.7].flatMap((z) => [1, 0.62].map((f) => composeMatrix(0, hubY, z, 0, 0, 0, wheelR * f, wheelR * f, wheelR))),
      wheel
    );
    addInstanced(
      new THREE.TorusGeometry(1, 0.0075, 5, 96),
      new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false }),
      [-2.05, 2.05].map((z) => composeMatrix(0, hubY, z, 0, 0, 0, wheelR, wheelR, wheelR)),
      wheel,
      [new THREE.Color(0xff8fbd), new THREE.Color(0xff8fbd)]
    );
    addInstanced(new THREE.SphereGeometry(0.2, 6, 4), new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false }), bulbMats, wheel, bulbCols);
    const cabinGeo = new THREE.SphereGeometry(1.35, 12, 8);
    cabinGeo.scale(1, 1.05, 1);
    addInstanced(cabinGeo, new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.4 }), cabinMats, wheel, cabinCols);
    addInstanced(new THREE.CylinderGeometry(1.38, 1.38, 0.95, 12), darkGlassMat, cabinMats, wheel);
    const hubGeo = new THREE.CylinderGeometry(2.2, 2.2, 4.6, 20);
    hubGeo.rotateX(Math.PI / 2);
    addTo(wheel, hubGeo, new THREE.MeshStandardMaterial({ color: 0xd7141f, roughness: 0.4 }), 0, hubY, 0);
    addTo(wheel, new THREE.CylinderGeometry(19, 20, 4, 28), new THREE.MeshStandardMaterial({ color: 0xb9b4aa, roughness: 0.9 }), 0, -1.4, 0);
    group.add(wheel);
    occupied.push({ ...ferrisWheelPos, r: 31 });
  }

  // --- 10. 150m / 100m / 50m Braking Marker Boards ---
  const boardTextures: Record<number, THREE.CanvasTexture> = {
    150: createBrakingBoardTexture(150),
    100: createBrakingBoardTexture(100),
    50: createBrakingBoardTexture(50),
  };
  const boardGeo = new THREE.BoxGeometry(1.65, 1.2, 0.14);
  const postMat = new THREE.MeshStandardMaterial({ color: 0x333840 });

  // Four submissions for all countdown boards, regardless of circuit length.
  const posts: THREE.Matrix4[] = [];
  for (const distance of [150, 100, 50]) {
    const boards: THREE.Matrix4[] = [];
    for (const b of circuit.brakingBoards) {
      if (b.distanceMeters !== distance) continue;
      const pose = new THREE.Matrix4().makeRotationY(Math.atan2(-b.tangent.x, -b.tangent.z));
      pose.setPosition(b.pos);
      boards.push(pose);
      posts.push(pose.clone().multiply(new THREE.Matrix4().makeTranslation(0, -0.82, 0)));
    }
    addInstanced(boardGeo, new THREE.MeshStandardMaterial({ map: boardTextures[distance], roughness: 0.45 }), boards);
  }
  addInstanced(new THREE.BoxGeometry(0.14, 1.2, 0.14), postMat, posts);

  // --- 10b. Stadium Floodlight Towers around start/finish and the major corners (5 draw calls in all) ---
  const towerH = isMonacoTrack ? 19 : 27;
  const mastMats: THREE.Matrix4[] = [];
  const bankMats: THREE.Matrix4[] = [];
  const lampMats: THREE.Matrix4[] = [];
  const beamMats: THREE.Matrix4[] = [];
  const lampGlows: number[] = [];
  const aim = new THREE.Object3D();
  const placeFloodlight = (i: number, preferred: 1 | -1): void => {
    const nd = nodes[((i % n) + n) % n];
    if (nd.isTunnel || nd.isBridge) return;
    for (const beyond of [5, 9, 15, 24, 38, 54]) {
      for (const side of [preferred, -preferred as 1 | -1]) {
        const lat = side * ((side === 1 ? nd.rightBarrierDist : nd.leftBarrierDist) + beyond);
        const x = nd.pos.x + nd.right.x * lat;
        const z = nd.pos.z + nd.right.z * lat;
        if (!clearOfTrack(x, z, 3) || !isFree(x, z, 2.5) || inSea(x, z)) continue;
        const foot = groundY(x, z) - 1.5;
        const top = nd.pos.y + towerH + beyond * 0.22; // taller when standing back behind a grandstand
        mastMats.push(composeMatrix(x, (foot + top) / 2, z, 0, 0, 0, 1, top - foot, 1));
        aim.position.set(x, top, z);
        aim.lookAt(nd.pos.x, nd.pos.y, nd.pos.z);
        aim.updateMatrix();
        const part = (dz: number, sx: number, sy: number, sz: number): THREE.Matrix4 =>
          aim.matrix.clone().multiply(composeMatrix(0, 0, dz, 0, 0, 0, sx, sy, sz));
        bankMats.push(part(0.35, 5.4, 4.0, 0.5));
        lampMats.push(part(0.62, 5.0, 3.7, 1));
        beamMats.push(part(0.7, 1, 1, 1));
        const glow = new THREE.Vector3(0, 0, 1.2).applyMatrix4(aim.matrix);
        lampGlows.push(glow.x, glow.y, glow.z);
        occupied.push({ x, z, r: 2 });
        return;
      }
    }
  };
  for (const [i, side] of [[2, 1], [startIdx + 4, -1], [startIdx + 24, 1], [startIdx + 46, -1], [-22, -1], [-44, 1]] as const) {
    placeFloodlight(i, side);
  }
  for (const z of brakeZones) {
    if (z.speedDrop < 9) continue;
    const outside: 1 | -1 = nodes[z.apex].curvature > 0 ? -1 : 1;
    placeFloodlight(z.apex, outside);
    if (z.speedDrop > 25) placeFloodlight(z.start, outside);
  }
  if (mastMats.length > 0) {
    const towerSteel = new THREE.MeshStandardMaterial({ color: 0x9aa4b0, metalness: 0.65, roughness: 0.4 });
    addInstanced(new THREE.CylinderGeometry(0.22, 0.5, 1, 8), towerSteel, mastMats);
    addInstanced(unitBox, new THREE.MeshStandardMaterial({ color: 0x1a1d23, metalness: 0.5, roughness: 0.5 }), bankMats);
    const lampMat = new THREE.MeshBasicMaterial({ map: createLampBankTexture(), toneMapped: false });
    addInstanced(new THREE.PlaneGeometry(1, 1), lampMat, lampMats);

    const beamLen = 30;
    const beamGeo = new THREE.CylinderGeometry(2.1, 10.5, beamLen, 24, 1, true);
    beamGeo.rotateX(-Math.PI / 2); // opens along +Z, the way the bank faces
    beamGeo.translate(0, 0, beamLen / 2);
    const beamMat = createBeamMaterial();
    const beams = new THREE.InstancedMesh(beamGeo, beamMat, beamMats.length);
    beamMats.forEach((m, i) => beams.setMatrixAt(i, m));
    beams.renderOrder = 7;
    group.add(beams);

    const glowGeo = new THREE.BufferGeometry();
    glowGeo.setAttribute('position', new THREE.Float32BufferAttribute(lampGlows, 3));
    const glowMat = new THREE.PointsMaterial({
      map: createHaloTexture(), color: 0xdfeaff, size: 24, sizeAttenuation: true, transparent: true, opacity: 0,
      depthWrite: false, fog: false, toneMapped: false, blending: THREE.AdditiveBlending,
    });
    const glows = new THREE.Points(glowGeo, glowMat);
    glows.renderOrder = 7;
    group.add(glows);

    beams.visible = glows.visible = false;
    lightUpdaters.push((level) => {
      beams.visible = glows.visible = level > 0.01; // nothing to draw by day
      lampMat.color.setScalar(0.5 + 0.8 * level);
      beamMat.uniforms.uStrength.value = 0.26 * level;
      glowMat.opacity = 0.85 * level;
    });
  }

  // --- 11. Detailed Multi-Part Non-Triangular 3D Forest Trees (Dense Monza Park Oaks & Styrian Pines!) ---
  const treePlacements: Array<{ x: number; y: number; z: number; scale: number; rotY: number; isPine: boolean; isBirch: boolean }> = [];
  const isAlpine = circuit.def.alpineMountains;

  // Dense multi-row forest belts wrapping the circuit outside barriers (leaving clear sightlines on main straight pit/grandstand side)
  for (let i = 0; i < n; i += 2) {
    const nd = nodes[i];
    const onMainStraight = nd.progress < 0.09 || nd.progress > 0.965;
    for (const side of [-1, 1] as const) {
      if (onMainStraight && side === pitSide) continue; // Keep pit lane clear
      const barrierDist = side === 1 ? nd.rightBarrierDist : nd.leftBarrierDist;

      // 2 depth rows of woodland trees for authentic Monza Royal Park / Spielberg forest density!
      const rows = isSpaTrack ? 3 : 2;
      for (let r = 0; r < rows; r++) {
        const hash = Math.sin(i * 12.9898 + side * 78.233 + r * 37.719) * 43758.5453;
        const rnd = hash - Math.floor(hash);
        if (onMainStraight && r === 0 && rnd < 0.72) continue;
        // Monaco: only scattered street trees between buildings; Silverstone: open airfield with broken tree lines
        if (rnd < (isMonacoTrack || isSilverstoneTrack ? 0.55 : 0.24)) continue;

        const distOut = barrierDist + (isSilverstoneTrack ? 14 : 7.5) + r * 20 + rnd * 18;
        const px = nd.pos.x + nd.right.x * side * distOut;
        const pz = nd.pos.z + nd.right.z * side * distOut;
        const check = circuit.samplePoint(px, pz);
        const nearestBarrier = check.lateralOffset >= 0 ? nodes[check.index].rightBarrierDist : nodes[check.index].leftBarrierDist;
        if (Math.abs(check.lateralOffset) < nearestBarrier + (isMonacoTrack ? 8 : 5.5)) continue;
        if (isSuzukaTrack && !clearOfTrack(px, pz, 5.5)) continue; // also clear of every other road nearby
        if ((isSpaTrack || isMonacoTrack || isSilverstoneTrack || isSuzukaTrack) && !isFree(px, pz, 3)) continue; // keep trees out of grandstands/pits/buildings
        if (inSea(px, pz)) continue;

        treePlacements.push({
          x: px,
          y: isSuzukaTrack ? groundY(px, pz) - 0.3 : isMonacoTrack ? terrainHeightAt(px, pz) : check.height - 0.5,
          z: pz,
          scale: 0.85 + rnd * 0.75,
          rotY: rnd * Math.PI * 2,
          // Monza = 90% lush Royal Park broadleaf oaks; Red Bull Ring = 70% multi-tiered alpine spruce + 30% oaks
          // Spa = dense Ardennes mix (~55% spruce/pine + broadleaf beech/oak)
          // Suzuka = mostly Japanese cedar and pine, with broadleaf woodland mixed in
          isPine: isSpaTrack || isSuzukaTrack ? rnd < (isSuzukaTrack ? 0.72 : 0.55) : isAlpine ? rnd < 0.72 : !isSilverstoneTrack && rnd < 0.1,
          isBirch: isSilverstoneTrack && (rnd * 17) % 1 < 0.35,
        });
      }
    }
  }
  if (isSilverstoneTrack) {
    // Small spinneys of oak and birch standing in the surrounding Northamptonshire fields
    for (let k = 0; k < 46; k++) {
      const hash = Math.sin(k * 57.31 + 3.7) * 43758.5453;
      const rnd = hash - Math.floor(hash);
      const ang = k * 2.39996;
      const rad = 260 + ((k * 0.618034) % 1) * 1050;
      for (let t = 0; t < 9; t++) {
        const px = centerX + Math.cos(ang) * rad + Math.cos(t * 2.4) * (5 + t * 3.4);
        const pz = centerZ + Math.sin(ang) * rad + Math.sin(t * 2.4) * (5 + t * 3.4);
        if (Math.max(Math.abs(px - centerX), Math.abs(pz - centerZ)) > terrainSize / 2 - 20) continue;
        if (!clearOfTrack(px, pz, 30) || !isFree(px, pz, 4)) continue;
        treePlacements.push({
          x: px, y: terrainHeightAt(px, pz) - 0.3, z: pz,
          scale: 0.95 + ((rnd * (t + 3)) % 1) * 0.7, rotY: t * 1.9 + rnd * 6, isPine: false, isBirch: (t + k) % 3 === 0,
        });
      }
    }
  }

  if (isSuzukaTrack) {
    // Sakura: small groves of cherry trees in full bloom, planted as accents among the cedars
    // [progress, side, distance beyond the barrier, trees]
    const groves: Array<[number, 1 | -1, number, number]> = [
      [0.055, -1, 16, 7], [0.13, -1, 14, 7], [0.2, 1, 15, 8], [0.235, -1, 15, 7], [0.31, -1, 14, 7], [0.375, 1, 12, 5],
      [0.425, 1, 14, 8], [0.49, 1, 14, 7], [0.59, -1, 14, 7], [0.675, 1, 14, 8], [0.75, 1, 14, 8], [0.86, 1, 14, 7], [0.945, -1, 14, 8],
    ];
    const spots: Array<[number, number, number]> = []; // x, z, seed
    for (const [p, side, beyond, count] of groves) {
      for (let t = 0; t < count; t++) {
        const nd = nodes[Math.floor(p * n + t * 1.7) % n];
        const lat = (side === 1 ? nd.rightBarrierDist : nd.leftBarrierDist) + beyond + (t % 3) * 7;
        spots.push([nd.pos.x + nd.right.x * side * lat, nd.pos.z + nd.right.z * side * lat, p * 100 + t]);
      }
    }
    for (let t = 0; t < 14; t++) {
      const r = 36 + (t % 2) * 6;
      spots.push([ferrisWheelPos.x + Math.cos(t * 0.449) * r, ferrisWheelPos.z + Math.sin(t * 0.449) * r, t]);
    }
    const trunks: THREE.Matrix4[] = [];
    const blossoms: THREE.Matrix4[] = [];
    const blossomCols: THREE.Color[] = [];
    const pinks = [0xf2a0be, 0xf6bdd0, 0xea86ab, 0xf9d2de].map((c) => new THREE.Color(c));
    // Broad, low, spreading crown: [x, y, z, horizontal scale, vertical scale]
    const lobes = [[1.9, 4.5, 0.4, 1, 0.8], [-1.7, 4.7, 0.9, 1.05, 0.8], [0.1, 4.6, -1.9, 1, 0.78], [0.5, 5.9, 0.9, 0.95, 0.8], [-0.4, 6.3, -0.5, 0.85, 0.8]];
    for (const [x, z, seed] of spots) {
      if (!clearOfTrack(x, z, 7) || !isFree(x, z, 2.5)) continue;
      const rnd = Math.abs(Math.sin(seed * 12.9898) * 43758.5453) % 1;
      const size = 0.85 + rnd * 0.45;
      const tree = composeMatrix(x, groundY(x, z) - 0.2, z, 0, rnd * 6.28, 0, size, size, size);
      const part = (m: THREE.Matrix4): THREE.Matrix4 => tree.clone().multiply(m);
      trunks.push(part(composeMatrix(0, 1.5, 0, 0, 0, 0, 1, 1, 1)));
      trunks.push(part(composeMatrix(0.75, 3.4, 0.2, 0, 0, -0.75, 0.62, 0.75, 0.62)), part(composeMatrix(-0.7, 3.5, 0.2, 0, 0, 0.7, 0.62, 0.75, 0.62)));
      lobes.forEach(([lx, ly, lz, sh, sv], k) => {
        blossoms.push(part(composeMatrix(lx, ly, lz, 0, k * 1.9, 0, sh, sv, sh)));
        blossomCols.push(pinks[(k + Math.floor(rnd * 8)) % pinks.length]);
      });
      occupied.push({ x, z, r: 2.5 });
    }
    addInstanced(
      new THREE.CylinderGeometry(0.2, 0.38, 3.4, 7),
      new THREE.MeshStandardMaterial({ color: 0x4a3634, roughness: 0.95 }),
      trunks
    );
    addInstanced(
      createOrganicLeafClusterGeometry(2.1, 2.1),
      new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.85, flatShading: true }),
      blossoms,
      group,
      blossomCols
    );
    for (let i = treePlacements.length - 1; i >= 0; i--) {
      if (!isFree(treePlacements[i].x, treePlacements[i].z, 2.5)) treePlacements.splice(i, 1); // give each grove room
    }
  }

  const oakTrees = treePlacements.filter((t) => !t.isPine && !t.isBirch);
  const birchTrees = treePlacements.filter((t) => t.isBirch);
  const pineTrees = treePlacements.filter((t) => t.isPine);

  const barkMat = new THREE.MeshStandardMaterial({ map: createBarkTexture(), roughness: 0.95 });
  const oakDeepMat = new THREE.MeshStandardMaterial({ color: 0x1f4c24, roughness: 0.9, flatShading: true });
  const oakMidMat = new THREE.MeshStandardMaterial({ color: 0x2f6a2e, roughness: 0.88, flatShading: true });
  const oakSunMat = new THREE.MeshStandardMaterial({ color: 0x488236, roughness: 0.85, flatShading: true });

  const dummy = new THREE.Object3D();

  // Build Detailed Broadleaf Oak / Plane Trees (trunk + 2 angled main limbs + 4 overlapping organic foliage clusters!)
  if (oakTrees.length > 0) {
    const trunkGeo = new THREE.CylinderGeometry(0.28, 0.52, 5.2, 7);
    const limbGeo = new THREE.CylinderGeometry(0.14, 0.24, 3.4, 6);
    const canopyLowGeo = createOrganicLeafClusterGeometry(3.2, 1.1);
    const canopyMidGeo = createOrganicLeafClusterGeometry(2.75, 2.7);
    const canopyTopGeo = createOrganicLeafClusterGeometry(2.25, 4.3);

    const trunks = new THREE.InstancedMesh(trunkGeo, barkMat, oakTrees.length);
    const limbs = new THREE.InstancedMesh(limbGeo, barkMat, oakTrees.length * 2);
    const cLow = new THREE.InstancedMesh(canopyLowGeo, oakDeepMat, oakTrees.length * 2);
    const cMid = new THREE.InstancedMesh(canopyMidGeo, oakMidMat, oakTrees.length * 2);
    const cTop = new THREE.InstancedMesh(canopyTopGeo, oakSunMat, oakTrees.length);

    oakTrees.forEach((tr, i) => {
      const s = tr.scale;
      const cosR = Math.cos(tr.rotY);
      const sinR = Math.sin(tr.rotY);

      // Main tapered trunk
      dummy.position.set(tr.x, tr.y + 2.4 * s, tr.z);
      dummy.rotation.set(0, tr.rotY, 0);
      dummy.scale.set(s, s, s);
      dummy.updateMatrix();
      trunks.setMatrixAt(i, dummy.matrix);

      // Two diverging upper branches
      for (let b = 0; b < 2; b++) {
        const bSign = b === 0 ? 1 : -1;
        dummy.position.set(tr.x + cosR * bSign * 0.9 * s, tr.y + 4.7 * s, tr.z + sinR * bSign * 0.9 * s);
        dummy.rotation.set(0, tr.rotY, -bSign * 0.55);
        dummy.scale.set(s, s, s);
        dummy.updateMatrix();
        limbs.setMatrixAt(i * 2 + b, dummy.matrix);
      }

      // 2 Lower deep-green organic foliage lobes
      for (let l = 0; l < 2; l++) {
        const lSign = l === 0 ? 1 : -1;
        dummy.position.set(
          tr.x + cosR * lSign * 1.65 * s,
          tr.y + (5.9 + l * 0.45) * s,
          tr.z + sinR * lSign * 1.65 * s
        );
        dummy.rotation.set(0, tr.rotY + l * 1.7, 0);
        dummy.scale.set(s * 1.05, s * 0.92, s * 1.0);
        dummy.updateMatrix();
        cLow.setMatrixAt(i * 2 + l, dummy.matrix);
      }

      // 2 Mid rich-green organic foliage lobes (rotated 90° from lower lobes for full 3D crown!)
      for (let m = 0; m < 2; m++) {
        const mSign = m === 0 ? 1 : -1;
        dummy.position.set(
          tr.x - sinR * mSign * 1.45 * s,
          tr.y + (7.2 + m * 0.35) * s,
          tr.z + cosR * mSign * 1.45 * s
        );
        dummy.rotation.set(0, tr.rotY + 1.1 + m * 2.1, 0);
        dummy.scale.set(s * 0.96, s * 0.9, s * 1.04);
        dummy.updateMatrix();
        cMid.setMatrixAt(i * 2 + m, dummy.matrix);
      }

      // Sunlit upper crown dome
      dummy.position.set(tr.x + cosR * 0.25 * s, tr.y + 8.7 * s, tr.z + sinR * 0.25 * s);
      dummy.rotation.set(0, tr.rotY + 0.7, 0);
      dummy.scale.set(s, s * 0.88, s);
      dummy.updateMatrix();
      cTop.setMatrixAt(i, dummy.matrix);
    });

    group.add(trunks, limbs, cLow, cMid, cTop);
  }

  // Silver birches: slender chalk-white trunk under three light, airy foliage lobes (Silverstone only)
  if (birchTrees.length > 0) {
    const birchTrunks: THREE.Matrix4[] = [];
    const birchLow: THREE.Matrix4[] = [];
    const birchTop: THREE.Matrix4[] = [];
    for (const tr of birchTrees) {
      const base = composeMatrix(tr.x, tr.y, tr.z, 0, tr.rotY, 0, tr.scale, tr.scale, tr.scale);
      const part = (x: number, y: number, z: number, ry: number, sx: number, sy: number) =>
        base.clone().multiply(composeMatrix(x, y, z, 0, ry, 0, sx, sy, sx));
      birchTrunks.push(part(0, 4.2, 0, 0, 1, 1));
      birchLow.push(part(0.7, 5.6, 0.3, 0.4, 0.95, 1.1), part(-0.6, 7.3, -0.4, 2.3, 0.85, 1.15));
      birchTop.push(part(0.1, 9.4, 0, 1.2, 0.9, 1.35));
    }
    addInstanced(
      new THREE.CylinderGeometry(0.1, 0.24, 8.8, 6),
      new THREE.MeshStandardMaterial({ map: createBirchBarkTexture(), roughness: 0.85 }),
      birchTrunks
    );
    addInstanced(
      createOrganicLeafClusterGeometry(1.9, 3.3),
      new THREE.MeshStandardMaterial({ color: 0x5c8f3c, roughness: 0.88, flatShading: true }),
      birchLow
    );
    addInstanced(
      createOrganicLeafClusterGeometry(1.5, 5.2),
      new THREE.MeshStandardMaterial({ color: 0x78a84c, roughness: 0.86, flatShading: true }),
      birchTop
    );
  }

  // Build Detailed Multi-Tiered Irregular Alpine Spruce Trees (4 ruffled organic bough tiers + trunk, zero flat triangles!)
  if (pineTrees.length > 0) {
    const pTrunkGeo = new THREE.CylinderGeometry(0.2, 0.42, 6.0, 6);
    const tier1Geo = createEvergreenBoughGeometry(3.2, 3.2);
    const tier2Geo = createEvergreenBoughGeometry(2.5, 3.0);
    const tier3Geo = createEvergreenBoughGeometry(1.75, 2.7);
    const tier4Geo = createEvergreenBoughGeometry(1.0, 2.2);

    const pineDarkMat = new THREE.MeshStandardMaterial({ color: 0x173f24, roughness: 0.92, flatShading: true });
    const pineMidMat = new THREE.MeshStandardMaterial({ color: 0x20532e, roughness: 0.9, flatShading: true });
    const pineTipMat = new THREE.MeshStandardMaterial({ color: 0x2b6839, roughness: 0.88, flatShading: true });

    const pTrunks = new THREE.InstancedMesh(pTrunkGeo, barkMat, pineTrees.length);
    const pT1 = new THREE.InstancedMesh(tier1Geo, pineDarkMat, pineTrees.length);
    const pT2 = new THREE.InstancedMesh(tier2Geo, pineDarkMat, pineTrees.length);
    const pT3 = new THREE.InstancedMesh(tier3Geo, pineMidMat, pineTrees.length);
    const pT4 = new THREE.InstancedMesh(tier4Geo, pineTipMat, pineTrees.length);

    pineTrees.forEach((tr, i) => {
      const s = tr.scale;
      dummy.position.set(tr.x, tr.y + 2.8 * s, tr.z);
      dummy.rotation.set(0, tr.rotY, 0);
      dummy.scale.set(s, s, s);
      dummy.updateMatrix();
      pTrunks.setMatrixAt(i, dummy.matrix);

      const heights = [4.0, 6.2, 8.2, 10.0];
      const meshes = [pT1, pT2, pT3, pT4];
      for (let t = 0; t < 4; t++) {
        dummy.position.set(tr.x, tr.y + heights[t] * s, tr.z);
        dummy.rotation.set(0, tr.rotY + t * 0.9, 0);
        dummy.scale.set(s, s, s);
        dummy.updateMatrix();
        meshes[t].setMatrixAt(i, dummy.matrix);
      }
    });

    group.add(pTrunks, pT1, pT2, pT3, pT4);
  }

  // --- 12. Circuit Landmarks & Trackside Motorsport Detail (all repeated props instanced) ---
  const flagPoleMats: THREE.Matrix4[] = [];
  const flagMats: THREE.Matrix4[] = [];
  const addFlag = (x: number, baseY: number, z: number, yaw: number): void => {
    flagPoleMats.push(composeMatrix(x, baseY + 5, z, 0, 0, 0, 1, 10, 1));
    flagMats.push(composeMatrix(x, baseY + 8.7, z, 0, yaw, 0));
    occupied.push({ x, z, r: 1.5 });
  };

  if (isMonzaTrack) {
    // 12a. Autodromo podium cantilevered from behind the pits out over the main straight
    const podNd = nodes[26];
    const podium = new THREE.Group();
    podium.position.copy(podNd.pos);
    podium.rotation.y = Math.atan2(-podNd.tangent.x, -podNd.tangent.z);
    const podWhiteMat = new THREE.MeshStandardMaterial({ color: 0xf2f4f7, roughness: 0.4, metalness: 0.15 });
    const crimsonMat = new THREE.MeshStandardMaterial({ color: 0xa3111f, roughness: 0.5 });
    const podBannerTex = createBridgeBannerTexture('AUTODROMO DI MONZA');
    podBannerTex.wrapS = THREE.RepeatWrapping;
    podBannerTex.repeat.set(3, 1);
    const podBannerMat = new THREE.MeshStandardMaterial({ map: podBannerTex, roughness: 0.4 });
    const backdropMat = new THREE.MeshStandardMaterial({ map: createPodiumBackdropTexture(), roughness: 0.5 });
    const deckTop = 14.85;

    const pylon = new THREE.Mesh(new THREE.BoxGeometry(5, 27, 12), podWhiteMat);
    pylon.position.set(-35.5, 11.5, 0);
    const podDeck = new THREE.Mesh(new THREE.BoxGeometry(39, 2.4, 13), [
      podWhiteMat, podWhiteMat, podWhiteMat, podWhiteMat, podBannerMat, podBannerMat,
    ]);
    podDeck.position.set(-17.5, deckTop - 1.2, 0);
    const backdrop = new THREE.Mesh(new THREE.BoxGeometry(0.4, 5.2, 12.4), [
      backdropMat, crimsonMat, crimsonMat, crimsonMat, crimsonMat, crimsonMat,
    ]);
    backdrop.position.set(-9.2, deckTop + 2.6, 0);
    podium.add(pylon, podDeck, backdrop);

    const steps: Array<[number, number]> = [[0, 1.3], [-2.7, 0.9], [2.7, 0.6]];
    for (const [sz, sh] of steps) {
      const step = new THREE.Mesh(new THREE.BoxGeometry(2.8, sh, 2.5), crimsonMat);
      step.position.set(-6.0, deckTop + sh / 2, sz);
      podium.add(step);
    }

    // Cantilever stays from pylon crown to deck tip
    const yUp = new THREE.Vector3(0, 1, 0);
    for (const sz of [-5.6, 5.6]) {
      const a = new THREE.Vector3(-35.5, 25, sz);
      const dir = new THREE.Vector3(0.5, deckTop + 0.2, sz).sub(a);
      const stay = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.16, dir.length(), 8), steelMat);
      stay.position.copy(a).addScaledVector(dir, 0.5);
      stay.quaternion.setFromUnitVectors(yUp, dir.normalize());
      podium.add(stay);
    }

    // Railing round the overhang: steel top rails, instanced balusters, glass panels
    const railMats: THREE.Matrix4[] = [];
    const balusterMats: THREE.Matrix4[] = [];
    const glassMats: THREE.Matrix4[] = [];
    for (const rz of [-6.4, 6.4]) {
      railMats.push(composeMatrix(-15, deckTop + 1.1, rz, 0, 0, 0, 34, 0.08, 0.08));
      glassMats.push(composeMatrix(-15, deckTop + 0.5, rz, 0, 0, 0, 34, 0.95, 0.03));
      for (let px = -32; px <= 2; px += 1.7) {
        balusterMats.push(composeMatrix(px, deckTop + 0.55, rz, 0, 0, 0, 0.07, 1.1, 0.07));
      }
    }
    railMats.push(composeMatrix(1.9, deckTop + 1.1, 0, 0, 0, 0, 0.08, 0.08, 12.8));
    glassMats.push(composeMatrix(1.9, deckTop + 0.5, 0, 0, 0, 0, 0.03, 0.95, 12.8));
    for (let pz = -6.4; pz <= 6.41; pz += 1.6) {
      balusterMats.push(composeMatrix(1.9, deckTop + 0.55, pz, 0, 0, 0, 0.07, 1.1, 0.07));
    }
    addInstanced(unitBox, steelMat, railMats, podium);
    addInstanced(unitBox, steelMat, balusterMats, podium);
    addInstanced(
      unitBox,
      new THREE.MeshStandardMaterial({
        color: 0xa8d8ff, transparent: true, opacity: 0.22, roughness: 0.1, metalness: 0.3, depthWrite: false,
      }),
      glassMats,
      podium
    );
    group.add(podium);
    podium.updateMatrix();
    const podBase = new THREE.Vector3(-35.5, 0, 0).applyMatrix4(podium.matrix);
    occupied.push({ x: podBase.x, z: podBase.z, r: 9 });

    // 12b. Yellow FIA sausage kerbs on the inside apexes of Rettifilo, Roggia & Ascari (kept inside the apron band)
    const sausageMats: THREE.Matrix4[] = [];
    const chicaneRanges: Array<[number, number]> = [[0.105, 0.132], [0.311, 0.338], [0.62, 0.672]];
    const sausageLat = hw + kw + 0.42;
    for (let i = 0; i < n; i++) {
      const nd = nodes[i];
      if (!chicaneRanges.some(([a, b]) => nd.progress >= a && nd.progress <= b)) continue;
      if (Math.abs(nd.curvature) < 0.009) continue;
      const side: 1 | -1 = nd.curvature > 0 ? 1 : -1;
      if (!(side === 1 ? nd.rightKerb : nd.leftKerb)) continue;
      const nx = nodes[(i + 1) % n];
      const p0 = nd.pos.clone().addScaledVector(nd.right, side * sausageLat);
      const p1 = nx.pos.clone().addScaledVector(nx.right, side * sausageLat);
      const mid = p0.clone().lerp(p1, 0.5);
      const lat = Math.abs(circuit.samplePoint(mid.x, mid.z).lateralOffset);
      if (lat < hw + kw || lat > hw + apronW - 0.3) continue;
      const dx = p1.x - p0.x;
      const dz = p1.z - p0.z;
      sausageMats.push(composeMatrix(mid.x, mid.y + 0.02, mid.z, 0, Math.atan2(dx, dz), 0, 1, 1, Math.hypot(dx, dz) * 0.9));
    }
    const sausageGeo = new THREE.CylinderGeometry(0.3, 0.3, 1, 12, 1);
    sausageGeo.rotateX(Math.PI / 2);
    sausageGeo.scale(1, 0.55, 1);
    addInstanced(sausageGeo, new THREE.MeshStandardMaterial({ color: 0xffd21a, roughness: 0.55 }), sausageMats);

    // 12c. Weathered Parco di Monza stone boundary walls behind the barriers (Curva Grande & Lesmos)
    const wallMats: THREE.Matrix4[] = [];
    const copingMats: THREE.Matrix4[] = [];
    const wallRanges: Array<[number, number]> = [[0.141, 0.30], [0.35, 0.49]];
    const wallH = 5.0;
    for (const side of [-1, 1] as const) {
      for (let i = 0; i < n; i += 2) {
        const nd = nodes[i];
        if (!wallRanges.some(([a, b]) => nd.progress >= a && nd.progress <= b)) continue;
        const nx = nodes[(i + 2) % n];
        const off0 = side * ((side === 1 ? nd.rightBarrierDist : nd.leftBarrierDist) + 5.0);
        const off1 = side * ((side === 1 ? nx.rightBarrierDist : nx.leftBarrierDist) + 5.0);
        const p0 = nd.pos.clone().addScaledVector(nd.right, off0);
        const p1 = nx.pos.clone().addScaledVector(nx.right, off1);
        const dx = p1.x - p0.x;
        const dz = p1.z - p0.z;
        const len = Math.hypot(dx, dz);
        if (len < 4 || len > 24) continue;
        const mx = (p0.x + p1.x) * 0.5;
        const mz = (p0.z + p1.z) * 0.5;
        if (!clearOfTrack(mx, mz, 3.0) || !isFree(mx, mz, len * 0.5)) continue;
        const baseY = Math.min(p0.y, p1.y) - 2.6;
        const yaw = Math.atan2(dx, dz);
        wallMats.push(composeMatrix(mx, baseY + wallH / 2, mz, 0, yaw, 0, 0.75, wallH, len + 0.35));
        copingMats.push(composeMatrix(mx, baseY + wallH + 0.12, mz, 0, yaw, 0, 1.0, 0.24, len + 0.35));
      }
    }
    addInstanced(unitBox, new THREE.MeshStandardMaterial({ map: createStoneWallTexture(), roughness: 0.96 }), wallMats);
    addInstanced(unitBox, new THREE.MeshStandardMaterial({ color: 0x8a8273, roughness: 0.9 }), copingMats);
  } else if (circuit.def.id === 'redbullring') {
    // 12d. Giant stylised steel Bull monument on a grassy infield knoll
    const bullX = 170;
    const bullZ = -260;
    const moundR = 42;
    const moundH = moundR * 0.24;
    if (clearOfTrack(bullX, bullZ, moundR + 8)) {
      const moundBaseY = groundY(bullX, bullZ) - 1.2;
      const moundTex = createGrassTexture();
      moundTex.repeat.set(10, 4);
      const mound = new THREE.Mesh(
        new THREE.SphereGeometry(moundR, 28, 10, 0, Math.PI * 2, 0, Math.PI / 2),
        new THREE.MeshStandardMaterial({ map: moundTex, color: 0x6f9464, roughness: 0.98 })
      );
      // Drape the rim onto the triangulated terrain so the hill never floats.
      const vertices = mound.geometry.attributes.position;
      for (let i = 0; i < vertices.count; i++) {
        const x = vertices.getX(i), z = vertices.getZ(i);
        const edge = Math.min(1, Math.hypot(x, z) / moundR) ** 4;
        const y = vertices.getY(i) * 0.24;
        const skirt = groundY(bullX + x, bullZ + z) - moundBaseY - 1.5;
        vertices.setY(i, y + edge * Math.min(0, skirt));
      }
      mound.geometry.computeVertexNormals();
      mound.position.set(bullX, moundBaseY, bullZ);
      group.add(mound);

      const monument = new THREE.Group();
      monument.position.set(bullX, moundBaseY + moundH - 0.4, bullZ);
      const faceTarget = nodes[Math.floor(0.08 * n)].pos;
      monument.rotation.y = Math.atan2(-(faceTarget.z - bullZ), faceTarget.x - bullX);
      monument.scale.setScalar(1.35);

      const bullMat = new THREE.MeshStandardMaterial({ color: 0x6e5440, metalness: 0.72, roughness: 0.36 });
      const graniteMat = new THREE.MeshStandardMaterial({ color: 0x2a2d33, roughness: 0.8 });
      const plinthBanner = new THREE.MeshStandardMaterial({ map: createBridgeBannerTexture('RED BULL RING'), roughness: 0.45 });
      const plinth = new THREE.Mesh(new THREE.BoxGeometry(17, 2.2, 7.5), [
        graniteMat, graniteMat, graniteMat, graniteMat, plinthBanner, plinthBanner,
      ]);
      plinth.position.y = -0.6;
      monument.add(plinth);

      const unitSphere = new THREE.SphereGeometry(1, 18, 12);
      const lift = 0.5;
      const bullParts = new Map<THREE.BufferGeometry, THREE.Matrix4[]>();
      const addPart = (
        geo: THREE.BufferGeometry, x: number, y: number, z: number,
        sx: number, sy: number, sz: number, rx = 0, rz = 0
      ): void => {
        if (!bullParts.has(geo)) bullParts.set(geo, []);
        bullParts.get(geo)!.push(composeMatrix(x, y + lift, z, rx, 0, rz, sx, sy, sz));
      };
      // Charging pose: head low (+X), shoulders humped, tail raised
      addPart(unitSphere, 0, 7.2, 0, 6.2, 2.9, 2.7, 0, 0.1);
      addPart(unitSphere, 2.6, 8.6, 0, 3.3, 3.0, 2.9);
      addPart(unitSphere, -4.0, 7.2, 0, 2.8, 2.8, 2.6);
      addPart(unitSphere, 6.6, 6.3, 0, 2.2, 1.6, 1.5, 0, -0.55);
      addPart(unitSphere, 8.2, 5.2, 0, 1.2, 1.0, 1.1);
      const hornGeo = new THREE.CylinderGeometry(0.12, 0.55, 4.2, 8);
      for (const hz of [-1, 1]) addPart(hornGeo, 7.9, 8.0, hz * 1.6, 1, 1, 1, hz * 0.6, -0.9);
      const legGeo = new THREE.CylinderGeometry(0.75, 0.5, 6.2, 10);
      for (const lz of [-1.4, 1.4]) {
        addPart(legGeo, 4.0, 3.0, lz, 1, 1, 1, 0, 0.3);
        addPart(legGeo, -4.4, 3.0, lz, 1, 1, 1, 0, -0.35);
      }
      addPart(new THREE.CylinderGeometry(0.15, 0.3, 4.5, 6), -6.9, 8.6, 0, 1, 1, 1, 0, 0.8);
      bullParts.forEach((mats, geo) => addInstanced(geo, bullMat, mats, monument));
      group.add(monument);
      occupied.push({ x: bullX, z: bullZ, r: moundR });

      const fy = moundBaseY + moundH * Math.sqrt(1 - (18 / moundR) ** 2) - 0.4;
      const perpX = Math.sin(monument.rotation.y);
      const perpZ = Math.cos(monument.rotation.y);
      for (const fs of [-1, 1]) addFlag(bullX + perpX * fs * 18, fy, bullZ + perpZ * fs * 18, monument.rotation.y);
    }

    // 12e. Sleek white curved Voestalpine Wing roof shells beside the pit complex
    const wingNd = pitNode;
    const wing = new THREE.Group();
    wing.position.copy(wingNd.pos).addScaledVector(wingNd.right, pitSide * (hw + 44));
    wing.position.y = wingNd.pos.y - 1.9;
    wing.rotation.order = 'YXZ';
    wing.rotation.set(Math.asin(wingNd.tangent.y), Math.atan2(-wingNd.tangent.x, -wingNd.tangent.z), 0);
    const wingMat = new THREE.MeshStandardMaterial({
      color: 0xf5f7fa, roughness: 0.28, metalness: 0.25, side: THREE.DoubleSide,
    });
    // Open cylinder arcs: crest near the track (local x=0), curling down as a cantilevered wing tip toward it
    const shellA = new THREE.Mesh(new THREE.CylinderGeometry(24, 24, 110, 32, 1, true, Math.PI * 0.85, Math.PI * 0.65), wingMat);
    shellA.rotation.x = Math.PI / 2;
    shellA.scale.set(1, 1, 0.6);
    const shellB = new THREE.Mesh(new THREE.CylinderGeometry(17, 17, 70, 28, 1, true, Math.PI * 0.85, Math.PI * 0.65), wingMat);
    shellB.rotation.x = Math.PI / 2;
    shellB.scale.set(1, 1, 0.6);
    shellB.position.set(-14, 0, 24);
    const wingBannerTex = createBridgeBannerTexture('VOESTALPINE WINGS');
    wingBannerTex.wrapS = THREE.RepeatWrapping;
    wingBannerTex.repeat.set(3, 1);
    const wingGlassMat = new THREE.MeshStandardMaterial({ color: 0x1d3550, metalness: 0.6, roughness: 0.15 });
    const wingBase = new THREE.Mesh(new THREE.BoxGeometry(19, 6, 100), [
      new THREE.MeshStandardMaterial({ map: wingBannerTex, roughness: 0.35 }),
      wingGlassMat, wingGlassMat, wingGlassMat, wingGlassMat, wingGlassMat,
    ]);
    wingBase.position.set(-10.5, 2, 0);
    wing.add(shellA, shellB, wingBase);
    group.add(wing);
    wing.updateMatrix();
    const wingC = new THREE.Vector3(-10, 0, 0).applyMatrix4(wing.matrix);
    occupied.push({ x: wingC.x, z: wingC.z, r: 60 });

    // 12f. Austrian timber chalets dotting the outer Styrian hills (instanced)
    const chFound: THREE.Matrix4[] = [];
    const chPlaster: THREE.Matrix4[] = [];
    const chTimber: THREE.Matrix4[] = [];
    const chBalcony: THREE.Matrix4[] = [];
    const chRoof: THREE.Matrix4[] = [];
    const halfTerrain = terrainSize / 2 - 60;
    const ringR0 = Math.hypot(circuit.boundsMax.x - circuit.boundsMin.x, circuit.boundsMax.z - circuit.boundsMin.z) * 0.5 + 110;
    let chalets = 0;
    for (let k = 0; k < 120 && chalets < 46; k++) {
      const hsh = Math.sin(k * 91.345 + 7.13) * 43758.5453;
      const rnd = hsh - Math.floor(hsh);
      const ang = k * 2.39996;
      const r = ringR0 + rnd * 420;
      const x = centerX + Math.cos(ang) * r;
      const z = centerZ + Math.sin(ang) * r;
      if (Math.abs(x - centerX) > halfTerrain || Math.abs(z - centerZ) > halfTerrain) continue;
      if (!isFree(x, z, 12) || !clearOfTrack(x, z, 70)) continue;
      const gy = terrainHeightAt(x, z);
      const yaw = ang + Math.PI / 2 + (rnd - 0.5) * 0.8;
      const s = 0.9 + rnd * 0.35;
      const base = composeMatrix(x, gy, z, 0, yaw, 0, s, s, s);
      const part = (px: number, py: number, pz: number, sx: number, sy: number, sz: number) =>
        base.clone().multiply(composeMatrix(px, py, pz, 0, 0, 0, sx, sy, sz));
      chFound.push(part(0, -1.75, 0, 9.4, 5.5, 12.4));
      chPlaster.push(part(0, 2.4, 0, 9, 2.8, 12));
      chTimber.push(part(0, 5.0, 0, 9.2, 2.4, 12.2));
      chBalcony.push(part(5.0, 4.2, 0, 1.2, 0.9, 10.5));
      chRoof.push(part(0, 6.2 + 0.5 * 2.2, 0, 5.9, 2.2, 14.2));
      occupied.push({ x, z, r: 9 });
      if (chalets % 3 === 0) {
        const fx = x + Math.cos(yaw) * 9 * s;
        const fz = z - Math.sin(yaw) * 9 * s;
        addFlag(fx, terrainHeightAt(fx, fz) - 0.4, fz, yaw);
      }
      chalets++;
    }
    const roofGeo = new THREE.CylinderGeometry(1, 1, 1, 3);
    roofGeo.rotateX(-Math.PI / 2);
    addInstanced(unitBox, new THREE.MeshStandardMaterial({ color: 0x6d6a64, roughness: 0.92 }), chFound);
    addInstanced(unitBox, new THREE.MeshStandardMaterial({ color: 0xf1eee6, roughness: 0.85 }), chPlaster);
    addInstanced(unitBox, new THREE.MeshStandardMaterial({ map: createBarkTexture(), color: 0xc08a5a, roughness: 0.9 }), chTimber);
    addInstanced(unitBox, new THREE.MeshStandardMaterial({ color: 0x5a3a22, roughness: 0.9 }), chBalcony);
    addInstanced(roofGeo, new THREE.MeshStandardMaterial({ color: 0x4a3328, roughness: 0.88, flatShading: true }), chRoof);

    // Red-white-red banners along the main-straight outer fence (skipping grandstands)
    for (let i = 0; i < 150; i += 9) {
      const nd = nodes[i];
      const p = nd.pos.clone().addScaledVector(nd.right, nd.rightBarrierDist + 2.6);
      if (!clearOfTrack(p.x, p.z, 1.5) || !isFree(p.x, p.z, 1.5)) continue;
      addFlag(p.x, nd.pos.y - 1.5, p.z, Math.atan2(-nd.tangent.x, -nd.tangent.z) + Math.PI / 2);
    }
  } else if (isSilverstoneTrack) {
    // 12k. Union Flags along the Hamilton Straight spectator fence and the BRDC lawn at Woodcote
    for (const [from, to, side] of [[4, 66, -1], [416, 440, 1]] as const) {
      for (let i = from; i <= to; i += 6) {
        const nd = nodes[i];
        const p = nd.pos.clone().addScaledVector(nd.right, side * ((side === 1 ? nd.rightBarrierDist : nd.leftBarrierDist) + 2.6));
        if (!clearOfTrack(p.x, p.z, 1.5) || !isFree(p.x, p.z, 0.5)) continue;
        addFlag(p.x, nd.pos.y - 1.5, p.z, Math.atan2(-nd.tangent.x, -nd.tangent.z) + Math.PI / 2);
      }
    }
  } else if (isSuzukaTrack) {
    // 12l. Hinomaru flags along the Main Straight, First Curve and Hairpin spectator fences
    for (const [from, to, side] of [[2, 66, -1], [84, 116, -1], [428, 452, 1]] as const) {
      for (let i = from; i <= to; i += 8) {
        const nd = nodes[i];
        const p = nd.pos.clone().addScaledVector(nd.right, side * ((side === 1 ? nd.rightBarrierDist : nd.leftBarrierDist) + 2.6));
        if (!clearOfTrack(p.x, p.z, 1.5) || !isFree(p.x, p.z, 0.5)) continue;
        addFlag(p.x, nd.pos.y - 1.5, p.z, Math.atan2(-nd.tangent.x, -nd.tangent.z) + Math.PI / 2);
      }
    }
  } else {
    // 12j. Belgian / Monegasque flags along the Spa / Monaco main-straight outer fence (skipping grandstands)
    for (let i = 0; i < 120; i += 9) {
      const nd = nodes[i];
      const p = nd.pos.clone().addScaledVector(nd.right, nd.rightBarrierDist + 2.6);
      if (!clearOfTrack(p.x, p.z, 1.5) || !isFree(p.x, p.z, 1.5)) continue;
      addFlag(p.x, nd.pos.y - 1.5, p.z, Math.atan2(-nd.tangent.x, -nd.tangent.z) + Math.PI / 2);
    }
  }

  // 12g. Red/white tyre-wall stacks in front of the outer barrier at gravel-trap braking zones (both tracks)
  const tireMats: THREE.Matrix4[] = [];
  const tireCols: THREE.Color[] = [];
  const tireRed = new THREE.Color(0xd81920);
  const tireWhite = new THREE.Color(0xf2f4f7);
  const stackR = 0.37;
  for (const side of [-1, 1] as const) {
    for (let i = 0; i < n; i++) {
      const nd = nodes[i];
      const hasGravel =
        (side === 1 ? nd.rightRunoffType : nd.leftRunoffType) === 'gravel' ||
        (side === 1 ? nd.rightBarrierDist > nd.rightGravelFrom : nd.leftBarrierDist > nd.leftGravelFrom);
      if (!hasGravel) continue;
      // Outside of the corner (curvature sign opposite to side), looking ahead over the braking/turn-in zone
      let curvAvg = 0;
      for (let k = -6; k <= 12; k++) curvAvg += nodes[(i + k + n) % n].curvature;
      curvAvg /= 19;
      if (curvAvg * side > -0.003) continue;
      const nx = nodes[(i + 1) % n];
      const bd0 = (side === 1 ? nd.rightBarrierDist : nd.leftBarrierDist) + 0.12;
      const bd1 = (side === 1 ? nx.rightBarrierDist : nx.leftBarrierDist) + 0.12;
      const p0 = nd.pos.clone().addScaledVector(nd.right, side * bd0);
      const p1 = nx.pos.clone().addScaledVector(nx.right, side * bd1);
      const mid = p0.clone().lerp(p1, 0.5);
      if (!clearOfTrack(mid.x, mid.z, -0.5)) continue;
      const count = Math.max(1, Math.round(p0.distanceTo(p1) / (stackR * 2)));
      for (let c = 0; c < count; c++) {
        const t = (c + 0.5) / count;
        const x = p0.x + (p1.x - p0.x) * t;
        const y = p0.y + (p1.y - p0.y) * t;
        const z = p0.z + (p1.z - p0.z) * t;
        tireMats.push(composeMatrix(x, y - 0.14 + 0.575, z, 0, (i * 7 + c) * 1.3, 0));
        tireCols.push(Math.floor((tireMats.length - 1) / 2) % 2 === 0 ? tireRed : tireWhite);
      }
    }
  }
  addInstanced(
    new THREE.CylinderGeometry(stackR, stackR, 1.15, 10),
    new THREE.MeshStandardMaterial({ map: createTireStackTexture(), roughness: 0.85 }),
    tireMats,
    group,
    tireCols
  );

  // 12h. Marshal towers behind the outer barrier (both tracks)
  const mLegs: THREE.Matrix4[] = [];
  const mCabins: THREE.Matrix4[] = [];
  const mWindows: THREE.Matrix4[] = [];
  const mRoofs: THREE.Matrix4[] = [];
  for (let i = 30; i < n; i += 52) {
    const nd = nodes[i];
    const side: 1 | -1 = nd.curvature > 0 ? -1 : 1;
    const lat = (side === 1 ? nd.rightBarrierDist : nd.leftBarrierDist) + 3.2;
    const p = nd.pos.clone().addScaledVector(nd.right, side * lat);
    if (nd.isTunnel || !clearOfTrack(p.x, p.z, 2.4) || !isFree(p.x, p.z, 3)) continue;
    const base = composeMatrix(p.x, nd.pos.y - 2.0, p.z, 0, Math.atan2(-nd.tangent.x, -nd.tangent.z), 0);
    for (const lx of [-0.9, 0.9]) {
      for (const lz of [-0.9, 0.9]) mLegs.push(base.clone().multiply(composeMatrix(lx, 3.9, lz, 0, 0, 0, 0.14, 7.8, 0.14)));
    }
    mCabins.push(base.clone().multiply(composeMatrix(0, 8.8, 0, 0, 0, 0, 2.4, 2.0, 2.4)));
    mWindows.push(base.clone().multiply(composeMatrix(0, 9.05, 0, 0, 0, 0, 2.46, 0.8, 2.46)));
    mRoofs.push(base.clone().multiply(composeMatrix(0, 10.0, 0, 0, 0, 0, 3.0, 0.3, 3.0)));
    occupied.push({ x: p.x, z: p.z, r: 2.5 });
  }
  addInstanced(unitBox, steelMat, mLegs);
  addInstanced(unitBox, new THREE.MeshStandardMaterial({ color: 0xf1f3f6, roughness: 0.6 }), mCabins);
  addInstanced(unitBox, new THREE.MeshStandardMaterial({ color: 0x14222f, metalness: 0.5, roughness: 0.2 }), mWindows);
  addInstanced(unitBox, new THREE.MeshStandardMaterial({ color: 0xff7a00, roughness: 0.55 }), mRoofs);

  // 12i. Tall sponsor towers for skyline depth (both tracks)
  const sBodies: THREE.Matrix4[] = [];
  const sPlinths: THREE.Matrix4[] = [];
  const sCaps: THREE.Matrix4[] = [];
  for (const f of [0.05, 0.16, 0.3, 0.45, 0.6, 0.74, 0.86, 0.95]) {
    const nd = nodes[Math.floor(f * n) % n];
    const outside: 1 | -1 = nd.curvature > 0 ? -1 : 1;
    for (const side of [outside, -outside as 1 | -1]) {
      const lat = (side === 1 ? nd.rightBarrierDist : nd.leftBarrierDist) + 15;
      const p = nd.pos.clone().addScaledVector(nd.right, side * lat);
      if (!clearOfTrack(p.x, p.z, 10) || !isFree(p.x, p.z, 5) || inSea(p.x, p.z)) continue;
      const gy = terrainHeightAt(p.x, p.z);
      const yaw = Math.atan2(-nd.tangent.x, -nd.tangent.z);
      sBodies.push(composeMatrix(p.x, gy + 14, p.z, 0, yaw, 0, 3.4, 30, 3.4));
      sPlinths.push(composeMatrix(p.x, gy + 0.3, p.z, 0, yaw, 0, 4.6, 1.6, 4.6));
      sCaps.push(composeMatrix(p.x, gy + 29.4, p.z, 0, yaw, 0, 3.8, 0.8, 3.8));
      occupied.push({ x: p.x, z: p.z, r: 4 });
      break;
    }
  }
  addInstanced(unitBox, new THREE.MeshStandardMaterial({ map: createSponsorTowerTexture(displayName), roughness: 0.45 }), sBodies);
  addInstanced(unitBox, standShellMat, sPlinths);
  addInstanced(unitBox, new THREE.MeshStandardMaterial({ color: 0xe10600, emissive: 0x7a0000, roughness: 0.4 }), sCaps);

  // Austrian (RBR) / Belgian (Spa) / Monegasque (Monaco) / Union (Silverstone) / Japanese (Suzuka) banner flags; arrays stay empty on Monza
  addInstanced(new THREE.CylinderGeometry(0.07, 0.1, 1, 6), steelMat, flagPoleMats);
  const flagGeo = new THREE.PlaneGeometry(3.2, 2.1);
  flagGeo.translate(1.6, 0, 0);
  addInstanced(
    flagGeo,
    new THREE.MeshStandardMaterial({
      map: isSpaTrack
        ? createBelgianFlagTexture()
        : isMonacoTrack
          ? createMonacoFlagTexture()
          : isSilverstoneTrack
            ? createUnionFlagTexture()
            : isSuzukaTrack
              ? createJapaneseFlagTexture()
              : createAustrianFlagTexture(),
      side: THREE.DoubleSide,
      roughness: 0.8,
    }),
    flagMats
  );

  // --- 13. Circuit-Specific Distant Horizon: Alps, Ardennes ridges, Riviera cliffs, Northamptonshire treeline, Mt. Fuji ---
  group.add(
    buildSkyline(circuit.def.id, centerX, centerZ, circuit.boundsMin.y, (b) =>
      inSea(centerX + Math.cos(b) * 1400, centerZ + Math.sin(b) * 1400)
    )
  );

  if (isMonacoTrack) {
    // Monte Carlo's apartment towers terraced up the hillside above the circuit, their windows lit after dark
    const blocks: THREE.Matrix4[] = [];
    const blockCols: THREE.Color[] = [];
    const tints = [0xf3e8d2, 0xe9d3b4, 0xf7f3ea, 0xdcc6ad, 0xe6dccb].map((c) => new THREE.Color(c));
    for (let k = 0; k < 700 && blocks.length < 150; k++) {
      const ang = k * 2.39996;
      const rad = 260 + 1000 * jitter(k, 1);
      const x = centerX + Math.cos(ang) * rad;
      const z = centerZ + Math.sin(ang) * rad;
      if (inSea(x, z) || !clearOfTrack(x, z, 70) || !isFree(x, z, 15)) continue;
      const w = 15 + 13 * jitter(k, 2);
      const h = 34 + 62 * jitter(k, 3) ** 2;
      const y = groundY(x, z) - 10;
      blocks.push(composeMatrix(x, y + h / 2, z, 0, Math.atan2(-(z - centerZ), x - centerX) + 0.5 * jitter(k, 4), 0, w * 0.75, h, w));
      blockCols.push(tints[k % tints.length]);
      occupied.push({ x, z, r: 15 });
    }
    const windows = createTowerWindowTextures();
    const blockMat = new THREE.MeshStandardMaterial({
      map: windows.facade, emissiveMap: windows.lit, emissive: 0xffffff, emissiveIntensity: 0, roughness: 0.8,
    });
    addInstanced(unitBox, blockMat, blocks, group, blockCols);
    lightUpdaters.push((level) => {
      blockMat.emissiveIntensity = 1.3 * level;
      blockMat.color.setScalar(1 - 0.78 * level); // the hillside is far beyond the circuit's floodlights
    });
  } else if (isSilverstoneTrack) {
    // More of the old airfield: rows of arched hangars out on the flat horizon
    const farHangars: THREE.Matrix4[] = [];
    for (let k = 0; k < 14; k++) {
      const ang = 0.5 + Math.floor(k / 3) * 1.27 + (k % 3) * 0.055;
      const rad = terrainSize * 0.4;
      const x = centerX + Math.cos(ang) * rad;
      const z = centerZ + Math.sin(ang) * rad;
      if (!clearOfTrack(x, z, 120) || !isFree(x, z, 26)) continue;
      farHangars.push(composeMatrix(x, groundY(x, z) - 1, z, 0, -ang, 0, 64, 17, 24));
    }
    const hangarShell = new THREE.CylinderGeometry(1, 1, 1, 14, 1, false, -Math.PI / 2, Math.PI); // half barrel, +Z up
    hangarShell.rotateX(-Math.PI / 2);
    hangarShell.rotateY(Math.PI / 2);
    addInstanced(hangarShell, new THREE.MeshStandardMaterial({ color: 0x8a968f, roughness: 0.7, metalness: 0.25 }), farHangars);
  }

  function setStartLights(count: number) {
    startLamps.forEach((mat, i) => mat.color.setHex(i < count ? 0xff2115 : 0x361012));
  }
  return { group, racingLineMesh, updateDynamicRacingLine, setStartLights };
}
