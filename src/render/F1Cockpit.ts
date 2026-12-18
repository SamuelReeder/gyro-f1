import * as THREE from 'three';
import { CarTelemetry } from '../sim/F1Physics';
import type { TireCompound } from '../sim/TireERSModel';
import { DETACH_THRESHOLD, WHEEL_DETACH_THRESHOLD } from '../sim/DamageModel';

/** Nose cone damage at which the whole front wing assembly snaps off. */
const NOSE_DETACH_THRESHOLD = 0.78;

const { clamp, smoothstep } = THREE.MathUtils;

// Carbon-ceramic brakes. Temperatures are normalised: 0 = ambient, 1 = peak stop from 300 km/h.
// The front axle does most of the braking, so it heats faster.
const BRAKE_HEAT_RATE_FRONT = 2.0; // 1/s at full pedal and 300 km/h
const BRAKE_HEAT_RATE_REAR = 1.2;
const BRAKE_GLOW_MAX = 2.8;
const BRAKE_COLOR_CHERRY = new THREE.Color(0x9c0a00);
const BRAKE_COLOR_FIERY = new THREE.Color(0xff3b00);
const BRAKE_DISC_RADIUS = 0.18;

const DRS_OPEN_ANGLE = THREE.MathUtils.degToRad(14);
const FRONT_WING_FLEX_RAD = 0.0355; // ~3 cm of droop at the endplate, 0.845 m outboard of the wing hinge

const EXHAUST_GLOW_MAX = 2.2;

export type CameraMode = 'tcam' | 'cockpit';
export type TeamLivery = 'scuderia' | 'papaya' | 'silver' | 'bull';

/** Per-team livery palette driving every procedural livery texture + solid livery/accent materials. */
interface LiveryPalette {
  dark: string; // shadowed flank tone
  base: string; // primary body colour (solid livery material)
  bright: string; // highlight / top shoulder tone
  stripe: string; // primary stripe (was white)
  accent: string; // pinstripe / trim (was gold)
  text: string; // branding text on body colour
  noseTip: string | null; // null = exposed-carbon tip
  glove: string;
  helmetCrown: string;
  helmetCrest: string;
  wheelNut: string;
}

const LIVERY_PALETTES: Record<TeamLivery, LiveryPalette> = {
  scuderia: {
    dark: '#8c060e',
    base: '#dc0c18',
    bright: '#e81220',
    stripe: '#f5f7fb',
    accent: '#f5c542',
    text: '#ffffff',
    noseTip: null,
    glove: '#d90b18',
    helmetCrown: '#d90b18',
    helmetCrest: '#f5c542',
    wheelNut: '#e61018',
  },
  papaya: {
    dark: '#b34f00',
    base: '#ff7300',
    bright: '#ff8a26',
    stripe: '#1b1f27',
    accent: '#22e5ff',
    text: '#ffffff',
    noseTip: null,
    glove: '#ff7300',
    helmetCrown: '#ff7300',
    helmetCrest: '#22e5ff',
    wheelNut: '#ff7300',
  },
  silver: {
    dark: '#8e98a3',
    base: '#c8d2dc',
    bright: '#e4ebf2',
    stripe: '#00d2be',
    accent: '#00d2be',
    text: '#11141b',
    noseTip: null,
    glove: '#00d2be',
    helmetCrown: '#00d2be',
    helmetCrest: '#c8d2dc',
    wheelNut: '#00d2be',
  },
  bull: {
    dark: '#0a1330',
    base: '#121f46',
    bright: '#1c2c5e',
    stripe: '#dc0c18',
    accent: '#facc15',
    text: '#ffffff',
    noseTip: '#facc15',
    glove: '#121f46',
    helmetCrown: '#121f46',
    helmetCrest: '#facc15',
    wheelNut: '#facc15',
  },
};

interface LiveryTextureSet {
  nose: THREE.CanvasTexture;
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

function createCarbonTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#11141a';
  ctx.fillRect(0, 0, 128, 128);

  // Crisp 2x2 diagonal twill carbon weave with fiber specular sheen
  const cell = 8;
  for (let row = 0; row < 128 / cell; row++) {
    for (let col = 0; col < 128 / cell; col++) {
      const phase = (col + row) % 4;
      const x = col * cell;
      const y = row * cell;
      if (phase < 2) {
        // Horizontal tow
        const grad = ctx.createLinearGradient(x, y, x + cell, y);
        grad.addColorStop(0, '#161a22');
        grad.addColorStop(0.5, '#2d3340');
        grad.addColorStop(1, '#141820');
        ctx.fillStyle = grad;
      } else {
        // Vertical tow
        const grad = ctx.createLinearGradient(x, y, x, y + cell);
        grad.addColorStop(0, '#0f1218');
        grad.addColorStop(0.5, '#222732');
        grad.addColorStop(1, '#0d1016');
        ctx.fillStyle = grad;
      }
      ctx.fillRect(x + 0.5, y + 0.5, cell - 1, cell - 1);
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(10, 10);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createLiveryNoseTexture(p: LiveryPalette = LIVERY_PALETTES.scuderia): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 1024;
  const ctx = canvas.getContext('2d')!;

  // Deep metallic Ferrari-crimson gradient with exposed-carbon outer flanks
  const baseGrad = ctx.createLinearGradient(0, 0, 512, 0);
  baseGrad.addColorStop(0.0, '#161920');
  baseGrad.addColorStop(0.08, '#1b1f27');
  baseGrad.addColorStop(0.11, p.dark);
  baseGrad.addColorStop(0.26, p.base);
  baseGrad.addColorStop(0.5, p.bright);
  baseGrad.addColorStop(0.74, p.base);
  baseGrad.addColorStop(0.89, p.dark);
  baseGrad.addColorStop(0.92, '#1b1f27');
  baseGrad.addColorStop(1.0, '#161920');
  ctx.fillStyle = baseGrad;
  ctx.fillRect(0, 0, 512, 1024);

  // Subtle dark exposed-carbon nose tip & front vanity panel trim
  const tipGrad = ctx.createLinearGradient(0, 0, 0, 115);
  tipGrad.addColorStop(0, p.noseTip ?? '#171b22');
  tipGrad.addColorStop(0.7, p.noseTip ?? '#1d222b');
  tipGrad.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = tipGrad;
  ctx.fillRect(0, 0, 512, 115);

  // Tapered crisp white center stripe + twin metallic gold pinstripes
  ctx.fillStyle = p.stripe;
  ctx.beginPath();
  ctx.moveTo(240, 70);
  ctx.lineTo(272, 70);
  ctx.lineTo(286, 1024);
  ctx.lineTo(226, 1024);
  ctx.closePath();
  ctx.fill();

  ctx.strokeStyle = p.accent;
  ctx.lineWidth = 6;
  ctx.beginPath();
  ctx.moveTo(230, 70);
  ctx.lineTo(214, 1024);
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(282, 70);
  ctx.lineTo(298, 1024);
  ctx.stroke();

  // Secondary carbon aero louver accent lines near survival cell
  ctx.fillStyle = '#14171e';
  for (let i = 0; i < 4; i++) {
    const y = 760 + i * 26;
    ctx.fillRect(102, y, 74, 8);
    ctx.fillRect(336, y, 74, 8);
  }

  // Crisp 2026 Race Number "18" Badge on upper nose cone (upright from T-Cam & front)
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
  ctx.restore();

  // Sleek gold crest chevron near nose tip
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

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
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
      t.fillStyle = (col + row) % 4 < 2 ? '#262b35' : '#12151b';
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
function createSharkFinTexture(mirrorText: boolean, p: LiveryPalette = LIVERY_PALETTES.scuderia): THREE.CanvasTexture {
  const W = 1024;
  const H = 392;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;
  const px = (z: number) => ((z - 0.46) / 1.36) * W;
  const py = (y: number) => (1 - (y - 0.56) / 0.52) * H;

  // Team-colour base
  const grad = ctx.createLinearGradient(0, 0, 0, H);
  grad.addColorStop(0, p.bright);
  grad.addColorStop(0.6, p.base);
  grad.addColorStop(1, p.dark);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, W, H);

  // Exposed-carbon twill rear sweep
  ctx.fillStyle = createTwillPattern(ctx, 4);
  ctx.beginPath();
  ctx.moveTo(px(1.3), 0);
  ctx.lineTo(W, 0);
  ctx.lineTo(W, H);
  ctx.lineTo(px(1.08), H);
  ctx.closePath();
  ctx.fill();

  // White + gold diagonal livery slash
  ctx.fillStyle = p.stripe;
  ctx.beginPath();
  ctx.moveTo(px(1.26), 0);
  ctx.lineTo(px(1.3), 0);
  ctx.lineTo(px(1.08), H);
  ctx.lineTo(px(1.04), H);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = p.accent;
  ctx.beginPath();
  ctx.moveTo(px(1.235), 0);
  ctx.lineTo(px(1.25), 0);
  ctx.lineTo(px(1.03), H);
  ctx.lineTo(px(1.015), H);
  ctx.closePath();
  ctx.fill();

  // Gold pinstripe tracing the fin's upper edge
  ctx.strokeStyle = p.accent;
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.moveTo(px(0.46), py(1.045));
  ctx.quadraticCurveTo(px(0.82), py(1.065), px(1.38), py(0.985));
  ctx.lineTo(px(1.8), py(0.875));
  ctx.stroke();

  // Bold race number + sponsor branding
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = 'italic 900 132px system-ui, -apple-system, sans-serif';
  ctx.fillStyle = 'rgba(0,0,0,0.35)';
  fillLiveryText(ctx, '18', px(0.8) + 4, py(0.945) + 4, mirrorText);
  ctx.fillStyle = p.text;
  fillLiveryText(ctx, '18', px(0.8), py(0.945), mirrorText);
  ctx.font = 'italic 900 40px system-ui, -apple-system, sans-serif';
  ctx.fillStyle = '#ffffff'; // sits on the exposed-carbon sweep
  fillLiveryText(ctx, 'APEX 180', px(1.5), py(0.79), mirrorText);
  ctx.fillStyle = p.accent;
  ctx.font = '800 24px system-ui, -apple-system, sans-serif';
  fillLiveryText(ctx, 'P-ZERO', px(1.52), py(0.73), mirrorText);

  // Engine-cover panel seam along fin root + vertical service seam with Dzus fasteners
  drawPanelSeam(ctx, [
    [px(0.46), py(0.875)],
    [px(1.0), py(0.775)],
    [px(1.5), py(0.66)],
    [px(1.82), py(0.575)],
  ]);
  drawPanelSeam(ctx, [
    [px(1.0), py(1.03)],
    [px(1.0), py(0.79)],
  ]);
  for (let i = 0; i < 5; i++) {
    drawDzus(ctx, px(1.0) + 14, py(1.0) + i * 38, 5);
  }
  for (let i = 0; i < 7; i++) {
    const z = 0.56 + i * 0.18;
    drawDzus(ctx, px(z), py(0.875 - (z - 0.46) * 0.215) - 14, 4.5);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.repeat.set(1 / 1.36, 1 / 0.52);
  tex.offset.set(-0.46 / 1.36, -0.56 / 0.52);
  return tex;
}

function createHelmetTexture(p: LiveryPalette = LIVERY_PALETTES.scuderia): THREE.CanvasTexture {
  // SphereGeometry UV: u = 0 (-X) -> 0.25 (back, +Z) -> 0.5 (+X) -> 0.75 (visor, -Z); v = 1 at crown
  const W = 1024;
  const H = 512;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;

  // Pearlescent white shell
  const base = ctx.createLinearGradient(0, 0, 0, H);
  base.addColorStop(0, '#ffffff');
  base.addColorStop(1, '#e4e8ef');
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, W, H);

  // Crimson crown with flowing side swooshes toward the visor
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
  ctx.fillStyle = '#181c24';
  for (const x of [0, 512, W]) ctx.fillText('APEX 180', x, 300);

  // Crimson chin band with gold trim
  ctx.fillStyle = p.helmetCrown;
  ctx.fillRect(0, 404, W, 108);
  ctx.fillStyle = p.helmetCrest;
  ctx.fillRect(0, 396, W, 8);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

function createTireTreadTexture(): THREE.CanvasTexture {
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

  // Darker inner/outer shoulder scrub bands
  ctx.fillStyle = 'rgba(8,9,12,0.42)';
  ctx.fillRect(0, 0, 34, 256);
  ctx.fillRect(222, 0, 34, 256);

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(1, 2);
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

  ctx.clearRect(0, 0, 512, 512);

  // Matte rubber sidewall ring base
  ctx.beginPath();
  ctx.arc(cx, cy, 248, 0, Math.PI * 2);
  ctx.fillStyle = '#1a1c22';
  ctx.fill();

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
function createSidepodLiveryTexture(p: LiveryPalette = LIVERY_PALETTES.scuderia): THREE.CanvasTexture {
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
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, W, H);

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

  // Branding: APEX 180 on the outboard shoulder, P-ZERO tag on the top surface
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = 'italic 900 46px system-ui, -apple-system, sans-serif';
  ctx.fillStyle = 'rgba(0,0,0,0.3)';
  ctx.fillText('APEX 180', cx + 3, yv(0.33) + 3);
  ctx.fillStyle = p.text;
  ctx.fillText('APEX 180', cx, yv(0.33));

  ctx.fillStyle = '#11141b';
  ctx.beginPath();
  ctx.roundRect(cx - 78, yv(0.52) - 20, 156, 40, 8);
  ctx.fill();
  ctx.strokeStyle = p.accent;
  ctx.lineWidth = 3;
  ctx.stroke();
  ctx.fillStyle = p.accent;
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
function createRearEndplateTexture(mirrorText: boolean, p: LiveryPalette = LIVERY_PALETTES.scuderia): THREE.CanvasTexture {
  const W = 512;
  const H = 884;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;
  const px = (x: number) => (x / 0.44) * W;
  const py = (y: number) => (1 - y / 0.76) * H;

  ctx.fillStyle = p.base;
  ctx.fillRect(0, 0, W, H);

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
function createDrsFlapTexture(p: LiveryPalette = LIVERY_PALETTES.scuderia): THREE.CanvasTexture {
  const W = 1024;
  const H = 256;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = p.base;
  ctx.fillRect(0, 0, W, H);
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
  fillLiveryText(ctx, 'APEX 180', W / 2, H / 4, false, 1.58, true);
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
    uvMode?: 'top-planar' | 'cylindrical';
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
 * Builds a cambered, swept, arched 3D airfoil wing element (Front wing, Rear wing, DRS flap, Beam wing).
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
 * Splits an indexed geometry into two geometries (sharing vertex attributes) by triangle centroid,
 * so one procedural mesh can be broken into independently animated damage pieces with identical UVs.
 */
function splitGeometryByCentroid(
  geo: THREE.BufferGeometry,
  pickFirst: (cx: number, cy: number, cz: number) => boolean
): [THREE.BufferGeometry, THREE.BufferGeometry] {
  const pos = geo.getAttribute('position');
  const index = geo.getIndex()!;
  const first: number[] = [];
  const second: number[] = [];
  for (let i = 0; i < index.count; i += 3) {
    const a = index.getX(i);
    const b = index.getX(i + 1);
    const c = index.getX(i + 2);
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
 * Builds a realistic rounded-shoulder 18" Pirelli F1 slick tire carcass using LatheGeometry.
 * Rotated so spin axis is X (matching Three.js wheel axle convention).
 */
function buildRoundedTireCarcassGeometry(radius: number, width: number): THREE.BufferGeometry {
  const hw = width * 0.5;
  const rimR = radius * 0.625; // 18-inch rim proportions
  const crownR = radius;
  const shoulderR = radius * 0.968;
  const bulgeW = hw * 1.03;

  // Profile in LatheGeometry (X = radial distance from axle, Y = axial offset along tire width)
  const pts: THREE.Vector2[] = [
    new THREE.Vector2(rimR, -hw * 0.88),
    new THREE.Vector2(rimR + 0.018, -hw * 0.94),
    new THREE.Vector2(radius * 0.74, -bulgeW),
    new THREE.Vector2(radius * 0.85, -bulgeW * 0.995),
    new THREE.Vector2(radius * 0.925, -hw * 0.96),
    new THREE.Vector2(shoulderR, -hw * 0.87),
    new THREE.Vector2(radius * 0.992, -hw * 0.72),
    new THREE.Vector2(crownR, -hw * 0.42),
    new THREE.Vector2(crownR + 0.0025, 0),
    new THREE.Vector2(crownR, hw * 0.42),
    new THREE.Vector2(radius * 0.992, hw * 0.72),
    new THREE.Vector2(shoulderR, hw * 0.87),
    new THREE.Vector2(radius * 0.925, hw * 0.96),
    new THREE.Vector2(radius * 0.85, bulgeW * 0.995),
    new THREE.Vector2(radius * 0.74, bulgeW),
    new THREE.Vector2(rimR + 0.018, hw * 0.94),
    new THREE.Vector2(rimR, hw * 0.88),
  ];

  const geo = new THREE.LatheGeometry(pts, 40);
  geo.rotateZ(Math.PI / 2);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Builds a convex 18-inch F1 wheel face with ten spokes and open windows onto the brake assembly.
 * Outboard is +X. Spokes sit at multiples of 36 degrees, so the radial aero ribs land on every other one.
 */
function buildSpokedWheelFaceGeometry(rimRadius: number): THREE.BufferGeometry {
  const spokes = 10;
  const spokeHalfW = 0.0115;
  const innerR = rimRadius * 0.38;
  const outerR = rimRadius * 0.85;
  const thickness = 0.012;

  const shape = new THREE.Shape();
  shape.absarc(0, 0, rimRadius * 1.01, 0, Math.PI * 2, false);
  for (let k = 0; k < spokes; k++) {
    const a0 = (k / spokes) * Math.PI * 2;
    const a1 = ((k + 1) / spokes) * Math.PI * 2;
    const padIn = Math.asin(spokeHalfW / innerR);
    const padOut = Math.asin(spokeHalfW / outerR);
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

export class F1Cockpit {
  public readonly root = new THREE.Group();
  private readonly chassisTiltGroup = new THREE.Group();
  private readonly haloGroup = new THREE.Group();
  private readonly haloCenterPylon: THREE.Mesh;
  private readonly driverGroup = new THREE.Group();
  private readonly helmetGroup = new THREE.Group();
  private readonly wheelPivot = new THREE.Group();
  private readonly drsFlapPivot = new THREE.Group();

  // Crash-damage breakable assemblies (all transforms are recomputed from t.damage every frame)
  private readonly noseTipGroup = new THREE.Group(); // nose tip + whole front wing assembly
  private readonly noseStub = new THREE.Group(); // jagged crash-structure stub exposed when the nose snaps
  private readonly frontWingLeftGroup = new THREE.Group();
  private readonly frontWingRightGroup = new THREE.Group();
  private readonly rearWingGroup = new THREE.Group();

  private readonly frontLeftPivot = new THREE.Group();
  private readonly frontRightPivot = new THREE.Group();
  private readonly frontLeftTire = new THREE.Group();
  private readonly frontRightTire = new THREE.Group();
  private readonly rearLeftTire = new THREE.Group();
  private readonly rearRightTire = new THREE.Group();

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
  private readonly tireSidewallMat: THREE.MeshStandardMaterial;
  private sidewallCompound: SidewallKey = 'soft';

  // Selectable team livery: texture sets lazily cached per team, swapped onto shared materials
  private livery: TeamLivery = 'scuderia';
  private readonly liveryTexCache = new Map<TeamLivery, LiveryTextureSet>();
  private readonly noseLiveryMat: THREE.MeshPhysicalMaterial;
  private readonly helmetMat: THREE.MeshPhysicalMaterial;
  private readonly liveryBodyMat: THREE.MeshPhysicalMaterial;
  private readonly liveryAccentMat: THREE.MeshPhysicalMaterial;
  private readonly gloveMat: THREE.MeshStandardMaterial;
  private readonly wheelNutMat: THREE.MeshStandardMaterial;
  private readonly liveryDecalMats: Record<
    'finL' | 'finR' | 'sidepod' | 'endplateL' | 'endplateR' | 'drs',
    THREE.MeshPhysicalMaterial
  >;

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

  constructor() {
    this.root.add(this.chassisTiltGroup);

    // --- High-End PBR 2026 Materials ---
    const carbonTex = createCarbonTexture();
    const liveryTex = this.getLiveryTextures(this.livery);
    const grainTex = createGrainBumpTexture();
    const glowTex = createGlowTexture();

    const carbonMat = new THREE.MeshPhysicalMaterial({
      map: carbonTex,
      roughness: 0.42,
      metalness: 0.25,
      clearcoat: 0.35,
      clearcoatRoughness: 0.28,
    });
    const glossyCarbonMat = new THREE.MeshPhysicalMaterial({
      map: carbonTex,
      roughness: 0.22,
      metalness: 0.38,
      clearcoat: 0.9,
      clearcoatRoughness: 0.1,
    });
    const liveryRedMat = (this.liveryBodyMat = new THREE.MeshPhysicalMaterial({
      color: 0xd90b18,
      roughness: 0.16,
      metalness: 0.44,
      clearcoat: 1.0,
      clearcoatRoughness: 0.07,
      reflectivity: 0.95,
    }));
    const noseLiveryMat = (this.noseLiveryMat = new THREE.MeshPhysicalMaterial({
      map: liveryTex.nose,
      roughness: 0.16,
      metalness: 0.4,
      clearcoat: 1.0,
      clearcoatRoughness: 0.07,
      reflectivity: 0.95,
    }));
    // High-res livery decal materials (left/right variants keep text readable on mirrored faces)
    const buildLiveryMat = (map: THREE.Texture) =>
      new THREE.MeshPhysicalMaterial({
        map,
        roughness: 0.17,
        metalness: 0.38,
        clearcoat: 1.0,
        clearcoatRoughness: 0.07,
      });
    const sharkFinMatL = buildLiveryMat(liveryTex.finL);
    const sharkFinMatR = buildLiveryMat(liveryTex.finR);
    const sidepodLiveryMat = buildLiveryMat(liveryTex.sidepod);
    const rearEndplateMatL = buildLiveryMat(liveryTex.endplateL);
    const rearEndplateMatR = buildLiveryMat(liveryTex.endplateR);
    const drsFlapMat = buildLiveryMat(liveryTex.drs);
    this.liveryDecalMats = {
      finL: sharkFinMatL,
      finR: sharkFinMatR,
      sidepod: sidepodLiveryMat,
      endplateL: rearEndplateMatL,
      endplateR: rearEndplateMatR,
      drs: drsFlapMat,
    };
    const titaniumMat = new THREE.MeshStandardMaterial({ color: 0x9ea4ae, roughness: 0.3, metalness: 0.95 });
    const headrestMat = new THREE.MeshStandardMaterial({
      color: 0x22252c,
      roughness: 0.95,
      metalness: 0.02,
      bumpMap: grainTex,
      bumpScale: 0.12,
    });
    const accentWhiteMat = new THREE.MeshPhysicalMaterial({
      color: 0xf4f6fa,
      roughness: 0.2,
      metalness: 0.12,
      clearcoat: 0.9,
      clearcoatRoughness: 0.1,
    });
    const accentGoldMat = (this.liveryAccentMat = new THREE.MeshPhysicalMaterial({
      color: 0xf5c542,
      roughness: 0.22,
      metalness: 0.82,
      clearcoat: 0.75,
      clearcoatRoughness: 0.12,
    }));
    const darkIntakeMat = new THREE.MeshStandardMaterial({
      color: 0x090b0f,
      roughness: 0.92,
      metalness: 0.1,
    });
    const caliperRedMat = new THREE.MeshPhysicalMaterial({
      color: 0xff1919,
      roughness: 0.22,
      metalness: 0.65,
      clearcoat: 0.85,
      clearcoatRoughness: 0.12,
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

    // =========================================================================
    // 1. Tapered 2026 Shark-Nose & Survival Cell Monocoque (z = -3.45 -> -0.68)
    // =========================================================================
    const noseStations: FuselageStation[] = [
      { z: -3.45, cx: 0, cy: 0.205, halfW: 0.072, topH: 0.044, botH: 0.032, topExp: 1.9, botExp: 2.1 },
      { z: -3.32, cx: 0, cy: 0.225, halfW: 0.118, topH: 0.068, botH: 0.048, topExp: 2.0, botExp: 2.2 },
      { z: -3.05, cx: 0, cy: 0.268, halfW: 0.158, topH: 0.095, botH: 0.068, topExp: 2.1, botExp: 2.3 },
      { z: -2.68, cx: 0, cy: 0.322, halfW: 0.195, topH: 0.125, botH: 0.095, topExp: 2.2, botExp: 2.4 },
      { z: -2.28, cx: 0, cy: 0.378, halfW: 0.228, topH: 0.155, botH: 0.135, topExp: 2.3, botExp: 2.6 },
      { z: -1.92, cx: 0, cy: 0.412, halfW: 0.252, topH: 0.175, botH: 0.175, topExp: 2.4, botExp: 2.7 },
      { z: -1.52, cx: 0, cy: 0.432, halfW: 0.285, topH: 0.195, botH: 0.215, topExp: 2.45, botExp: 2.8 },
      { z: -1.16, cx: 0, cy: 0.442, halfW: 0.322, topH: 0.212, botH: 0.245, topExp: 2.5, botExp: 2.9 },
      { z: -0.84, cx: 0, cy: 0.444, halfW: 0.345, topH: 0.208, botH: 0.262, topExp: 2.5, botExp: 3.0 },
      { z: -0.68, cx: 0, cy: 0.435, halfW: 0.352, topH: 0.195, botH: 0.265, topExp: 2.5, botExp: 3.0 },
    ];
    const noseMonocoqueGeo = buildFuselageLoft(noseStations, 20, {
      capFront: true,
      capRear: true,
      uvMode: 'top-planar',
      planarHalfW: 0.36,
    });
    // Breakable nose tip (z < -3.05 station) vs fixed survival-cell body, split with identical UVs
    const [noseTipGeo, noseBodyGeo] = splitGeometryByCentroid(noseMonocoqueGeo, (_x, _y, z) => z < -3.05);
    const noseMonocoque = new THREE.Mesh(noseBodyGeo, noseLiveryMat);
    noseMonocoque.castShadow = true;
    noseMonocoque.receiveShadow = true;
    this.chassisTiltGroup.add(noseMonocoque);

    this.noseTipGroup.position.set(0, 0.268, -3.05);
    this.chassisTiltGroup.add(this.noseTipGroup);
    const noseTip = new THREE.Mesh(noseTipGeo, noseLiveryMat);
    noseTip.castShadow = true;
    this.noseTipGroup.attach(noseTip);

    // Jagged exposed carbon crash-structure stub (hidden until the nose cone detaches)
    const stubMat = new THREE.MeshStandardMaterial({
      color: 0x14161b,
      roughness: 0.88,
      metalness: 0.15,
      side: THREE.DoubleSide,
    });
    const jag = (i: number): number => {
      const v = Math.sin(i * 12.9898 + 4.1) * 43758.5453;
      return v - Math.floor(v);
    };
    const stubShape = new THREE.Shape();
    const stubPts = 26;
    for (let i = 0; i < stubPts; i++) {
      const th = (i / stubPts) * Math.PI * 2;
      const r = i % 2 === 0 ? 0.97 : 0.62 + jag(i) * 0.25;
      const px = Math.cos(th) * 0.158 * r;
      const py = Math.sin(th) * (Math.sin(th) >= 0 ? 0.095 : 0.068) * r;
      if (i === 0) stubShape.moveTo(px, py);
      else stubShape.lineTo(px, py);
    }
    stubShape.closePath();
    const stubCap = new THREE.Mesh(new THREE.ShapeGeometry(stubShape), stubMat);
    this.noseStub.add(stubCap);
    const crashCoreGeo = new THREE.CylinderGeometry(0.055, 0.075, 0.09, 9, 1, true);
    crashCoreGeo.rotateX(Math.PI / 2);
    const crashCore = new THREE.Mesh(crashCoreGeo, stubMat);
    crashCore.position.z = -0.04;
    this.noseStub.add(crashCore);
    const shardGeo = new THREE.TetrahedronGeometry(0.03);
    for (let i = 0; i < 9; i++) {
      const th = (i / 9) * Math.PI * 2 + jag(i + 40) * 0.4;
      const shard = new THREE.Mesh(shardGeo, i % 3 === 0 ? noseLiveryMat : stubMat);
      const len = 0.9 + jag(i + 70) * 2.2;
      shard.scale.set(0.7, 0.5, len);
      shard.position.set(
        Math.cos(th) * 0.14,
        Math.sin(th) * (Math.sin(th) >= 0 ? 0.085 : 0.06),
        -0.012 * len
      );
      shard.rotation.set(jag(i + 90) * 0.6, jag(i + 120) * 0.6, th);
      this.noseStub.add(shard);
    }
    this.noseStub.position.set(0, 0.268, -3.05);
    this.noseStub.visible = false;
    this.chassisTiltGroup.add(this.noseStub);

    // Sleek carbon nose pitot sensor mast
    const pitotBase = new THREE.Mesh(new THREE.CylinderGeometry(0.005, 0.008, 0.095, 8), glossyCarbonMat);
    pitotBase.position.set(0, 0.59, -1.56);
    pitotBase.rotation.x = 0.25;
    const pitotProbe = new THREE.Mesh(new THREE.CylinderGeometry(0.003, 0.004, 0.12, 8), accentGoldMat);
    pitotProbe.rotation.x = Math.PI / 2;
    pitotProbe.position.set(0, 0.635, -1.61);
    this.chassisTiltGroup.add(pitotBase, pitotProbe);

    // 2026 nose-tip pitot tube: carbon fairing + forward total-pressure probe with machined tip
    const noseFairing = new THREE.Mesh(new THREE.CylinderGeometry(0.009, 0.022, 0.07, 10), glossyCarbonMat);
    noseFairing.rotation.x = -Math.PI / 2; // narrow (+Y) end points forward (-Z)
    noseFairing.position.set(0, 0.207, -3.49);
    const noseProbe = new THREE.Mesh(new THREE.CylinderGeometry(0.0032, 0.0036, 0.16, 8), titaniumMat);
    noseProbe.rotation.x = -Math.PI / 2;
    noseProbe.position.set(0, 0.207, -3.605);
    const noseProbeTip = new THREE.Mesh(new THREE.CylinderGeometry(0.0022, 0.0048, 0.014, 8), accentGoldMat);
    noseProbeTip.rotation.x = -Math.PI / 2;
    noseProbeTip.position.set(0, 0.207, -3.69);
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
    this.chassisTiltGroup.add(laserMast, laserHousing, laserLens);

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
        { z: 0.22, cx: side * 0.265, cy: 0.54, halfW: 0.072, topH: 0.24, botH: 0.25, topExp: 2.2, botExp: 2.4 },
      ];
      const coamGeo = buildFuselageLoft(coamStations, 12, { capFront: true, capRear: true });
      const coamMesh = new THREE.Mesh(coamGeo, liveryRedMat);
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
        new THREE.Mesh(new THREE.TubeGeometry(pipingCurve, 10, 0.0045, 4, false), liveryRedMat)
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
    const dashAccent = new THREE.Mesh(new THREE.TubeGeometry(dashCurve, 22, 0.0045, 4, false), accentGoldMat);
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
    const tcamLens = new THREE.Mesh(
      new THREE.CircleGeometry(0.019, 14),
      new THREE.MeshPhysicalMaterial({
        color: 0x14243d,
        roughness: 0.04,
        metalness: 0.9,
        clearcoat: 1.0,
        clearcoatRoughness: 0.02,
        iridescence: 0.6,
      })
    );
    tcamLens.rotation.y = Math.PI; // faces forward (-Z)
    tcamLens.position.set(0, 1.17, 0.3265);
    this.chassisTiltGroup.add(tcamPod, tcamPylon, tcamBezel, tcamLens);

    // Tapered Engine Cover & Roll-Hoop Spine (z = +0.06 -> +1.95)
    // Kept cleanly below y = 1.16 at z = 0.28 so T-Cam at (0, 1.46, 0.28) has crystal-clear clearance!
    const engineCoverStations: FuselageStation[] = [
      { z: 0.06, cx: 0, cy: 0.62, halfW: 0.315, topH: 0.34, botH: 0.42, topExp: 2.1, botExp: 2.6 },
      { z: 0.22, cx: 0, cy: 0.65, halfW: 0.305, topH: 0.46, botH: 0.45, topExp: 1.85, botExp: 2.6 },
      { z: 0.48, cx: 0, cy: 0.62, halfW: 0.285, topH: 0.44, botH: 0.43, topExp: 1.75, botExp: 2.6 },
      { z: 0.85, cx: 0, cy: 0.56, halfW: 0.245, topH: 0.38, botH: 0.37, topExp: 1.65, botExp: 2.5 },
      { z: 1.24, cx: 0, cy: 0.50, halfW: 0.195, topH: 0.30, botH: 0.31, topExp: 1.6, botExp: 2.4 },
      { z: 1.60, cx: 0, cy: 0.44, halfW: 0.135, topH: 0.21, botH: 0.23, topExp: 1.65, botExp: 2.2 },
      { z: 1.86, cx: 0, cy: 0.41, halfW: 0.092, topH: 0.135, botH: 0.16, topExp: 1.8, botExp: 2.1 },
      { z: 1.95, cx: 0, cy: 0.40, halfW: 0.072, topH: 0.095, botH: 0.12, topExp: 2.0, botExp: 2.0 },
    ];
    const engineCoverGeo = buildFuselageLoft(engineCoverStations, 18, {
      capFront: true,
      capRear: true,
      uvMode: 'cylindrical',
    });
    const engineCover = new THREE.Mesh(engineCoverGeo, liveryRedMat);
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

    // Recessed dark carbon airbox intake aperture + central roll-hoop splitter vane
    const airboxHoleGeo = new THREE.CircleGeometry(0.112, 16);
    airboxHoleGeo.scale(1.06, 0.88, 1);
    const airboxHole = new THREE.Mesh(airboxHoleGeo, darkIntakeMat);
    airboxHole.position.set(0, 1.01, 0.082);
    airboxHole.rotation.y = Math.PI;
    const airboxSplitter = buildTeardropStrut(
      new THREE.Vector3(0, 0.93, 0.09),
      new THREE.Vector3(0, 1.11, 0.09),
      0.04,
      0.014,
      glossyCarbonMat
    );
    this.chassisTiltGroup.add(airboxHole, airboxSplitter);

    // Tall Sculpted Dorsal Shark-Fin (z = 0.46 -> 1.84, safely behind T-Cam at z = 0.28!)
    const finShape = new THREE.Shape();
    finShape.moveTo(0.46, 1.06);
    finShape.quadraticCurveTo(0.82, 1.08, 1.38, 1.00);
    finShape.lineTo(1.80, 0.89);
    finShape.lineTo(1.82, 0.56);
    finShape.quadraticCurveTo(1.15, 0.68, 0.46, 0.86);
    finShape.closePath();

    const finGeo = new THREE.ExtrudeGeometry(finShape, {
      depth: 0.022,
      curveSegments: 6,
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
    const dorsalFin = new THREE.Mesh(finGeo, liveryRedMat);
    dorsalFin.castShadow = true;
    this.chassisTiltGroup.add(dorsalFin);

    // High-res livery decals clipped exactly to the fin silhouette (ShapeGeometry of the same outline).
    // Built facing -X; the +X decal is mirrored at object level (three.js flips winding for det < 0).
    const finDecalGeo = new THREE.ShapeGeometry(finShape, 6);
    finDecalGeo.rotateY(-Math.PI / 2);
    const finDecalL = new THREE.Mesh(finDecalGeo, sharkFinMatL);
    finDecalL.position.x = -0.0185;
    const finDecalR = new THREE.Mesh(finDecalGeo, sharkFinMatR);
    finDecalR.position.x = 0.0185;
    finDecalR.scale.x = -1;
    this.chassisTiltGroup.add(finDecalR, finDecalL);

    // Rear FIA Crash Structure & Illuminated Red Rain / ERS-Harvest LED Light (z = 1.98)
    this.rainLightMat = new THREE.MeshStandardMaterial({
      color: 0xff1e1e,
      emissive: 0xff1100,
      emissiveIntensity: 1.2,
      roughness: 0.2,
    });
    const rainLight = new THREE.Mesh(new THREE.CapsuleGeometry(0.018, 0.06, 4, 8), this.rainLightMat);
    rainLight.position.set(0, 0.39, 1.98);
    this.rainGlow = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: glowTex,
        color: 0xff2a1a,
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
    );
    this.rainGlow.scale.setScalar(0.26);
    this.rainGlow.position.set(0, 0.39, 2.01);
    this.rainGlow.visible = false;
    this.chassisTiltGroup.add(rainLight, this.rainGlow);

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
      { z: -1.06, inboardX: 0.34, outboardX: 0.72, botY: 0.35, midY: 0.45, topY: 0.555, undercutIn: 0.58, topGully: 0.0 },
      { z: -0.96, inboardX: 0.33, outboardX: 0.76, botY: 0.25, midY: 0.41, topY: 0.565, undercutIn: 0.72, topGully: 0.012 },
      { z: -0.74, inboardX: 0.32, outboardX: 0.785, botY: 0.20, midY: 0.38, topY: 0.562, undercutIn: 0.78, topGully: 0.028 },
      { z: -0.46, inboardX: 0.31, outboardX: 0.785, botY: 0.18, midY: 0.36, topY: 0.548, undercutIn: 0.75, topGully: 0.042 },
      { z: -0.14, inboardX: 0.30, outboardX: 0.765, botY: 0.17, midY: 0.34, topY: 0.522, undercutIn: 0.64, topGully: 0.052 },
      { z: 0.18, inboardX: 0.28, outboardX: 0.72, botY: 0.165, midY: 0.32, topY: 0.482, undercutIn: 0.48, topGully: 0.055 },
      { z: 0.52, inboardX: 0.24, outboardX: 0.635, botY: 0.165, midY: 0.295, topY: 0.432, undercutIn: 0.32, topGully: 0.044 },
      { z: 0.84, inboardX: 0.19, outboardX: 0.505, botY: 0.17, midY: 0.275, topY: 0.375, undercutIn: 0.18, topGully: 0.028 },
      { z: 1.15, inboardX: 0.15, outboardX: 0.365, botY: 0.18, midY: 0.265, topY: 0.335, undercutIn: 0.08, topGully: 0.012 },
      { z: 1.48, inboardX: 0.11, outboardX: 0.245, botY: 0.20, midY: 0.27, topY: 0.315, undercutIn: 0.0, topGully: 0.0 },
    ];

    for (const side of [-1, 1] as const) {
      const sidepodGeo = buildSidepodLoft(side, sidepodStations, 18);
      const sidepodMesh = new THREE.Mesh(sidepodGeo, sidepodLiveryMat);
      sidepodMesh.castShadow = true;
      sidepodMesh.receiveShadow = true;
      this.chassisTiltGroup.add(sidepodMesh);

      // P-Shaped Recessed Carbon Radiator Inlet Mouth + Overhanging Upper Shark Lip
      const pInletShape = new THREE.Shape();
      // Local P-shape: narrow vertical inboard stem + wide upper horizontal mail-slot
      pInletShape.moveTo(0.0, -0.095);
      pInletShape.lineTo(0.09, -0.095);
      pInletShape.quadraticCurveTo(0.115, -0.015, 0.315, -0.01);
      pInletShape.quadraticCurveTo(0.36, 0.025, 0.345, 0.082);
      pInletShape.quadraticCurveTo(0.18, 0.098, 0.0, 0.088);
      pInletShape.closePath();

      const pInletGeo = new THREE.ExtrudeGeometry(pInletShape, {
        depth: 0.05,
        curveSegments: 6,
        bevelEnabled: false,
      });
      if (side === -1) {
        pInletGeo.scale(-1, 1, 1);
      }
      const pInletMat = darkIntakeMat.clone();
      pInletMat.side = THREE.DoubleSide;
      const pInlet = new THREE.Mesh(pInletGeo, pInletMat);
      pInlet.position.set(side * 0.355, 0.448, -1.074);
      this.chassisTiltGroup.add(pInlet);

      // Sculpted overhanging white/gold upper intake shark-lip
      const lipCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(side * 0.34, 0.545, -1.08),
        new THREE.Vector3(side * 0.55, 0.562, -1.125),
        new THREE.Vector3(side * 0.735, 0.525, -1.045),
      ]);
      const intakeLip = new THREE.Mesh(new THREE.TubeGeometry(lipCurve, 10, 0.016, 6, false), accentWhiteMat);
      this.chassisTiltGroup.add(intakeLip);

      // Sleek gold livery pinstripe flowing along outer sidepod shoulder into Coke-bottle tail
      const stripeCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(side * 0.74, 0.515, -0.94),
        new THREE.Vector3(side * 0.788, 0.495, -0.45),
        new THREE.Vector3(side * 0.728, 0.435, 0.16),
        new THREE.Vector3(side * 0.548, 0.355, 0.78),
        new THREE.Vector3(side * 0.27, 0.305, 1.38),
      ]);
      const sideStripe = new THREE.Mesh(new THREE.TubeGeometry(stripeCurve, 16, 0.0085, 4, false), accentGoldMat);
      this.chassisTiltGroup.add(sideStripe);

      // Exposed carbon cooling louver gill strip flush along upper sidepod shoulder
      const louverCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(side * 0.46, 0.552, -0.48),
        new THREE.Vector3(side * 0.43, 0.514, 0.08),
        new THREE.Vector3(side * 0.34, 0.442, 0.62),
      ]);
      const louverStrip = new THREE.Mesh(new THREE.TubeGeometry(louverCurve, 10, 0.011, 5, false), glossyCarbonMat);
      this.chassisTiltGroup.add(louverStrip);

      // Sculpted Aerodynamic Wing Mirrors (teardrop carbon stalk + curved teardrop pod)
      const mirrorStalk = buildTeardropStrut(
        new THREE.Vector3(side * 0.36, 0.615, -0.78),
        new THREE.Vector3(side * 0.635, 0.662, -0.82),
        0.042,
        0.012,
        glossyCarbonMat
      );
      const mirrorPodGeo = new THREE.SphereGeometry(0.056, 14, 10);
      mirrorPodGeo.scale(1.85, 0.62, 1.32);
      const mirrorPod = new THREE.Mesh(mirrorPodGeo, liveryRedMat);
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
    // 4. Sculpted Carbon Floor, Venturi Edge Wings & Multi-Channel Diffuser
    // =========================================================================
    const floorShape = new THREE.Shape();
    floorShape.moveTo(0, -1.62); // Front T-tray bib tip
    floorShape.lineTo(0.24, -1.52);
    floorShape.quadraticCurveTo(0.45, -1.32, 0.78, -1.16);
    floorShape.lineTo(0.81, 0.88);
    floorShape.quadraticCurveTo(0.78, 1.06, 0.58, 1.14); // Rear tire cutout taper
    floorShape.lineTo(0.55, 1.94);
    floorShape.lineTo(-0.55, 1.94);
    floorShape.lineTo(-0.58, 1.14);
    floorShape.quadraticCurveTo(-0.78, 1.06, -0.81, 0.88);
    floorShape.lineTo(-0.78, -1.16);
    floorShape.quadraticCurveTo(-0.45, -1.32, -0.24, -1.52);
    floorShape.closePath();

    const floorGeo = new THREE.ExtrudeGeometry(floorShape, {
      depth: 0.036,
      curveSegments: 6,
      bevelEnabled: true,
      bevelThickness: 0.008,
      bevelSize: 0.01,
      bevelSegments: 1,
    });
    floorGeo.rotateX(Math.PI / 2);
    floorGeo.computeVertexNormals();
    const carbonFloor = new THREE.Mesh(floorGeo, carbonMat);
    carbonFloor.position.set(0, 0.115, 0);
    carbonFloor.castShadow = true;
    carbonFloor.receiveShadow = true;
    this.chassisTiltGroup.add(carbonFloor);

    // Curved Floor-Edge Wings, Venturi Inlet Fences & Gold Edge Pinstripe
    for (const side of [-1, 1] as const) {
      const edgeCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(side * 0.79, 0.142, -1.08),
        new THREE.Vector3(side * 0.828, 0.132, -0.35),
        new THREE.Vector3(side * 0.824, 0.145, 0.42),
        new THREE.Vector3(side * 0.77, 0.158, 0.94),
      ]);
      const edgeWing = new THREE.Mesh(new THREE.TubeGeometry(edgeCurve, 16, 0.022, 6, false), glossyCarbonMat);
      this.chassisTiltGroup.add(edgeWing);

      const edgeGold = new THREE.Mesh(new THREE.TubeGeometry(edgeCurve, 14, 0.007, 4, false), accentGoldMat);
      edgeGold.position.y = 0.022;
      this.chassisTiltGroup.add(edgeGold);

      // Curved Venturi inlet fence strakes ahead of sidepods
      const fenceShape = new THREE.Shape();
      fenceShape.moveTo(0, 0);
      fenceShape.quadraticCurveTo(0.14, 0.16, 0.36, 0.19);
      fenceShape.lineTo(0.42, 0.0);
      fenceShape.closePath();
      const fenceGeo = new THREE.ExtrudeGeometry(fenceShape, { depth: 0.012, curveSegments: 5, bevelEnabled: false });
      fenceGeo.rotateY(-Math.PI / 2);
      const fence = new THREE.Mesh(fenceGeo, glossyCarbonMat);
      fence.position.set(side * 0.62, 0.105, -1.24);
      fence.rotation.y = side * 0.16;
      this.chassisTiltGroup.add(fence);
    }

    // Multi-Channel Upward-Ramping Rear Diffuser (z = 1.42 -> 1.98)
    const diffuserRamp = new THREE.Mesh(
      buildWingElementGeometry({
        halfSpan: 0.52,
        spanSegments: 10,
        chordCenter: 0.58,
        chordTip: 0.50,
        thickness: 0.06,
        camber: 0.04,
        aoaCenter: 0.28,
        aoaTip: 0.22,
        yCenter: 0.165,
        yArch: -0.02,
        zCenter: 1.72,
        zSweep: -0.04,
      }),
      carbonMat
    );
    this.chassisTiltGroup.add(diffuserRamp);

    for (const dx of [-0.42, -0.18, 0.18, 0.42]) {
      const strakeShape = new THREE.Shape();
      strakeShape.moveTo(0, 0);
      strakeShape.lineTo(0.46, 0.14);
      strakeShape.lineTo(0.46, 0.0);
      strakeShape.closePath();
      const strakeGeo = new THREE.ExtrudeGeometry(strakeShape, { depth: 0.01, bevelEnabled: false });
      strakeGeo.rotateY(-Math.PI / 2);
      const strake = new THREE.Mesh(strakeGeo, glossyCarbonMat);
      strake.position.set(dx, 0.095, 1.52);
      this.chassisTiltGroup.add(strake);
    }

    // =========================================================================
    // 5. 2026 Active-Aero Multi-Element Front Wing (Curved Airfoils & Endplates)
    // =========================================================================
    const fwMainGeo = buildWingElementGeometry({
      halfSpan: 0.94,
      spanSegments: 20,
      chordCenter: 0.30,
      chordTip: 0.21,
      thickness: 0.11,
      camber: 0.055,
      aoaCenter: 0.08,
      aoaTip: 0.04,
      yCenter: 0.108,
      yArch: 0.048,
      yMidDip: 0.012,
      zCenter: -3.46,
      zSweep: 0.18,
    });
    // Left/right wing halves hinge at their inboard roots so each side can bend or break off on its own
    this.frontWingLeftGroup.position.set(-0.1, 0.13 - 0.268, -3.4 + 3.05);
    this.frontWingRightGroup.position.set(0.1, 0.13 - 0.268, -3.4 + 3.05);
    this.noseTipGroup.add(this.frontWingLeftGroup, this.frontWingRightGroup);
    const sideGroup = (side: -1 | 1): THREE.Group => (side === -1 ? this.frontWingLeftGroup : this.frontWingRightGroup);
    const addWingHalves = (geo: THREE.BufferGeometry, mat: THREE.Material): void => {
      const [leftGeo, rightGeo] = splitGeometryByCentroid(geo, (x) => x < 0);
      for (const [g, side] of [[leftGeo, -1], [rightGeo, 1]] as const) {
        const half = new THREE.Mesh(g, mat);
        half.castShadow = true;
        sideGroup(side).attach(half);
      }
    };
    addWingHalves(fwMainGeo, glossyCarbonMat);

    const fwFlap1Geo = buildWingElementGeometry({
      halfSpan: 0.92,
      spanSegments: 20,
      chordCenter: 0.20,
      chordTip: 0.16,
      thickness: 0.095,
      camber: 0.075,
      aoaCenter: 0.24,
      aoaTip: 0.16,
      yCenter: 0.162,
      yArch: 0.056,
      yMidDip: 0.008,
      zCenter: -3.27,
      zSweep: 0.16,
    });
    addWingHalves(fwFlap1Geo, liveryRedMat);

    const fwFlap2Geo = buildWingElementGeometry({
      halfSpan: 0.90,
      spanSegments: 20,
      chordCenter: 0.15,
      chordTip: 0.13,
      thickness: 0.085,
      camber: 0.085,
      aoaCenter: 0.36,
      aoaTip: 0.22,
      yCenter: 0.218,
      yArch: 0.052,
      yMidDip: 0.005,
      zCenter: -3.14,
      zSweep: 0.14,
    });
    addWingHalves(fwFlap2Geo, accentWhiteMat);

    // Twin sleek curved nose-to-mainplane mounting pylons + curved endplates + footplates
    for (const side of [-1, 1] as const) {
      const pylon = buildTeardropStrut(
        new THREE.Vector3(side * 0.068, 0.20, -3.38),
        new THREE.Vector3(side * 0.095, 0.115, -3.43),
        0.13,
        0.016,
        glossyCarbonMat
      );
      this.noseTipGroup.attach(pylon);

      // Slot-gap separator brackets
      for (const sx of [0.34, 0.66]) {
        const sep = buildTeardropStrut(
          new THREE.Vector3(side * sx, 0.13, -3.36 + sx * 0.14),
          new THREE.Vector3(side * sx, 0.24, -3.16 + sx * 0.14),
          0.035,
          0.008,
          accentGoldMat
        );
        sideGroup(side).attach(sep);
      }

      // Sculpted Curved Front Wing Endplate (2026 swept S-curve silhouette)
      const epShape = new THREE.Shape();
      epShape.moveTo(0.0, 0.0);
      epShape.quadraticCurveTo(0.18, -0.015, 0.44, 0.015);
      epShape.quadraticCurveTo(0.50, 0.14, 0.45, 0.295);
      epShape.quadraticCurveTo(0.24, 0.31, 0.07, 0.19);
      epShape.quadraticCurveTo(-0.02, 0.10, 0.0, 0.0);
      epShape.closePath();

      const epGeo = new THREE.ExtrudeGeometry(epShape, {
        depth: 0.018,
        curveSegments: 6,
        bevelEnabled: true,
        bevelThickness: 0.005,
        bevelSize: 0.005,
        bevelSegments: 1,
      });
      epGeo.translate(0, 0, -0.009);
      epGeo.rotateY(-Math.PI / 2);
      epGeo.computeVertexNormals();
      const endplate = new THREE.Mesh(epGeo, liveryRedMat);
      endplate.position.set(side * 0.945, 0.11, -3.40);
      endplate.rotation.z = side * -0.14; // Modern outward-curled 2026 endplate flair!
      endplate.castShadow = true;
      sideGroup(side).attach(endplate);

      // Curved outer diveplane + footplate lip
      const diveCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(side * 0.96, 0.215, -3.32),
        new THREE.Vector3(side * 1.005, 0.245, -3.16),
        new THREE.Vector3(side * 0.985, 0.275, -3.00),
      ]);
      const diveplane = new THREE.Mesh(new THREE.TubeGeometry(diveCurve, 10, 0.011, 4, false), accentGoldMat);
      sideGroup(side).attach(diveplane);
    }

    // =========================================================================
    // 6. 2026 Rear Wing + Animated DRS Flap + Swan-Neck Pylons + Beam Wing
    // =========================================================================
    const rwMainGeo = buildWingElementGeometry({
      halfSpan: 0.51,
      spanSegments: 16,
      chordCenter: 0.31,
      chordTip: 0.24,
      thickness: 0.105,
      camber: 0.09,
      aoaCenter: 0.16,
      aoaTip: 0.11,
      yCenter: 0.855,
      yArch: 0.032,
      zCenter: 1.80,
      zSweep: 0.03,
    });
    // Whole rear wing assembly pivots at the swan-neck base so impacts can tilt/twist it
    this.rearWingGroup.position.set(0, 0.52, 1.62);
    this.chassisTiltGroup.add(this.rearWingGroup);
    const rwMain = new THREE.Mesh(rwMainGeo, glossyCarbonMat);
    rwMain.castShadow = true;
    this.rearWingGroup.attach(rwMain);

    // Animated Upper DRS Flap hinged cleanly at upper trailing edge (y = 1.01, z = 1.98)
    // Positive X-rotation lifts the leading edge UP & tilts flap flat when DRS opens!
    this.drsFlapPivot.position.set(0, 1.015, 1.975);
    const drsFlapGeo = buildWingElementGeometry({
      halfSpan: 0.505,
      spanSegments: 16,
      chordCenter: 0.20,
      chordTip: 0.185,
      thickness: 0.08,
      camber: 0.065,
      aoaCenter: 0.52, // Steep high-downforce closed angle; DRS_OPEN_ANGLE flattens it
      aoaTip: 0.46,
      yCenter: 0.965,
      yArch: 0.015,
      zCenter: 1.885,
      zSweep: 0.01,
      yPivot: 1.015,
      zPivot: 1.975,
    });
    const drsFlap = new THREE.Mesh(drsFlapGeo, drsFlapMat);
    drsFlap.castShadow = true;
    this.drsFlapPivot.add(drsFlap);

    // Crisp white rear-face branding strip along DRS flap trailing edge
    const drsTrim = new THREE.Mesh(
      buildWingElementGeometry({
        halfSpan: 0.46,
        spanSegments: 10,
        chordCenter: 0.04,
        chordTip: 0.038,
        thickness: 0.18,
        camber: 0.02,
        aoaCenter: 0.52,
        aoaTip: 0.46,
        yCenter: 1.005,
        yArch: 0.012,
        zCenter: 1.96,
        zSweep: 0.005,
        yPivot: 1.015,
        zPivot: 1.975,
      }),
      accentWhiteMat
    );
    this.drsFlapPivot.add(drsTrim);
    this.rearWingGroup.attach(this.drsFlapPivot);

    // Central Carbon DRS Actuator Pod on rear wing spine
    const actuatorGeo = new THREE.CapsuleGeometry(0.022, 0.14, 6, 10);
    actuatorGeo.rotateX(Math.PI / 2 - 0.18);
    const actuator = new THREE.Mesh(actuatorGeo, glossyCarbonMat);
    actuator.position.set(0, 0.955, 1.78);
    this.rearWingGroup.attach(actuator);

    // Twin Curved Swan-Neck Rear Wing Pylons & Sculpted Curved Rear Endplates
    for (const side of [-1, 1] as const) {
      const swanCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(side * 0.055, 0.52, 1.60),
        new THREE.Vector3(side * 0.068, 0.78, 1.66),
        new THREE.Vector3(side * 0.072, 0.935, 1.71),
        new THREE.Vector3(side * 0.072, 0.895, 1.79),
      ]);
      const cleanSwan = new THREE.Mesh(new THREE.TubeGeometry(swanCurve, 16, 0.014, 8, false), glossyCarbonMat);
      cleanSwan.castShadow = true;
      this.rearWingGroup.attach(cleanSwan);

      // Sculpted Curved 2026 Rear Wing Endplate (rounded upper cutout + tapered lower diffuser junction)
      const repShape = new THREE.Shape();
      repShape.moveTo(0.06, 0.0);
      repShape.lineTo(0.36, 0.02);
      repShape.quadraticCurveTo(0.42, 0.30, 0.42, 0.68);
      repShape.quadraticCurveTo(0.40, 0.74, 0.30, 0.74);
      repShape.lineTo(0.05, 0.70);
      repShape.quadraticCurveTo(-0.02, 0.52, 0.02, 0.24);
      repShape.closePath();

      const repGeo = new THREE.ExtrudeGeometry(repShape, {
        depth: 0.018,
        curveSegments: 6,
        bevelEnabled: true,
        bevelThickness: 0.005,
        bevelSize: 0.005,
        bevelSegments: 1,
      });
      repGeo.translate(0, 0, -0.009);
      repGeo.rotateY(-Math.PI / 2);
      repGeo.computeVertexNormals();
      const rearEndplate = new THREE.Mesh(repGeo, side === -1 ? rearEndplateMatL : rearEndplateMatR);
      rearEndplate.position.set(side * 0.515, 0.32, 1.60);
      rearEndplate.castShadow = true;
      this.rearWingGroup.attach(rearEndplate);

      // 2026 endplate trailing-edge LED strip (blinks with the central rain/harvest light)
      const endplateLed = new THREE.Mesh(new THREE.CapsuleGeometry(0.006, 0.17, 2, 6), this.rainLightMat);
      endplateLed.position.set(side * 0.515, 0.88, 2.025);
      this.rearWingGroup.attach(endplateLed);
    }

    // Lower Cambered Carbon Beam Wing (between rear tires above diffuser)
    const beamWing1 = new THREE.Mesh(
      buildWingElementGeometry({
        halfSpan: 0.48,
        spanSegments: 12,
        chordCenter: 0.20,
        chordTip: 0.16,
        thickness: 0.09,
        camber: 0.075,
        aoaCenter: 0.28,
        aoaTip: 0.22,
        yCenter: 0.37,
        yArch: 0.015,
        zCenter: 1.78,
        zSweep: 0.02,
      }),
      glossyCarbonMat
    );
    const beamWing2 = new THREE.Mesh(
      buildWingElementGeometry({
        halfSpan: 0.48,
        spanSegments: 12,
        chordCenter: 0.15,
        chordTip: 0.12,
        thickness: 0.085,
        camber: 0.08,
        aoaCenter: 0.40,
        aoaTip: 0.34,
        yCenter: 0.445,
        yArch: 0.018,
        zCenter: 1.91,
        zSweep: 0.01,
      }),
      glossyCarbonMat
    );
    this.chassisTiltGroup.add(beamWing1, beamWing2);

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
      liveryRedMat
    );
    this.haloGroup.add(haloStripe);
    this.chassisTiltGroup.add(this.haloGroup);

    // =========================================================================
    // 8. Authentic Driver: Sculpted F1 Helmet (T-Cam only), HANS, Shoulders & Arms
    // =========================================================================
    const suitMat = new THREE.MeshStandardMaterial({
      color: 0xb80b15,
      roughness: 0.78,
      metalness: 0.05,
    });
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
      const strap = new THREE.Mesh(new THREE.TubeGeometry(strapCurve, 8, 0.016, 4, false), accentGoldMat);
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
      const lapBelt = new THREE.Mesh(new THREE.TubeGeometry(lapCurve, 8, 0.014, 4, false), accentGoldMat);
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
    const buckleDial = new THREE.Mesh(buckleDialGeo, accentGoldMat);
    buckleDial.position.set(0, 0.497, -0.315);
    buckleDial.rotation.x = -0.25;
    const crotchCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0, 0.39, -0.27),
      new THREE.Vector3(0, 0.44, -0.3),
      new THREE.Vector3(0, 0.48, -0.305),
    ]);
    const crotchStrap = new THREE.Mesh(new THREE.TubeGeometry(crotchCurve, 6, 0.013, 4, false), accentGoldMat);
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
    const helmetShell = new THREE.Mesh(new THREE.SphereGeometry(0.146, 24, 18), helmetMat);
    helmetShell.scale.set(0.95, 1.0, 1.14);
    helmetShell.castShadow = true;

    // Lower sculpted chin bar contour
    const chinGeo = new THREE.SphereGeometry(0.118, 16, 12);
    chinGeo.scale(0.92, 0.68, 1.18);
    const chinBar = new THREE.Mesh(chinGeo, liveryRedMat);
    chinBar.position.set(0, -0.052, -0.042);

    // Rear helmet aero spoiler gurney
    const spoilerCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(-0.085, 0.075, 0.125),
      new THREE.Vector3(0, 0.095, 0.158),
      new THREE.Vector3(0.085, 0.075, 0.125),
    ]);
    const helmetSpoiler = new THREE.Mesh(
      new THREE.TubeGeometry(spoilerCurve, 12, 0.012, 6, false),
      accentWhiteMat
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
    const visor = new THREE.Mesh(
      new THREE.SphereGeometry(0.149, 20, 12, -Math.PI * 0.36, Math.PI * 0.72, Math.PI * 0.33, Math.PI * 0.25),
      visorMat
    );
    visor.rotation.y = Math.PI;
    visor.scale.set(0.965, 1.0, 1.15);

    // Crisp additive sky-reflection band + specular streak riding just above the visor
    const visorReflection = new THREE.Mesh(
      new THREE.SphereGeometry(0.1497, 20, 6, -Math.PI * 0.36, Math.PI * 0.72, Math.PI * 0.33, Math.PI * 0.25),
      new THREE.MeshBasicMaterial({
        map: createVisorReflectionTexture(),
        transparent: true,
        opacity: 0.7,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
    );
    visorReflection.rotation.y = Math.PI;
    visorReflection.scale.set(0.965, 1.0, 1.15);

    // Zylon top visor strip
    const zylonStrip = new THREE.Mesh(
      new THREE.SphereGeometry(0.1505, 18, 6, -Math.PI * 0.34, Math.PI * 0.68, Math.PI * 0.28, Math.PI * 0.06),
      liveryRedMat
    );
    zylonStrip.rotation.y = Math.PI;
    zylonStrip.scale.set(0.968, 1.0, 1.152);

    this.helmetGroup.add(helmetShell, chinBar, helmetSpoiler, visor, visorReflection, zylonStrip);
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
    // 9. Rounded-Shoulder 18" Pirelli Slicks (LatheGeometry), Brakes & Suspension
    // =========================================================================
    const treadTex = createTireTreadTexture();
    const sidewallTex = this.getSidewallTexture(this.sidewallCompound);
    const tireTreadMat = new THREE.MeshStandardMaterial({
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
      transparent: true,
      bumpMap: sidewallTex, // moulded ribs & raised PIRELLI / P ZERO lettering
      bumpScale: 0.08,
    }));
    const wheelCoverMat = new THREE.MeshPhysicalMaterial({
      map: carbonTex,
      color: 0x1a1e28,
      roughness: 0.28,
      metalness: 0.45,
      clearcoat: 0.65,
      clearcoatRoughness: 0.18,
    });
    const leftNutMat = (this.wheelNutMat = new THREE.MeshStandardMaterial({
      color: 0xe61018,
      roughness: 0.25,
      metalness: 0.8,
    }));
    const rightNutMat = new THREE.MeshStandardMaterial({ color: 0x1278e8, roughness: 0.25, metalness: 0.8 });

    const frontTireCarcassGeo = buildRoundedTireCarcassGeometry(0.36, 0.34);
    const rearTireCarcassGeo = buildRoundedTireCarcassGeometry(0.36, 0.42);
    const wheelFaceGeo = buildSpokedWheelFaceGeometry(0.228);
    // Double-sided: the barrel's inner wall is visible between the spokes
    const barrelMat = darkIntakeMat.clone();
    barrelMat.side = THREE.DoubleSide;
    const brakeRotorGeo = buildBrakeRotorGeometry(0.08, BRAKE_DISC_RADIUS, 0.032);
    const sidewallDiscGeo = new THREE.RingGeometry(0.215, 0.338, 40);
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
      const width = isFront ? 0.34 : 0.42;
      const hw = width * 0.5;

      // 1. Rounded-shoulder LatheGeometry tire carcass
      const carcass = new THREE.Mesh(isFront ? frontTireCarcassGeo : rearTireCarcassGeo, tireTreadMat);
      carcass.castShadow = true;
      carcass.receiveShadow = true;
      targetGroup.add(carcass);

      // 2. Crisp Pirelli compound-coloured / P ZERO sidewall decals (outboard & inboard)
      const sideOuter = new THREE.Mesh(sidewallDiscGeo, tireSidewallMat);
      sideOuter.position.x = side * (hw * 0.995);
      sideOuter.rotation.y = side === 1 ? Math.PI / 2 : -Math.PI / 2;
      targetGroup.add(sideOuter);

      const sideInner = new THREE.Mesh(sidewallDiscGeo, tireSidewallMat);
      sideInner.position.x = -side * (hw * 0.995);
      sideInner.rotation.y = side === 1 ? -Math.PI / 2 : Math.PI / 2;
      targetGroup.add(sideInner);

      // 3. Open-spoke 18" wheel face + radial aero ribs + anodized center-lock hub nut
      const cover = new THREE.Mesh(wheelFaceGeo, wheelCoverMat);
      cover.position.x = side * (hw * 0.88);
      if (side === -1) cover.rotation.y = Math.PI;
      targetGroup.add(cover);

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
      targetGroup.add(innerRim);
    };

    const buildBrakeAndUpright = (side: 1 | -1, isFront: boolean, parent: THREE.Group): void => {
      const innerOffset = -side * (isFront ? 0.145 : 0.185);
      const outerOffset = side * (isFront ? 0.075 : 0.115);

      // Glowing carbon-ceramic rotors on a common bell. The wheel is too deep for one disc to be seen from
      // both sides, so one ring faces inboard (T-Cam / Chase) and one sits behind the spokes (TV / Nose).
      // Everything here hangs off the upright: it steers with the wheel but never spins with it.
      const glowMat = isFront ? this.brakeGlowMatFront : this.brakeGlowMatRear;
      for (const x of [innerOffset, outerOffset]) {
        const rotor = new THREE.Mesh(brakeRotorGeo, glowMat);
        rotor.position.x = x;
        parent.add(rotor);
      }
      const bellGeo = new THREE.CylinderGeometry(0.081, 0.081, Math.abs(outerOffset - innerOffset) + 0.02, 24);
      bellGeo.rotateZ(Math.PI / 2);
      const bell = new THREE.Mesh(bellGeo, barrelMat);
      bell.position.x = (innerOffset + outerOffset) / 2;
      parent.add(bell);

      // Bright red Brembo-style 6-piston brake caliper (low-mounted for low CG like real F1!)
      const caliperCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(innerOffset, -0.145, -0.075),
        new THREE.Vector3(innerOffset, -0.172, 0.0),
        new THREE.Vector3(innerOffset, -0.145, 0.075),
      ]);
      const caliperGeo = new THREE.TubeGeometry(caliperCurve, 8, 0.034, 8, false);
      const caliper = new THREE.Mesh(caliperGeo, caliperRedMat);
      const outerCaliper = new THREE.Mesh(caliperGeo, caliperRedMat);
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
            new THREE.Vector3(-side * 0.165, -0.025, 0.08),
            0.028,
            0.014,
            titaniumMat
          )
        );
      }

      // Forward-facing carbon brake-cooling inlet duct with recessed dark mouth
      const ductX = -side * (isFront ? 0.215 : 0.25);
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

      // 2026 Over-Wheel Wake Deflector (curved aero brow tightly hugging front tire shoulder)
      if (isFront) {
        const browCurve = new THREE.CatmullRomCurve3([
          new THREE.Vector3(-side * 0.205, 0.04, -0.26),
          new THREE.Vector3(-side * 0.215, 0.29, -0.21),
          new THREE.Vector3(-side * 0.205, 0.395, -0.03),
          new THREE.Vector3(-side * 0.195, 0.375, 0.16),
        ]);
        const browGeo = new THREE.TubeGeometry(browCurve, 14, 0.024, 6, false);
        const brow = new THREE.Mesh(browGeo, glossyCarbonMat);
        brow.castShadow = true;
        parent.add(brow);

        // Subtle gold pinstripe along upper lip of wake deflector
        const browAccent = new THREE.Mesh(
          new THREE.TubeGeometry(browCurve, 12, 0.006, 4, false),
          accentGoldMat
        );
        browAccent.position.set(-side * 0.015, 0.015, 0);
        parent.add(browAccent);
      }
    };

    const buildFrontCorner = (side: 1 | -1, pivot: THREE.Group, tireGroup: THREE.Group) => {
      pivot.position.set(side * 0.86, 0.36, -2.04);
      pivot.add(tireGroup);
      buildWheelAssembly(side, true, tireGroup);
      buildBrakeAndUpright(side, true, pivot);
      this.chassisTiltGroup.add(pivot);

      // Streamlined Teardrop-Section Carbon Double-Wishbone Suspension + Pushrod + Steering Arm
      const outX = side * 0.695;
      const inX = side * 0.20;
      const struts = [
        // Upper wishbone A-arm (front & rear legs)
        buildTeardropStrut(
          new THREE.Vector3(inX, 0.495, -2.26),
          new THREE.Vector3(outX, 0.475, -2.03),
          0.068,
          0.020,
          glossyCarbonMat
        ),
        buildTeardropStrut(
          new THREE.Vector3(inX + side * 0.03, 0.485, -1.80),
          new THREE.Vector3(outX, 0.475, -2.03),
          0.068,
          0.020,
          glossyCarbonMat
        ),
        // Lower wishbone A-arm (front & rear legs)
        buildTeardropStrut(
          new THREE.Vector3(inX - side * 0.02, 0.255, -2.22),
          new THREE.Vector3(outX, 0.245, -2.04),
          0.072,
          0.022,
          glossyCarbonMat
        ),
        buildTeardropStrut(
          new THREE.Vector3(inX + side * 0.02, 0.265, -1.84),
          new THREE.Vector3(outX, 0.245, -2.04),
          0.072,
          0.022,
          glossyCarbonMat
        ),
        // Diagonal carbon pushrod
        buildTeardropStrut(
          new THREE.Vector3(inX + side * 0.02, 0.515, -2.05),
          new THREE.Vector3(outX - side * 0.02, 0.275, -2.04),
          0.036,
          0.018,
          glossyCarbonMat
        ),
        // Steering track-rod
        buildTeardropStrut(
          new THREE.Vector3(inX, 0.345, -1.97),
          new THREE.Vector3(outX, 0.335, -1.96),
          0.032,
          0.015,
          glossyCarbonMat
        ),
      ];
      this.chassisTiltGroup.add(...struts);
    };

    buildFrontCorner(-1, this.frontLeftPivot, this.frontLeftTire);
    buildFrontCorner(1, this.frontRightPivot, this.frontRightTire);

    // Wide Rear 18" Pirelli Slicks + Rear Brakes + Rear Teardrop Suspension
    const buildRearCorner = (side: 1 | -1, tireGroup: THREE.Group) => {
      const rearCornerPivot = new THREE.Group();
      rearCornerPivot.position.set(side * 0.84, 0.36, 1.56);
      rearCornerPivot.add(tireGroup);
      buildWheelAssembly(side, false, tireGroup);
      buildBrakeAndUpright(side, false, rearCornerPivot);
      this.chassisTiltGroup.add(rearCornerPivot);

      const outX = side * 0.64;
      const inX = side * 0.16;
      const rearStruts = [
        buildTeardropStrut(
          new THREE.Vector3(inX, 0.455, 1.32),
          new THREE.Vector3(outX, 0.465, 1.55),
          0.068,
          0.020,
          glossyCarbonMat
        ),
        buildTeardropStrut(
          new THREE.Vector3(inX, 0.445, 1.72),
          new THREE.Vector3(outX, 0.465, 1.55),
          0.068,
          0.020,
          glossyCarbonMat
        ),
        buildTeardropStrut(
          new THREE.Vector3(inX, 0.235, 1.38),
          new THREE.Vector3(outX, 0.245, 1.56),
          0.072,
          0.022,
          glossyCarbonMat
        ),
        buildTeardropStrut(
          new THREE.Vector3(inX, 0.245, 1.74),
          new THREE.Vector3(outX, 0.245, 1.56),
          0.072,
          0.022,
          glossyCarbonMat
        ),
        buildTeardropStrut(
          new THREE.Vector3(inX, 0.255, 1.54),
          new THREE.Vector3(outX, 0.455, 1.55),
          0.036,
          0.018,
          glossyCarbonMat
        ),
      ];
      this.chassisTiltGroup.add(...rearStruts);
    };

    buildRearCorner(-1, this.rearLeftTire);
    buildRearCorner(1, this.rearRightTire);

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
      const tipAccent = new THREE.Mesh(paddleTipGeo, accentGoldMat);
      tipAccent.position.set(0.068, 0.109, 0);
      pivot.add(paddle, tipAccent);
      this.wheelPivot.add(pivot);
    }

    // Ergonomic Alcantara-wrapped side grips, sculpted racing gloves & rear carbon shift paddles
    const gripMat = new THREE.MeshStandardMaterial({ color: 0x111318, roughness: 0.94 });
    const gloveMat = (this.gloveMat = new THREE.MeshStandardMaterial({ color: 0xd90b18, roughness: 0.68 }));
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

      // Sculpted Racing Glove wrapping left/right handle (palm + curved wrapped fingers + thumb!)
      const gloveGroup = new THREE.Group();
      gloveGroup.position.set(side * 0.156, -0.008, 0.014);

      const handBack = new THREE.Mesh(new THREE.CapsuleGeometry(0.025, 0.044, 3, 8), gloveMat);
      handBack.scale.set(0.95, 1.0, 0.82);
      handBack.rotation.z = side * 0.12;
      gloveGroup.add(handBack);

      // Curved fingers wrapping around front/back of grip
      const fingers = new THREE.Mesh(new THREE.CapsuleGeometry(0.021, 0.036, 3, 6), glovePalmMat);
      fingers.position.set(-side * 0.014, -0.004, -0.008);
      fingers.rotation.z = side * 0.08;
      gloveGroup.add(fingers);

      // Ergonomic thumb resting inside butterfly thumb cutout
      const thumb = new THREE.Mesh(new THREE.CapsuleGeometry(0.012, 0.026, 3, 6), gloveMat);
      thumb.position.set(-side * 0.026, 0.024, 0.010);
      thumb.rotation.z = side * 0.85;
      thumb.rotation.x = 0.25;
      gloveGroup.add(thumb);

      // Gold glove knuckle accent
      const knuckle = new THREE.Mesh(new THREE.CapsuleGeometry(0.006, 0.028, 2, 5), accentGoldMat);
      knuckle.position.set(side * 0.014, 0.004, 0.014);
      gloveGroup.add(knuckle);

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
    const positionArm = (arm: THREE.Mesh, shoulder: THREE.Vector3, side: 1 | -1) => {
      // Compute rotating glove wrist attachment in chassisTiltGroup local space
      const gripLocalX = side * 0.156;
      const gripLocalY = -0.018;
      const gripLocalZ = 0.022;

      const cosZ = Math.cos(wheelRotZ);
      const sinZ = Math.sin(wheelRotZ);
      const rx = gripLocalX * cosZ - gripLocalY * sinZ;
      const ry = gripLocalX * sinZ + gripLocalY * cosZ;
      const rz = gripLocalZ;

      // Apply wheelPivot pitch (rotation.x = -0.20) + translation (0, 0.632, -0.638)
      const cosX = Math.cos(-0.20);
      const sinX = Math.sin(-0.20);
      this.tmpWrist.set(
        rx,
        0.632 + (ry * cosX - rz * sinX),
        -0.638 + (ry * sinX + rz * cosX)
      );

      this.tmpDir.subVectors(this.tmpWrist, shoulder);
      const dist = this.tmpDir.length();
      if (dist < 0.001) return;

      this.tmpMid.addVectors(shoulder, this.tmpWrist).multiplyScalar(0.5);
      arm.position.copy(this.tmpMid);
      arm.scale.set(1, dist, 1);
      arm.quaternion.setFromUnitVectors(this.armUpAxis, this.tmpDir.multiplyScalar(1 / dist));
    };

    positionArm(this.leftForearm, this.leftShoulderAnchor, -1);
    positionArm(this.rightForearm, this.rightShoulderAnchor, 1);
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

    const kerbY = t.kerbVibration * 0.014;
    this.chassisTiltGroup.position.y = kerbY;
    this.chassisTiltGroup.rotation.x = this.gradePitch + t.pitchVisualRad;
    this.chassisTiltGroup.rotation.z = t.rollVisualRad;

    // Animate all 4 rounded-shoulder Pirelli wheels (steer + real angular spin!). spinAngle is the physics
    // wheel speed integrated at 240 Hz, so spokes and sidewalls match road speed, lockups and wheelspin.
    // (front pivots also carry bent camber/toe or detach from suspension damage)
    this.applyFrontCornerDamage(this.frontLeftPivot, t.damage.suspensionFL, -1, t.wheels[0].steerRad);
    this.applyFrontCornerDamage(this.frontRightPivot, t.damage.suspensionFR, 1, t.wheels[1].steerRad);
    this.frontLeftTire.rotation.x = -t.wheels[0].spinAngle;
    this.frontRightTire.rotation.x = -t.wheels[1].spinAngle;
    this.rearLeftTire.rotation.x = -t.wheels[2].spinAngle;
    this.rearRightTire.rotation.x = -t.wheels[3].spinAngle;

    // Swap all 4 tires' Pirelli sidewall stripes whenever the compound (or wet Inters) changes
    const sidewallKey: SidewallKey = t.weather === 'wet' ? 'inter' : t.tires.compound;
    if (sidewallKey !== this.sidewallCompound) {
      this.sidewallCompound = sidewallKey;
      const tex = this.getSidewallTexture(this.sidewallCompound);
      this.tireSidewallMat.map = tex;
      this.tireSidewallMat.bumpMap = tex;
      this.tireSidewallMat.needsUpdate = true;
    }

    // 2026 rear wing flap: eases open 14 degrees flatter with DRS, snaps shut about 3x faster
    const targetDrs = t.drsActive ? 1 : 0;
    this.drsOpenFrac += (targetDrs - this.drsOpenFrac) * (1 - Math.exp(-dt * (t.drsActive ? 9 : 28)));
    if (Math.abs(targetDrs - this.drsOpenFrac) < 0.002) this.drsOpenFrac = targetDrs;
    this.drsFlapPivot.rotation.x = this.drsOpenFrac * DRS_OPEN_ANGLE;

    this.applyBodyworkDamage(t);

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

    // FIA rain / ERS-harvest LED: sharp ~4.5 Hz strobe while braking or lifting off the throttle
    const harvesting = t.brakeApplied > 0.06 || (t.throttleApplied < 0.12 && t.speedMs > 8);
    const strobeOn = Math.floor(nowMs / 110) % 2 === 0;
    this.rainLightMat.emissiveIntensity = harvesting ? (strobeOn ? 7.5 : 0.05) : 1.2;
    this.rainGlow.visible = harvesting && strobeOn;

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

  /** Repaints the whole car (nose, sidepods, shark fin, rear wing, helmet, gloves, nuts) in a team livery. */
  public setLivery(livery: TeamLivery): void {
    if (livery === this.livery) return;
    this.livery = livery;
    const p = LIVERY_PALETTES[livery];
    const tex = this.getLiveryTextures(livery);
    this.noseLiveryMat.map = tex.nose;
    this.helmetMat.map = tex.helmet;
    const d = this.liveryDecalMats;
    d.finL.map = tex.finL;
    d.finR.map = tex.finR;
    d.sidepod.map = tex.sidepod;
    d.endplateL.map = tex.endplateL;
    d.endplateR.map = tex.endplateR;
    d.drs.map = tex.drs;
    this.liveryBodyMat.color.set(p.base);
    this.liveryAccentMat.color.set(p.accent);
    this.gloveMat.color.set(p.glove);
    this.wheelNutMat.color.set(p.wheelNut);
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

  /** Bent camber/toe + sag on a damaged front corner; the whole wheel assembly detaches at tether failure. */
  private applyFrontCornerDamage(pivot: THREE.Group, dmg: number, side: -1 | 1, steerRad: number): void {
    pivot.visible = dmg < WHEEL_DETACH_THRESHOLD;
    const bend = dmg >= 0.2 ? 0.3 + 0.7 * Math.min(1, (dmg - 0.2) / 0.74) : 0;
    pivot.rotation.y = -steerRad + side * bend * 0.2; // toe-in kink
    pivot.rotation.z = side * bend * 0.3; // negative camber: top of the wheel folds inboard
    pivot.position.y = 0.36 - bend * 0.05;
  }

  /** Front wing halves, nose tip and rear wing driven purely from t.damage (Reset Car => pristine). */
  private applyBodyworkDamage(t: CarTelemetry): void {
    const d = t.damage;
    const noseOff = d.noseCone >= NOSE_DETACH_THRESHOLD;
    this.noseTipGroup.visible = !noseOff;
    this.noseStub.visible = noseOff;
    this.noseTipGroup.rotation.x = noseOff ? 0 : -d.noseCone * 0.08; // cracked nose sags slightly

    // Aero load flexes the front wing tips down as speed builds from 250 to 340 km/h
    const flex = smoothstep(t.speedKmh, 250, 340) * FRONT_WING_FLEX_RAD;
    const bendWing = (g: THREE.Group, dmg: number, side: -1 | 1): void => {
      g.visible = dmg < DETACH_THRESHOLD;
      const bent = dmg >= 0.25 ? 0.35 + 0.65 * Math.min(1, (dmg - 0.25) / 0.5) : 0;
      // pitch twist, tip swept rearward, tip drooping toward the tarmac
      g.rotation.set(bent * 0.2, -side * bent * 0.26, -side * (bent * 0.13 + flex));
    };
    bendWing(this.frontWingLeftGroup, d.frontWingLeft, -1);
    bendWing(this.frontWingRightGroup, d.frontWingRight, 1);

    const rw = d.rearWing;
    const rwBent = rw >= 0.35 ? 0.35 + 0.65 * Math.min(1, (rw - 0.35) / 0.45) : 0;
    this.rearWingGroup.rotation.set(rwBent * 0.16, rwBent * 0.1, rwBent * 0.14);
    this.drsFlapPivot.visible = rw <= 0.8;
  }

  private updateSmoke(t: CarTelemetry, dt: number): void {
    if (t.frontLockup > 0.15 && t.speedMs > 8) {
      this.smokeSpawnAccum += dt * (12 + t.frontLockup * 26);
      while (this.smokeSpawnAccum >= 1) {
        this.smokeSpawnAccum -= 1;
        const puff = this.smokePuffs.find((p) => p.life <= 0);
        if (puff) {
          const lockedLeft = t.wheels[0].locked;
          const lockedRight = t.wheels[1].locked;
          const side = lockedLeft && lockedRight ? (Math.random() < 0.5 ? -1 : 1) : lockedLeft ? -1 : 1;

          const localPos = this.tmpMid.set(side * 0.86, 0.18, -2.04).applyAxisAngle(this.armUpAxis, t.yaw);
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

    for (const p of this.smokePuffs) {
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
    ctx.fillText(`${t.tires.compound[0].toUpperCase()} ${Math.round(avgTemp)}°C`, 168, 52);
    if (deltaSec != null && Number.isFinite(deltaSec)) {
      ctx.fillStyle = deltaSec <= 0 ? '#18e066' : '#ff3838';
      ctx.fillText(`${deltaSec < 0 ? '-' : '+'}${Math.abs(deltaSec).toFixed(2)}s`, w - 168, 52);
    }

    // Left: Speed + RPM
    ctx.textAlign = 'left';
    ctx.fillStyle = '#9aa6b8';
    ctx.font = '700 22px system-ui, sans-serif';
    ctx.fillText('KM/H', 24, 78);
    ctx.fillStyle = '#f2f6fa';
    ctx.font = '800 56px ui-monospace, monospace';
    ctx.fillText(String(Math.round(t.speedKmh)).padStart(3, '0'), 22, 126);

    if (dmg.overall > 0.25) {
      const wingDmg =
        dmg.frontWingLeft >= 0.25 || dmg.frontWingRight >= 0.25 || dmg.noseCone >= NOSE_DETACH_THRESHOLD;
      const showWing = wingDmg && Math.floor(performance.now() / 700) % 2 === 0;
      ctx.fillStyle = dmg.overall > 0.6 ? '#ff3838' : '#ffbe26';
      ctx.font = '900 24px ui-monospace, monospace';
      ctx.fillText(showWing ? 'WING DMG' : `DMG ${Math.round(dmg.overall * 100)}%`, 24, 174);
    } else {
      ctx.fillStyle = '#7b8799';
      ctx.font = '700 22px ui-monospace, monospace';
      ctx.fillText(`${Math.round(t.rpm)} RPM`, 24, 174);
    }

    // Right: Wheel angle + status
    ctx.textAlign = 'right';
    ctx.fillStyle = '#9aa6b8';
    ctx.font = '700 22px system-ui, sans-serif';
    ctx.fillText('WHEEL', w - 24, 78);
    ctx.fillStyle = '#52c4ff';
    ctx.font = '800 44px ui-monospace, monospace';
    const degTxt = `${wheelAngleDeg >= 0 ? '+' : ''}${Math.round(wheelAngleDeg)}°`;
    ctx.fillText(degTxt, w - 22, 124);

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
      ctx.fillText(`${Math.abs(t.gLat).toFixed(1)}G LAT`, w - 24, 174);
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
    const ersLabel = ers.overtakeActive ? 'OVERTAKE' : ers.harvesting ? 'HARVEST' : 'ERS';
    const ersTxt = `${ersLabel} ${Math.round(batt * 100)}%`;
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
