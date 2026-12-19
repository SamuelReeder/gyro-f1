import * as THREE from 'three';
import { CarTelemetry } from '../sim/F1Physics';
import type { TireCompound } from '../sim/TireERSModel';
import { WHEEL_DETACH_THRESHOLD, type CarDamageState } from '../sim/DamageModel';

/** Nose cone damage at which the whole front wing assembly snaps off. */
const NOSE_DETACH_THRESHOLD = 0.78;
/** Front wing side damage at which that half snaps off; below it the wing sags, twists and flutters. */
const WING_DETACH_THRESHOLD = 0.78;
const WING_BEND_START = 0.25;

/**
 * Optional destructibility channels layered on top of CarDamageState. They are read defensively, so the car
 * renders correctly whether or not the simulation publishes them.
 */
interface ExtendedDamageFields {
  wheelDetachedFL?: boolean;
  wheelDetachedFR?: boolean;
  wheelDetachedRL?: boolean;
  wheelDetachedRR?: boolean;
  hangingWingLeft?: number; // 0..1
  hangingWingRight?: number;
  chassisBuckle?: number; // 0..1
}
type VisualDamage = CarDamageState & ExtendedDamageFields;

const { clamp, degToRad, smoothstep } = THREE.MathUtils;

// Carbon-ceramic brakes. Temperatures are normalised: 0 = ambient, 1 = peak stop from 300 km/h.
// The front axle does most of the braking, so it heats faster.
const BRAKE_HEAT_RATE_FRONT = 2.0; // 1/s at full pedal and 300 km/h
const BRAKE_HEAT_RATE_REAR = 1.2;
const BRAKE_GLOW_MAX = 2.8;
const BRAKE_COLOR_CHERRY = new THREE.Color(0x9c0a00);
const BRAKE_COLOR_FIERY = new THREE.Color(0xff3b00);
const BRAKE_DISC_RADIUS = 0.18;

// 2026 active aero (X-mode): how far each flap flattens from its high-downforce Z-mode angle
const REAR_FLAP_OPEN = degToRad(22);
const REAR_MID_FLAP_OPEN = degToRad(13);
const FRONT_FLAP_OPEN = degToRad(10);
const FRONT_WING_FLEX_RAD = 0.0355; // ~3 cm of droop at the endplate

const EXHAUST_GLOW_MAX = 2.2;

// 2026 stance: 1.90 m overall width on narrower tires, shorter wheelbase
const WHEEL_RADIUS = 0.36;
const FRONT_TIRE_WIDTH = 0.28;
const REAR_TIRE_WIDTH = 0.375;
const FRONT_WHEEL_X = 0.95 - FRONT_TIRE_WIDTH / 2;
const REAR_WHEEL_X = 0.95 - REAR_TIRE_WIDTH / 2;
const FRONT_AXLE_Z = -1.90;
const REAR_AXLE_Z = 1.5;
const SIDEWALL_INNER_R = 0.214;
const SIDEWALL_OUTER_R = 0.338;

const CORNER_DROP_DETACHED = 0.06; // m the chassis falls at a corner that lost its wheel
const CORNER_DROP_BENT = 0.018;

// Rear LED: red for rain / braking, cyan for ERS harvest / deploy
const LED_RED = new THREE.Color(0xff1408);
const LED_CYAN = new THREE.Color(0x00a8ff);
const LED_STROBE_INTENSITY = 1.7; // any brighter and ACES tone mapping bleaches the hue to white

const SCORCH_TINT = new THREE.Color(0x8f8075);
const WHITE = new THREE.Color(0xffffff);

export type CameraMode = 'tcam' | 'cockpit';
export type TeamLivery =
  | 'scuderia'
  | 'papaya'
  | 'silver'
  | 'bull'
  // Prestige unlockables
  | 'stealth-carbon'
  | 'championship-gold'
  | 'gulf-heritage'
  | 'monza-special';

/** Clearcoat paint response. Low metalness keeps the hue true; the clearcoat carries the sky reflections. */
interface PaintFinish {
  metalness: number;
  roughness: number;
  clearcoat: number;
  clearcoatRoughness: number;
}

const SHOWROOM_GLOSS: PaintFinish = { metalness: 0.22, roughness: 0.3, clearcoat: 1.0, clearcoatRoughness: 0.06 };
const DEEP_METALLIC: PaintFinish = { metalness: 0.45, roughness: 0.26, clearcoat: 1.0, clearcoatRoughness: 0.06 };
const SATIN_CARBON: PaintFinish = { metalness: 0.05, roughness: 0.58, clearcoat: 0.25, clearcoatRoughness: 0.5 };

/** One longitudinal band of the centre stripe (px on the nose canvas); a null colour leaves a gap. */
type StripeBand = readonly [color: string | null, width: number];

/** Per-team livery palette driving every procedural livery texture + solid livery/accent materials. */
interface LiveryPalette {
  dark: string; // shadowed flank tone
  base: string; // primary body colour (solid livery material)
  bright: string; // highlight / top shoulder tone
  stripe: string; // primary stripe
  accent: string; // pinstripe / trim
  accentMetalness: number;
  trim: string; // solid secondary parts: upper front flap, intake lips, Gurney
  text: string; // branding text on body colour
  noseTip: string | null; // null = exposed-carbon tip
  centerBands: readonly StripeBand[]; // nose + engine-cover centre stripe, left to right
  slash: readonly string[]; // diagonal shark-fin slash, front to rear
  flankStripes: readonly string[]; // sweeping engine-cover flank stripes (empty = none)
  finish: PaintFinish;
  exposedCarbon: boolean; // bodywork is bare twill instead of paint
  floorPaint: string | null; // null = bare carbon floor
  rim: string;
  caliper: string;
  suit: string;
  glove: string;
  helmetShell: string;
  helmetCrown: string;
  helmetCrest: string;
  wheelNut: string;
}

const classicBands = (stripe: string, accent: string): StripeBand[] => [
  [accent, 6],
  [null, 10],
  [stripe, 60],
  [null, 10],
  [accent, 6],
];

/** Fields shared by the starter liveries. */
const STARTER_DEFAULTS = {
  accentMetalness: 0.3,
  trim: '#f4f6fa',
  text: '#ffffff',
  noseTip: null,
  flankStripes: [],
  finish: SHOWROOM_GLOSS,
  exposedCarbon: false,
  floorPaint: null,
  rim: '#3a3f49',
  caliper: '#ff1919',
  helmetShell: '#ffffff',
} as const;

const LIVERY_PALETTES: Record<TeamLivery, LiveryPalette> = {
  scuderia: {
    ...STARTER_DEFAULTS,
    dark: '#8c060e',
    base: '#dc0c18',
    bright: '#e81220',
    stripe: '#f5f7fb',
    accent: '#f5c542',
    accentMetalness: 0.8,
    centerBands: classicBands('#f5f7fb', '#f5c542'),
    slash: ['#f5c542', '#f5f7fb'],
    suit: '#b80b15',
    glove: '#d90b18',
    helmetCrown: '#d90b18',
    helmetCrest: '#f5c542',
    wheelNut: '#e61018',
  },
  papaya: {
    ...STARTER_DEFAULTS,
    dark: '#b34f00',
    base: '#ff7300',
    bright: '#ff8a26',
    stripe: '#1b1f27',
    accent: '#22e5ff',
    centerBands: classicBands('#1b1f27', '#22e5ff'),
    slash: ['#22e5ff', '#1b1f27'],
    caliper: '#22c4e0',
    suit: '#e86400',
    glove: '#ff7300',
    helmetCrown: '#ff7300',
    helmetCrest: '#22e5ff',
    wheelNut: '#ff7300',
  },
  silver: {
    ...STARTER_DEFAULTS,
    dark: '#8e98a3',
    base: '#c8d2dc',
    bright: '#e4ebf2',
    stripe: '#00d2be',
    accent: '#00d2be',
    text: '#11141b',
    centerBands: classicBands('#00d2be', '#00d2be'),
    slash: ['#11141b', '#00d2be'],
    finish: DEEP_METALLIC,
    suit: '#1b1f27',
    glove: '#00d2be',
    helmetCrown: '#00d2be',
    helmetCrest: '#c8d2dc',
    wheelNut: '#00d2be',
  },
  bull: {
    ...STARTER_DEFAULTS,
    dark: '#0a1330',
    base: '#121f46',
    bright: '#1c2c5e',
    stripe: '#dc0c18',
    accent: '#facc15',
    noseTip: '#facc15',
    centerBands: classicBands('#dc0c18', '#facc15'),
    slash: ['#facc15', '#dc0c18'],
    suit: '#121f46',
    glove: '#121f46',
    helmetCrown: '#121f46',
    helmetCrest: '#facc15',
    wheelNut: '#facc15',
  },

  // Exposed matte weave, neon acid-lime and gloss black
  'stealth-carbon': {
    dark: '#0d0f13',
    base: '#1d2026',
    bright: '#2a2e36',
    stripe: '#050608',
    accent: '#c4ff00',
    accentMetalness: 0,
    trim: '#07080a',
    text: '#c4ff00',
    noseTip: '#07080a',
    centerBands: [['#c4ff00', 7], [null, 8], ['#050608', 64], [null, 8], ['#c4ff00', 7]],
    slash: ['#c4ff00', '#050608'],
    flankStripes: ['#c4ff00'],
    finish: SATIN_CARBON,
    exposedCarbon: true,
    floorPaint: null,
    rim: '#17191e',
    caliper: '#c4ff00',
    suit: '#16181d',
    glove: '#16181d',
    helmetShell: '#2a2e36',
    helmetCrown: '#0b0c0f',
    helmetCrest: '#c4ff00',
    wheelNut: '#c4ff00',
  },
  // Midnight obsidian and liquid 24k gold
  'championship-gold': {
    dark: '#040509',
    base: '#0b0d16',
    bright: '#161a28',
    stripe: '#f0b93a',
    accent: '#f0b93a',
    accentMetalness: 1,
    trim: '#e8ae2e',
    text: '#f6cd66',
    noseTip: '#e8ae2e',
    centerBands: [['#f0b93a', 12], [null, 9], ['#f0b93a', 58], [null, 9], ['#f0b93a', 12]],
    slash: ['#b98217', '#f0b93a', '#ffe19a'],
    flankStripes: ['#b98217', '#f0b93a', '#ffe19a'],
    finish: DEEP_METALLIC,
    exposedCarbon: false,
    floorPaint: null,
    rim: '#e0a42a',
    caliper: '#e0a42a',
    suit: '#10131d',
    glove: '#10131d',
    helmetShell: '#141824',
    helmetCrown: '#e0a42a',
    helmetCrest: '#ffe19a',
    wheelNut: '#f0b93a',
  },
  // Powder blue, racing orange centre stripe, dark navy floor
  'gulf-heritage': {
    dark: '#6fa6c4',
    base: '#8ec6e2',
    bright: '#a9d8ee',
    stripe: '#ff6a13',
    accent: '#0e2148',
    accentMetalness: 0.1,
    trim: '#ff6a13',
    text: '#0e2148',
    noseTip: '#ff6a13',
    centerBands: [['#0e2148', 9], ['#ff6a13', 116], ['#0e2148', 9]],
    slash: ['#0e2148', '#ff6a13', '#0e2148'],
    flankStripes: [],
    finish: SHOWROOM_GLOSS,
    exposedCarbon: false,
    floorPaint: '#0b1b40',
    rim: '#c9d0d8',
    caliper: '#ff6a13',
    suit: '#7fb8d6',
    glove: '#ff6a13',
    helmetShell: '#a9d8ee',
    helmetCrown: '#ff6a13',
    helmetCrest: '#0e2148',
    wheelNut: '#ff6a13',
  },
  // Deep Rosso Corsa, Italian tricolore, Modena yellow
  'monza-special': {
    dark: '#5e0207',
    base: '#a80410',
    bright: '#c20a17',
    stripe: '#f4f5f0',
    accent: '#ffd400',
    accentMetalness: 0.1,
    trim: '#ffd400',
    text: '#ffffff',
    noseTip: null,
    centerBands: [['#ffd400', 6], [null, 9], ['#009246', 34], ['#f4f5f0', 34], ['#e32636', 34], [null, 9], ['#ffd400', 6]],
    slash: ['#009246', '#f4f5f0', '#e32636'],
    flankStripes: ['#009246', '#f4f5f0', '#e32636'],
    finish: SHOWROOM_GLOSS,
    exposedCarbon: false,
    floorPaint: null,
    rim: '#b99a3a',
    caliper: '#ffd400',
    suit: '#a80410',
    glove: '#a80410',
    helmetShell: '#ffffff',
    helmetCrown: '#a80410',
    helmetCrest: '#ffd400',
    wheelNut: '#ffd400',
  },
};

interface LiveryTextureSet {
  nose: THREE.CanvasTexture;
  engine: THREE.CanvasTexture;
  finL: THREE.CanvasTexture;
  finR: THREE.CanvasTexture;
  sidepod: THREE.CanvasTexture;
  endplateL: THREE.CanvasTexture;
  endplateR: THREE.CanvasTexture;
  drs: THREE.CanvasTexture;
  helmet: THREE.CanvasTexture;
}

function createLiveryTextureSet(p: LiveryPalette): LiveryTextureSet {
  return {
    nose: createLiveryNoseTexture(p),
    engine: createEngineCoverTexture(p),
    finL: createSharkFinTexture(false, p),
    finR: createSharkFinTexture(true, p),
    sidepod: createSidepodLiveryTexture(p),
    endplateL: createRearEndplateTexture(false, p),
    endplateR: createRearEndplateTexture(true, p),
    drs: createDrsFlapTexture(p),
    helmet: createHelmetTexture(p),
  };
}

interface SmokePuff {
  mesh: THREE.Mesh;
  vx: number;
  vy: number;
  vz: number;
  life: number;
  maxLife: number;
}

interface FuselageStation {
  z: number;
  cx: number;
  cy: number;
  halfW: number;
  topH: number;
  botH: number;
  topExp: number; // superellipse exponent: 2 = ellipse, >2 = fuller/squircle, <2 = peaked
  botExp: number;
}

interface SidepodStation {
  z: number;
  inboardX: number; // magnitude (>= 0)
  outboardX: number; // magnitude (> inboardX)
  botY: number;
  midY: number;
  topY: number;
  undercutIn: number; // inward carve at lower outboard edge (0..1)
  topGully: number; // downwash dip along upper surface
}

interface WingElementSpec {
  halfSpan: number;
  spanSegments: number;
  chordCenter: number;
  chordTip: number;
  thickness: number;
  camber: number;
  aoaCenter: number; // rad: positive = nose down (trailing edge higher)
  aoaTip: number;
  yCenter: number;
  yArch: number; // + rises toward tips, - dips toward tips
  yMidDip?: number; // subtle spoon dip near mid-span
  zCenter: number;
  zSweep: number; // + sweeps rearward toward tips
  zPivot?: number; // optional hinge Z offset (for DRS flap)
  yPivot?: number; // optional hinge Y offset (for DRS flap)
}

// ============================================================================
// Procedural High-Resolution PBR Textures (2026 Livery, Twill Carbon, Pirelli)
// ============================================================================

interface CarbonMaps {
  albedo: THREE.CanvasTexture;
  normal: THREE.CanvasTexture;
  roughness: THREE.CanvasTexture;
}
let carbonMapCache: CarbonMaps | null = null;

/**
 * 2x2 twill carbon weave as matching albedo / normal / roughness maps, generated once per page. Each tow is a
 * shallow half-cylinder, so warp and weft catch the light in different directions like real cloth.
 */
function getCarbonMaps(): CarbonMaps {
  if (carbonMapCache) return carbonMapCache;
  const S = 256;
  const CELL = 16;
  const makeTexture = (shade: (x: number, y: number, out: [number, number, number]) => void, srgb: boolean) => {
    const canvas = document.createElement('canvas');
    canvas.width = S;
    canvas.height = S;
    const ctx = canvas.getContext('2d')!;
    const img = ctx.createImageData(S, S);
    const px: [number, number, number] = [0, 0, 0];
    for (let y = 0; y < S; y++) {
      for (let x = 0; x < S; x++) {
        shade(x, y, px);
        const o = (y * S + x) * 4;
        img.data[o] = px[0];
        img.data[o + 1] = px[1];
        img.data[o + 2] = px[2];
        img.data[o + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    const tex = new THREE.CanvasTexture(canvas);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(10, 10);
    tex.anisotropy = 8;
    if (srgb) tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  };
  const isWarp = (x: number, y: number) => (Math.floor(x / CELL) + Math.floor(y / CELL)) % 4 < 2;
  // -1..1 position across the tow the pixel belongs to
  const across = (x: number, y: number) => (((isWarp(x, y) ? y : x) % CELL) / (CELL - 1)) * 2 - 1;
  const fibre = (x: number, y: number) => Math.sin((isWarp(x, y) ? y : x) * 2.4) * 2;

  carbonMapCache = {
    albedo: makeTexture((x, y, out) => {
      const a = across(x, y);
      const v = (isWarp(x, y) ? 40 : 25) * (1 - 0.5 * a * a * a * a) + fibre(x, y);
      out[0] = v;
      out[1] = v * 1.04;
      out[2] = v * 1.12;
    }, true),
    normal: makeTexture((x, y, out) => {
      const tilt = across(x, y) * 0.5;
      const warp = isWarp(x, y);
      const inv = 127.5 / Math.sqrt(1 + tilt * tilt);
      out[0] = 127.5 + (warp ? 0 : tilt * inv);
      out[1] = 127.5 - (warp ? tilt * inv : 0); // canvas y runs opposite to v
      out[2] = 127.5 + inv;
    }, false),
    roughness: makeTexture((x, y, out) => {
      const a = across(x, y);
      const v = 170 + (isWarp(x, y) ? 0 : 34) + 50 * a * a * a * a + fibre(x, y) * 4;
      out[0] = out[1] = out[2] = Math.min(255, v);
    }, false),
  };
  return carbonMapCache;
}

/** Fills the canvas with the livery's base coat: the given paint gradient, or shaded bare twill. */
function fillBodywork(
  ctx: CanvasRenderingContext2D,
  p: LiveryPalette,
  paint: CanvasGradient | string,
  twillCell = 4
): void {
  const { width, height } = ctx.canvas;
  ctx.fillStyle = p.exposedCarbon ? createTwillPattern(ctx, twillCell) : paint;
  ctx.fillRect(0, 0, width, height);
}

/** Longitudinal centre stripe made of parallel bands, widening from scale s0 at y0 to s1 at y1. */
function drawCenterBands(
  ctx: CanvasRenderingContext2D,
  p: LiveryPalette,
  cx: number,
  y0: number,
  s0: number,
  y1: number,
  s1: number
): void {
  let x = 0;
  for (const band of p.centerBands) x -= band[1] / 2;
  for (const [color, width] of p.centerBands) {
    if (color) {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(cx + x * s0, y0);
      ctx.lineTo(cx + (x + width) * s0, y0);
      ctx.lineTo(cx + (x + width) * s1, y1);
      ctx.lineTo(cx + x * s1, y1);
      ctx.closePath();
      ctx.fill();
    }
    x += width;
  }
}

/** Recessed cooling gill: dark slot with a lit lower lip. */
function drawLouver(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number): void {
  ctx.fillStyle = '#07080b';
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, h / 2);
  ctx.fill();
  ctx.fillStyle = 'rgba(255,255,255,0.28)';
  ctx.fillRect(x + h / 2, y + h, w - h, 1.5);
}

function createLiveryNoseTexture(p: LiveryPalette): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 1024;
  const ctx = canvas.getContext('2d')!;

  // Team-colour gradient with exposed-carbon outer flanks
  const baseGrad = ctx.createLinearGradient(0, 0, 512, 0);
  baseGrad.addColorStop(0.0, '#161920');
  baseGrad.addColorStop(0.08, '#1b1f27');
  baseGrad.addColorStop(0.1, p.dark);
  baseGrad.addColorStop(0.26, p.base);
  baseGrad.addColorStop(0.5, p.bright);
  baseGrad.addColorStop(0.74, p.base);
  baseGrad.addColorStop(0.9, p.dark);
  baseGrad.addColorStop(0.92, '#1b1f27');
  baseGrad.addColorStop(1.0, '#161920');
  fillBodywork(ctx, p, baseGrad);

  drawCenterBands(ctx, p, 256, 70, 0.55, 1024, 1);

  // Nose tip cap
  const tip = p.noseTip ?? '#171b22';
  const tipGrad = ctx.createLinearGradient(0, 0, 0, 118);
  tipGrad.addColorStop(0, tip);
  tipGrad.addColorStop(0.9, tip);
  tipGrad.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = tipGrad;
  ctx.fillRect(0, 0, 512, 118);

  // Cooling louvres near the survival cell
  for (let i = 0; i < 5; i++) {
    drawLouver(ctx, 104, 752 + i * 24, 74, 9);
    drawLouver(ctx, 334, 752 + i * 24, 74, 9);
  }

  // Race number "18" badge on the upper nose cone (upright from T-Cam & front)
  ctx.save();
  ctx.fillStyle = '#11141b';
  ctx.beginPath();
  ctx.roundRect(184, 340, 144, 148, 16);
  ctx.fill();
  ctx.strokeStyle = p.accent;
  ctx.lineWidth = 5;
  ctx.stroke();

  ctx.fillStyle = '#ffffff';
  ctx.font = '900 84px system-ui, -apple-system, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('18', 256, 418);

  // Sponsor marks either side of the centre stripe
  ctx.fillStyle = p.text;
  ctx.font = 'italic 900 34px system-ui, -apple-system, sans-serif';
  ctx.fillText('APEX', 148, 655);
  ctx.fillText('180', 364, 655);
  ctx.font = '800 17px system-ui, -apple-system, sans-serif';
  ctx.fillText('P-ZERO', 148, 688);
  ctx.fillText('P-ZERO', 364, 688);
  ctx.restore();

  // Crest chevron near the nose tip
  ctx.fillStyle = p.accent;
  ctx.beginPath();
  ctx.moveTo(256, 145);
  ctx.lineTo(286, 185);
  ctx.lineTo(272, 185);
  ctx.lineTo(256, 164);
  ctx.lineTo(240, 185);
  ctx.lineTo(226, 185);
  ctx.closePath();
  ctx.fill();

  // Nose-box joint, vanity panel and bulkhead seams with their fasteners
  for (const y of [300, 560, 900]) {
    drawPanelSeam(ctx, [[60, y + 14], [256, y], [452, y + 14]]);
    for (const x of [120, 176, 336, 392]) drawDzus(ctx, x, y + 22, 3.5);
  }
  drawPanelSeam(ctx, [[92, 300], [84, 1010]]);
  drawPanelSeam(ctx, [[420, 300], [428, 1010]]);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

/**
 * Engine cover livery, wrapped around the loft: x = 0 right (+X) flank, 256 spine, 512 left flank, 768 underside;
 * y runs front to rear.
 */
function createEngineCoverTexture(p: LiveryPalette): THREE.CanvasTexture {
  const S = 1024;
  const SPINE = 256;
  const canvas = document.createElement('canvas');
  canvas.width = S;
  canvas.height = S;
  const ctx = canvas.getContext('2d')!;

  const grad = ctx.createLinearGradient(0, 0, S, 0);
  grad.addColorStop(0, p.base);
  grad.addColorStop(0.25, p.bright);
  grad.addColorStop(0.5, p.base);
  grad.addColorStop(0.75, p.dark);
  grad.addColorStop(1, p.base);
  fillBodywork(ctx, p, grad, 5);

  // Exposed-carbon heat shield around the tail
  ctx.fillStyle = createTwillPattern(ctx, 5);
  ctx.fillRect(0, 905, S, S - 905);
  ctx.fillStyle = p.accent;
  ctx.fillRect(0, 898, S, 7);

  drawCenterBands(ctx, p, SPINE, 110, 1.1, 900, 0.6); // the airbox hides its front edge

  // Sweeping flank stripes, mirrored about the spine
  const stripeW = p.flankStripes.length > 1 ? 24 : 12;
  for (const dir of [-1, 1]) {
    p.flankStripes.forEach((color, i) => {
      const d = i * stripeW;
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(SPINE + dir * (96 + d), 0);
      ctx.bezierCurveTo(SPINE + dir * (94 + d), 600, SPINE + dir * (104 + d), 700, SPINE + dir * (232 + d), 898);
      ctx.lineTo(SPINE + dir * (232 + d + stripeW), 898);
      ctx.bezierCurveTo(
        SPINE + dir * (104 + d + stripeW), 700,
        SPINE + dir * (94 + d + stripeW), 600,
        SPINE + dir * (96 + d + stripeW), 0
      );
      ctx.closePath();
      ctx.fill();
    });
  }

  for (const dir of [-1, 1]) {
    // Cooling gills on the rear flank
    for (let i = 0; i < 8; i++) drawLouver(ctx, SPINE + dir * 130 - 42, 610 + i * 27, 84, 10);
    // Panel joints and fasteners
    drawPanelSeam(ctx, [[SPINE + dir * 84, 20], [SPINE + dir * 84, 890]]);
    for (let y = 60; y < 880; y += 92) drawDzus(ctx, SPINE + dir * 94, y, 4);
  }
  for (const y of [250, 560]) drawPanelSeam(ctx, [[0, y], [512, y]]);

  // Flank branding reads front-to-rear on the left side and rear-to-front on the right
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = 'italic 900 60px system-ui, -apple-system, sans-serif';
  ctx.fillStyle = p.text;
  for (const dir of [-1, 1]) {
    ctx.save();
    ctx.transform(0, dir, dir, 0, SPINE + dir * 206, 405);
    ctx.fillText('GYRO F1', 0, 0);
    ctx.restore();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.anisotropy = 8;
  return tex;
}

// --- Shared livery detailing helpers (panel seams, Dzus fasteners, twill pattern, side-correct text) ---
function drawPanelSeam(ctx: CanvasRenderingContext2D, pts: Array<[number, number]>): void {
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  // Recessed shadow line + offset specular highlight lip
  const passes: Array<[string, number, number]> = [
    ['rgba(0,0,0,0.5)', 2.5, 0],
    ['rgba(255,255,255,0.16)', 1, 1.6],
  ];
  for (const [style, width, off] of passes) {
    ctx.strokeStyle = style;
    ctx.lineWidth = width;
    ctx.beginPath();
    pts.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x + off, y + off) : ctx.lineTo(x + off, y + off)));
    ctx.stroke();
  }
  ctx.restore();
}

function drawDzus(ctx: CanvasRenderingContext2D, x: number, y: number, r: number): void {
  ctx.save();
  ctx.fillStyle = 'rgba(0,0,0,0.55)';
  ctx.beginPath();
  ctx.arc(x, y, r * 1.35, 0, Math.PI * 2);
  ctx.fill();
  const g = ctx.createRadialGradient(x - r * 0.3, y - r * 0.3, r * 0.1, x, y, r);
  g.addColorStop(0, '#dfe3ea');
  g.addColorStop(1, '#5b616c');
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
  // Quarter-turn slot
  ctx.strokeStyle = '#23262d';
  ctx.lineWidth = Math.max(1, r * 0.35);
  ctx.beginPath();
  ctx.moveTo(x - r * 0.7, y + r * 0.25);
  ctx.lineTo(x + r * 0.7, y - r * 0.25);
  ctx.stroke();
  ctx.restore();
}

function createTwillPattern(ctx: CanvasRenderingContext2D, cell = 4): CanvasPattern | string {
  const tile = document.createElement('canvas');
  tile.width = cell * 4;
  tile.height = cell * 4;
  const t = tile.getContext('2d')!;
  for (let row = 0; row < 4; row++) {
    for (let col = 0; col < 4; col++) {
      t.fillStyle = (col + row) % 4 < 2 ? '#21252e' : '#13161c';
      t.fillRect(col * cell, row * cell, cell, cell);
    }
  }
  return ctx.createPattern(tile, 'repeat') ?? '#171a21';
}

/** Draws text; when `mirror` is set the glyphs are pre-mirrored so they read correctly on a mirrored decal. */
function fillLiveryText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  mirror: boolean,
  scaleX = 1,
  flipY = false
): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(mirror ? -scaleX : scaleX, flipY ? -1 : 1);
  ctx.fillText(text, 0, 0);
  ctx.restore();
}

/**
 * Dorsal shark-fin decal mapped in fin-shape space (x = car z 0.46..1.82, y = car y 0.56..1.08) so the
 * livery is clipped exactly to the fin silhouette. `mirrorText` is used for the +X (mirrored) decal.
 */
function createSharkFinTexture(mirrorText: boolean, p: LiveryPalette): THREE.CanvasTexture {
  const W = 1024;
  const H = 392;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;
  const px = (z: number) => ((z - 0.46) / 1.36) * W;
  const py = (y: number) => (1 - (y - 0.56) / 0.52) * H;

  const grad = ctx.createLinearGradient(0, 0, 0, H);
  grad.addColorStop(0, p.bright);
  grad.addColorStop(0.6, p.base);
  grad.addColorStop(1, p.dark);
  fillBodywork(ctx, p, grad);

  // Diagonal livery slash
  const SLASH_W = 0.036;
  p.slash.forEach((color, i) => {
    const z = 1.08 + i * SLASH_W;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(px(z), 0);
    ctx.lineTo(px(z + SLASH_W), 0);
    ctx.lineTo(px(z + SLASH_W - 0.2), H);
    ctx.lineTo(px(z - 0.2), H);
    ctx.closePath();
    ctx.fill();
  });

  // Pinstripe tracing the fin's upper edge
  ctx.strokeStyle = p.accent;
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.moveTo(px(0.46), py(1.045));
  ctx.quadraticCurveTo(px(0.82), py(1.065), px(1.3), py(0.995));
  ctx.lineTo(px(1.46), py(0.955));
  ctx.stroke();

  // Race number on the tall rear half, sponsor on the slim front half
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = 'italic 900 118px system-ui, -apple-system, sans-serif';
  ctx.fillStyle = 'rgba(0,0,0,0.35)';
  fillLiveryText(ctx, '18', px(1.33) + 4, py(0.885) + 4, mirrorText);
  ctx.fillStyle = p.text;
  fillLiveryText(ctx, '18', px(1.33), py(0.885), mirrorText);
  ctx.font = 'italic 900 40px system-ui, -apple-system, sans-serif';
  fillLiveryText(ctx, 'GYRO F1', px(0.86), py(1.0), mirrorText);

  // Service seam with Dzus fasteners
  drawPanelSeam(ctx, [[px(1.19), py(1.0)], [px(1.19), py(0.7)]]);
  for (let i = 0; i < 5; i++) drawDzus(ctx, px(1.19) + 10, py(0.98) + i * 36, 4);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  tex.repeat.set(1 / 1.36, 1 / 0.52);
  tex.offset.set(-0.46 / 1.36, -0.56 / 0.52);
  return tex;
}

/** Whether a colour reads as light, for picking legible text against it or on a dark badge. */
function isLightColor(css: string): boolean {
  return new THREE.Color(css).getHSL({ h: 0, s: 0, l: 0 }, THREE.SRGBColorSpace).l > 0.3;
}

function createHelmetTexture(p: LiveryPalette): THREE.CanvasTexture {
  // SphereGeometry UV: u = 0 (-X) -> 0.25 (back, +Z) -> 0.5 (+X) -> 0.75 (visor, -Z); v = 1 at crown
  const W = 1024;
  const H = 512;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = p.helmetShell;
  ctx.fillRect(0, 0, W, H);

  // Team-colour crown with flowing side swooshes toward the visor
  ctx.fillStyle = p.helmetCrown;
  ctx.fillRect(0, 0, W, 118);
  for (const cx of [256, 768]) {
    ctx.beginPath();
    ctx.moveTo(cx - 260, 118);
    ctx.quadraticCurveTo(cx, 250, cx + 260, 118);
    ctx.closePath();
    ctx.fill();
  }

  // Gold + carbon pinstripes under the crown
  ctx.strokeStyle = p.accent;
  ctx.lineWidth = 9;
  ctx.beginPath();
  ctx.moveTo(0, 124);
  for (const cx of [256, 768]) {
    ctx.lineTo(cx - 260, 124);
    ctx.quadraticCurveTo(cx, 262, cx + 260, 124);
  }
  ctx.lineTo(W, 124);
  ctx.stroke();
  ctx.strokeStyle = '#181c24';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(0, 136);
  for (const cx of [256, 768]) {
    ctx.lineTo(cx - 262, 136);
    ctx.quadraticCurveTo(cx, 276, cx + 262, 136);
  }
  ctx.lineTo(W, 136);
  ctx.stroke();

  // Team crest star on the crown (rear-top, visible from the T-Cam)
  ctx.fillStyle = p.helmetCrest;
  ctx.beginPath();
  for (let i = 0; i < 10; i++) {
    const a = -Math.PI / 2 + (i * Math.PI) / 5;
    const r = i % 2 === 0 ? 34 : 14;
    const x = 256 + Math.cos(a) * r;
    const y = 62 + Math.sin(a) * r;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
  ctx.fill();

  // Rear race number "18" (u = 0.25)
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = 'italic 900 112px system-ui, -apple-system, sans-serif';
  ctx.lineWidth = 8;
  ctx.strokeStyle = p.helmetCrest;
  ctx.strokeText('18', 256, 318);
  ctx.fillStyle = p.helmetCrown;
  ctx.fillText('18', 256, 318);

  // Side sponsor branding (wraps the u = 0/1 seam on -X, centred at u = 0.5 on +X)
  ctx.font = 'italic 900 46px system-ui, -apple-system, sans-serif';
  ctx.fillStyle = isLightColor(p.helmetShell) ? '#181c24' : p.helmetCrest;
  for (const x of [0, 512, W]) ctx.fillText('GYRO F1', x, 300);

  // Chin band with crest-colour trim
  ctx.fillStyle = p.helmetCrown;
  ctx.fillRect(0, 404, W, 108);
  ctx.fillStyle = p.helmetCrest;
  ctx.fillRect(0, 396, W, 8);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

function createTireTreadTexture(intermediate = false): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#181a1f';
  ctx.fillRect(0, 0, 256, 256);

  // Realistic F1 slick heat-marbling & scrubbing grain (makes spin super readable)
  for (let y = 0; y < 256; y += 3) {
    const band = Math.sin(y * 0.22) * 5 + Math.cos(y * 0.67) * 3;
    const v = Math.round(23 + band);
    ctx.fillStyle = `rgb(${v},${v + 1},${v + 3})`;
    ctx.fillRect(0, y, 256, 3);
  }

  // Deterministic rubber pickup specks & wear bands
  for (let i = 0; i < 180; i++) {
    const x = (i * 73) % 256;
    const y = (i * 137) % 256;
    const w = 4 + (i % 9);
    const h = 2 + (i % 4);
    ctx.fillStyle = i % 2 === 0 ? 'rgba(10,11,14,0.48)' : 'rgba(46,49,56,0.32)';
    ctx.fillRect(x, y, w, h);
  }

  // Lathe UVs run around the tyre in U and across the crown in V.
  for (const side of [-1, 1]) {
    ctx.fillStyle = 'rgba(8,9,12,0.42)';
    ctx.fillRect(0, side < 0 ? 0 : 196, 256, 60);
  }
  if (intermediate) {
    // Continuous rain channels and staggered drainage sipes. Tile across
    // the seam and use the same height pattern for grazing highlights.
    for (const side of [-1, 1]) {
      ctx.fillStyle = '#030405';
      ctx.fillRect(0, 126 + side * 14, 256, 4);
      for (let i = -1; i < 9; i++) {
        const x = 32 * i + (side === 1 ? 12 : 0);
        ctx.beginPath();
        ctx.moveTo(x, 128 + side * 3);
        ctx.quadraticCurveTo(x + 17, 128 + side * 19, x + 20, 128 + side * 55);
        ctx.strokeStyle = '#373a3d';
        ctx.lineWidth = 6;
        ctx.stroke();
        ctx.strokeStyle = '#050608';
        ctx.lineWidth = 4;
        ctx.stroke();
      }
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.repeat.set(6, 1);
  tex.anisotropy = 4;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Pirelli sidewall stripe colours (Soft RED / Medium YELLOW / Hard WHITE / wet Intermediate GREEN). */
type SidewallKey = TireCompound | 'inter';
const COMPOUND_STRIPE_COLOR: Record<SidewallKey, string> = {
  soft: '#ef1a22',
  medium: '#facc15',
  hard: '#f2f5fa',
  inter: '#18b84e',
};

function createPirelliSidewallTexture(stripeColor: string): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext('2d')!;
  const cx = 256;
  const cy = 256;

  // Matte rubber sidewall base
  ctx.fillStyle = '#17181c';
  ctx.fillRect(0, 0, 512, 512);

  // Subtle concentric mould ribs
  ctx.strokeStyle = '#23262e';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.arc(cx, cy, 232, 0, Math.PI * 2);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(cx, cy, 178, 0, Math.PI * 2);
  ctx.stroke();

  // Iconic Pirelli compound-coloured circular arcs (2 opposing high-contrast segments)
  ctx.strokeStyle = stripeColor;
  ctx.lineWidth = 22;
  ctx.lineCap = 'butt';
  ctx.beginPath();
  ctx.arc(cx, cy, 206, -0.58, 0.58);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(cx, cy, 206, Math.PI - 0.58, Math.PI + 0.58);
  ctx.stroke();

  // Crisp white opposing P ZERO accent bars
  ctx.strokeStyle = '#f5f7fb';
  ctx.lineWidth = 13;
  ctx.beginPath();
  ctx.arc(cx, cy, 206, Math.PI * 0.5 - 0.42, Math.PI * 0.5 + 0.42);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(cx, cy, 206, -Math.PI * 0.5 - 0.42, -Math.PI * 0.5 + 0.42);
  ctx.stroke();

  // Curved "PIRELLI" & "P ZERO" white/red sidewall typography
  const drawArcText = (text: string, radius: number, startAngle: number, step: number, color: string) => {
    ctx.save();
    ctx.fillStyle = color;
    ctx.font = '900 18px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const half = ((text.length - 1) * step) / 2;
    for (let i = 0; i < text.length; i++) {
      const a = startAngle - half + i * step;
      ctx.save();
      ctx.translate(cx + Math.cos(a) * radius, cy + Math.sin(a) * radius);
      ctx.rotate(a + Math.PI / 2);
      ctx.fillText(text[i], 0, 0);
      ctx.restore();
    }
    ctx.restore();
  };

  drawArcText('PIRELLI', 206, 0, 0.11, '#ffffff');
  drawArcText('PIRELLI', 206, Math.PI, 0.11, '#ffffff');
  drawArcText('P ZERO', 206, Math.PI * 0.5, 0.11, '#11141a');
  drawArcText('P ZERO', 206, -Math.PI * 0.5, 0.11, '#11141a');

  // Inner 18-inch rim boundary ring
  ctx.beginPath();
  ctx.arc(cx, cy, 162, 0, Math.PI * 2);
  ctx.fillStyle = '#12151c';
  ctx.fill();
  ctx.strokeStyle = '#303644';
  ctx.lineWidth = 5;
  ctx.stroke();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/**
 * Sidepod livery. Sidepod UVs: u runs along the car (mirrored per side so text always reads correctly,
 * centred at z ~ -0.70 near the inlet where it is visible from the T-Cam); v wraps the section
 * 0 = floor seam, 0.25 = outboard flank, 0.5 = top, 0.75 = inboard, 1 = floor seam.
 * Layout is mirror-symmetric about the canvas centre and the edge columns are plain bands (clamped).
 */
function createSidepodLiveryTexture(p: LiveryPalette): THREE.CanvasTexture {
  const W = 1024;
  const H = 512;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;
  const yv = (v: number) => (1 - v) * H;
  const cx = W / 2;

  // Team-colour body with brighter top shoulder
  const base = ctx.createLinearGradient(0, 0, 0, H);
  base.addColorStop(0, p.dark);
  base.addColorStop(0.3, p.base);
  base.addColorStop(0.5, p.bright);
  base.addColorStop(0.7, p.base);
  base.addColorStop(1, p.dark);
  fillBodywork(ctx, p, base);

  // Exposed-carbon undercut & floor junction bands
  ctx.fillStyle = createTwillPattern(ctx, 4);
  ctx.fillRect(0, yv(0.2), W, H - yv(0.2));
  ctx.fillRect(0, 0, W, yv(0.86));

  // Gold + white pinstripes above the undercut
  ctx.fillStyle = p.accent;
  ctx.fillRect(0, yv(0.212), W, 5);
  ctx.fillStyle = p.stripe;
  ctx.fillRect(0, yv(0.226), W, 3);

  // Panel seams: shoulder seam, top seam, and two bodywork joints (symmetric about centre)
  drawPanelSeam(ctx, [[cx - 340, yv(0.44)], [cx + 340, yv(0.44)]]);
  drawPanelSeam(ctx, [[cx - 340, yv(0.6)], [cx + 340, yv(0.6)]]);
  for (const dx of [-150, 150, -340, 340]) {
    drawPanelSeam(ctx, [[cx + dx, yv(0.22)], [cx + dx, yv(0.84)]]);
  }

  // Dzus fasteners along the seams
  for (let x = cx - 320; x <= cx + 320; x += 58) {
    drawDzus(ctx, x, yv(0.44) - 9, 4);
    drawDzus(ctx, x, yv(0.6) + 9, 4);
  }
  for (const dx of [-150, 150]) {
    for (let v = 0.26; v < 0.82; v += 0.07) drawDzus(ctx, cx + dx + (dx > 0 ? 10 : -10), yv(v), 4);
  }

  // Branding: GYRO F1 on the outboard shoulder, P-ZERO tag on the top surface
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = 'italic 900 46px system-ui, -apple-system, sans-serif';
  ctx.fillStyle = 'rgba(0,0,0,0.3)';
  ctx.fillText('GYRO F1', cx + 3, yv(0.33) + 3);
  ctx.fillStyle = p.text;
  ctx.fillText('GYRO F1', cx, yv(0.33));

  ctx.fillStyle = '#11141b';
  ctx.beginPath();
  ctx.roundRect(cx - 78, yv(0.52) - 20, 156, 40, 8);
  ctx.fill();
  ctx.strokeStyle = p.accent;
  ctx.lineWidth = 3;
  ctx.stroke();
  ctx.fillStyle = isLightColor(p.accent) ? p.accent : p.stripe;
  ctx.font = '900 28px system-ui, -apple-system, sans-serif';
  ctx.fillText('P-ZERO', cx, yv(0.52) + 1);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/**
 * Rear wing endplate livery in endplate-shape space (x 0..0.44 front->rear, y 0..0.76).
 * `mirrorText` for the right (+X) endplate whose outboard face shows the texture mirrored.
 */
function createRearEndplateTexture(mirrorText: boolean, p: LiveryPalette): THREE.CanvasTexture {
  const W = 512;
  const H = 884;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;
  const px = (x: number) => (x / 0.44) * W;
  const py = (y: number) => (1 - y / 0.76) * H;

  fillBodywork(ctx, p, p.base, 5);

  // Exposed-carbon lower section with a raked white/gold transition
  ctx.fillStyle = createTwillPattern(ctx, 5);
  ctx.beginPath();
  ctx.moveTo(0, py(0.4));
  ctx.lineTo(W, py(0.3));
  ctx.lineTo(W, H);
  ctx.lineTo(0, H);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = p.stripe;
  ctx.beginPath();
  ctx.moveTo(0, py(0.42));
  ctx.lineTo(W, py(0.32));
  ctx.lineTo(W, py(0.3));
  ctx.lineTo(0, py(0.4));
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = p.accent;
  ctx.beginPath();
  ctx.moveTo(0, py(0.435));
  ctx.lineTo(W, py(0.335));
  ctx.lineTo(W, py(0.327));
  ctx.lineTo(0, py(0.427));
  ctx.closePath();
  ctx.fill();

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = p.text;
  ctx.font = 'italic 900 84px system-ui, -apple-system, sans-serif';
  fillLiveryText(ctx, 'APEX', px(0.22), py(0.6), mirrorText);
  ctx.font = 'italic 900 64px system-ui, -apple-system, sans-serif';
  fillLiveryText(ctx, '180', px(0.24), py(0.51), mirrorText);
  ctx.fillStyle = p.accent;
  ctx.font = '900 54px system-ui, -apple-system, sans-serif';
  fillLiveryText(ctx, '#18', px(0.22), py(0.69), mirrorText);
  ctx.fillStyle = '#ffffff'; // sits on the exposed-carbon lower section
  ctx.font = '800 34px system-ui, -apple-system, sans-serif';
  fillLiveryText(ctx, 'P-ZERO', px(0.21), py(0.17), mirrorText);

  // Structural seam + Dzus fasteners along the trailing edge and carbon split line
  drawPanelSeam(ctx, [[px(0.33), py(0.06)], [px(0.35), py(0.7)]]);
  for (let y = 0.1; y < 0.7; y += 0.075) drawDzus(ctx, px(0.335 + y * 0.03) + 14, py(y), 5);
  drawPanelSeam(ctx, [[px(0.02), py(0.25)], [px(0.33), py(0.21)]]);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.repeat.set(1 / 0.44, 1 / 0.76);
  return tex;
}

/**
 * DRS flap livery. Wing UVs: u = 0..2 across span (repeat 0.5 -> 0..1), v = 0 LE -> 0.5 TE (upper)
 * -> 1 LE (lower). The rear-visible pressure (lower) surface is canvas rows 0..H/2, drawn flipped.
 */
function createDrsFlapTexture(p: LiveryPalette): THREE.CanvasTexture {
  const W = 1024;
  const H = 256;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;

  fillBodywork(ctx, p, p.base);
  // Upper suction surface: exposed carbon with gold trailing-edge pinstripe
  ctx.fillStyle = createTwillPattern(ctx, 4);
  ctx.fillRect(0, H / 2 + 6, W, H / 2 - 6);
  ctx.fillStyle = p.accent;
  ctx.fillRect(0, H / 2 - 4, W, 8);

  // Lower (rear-facing) surface branding; ~1.58x horizontal stretch compensates span/chord texel density
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = p.text;
  ctx.font = 'italic 900 64px system-ui, -apple-system, sans-serif';
  fillLiveryText(ctx, 'GYRO F1', W / 2, H / 4, false, 1.58, true);
  ctx.fillStyle = p.accent;
  ctx.font = '900 34px system-ui, -apple-system, sans-serif';
  fillLiveryText(ctx, 'P-ZERO', W * 0.12, H / 4, false, 1.58, true);
  fillLiveryText(ctx, 'P-ZERO', W * 0.88, H / 4, false, 1.58, true);

  for (const x of [W * 0.25, W * 0.75]) {
    drawPanelSeam(ctx, [[x, 8], [x, H / 2 - 8]]);
    drawDzus(ctx, x + 12, H / 4 - 30, 4);
    drawDzus(ctx, x + 12, H / 4 + 30, 4);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.repeat.set(0.5, 1);
  return tex;
}

/** Fine deterministic rubber/foam grain used as bump + roughness detail (linear data, not sRGB). */
function createGrainBumpTexture(): THREE.CanvasTexture {
  const S = 256;
  const canvas = document.createElement('canvas');
  canvas.width = S;
  canvas.height = S;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#e2e2e2';
  ctx.fillRect(0, 0, S, S);
  let seed = 1337;
  const rnd = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  for (let i = 0; i < 2600; i++) {
    const g = Math.round(170 + rnd() * 85);
    ctx.fillStyle = `rgb(${g},${g},${g})`;
    ctx.fillRect(Math.floor(rnd() * S), Math.floor(rnd() * S), 1 + Math.floor(rnd() * 3), 1 + Math.floor(rnd() * 2));
  }
  // Circumferential graining streaks
  for (let y = 0; y < S; y += 7) {
    ctx.fillStyle = `rgba(150,150,150,${0.15 + rnd() * 0.2})`;
    ctx.fillRect(0, y + Math.floor(rnd() * 3), S, 1);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(3, 6);
  return tex;
}

/** Radial brake heat map: the pad-swept band runs hottest, the bore and outer edge stay cooler. */
function createBrakeHeatTexture(): THREE.CanvasTexture {
  const S = 256;
  const canvas = document.createElement('canvas');
  canvas.width = S;
  canvas.height = S;
  const ctx = canvas.getContext('2d')!;
  const g = ctx.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
  g.addColorStop(0.44, '#5a5a5a');
  g.addColorStop(0.6, '#e6e6e6');
  g.addColorStop(0.75, '#ffffff');
  g.addColorStop(0.9, '#f0f0f0');
  g.addColorStop(1, '#b4b4b4'); // also covers the disc edge, whose UVs clamp to the border
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, S, S);
  // Fine concentric pad-wear grooves
  ctx.lineWidth = 1;
  for (let r = S * 0.25; r < S * 0.49; r += 5) {
    ctx.strokeStyle = `rgba(0,0,0,${0.1 + 0.1 * Math.abs(Math.sin(r * 1.7))})`;
    ctx.beginPath();
    ctx.arc(S / 2, S / 2, r, 0, Math.PI * 2);
    ctx.stroke();
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.repeat.setScalar(1 / (2 * BRAKE_DISC_RADIUS));
  tex.offset.setScalar(0.5);
  return tex;
}

/** Soft radial glow for additive light/flame sprites. */
function createGlowTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext('2d')!;
  const g = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.25, 'rgba(255,255,255,0.55)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Crisp visor sky-reflection band + sharp diagonal specular streak (additive overlay). */
function createVisorReflectionTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 64;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, 256, 64);
  const sky = ctx.createLinearGradient(0, 0, 0, 64);
  sky.addColorStop(0, 'rgba(150,200,255,0.7)');
  sky.addColorStop(0.45, 'rgba(90,140,220,0.25)');
  sky.addColorStop(0.5, 'rgba(0,0,0,0)');
  sky.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, 256, 64);
  ctx.fillStyle = 'rgba(255,255,255,0.95)';
  ctx.beginPath();
  ctx.moveTo(150, 0);
  ctx.lineTo(164, 0);
  ctx.lineTo(132, 64);
  ctx.lineTo(126, 64);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = 'rgba(255,255,255,0.45)';
  ctx.fillRect(170, 0, 4, 64);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

// ============================================================================
// Smooth Procedural 3D Geometry Builders (Lofts, Airfoils, Lathe Tires, Struts)
// ============================================================================

/**
 * Builds a smooth multi-station lofted fuselage/monocoque/engine-cover BufferGeometry
 * with guaranteed outward-facing normals (stations ordered front-to-back, z increasing).
 */
function buildFuselageLoft(
  stations: FuselageStation[],
  radialSegments: number,
  opts: {
    capFront?: boolean;
    capRear?: boolean;
    uvMode?: 'top-planar' | 'cylindrical' | 'wrap';
    planarHalfW?: number;
  } = {}
): THREE.BufferGeometry {
  const { capFront = true, capRear = true, uvMode = 'cylindrical', planarHalfW = 0.36 } = opts;
  const ringStride = radialSegments + 1;
  const zMin = stations[0].z;
  const zMax = stations[stations.length - 1].z;
  const zSpan = Math.max(0.001, zMax - zMin);

  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let i = 0; i < stations.length; i++) {
    const st = stations[i];
    const vCyl = (st.z - zMin) / zSpan;
    for (let j = 0; j <= radialSegments; j++) {
      const frac = j / radialSegments;
      const theta = frac * Math.PI * 2;
      const c = Math.cos(theta);
      const s = Math.sin(theta);

      const exp = s >= 0 ? st.topExp : st.botExp;
      const ry = s >= 0 ? st.topH : st.botH;
      const p = 2 / Math.max(0.4, exp);

      const sx = Math.sign(c) * Math.pow(Math.abs(c), p);
      const sy = Math.sign(s) * Math.pow(Math.abs(s), p);

      const x = st.cx + st.halfW * sx;
      const y = st.cy + ry * sy;
      positions.push(x, y, st.z);

      if (uvMode === 'top-planar') {
        // u: left(-X)->0, right(+X)->1; v: nose tip(zMin)->1 (canvas top), rear(zMax)->0
        const u = Math.max(0, Math.min(1, 0.5 + x / (planarHalfW * 2)));
        const v = 1 - vCyl;
        uvs.push(u, v);
      } else if (uvMode === 'wrap') {
        // u once around the section (0 = +X, 0.25 = top), v: front (zMin) -> 1, rear -> 0
        uvs.push(frac, 1 - vCyl);
      } else {
        uvs.push(frac * 2, vCyl * 3);
      }
    }
  }

  // Outward quad winding for z increasing & theta CCW in XY: (a, d, b) and (d, c, b)
  for (let i = 0; i < stations.length - 1; i++) {
    for (let j = 0; j < radialSegments; j++) {
      const a = i * ringStride + j;
      const b = (i + 1) * ringStride + j;
      const c = (i + 1) * ringStride + (j + 1);
      const d = i * ringStride + (j + 1);
      indices.push(a, d, b, d, c, b);
    }
  }

  if (capFront) {
    const st = stations[0];
    const centerIdx = positions.length / 3;
    positions.push(st.cx, st.cy, st.z - 0.025);
    uvs.push(0.5, 1.0);
    for (let j = 0; j < radialSegments; j++) {
      indices.push(centerIdx, j + 1, j);
    }
  }

  if (capRear) {
    const lastRow = (stations.length - 1) * ringStride;
    const st = stations[stations.length - 1];
    const centerIdx = positions.length / 3;
    positions.push(st.cx, st.cy, st.z + 0.015);
    uvs.push(0.5, 0.0);
    for (let j = 0; j < radialSegments; j++) {
      indices.push(centerIdx, lastRow + j, lastRow + j + 1);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Builds an organic downwash "Coke-bottle" sidepod loft for either left (-1) or right (+1)
 * with sculpted lower undercut, rounded shoulder, and subtle upper downwash gully.
 */
function buildSidepodLoft(
  side: 1 | -1,
  stations: SidepodStation[],
  radialSegments = 18,
  liveryCenterT = 0.142
): THREE.BufferGeometry {
  const ringStride = radialSegments + 1;
  const zMin = stations[0].z;
  const zMax = stations[stations.length - 1].z;
  const zSpan = Math.max(0.001, zMax - zMin);

  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let i = 0; i < stations.length; i++) {
    const st = stations[i];
    const vT = (st.z - zMin) / zSpan;

    const xIn = side * st.inboardX;
    const xOut = side * st.outboardX;
    const cx = 0.5 * (xIn + xOut);
    const halfW = Math.abs(xOut - xIn) * 0.5;
    const cy = st.midY;
    const topH = Math.max(0.015, st.topY - st.midY);
    const botH = Math.max(0.015, st.midY - st.botY);

    for (let j = 0; j <= radialSegments; j++) {
      const frac = j / radialSegments;
      // CCW in XY plane (guaranteed outward normals for both sides), ring seam starts at the floor
      const theta = frac * Math.PI * 2 - Math.PI / 2;
      const c = Math.cos(theta);
      const s = Math.sin(theta);

      // Determine whether this point is on the outboard side of this sidepod
      const isOutboard = side * c > 0;
      const exp = s >= 0 ? 2.4 : isOutboard ? 1.85 : 2.2;
      const p = 2 / exp;
      let sx = Math.sign(c) * Math.pow(Math.abs(c), p);
      let sy = Math.sign(s) * Math.pow(Math.abs(s), p);

      // Deep F1 lower undercut carving inward along bottom-outboard flank
      if (isOutboard && s < 0.05) {
        const underFactor = Math.sin(Math.max(0, Math.min(1, (-s + 0.05) / 1.05)) * Math.PI);
        sx -= side * st.undercutIn * underFactor * 0.65;
      }

      // Subtle upper downwash waterslide gully
      let gullyDip = 0;
      if (s > 0.35) {
        const topCenter = Math.max(0, 1 - Math.abs(c) * 1.45);
        gullyDip = st.topGully * topCenter * topCenter;
      }

      const x = cx + halfW * sx;
      const y = cy + (s >= 0 ? topH : botH) * sy - gullyDip;
      positions.push(x, y, st.z);
      // Livery UVs: u along the car (reversed on +X so decals read correctly), v = 0.25 outboard, 0.5 top
      const u = 0.5 + (vT - liveryCenterT) * (side === 1 ? -1 : 1);
      uvs.push(u, side === 1 ? frac : 1 - frac);
    }
  }

  for (let i = 0; i < stations.length - 1; i++) {
    for (let j = 0; j < radialSegments; j++) {
      const a = i * ringStride + j;
      const b = (i + 1) * ringStride + j;
      const c = (i + 1) * ringStride + (j + 1);
      const d = i * ringStride + (j + 1);
      indices.push(a, d, b, d, c, b);
    }
  }

  // Cap front & rear cleanly
  const capStation = (rowIndex: number, isFront: boolean) => {
    const st = stations[rowIndex];
    const cx = side * 0.5 * (st.inboardX + st.outboardX);
    const centerIdx = positions.length / 3;
    positions.push(cx, st.midY, st.z + (isFront ? -0.01 : 0.015));
    uvs.push(0.5, isFront ? 0 : 1);
    const row = rowIndex * ringStride;
    for (let j = 0; j < radialSegments; j++) {
      if (isFront) indices.push(centerIdx, row + j + 1, row + j);
      else indices.push(centerIdx, row + j, row + j + 1);
    }
  };
  capStation(0, true);
  capStation(stations.length - 1, false);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Builds a cambered, swept, arched 3D airfoil wing element (front wing, rear wing, active flaps).
 * Guaranteed outward winding for X increasing (-halfSpan -> +halfSpan) and airfoil loop LE -> Top -> TE -> Bot -> LE.
 */
function buildWingElementGeometry(spec: WingElementSpec): THREE.BufferGeometry {
  const {
    halfSpan,
    spanSegments,
    chordCenter,
    chordTip,
    thickness,
    camber,
    aoaCenter,
    aoaTip,
    yCenter,
    yArch,
    yMidDip = 0,
    zCenter,
    zSweep,
    zPivot = 0,
    yPivot = 0,
  } = spec;

  // Build normalized cambered airfoil section (14 segments around perimeter: LE -> Top -> TE -> Bot -> LE)
  const halfPts = 7;
  const profile: Array<[number, number]> = []; // [chordFrac 0..1, yNorm]
  // Upper surface: LE (0) -> TE (1)
  for (let k = 0; k <= halfPts; k++) {
    const t = k / halfPts;
    const xC = 0.5 * (1 - Math.cos(t * Math.PI)); // cosine clustering at LE/TE
    const halfThick =
      5 *
      thickness *
      (0.2969 * Math.sqrt(xC) - 0.126 * xC - 0.3516 * xC * xC + 0.2843 * xC * xC * xC - 0.1015 * Math.pow(xC, 4));
    const camY = camber * Math.sin(xC * Math.PI);
    profile.push([xC, camY + halfThick]);
  }
  // Lower surface: TE (1) -> LE (0)
  for (let k = 1; k <= halfPts; k++) {
    const t = 1 - k / halfPts;
    const xC = 0.5 * (1 - Math.cos(t * Math.PI));
    const halfThick =
      5 *
      thickness *
      (0.2969 * Math.sqrt(xC) - 0.126 * xC - 0.3516 * xC * xC + 0.2843 * xC * xC * xC - 0.1015 * Math.pow(xC, 4));
    const camY = camber * Math.sin(xC * Math.PI);
    profile.push([xC, camY - halfThick]);
  }

  const ringStride = profile.length;
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let i = 0; i <= spanSegments; i++) {
    const sFrac = i / spanSegments;
    const sNorm = sFrac * 2 - 1; // -1 .. +1
    const absS = Math.abs(sNorm);
    const x = sNorm * halfSpan;

    const chord = chordCenter + (chordTip - chordCenter) * Math.pow(absS, 1.35);
    const aoa = aoaCenter + (aoaTip - aoaCenter) * absS;
    const archY = yCenter + yArch * Math.pow(absS, 1.65) - yMidDip * Math.sin(absS * Math.PI);
    const sweepZ = zCenter + zSweep * Math.pow(absS, 1.45);

    const cosA = Math.cos(aoa);
    const sinA = Math.sin(aoa);

    for (let j = 0; j < ringStride; j++) {
      const [cFrac, yN] = profile[j];
      // Local wing coords relative to trailing-edge-or-center reference
      const localZ = (cFrac - 0.5) * chord;
      const localY = yN * chord;

      // Positive aoa tilts leading edge (-Z) down and trailing edge (+Z) up (downforce!)
      const rotZ = localZ * cosA - localY * sinA;
      const rotY = localZ * sinA + localY * cosA;

      positions.push(x, archY + rotY - yPivot, sweepZ + rotZ - zPivot);
      uvs.push(sFrac * 2, j / (ringStride - 1));
    }
  }

  for (let i = 0; i < spanSegments; i++) {
    for (let j = 0; j < ringStride - 1; j++) {
      const a = i * ringStride + j;
      const b = (i + 1) * ringStride + j;
      const c = (i + 1) * ringStride + (j + 1);
      const d = i * ringStride + (j + 1);
      indices.push(a, d, b, d, c, b);
    }
  }

  // Cap left & right wing tips
  const capTip = (rowIdx: number, isLeft: boolean) => {
    const row = rowIdx * ringStride;
    let cx = 0;
    let cy = 0;
    let cz = 0;
    for (let j = 0; j < ringStride - 1; j++) {
      cx += positions[(row + j) * 3];
      cy += positions[(row + j) * 3 + 1];
      cz += positions[(row + j) * 3 + 2];
    }
    const n = ringStride - 1;
    const centerIdx = positions.length / 3;
    positions.push(cx / n, cy / n, cz / n);
    uvs.push(0.5, 0.5);
    for (let j = 0; j < ringStride - 1; j++) {
      if (isLeft) indices.push(centerIdx, row + j, row + j + 1);
      else indices.push(centerIdx, row + j + 1, row + j);
    }
  };
  capTip(0, true);
  capTip(spanSegments, false);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Splits a geometry into two indexed geometries (sharing vertex attributes) by triangle centroid,
 * so one procedural mesh can be broken into independently animated damage pieces with identical UVs.
 */
function splitGeometryByCentroid(
  geo: THREE.BufferGeometry,
  pickFirst: (cx: number, cy: number, cz: number) => boolean
): [THREE.BufferGeometry, THREE.BufferGeometry] {
  const pos = geo.getAttribute('position');
  const index = geo.getIndex();
  const count = index ? index.count : pos.count;
  const first: number[] = [];
  const second: number[] = [];
  for (let i = 0; i < count; i += 3) {
    const a = index ? index.getX(i) : i;
    const b = index ? index.getX(i + 1) : i + 1;
    const c = index ? index.getX(i + 2) : i + 2;
    const cx = (pos.getX(a) + pos.getX(b) + pos.getX(c)) / 3;
    const cy = (pos.getY(a) + pos.getY(b) + pos.getY(c)) / 3;
    const cz = (pos.getZ(a) + pos.getZ(b) + pos.getZ(c)) / 3;
    (pickFirst(cx, cy, cz) ? first : second).push(a, b, c);
  }
  const make = (ids: number[]): THREE.BufferGeometry => {
    const g = new THREE.BufferGeometry();
    for (const name of Object.keys(geo.attributes)) g.setAttribute(name, geo.getAttribute(name));
    g.setIndex(ids);
    return g;
  };
  return [make(first), make(second)];
}

/**
 * Builds a streamlined teardrop-section aerodynamic carbon suspension wishbone/pushrod/pylon
 * connecting exact 3D points p1 -> p2 with zero BoxGeometry edges.
 */
function buildTeardropStrut(
  p1: THREE.Vector3,
  p2: THREE.Vector3,
  chord: number,
  thickness: number,
  material: THREE.Material
): THREE.Mesh {
  const dir = new THREE.Vector3().subVectors(p2, p1);
  const len = dir.length();
  const geo = new THREE.CylinderGeometry(1, 1, len, 10, 1);
  // Sculpt cross-section into an aerodynamic flattened teardrop (chord along Z, thin along Y)
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const z = pos.getZ(i);
    // Slightly fuller leading edge, tapered trailing edge
    const taper = z > 0 ? 1 - z * 0.25 : 1 + z * 0.08;
    pos.setX(i, x * thickness * 0.5 * taper);
    pos.setZ(i, z * chord * 0.5);
  }
  geo.computeVertexNormals();

  const mesh = new THREE.Mesh(geo, material);
  mesh.position.addVectors(p1, p2).multiplyScalar(0.5);
  mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
  mesh.castShadow = true;
  return mesh;
}

/**
 * Half-section of an 18" slick, from rim bead to crown: [radius, |axial offset|]. The shoulder is a distinct
 * chamfer between the flat crown and the bulged sidewall.
 */
function tireHalfProfile(radius: number, width: number): Array<[number, number]> {
  const hw = width * 0.5;
  return [
    [radius * 0.622, hw * 0.86],
    [radius * 0.66, hw * 0.94],
    [radius * 0.74, hw * 0.995],
    [radius * 0.84, hw],
    [radius * 0.915, hw * 0.975],
    [radius * 0.952, hw * 0.93],
    [radius * 0.986, hw * 0.8],
    [radius * 0.997, hw * 0.7],
    [radius, hw * 0.4],
  ];
}

/** Slick tire carcass (LatheGeometry), rotated so the spin axis is X. */
function buildTireCarcassGeometry(radius: number, width: number): THREE.BufferGeometry {
  const half = tireHalfProfile(radius, width);
  const pts = half.map(([r, a]) => new THREE.Vector2(r, -a));
  pts.push(new THREE.Vector2(radius + 0.0015, 0));
  for (let i = half.length - 1; i >= 0; i--) pts.push(new THREE.Vector2(half[i][0], half[i][1]));
  const geo = new THREE.LatheGeometry(pts, 48);
  geo.rotateZ(Math.PI / 2);
  return geo;
}

/**
 * Sidewall decal ring hugging the tire bulge, so the Pirelli markings sit on the rubber instead of inside it.
 * Faces +Z with the axial offset baked into z; planar UVs map the ring onto the square sidewall texture.
 */
function buildSidewallGeometry(radius: number, width: number): THREE.BufferGeometry {
  const half = tireHalfProfile(radius, width);
  const axialAt = (r: number): number => {
    for (let i = 1; i < half.length; i++) {
      const [r1, a1] = half[i];
      const [r0, a0] = half[i - 1];
      if (r <= r1) return a0 + ((a1 - a0) * (r - r0)) / (r1 - r0);
    }
    return half[half.length - 1][1];
  };
  const geo = new THREE.RingGeometry(SIDEWALL_INNER_R, SIDEWALL_OUTER_R, 48, 8);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const r = Math.max(half[0][0], Math.hypot(pos.getX(i), pos.getY(i)));
    pos.setZ(i, axialAt(r) + 0.002);
  }
  geo.computeVertexNormals();
  return geo;
}

/**
 * Builds a convex 18-inch F1 wheel face: ten tapered spokes with open windows onto the brake assembly.
 * Outboard is +X. Spokes sit at multiples of 36 degrees, so the radial aero ribs land on every other one.
 */
function buildSpokedWheelFaceGeometry(rimRadius: number): THREE.BufferGeometry {
  const spokes = 10;
  const innerHalfW = 0.013;
  const outerHalfW = 0.0085;
  const innerR = rimRadius * 0.36;
  const outerR = rimRadius * 0.88;
  const thickness = 0.014;

  const shape = new THREE.Shape();
  shape.absarc(0, 0, rimRadius * 1.01, 0, Math.PI * 2, false);
  const padIn = Math.asin(innerHalfW / innerR);
  const padOut = Math.asin(outerHalfW / outerR);
  for (let k = 0; k < spokes; k++) {
    const a0 = (k / spokes) * Math.PI * 2;
    const a1 = ((k + 1) / spokes) * Math.PI * 2;
    const window = new THREE.Path();
    window.absarc(0, 0, outerR, a0 + padOut, a1 - padOut, false);
    window.absarc(0, 0, innerR, a1 - padIn, a0 + padIn, true);
    window.closePath();
    shape.holes.push(window);
  }

  const geo = new THREE.ExtrudeGeometry(shape, { depth: thickness, curveSegments: 48, bevelEnabled: false });
  // Dish the flat plate: proud at the hub, curving back to meet the rim
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const r = Math.hypot(pos.getX(i), pos.getY(i)) / rimRadius;
    pos.setZ(i, pos.getZ(i) - thickness + 0.016 - 0.03 * r * r * r);
  }
  geo.rotateY(Math.PI / 2);
  geo.computeVertexNormals();
  return geo;
}

type Vec3Tuple = readonly [number, number, number];

/** Mirrors a point list to the given side of the car (points are authored for the right, +X, side). */
function onSide(side: -1 | 1, pts: readonly Vec3Tuple[]): Vec3Tuple[] {
  return pts.map(([x, y, z]) => [side * x, y, z] as const);
}

/**
 * Thin aero plate ruled between two smooth edge curves, with real thickness and crisp edges. Used for endplates,
 * footplates, diveplanes, floor edges, strakes, diffuser ramps and pylons. UVs are in metres, so the carbon
 * weave keeps one scale on every part.
 */
function buildRibbonPlate(
  edgeA: readonly Vec3Tuple[],
  edgeB: readonly Vec3Tuple[],
  thickness: number,
  segments = 12
): THREE.BufferGeometry {
  const toCurve = (pts: readonly Vec3Tuple[]) => new THREE.CatmullRomCurve3(pts.map((q) => new THREE.Vector3(...q)));
  const a = toCurve(edgeA).getPoints(segments);
  const b = toCurve(edgeB).getPoints(segments);
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const tangent = new THREE.Vector3();
  const across = new THREE.Vector3();
  const normal = new THREE.Vector3();
  const half = thickness / 2;

  // Per row: 0-1 top face (A, B), 2-3 bottom face, 4-5 A edge (top, bottom), 6-7 B edge
  let u = 0;
  for (let i = 0; i <= segments; i++) {
    const i0 = Math.max(0, i - 1);
    const i1 = Math.min(segments, i + 1);
    tangent.subVectors(a[i1], a[i0]).add(b[i1]).sub(b[i0]);
    across.subVectors(b[i], a[i]);
    normal.crossVectors(tangent, across).normalize().multiplyScalar(half);
    if (i > 0) u += a[i].distanceTo(a[i - 1]);
    const w = across.length();
    const put = (q: THREE.Vector3, sign: number, v: number): void => {
      positions.push(q.x + normal.x * sign, q.y + normal.y * sign, q.z + normal.z * sign);
      uvs.push(u, v);
    };
    put(a[i], 1, 0);
    put(b[i], 1, w);
    put(a[i], -1, 0);
    put(b[i], -1, w);
    put(a[i], 1, 0);
    put(a[i], -1, thickness);
    put(b[i], 1, w);
    put(b[i], -1, w + thickness);
  }
  for (let i = 0; i < segments; i++) {
    const r = i * 8;
    const n = r + 8;
    indices.push(r, n, n + 1, r, n + 1, r + 1); // top
    indices.push(r + 2, n + 3, n + 2, r + 2, r + 3, n + 3); // bottom
    indices.push(r + 4, r + 5, n + 5, r + 4, n + 5, n + 4); // A edge
    indices.push(r + 6, n + 7, r + 7, r + 6, n + 6, n + 7); // B edge
  }
  // End caps on their own vertices, so the edges stay sharp
  const cap = (row: number, flip: boolean): void => {
    const base = positions.length / 3;
    for (const k of [0, 1, 3, 2]) {
      const o = (row * 8 + k) * 3;
      positions.push(positions[o], positions[o + 1], positions[o + 2]);
      uvs.push(k & 1 ? 0.02 : 0, k & 2 ? 0.02 : 0);
    }
    if (flip) indices.push(base, base + 2, base + 1, base, base + 3, base + 2);
    else indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  };
  cap(0, false);
  cap(segments, true);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/** Cross-section outline of a fuselage station (same superellipse as buildFuselageLoft), scaled about its centre. */
function stationOutline(st: FuselageStation, scale: number, segments = 28): THREE.Vector2[] {
  const pts: THREE.Vector2[] = [];
  for (let j = 0; j < segments; j++) {
    const theta = (j / segments) * Math.PI * 2;
    const c = Math.cos(theta);
    const s = Math.sin(theta);
    const p = 2 / (s >= 0 ? st.topExp : st.botExp);
    pts.push(
      new THREE.Vector2(
        st.cx + scale * st.halfW * Math.sign(c) * Math.pow(Math.abs(c), p),
        st.cy + scale * (s >= 0 ? st.topH : st.botH) * Math.sign(s) * Math.pow(Math.abs(s), p)
      )
    );
  }
  return pts;
}

/** Deterministic 0..1 noise for jagged break lines. */
function jag(i: number): number {
  const v = Math.sin(i * 12.9898 + 4.1) * 43758.5453;
  return v - Math.floor(v);
}

/**
 * Bakes a group's static meshes into one mesh per material, so fine detail does not cost draw calls. Mesh children
 * and groups flagged `userData.bake` are flattened; every other child group (they are animated), sprite, hidden
 * mesh and anything in `keep` is left alone.
 */
function bakeStaticMeshes(group: THREE.Object3D, keep: ReadonlySet<THREE.Object3D> = new Set()): void {
  interface Bucket {
    material: THREE.Material;
    castShadow: boolean;
    receiveShadow: boolean;
    parts: Array<{ geo: THREE.BufferGeometry; matrix: THREE.Matrix4 }>;
  }
  const buckets = new Map<string, Bucket>();
  const collect = (obj: THREE.Object3D, parent: THREE.Matrix4): void => {
    for (const child of [...obj.children]) {
      const isMesh = child instanceof THREE.Mesh;
      if (keep.has(child) || !child.visible || !(isMesh || child.userData.bake)) continue;
      child.updateMatrix();
      const matrix = parent.clone().multiply(child.matrix);
      if (isMesh) {
        const material = child.material as THREE.Material;
        const key = `${material.uuid}|${child.castShadow}|${child.receiveShadow}`;
        let bucket = buckets.get(key);
        if (!bucket) {
          bucket = { material, castShadow: child.castShadow, receiveShadow: child.receiveShadow, parts: [] };
          buckets.set(key, bucket);
        }
        bucket.parts.push({ geo: child.geometry as THREE.BufferGeometry, matrix });
      }
      collect(child, matrix);
      obj.remove(child);
    }
  };
  collect(group, new THREE.Matrix4());

  const v = new THREE.Vector3();
  const normalMatrix = new THREE.Matrix3();
  for (const { material, castShadow, receiveShadow, parts } of buckets.values()) {
    const positions: number[] = [];
    const normals: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];
    for (const { geo, matrix } of parts) {
      const pos = geo.getAttribute('position');
      const nor = geo.getAttribute('normal');
      const uv = geo.getAttribute('uv');
      const index = geo.getIndex();
      const count = index ? index.count : pos.count;
      const remap = new Map<number, number>(); // split geometries share attributes: copy only the vertices in use
      normalMatrix.getNormalMatrix(matrix);
      const flip = matrix.determinant() < 0;
      const vertex = (i: number): number => {
        const src = index ? index.getX(i) : i;
        let dst = remap.get(src);
        if (dst === undefined) {
          dst = positions.length / 3;
          remap.set(src, dst);
          v.fromBufferAttribute(pos, src).applyMatrix4(matrix);
          positions.push(v.x, v.y, v.z);
          v.fromBufferAttribute(nor, src).applyNormalMatrix(normalMatrix);
          normals.push(v.x, v.y, v.z);
          uvs.push(uv ? uv.getX(src) : 0, uv ? uv.getY(src) : 0);
        }
        return dst;
      };
      for (let i = 0; i < count; i += 3) {
        const a = vertex(i);
        const b = vertex(i + 1);
        const c = vertex(i + 2);
        if (flip) indices.push(a, c, b);
        else indices.push(a, b, c);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    const mesh = new THREE.Mesh(geo, material);
    mesh.castShadow = castShadow;
    mesh.receiveShadow = receiveShadow;
    group.add(mesh);
  }
}

/** Memoises integer-keyed HUD strings, so redrawing the dash does not allocate once a value has been seen. */
function memoText(format: (n: number) => string): (n: number) => string {
  const cache = new Map<number, string>();
  return (n) => {
    let text = cache.get(n);
    if (text === undefined) {
      text = format(n);
      cache.set(n, text);
    }
    return text;
  };
}

/** Flat brake rotor ring centred on the axle (X axis), with cap UVs in metres for the heat map. */
function buildBrakeRotorGeometry(innerR: number, outerR: number, thickness: number): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  shape.absarc(0, 0, outerR, 0, Math.PI * 2, false);
  const bore = new THREE.Path();
  bore.absarc(0, 0, innerR, 0, Math.PI * 2, true);
  shape.holes.push(bore);
  const geo = new THREE.ExtrudeGeometry(shape, { depth: thickness, curveSegments: 40, bevelEnabled: false });
  geo.translate(0, 0, -thickness / 2);
  geo.rotateY(Math.PI / 2);
  return geo;
}

// ============================================================================
// High-Detail 2026 Formula 1 Car & Cockpit Class
// ============================================================================

/** One wheel corner: the live assembly, its suspension links, and the wreckage shown once the wheel is torn off. */
interface CornerRig {
  readonly side: -1 | 1;
  readonly isFront: boolean;
  readonly x: number;
  readonly z: number;
  readonly halfWidth: number;
  readonly pivot: THREE.Group; // upright: steers and carries bent camber/toe, never spins
  readonly tire: THREE.Group; // spinning tire + rim
  readonly links: THREE.Group; // intact wishbones, fixed to the chassis
  readonly wreck: THREE.Group; // jagged hub stub + bent wishbones
  drop: number; // m the chassis has fallen at this corner
}

export class F1Cockpit {
  public readonly root = new THREE.Group();
  private readonly chassisTiltGroup = new THREE.Group();
  private readonly haloGroup = new THREE.Group();
  private readonly haloCenterPylon: THREE.Mesh;
  private readonly driverGroup = new THREE.Group();
  private readonly helmetGroup = new THREE.Group();
  private readonly wheelPivot = new THREE.Group();
  private readonly drsFlapPivot = new THREE.Group(); // upper rear flap
  private readonly rearMidFlapPivot = new THREE.Group();

  // Crash-damage breakable assemblies (all transforms are recomputed from t.damage every frame)
  private readonly noseBoxGroup = new THREE.Group(); // front half of the nose: buckles at the bulkhead
  private readonly noseJointCore: THREE.Mesh; // only shown once the nose box has kinked
  private readonly noseTipGroup = new THREE.Group(); // nose tip + whole front wing assembly
  private readonly noseStub = new THREE.Group(); // jagged crash-structure stub exposed when the nose snaps
  private readonly frontWingLeftGroup = new THREE.Group();
  private readonly frontWingRightGroup = new THREE.Group();
  private readonly frontFlapPivotL = new THREE.Group();
  private readonly frontFlapPivotR = new THREE.Group();
  private readonly rearWingGroup = new THREE.Group();

  private readonly corners: readonly CornerRig[]; // FL, FR, RL, RR

  // Dynamic curved driver forearms connecting cockpit sleeves to rotating gloved hands
  private readonly leftForearm: THREE.Mesh;
  private readonly rightForearm: THREE.Mesh;
  private readonly armUpAxis = new THREE.Vector3(0, 1, 0);
  private readonly tmpWrist = new THREE.Vector3();
  private readonly tmpDir = new THREE.Vector3();
  private readonly tmpMid = new THREE.Vector3();
  private readonly leftShoulderAnchor = new THREE.Vector3(-0.245, 0.515, -0.31);
  private readonly rightShoulderAnchor = new THREE.Vector3(0.245, 0.515, -0.31);

  // One glow material per axle, shared left/right
  private readonly brakeGlowMatFront: THREE.MeshStandardMaterial;
  private readonly brakeGlowMatRear: THREE.MeshStandardMaterial;
  private readonly exhaustGlowMat: THREE.MeshStandardMaterial;

  // Rear rain / ERS-harvest LED, gearshift exhaust pop flame & animated shift paddles
  private readonly rainLightMat: THREE.MeshStandardMaterial;
  private readonly rainGlow: THREE.Sprite;
  private readonly rainGlowMat: THREE.SpriteMaterial;
  private readonly exhaustFlame = new THREE.Group();
  private readonly flameOuterMat: THREE.MeshBasicMaterial;
  private readonly flameCoreMat: THREE.MeshBasicMaterial;
  private readonly paddlePivotL = new THREE.Group();
  private readonly paddlePivotR = new THREE.Group();
  private paddleClickL = 0;
  private paddleClickR = 0;
  private lastGear = 0;

  // OLED Steering Wheel CanvasTexture
  private readonly oledCanvas: HTMLCanvasElement;
  private readonly oledCtx: CanvasRenderingContext2D;
  private readonly oledTex: THREE.CanvasTexture;
  private lastOledDraw = 0;

  // Pirelli compound sidewalls: lazily cached per compound, swapped on the shared sidewall material
  // (wet track -> Intermediate GREEN sidewalls on all 4 tires)
  private readonly sidewallTexCache = new Map<SidewallKey, THREE.CanvasTexture>();
  private readonly slickTread = createTireTreadTexture();
  private readonly rainTread = createTireTreadTexture(true);
  private readonly treadMaterial: THREE.MeshStandardMaterial;
  private readonly tireSidewallMat: THREE.MeshStandardMaterial;
  private sidewallCompound: SidewallKey = 'soft';

  // Selectable team livery: texture sets lazily cached per team, swapped onto shared materials
  private livery: TeamLivery = 'scuderia';
  private primaryColorHex = 0;
  private readonly liveryTexCache = new Map<TeamLivery, LiveryTextureSet>();
  private readonly noseLiveryMat: THREE.MeshPhysicalMaterial;
  private readonly helmetMat: THREE.MeshPhysicalMaterial;
  private readonly liveryBodyMat: THREE.MeshPhysicalMaterial;
  private readonly liveryAccentMat: THREE.MeshPhysicalMaterial;
  private readonly liveryTrimMat: THREE.MeshPhysicalMaterial;
  private readonly floorMat: THREE.MeshPhysicalMaterial;
  private readonly rimMat: THREE.MeshPhysicalMaterial;
  private readonly caliperMat: THREE.MeshPhysicalMaterial;
  private readonly suitMat: THREE.MeshStandardMaterial;
  private readonly gloveMat: THREE.MeshStandardMaterial;
  private readonly wheelNutMat: THREE.MeshStandardMaterial;
  private readonly liveryDecalMats: Record<
    'engine' | 'finL' | 'finR' | 'sidepod' | 'endplateL' | 'endplateR' | 'drs',
    THREE.MeshPhysicalMaterial
  >;
  private readonly paintMats: readonly THREE.MeshPhysicalMaterial[]; // everything that takes the livery's finish
  private scorch = 0; // 0 = showroom, 1 = burnt

  // Front lockup tire smoke pool (world space)
  public readonly smokeGroup = new THREE.Group();
  private readonly smokePuffs: SmokePuff[] = [];
  private smokeSpawnAccum = 0;

  public gradePitch = 0;
  private haloEnabled = true;
  private cameraMode: CameraMode = 'tcam';
  private brakeTempFront = 0;
  private brakeTempRear = 0;
  private exhaustHeat = 0;
  private drsOpenFrac = 0;

  // OLED text, memoised per displayed value
  private readonly txtPadded = memoText((n) => String(n).padStart(3, '0'));
  private readonly txtRpm = memoText((n) => `${n} RPM`);
  private readonly txtDamage = memoText((n) => `DMG ${n}%`);
  private readonly txtWheelDeg = memoText((n) => `${n >= 0 ? '+' : ''}${n}°`);
  private readonly txtLatG = memoText((n) => `${(n / 10).toFixed(1)}G LAT`);
  private readonly txtDelta = memoText((n) => `${n < 0 ? '-' : '+'}${(Math.abs(n) / 100).toFixed(2)}s`);
  private readonly txtTireTemp: Record<TireCompound, (n: number) => string> = {
    soft: memoText((n) => `S ${n}°C`),
    medium: memoText((n) => `M ${n}°C`),
    hard: memoText((n) => `H ${n}°C`),
  };
  private readonly txtErs = memoText((n) => `ERS ${n}%`);
  private readonly txtErsHarvest = memoText((n) => `HARVEST ${n}%`);
  private readonly txtErsOvertake = memoText((n) => `OVERTAKE ${n}%`);

  constructor() {
    this.root.add(this.chassisTiltGroup);

    // --- High-End PBR 2026 Materials ---
    // Livery-driven colours and finishes are applied by applyLiveryMaterials() at the end of the constructor.
    const carbon = getCarbonMaps();
    const liveryTex = this.getLiveryTextures(this.livery);
    const grainTex = createGrainBumpTexture();
    const glowTex = createGlowTexture();
    const carbonWeave = {
      map: carbon.albedo,
      normalMap: carbon.normal,
      normalScale: new THREE.Vector2(0.55, 0.55),
      roughnessMap: carbon.roughness,
    };

    const carbonMat = new THREE.MeshPhysicalMaterial({
      ...carbonWeave,
      roughness: 0.72,
      metalness: 0.1,
      clearcoat: 0.35,
      clearcoatRoughness: 0.3,
    });
    const floorMat = (this.floorMat = carbonMat.clone());
    const glossyCarbonMat = new THREE.MeshPhysicalMaterial({
      ...carbonWeave,
      roughness: 0.55,
      metalness: 0.12,
      clearcoat: 1.0,
      clearcoatRoughness: 0.1,
    });
    // Painted bodywork: pigmented metallic base under a showroom clearcoat
    const buildPaintMat = (map: THREE.Texture | null) =>
      new THREE.MeshPhysicalMaterial({ map, ...SHOWROOM_GLOSS, specularIntensity: 0.5 });
    const bodyPaintMat = (this.liveryBodyMat = buildPaintMat(null));
    const noseLiveryMat = (this.noseLiveryMat = buildPaintMat(liveryTex.nose));
    const engineCoverMat = buildPaintMat(liveryTex.engine);
    // Left/right variants keep text readable on mirrored faces
    const sharkFinMatL = buildPaintMat(liveryTex.finL);
    const sharkFinMatR = buildPaintMat(liveryTex.finR);
    const sidepodLiveryMat = buildPaintMat(liveryTex.sidepod);
    const rearEndplateMatL = buildPaintMat(liveryTex.endplateL);
    const rearEndplateMatR = buildPaintMat(liveryTex.endplateR);
    const drsFlapMat = buildPaintMat(liveryTex.drs);
    this.liveryDecalMats = {
      engine: engineCoverMat,
      finL: sharkFinMatL,
      finR: sharkFinMatR,
      sidepod: sidepodLiveryMat,
      endplateL: rearEndplateMatL,
      endplateR: rearEndplateMatR,
      drs: drsFlapMat,
    };
    this.paintMats = [bodyPaintMat, noseLiveryMat, ...Object.values(this.liveryDecalMats)];
    const titaniumMat = new THREE.MeshStandardMaterial({ color: 0x9ea4ae, roughness: 0.3, metalness: 0.95 });
    const headrestMat = new THREE.MeshStandardMaterial({
      color: 0x22252c,
      roughness: 0.95,
      metalness: 0.02,
      bumpMap: grainTex,
      bumpScale: 0.12,
    });
    const trimMat = (this.liveryTrimMat = new THREE.MeshPhysicalMaterial({
      roughness: 0.24,
      metalness: 0.12,
      clearcoat: 1.0,
      clearcoatRoughness: 0.08,
    }));
    const accentMat = (this.liveryAccentMat = new THREE.MeshPhysicalMaterial({
      roughness: 0.22,
      clearcoat: 0.75,
      clearcoatRoughness: 0.12,
    }));
    const darkIntakeMat = new THREE.MeshStandardMaterial({
      color: 0x090b0f,
      roughness: 0.92,
      metalness: 0.1,
    });
    const caliperMat = (this.caliperMat = new THREE.MeshPhysicalMaterial({
      roughness: 0.26,
      metalness: 0.4,
      clearcoat: 0.85,
      clearcoatRoughness: 0.12,
    }));
    const cameraGlassMat = new THREE.MeshPhysicalMaterial({
      color: 0x14243d,
      roughness: 0.04,
      metalness: 0.9,
      clearcoat: 1.0,
      clearcoatRoughness: 0.02,
      iridescence: 0.6,
    });
    const cameraYellowMat = new THREE.MeshPhysicalMaterial({
      color: 0xe8ef1c, // FIA fluorescent T-Cam housing
      roughness: 0.3,
      clearcoat: 1.0,
      clearcoatRoughness: 0.08,
    });
    this.brakeGlowMatFront = new THREE.MeshStandardMaterial({
      color: 0x2d3138,
      emissive: 0xff3b00,
      emissiveIntensity: 0,
      emissiveMap: createBrakeHeatTexture(),
      roughness: 0.52,
      metalness: 0.65,
    });
    this.brakeGlowMatRear = this.brakeGlowMatFront.clone();

    const addPlate = (
      parent: THREE.Object3D,
      edgeA: readonly Vec3Tuple[],
      edgeB: readonly Vec3Tuple[],
      thickness: number,
      material: THREE.Material,
      segments = 12
    ): THREE.Mesh => {
      const plate = new THREE.Mesh(buildRibbonPlate(edgeA, edgeB, thickness, segments), material);
      plate.castShadow = true;
      parent.add(plate);
      return plate;
    };

    // =========================================================================
    // 1. Slender 2026 Nose & Survival Cell Monocoque (z = -3.45 -> -0.68)
    // =========================================================================
    const noseStations: FuselageStation[] = [
      { z: -3.45, cx: 0, cy: 0.2, halfW: 0.058, topH: 0.036, botH: 0.028, topExp: 1.9, botExp: 2.1 },
      { z: -3.36, cx: 0, cy: 0.214, halfW: 0.088, topH: 0.053, botH: 0.04, topExp: 2.0, botExp: 2.2 },
      { z: -3.22, cx: 0, cy: 0.236, halfW: 0.108, topH: 0.068, botH: 0.05, topExp: 2.1, botExp: 2.3 },
      { z: -3.05, cx: 0, cy: 0.264, halfW: 0.124, topH: 0.083, botH: 0.062, topExp: 2.15, botExp: 2.4 },
      { z: -2.68, cx: 0, cy: 0.32, halfW: 0.158, topH: 0.116, botH: 0.092, topExp: 2.25, botExp: 2.5 },
      { z: -2.28, cx: 0, cy: 0.376, halfW: 0.2, topH: 0.15, botH: 0.132, topExp: 2.35, botExp: 2.7 },
      { z: -1.92, cx: 0, cy: 0.41, halfW: 0.234, topH: 0.174, botH: 0.172, topExp: 2.45, botExp: 2.8 },
      { z: -1.52, cx: 0, cy: 0.432, halfW: 0.276, topH: 0.195, botH: 0.215, topExp: 2.5, botExp: 2.9 },
      { z: -1.16, cx: 0, cy: 0.442, halfW: 0.318, topH: 0.212, botH: 0.245, topExp: 2.5, botExp: 2.9 },
      { z: -0.84, cx: 0, cy: 0.444, halfW: 0.344, topH: 0.208, botH: 0.262, topExp: 2.5, botExp: 3.0 },
      { z: -0.68, cx: 0, cy: 0.435, halfW: 0.352, topH: 0.195, botH: 0.265, topExp: 2.5, botExp: 3.0 },
    ];
    const tipStation = noseStations[3];
    const boxStation = noseStations[5];
    const noseMonocoqueGeo = buildFuselageLoft(noseStations, 28, {
      capFront: true,
      capRear: true,
      uvMode: 'top-planar',
      planarHalfW: 0.36,
    });
    // Survival cell (fixed) | nose box (buckles) | nose tip (snaps off), split with identical UVs
    const [noseFrontGeo, cellGeo] = splitGeometryByCentroid(noseMonocoqueGeo, (_x, _y, z) => z < boxStation.z);
    const [noseTipGeo, noseBoxGeo] = splitGeometryByCentroid(noseFrontGeo, (_x, _y, z) => z < tipStation.z);
    const survivalCell = new THREE.Mesh(cellGeo, noseLiveryMat);
    survivalCell.castShadow = true;
    survivalCell.receiveShadow = true;
    this.chassisTiltGroup.add(survivalCell);

    this.noseBoxGroup.position.set(0, boxStation.cy, boxStation.z);
    this.chassisTiltGroup.add(this.noseBoxGroup);
    const noseBox = new THREE.Mesh(noseBoxGeo, noseLiveryMat);
    noseBox.castShadow = true;
    noseBox.receiveShadow = true;
    this.noseBoxGroup.attach(noseBox);

    this.noseTipGroup.position.set(0, tipStation.cy - boxStation.cy, tipStation.z - boxStation.z);
    this.noseBoxGroup.add(this.noseTipGroup);
    const noseTip = new THREE.Mesh(noseTipGeo, noseLiveryMat);
    noseTip.castShadow = true;
    this.noseTipGroup.attach(noseTip);

    const stubMat = new THREE.MeshStandardMaterial({
      color: 0x14161b,
      roughness: 0.88,
      metalness: 0.15,
      side: THREE.DoubleSide,
    });
    // Raw carbon inner crash tube spanning the bulkhead joint, so a buckled nose never shows a hollow gap
    this.noseJointCore = new THREE.Mesh(
      buildFuselageLoft(
        // Slightly inside the skin, and following its taper either side of the joint
        [noseStations[4], boxStation, noseStations[6]].map((st, i) => {
          const f = i === 1 ? 0 : 0.45;
          const mix = (a: number, b: number) => a + (b - a) * f;
          return {
            ...boxStation,
            z: mix(boxStation.z, st.z),
            cy: mix(boxStation.cy, st.cy),
            halfW: mix(boxStation.halfW, st.halfW) * 0.86,
            topH: mix(boxStation.topH, st.topH) * 0.86,
            botH: mix(boxStation.botH, st.botH) * 0.86,
          };
        }),
        14
      ),
      stubMat
    );
    this.noseJointCore.visible = false;
    this.chassisTiltGroup.add(this.noseJointCore);

    // Jagged exposed carbon crash-structure stub (hidden until the nose cone detaches)
    const stubShape = new THREE.Shape();
    const stubPts = 26;
    for (let i = 0; i < stubPts; i++) {
      const th = (i / stubPts) * Math.PI * 2;
      const r = i % 2 === 0 ? 0.97 : 0.62 + jag(i) * 0.25;
      const px = Math.cos(th) * tipStation.halfW * r;
      const py = Math.sin(th) * (Math.sin(th) >= 0 ? tipStation.topH : tipStation.botH) * r;
      if (i === 0) stubShape.moveTo(px, py);
      else stubShape.lineTo(px, py);
    }
    stubShape.closePath();
    const stubCap = new THREE.Mesh(new THREE.ShapeGeometry(stubShape), stubMat);
    this.noseStub.add(stubCap);
    const crashCoreGeo = new THREE.CylinderGeometry(0.048, 0.064, 0.09, 9, 1, true);
    crashCoreGeo.rotateX(Math.PI / 2);
    const crashCore = new THREE.Mesh(crashCoreGeo, stubMat);
    crashCore.position.z = -0.04;
    this.noseStub.add(crashCore);
    const shardGeo = new THREE.TetrahedronGeometry(0.03);
    for (let i = 0; i < 11; i++) {
      const th = (i / 11) * Math.PI * 2 + jag(i + 40) * 0.4;
      const shard = new THREE.Mesh(shardGeo, i % 3 === 0 ? noseLiveryMat : stubMat);
      const len = 0.9 + jag(i + 70) * 2.4;
      shard.scale.set(0.7, 0.5, len);
      shard.position.set(
        Math.cos(th) * tipStation.halfW * 0.9,
        Math.sin(th) * (Math.sin(th) >= 0 ? tipStation.topH : tipStation.botH) * 0.9,
        -0.012 * len
      );
      shard.rotation.set(jag(i + 90) * 0.6, jag(i + 120) * 0.6, th);
      this.noseStub.add(shard);
    }
    this.noseStub.position.copy(this.noseTipGroup.position);
    this.noseStub.visible = false;
    this.noseBoxGroup.add(this.noseStub);

    // FIA nose-camera pods recessed into both flanks of the nose box
    for (const side of [-1, 1] as const) {
      const podStations: FuselageStation[] = [
        { z: -2.9, cx: side * 0.143, cy: 0.318, halfW: 0.016, topH: 0.017, botH: 0.017, topExp: 2.6, botExp: 2.6 },
        { z: -2.86, cx: side * 0.149, cy: 0.322, halfW: 0.023, topH: 0.023, botH: 0.023, topExp: 2.6, botExp: 2.6 },
        { z: -2.76, cx: side * 0.152, cy: 0.33, halfW: 0.02, topH: 0.02, botH: 0.02, topExp: 2.4, botExp: 2.4 },
        { z: -2.66, cx: side * 0.152, cy: 0.34, halfW: 0.006, topH: 0.008, botH: 0.008, topExp: 2, botExp: 2 },
      ];
      const pod = new THREE.Mesh(buildFuselageLoft(podStations, 12), glossyCarbonMat);
      const lens = new THREE.Mesh(new THREE.CircleGeometry(0.0115, 14), cameraGlassMat);
      lens.rotation.y = Math.PI;
      lens.position.set(side * 0.145, 0.318, -2.928);
      this.noseBoxGroup.attach(pod);
      this.noseBoxGroup.attach(lens);
    }

    // Pitot tube array on the chassis top: tall centre mast flanked by two shorter yaw probes
    for (const [x, h] of [[0, 0.095], [-0.055, 0.06], [0.055, 0.06]] as const) {
      const base = new THREE.Mesh(new THREE.CylinderGeometry(0.004, 0.007, h, 8), glossyCarbonMat);
      base.position.set(x, 0.592 + h / 2 - 0.02, -1.56);
      base.rotation.x = 0.25;
      const probe = new THREE.Mesh(new THREE.CylinderGeometry(0.0026, 0.0036, 0.11, 8), accentMat);
      probe.rotation.x = Math.PI / 2;
      probe.position.set(x, 0.592 + h - 0.02, -1.61);
      this.chassisTiltGroup.add(base, probe);
    }

    // 2026 nose-tip pitot tube: carbon fairing + forward total-pressure probe with machined tip
    const noseFairing = new THREE.Mesh(new THREE.CylinderGeometry(0.009, 0.022, 0.07, 10), glossyCarbonMat);
    noseFairing.rotation.x = -Math.PI / 2; // narrow (+Y) end points forward (-Z)
    noseFairing.position.set(0, 0.202, -3.49);
    const noseProbe = new THREE.Mesh(new THREE.CylinderGeometry(0.0032, 0.0036, 0.16, 8), titaniumMat);
    noseProbe.rotation.x = -Math.PI / 2;
    noseProbe.position.set(0, 0.202, -3.605);
    const noseProbeTip = new THREE.Mesh(new THREE.CylinderGeometry(0.0022, 0.0048, 0.014, 8), accentMat);
    noseProbeTip.rotation.x = -Math.PI / 2;
    noseProbeTip.position.set(0, 0.202, -3.69);
    for (const part of [noseFairing, noseProbe, noseProbeTip]) this.noseTipGroup.attach(part);

    // Under-nose ride-height laser sensor mast + housing + red emitter lens
    const laserMast = buildTeardropStrut(
      new THREE.Vector3(0, 0.225, -2.84),
      new THREE.Vector3(0, 0.152, -2.865),
      0.034,
      0.01,
      glossyCarbonMat
    );
    const laserHousingGeo = new THREE.CapsuleGeometry(0.013, 0.03, 3, 8);
    laserHousingGeo.rotateX(Math.PI / 2);
    const laserHousing = new THREE.Mesh(laserHousingGeo, darkIntakeMat);
    laserHousing.position.set(0, 0.145, -2.865);
    const laserLens = new THREE.Mesh(
      new THREE.CircleGeometry(0.007, 10),
      new THREE.MeshStandardMaterial({ color: 0x400000, emissive: 0xff1a1a, emissiveIntensity: 1.4, roughness: 0.1 })
    );
    laserLens.rotation.x = Math.PI / 2; // faces the ground (-Y)
    laserLens.position.set(0, 0.1315, -2.872);
    for (const part of [laserMast, laserHousing, laserLens]) this.noseBoxGroup.attach(part);

    // =========================================================================
    // 2. Sculpted Cockpit Tub Surround, Headrest, Airbox & Dorsal Shark-Fin
    // =========================================================================
    // Dark carbon recessed cockpit floor tub + inner survival cell shell
    const cockpitFloorShape = new THREE.Shape();
    cockpitFloorShape.moveTo(-0.34, -0.72);
    cockpitFloorShape.quadraticCurveTo(-0.37, -0.32, -0.32, 0.16);
    cockpitFloorShape.lineTo(0.32, 0.16);
    cockpitFloorShape.quadraticCurveTo(0.37, -0.32, 0.34, -0.72);
    cockpitFloorShape.closePath();
    const cockpitFloorGeo = new THREE.ExtrudeGeometry(cockpitFloorShape, {
      depth: 0.12,
      curveSegments: 6,
      bevelEnabled: false,
    });
    cockpitFloorGeo.rotateX(Math.PI / 2);
    const cockpitTubFloor = new THREE.Mesh(cockpitFloorGeo, darkIntakeMat);
    cockpitTubFloor.position.set(0, 0.30, 0);
    this.chassisTiltGroup.add(cockpitTubFloor);

    // Sculpted left & right curved cockpit coaming walls (smooth lofted ribs, zero boxes!)
    for (const side of [-1, 1] as const) {
      const coamStations: FuselageStation[] = [
        { z: -0.76, cx: side * 0.32, cy: 0.45, halfW: 0.055, topH: 0.18, botH: 0.22, topExp: 2.2, botExp: 2.4 },
        { z: -0.52, cx: side * 0.345, cy: 0.46, halfW: 0.062, topH: 0.195, botH: 0.23, topExp: 2.2, botExp: 2.4 },
        { z: -0.22, cx: side * 0.352, cy: 0.48, halfW: 0.065, topH: 0.21, botH: 0.24, topExp: 2.2, botExp: 2.4 },
        { z: 0.04, cx: side * 0.325, cy: 0.51, halfW: 0.068, topH: 0.23, botH: 0.25, topExp: 2.2, botExp: 2.4 },
        { z: 0.22, cx: side * 0.265, cy: 0.54, halfW: 0.072, topH: 0.22, botH: 0.25, topExp: 2.2, botExp: 2.4 },
        { z: 0.56, cx: side * 0.17, cy: 0.5, halfW: 0.05, topH: 0.1, botH: 0.2, topExp: 2.2, botExp: 2.4 }, // blends into the cover
      ];
      const coamGeo = buildFuselageLoft(coamStations, 12, { capFront: true, capRear: true });
      const coamMesh = new THREE.Mesh(coamGeo, bodyPaintMat);
      coamMesh.castShadow = true;
      this.chassisTiltGroup.add(coamMesh);

      // Matte carbon padded cockpit headrest collar curve
      const padCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(side * 0.28, 0.625, -0.58),
        new THREE.Vector3(side * 0.295, 0.648, -0.28),
        new THREE.Vector3(side * 0.265, 0.688, -0.02),
        new THREE.Vector3(side * 0.16, 0.725, 0.09),
      ]);
      const padMesh = new THREE.Mesh(new THREE.TubeGeometry(padCurve, 10, 0.028, 6, false), carbonMat);
      this.chassisTiltGroup.add(padMesh);

      // Sculpted fireproof headrest side bolster (bridges cockpit rim -> helmet, sits on the shoulders)
      const headrestStations: FuselageStation[] = [
        { z: -0.34, cx: side * 0.24, cy: 0.725, halfW: 0.05, topH: 0.04, botH: 0.05, topExp: 2.6, botExp: 2.8 },
        { z: -0.26, cx: side * 0.235, cy: 0.738, halfW: 0.064, topH: 0.055, botH: 0.062, topExp: 2.8, botExp: 3.0 },
        { z: -0.12, cx: side * 0.235, cy: 0.748, halfW: 0.066, topH: 0.062, botH: 0.066, topExp: 2.8, botExp: 3.0 },
        { z: 0.02, cx: side * 0.225, cy: 0.752, halfW: 0.062, topH: 0.06, botH: 0.066, topExp: 2.8, botExp: 3.0 },
        { z: 0.07, cx: side * 0.21, cy: 0.75, halfW: 0.05, topH: 0.05, botH: 0.06, topExp: 2.6, botExp: 2.8 },
      ];
      const headrest = new THREE.Mesh(buildFuselageLoft(headrestStations, 12), headrestMat);
      headrest.castShadow = true;
      this.chassisTiltGroup.add(headrest);

      // Crimson stitched piping along the bolster crown
      const pipingCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(side * 0.24, 0.766, -0.33),
        new THREE.Vector3(side * 0.236, 0.795, -0.23),
        new THREE.Vector3(side * 0.233, 0.809, -0.04),
        new THREE.Vector3(side * 0.212, 0.8, 0.07),
      ]);
      this.chassisTiltGroup.add(
        new THREE.Mesh(new THREE.TubeGeometry(pipingCurve, 10, 0.0045, 4, false), bodyPaintMat)
      );
    }

    // Rear headrest pad wrapping behind the helmet into the engine-cover face
    const rearPadCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(-0.2, 0.75, 0.05),
      new THREE.Vector3(-0.1, 0.77, 0.07),
      new THREE.Vector3(0, 0.775, 0.075),
      new THREE.Vector3(0.1, 0.77, 0.07),
      new THREE.Vector3(0.2, 0.75, 0.05),
    ]);
    const rearPad = new THREE.Mesh(new THREE.TubeGeometry(rearPadCurve, 12, 0.052, 8, false), headrestMat);
    this.chassisTiltGroup.add(rearPad);

    // Raised carbon dash surround / cockpit front rim lip framing the steering wheel + gold accent
    const dashCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(-0.33, 0.648, -0.6),
      new THREE.Vector3(-0.25, 0.632, -0.72),
      new THREE.Vector3(0, 0.664, -0.775),
      new THREE.Vector3(0.25, 0.632, -0.72),
      new THREE.Vector3(0.33, 0.648, -0.6),
    ]);
    const dashSurround = new THREE.Mesh(new THREE.TubeGeometry(dashCurve, 22, 0.022, 8, false), glossyCarbonMat);
    dashSurround.castShadow = true;
    const dashAccent = new THREE.Mesh(new THREE.TubeGeometry(dashCurve, 22, 0.0045, 4, false), accentMat);
    dashAccent.position.set(0, 0.021, 0.004);
    this.chassisTiltGroup.add(dashSurround, dashAccent);

    // Sculpted T-Cam pod + optical lens on top of the roll hoop. Its front face sits at z >= 0.33, i.e.
    // always BEHIND and ~0.25 m below the T-Cam eye (y = 1.46, z = 0.28 +/- 0.035): never in frustum.
    const tcamPodStations: FuselageStation[] = [
      { z: 0.33, cx: 0, cy: 1.17, halfW: 0.03, topH: 0.026, botH: 0.024, topExp: 2.4, botExp: 2.4 },
      { z: 0.37, cx: 0, cy: 1.172, halfW: 0.044, topH: 0.036, botH: 0.032, topExp: 2.4, botExp: 2.4 },
      { z: 0.46, cx: 0, cy: 1.163, halfW: 0.04, topH: 0.032, botH: 0.03, topExp: 2.2, botExp: 2.4 },
      { z: 0.56, cx: 0, cy: 1.14, halfW: 0.02, topH: 0.016, botH: 0.016, topExp: 1.8, botExp: 2.2 },
    ];
    const tcamPod = new THREE.Mesh(buildFuselageLoft(tcamPodStations, 12, { capFront: false }), glossyCarbonMat);
    const tcamPylon = buildTeardropStrut(
      new THREE.Vector3(0, 1.1, 0.45),
      new THREE.Vector3(0, 1.15, 0.43),
      0.07,
      0.016,
      glossyCarbonMat
    );
    const tcamBezelGeo = new THREE.CylinderGeometry(0.031, 0.024, 0.014, 14); // wide rear seals pod nose
    tcamBezelGeo.rotateX(Math.PI / 2);
    const tcamBezel = new THREE.Mesh(tcamBezelGeo, darkIntakeMat);
    tcamBezel.position.set(0, 1.17, 0.334);
    const tcamLens = new THREE.Mesh(new THREE.CircleGeometry(0.019, 14), cameraGlassMat);
    tcamLens.rotation.y = Math.PI; // faces forward (-Z)
    tcamLens.position.set(0, 1.17, 0.3265);
    this.chassisTiltGroup.add(tcamPod, tcamPylon, tcamBezel, tcamLens);

    // Fluorescent yellow side camera housings on black winglets (the FIA "T" of the T-Cam)
    for (const side of [-1, 1] as const) {
      addPlate(
        this.chassisTiltGroup,
        onSide(side, [[0.03, 1.172, 0.38], [0.085, 1.176, 0.385]]),
        onSide(side, [[0.03, 1.166, 0.48], [0.085, 1.172, 0.465]]),
        0.012,
        glossyCarbonMat,
        3
      );
      const housing = new THREE.Mesh(
        buildFuselageLoft(
          [
            { z: 0.345, cx: side * 0.1, cy: 1.176, halfW: 0.014, topH: 0.016, botH: 0.016, topExp: 2.6, botExp: 2.6 },
            { z: 0.375, cx: side * 0.1, cy: 1.177, halfW: 0.021, topH: 0.023, botH: 0.023, topExp: 2.6, botExp: 2.6 },
            { z: 0.45, cx: side * 0.1, cy: 1.175, halfW: 0.02, topH: 0.021, botH: 0.021, topExp: 2.4, botExp: 2.4 },
            { z: 0.49, cx: side * 0.1, cy: 1.173, halfW: 0.013, topH: 0.014, botH: 0.014, topExp: 2.2, botExp: 2.2 },
          ],
          12
        ),
        cameraYellowMat
      );
      this.chassisTiltGroup.add(housing);
    }

    // Tapered Engine Cover & Roll-Hoop Spine (z = +0.06 -> +1.95)
    // Kept cleanly below y = 1.16 at z = 0.28 so T-Cam at (0, 1.46, 0.28) has crystal-clear clearance!
    const engineCoverStations: FuselageStation[] = [
      { z: 0.06, cx: 0, cy: 0.62, halfW: 0.315, topH: 0.34, botH: 0.42, topExp: 2.1, botExp: 2.6 },
      { z: 0.14, cx: 0, cy: 0.64, halfW: 0.31, topH: 0.42, botH: 0.44, topExp: 1.9, botExp: 2.6 },
      { z: 0.24, cx: 0, cy: 0.65, halfW: 0.3, topH: 0.46, botH: 0.45, topExp: 1.72, botExp: 2.6 },
      { z: 0.48, cx: 0, cy: 0.62, halfW: 0.27, topH: 0.44, botH: 0.43, topExp: 1.5, botExp: 2.6 },
      { z: 0.85, cx: 0, cy: 0.56, halfW: 0.222, topH: 0.375, botH: 0.37, topExp: 1.4, botExp: 2.5 },
      { z: 1.24, cx: 0, cy: 0.50, halfW: 0.168, topH: 0.285, botH: 0.31, topExp: 1.4, botExp: 2.4 },
      { z: 1.60, cx: 0, cy: 0.44, halfW: 0.118, topH: 0.195, botH: 0.23, topExp: 1.55, botExp: 2.2 },
      { z: 1.86, cx: 0, cy: 0.41, halfW: 0.092, topH: 0.135, botH: 0.16, topExp: 1.8, botExp: 2.1 },
      { z: 1.95, cx: 0, cy: 0.40, halfW: 0.072, topH: 0.095, botH: 0.12, topExp: 2.0, botExp: 2.0 },
    ];
    const engineCoverGeo = buildFuselageLoft(engineCoverStations, 32, {
      capFront: true,
      capRear: true,
      uvMode: 'wrap',
    });
    const engineCover = new THREE.Mesh(engineCoverGeo, engineCoverMat);
    engineCover.castShadow = true;
    engineCover.receiveShadow = true;
    this.chassisTiltGroup.add(engineCover);

    // Sculpted 2026 Triangular/Oval Carbon Airbox Scoop above driver head (y = 0.94..1.14, z = 0.08..0.34)
    const airboxStations: FuselageStation[] = [
      { z: 0.08, cx: 0, cy: 1.01, halfW: 0.135, topH: 0.12, botH: 0.09, topExp: 1.6, botExp: 2.4 },
      { z: 0.22, cx: 0, cy: 1.03, halfW: 0.145, topH: 0.125, botH: 0.10, topExp: 1.55, botExp: 2.4 },
      { z: 0.44, cx: 0, cy: 1.00, halfW: 0.115, topH: 0.105, botH: 0.09, topExp: 1.55, botExp: 2.3 },
      { z: 0.72, cx: 0, cy: 0.93, halfW: 0.068, topH: 0.075, botH: 0.07, topExp: 1.6, botExp: 2.2 },
    ];
    const airboxGeo = buildFuselageLoft(airboxStations, 14, { capFront: false, capRear: true });
    const airboxScoop = new THREE.Mesh(airboxGeo, glossyCarbonMat);
    airboxScoop.castShadow = true;
    this.chassisTiltGroup.add(airboxScoop);

    // Triangular intake mouth: rolled carbon lip around a recessed dark duct
    const mouthStation = airboxStations[0];
    const mouthLipCurve = new THREE.CatmullRomCurve3(
      stationOutline(mouthStation, 0.97).map((q) => new THREE.Vector3(q.x, q.y, mouthStation.z)),
      true
    );
    const mouthLip = new THREE.Mesh(new THREE.TubeGeometry(mouthLipCurve, 56, 0.01, 6, true), glossyCarbonMat);
    const airboxHole = new THREE.Mesh(
      new THREE.ShapeGeometry(new THREE.Shape(stationOutline(mouthStation, 1))),
      darkIntakeMat
    );
    airboxHole.position.z = mouthStation.z + 0.012;
    airboxHole.rotation.y = Math.PI;
    const airboxSplitter = buildTeardropStrut(
      new THREE.Vector3(0, 0.93, 0.09),
      new THREE.Vector3(0, 1.11, 0.09),
      0.04,
      0.014,
      glossyCarbonMat
    );
    this.chassisTiltGroup.add(mouthLip, airboxHole, airboxSplitter);

    // Sculpted Dorsal Shark-Fin (safely behind the T-Cam at z = 0.28, ending ahead of the rear wing mainplane)
    const finShape = new THREE.Shape();
    finShape.moveTo(0.46, 1.06);
    finShape.quadraticCurveTo(0.82, 1.08, 1.3, 1.01);
    finShape.quadraticCurveTo(1.47, 0.985, 1.475, 0.93);
    finShape.quadraticCurveTo(1.49, 0.78, 1.6, 0.6);
    finShape.lineTo(1.2, 0.62);
    finShape.quadraticCurveTo(0.9, 0.72, 0.46, 0.86);
    finShape.closePath();

    const finGeo = new THREE.ExtrudeGeometry(finShape, {
      depth: 0.022,
      curveSegments: 12,
      bevelEnabled: true,
      bevelThickness: 0.006,
      bevelSize: 0.005,
      bevelSegments: 1,
    });
    // ExtrudeGeometry builds in XY plane (X = z_car, Y = y_car, Z = thickness).
    // Rotate +Y by -PI/2 maps local +X -> +Z, local +Y -> +Y, local +Z -> -X
    finGeo.translate(0, 0, -0.011);
    finGeo.rotateY(-Math.PI / 2);
    finGeo.computeVertexNormals();
    const dorsalFin = new THREE.Mesh(finGeo, bodyPaintMat);
    dorsalFin.castShadow = true;
    this.chassisTiltGroup.add(dorsalFin);

    // High-res livery decals clipped exactly to the fin silhouette (ShapeGeometry of the same outline).
    // Built facing -X; the +X decal is mirrored at object level (three.js flips winding for det < 0).
    const finDecalGeo = new THREE.ShapeGeometry(finShape, 12);
    finDecalGeo.rotateY(-Math.PI / 2);
    const finDecalL = new THREE.Mesh(finDecalGeo, sharkFinMatL);
    finDecalL.position.x = -0.0185;
    const finDecalR = new THREE.Mesh(finDecalGeo, sharkFinMatR);
    finDecalR.position.x = 0.0185;
    finDecalR.scale.x = -1;
    this.chassisTiltGroup.add(finDecalR, finDecalL);

    // Rear FIA crash structure carrying the vertical rain / ERS LED strip
    const crashStructure = new THREE.Mesh(
      buildFuselageLoft(
        [
          { z: 1.84, cx: 0, cy: 0.385, halfW: 0.075, topH: 0.1, botH: 0.11, topExp: 3, botExp: 3 },
          { z: 1.94, cx: 0, cy: 0.385, halfW: 0.056, topH: 0.088, botH: 0.088, topExp: 4, botExp: 4 },
          { z: 2.03, cx: 0, cy: 0.385, halfW: 0.04, topH: 0.082, botH: 0.082, topExp: 5, botExp: 5 },
        ],
        20
      ),
      glossyCarbonMat
    );
    crashStructure.castShadow = true;
    this.chassisTiltGroup.add(crashStructure);

    this.rainLightMat = new THREE.MeshStandardMaterial({
      color: 0x1a0505,
      emissive: LED_RED,
      emissiveIntensity: 1.2,
      roughness: 0.2,
    });
    const ledBezel = new THREE.Mesh(new THREE.BoxGeometry(0.044, 0.15, 0.012), darkIntakeMat);
    ledBezel.position.set(0, 0.385, 2.044);
    this.chassisTiltGroup.add(ledBezel);
    const ledGeo = new THREE.BoxGeometry(0.028, 0.0135, 0.008);
    for (let i = 0; i < 8; i++) {
      const led = new THREE.Mesh(ledGeo, this.rainLightMat);
      led.position.set(0, 0.385 + (i - 3.5) * 0.0172, 2.051);
      this.chassisTiltGroup.add(led);
    }
    this.rainGlowMat = new THREE.SpriteMaterial({
      map: glowTex,
      color: LED_RED,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.rainGlow = new THREE.Sprite(this.rainGlowMat);
    this.rainGlow.scale.set(0.24, 0.42, 1);
    this.rainGlow.position.set(0, 0.385, 2.08);
    this.rainGlow.visible = false;
    this.chassisTiltGroup.add(this.rainGlow);

    // Central heat-tinted titanium tailpipe above the crash structure
    const tailpipeMat = new THREE.MeshPhysicalMaterial({
      color: 0x8a8299,
      roughness: 0.3,
      metalness: 0.92,
      clearcoat: 0.3,
      side: THREE.DoubleSide,
    });
    const tailpipeGeo = new THREE.CylinderGeometry(0.036, 0.04, 0.16, 16, 1, true);
    tailpipeGeo.rotateX(Math.PI / 2);
    const tailpipe = new THREE.Mesh(tailpipeGeo, tailpipeMat);
    tailpipe.position.set(0, 0.52, 1.93);
    // Recessed bore + inner liner that glow orange at sustained high RPM
    this.exhaustGlowMat = new THREE.MeshStandardMaterial({
      color: 0x090b0f,
      emissive: 0xff5a14,
      emissiveIntensity: 0,
      roughness: 0.92,
      metalness: 0.1,
      side: THREE.DoubleSide,
    });
    const tailpipeBore = new THREE.Mesh(new THREE.CircleGeometry(0.0355, 16), this.exhaustGlowMat);
    tailpipeBore.position.set(0, 0.52, 1.945);
    const tailpipeLinerGeo = new THREE.CylinderGeometry(0.0345, 0.0355, 0.05, 16, 1, true);
    tailpipeLinerGeo.rotateX(Math.PI / 2);
    const tailpipeLiner = new THREE.Mesh(tailpipeLinerGeo, this.exhaustGlowMat);
    tailpipeLiner.position.set(0, 0.52, 1.97); // stops short of the lip, leaving a bare titanium rim
    this.chassisTiltGroup.add(tailpipe, tailpipeBore, tailpipeLiner);

    // Blue-core / orange-plume gearshift exhaust pop flame (additive, hidden unless t.shiftPop > 0.5)
    const buildFlameCone = (radius: number, length: number, segs: number, mat: THREE.Material) => {
      const geo = new THREE.ConeGeometry(radius, length, segs, 1, true);
      geo.rotateX(Math.PI / 2); // apex -> +Z (rearward)
      geo.translate(0, 0, length / 2);
      return new THREE.Mesh(geo, mat);
    };
    const flameMatParams = {
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    } as const;
    this.flameOuterMat = new THREE.MeshBasicMaterial({ ...flameMatParams, color: 0xff7a1a, opacity: 0 });
    this.flameCoreMat = new THREE.MeshBasicMaterial({ ...flameMatParams, color: 0x4fa8ff, opacity: 0 });
    const flameGlow = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: glowTex,
        color: 0xff9a3c,
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
    );
    flameGlow.scale.setScalar(0.32);
    flameGlow.position.z = 0.05;
    this.exhaustFlame.add(
      buildFlameCone(0.046, 0.34, 12, this.flameOuterMat),
      buildFlameCone(0.028, 0.14, 10, this.flameCoreMat),
      flameGlow
    );
    this.exhaustFlame.position.set(0, 0.52, 2.01);
    this.exhaustFlame.visible = false;
    this.chassisTiltGroup.add(this.exhaustFlame);

    // =========================================================================
    // 3. Sculpted Downwash "Coke-Bottle" Sidepods + P-Inlets + Aero Mirrors
    // =========================================================================
    const sidepodStations: SidepodStation[] = [
      { z: -1.06, inboardX: 0.33, outboardX: 0.70, botY: 0.36, midY: 0.47, topY: 0.565, undercutIn: 0.55, topGully: 0.0 },
      { z: -0.96, inboardX: 0.32, outboardX: 0.735, botY: 0.24, midY: 0.445, topY: 0.574, undercutIn: 0.9, topGully: 0.01 },
      { z: -0.74, inboardX: 0.31, outboardX: 0.75, botY: 0.14, midY: 0.43, topY: 0.57, undercutIn: 1.12, topGully: 0.022 },
      { z: -0.46, inboardX: 0.30, outboardX: 0.75, botY: 0.118, midY: 0.412, topY: 0.553, undercutIn: 1.1, topGully: 0.036 },
      { z: -0.14, inboardX: 0.29, outboardX: 0.732, botY: 0.115, midY: 0.385, topY: 0.526, undercutIn: 0.96, topGully: 0.048 },
      { z: 0.18, inboardX: 0.27, outboardX: 0.685, botY: 0.115, midY: 0.35, topY: 0.486, undercutIn: 0.74, topGully: 0.052 },
      { z: 0.52, inboardX: 0.23, outboardX: 0.6, botY: 0.118, midY: 0.312, topY: 0.434, undercutIn: 0.48, topGully: 0.043 },
      { z: 0.84, inboardX: 0.185, outboardX: 0.475, botY: 0.13, midY: 0.283, topY: 0.377, undercutIn: 0.26, topGully: 0.027 },
      { z: 1.15, inboardX: 0.15, outboardX: 0.345, botY: 0.16, midY: 0.268, topY: 0.335, undercutIn: 0.1, topGully: 0.012 },
      { z: 1.48, inboardX: 0.11, outboardX: 0.235, botY: 0.20, midY: 0.27, topY: 0.315, undercutIn: 0.0, topGully: 0.0 },
    ];

    /** Point on the sidepod's upper surface; f runs -1 (inboard) to 1 (outboard). Mirrors buildSidepodLoft. */
    const sidepodTopAt = (z: number, f: number, lift: number): Vec3Tuple => {
      let i = 1;
      while (i < sidepodStations.length - 1 && sidepodStations[i].z < z) i++;
      const c = Math.pow(Math.abs(f), 1.2);
      const sy = Math.pow(1 - c * c, 2.5 / 6);
      const gully = Math.pow(Math.max(0, 1 - c * 1.45), 2);
      const at = (st: SidepodStation): [number, number] => [
        (st.inboardX + st.outboardX) / 2 + ((st.outboardX - st.inboardX) / 2) * f,
        st.midY + (st.topY - st.midY) * sy - st.topGully * gully,
      ];
      const [x0, y0] = at(sidepodStations[i - 1]);
      const [x1, y1] = at(sidepodStations[i]);
      const k = (z - sidepodStations[i - 1].z) / (sidepodStations[i].z - sidepodStations[i - 1].z);
      return [x0 + (x1 - x0) * k, y0 + (y1 - y0) * k + lift, z];
    };

    const inletMat = darkIntakeMat.clone();
    inletMat.side = THREE.DoubleSide;
    for (const side of [-1, 1] as const) {
      const sidepodGeo = buildSidepodLoft(side, sidepodStations, 32);
      const sidepodMesh = new THREE.Mesh(sidepodGeo, sidepodLiveryMat);
      sidepodMesh.castShadow = true;
      sidepodMesh.receiveShadow = true;
      this.chassisTiltGroup.add(sidepodMesh);

      // Radiator inlet: dark mouth cut to the sidepod's own front section, framed by a rolled carbon lip
      const podPos = sidepodGeo.getAttribute('position');
      const inletRing: THREE.Vector2[] = [];
      for (let j = 0; j < 32; j++) inletRing.push(new THREE.Vector2(podPos.getX(j), podPos.getY(j)));
      const inletMouth = new THREE.Mesh(new THREE.ShapeGeometry(new THREE.Shape(inletRing)), inletMat);
      inletMouth.position.z = sidepodStations[0].z - 0.013;
      const inletLipCurve = new THREE.CatmullRomCurve3(
        inletRing.map((q) => new THREE.Vector3(q.x, q.y, sidepodStations[0].z - 0.008)),
        true
      );
      const inletLip = new THREE.Mesh(new THREE.TubeGeometry(inletLipCurve, 64, 0.009, 6, true), glossyCarbonMat);
      this.chassisTiltGroup.add(inletMouth, inletLip);

      // Overhanging "shark" upper intake lip: a thin blade projecting ahead of the inlet
      addPlate(
        this.chassisTiltGroup,
        onSide(side, [[0.335, 0.574, -1.12], [0.54, 0.58, -1.135], [0.705, 0.548, -1.085]]),
        onSide(side, [[0.335, 0.578, -1.035], [0.54, 0.583, -1.035], [0.712, 0.541, -1.02]]),
        0.012,
        trimMat
      );

      // Livery pinstripe flowing along the outer sidepod shoulder into the Coke-bottle tail
      const stripeCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(side * 0.722, 0.505, -0.94),
        new THREE.Vector3(side * 0.747, 0.478, -0.45),
        new THREE.Vector3(side * 0.683, 0.416, 0.18),
        new THREE.Vector3(side * 0.51, 0.335, 0.78),
        new THREE.Vector3(side * 0.262, 0.297, 1.38),
      ]);
      const sideStripe = new THREE.Mesh(new THREE.TubeGeometry(stripeCurve, 20, 0.006, 4, false), accentMat);
      this.chassisTiltGroup.add(sideStripe);

      // Horizontal cooling gills across the sidepod top: dark slots under raised carbon blades
      for (let i = 0; i < 8; i++) {
        const z = -0.46 + i * 0.085;
        const spanPts = (dz: number, lift: number) =>
          onSide(side, [-0.52, -0.26, 0, 0.26, 0.52].map((f) => sidepodTopAt(z + dz, f, lift)));
        addPlate(this.chassisTiltGroup, spanPts(0.004, 0.0015), spanPts(0.05, 0.0015), 0.003, darkIntakeMat, 10);
        addPlate(this.chassisTiltGroup, spanPts(-0.008, 0.002), spanPts(0.03, 0.013), 0.003, glossyCarbonMat, 10);
      }

      // Sculpted Aerodynamic Wing Mirrors (teardrop carbon stalk + curved teardrop pod)
      const mirrorStalk = buildTeardropStrut(
        new THREE.Vector3(side * 0.36, 0.615, -0.78),
        new THREE.Vector3(side * 0.635, 0.662, -0.82),
        0.042,
        0.012,
        glossyCarbonMat
      );
      const mirrorPodGeo = new THREE.SphereGeometry(0.052, 18, 12);
      mirrorPodGeo.scale(1.75, 0.6, 1.4);
      const mirrorPod = new THREE.Mesh(mirrorPodGeo, bodyPaintMat);
      mirrorPod.position.set(side * 0.675, 0.67, -0.82);
      mirrorPod.rotation.y = side * -0.14;
      mirrorPod.castShadow = true;

      const mirrorGlassGeo = new THREE.CircleGeometry(0.046, 12);
      mirrorGlassGeo.scale(1.6, 0.55, 1);
      const mirrorGlass = new THREE.Mesh(
        mirrorGlassGeo,
        new THREE.MeshPhysicalMaterial({
          color: 0xaad0f5,
          metalness: 0.96,
          roughness: 0.04,
          clearcoat: 1.0,
        })
      );
      mirrorGlass.position.set(side * 0.675, 0.67, -0.752);
      mirrorGlass.rotation.y = side * -0.14;
      this.chassisTiltGroup.add(mirrorStalk, mirrorPod, mirrorGlass);
    }

    // =========================================================================
    // 4. 2026 Floor: In-Wash Floorboards, Edge Wing & Strakes, Stepped Diffuser
    // =========================================================================
    const floorShape = new THREE.Shape();
    floorShape.moveTo(0, -1.6); // Front T-tray bib tip
    floorShape.lineTo(0.22, -1.5);
    floorShape.quadraticCurveTo(0.42, -1.34, 0.71, -1.16);
    floorShape.quadraticCurveTo(0.755, -1.1, 0.76, -0.9);
    floorShape.lineTo(0.76, 0.7);
    floorShape.quadraticCurveTo(0.74, 0.96, 0.54, 1.08); // Rear tire cutout taper
    floorShape.lineTo(0.5, 1.34);
    floorShape.lineTo(-0.5, 1.34);
    floorShape.lineTo(-0.54, 1.08);
    floorShape.quadraticCurveTo(-0.74, 0.96, -0.76, 0.7);
    floorShape.lineTo(-0.76, -0.9);
    floorShape.quadraticCurveTo(-0.755, -1.1, -0.71, -1.16);
    floorShape.quadraticCurveTo(-0.42, -1.34, -0.22, -1.5);
    floorShape.closePath();

    const floorGeo = new THREE.ExtrudeGeometry(floorShape, {
      depth: 0.03,
      curveSegments: 10,
      bevelEnabled: true,
      bevelThickness: 0.006,
      bevelSize: 0.008,
      bevelSegments: 1,
    });
    floorGeo.rotateX(Math.PI / 2);
    const carbonFloor = new THREE.Mesh(floorGeo, floorMat);
    carbonFloor.position.set(0, 0.115, 0);
    carbonFloor.castShadow = true;
    carbonFloor.receiveShadow = true;
    this.chassisTiltGroup.add(carbonFloor);

    for (const side of [-1, 1] as const) {
      // In-wash floorboards ahead of the sidepods: leading edges outboard, trailing edges turned in
      for (let k = 0; k < 3; k++) {
        const x = 0.4 + k * 0.105;
        const z = -1.46 + k * 0.08;
        const h = 0.27 - k * 0.035;
        addPlate(
          this.chassisTiltGroup,
          onSide(side, [[x + 0.06, 0.115, z], [x + 0.045, 0.115, z + 0.18], [x - 0.02, 0.115, z + 0.38]]),
          onSide(side, [[x + 0.08, h - 0.03, z + 0.07], [x + 0.06, h, z + 0.2], [x - 0.015, h - 0.015, z + 0.38]]),
          0.008,
          k === 2 ? bodyPaintMat : glossyCarbonMat
        );
      }

      // Raised floor-edge wing running the length of the sidepod, with its accent lip
      const edgeInner = onSide(side, [[0.752, 0.14, -0.92], [0.762, 0.134, -0.35], [0.758, 0.142, 0.3], [0.69, 0.165, 0.84]]);
      const edgeOuter = onSide(side, [[0.786, 0.156, -0.86], [0.806, 0.158, -0.35], [0.8, 0.172, 0.3], [0.722, 0.205, 0.87]]);
      addPlate(this.chassisTiltGroup, edgeInner, edgeOuter, 0.007, floorMat, 20);
      const edgeLip = new THREE.CatmullRomCurve3(edgeOuter.map((q) => new THREE.Vector3(...q)));
      this.chassisTiltGroup.add(new THREE.Mesh(new THREE.TubeGeometry(edgeLip, 20, 0.005, 5, false), accentMat));
      for (const [x, z] of [[0.764, -0.75], [0.772, -0.35], [0.771, 0.05], [0.762, 0.4]] as const) {
        addPlate(
          this.chassisTiltGroup,
          onSide(side, [[x, 0.112, z], [x, 0.112, z + 0.07]]),
          onSide(side, [[x + 0.008, 0.15, z + 0.012], [x + 0.008, 0.15, z + 0.07]]),
          0.005,
          glossyCarbonMat,
          2
        );
      }
      // In-wash strakes ahead of the rear tire
      for (let k = 0; k < 3; k++) {
        const x = 0.69 - k * 0.055;
        const z = 0.34 + k * 0.1;
        addPlate(
          this.chassisTiltGroup,
          onSide(side, [[x, 0.115, z], [x - 0.012, 0.115, z + 0.14], [x - 0.06, 0.115, z + 0.3]]),
          onSide(side, [[x + 0.004, 0.14, z + 0.03], [x - 0.01, 0.185, z + 0.16], [x - 0.06, 0.19, z + 0.3]]),
          0.006,
          glossyCarbonMat,
          8
        );
      }
    }

    // Stepped diffuser: shallow throat ramp, vertical kick, then the steep expansion ramp
    const diffuserRamp = (profile: ReadonlyArray<readonly [y: number, z: number]>, halfW0: number, halfW1: number) => {
      const edge = (side: -1 | 1): Vec3Tuple[] =>
        profile.map(([y, z], i) => [side * (halfW0 + ((halfW1 - halfW0) * i) / (profile.length - 1)), y, z]);
      addPlate(this.chassisTiltGroup, edge(-1), edge(1), 0.012, floorMat, 10).receiveShadow = true;
    };
    diffuserRamp([[0.094, 1.3], [0.112, 1.48], [0.15, 1.64]], 0.5, 0.505);
    diffuserRamp([[0.148, 1.638], [0.186, 1.642]], 0.505, 0.505);
    diffuserRamp([[0.186, 1.64], [0.24, 1.8], [0.315, 1.97]], 0.505, 0.515);
    const diffuserTopY = (z: number) => (z < 1.64 ? 0.094 + (z - 1.3) * 0.165 : 0.186 + (z - 1.64) * 0.39);
    for (const x of [0.12, 0.25, 0.38, 0.51]) {
      const z0 = x > 0.5 ? 1.34 : 1.52; // outer walls run the full length
      const zMid = (z0 + 1.97) / 2;
      for (const side of [-1, 1] as const) {
        addPlate(
          this.chassisTiltGroup,
          onSide(side, [[x, 0.078, z0], [x, 0.082, zMid], [x, x > 0.5 ? 0.1 : 0.165, 1.96]]),
          onSide(side, [[x, diffuserTopY(z0), z0], [x, diffuserTopY(zMid), zMid], [x, diffuserTopY(1.97), 1.97]]),
          0.008,
          glossyCarbonMat,
          6
        );
      }
    }
    // Diffuser exit Gurney
    addPlate(
      this.chassisTiltGroup,
      [[-0.515, 0.312, 1.972], [0, 0.312, 1.972], [0.515, 0.312, 1.972]],
      [[-0.515, 0.334, 1.976], [0, 0.334, 1.976], [0.515, 0.334, 1.976]],
      0.005,
      accentMat,
      2
    );

    // =========================================================================
    // 5. 2026 Active Front Wing: Narrow 3-Element, X-Mode Flaps, In-Wash Endplates
    // =========================================================================
    const FW_HALF_SPAN = 0.8;
    const NOSE_TIP_ORIGIN = new THREE.Vector3(0, tipStation.cy, tipStation.z);
    // Left/right wing halves hinge at their inboard roots so each side can bend or break off on its own
    this.frontWingLeftGroup.position.set(-0.08, 0.13, -3.4).sub(NOSE_TIP_ORIGIN);
    this.frontWingRightGroup.position.set(0.08, 0.13, -3.4).sub(NOSE_TIP_ORIGIN);
    this.noseTipGroup.add(this.frontWingLeftGroup, this.frontWingRightGroup);
    const sideGroup = (side: -1 | 1): THREE.Group => (side === -1 ? this.frontWingLeftGroup : this.frontWingRightGroup);
    // Both upper elements rotate together about the first flap's leading edge in X-mode
    for (const side of [-1, 1] as const) {
      const pivot = side === -1 ? this.frontFlapPivotL : this.frontFlapPivotR;
      pivot.position.set(-side * 0.08, 0.14 - 0.13, -3.36 + 3.4);
      sideGroup(side).add(pivot);
    }
    const flapPivot = (side: -1 | 1): THREE.Group => (side === -1 ? this.frontFlapPivotL : this.frontFlapPivotR);
    const addWingHalves = (
      geo: THREE.BufferGeometry,
      mat: THREE.Material,
      parentOf: (side: -1 | 1) => THREE.Group
    ): void => {
      const [leftGeo, rightGeo] = splitGeometryByCentroid(geo, (x) => x < 0);
      for (const [g, side] of [[leftGeo, -1], [rightGeo, 1]] as const) {
        const half = new THREE.Mesh(g, mat);
        half.castShadow = true;
        parentOf(side).attach(half);
      }
    };
    addWingHalves(
      buildWingElementGeometry({
        halfSpan: FW_HALF_SPAN,
        spanSegments: 28,
        chordCenter: 0.29,
        chordTip: 0.21,
        thickness: 0.1,
        camber: 0.055,
        aoaCenter: 0.08,
        aoaTip: 0.04,
        yCenter: 0.106,
        yArch: 0.046,
        yMidDip: 0.014,
        zCenter: -3.46,
        zSweep: 0.18,
      }),
      glossyCarbonMat,
      sideGroup
    );
    addWingHalves(
      buildWingElementGeometry({
        halfSpan: FW_HALF_SPAN - 0.008,
        spanSegments: 28,
        chordCenter: 0.19,
        chordTip: 0.15,
        thickness: 0.085,
        camber: 0.075,
        aoaCenter: 0.26,
        aoaTip: 0.18,
        yCenter: 0.162,
        yArch: 0.052,
        yMidDip: 0.01,
        zCenter: -3.272,
        zSweep: 0.165,
      }),
      bodyPaintMat,
      flapPivot
    );
    addWingHalves(
      buildWingElementGeometry({
        halfSpan: FW_HALF_SPAN - 0.014,
        spanSegments: 28,
        chordCenter: 0.135,
        chordTip: 0.115,
        thickness: 0.078,
        camber: 0.085,
        aoaCenter: 0.42,
        aoaTip: 0.28,
        yCenter: 0.218,
        yArch: 0.05,
        yMidDip: 0.006,
        zCenter: -3.152,
        zSweep: 0.152,
      }),
      trimMat,
      flapPivot
    );

    // Nose mounting pylons, flap brackets, in-wash endplates, footplates & diveplanes
    for (const side of [-1, 1] as const) {
      const pylon = addPlate(
        this.chassisTiltGroup,
        onSide(side, [[0.052, 0.205, -3.43], [0.052, 0.21, -3.3]]),
        onSide(side, [[0.07, 0.105, -3.5], [0.07, 0.112, -3.36]]),
        0.01,
        glossyCarbonMat,
        3
      );
      this.noseTipGroup.attach(pylon);

      for (const x of [0.3, 0.58]) {
        const sweep = 0.17 * Math.pow(x / FW_HALF_SPAN, 1.45);
        const bracket = addPlate(
          this.chassisTiltGroup,
          onSide(side, [[x, 0.112, -3.37 + sweep], [x, 0.152, -3.2 + sweep], [x, 0.21, -3.11 + sweep]]),
          onSide(side, [[x, 0.134, -3.37 + sweep], [x, 0.18, -3.22 + sweep], [x, 0.234, -3.12 + sweep]]),
          0.005,
          accentMat,
          5
        );
        flapPivot(side).attach(bracket);
      }

      // Endplate: raked leading edge, trailing edge swept inboard for in-wash
      const endplate = addPlate(
        this.chassisTiltGroup,
        onSide(side, [[0.826, 0.052, -3.43], [0.846, 0.05, -3.28], [0.842, 0.052, -3.12], [0.806, 0.062, -2.94]]),
        onSide(side, [[0.808, 0.165, -3.375], [0.82, 0.245, -3.22], [0.812, 0.292, -3.06], [0.772, 0.305, -2.91]]),
        0.012,
        bodyPaintMat,
        16
      );
      sideGroup(side).attach(endplate);

      // Footplate: sweeps outboard at mid-chord, then pulls the wake back in at the trailing edge
      const footplate = addPlate(
        this.chassisTiltGroup,
        onSide(side, [[0.818, 0.052, -3.42], [0.84, 0.05, -3.28], [0.836, 0.052, -3.12], [0.8, 0.066, -2.92]]),
        onSide(side, [[0.846, 0.049, -3.4], [0.9, 0.05, -3.25], [0.893, 0.062, -3.08], [0.83, 0.088, -2.9]]),
        0.009,
        glossyCarbonMat,
        16
      );
      sideGroup(side).attach(footplate);

      // Curved diveplane climbing the outer face of the endplate
      const diveplane = addPlate(
        this.chassisTiltGroup,
        onSide(side, [[0.826, 0.118, -3.34], [0.834, 0.142, -3.2], [0.818, 0.2, -3.04]]),
        onSide(side, [[0.842, 0.112, -3.32], [0.886, 0.14, -3.18], [0.858, 0.208, -3.03]]),
        0.006,
        accentMat,
        12
      );
      sideGroup(side).attach(diveplane);
    }

    // =========================================================================
    // 6. 2026 Active Rear Wing: 3 Elements, Swan-Neck Pylons (no beam wing)
    // =========================================================================
    // Whole rear wing assembly pivots at the swan-neck base so impacts can tilt/twist it
    this.rearWingGroup.position.set(0, 0.52, 1.52);
    this.chassisTiltGroup.add(this.rearWingGroup);
    const RW_HALF_SPAN = 0.505;
    const rwMain = new THREE.Mesh(
      buildWingElementGeometry({
        halfSpan: RW_HALF_SPAN,
        spanSegments: 20,
        chordCenter: 0.27,
        chordTip: 0.24,
        thickness: 0.1,
        camber: 0.08,
        aoaCenter: 0.12,
        aoaTip: 0.09,
        yCenter: 0.81,
        yArch: 0.03,
        zCenter: 1.745,
        zSweep: 0.015,
      }),
      glossyCarbonMat
    );
    rwMain.castShadow = true;
    this.rearWingGroup.attach(rwMain);

    // Two flaps hinged at their trailing edges: X-mode lifts the leading edges, opening both slots
    const addRearFlap = (
      pivot: THREE.Group,
      hingeY: number,
      hingeZ: number,
      chord: number,
      aoa: number,
      material: THREE.Material
    ): void => {
      pivot.position.set(0, hingeY, hingeZ);
      const flap = new THREE.Mesh(
        buildWingElementGeometry({
          halfSpan: RW_HALF_SPAN - 0.006,
          spanSegments: 20,
          chordCenter: chord,
          chordTip: chord * 0.95,
          thickness: 0.085,
          camber: 0.065,
          aoaCenter: aoa,
          aoaTip: aoa - 0.04,
          yCenter: -(chord / 2) * Math.sin(aoa),
          yArch: 0.018,
          zCenter: -(chord / 2) * Math.cos(aoa),
          zSweep: 0.008,
        }),
        material
      );
      flap.castShadow = true;
      pivot.add(flap);
      this.rearWingGroup.attach(pivot);
    };
    addRearFlap(this.rearMidFlapPivot, 0.913, 1.945, 0.155, 0.36, bodyPaintMat);
    addRearFlap(this.drsFlapPivot, 1.015, 2.035, 0.165, 0.62, drsFlapMat);

    // Trailing-edge Gurney on the upper flap
    addPlate(
      this.drsFlapPivot,
      [[-0.47, 0.016, 0.004], [0, 0, -0.002], [0.47, 0.016, 0.004]],
      [[-0.47, 0.03, 0.0], [0, 0.014, -0.006], [0.47, 0.03, 0.0]],
      0.004,
      trimMat,
      10
    );

    // Central active-aero actuator pod with its push link to the flap
    const actuatorGeo = new THREE.CapsuleGeometry(0.019, 0.13, 6, 12);
    actuatorGeo.rotateX(Math.PI / 2 - 0.3);
    const actuator = new THREE.Mesh(actuatorGeo, glossyCarbonMat);
    actuator.position.set(0, 0.905, 1.795);
    this.rearWingGroup.attach(actuator);
    const actuatorLink = new THREE.Mesh(new THREE.CylinderGeometry(0.005, 0.005, 0.1, 8), titaniumMat);
    actuatorLink.position.set(0, 0.943, 1.9);
    actuatorLink.rotation.x = Math.PI / 2 - 0.3;
    this.rearWingGroup.attach(actuatorLink);

    for (const side of [-1, 1] as const) {
      // Swan-neck pylon: rises ahead of the mainplane and hooks over onto its upper surface
      const pylon = addPlate(
        this.chassisTiltGroup,
        onSide(side, [[0.05, 0.5, 1.45], [0.056, 0.72, 1.475], [0.064, 0.872, 1.555], [0.067, 0.915, 1.66], [0.067, 0.838, 1.765]]),
        onSide(side, [[0.05, 0.5, 1.57], [0.056, 0.69, 1.57], [0.064, 0.815, 1.603], [0.067, 0.858, 1.658], [0.067, 0.832, 1.7]]),
        0.011,
        glossyCarbonMat,
        24
      );
      this.rearWingGroup.attach(pylon);

      // Sculpted 2026 endplate: rolled upper corner, raked leading edge, undercut lower edge
      const repShape = new THREE.Shape();
      repShape.moveTo(0.1, 0.16);
      repShape.quadraticCurveTo(0.2, 0.11, 0.33, 0.12);
      repShape.quadraticCurveTo(0.4, 0.13, 0.41, 0.24);
      repShape.lineTo(0.435, 0.66);
      repShape.quadraticCurveTo(0.43, 0.74, 0.35, 0.742);
      repShape.lineTo(0.12, 0.72);
      repShape.quadraticCurveTo(0.005, 0.7, 0.005, 0.6);
      repShape.quadraticCurveTo(0.01, 0.46, 0.045, 0.36);
      repShape.quadraticCurveTo(0.075, 0.26, 0.1, 0.16);

      const repGeo = new THREE.ExtrudeGeometry(repShape, {
        depth: 0.012,
        curveSegments: 10,
        bevelEnabled: true,
        bevelThickness: 0.004,
        bevelSize: 0.004,
        bevelSegments: 2,
      });
      repGeo.translate(0, 0, -0.006);
      repGeo.rotateY(-Math.PI / 2);
      // Livery outside, bare carbon inside (the shared UVs would mirror the branding there)
      const [outerGeo, innerGeo] = splitGeometryByCentroid(repGeo, (x) => side * x > -0.008);
      for (const [geo, mat] of [
        [outerGeo, side === -1 ? rearEndplateMatL : rearEndplateMatR],
        [innerGeo, glossyCarbonMat],
      ] as const) {
        const rearEndplate = new THREE.Mesh(geo, mat);
        rearEndplate.position.set(side * 0.515, 0.32, 1.63);
        rearEndplate.castShadow = true;
        this.rearWingGroup.attach(rearEndplate);
      }

      // Endplate trailing-edge LED strip (blinks with the central rain/ERS light)
      const endplateLed = new THREE.Mesh(new THREE.CapsuleGeometry(0.005, 0.2, 2, 6), this.rainLightMat);
      endplateLed.position.set(side * 0.515, 0.78, 2.062);
      endplateLed.rotation.x = 0.06;
      this.rearWingGroup.attach(endplateLed);
    }

    // =========================================================================
    // 7. Split Carbon Halo (Center Pylon Strictly INVISIBLE in Cockpit Mode!)
    // =========================================================================
    this.haloCenterPylon = buildTeardropStrut(
      new THREE.Vector3(0, 0.56, -0.95),
      new THREE.Vector3(0, 0.915, -1.115),
      0.068,
      0.030,
      glossyCarbonMat
    );
    this.haloGroup.add(this.haloCenterPylon);

    const haloCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(-0.345, 0.665, -0.02),
      new THREE.Vector3(-0.365, 0.875, -0.52),
      new THREE.Vector3(-0.225, 0.928, -0.94),
      new THREE.Vector3(0, 0.920, -1.125),
      new THREE.Vector3(0.225, 0.928, -0.94),
      new THREE.Vector3(0.365, 0.875, -0.52),
      new THREE.Vector3(0.345, 0.665, -0.02),
    ]);
    const haloTubeGeo = new THREE.TubeGeometry(haloCurve, 32, 0.029, 10, false);
    const haloTube = new THREE.Mesh(haloTubeGeo, glossyCarbonMat);
    haloTube.castShadow = true;
    this.haloGroup.add(haloTube);

    // Sleek crimson/gold top aero strip along Halo hoop
    const haloStripeCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(-0.352, 0.903, -0.53),
      new THREE.Vector3(-0.215, 0.955, -0.94),
      new THREE.Vector3(0, 0.948, -1.125),
      new THREE.Vector3(0.215, 0.955, -0.94),
      new THREE.Vector3(0.352, 0.903, -0.53),
    ]);
    const haloStripe = new THREE.Mesh(
      new THREE.TubeGeometry(haloStripeCurve, 20, 0.0075, 4, false),
      bodyPaintMat
    );
    this.haloGroup.add(haloStripe);
    this.chassisTiltGroup.add(this.haloGroup);

    // =========================================================================
    // 8. Authentic Driver: Sculpted F1 Helmet (T-Cam only), HANS, Shoulders & Arms
    // =========================================================================
    const suitMat = (this.suitMat = new THREE.MeshStandardMaterial({ roughness: 0.78, metalness: 0.05 }));
    const suitStripeMat = new THREE.MeshStandardMaterial({
      color: 0xf4f6fa,
      roughness: 0.65,
    });

    // Sculpted fireproof race suit shoulders & chest (smooth spheres/capsules — no box torso!)
    const chestGeo = new THREE.SphereGeometry(0.19, 16, 12);
    chestGeo.scale(1.18, 0.82, 0.72);
    const chest = new THREE.Mesh(chestGeo, suitMat);
    chest.position.set(0, 0.56, -0.17);
    this.driverGroup.add(chest);

    for (const side of [-1, 1] as const) {
      const shoulder = new THREE.Mesh(new THREE.SphereGeometry(0.095, 12, 10), suitMat);
      shoulder.scale.set(1.05, 0.86, 1.12);
      shoulder.position.set(side * 0.21, 0.59, -0.21);
      this.driverGroup.add(shoulder);

      // Harness straps over shoulders
      const strapCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(side * 0.13, 0.68, -0.09),
        new THREE.Vector3(side * 0.135, 0.675, -0.23),
        new THREE.Vector3(side * 0.11, 0.56, -0.31),
      ]);
      const strap = new THREE.Mesh(new THREE.TubeGeometry(strapCurve, 8, 0.016, 4, false), accentMat);
      this.driverGroup.add(strap);

      // Shoulder-strap length adjuster buckle + lap belt sweeping into the central buckle
      const adjuster = new THREE.Mesh(new THREE.BoxGeometry(0.036, 0.014, 0.01), titaniumMat);
      adjuster.position.set(side * 0.123, 0.6, -0.296);
      adjuster.rotation.x = -0.5;
      const lapCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(side * 0.18, 0.41, -0.24),
        new THREE.Vector3(side * 0.12, 0.45, -0.3),
        new THREE.Vector3(side * 0.035, 0.49, -0.31),
      ]);
      const lapBelt = new THREE.Mesh(new THREE.TubeGeometry(lapCurve, 8, 0.014, 4, false), accentMat);
      this.driverGroup.add(adjuster, lapBelt);
    }

    // Central rotary quick-release harness buckle (machined titanium disc + gold release dial) + crotch strap
    const buckleDiscGeo = new THREE.CylinderGeometry(0.034, 0.034, 0.012, 16);
    buckleDiscGeo.rotateX(Math.PI / 2);
    const buckleDisc = new THREE.Mesh(buckleDiscGeo, titaniumMat);
    buckleDisc.position.set(0, 0.495, -0.305);
    buckleDisc.rotation.x = -0.25;
    const buckleDialGeo = new THREE.CylinderGeometry(0.016, 0.018, 0.012, 12);
    buckleDialGeo.rotateX(Math.PI / 2);
    const buckleDial = new THREE.Mesh(buckleDialGeo, accentMat);
    buckleDial.position.set(0, 0.497, -0.315);
    buckleDial.rotation.x = -0.25;
    const crotchCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0, 0.39, -0.27),
      new THREE.Vector3(0, 0.44, -0.3),
      new THREE.Vector3(0, 0.48, -0.305),
    ]);
    const crotchStrap = new THREE.Mesh(new THREE.TubeGeometry(crotchCurve, 6, 0.013, 4, false), accentMat);
    this.driverGroup.add(buckleDisc, buckleDial, crotchStrap);

    // Sculpted Carbon HANS Collar Device
    const hansCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(-0.125, 0.64, -0.28),
      new THREE.Vector3(-0.145, 0.695, -0.17),
      new THREE.Vector3(0, 0.735, -0.08),
      new THREE.Vector3(0.145, 0.695, -0.17),
      new THREE.Vector3(0.125, 0.64, -0.28),
    ]);
    const hans = new THREE.Mesh(new THREE.TubeGeometry(hansCurve, 14, 0.024, 6, false), glossyCarbonMat);
    this.driverGroup.add(hans);

    // Sculpted Glossy F1 Race Helmet (Strictly visible in T-Cam, hidden in Cockpit!)
    this.helmetGroup.position.set(0, 0.808, -0.19);
    const helmetMat = (this.helmetMat = new THREE.MeshPhysicalMaterial({
      map: liveryTex.helmet,
      roughness: 0.12,
      metalness: 0.35,
      clearcoat: 1.0,
      clearcoatRoughness: 0.05,
    }));
    const helmetShell = new THREE.Mesh(new THREE.SphereGeometry(0.146, 32, 24), helmetMat);
    helmetShell.scale.set(0.95, 1.0, 1.14);
    helmetShell.castShadow = true;

    // Lower sculpted chin bar contour
    const chinGeo = new THREE.SphereGeometry(0.118, 20, 14);
    chinGeo.scale(0.92, 0.68, 1.18);
    const chinBar = new THREE.Mesh(chinGeo, bodyPaintMat);
    chinBar.position.set(0, -0.056, -0.046);
    // Aerodynamic chin spoiler wrapping the jaw line
    addPlate(
      this.helmetGroup,
      [[-0.098, -0.084, -0.05], [-0.066, -0.093, -0.146], [0, -0.096, -0.184], [0.066, -0.093, -0.146], [0.098, -0.084, -0.05]],
      [[-0.11, -0.1, -0.048], [-0.076, -0.112, -0.16], [0, -0.116, -0.202], [0.076, -0.112, -0.16], [0.11, -0.1, -0.048]],
      0.005,
      glossyCarbonMat,
      16
    );
    // Chin bar vents
    for (const side of [-1, 1] as const) {
      const vent = new THREE.Mesh(new THREE.CapsuleGeometry(0.006, 0.02, 3, 8), darkIntakeMat);
      vent.rotation.set(0, 0, Math.PI / 2);
      vent.position.set(side * 0.034, -0.062, -0.18);
      this.helmetGroup.add(vent);
    }

    // Crown spoiler and rear Gurney keeping the helmet stable at speed
    addPlate(
      this.helmetGroup,
      [[-0.08, 0.098, 0.075], [0, 0.126, 0.085], [0.08, 0.098, 0.075]],
      [[-0.074, 0.096, 0.15], [0, 0.118, 0.18], [0.074, 0.096, 0.15]],
      0.006,
      trimMat,
      12
    );

    // Iridescent reflective F1 race visor
    const visorMat = new THREE.MeshPhysicalMaterial({
      color: 0x0b1630,
      emissive: 0x081c3a,
      emissiveIntensity: 0.35,
      roughness: 0.04,
      metalness: 0.94,
      clearcoat: 1.0,
      clearcoatRoughness: 0.02,
      iridescence: 1.0,
      iridescenceIOR: 1.45,
      iridescenceThicknessRange: [180, 520],
      envMapIntensity: 1.6,
    });
    // Sphere phi = 1.5 PI points forward (-Z)
    const visorBand = (radius: number, halfAngle: number, theta0: number, thetaLen: number, rows: number) =>
      new THREE.SphereGeometry(
        radius, 28, rows,
        Math.PI * (1.5 - halfAngle), Math.PI * halfAngle * 2, Math.PI * theta0, Math.PI * thetaLen
      );
    const visor = new THREE.Mesh(visorBand(0.149, 0.4, 0.33, 0.24, 12), visorMat);
    visor.scale.set(0.965, 1.0, 1.15);

    // Crisp additive sky-reflection band + specular streak riding just above the visor
    const visorReflection = new THREE.Mesh(
      visorBand(0.1497, 0.4, 0.33, 0.24, 6),
      new THREE.MeshBasicMaterial({
        map: createVisorReflectionTexture(),
        transparent: true,
        opacity: 0.7,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
    );
    visorReflection.scale.set(0.965, 1.0, 1.15);

    // Zylon top visor strip
    const zylonStrip = new THREE.Mesh(
      visorBand(0.1505, 0.38, 0.29, 0.055, 6),
      bodyPaintMat
    );
    zylonStrip.scale.set(0.968, 1.0, 1.152);

    this.helmetGroup.add(helmetShell, chinBar, visor, visorReflection, zylonStrip);
    this.driverGroup.add(this.helmetGroup);
    this.chassisTiltGroup.add(this.driverGroup);

    // Curved Articulated Driver Forearms (connect cockpit sleeves cleanly to rotating wheel handles!)
    const buildForearmMesh = (): THREE.Mesh => {
      const armGeo = new THREE.CylinderGeometry(0.036, 0.048, 1.0, 10, 4);
      // Slight organic forearm curvature along local -Z
      const pos = armGeo.attributes.position;
      for (let i = 0; i < pos.count; i++) {
        const y = pos.getY(i); // -0.5 .. +0.5
        const bow = Math.cos(y * Math.PI) * 0.022;
        pos.setZ(i, pos.getZ(i) + bow);
      }
      armGeo.computeVertexNormals();
      const arm = new THREE.Mesh(armGeo, suitMat);
      arm.castShadow = true;

      // White Nomex wrist cuff band near top (+Y = wrist end)
      const cuff = new THREE.Mesh(new THREE.CylinderGeometry(0.039, 0.041, 0.08, 10), suitStripeMat);
      cuff.position.y = 0.42;
      arm.add(cuff);
      return arm;
    };
    this.leftForearm = buildForearmMesh();
    this.rightForearm = buildForearmMesh();
    this.chassisTiltGroup.add(this.leftForearm, this.rightForearm);

    // =========================================================================
    // 9. Chamfered-Shoulder 18" Pirelli Slicks (LatheGeometry), Brakes & Suspension
    // =========================================================================
    const treadTex = this.slickTread;
    const sidewallTex = this.getSidewallTexture(this.sidewallCompound);
    const tireTreadMat = this.treadMaterial = new THREE.MeshStandardMaterial({
      map: treadTex,
      roughness: 0.76,
      metalness: 0.04,
      bumpMap: grainTex, // fine rubber grain / graining streaks
      bumpScale: 0.18,
      roughnessMap: grainTex,
    });
    const tireSidewallMat = (this.tireSidewallMat = new THREE.MeshStandardMaterial({
      map: sidewallTex,
      roughness: 0.56,
      metalness: 0.12,
      bumpMap: sidewallTex, // moulded ribs & raised PIRELLI / P ZERO lettering
      bumpScale: 0.08,
    }));
    const rimMat = (this.rimMat = new THREE.MeshPhysicalMaterial({
      roughness: 0.3,
      metalness: 0.88,
      clearcoat: 0.6,
      clearcoatRoughness: 0.15,
      envMapIntensity: 1.3,
    }));
    const leftNutMat = (this.wheelNutMat = new THREE.MeshStandardMaterial({
      color: 0xe61018,
      roughness: 0.25,
      metalness: 0.8,
    }));
    const rightNutMat = new THREE.MeshStandardMaterial({ color: 0x1278e8, roughness: 0.25, metalness: 0.8 });

    const frontTireCarcassGeo = buildTireCarcassGeometry(WHEEL_RADIUS, FRONT_TIRE_WIDTH);
    const rearTireCarcassGeo = buildTireCarcassGeometry(WHEEL_RADIUS, REAR_TIRE_WIDTH);
    const frontSidewallGeo = buildSidewallGeometry(WHEEL_RADIUS, FRONT_TIRE_WIDTH);
    const rearSidewallGeo = buildSidewallGeometry(WHEEL_RADIUS, REAR_TIRE_WIDTH);
    const rimLipGeo = new THREE.TorusGeometry(0.2235, 0.0055, 8, 56);
    rimLipGeo.rotateY(Math.PI / 2);
    const wheelFaceGeo = buildSpokedWheelFaceGeometry(0.228);
    // Double-sided: the barrel's inner wall is visible between the spokes
    const barrelMat = darkIntakeMat.clone();
    barrelMat.side = THREE.DoubleSide;
    const brakeRotorGeo = buildBrakeRotorGeometry(0.08, BRAKE_DISC_RADIUS, 0.032);
    const wheelCoverRibGeo = new THREE.CylinderGeometry(0.005, 0.005, 0.135, 5);
    const hubNutGeo = new THREE.CylinderGeometry(0.036, 0.042, 0.034, 6);
    hubNutGeo.rotateZ(Math.PI / 2);
    const uprightGeo = new THREE.CapsuleGeometry(0.026, 0.19, 3, 8);
    const ballJointGeo = new THREE.SphereGeometry(0.019, 8, 6);
    const axleStubGeo = new THREE.CylinderGeometry(0.03, 0.034, 0.06, 10);
    axleStubGeo.rotateZ(Math.PI / 2);
    const ductMouthGeo = new THREE.CircleGeometry(1, 12);

    const buildWheelAssembly = (
      side: 1 | -1,
      isFront: boolean,
      targetGroup: THREE.Group
    ): void => {
      const width = isFront ? FRONT_TIRE_WIDTH : REAR_TIRE_WIDTH;
      const hw = width * 0.5;

      // 1. Chamfered-shoulder LatheGeometry tire carcass
      const carcass = new THREE.Mesh(isFront ? frontTireCarcassGeo : rearTireCarcassGeo, tireTreadMat);
      carcass.castShadow = true;
      carcass.receiveShadow = true;
      targetGroup.add(carcass);

      // 2. Crisp Pirelli compound-coloured / P ZERO sidewall decals (outboard & inboard)
      for (const face of [1, -1] as const) {
        const sidewall = new THREE.Mesh(isFront ? frontSidewallGeo : rearSidewallGeo, tireSidewallMat);
        sidewall.rotation.y = (face * Math.PI) / 2;
        targetGroup.add(sidewall);
      }

      // 3. Open-spoke 18" wheel face + radial aero ribs + anodized center-lock hub nut
      const cover = new THREE.Mesh(wheelFaceGeo, rimMat);
      cover.castShadow = true;
      cover.position.x = side * (hw * 0.88);
      if (side === -1) cover.rotation.y = Math.PI;
      targetGroup.add(cover);

      // Machined rim lips
      for (const face of [1, -1]) {
        const lip = new THREE.Mesh(rimLipGeo, rimMat);
        lip.position.x = face * hw * 0.88;
        targetGroup.add(lip);
      }

      // Subtle 3D radial aero louver ribs on alternate spokes (enhances visual wheel rotation!)
      for (let f = 0; f < 5; f++) {
        const ang = (f / 5) * Math.PI * 2;
        const rib = new THREE.Mesh(wheelCoverRibGeo, glossyCarbonMat);
        rib.position.set(side * (hw * 0.945), Math.sin(ang) * 0.115, Math.cos(ang) * 0.115);
        rib.rotation.x = Math.PI / 2 - ang;
        targetGroup.add(rib);
      }

      const nut = new THREE.Mesh(hubNutGeo, side === -1 ? leftNutMat : rightNutMat);
      nut.position.x = side * (hw * 0.945);
      targetGroup.add(nut);

      // Subtle dark wheel barrel inner wall
      const innerRim = new THREE.Mesh(
        new THREE.CylinderGeometry(0.222, 0.222, width * 0.88, 32, 1, true),
        barrelMat
      );
      innerRim.rotation.z = Math.PI / 2;
      innerRim.castShadow = true;
      targetGroup.add(innerRim);
    };

    const buildBrakeAndUpright = (side: 1 | -1, isFront: boolean, parent: THREE.Group): void => {
      const innerOffset = -side * (isFront ? 0.118 : 0.162);
      const outerOffset = side * (isFront ? 0.06 : 0.1);

      // Glowing carbon-ceramic rotors on a common bell. The wheel is too deep for one disc to be seen from
      // both sides, so one ring faces inboard (T-Cam / Chase) and one sits behind the spokes (TV / Nose).
      // Everything here hangs off the upright: it steers with the wheel but never spins with it.
      const glowMat = isFront ? this.brakeGlowMatFront : this.brakeGlowMatRear;
      for (const x of [innerOffset, outerOffset]) {
        const rotor = new THREE.Mesh(brakeRotorGeo, glowMat);
        rotor.position.x = x;
        rotor.castShadow = true;
        parent.add(rotor);
      }
      const bellGeo = new THREE.CylinderGeometry(0.081, 0.081, Math.abs(outerOffset - innerOffset) + 0.02, 24);
      bellGeo.rotateZ(Math.PI / 2);
      const bell = new THREE.Mesh(bellGeo, barrelMat);
      bell.position.x = (innerOffset + outerOffset) / 2;
      parent.add(bell);

      // Team-coloured 6-piston brake calipers (low-mounted for low CG like real F1!)
      const caliperCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(innerOffset, -0.145, -0.075),
        new THREE.Vector3(innerOffset, -0.172, 0.0),
        new THREE.Vector3(innerOffset, -0.145, 0.075),
      ]);
      const caliperGeo = new THREE.TubeGeometry(caliperCurve, 8, 0.034, 8, false);
      const caliper = new THREE.Mesh(caliperGeo, caliperMat);
      const outerCaliper = new THREE.Mesh(caliperGeo, caliperMat);
      outerCaliper.position.x = outerOffset - innerOffset;
      parent.add(caliper, outerCaliper);

      // Inner carbon brake cooling duct scoop
      const scoopShape = new THREE.Shape();
      scoopShape.moveTo(0, -0.14);
      scoopShape.quadraticCurveTo(0.14, -0.13, 0.15, 0.05);
      scoopShape.quadraticCurveTo(0.08, 0.16, -0.06, 0.14);
      scoopShape.quadraticCurveTo(-0.14, 0.02, 0, -0.14);
      const scoopGeo = new THREE.ExtrudeGeometry(scoopShape, {
        depth: 0.045,
        curveSegments: 5,
        bevelEnabled: true,
        bevelThickness: 0.008,
        bevelSize: 0.008,
        bevelSegments: 1,
      });
      scoopGeo.rotateY(side === 1 ? -Math.PI / 2 : Math.PI / 2);
      const scoop = new THREE.Mesh(scoopGeo, glossyCarbonMat);
      scoop.position.set(innerOffset - side * 0.035, 0, 0);
      parent.add(scoop);

      // Machined upright knuckle + upper/lower wishbone ball joints + axle stub (steers with front pivot)
      const uprightX = innerOffset - side * 0.03;
      const upright = new THREE.Mesh(uprightGeo, titaniumMat);
      upright.position.x = uprightX;
      upright.rotation.x = isFront ? -0.08 : 0; // slight caster
      const axleStub = new THREE.Mesh(axleStubGeo, titaniumMat);
      axleStub.position.x = innerOffset + side * 0.01;
      parent.add(upright, axleStub);
      for (const y of [isFront ? 0.115 : 0.105, -0.115]) {
        const joint = new THREE.Mesh(ballJointGeo, titaniumMat);
        joint.position.set(uprightX, y, 0);
        parent.add(joint);
      }
      if (isFront) {
        // Steering arm from the knuckle to the track-rod outer joint
        parent.add(
          buildTeardropStrut(
            new THREE.Vector3(uprightX, -0.03, 0.0),
            new THREE.Vector3(-side * 0.148, -0.025, 0.08),
            0.028,
            0.014,
            titaniumMat
          )
        );
      }

      // Forward-facing carbon brake-cooling inlet duct with recessed dark mouth
      const ductX = -side * (isFront ? 0.186 : 0.228);
      const ductStations: FuselageStation[] = [
        { z: -0.24, cx: ductX, cy: -0.075, halfW: 0.034, topH: 0.05, botH: 0.034, topExp: 2.4, botExp: 2.6 },
        { z: -0.15, cx: ductX, cy: -0.062, halfW: 0.04, topH: 0.058, botH: 0.04, topExp: 2.4, botExp: 2.6 },
        { z: -0.05, cx: ductX + side * 0.01, cy: -0.035, halfW: 0.044, topH: 0.066, botH: 0.05, topExp: 2.2, botExp: 2.4 },
      ];
      const duct = new THREE.Mesh(buildFuselageLoft(ductStations, 10, { capFront: false }), glossyCarbonMat);
      duct.castShadow = true;
      const ductMouth = new THREE.Mesh(ductMouthGeo, darkIntakeMat);
      ductMouth.scale.set(0.031, 0.04, 1);
      ductMouth.rotation.y = Math.PI; // faces forward (-Z)
      ductMouth.position.set(ductX, -0.067, -0.236);
      parent.add(duct, ductMouth);

    };

    /** Teardrop wishbone link between two points authored for the right side. */
    const link = (side: -1 | 1, from: Vec3Tuple, to: Vec3Tuple, chord: number, thickness: number): THREE.Mesh => {
      const [a, b] = onSide(side, [from, to]);
      return buildTeardropStrut(new THREE.Vector3(...a), new THREE.Vector3(...b), chord, thickness, glossyCarbonMat);
    };

    /** Wreckage left on the chassis when a wheel is torn off: cracked hub stub, snapped and folded wishbones. */
    const buildWreck = (side: -1 | 1, inX: number, outX: number, z: number): THREE.Group => {
      const wreck = new THREE.Group();
      // Lower wishbone folded down at mid-span, still holding the broken upright
      const kinkX = inX + (outX - inX) * 0.55;
      const endX = outX - 0.07;
      wreck.add(
        link(side, [inX, 0.255, z - 0.2], [kinkX, 0.235, z - 0.05], 0.07, 0.022),
        link(side, [kinkX, 0.235, z - 0.05], [endX, 0.165, z + 0.05], 0.066, 0.022),
        link(side, [inX, 0.265, z + 0.2], [kinkX, 0.235, z - 0.02], 0.07, 0.022),
        // Upper legs snapped short, one kicked upward
        link(side, [inX, 0.49, z - 0.22], [inX + (outX - inX) * 0.5, 0.53, z - 0.16], 0.066, 0.02),
        link(side, [inX, 0.48, z + 0.22], [inX + (outX - inX) * 0.34, 0.45, z + 0.17], 0.066, 0.02),
        // Pushrod dangling from its rocker
        link(side, [inX, 0.5, z], [inX + (outX - inX) * 0.42, 0.33, z + 0.07], 0.034, 0.018)
      );

      const hub = new THREE.Group();
      hub.userData.bake = true;
      hub.position.set(side * endX, 0.215, z + 0.05);
      hub.rotation.set(0.35, side * 0.3, side * -0.5);
      const brokenUpright = new THREE.Mesh(uprightGeo, titaniumMat);
      brokenUpright.scale.y = 0.75;
      const drumGeo = new THREE.CylinderGeometry(0.075, 0.084, 0.075, 14, 1, true);
      drumGeo.rotateZ(Math.PI / 2);
      const drum = new THREE.Mesh(drumGeo, stubMat);
      drum.position.x = side * 0.035;
      const spindle = new THREE.Mesh(axleStubGeo, titaniumMat);
      spindle.position.x = side * 0.05;
      hub.add(brokenUpright, drum, spindle);
      for (let i = 0; i < 12; i++) {
        const th = (i / 12) * Math.PI * 2;
        const shard = new THREE.Mesh(shardGeo, i % 4 === 0 ? glossyCarbonMat : stubMat);
        const len = 0.9 + jag(i + 200) * 2;
        shard.scale.set(len, 0.55, 0.7);
        shard.position.set(side * (0.07 + 0.01 * len), Math.cos(th) * 0.074, Math.sin(th) * 0.074);
        shard.rotation.set(-th, jag(i + 230) * 0.5, jag(i + 260) * 0.5);
        hub.add(shard);
      }
      wreck.add(hub);
      // Splintered ends of the snapped upper legs
      for (const [f, y, dz] of [[0.5, 0.53, -0.16], [0.34, 0.45, 0.17], [0.42, 0.33, 0.07]] as const) {
        for (let i = 0; i < 3; i++) {
          const splinter = new THREE.Mesh(shardGeo, stubMat);
          splinter.scale.set(1.5 + jag(i + f * 100), 0.3, 0.5);
          splinter.position.set(side * (inX + (outX - inX) * f + 0.012), y, z + dz + (i - 1) * 0.016);
          splinter.rotation.set(jag(i + 300) * 2, jag(i + 330) - 0.5, jag(i + 360) - 0.5);
          wreck.add(splinter);
        }
      }
      wreck.visible = false;
      return wreck;
    };

    const buildCorner = (side: -1 | 1, isFront: boolean): CornerRig => {
      const x = side * (isFront ? FRONT_WHEEL_X : REAR_WHEEL_X);
      const z = isFront ? FRONT_AXLE_Z : REAR_AXLE_Z;
      const pivot = new THREE.Group();
      const tire = new THREE.Group();
      const links = new THREE.Group();
      pivot.position.set(x, WHEEL_RADIUS, z);
      pivot.add(tire);
      buildWheelAssembly(side, isFront, tire);
      buildBrakeAndUpright(side, isFront, pivot);

      // Teardrop carbon double wishbones + pushrod/pullrod + track rod
      const inX = isFront ? 0.15 : 0.13;
      const outX = isFront ? 0.655 : 0.57;
      if (isFront) {
        links.add(
          link(side, [inX, 0.5, z - 0.22], [outX, 0.475, z + 0.01], 0.068, 0.02),
          link(side, [inX + 0.03, 0.49, z + 0.24], [outX, 0.475, z + 0.01], 0.068, 0.02),
          link(side, [inX, 0.268, z - 0.18], [outX, 0.245, z], 0.072, 0.022),
          link(side, [inX + 0.02, 0.265, z + 0.2], [outX, 0.245, z], 0.072, 0.022),
          link(side, [inX + 0.02, 0.515, z - 0.01], [outX - 0.02, 0.275, z], 0.036, 0.018),
          link(side, [inX, 0.345, z + 0.07], [outX, 0.335, z + 0.08], 0.032, 0.015)
        );
      } else {
        links.add(
          link(side, [inX, 0.455, z - 0.24], [outX, 0.465, z - 0.01], 0.068, 0.02),
          link(side, [inX, 0.445, z + 0.16], [outX, 0.465, z - 0.01], 0.068, 0.02),
          link(side, [inX, 0.235, z - 0.18], [outX, 0.245, z], 0.072, 0.022),
          link(side, [inX, 0.245, z + 0.18], [outX, 0.245, z], 0.072, 0.022),
          link(side, [inX, 0.255, z - 0.02], [outX, 0.455, z - 0.01], 0.036, 0.018)
        );
      }
      const wreck = buildWreck(side, inX, outX, z);
      this.chassisTiltGroup.add(pivot, links, wreck);
      const halfWidth = (isFront ? FRONT_TIRE_WIDTH : REAR_TIRE_WIDTH) / 2;
      return { side, isFront, x, z, halfWidth, pivot, tire, links, wreck, drop: 0 };
    };
    this.corners = [buildCorner(-1, true), buildCorner(1, true), buildCorner(-1, false), buildCorner(1, false)];

    // =========================================================================
    // 10. Contoured Carbon Butterfly F1 Steering Wheel + Racing Gloves + OLED Dash
    // =========================================================================
    this.oledCanvas = document.createElement('canvas');
    this.oledCanvas.width = 512;
    this.oledCanvas.height = 256;
    this.oledCtx = this.oledCanvas.getContext('2d')!;
    this.oledTex = new THREE.CanvasTexture(this.oledCanvas);
    this.oledTex.colorSpace = THREE.SRGBColorSpace;

    // Carbon steering column connecting bulkhead to wheel hub
    const steerCol = new THREE.Mesh(new THREE.CylinderGeometry(0.019, 0.022, 0.26, 10), glossyCarbonMat);
    steerCol.rotation.x = Math.PI / 2 - 0.18;
    steerCol.position.set(0, 0.608, -0.76);
    this.chassisTiltGroup.add(steerCol);

    // Column detail (children in column-local space; +Y = toward the wheel): machined bands,
    // bulkhead U-joint + flange at the front, splined quick-release boss at the wheel end
    const columnBandGeo = new THREE.CylinderGeometry(0.025, 0.025, 0.008, 12);
    for (const y of [-0.07, -0.01, 0.05]) {
      const band = new THREE.Mesh(columnBandGeo, titaniumMat);
      band.position.y = y;
      steerCol.add(band);
    }
    const uJoint = new THREE.Mesh(new THREE.SphereGeometry(0.026, 10, 8), titaniumMat);
    uJoint.position.y = -0.135;
    const uJointYoke = new THREE.Mesh(new THREE.CylinderGeometry(0.009, 0.009, 0.07, 8), titaniumMat);
    uJointYoke.rotation.z = Math.PI / 2;
    uJointYoke.position.y = -0.135;
    const bulkheadFlange = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 0.01, 14), glossyCarbonMat);
    bulkheadFlange.position.y = -0.165;
    steerCol.add(uJoint, uJointYoke, bulkheadFlange);

    const quickReleaseGeo = new THREE.CylinderGeometry(0.027, 0.031, 0.026, 14);
    quickReleaseGeo.rotateX(Math.PI / 2);
    const quickRelease = new THREE.Mesh(
      quickReleaseGeo,
      new THREE.MeshStandardMaterial({ color: 0xd9a92e, roughness: 0.28, metalness: 0.9 }) // anodised boss
    );
    quickRelease.position.z = -0.027;

    this.wheelPivot.position.set(0, 0.632, -0.638);
    this.wheelPivot.rotation.x = -0.20;
    this.chassisTiltGroup.add(this.wheelPivot);

    // Contoured Butterfly F1 Wheel Plate (ExtrudeGeometry with ergonomic thumb cutouts & bevel!)
    const wheelShape = new THREE.Shape();
    wheelShape.moveTo(-0.118, 0.076);
    wheelShape.quadraticCurveTo(0, 0.088, 0.118, 0.076); // Arched LED brow
    wheelShape.quadraticCurveTo(0.156, 0.072, 0.162, 0.044); // Upper right horn
    wheelShape.quadraticCurveTo(0.140, 0.028, 0.136, 0.012); // Right thumb recess cutout
    wheelShape.quadraticCurveTo(0.144, -0.025, 0.158, -0.048); // Lower right handle flare
    wheelShape.quadraticCurveTo(0.152, -0.082, 0.112, -0.084);
    wheelShape.quadraticCurveTo(0.068, -0.066, 0.0, -0.068); // Contoured bottom butterfly arch
    wheelShape.quadraticCurveTo(-0.068, -0.066, -0.112, -0.084);
    wheelShape.quadraticCurveTo(-0.152, -0.082, -0.158, -0.048); // Lower left handle flare
    wheelShape.quadraticCurveTo(-0.144, -0.025, -0.136, 0.012); // Left thumb recess cutout
    wheelShape.quadraticCurveTo(-0.140, 0.028, -0.162, 0.044); // Upper left horn
    wheelShape.quadraticCurveTo(-0.156, 0.072, -0.118, 0.076);
    wheelShape.closePath();

    const wheelBodyGeo = new THREE.ExtrudeGeometry(wheelShape, {
      depth: 0.018,
      curveSegments: 6,
      bevelEnabled: true,
      bevelThickness: 0.005,
      bevelSize: 0.004,
      bevelSegments: 1,
    });
    wheelBodyGeo.translate(0, 0, -0.009);
    const wheelBody = new THREE.Mesh(wheelBodyGeo, glossyCarbonMat);
    this.wheelPivot.add(wheelBody, quickRelease);

    // Animated carbon shift paddles: hinged at the inboard root, tips peek above the wheel rim
    const paddleShape = new THREE.Shape();
    paddleShape.moveTo(0, -0.03);
    paddleShape.lineTo(0.07, -0.026);
    paddleShape.quadraticCurveTo(0.094, -0.004, 0.09, 0.05);
    paddleShape.quadraticCurveTo(0.086, 0.108, 0.058, 0.112);
    paddleShape.lineTo(0.032, 0.104);
    paddleShape.quadraticCurveTo(0.012, 0.04, 0, 0.022);
    paddleShape.closePath();
    const paddleGeo = new THREE.ExtrudeGeometry(paddleShape, {
      depth: 0.005,
      curveSegments: 5,
      bevelEnabled: true,
      bevelThickness: 0.0015,
      bevelSize: 0.0015,
      bevelSegments: 1,
    });
    paddleGeo.translate(0, 0, -0.0025);
    const paddleTipGeo = new THREE.CylinderGeometry(0.0035, 0.0035, 0.032, 6);
    paddleTipGeo.rotateZ(Math.PI / 2);
    for (const side of [-1, 1] as const) {
      const pivot = side === -1 ? this.paddlePivotL : this.paddlePivotR;
      pivot.position.set(side * 0.05, 0.0, -0.03);
      pivot.scale.x = side; // mirrored at object level -> correct winding on the left paddle
      pivot.rotation.y = side * -0.06;
      const paddle = new THREE.Mesh(paddleGeo, glossyCarbonMat);
      const tipAccent = new THREE.Mesh(paddleTipGeo, accentMat);
      tipAccent.position.set(0.068, 0.109, 0);
      pivot.add(paddle, tipAccent);
      this.wheelPivot.add(pivot);
    }

    // Ergonomic Alcantara-wrapped side grips, sculpted racing gloves & rear carbon shift paddles
    const gripMat = new THREE.MeshStandardMaterial({ color: 0x111318, roughness: 0.94 });
    const gloveMat = (this.gloveMat = new THREE.MeshStandardMaterial({ roughness: 0.68 }));
    const glovePalmMat = new THREE.MeshStandardMaterial({ color: 0x151820, roughness: 0.88 });

    for (const side of [-1, 1] as const) {
      // Curved Alcantara grip handle
      const gripCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(side * 0.148, 0.056, 0.002),
        new THREE.Vector3(side * 0.158, 0.004, 0.008),
        new THREE.Vector3(side * 0.144, -0.066, 0.004),
      ]);
      const gripMesh = new THREE.Mesh(new THREE.TubeGeometry(gripCurve, 12, 0.018, 8, false), gripMat);
      this.wheelPivot.add(gripMesh);

      // Racing glove gripping the handle: back of hand, carbon knuckle guard, four wrapped fingers, thumb
      const gloveGroup = new THREE.Group();
      gloveGroup.userData.bake = true;
      gloveGroup.position.set(side * 0.156, -0.008, 0.014);

      const handBack = new THREE.Mesh(new THREE.CapsuleGeometry(0.025, 0.044, 4, 10), gloveMat);
      handBack.scale.set(0.95, 1.0, 0.82);
      handBack.rotation.z = side * 0.12;
      gloveGroup.add(handBack);

      const knuckleGuardGeo = new THREE.SphereGeometry(0.0235, 14, 8, 0, Math.PI * 2, 0, Math.PI * 0.42);
      knuckleGuardGeo.scale(0.92, 0.62, 1.45);
      knuckleGuardGeo.rotateX(Math.PI / 2);
      const knuckleGuard = new THREE.Mesh(knuckleGuardGeo, glossyCarbonMat);
      knuckleGuard.position.set(side * 0.003, 0.004, 0.0105);
      knuckleGuard.rotation.set(0, side * 0.35, side * 0.12);
      gloveGroup.add(knuckleGuard);

      for (let f = 0; f < 4; f++) {
        const y = 0.027 - f * 0.0165;
        const fingerCurve = new THREE.CatmullRomCurve3([
          new THREE.Vector3(side * 0.02, y, 0.008),
          new THREE.Vector3(side * 0.023, y - 0.001, -0.014),
          new THREE.Vector3(side * 0.002, y - 0.002, -0.028),
          new THREE.Vector3(-side * 0.02, y - 0.003, -0.02),
        ]);
        gloveGroup.add(
          new THREE.Mesh(new THREE.TubeGeometry(fingerCurve, 8, 0.0085, 7, false), f % 2 ? glovePalmMat : gloveMat)
        );
        const fingertip = new THREE.Mesh(new THREE.SphereGeometry(0.0085, 8, 6), glovePalmMat);
        fingertip.position.set(-side * 0.02, y - 0.003, -0.02);
        gloveGroup.add(fingertip);
      }

      // Ergonomic thumb resting inside butterfly thumb cutout
      const thumb = new THREE.Mesh(new THREE.CapsuleGeometry(0.012, 0.026, 4, 8), gloveMat);
      thumb.position.set(-side * 0.026, 0.024, 0.010);
      thumb.rotation.z = side * 0.85;
      thumb.rotation.x = 0.25;
      gloveGroup.add(thumb);

      this.wheelPivot.add(gloveGroup);

      // Multi-colored machined rotary thumb encoders & push buttons
      const thumbDial = new THREE.Mesh(
        new THREE.CylinderGeometry(0.013, 0.013, 0.014, 12),
        new THREE.MeshStandardMaterial({
          color: side === -1 ? 0x22a6ff : 0xfacc15,
          roughness: 0.3,
          metalness: 0.55,
        })
      );
      thumbDial.rotation.x = Math.PI / 2;
      thumbDial.position.set(side * 0.104, 0.016, 0.015);
      this.wheelPivot.add(thumbDial);

      const upperBtn = new THREE.Mesh(
        new THREE.CylinderGeometry(0.0085, 0.0085, 0.012, 10),
        new THREE.MeshStandardMaterial({
          color: side === -1 ? 0xff2b2b : 0x22dd66,
          roughness: 0.35,
        })
      );
      upperBtn.rotation.x = Math.PI / 2;
      upperBtn.position.set(side * 0.108, 0.048, 0.015);
      this.wheelPivot.add(upperBtn);

      const lowerBtn = new THREE.Mesh(
        new THREE.CylinderGeometry(0.0085, 0.0085, 0.012, 10),
        new THREE.MeshStandardMaterial({
          color: side === -1 ? 0xff8c1a : 0xa855f7,
          roughness: 0.35,
        })
      );
      lowerBtn.rotation.x = Math.PI / 2;
      lowerBtn.position.set(side * 0.102, -0.036, 0.015);
      this.wheelPivot.add(lowerBtn);
    }

    // 3 Central Strategy Rotary Switches below the OLED screen (Diff, Brake Migration, ERS)
    const centerRotaryColors = [0xff2e36, 0xfacc15, 0x22c55e];
    for (let i = 0; i < 3; i++) {
      const rotary = new THREE.Mesh(
        new THREE.CylinderGeometry(0.011, 0.012, 0.014, 10),
        new THREE.MeshStandardMaterial({
          color: centerRotaryColors[i],
          roughness: 0.32,
          metalness: 0.5,
        })
      );
      rotary.rotation.x = Math.PI / 2;
      rotary.position.set((i - 1) * 0.042, -0.048, 0.015);
      this.wheelPivot.add(rotary);
    }

    // Crisp Recessed OLED Dash Screen
    const oledScreen = new THREE.Mesh(
      new THREE.PlaneGeometry(0.168, 0.084),
      new THREE.MeshBasicMaterial({ map: this.oledTex })
    );
    oledScreen.position.set(0, 0.015, 0.0152);
    this.wheelPivot.add(oledScreen);

    // =========================================================================
    // 11. Front Tire Lockup Smoke Pool (World Space)
    // =========================================================================
    const smokeGeo = new THREE.SphereGeometry(0.24, 7, 6);
    for (let i = 0; i < 24; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0xeaf0f5,
        transparent: true,
        opacity: 0,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(smokeGeo, mat);
      mesh.visible = false;
      this.smokeGroup.add(mesh);
      this.smokePuffs.push({ mesh, vx: 0, vy: 0, vz: 0, life: 0, maxLife: 0.65 });
    }

    const keep = new Set<THREE.Object3D>([this.haloCenterPylon, this.leftForearm, this.rightForearm, oledScreen]);
    const bakedGroups = [
      this.chassisTiltGroup, this.noseBoxGroup, this.noseTipGroup, this.noseStub,
      this.frontWingLeftGroup, this.frontWingRightGroup, this.frontFlapPivotL, this.frontFlapPivotR,
      this.rearWingGroup, this.rearMidFlapPivot, this.drsFlapPivot,
      this.haloGroup, this.driverGroup, this.helmetGroup,
      this.wheelPivot, this.paddlePivotL, this.paddlePivotR,
      this.leftForearm, this.rightForearm,
    ];
    for (const c of this.corners) bakedGroups.push(c.pivot, c.tire, c.links, c.wreck);
    for (const group of bakedGroups) bakeStaticMeshes(group, keep);

    this.applyLiveryMaterials();
    this.updateForearms(0);
    this.applyCameraModeVisibility();
  }

  public setHaloVisible(visible: boolean): void {
    this.haloEnabled = visible;
    this.applyCameraModeVisibility();
  }

  public setCameraMode(mode: CameraMode): void {
    this.cameraMode = mode;
    this.applyCameraModeVisibility();
  }

  private applyCameraModeVisibility(): void {
    this.haloGroup.visible = this.haloEnabled;
    // In First-Person Cockpit mode: center Halo column strictly INVISIBLE, driver helmet hidden!
    // In T-Cam mode: full Halo + driver helmet & shoulders visible!
    this.haloCenterPylon.visible = this.cameraMode === 'tcam';
    this.driverGroup.visible = this.cameraMode === 'tcam';
  }

  private updateForearms(wheelRotZ: number): void {
    this.positionForearm(this.leftForearm, this.leftShoulderAnchor, -1, wheelRotZ);
    this.positionForearm(this.rightForearm, this.rightShoulderAnchor, 1, wheelRotZ);
  }

  private positionForearm(arm: THREE.Mesh, shoulder: THREE.Vector3, side: 1 | -1, wheelRotZ: number): void {
    // Rotating glove wrist attachment in chassisTiltGroup local space
    const gripX = side * 0.156;
    const gripY = -0.018;
    const gripZ = 0.022;
    const cosZ = Math.cos(wheelRotZ);
    const sinZ = Math.sin(wheelRotZ);
    const rx = gripX * cosZ - gripY * sinZ;
    const ry = gripX * sinZ + gripY * cosZ;

    // Apply the wheelPivot pitch + translation
    const { position, rotation } = this.wheelPivot;
    const cosX = Math.cos(rotation.x);
    const sinX = Math.sin(rotation.x);
    this.tmpWrist.set(rx, position.y + (ry * cosX - gripZ * sinX), position.z + (ry * sinX + gripZ * cosX));

    this.tmpDir.subVectors(this.tmpWrist, shoulder);
    const dist = this.tmpDir.length();
    if (dist < 0.001) return;
    arm.position.addVectors(shoulder, this.tmpWrist).multiplyScalar(0.5);
    arm.scale.set(1, dist, 1);
    arm.quaternion.setFromUnitVectors(this.armUpAxis, this.tmpDir.multiplyScalar(1 / dist));
  }

  public update(
    t: CarTelemetry,
    visualWheelAngleDeg: number,
    dt: number,
    nowMs: number,
    deltaSec?: number | null
  ): void {
    this.root.position.set(t.x, t.y, t.z);
    this.root.rotation.set(0, t.yaw, 0, 'YXZ');

    const fwdX = -Math.sin(t.yaw);
    const fwdZ = -Math.cos(t.yaw);
    const nrm = t.trackSample.normal;
    const targetGradePitch = -Math.asin(Math.max(-0.3, Math.min(0.3, fwdX * nrm.x + fwdZ * nrm.z)));
    this.gradePitch += (targetGradePitch - this.gradePitch) * Math.min(1, dt * 10);

    const damage: VisualDamage = t.damage;
    this.updateCorners(t, damage, dt);

    // Swap all 4 tires' Pirelli sidewall stripes whenever the compound (or wet Inters) changes
    const sidewallKey: SidewallKey = t.weather === 'wet' ? 'inter' : t.tires.compound;
    if (sidewallKey !== this.sidewallCompound) {
      this.sidewallCompound = sidewallKey;
      const inter = sidewallKey === 'inter';
      this.treadMaterial.map = inter ? this.rainTread : this.slickTread;
      this.treadMaterial.bumpMap = inter ? this.rainTread : this.treadMaterial.roughnessMap;
      this.treadMaterial.roughness = inter ? 0.47 : 0.76;
      const tex = this.getSidewallTexture(this.sidewallCompound);
      this.tireSidewallMat.map = tex;
      this.tireSidewallMat.bumpMap = tex;
      this.tireSidewallMat.needsUpdate = true;
    }

    // 2026 X-mode: front and rear flaps ease flat together, then snap back about 3x faster
    const targetDrs = t.drsActive ? 1 : 0;
    this.drsOpenFrac += (targetDrs - this.drsOpenFrac) * (1 - Math.exp(-dt * (t.drsActive ? 9 : 28)));
    if (Math.abs(targetDrs - this.drsOpenFrac) < 0.002) this.drsOpenFrac = targetDrs;
    this.drsFlapPivot.rotation.x = this.drsOpenFrac * REAR_FLAP_OPEN;
    this.rearMidFlapPivot.rotation.x = this.drsOpenFrac * REAR_MID_FLAP_OPEN;
    this.frontFlapPivotL.rotation.x = this.drsOpenFrac * FRONT_FLAP_OPEN;
    this.frontFlapPivotR.rotation.x = this.drsOpenFrac * FRONT_FLAP_OPEN;

    this.updateBodyworkDamage(t, damage, nowMs);

    // Driver helmet subtly looks into the apex & tilts with lateral G-forces!
    const steerNorm = Math.max(-1, Math.min(1, visualWheelAngleDeg / 180));
    this.helmetGroup.rotation.y = -steerNorm * 0.24;
    this.helmetGroup.rotation.z = Math.max(-0.14, Math.min(0.14, t.gLat * 0.032));

    this.updateBrakeGlow(t, dt);
    this.updateExhaustGlow(t, dt);

    // Rotate 3D Butterfly F1 Steering Wheel + articulate driver forearms
    const wheelRotZ = -(visualWheelAngleDeg * Math.PI) / 180;
    this.wheelPivot.rotation.z = wheelRotZ;
    this.updateForearms(wheelRotZ);

    // Shift paddles click toward the wheel on each gear change (right = upshift, left = downshift)
    if (t.gear !== this.lastGear) {
      if (t.gear > this.lastGear) this.paddleClickR = 1;
      else this.paddleClickL = 1;
      this.lastGear = t.gear;
    }
    this.paddleClickL = Math.max(0, this.paddleClickL - dt * 9);
    this.paddleClickR = Math.max(0, this.paddleClickR - dt * 9);
    // Sharp pull-in, eased spring-back
    this.paddlePivotL.rotation.y = 0.06 + Math.sin(Math.min(1, this.paddleClickL * 1.6) * Math.PI * 0.5) * 0.2;
    this.paddlePivotR.rotation.y = -(0.06 + Math.sin(Math.min(1, this.paddleClickR * 1.6) * Math.PI * 0.5) * 0.2);

    this.updateRearLight(t, nowMs);

    // Crisp blue-orange exhaust pop on gearshift
    const pop = t.shiftPop > 0.5 ? t.shiftPop : 0;
    this.exhaustFlame.visible = pop > 0;
    if (pop > 0) {
      const flicker = 0.75 + Math.random() * 0.5;
      const girth = 0.8 + pop * 0.4;
      this.exhaustFlame.scale.set(girth, girth, (0.6 + pop * 0.7) * flicker);
      this.flameOuterMat.opacity = 0.6 * pop;
      this.flameCoreMat.opacity = 0.95 * pop;
    }

    this.updateSmoke(t, dt);

    if (nowMs - this.lastOledDraw > 32) {
      this.lastOledDraw = nowMs;
      this.drawOledDash(t, visualWheelAngleDeg, deltaSec);
    }
  }

  /** Vertical FIA LED strip: red strobe in rain or braking, cyan strobe on ERS harvest/deploy, dim red otherwise. */
  private updateRearLight(t: CarTelemetry, nowMs: number): void {
    const safety = t.weather === 'wet' || t.brakeApplied > 0.06;
    const lifting = t.throttleApplied < 0.12 && t.speedMs > 8;
    const ers = !safety && (t.ers.harvesting || t.ers.overtakeActive || lifting);
    const active = safety || ers;
    const strobeOn = Math.floor(nowMs / 110) % 2 === 0; // ~4.5 Hz
    const color = ers ? LED_CYAN : LED_RED;
    this.rainLightMat.emissive.copy(color);
    this.rainLightMat.emissiveIntensity = active ? (strobeOn ? LED_STROBE_INTENSITY : 0.05) : 0.9;
    this.rainGlowMat.color.copy(color);
    this.rainGlow.visible = active && strobeOn;
  }

  /** Heats each axle's discs under heavy braking, cools them with airflow, and drives their glow. */
  private updateBrakeGlow(t: CarTelemetry, dt: number): void {
    const speedFrac = Math.min(1.1, Math.abs(t.speedKmh) / 300);
    const heating = t.brakeApplied > 0.25 && t.speedKmh > 60 ? t.brakeApplied * speedFrac : 0;
    const keep = Math.exp(-(0.12 + 0.5 * speedFrac) * dt);
    this.brakeTempFront = Math.min(1, (this.brakeTempFront + heating * BRAKE_HEAT_RATE_FRONT * dt) * keep);
    this.brakeTempRear = Math.min(1, (this.brakeTempRear + heating * BRAKE_HEAT_RATE_REAR * dt) * keep);
    this.applyBrakeGlow(this.brakeGlowMatFront, this.brakeTempFront);
    this.applyBrakeGlow(this.brakeGlowMatRear, this.brakeTempRear);
  }

  private applyBrakeGlow(mat: THREE.MeshStandardMaterial, temp: number): void {
    const glow = smoothstep(temp, 0.1, 0.95);
    mat.emissive.lerpColors(BRAKE_COLOR_CHERRY, BRAKE_COLOR_FIERY, glow);
    mat.emissiveIntensity = BRAKE_GLOW_MAX * glow;
  }

  /** Tailpipe liner soaks up heat at high throttle above 10,500 RPM and fades slowly afterwards. */
  private updateExhaustGlow(t: CarTelemetry, dt: number): void {
    const load = smoothstep(t.throttleApplied, 0.5, 0.95);
    const target = t.rpm > 10500 ? load * (0.45 + 0.55 * clamp((t.rpm - 10500) / (t.maxRpm - 10500), 0, 1)) : 0;
    const rate = target > this.exhaustHeat ? 4 : 1.3;
    this.exhaustHeat += (target - this.exhaustHeat) * (1 - Math.exp(-dt * rate));
    this.exhaustGlowMat.emissiveIntensity = EXHAUST_GLOW_MAX * this.exhaustHeat;
  }

  /** Repaints the whole car (bodywork, wings, floor, rims, calipers, driver) in a team livery. */
  public setLivery(livery: TeamLivery): void {
    if (livery === this.livery) return;
    const previous = this.liveryTexCache.get(this.livery);
    this.livery = livery;
    this.applyLiveryMaterials();
    // Free the old livery's GPU memory; its canvases stay cached and re-upload if it is picked again
    if (previous) for (const tex of Object.values(previous) as THREE.CanvasTexture[]) tex.dispose();
  }

  /** Active livery's primary paint as 0xRRGGBB (sRGB), so detached debris can match the car. */
  public getPrimaryColorHex(): number {
    return this.primaryColorHex;
  }

  private applyLiveryMaterials(): void {
    const p = LIVERY_PALETTES[this.livery];
    const tex = this.getLiveryTextures(this.livery);
    const carbon = getCarbonMaps();
    this.primaryColorHex = this.liveryBodyMat.color.set(p.base).getHex();

    this.noseLiveryMat.map = tex.nose;
    this.helmetMat.map = tex.helmet;
    const d = this.liveryDecalMats;
    d.engine.map = tex.engine;
    d.finL.map = tex.finL;
    d.finR.map = tex.finR;
    d.sidepod.map = tex.sidepod;
    d.endplateL.map = tex.endplateL;
    d.endplateR.map = tex.endplateR;
    d.drs.map = tex.drs;

    // Solid panels: bare weave on exposed-carbon liveries, paint otherwise
    const body = this.liveryBodyMat;
    if (p.exposedCarbon) body.color.copy(WHITE);
    body.map = p.exposedCarbon ? carbon.albedo : null;
    body.normalMap = p.exposedCarbon ? carbon.normal : null;
    body.needsUpdate = true;

    this.floorMat.map = p.floorPaint ? null : carbon.albedo;
    this.floorMat.color.set(p.floorPaint ?? WHITE);
    this.floorMat.needsUpdate = true;

    this.liveryAccentMat.color.set(p.accent);
    this.liveryAccentMat.metalness = p.accentMetalness;
    this.liveryTrimMat.color.set(p.trim);
    this.liveryTrimMat.metalness = p.accentMetalness * 0.9;
    this.rimMat.color.set(p.rim);
    this.caliperMat.color.set(p.caliper);
    this.suitMat.color.set(p.suit);
    this.gloveMat.color.set(p.glove);
    this.wheelNutMat.color.set(p.wheelNut);
    this.applyPaintFinish();
  }

  /** Applies the livery's paint finish, with the nose and sidepods burnt by the current scorch level. */
  private applyPaintFinish(): void {
    const { finish } = LIVERY_PALETTES[this.livery];
    for (let i = 0; i < this.paintMats.length; i++) {
      const mat = this.paintMats[i];
      const k = mat === this.noseLiveryMat || mat === this.liveryDecalMats.sidepod ? this.scorch : 0;
      mat.metalness = finish.metalness * (1 - 0.6 * k);
      mat.roughness = finish.roughness + (0.9 - finish.roughness) * 0.75 * k;
      mat.clearcoat = finish.clearcoat * (1 - 0.85 * k);
      mat.clearcoatRoughness = finish.clearcoatRoughness + 0.5 * k;
      if (mat !== this.liveryBodyMat) mat.color.lerpColors(WHITE, SCORCH_TINT, k);
    }
  }

  private getLiveryTextures(livery: TeamLivery): LiveryTextureSet {
    let set = this.liveryTexCache.get(livery);
    if (!set) {
      set = createLiveryTextureSet(LIVERY_PALETTES[livery]);
      this.liveryTexCache.set(livery, set);
    }
    return set;
  }

  private getSidewallTexture(compound: SidewallKey): THREE.CanvasTexture {
    let tex = this.sidewallTexCache.get(compound);
    if (!tex) {
      tex = createPirelliSidewallTexture(COMPOUND_STRIPE_COLOR[compound]);
      this.sidewallTexCache.set(compound, tex);
    }
    return tex;
  }

  private suspensionDamage(d: VisualDamage, corner: number): number {
    return corner === 0 ? d.suspensionFL : corner === 1 ? d.suspensionFR : corner === 2 ? d.suspensionRL : d.suspensionRR;
  }

  private isWheelDetached(d: VisualDamage, corner: number): boolean {
    const flag =
      corner === 0 ? d.wheelDetachedFL : corner === 1 ? d.wheelDetachedFR : corner === 2 ? d.wheelDetachedRL : d.wheelDetachedRR;
    return flag === true || this.suspensionDamage(d, corner) >= WHEEL_DETACH_THRESHOLD;
  }

  /**
   * Steers and spins all four wheels, bends damaged suspension, and swaps torn-off corners for their wreckage.
   * Damaged corners let the chassis fall; the surviving wheels are counter-shifted so their tires stay planted.
   */
  private updateCorners(t: CarTelemetry, d: VisualDamage, dt: number): void {
    const settle = 1 - Math.exp(-dt * 9);
    for (let i = 0; i < 4; i++) {
      const c = this.corners[i];
      const dmg = this.suspensionDamage(d, i);
      const detached = this.isWheelDetached(d, i);
      c.pivot.visible = !detached;
      c.links.visible = !detached;
      c.wreck.visible = detached;

      const bend = dmg >= 0.2 ? 0.3 + 0.7 * Math.min(1, (dmg - 0.2) / 0.74) : 0;
      const targetDrop = detached ? CORNER_DROP_DETACHED : bend * CORNER_DROP_BENT;
      // A repair restores ride height at once; damage settles under its own weight
      c.drop = targetDrop === 0 ? 0 : c.drop + (targetDrop - c.drop) * settle;

      const wheel = t.wheels[i];
      c.pivot.rotation.y = (c.isFront ? -wheel.steerRad : 0) + c.side * bend * (c.isFront ? 0.2 : 0.1); // toe-in kink
      c.pivot.rotation.z = c.side * bend * (c.isFront ? 0.3 : 0.2); // top of the wheel folds inboard
      // Physics wheel angle integrated at 240 Hz, so spokes and sidewalls match road speed, lockups and wheelspin
      c.tire.rotation.x = -wheel.spinAngle;
    }

    const fl = this.corners[0];
    const fr = this.corners[1];
    const rl = this.corners[2];
    const rr = this.corners[3];
    const sagPitch = (rl.drop + rr.drop - fl.drop - fr.drop) / (2 * (REAR_AXLE_Z - FRONT_AXLE_Z));
    const sagRoll = (fl.drop + rl.drop - fr.drop - rr.drop) / (4 * FRONT_WHEEL_X);
    const sagY = -(fl.drop + fr.drop + rl.drop + rr.drop) / 4;

    const chassis = this.chassisTiltGroup;
    chassis.position.y = t.kerbVibration * 0.014 + sagY;
    chassis.rotation.x = this.gradePitch + t.pitchVisualRad + sagPitch;
    chassis.rotation.z = t.rollVisualRad + sagRoll;

    for (let i = 0; i < 4; i++) {
      const c = this.corners[i];
      const camber = Math.abs(c.pivot.rotation.z);
      // A leaning tire rides on its shoulder: lift the hub so it does not sink into the road
      const shoulderLift = c.halfWidth * Math.sin(camber) - WHEEL_RADIUS * (1 - Math.cos(camber));
      const chassisDy = sagY - c.z * sagPitch + c.x * sagRoll;
      c.pivot.position.y = WHEEL_RADIUS + shoulderLift - chassisDy;
    }
  }

  /** Wings, nose and scorching, driven purely from t.damage (Reset Car => pristine). */
  private updateBodyworkDamage(t: CarTelemetry, d: VisualDamage, nowMs: number): void {
    const buckle = smoothstep(d.chassisBuckle ?? 0, 0.25, 1);
    if (buckle !== this.scorch) {
      this.scorch = buckle;
      this.applyPaintFinish();
    }

    // Nose box kinks up and sideways at the bulkhead; the bare stub folds further than an intact nose
    const noseOff = d.noseCone >= NOSE_DETACH_THRESHOLD;
    this.noseTipGroup.visible = !noseOff;
    this.noseStub.visible = noseOff;
    this.noseTipGroup.rotation.x = -d.noseCone * 0.08; // cracked nose sags slightly
    this.noseJointCore.visible = buckle > 0;
    const fold = buckle * (noseOff ? 1.7 : 1);
    this.noseBoxGroup.rotation.set(fold * 0.07, fold * 0.1, fold * 0.05);

    this.updateFrontWing(this.frontWingLeftGroup, -1, d.frontWingLeft, d.hangingWingLeft ?? 0, t, nowMs);
    this.updateFrontWing(this.frontWingRightGroup, 1, d.frontWingRight, d.hangingWingRight ?? 0, t, nowMs);

    const rw = d.rearWing;
    const rwBent = rw >= 0.35 ? 0.35 + 0.65 * Math.min(1, (rw - 0.35) / 0.45) : 0;
    this.rearWingGroup.rotation.set(rwBent * 0.16 + buckle * 0.1, rwBent * 0.1 + buckle * 0.07, rwBent * 0.14 + buckle * 0.09);
    const flapsOn = rw <= 0.8;
    this.drsFlapPivot.visible = flapsOn;
    this.rearMidFlapPivot.visible = flapsOn;
  }

  /** One front wing half: aero flex when healthy; sagging, twisted and fluttering when broken; gone when snapped. */
  private updateFrontWing(
    g: THREE.Group,
    side: -1 | 1,
    dmg: number,
    hanging: number,
    t: CarTelemetry,
    nowMs: number
  ): void {
    g.visible = dmg < WING_DETACH_THRESHOLD;
    if (!g.visible) return;
    const bent =
      dmg >= WING_BEND_START
        ? 0.3 + 0.7 * Math.min(1, (dmg - WING_BEND_START) / (WING_DETACH_THRESHOLD - WING_BEND_START))
        : 0;
    const hang = clamp(Math.max(bent, hanging), 0, 1);

    // Aero load flexes healthy tips down from 250 to 340 km/h
    const flex = smoothstep(t.speedKmh, 250, 340) * FRONT_WING_FLEX_RAD * (1 - hang);
    // Broken wings flutter in the airflow: incommensurate tones, out of phase left to right
    const airflow = Math.min(1, Math.abs(t.speedMs) / 75);
    const phase = side * 1.7;
    const flutter =
      hang * airflow *
      (0.016 * Math.sin(nowMs * 0.047 + phase) + 0.009 * Math.sin(nowMs * 0.081 + phase * 2) + 0.006 * Math.sin(nowMs * 0.0113));
    // Pitch twist, tip swept rearward, tip drooping toward the tarmac
    g.rotation.set(
      hang * 0.2 + flutter * 1.6,
      -side * (hang * 0.22 + flutter * 0.5),
      -side * (hang * 0.115 + flex + flutter)
    );
  }

  private nextFreePuff(): SmokePuff | null {
    for (let i = 0; i < this.smokePuffs.length; i++) {
      if (this.smokePuffs[i].life <= 0) return this.smokePuffs[i];
    }
    return null;
  }

  private updateSmoke(t: CarTelemetry, dt: number): void {
    if (t.frontLockup > 0.15 && t.speedMs > 8) {
      this.smokeSpawnAccum += dt * (12 + t.frontLockup * 26);
      while (this.smokeSpawnAccum >= 1) {
        this.smokeSpawnAccum -= 1;
        const puff = this.nextFreePuff();
        if (puff) {
          const lockedLeft = t.wheels[0].locked;
          const lockedRight = t.wheels[1].locked;
          const side = lockedLeft && lockedRight ? (Math.random() < 0.5 ? -1 : 1) : lockedLeft ? -1 : 1;

          const localPos = this.tmpMid.set(side * FRONT_WHEEL_X, 0.18, FRONT_AXLE_Z).applyAxisAngle(this.armUpAxis, t.yaw);
          puff.mesh.position.set(t.x + localPos.x, t.y + localPos.y, t.z + localPos.z);
          puff.mesh.scale.setScalar(0.75);
          puff.mesh.visible = true;
          puff.vx = (Math.random() - 0.5) * 2.5;
          puff.vy = 1.6 + Math.random() * 1.4;
          puff.vz = (Math.random() - 0.5) * 2.5;
          puff.maxLife = 0.45 + Math.random() * 0.25;
          puff.life = puff.maxLife;
        }
      }
    }

    for (let i = 0; i < this.smokePuffs.length; i++) {
      const p = this.smokePuffs[i];
      if (p.life <= 0) continue;
      p.life -= dt;
      if (p.life <= 0) {
        p.mesh.visible = false;
        continue;
      }
      const prog = 1 - p.life / p.maxLife;
      p.mesh.position.x += p.vx * dt;
      p.mesh.position.y += p.vy * dt;
      p.mesh.position.z += p.vz * dt;
      p.mesh.scale.setScalar(0.75 + prog * 2.4);
      const mat = p.mesh.material as THREE.MeshBasicMaterial;
      mat.opacity = (1 - prog) * 0.44;
    }
  }

  private drawOledDash(t: CarTelemetry, wheelAngleDeg: number, deltaSec?: number | null): void {
    const ctx = this.oledCtx;
    const w = 512;
    const h = 256;

    ctx.fillStyle = '#07090d';
    ctx.fillRect(0, 0, w, h);

    ctx.strokeStyle = '#252b36';
    ctx.lineWidth = 4;
    ctx.strokeRect(2, 2, w - 4, h - 4);

    // 15 F1 RPM Shift LEDs
    const rpmFrac = Math.max(0, Math.min(1, (t.rpm - 7200) / (t.maxRpm - 7200)));
    const activeLeds = Math.round(rpmFrac * 15);
    const flash = rpmFrac > 0.94 && Math.floor(performance.now() / 65) % 2 === 0;
    for (let i = 0; i < 15; i++) {
      const lx = 26 + i * 32.8;
      const ly = 24;
      const lit = i < activeLeds || flash;
      let color = '#1c212b';
      if (lit) {
        if (i < 5) color = '#18e066';
        else if (i < 10) color = '#ff2929';
        else color = '#3c8dff';
      }
      ctx.beginPath();
      ctx.arc(lx, ly, 9.5, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();
    }

    // Center Gear (replaced by a flashing red TERMINAL / PIT RST warning after a terminal crash)
    const dmg = t.damage;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    if (dmg.terminalCrash) {
      const on = Math.floor(performance.now() / 360) % 2 === 0;
      ctx.fillStyle = on ? '#3a0508' : '#07090d';
      ctx.fillRect(146, 70, 220, 124);
      ctx.strokeStyle = '#ff1f2d';
      ctx.lineWidth = 4;
      ctx.strokeRect(146, 70, 220, 124);
      ctx.fillStyle = on ? '#ff2a36' : '#ff8a90';
      ctx.font = '900 38px system-ui, sans-serif';
      ctx.fillText('TERMINAL', w * 0.5, 112);
      ctx.fillText('PIT RST', w * 0.5, 156);
    } else {
      const gearStr = t.gear === 0 ? 'N' : t.gear === -1 ? 'R' : String(t.gear);
      ctx.fillStyle = t.frontLockup > 0.25 ? '#ff3838' : '#ffffff';
      ctx.font = '900 116px system-ui, -apple-system, sans-serif';
      ctx.fillText(gearStr, w * 0.5, 132);
    }

    // Top row: compound + average tire temp (left of gear) and live PB delta (right of gear)
    const temps = t.tires.tempC;
    const avgTemp = (temps[0] + temps[1] + temps[2] + temps[3]) * 0.25;
    ctx.font = '800 22px ui-monospace, monospace';
    ctx.fillStyle =
      avgTemp < 72 ? '#3c8dff' : avgTemp < 80 ? '#52c4ff' : avgTemp <= 110 ? '#18e066' : avgTemp <= 118 ? '#ffbe26' : '#ff4a1f';
    ctx.fillText(this.txtTireTemp[t.tires.compound](Math.round(avgTemp)), 168, 52);
    if (deltaSec != null && Number.isFinite(deltaSec)) {
      ctx.fillStyle = deltaSec <= 0 ? '#18e066' : '#ff3838';
      ctx.fillText(this.txtDelta(Math.round(clamp(deltaSec, -99, 99) * 100)), w - 168, 52);
    }

    // Left: Speed + RPM
    ctx.textAlign = 'left';
    ctx.fillStyle = '#9aa6b8';
    ctx.font = '700 22px system-ui, sans-serif';
    ctx.fillText('KM/H', 24, 78);
    ctx.fillStyle = '#f2f6fa';
    ctx.font = '800 56px ui-monospace, monospace';
    ctx.fillText(this.txtPadded(Math.round(t.speedKmh)), 22, 126);

    if (dmg.overall > 0.25) {
      const wingDmg =
        dmg.frontWingLeft >= 0.25 || dmg.frontWingRight >= 0.25 || dmg.noseCone >= NOSE_DETACH_THRESHOLD;
      const showWing = wingDmg && Math.floor(performance.now() / 700) % 2 === 0;
      ctx.fillStyle = dmg.overall > 0.6 ? '#ff3838' : '#ffbe26';
      ctx.font = '900 24px ui-monospace, monospace';
      ctx.fillText(showWing ? 'WING DMG' : this.txtDamage(Math.round(dmg.overall * 100)), 24, 174);
    } else {
      ctx.fillStyle = '#7b8799';
      ctx.font = '700 22px ui-monospace, monospace';
      ctx.fillText(this.txtRpm(Math.round(t.rpm / 10) * 10), 24, 174);
    }

    // Right: Wheel angle + status
    ctx.textAlign = 'right';
    ctx.fillStyle = '#9aa6b8';
    ctx.font = '700 22px system-ui, sans-serif';
    ctx.fillText('WHEEL', w - 24, 78);
    ctx.fillStyle = '#52c4ff';
    ctx.font = '800 44px ui-monospace, monospace';
    ctx.fillText(this.txtWheelDeg(Math.round(wheelAngleDeg)), w - 22, 124);

    if (t.frontLockup > 0.25) {
      ctx.fillStyle = '#ff3838';
      ctx.font = '900 26px system-ui, sans-serif';
      ctx.fillText('LOCKUP', w - 24, 174);
    } else if (t.drsActive) {
      ctx.fillStyle = '#18e066';
      ctx.font = '900 26px system-ui, sans-serif';
      ctx.fillText('DRS OPEN', w - 24, 174);
    } else if (t.tcIntervening) {
      ctx.fillStyle = '#ffbe26';
      ctx.font = '900 26px system-ui, sans-serif';
      ctx.fillText('TC CUT', w - 24, 174);
    } else {
      ctx.fillStyle = '#8e9bad';
      ctx.font = '700 24px ui-monospace, monospace';
      ctx.fillText(this.txtLatG(Math.round(Math.abs(t.gLat) * 10)), w - 24, 174);
    }

    // ERS MGU-K battery bar (cyan; bright gold OVERTAKE glow while deploying, green while harvesting)
    const ers = t.ers;
    const batt = Math.max(0, Math.min(1, ers.battery));
    const ersColor = ers.overtakeActive ? '#ffd23f' : ers.harvesting ? '#18e066' : batt < 0.25 ? '#ffbe26' : '#22d3ee';
    ctx.fillStyle = '#1b2029';
    ctx.fillRect(24, 196, 464, 16);
    ctx.save();
    if (ers.overtakeActive) {
      ctx.shadowColor = '#ffd23f';
      ctx.shadowBlur = 14;
    }
    ctx.fillStyle = ersColor;
    ctx.fillRect(24, 196, Math.round(batt * 464), 16);
    ctx.restore();
    ctx.textAlign = 'center';
    ctx.font = '900 14px system-ui, sans-serif';
    const ersFormat = ers.overtakeActive ? this.txtErsOvertake : ers.harvesting ? this.txtErsHarvest : this.txtErs;
    const ersTxt = ersFormat(Math.round(batt * 100));
    ctx.strokeStyle = '#07090d';
    ctx.lineWidth = 3;
    ctx.strokeText(ersTxt, w * 0.5, 205);
    ctx.fillStyle = '#ffffff';
    ctx.fillText(ersTxt, w * 0.5, 205);
    ctx.strokeStyle = ers.overtakeActive ? '#ffd23f' : '#2c3442';
    ctx.lineWidth = 2;
    ctx.strokeRect(24, 196, 464, 16);

    // Bottom split Brake/Throttle bars
    ctx.fillStyle = '#1b2029';
    ctx.fillRect(24, 220, 220, 16);
    ctx.fillRect(268, 220, 220, 16);

    const brkW = Math.round(t.brakeApplied * 220);
    ctx.fillStyle = '#ff2c36';
    ctx.fillRect(24 + (220 - brkW), 220, brkW, 16);

    const thrW = Math.round(t.throttleApplied * 220);
    ctx.fillStyle = '#18e066';
    ctx.fillRect(268, 220, thrW, 16);

    this.oledTex.needsUpdate = true;
  }
}
