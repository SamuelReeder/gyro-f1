/*
 * Helmet-visor post-FX on a single transparent 2D canvas layered between the WebGL view and the HUD:
 * rain droplets, high-speed edge streaks + vignette, and impact / kerb pulses.
 *
 * Everything is blitted from small sprites baked once at construction, and all state lives in fixed-size typed
 * arrays, so update() allocates nothing. When there is nothing to show, the canvas is hidden and costs nothing.
 *
 * Coordinates: nx / ny are screen-normalised, (0, 0) = centre, +-1 = edges, +ny = down.
 * Velocities are in half-screen-heights per second on both axes.
 *
 * Mount inside #landscape-stage (not <body>) so "up" follows the horizon when the stage is rotated on phones.
 */

export interface VisorInput {
  speedKmh: number;
  /** Lateral acceleration in g, + = accelerating right (CarTelemetry.gLat). Water is flung the opposite way. */
  latG: number;
  /** Braking deceleration in g, >= 0, i.e. Math.max(0, -CarTelemetry.gLong). */
  brakeG: number;
  /** Rain currently reaching the visor (pass false in tunnels: existing droplets dry off naturally). */
  isWet: boolean;
  /** 'cockpit' and 'nose' get the full wet visor; any other mode gets subtle peripheral mist. */
  cameraMode: string;
  drsActive: boolean;
  ersActive: boolean;
  /** Optional 0..1 signal; a pulse fires on each rise. Discrete events should call triggerImpact() instead. */
  impactIntensity?: number;
  /** Optional CarTelemetry.kerbVibration: faint amber edge shimmer, and shakes droplets loose. */
  kerbVibration?: number;
}

const MAX_DPR = 1.5;
const MAX_DT = 0.1;

// --- Droplets ---
const DROP_COUNT = 48;
const DROP_COUNT_EXTERNAL = 14;
const DROP_SPRITE_PX = 96;
const DROP_SPRITE_R = 42; // droplet radius inside its sprite
const DROP_VARIANTS = 3;
const DROP_DRAG = 5;
const CLEAR_HALF = 0.4; // central 40% x 40% of the screen: no droplet pixel is ever drawn here
const CLEAR_FADE_END = 0.6;
const BLOW_OFF_KMH = 220;

// --- Speed streaks ---
const STREAK_COUNT = 40;
const STREAK_MIN_KMH = 230;
const STREAK_FULL_KMH = 330;
const STREAK_INNER = 0.64; // outer 18% of the width / height on each side
const STREAK_W = 64;
const STREAK_H = 8;
const TINT_NEUTRAL = 0;
const TINT_ERS = 1;
const TINT_DRS = 2;

// --- Impact pulse ---
const IMPACT_FADE_S = 0.35;
const IMPACT_REARM_S = 0.5; // keeps wall-grinding from strobing (max ~2 flashes/s)
const IMPACT_MIN = 0.05;

const EDGE_SPRITE_PX = 256;
const MIN_ALPHA = 0.004;

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function smoothstep(a: number, b: number, v: number): number {
  const k = clamp((v - a) / (b - a), 0, 1);
  return k * k * (3 - 2 * k);
}

function damp(current: number, target: number, rate: number, dt: number): number {
  return current + (target - current) * (1 - Math.exp(-rate * dt));
}

function rand(min: number, max: number): number {
  return min + Math.random() * (max - min);
}

function finite(v: number | undefined): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}

function createSprite(w: number, h: number, paint: (c: CanvasRenderingContext2D) => void): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const c = canvas.getContext('2d');
  if (!c) throw new Error('2D canvas unavailable');
  paint(c);
  return canvas;
}

/** Screen-stretched edge glow: fully transparent centre, ramping through the given stops to the corners. */
function createEdgeSprite(stops: ReadonlyArray<readonly [number, string]>): HTMLCanvasElement {
  const s = EDGE_SPRITE_PX;
  return createSprite(s, s, (c) => {
    const g = c.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s * Math.SQRT1_2);
    for (const [at, color] of stops) g.addColorStop(at, color);
    c.fillStyle = g;
    c.fillRect(0, 0, s, s);
  });
}

function createStreakSprite(rgb: string): HTMLCanvasElement {
  return createSprite(STREAK_W, STREAK_H, (c) => {
    // Stacked strips give a soft cross-section; alpha builds from tail (left) to head (right)
    for (let y = 0; y < STREAK_H; y++) {
      const across = 1 - Math.abs((y + 0.5) / STREAK_H - 0.5) * 2;
      const g = c.createLinearGradient(0, 0, STREAK_W, 0);
      g.addColorStop(0, `rgba(${rgb},0)`);
      g.addColorStop(0.75, `rgba(${rgb},${(across * across).toFixed(3)})`);
      g.addColorStop(1, `rgba(${rgb},0)`);
      c.fillStyle = g;
      c.fillRect(0, y, STREAK_W, 1);
    }
  });
}

/** Water bead: lens-inverted light (dark top, bright base), dark bottom rim, crisp specular glint. */
function createDropSprite(variant: number): HTMLCanvasElement {
  const s = DROP_SPRITE_PX;
  const m = s / 2;
  const r = DROP_SPRITE_R;
  return createSprite(s, s, (c) => {
    const p = variant * 2.1;
    c.beginPath();
    for (let i = 0; i <= 48; i++) {
      const a = (i / 48) * Math.PI * 2;
      const rr = r * (0.94 + 0.035 * Math.sin(2 * a + p) + 0.025 * Math.sin(3 * a + p * 1.7));
      c.lineTo(m + Math.cos(a) * rr, m + Math.sin(a) * rr);
    }
    c.closePath();
    c.save();
    c.clip();

    const body = c.createLinearGradient(0, m - r, 0, m + r);
    body.addColorStop(0, 'rgba(20,30,42,0.34)');
    body.addColorStop(0.45, 'rgba(120,145,165,0.12)');
    body.addColorStop(1, 'rgba(225,238,248,0.42)');
    c.fillStyle = body;
    c.fillRect(0, 0, s, s);

    // Dark rim, offset upward so it is heaviest along the bottom edge
    const rim = c.createRadialGradient(m, m - r * 0.16, r * 0.7, m, m - r * 0.16, r * 1.14);
    rim.addColorStop(0, 'rgba(6,11,18,0)');
    rim.addColorStop(0.55, 'rgba(6,11,18,0.1)');
    rim.addColorStop(1, 'rgba(6,11,18,0.72)');
    c.fillStyle = rim;
    c.fillRect(0, 0, s, s);

    const glint = c.createRadialGradient(m - r * 0.32, m - r * 0.42, 0, m - r * 0.32, m - r * 0.42, r * 0.3);
    glint.addColorStop(0, 'rgba(255,255,255,0.9)');
    glint.addColorStop(0.4, 'rgba(255,255,255,0.55)');
    glint.addColorStop(1, 'rgba(255,255,255,0)');
    c.fillStyle = glint;
    c.fillRect(0, 0, s, s);
    c.restore();
  });
}

export class VisorOverlay {
  /** Null when no usable DOM / 2D context exists; the overlay then simulates but never draws. */
  public readonly canvas: HTMLCanvasElement | null = null;

  private readonly ctx: CanvasRenderingContext2D | null = null;
  private readonly ownsCanvas: boolean = false;
  private observer: ResizeObserver | null = null;
  private sizeDirty = true;
  private disposed = false;
  private shown = true;

  // Backing-store half extents and the device-pixel size of one design pixel
  private halfW = 0;
  private halfH = 0;
  private aspect = 16 / 9;
  private unit = 1;

  // Baked sprites
  private readonly dropSprites: HTMLCanvasElement[] = [];
  private readonly streakSprites: HTMLCanvasElement[] = [];
  private vignetteSprite: HTMLCanvasElement | null = null;
  private mistSprite: HTMLCanvasElement | null = null;
  private redSprite: HTMLCanvasElement | null = null;
  private amberSprite: HTMLCanvasElement | null = null;

  // Droplet pool (life <= 0 = free slot)
  private readonly dX = new Float32Array(DROP_COUNT);
  private readonly dY = new Float32Array(DROP_COUNT);
  private readonly dVx = new Float32Array(DROP_COUNT);
  private readonly dVy = new Float32Array(DROP_COUNT);
  private readonly dR = new Float32Array(DROP_COUNT); // design px
  private readonly dAge = new Float32Array(DROP_COUNT);
  private readonly dLife = new Float32Array(DROP_COUNT); // seconds left
  private readonly dPhase = new Float32Array(DROP_COUNT);
  private readonly dSprite = new Uint8Array(DROP_COUNT);
  private liveDrops = 0;
  private spawnAccum = 0;

  // Streak pool: a ray through perimeter point (sEx, sEy), with the head at fraction sM of the way out
  private readonly sEx = new Float32Array(STREAK_COUNT);
  private readonly sEy = new Float32Array(STREAK_COUNT);
  private readonly sM = new Float32Array(STREAK_COUNT);
  private readonly sLen = new Float32Array(STREAK_COUNT);
  private readonly sRate = new Float32Array(STREAK_COUNT);
  private readonly sTint = new Uint8Array(STREAK_COUNT);

  // Smoothed effect levels (0..1)
  private wetAmt = 0;
  private visorAmt = 0; // 1 = looking through the visor, 0 = external camera
  private speedAmt = 0;
  private boostAmt = 0;
  private vignetteAmt = 0;
  private kerbAmt = 0;

  private impactLevel = 0;
  private impactLeft = 0;
  private sinceImpact = IMPACT_REARM_S;
  private lastImpactInput = 0;

  private readonly markDirty = (): void => {
    this.sizeDirty = true;
  };

  /** @param target Parent element for a new canvas (default: document.body), or an existing dedicated canvas. */
  constructor(target?: HTMLElement | HTMLCanvasElement | null) {
    for (let i = 0; i < STREAK_COUNT; i++) this.spawnStreak(i, TINT_NEUTRAL, true);
    if (typeof document === 'undefined') return;

    const supplied =
      target && typeof (target as HTMLCanvasElement).getContext === 'function' ? (target as HTMLCanvasElement) : null;
    let canvas: HTMLCanvasElement;
    let ctx: CanvasRenderingContext2D | null;
    try {
      canvas = supplied ?? document.createElement('canvas');
      ctx = canvas.getContext('2d');
      if (!ctx) return;
      this.bakeSprites();

      // Explicit 100% sizing also stops clientWidth from tracking the backing store on a supplied canvas
      const st = canvas.style;
      st.position = 'fixed';
      st.inset = '0';
      st.width = '100%';
      st.height = '100%';
      st.pointerEvents = 'none';
      if (!supplied) {
        st.zIndex = '4'; // above the 3D view, below every HUD / touch layer
        canvas.setAttribute('aria-hidden', 'true');
        (target ?? document.body).appendChild(canvas);
      }
    } catch {
      return; // stubbed DOM without a real 2D canvas: stay inert
    }

    this.canvas = canvas;
    this.ctx = ctx;
    this.ownsCanvas = !supplied;

    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('resize', this.markDirty);
    }
    if (typeof ResizeObserver !== 'undefined') {
      this.observer = new ResizeObserver(this.markDirty);
      this.observer.observe(canvas);
    }
    this.resize();
  }

  /** Matches the backing store to the CSS size. Runs automatically before the next draw after a layout change. */
  public resize(): void {
    this.sizeDirty = false;
    const canvas = this.canvas;
    if (!canvas || this.disposed) return;

    const win = typeof window !== 'undefined' ? window : null;
    const cssW = finite(canvas.clientWidth) || finite(win?.innerWidth);
    const cssH = finite(canvas.clientHeight) || finite(win?.innerHeight);
    const dpr = Math.min(MAX_DPR, finite(win?.devicePixelRatio) || 1);
    const w = Math.round(cssW * dpr);
    const h = Math.round(cssH * dpr);
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
    this.halfW = w / 2;
    this.halfH = h / 2;
    if (w > 0 && h > 0) this.aspect = w / h;
    this.unit = dpr * clamp(Math.min(cssW, cssH) / 480, 0.8, 1.8);
  }

  /** Fires the red/amber edge flash. Intensity 0..1 (e.g. ImpactEvent.severity). */
  public triggerImpact(intensity: number): void {
    const level = clamp(finite(intensity), 0, 1);
    if (this.disposed || level < IMPACT_MIN) return;
    if (this.sinceImpact < IMPACT_REARM_S && level <= this.impactLevel) return;
    this.impactLevel = level;
    this.impactLeft = IMPACT_FADE_S;
    this.sinceImpact = 0;
  }

  /** Instantly clears every effect (session restart, track change). */
  public reset(): void {
    this.dLife.fill(0);
    this.liveDrops = 0;
    this.spawnAccum = 0;
    this.wetAmt = this.speedAmt = this.boostAmt = this.vignetteAmt = this.kerbAmt = 0;
    this.impactLevel = this.impactLeft = this.lastImpactInput = 0;
    this.sinceImpact = IMPACT_REARM_S;
  }

  /** Advance and redraw; call once per frame. Reuse one input object to keep the caller allocation-free too. */
  public update(dt: number, input: VisorInput): void {
    if (this.disposed) return;
    const step = clamp(finite(dt), 0, MAX_DT);
    const speed = Math.max(0, finite(input.speedKmh));
    const brakeG = clamp(finite(input.brakeG), 0, 6);
    const throughVisor = input.cameraMode === 'cockpit' || input.cameraMode === 'nose';

    const impactInput = clamp(finite(input.impactIntensity), 0, 1);
    if (impactInput > this.lastImpactInput + 0.02) this.triggerImpact(impactInput);
    this.lastImpactInput = impactInput;

    this.wetAmt = damp(this.wetAmt, input.isWet ? 1 : 0, 1.6, step);
    this.visorAmt = damp(this.visorAmt, throughVisor ? 1 : 0, 14, step);
    this.speedAmt = damp(this.speedAmt, smoothstep(STREAK_MIN_KMH, STREAK_FULL_KMH, speed), 6, step);
    if (speed <= STREAK_MIN_KMH) this.speedAmt = Math.min(this.speedAmt, smoothstep(215, STREAK_MIN_KMH, speed));
    this.boostAmt = damp(this.boostAmt, input.ersActive || input.drsActive ? 1 : 0, 7, step);
    const vignetteTarget =
      0.25 * smoothstep(STREAK_MIN_KMH, 300, speed) +
      0.55 * smoothstep(295, 345, speed) +
      0.2 * smoothstep(3, 5.5, brakeG);
    this.vignetteAmt = damp(this.vignetteAmt, vignetteTarget, 3.5, step);
    this.kerbAmt = damp(this.kerbAmt, clamp(Math.abs(finite(input.kerbVibration)), 0, 1), 14, step);

    this.stepDroplets(step, speed, clamp(finite(input.latG), -6, 6), brakeG, input.isWet, throughVisor);
    this.stepStreaks(step, input.ersActive ? TINT_ERS : input.drsActive ? TINT_DRS : TINT_NEUTRAL);
    this.draw();

    // Aged after drawing so a hit always gets one frame at full strength
    this.impactLeft = Math.max(0, this.impactLeft - step);
    this.sinceImpact += step;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.observer?.disconnect();
    this.observer = null;
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('resize', this.markDirty);
    }
    // Zero-sized canvases release their backing memory immediately (matters on iOS Safari)
    for (const s of this.dropSprites) s.width = s.height = 0;
    for (const s of this.streakSprites) s.width = s.height = 0;
    for (const s of [this.vignetteSprite, this.mistSprite, this.redSprite, this.amberSprite]) {
      if (s) s.width = s.height = 0;
    }
    this.dropSprites.length = 0;
    this.streakSprites.length = 0;
    this.vignetteSprite = this.mistSprite = this.redSprite = this.amberSprite = null;
    if (this.canvas) {
      this.canvas.width = this.canvas.height = 0;
      if (this.ownsCanvas) this.canvas.remove();
    }
  }

  // --- Setup ---

  private bakeSprites(): void {
    for (let v = 0; v < DROP_VARIANTS; v++) this.dropSprites.push(createDropSprite(v));
    this.streakSprites[TINT_NEUTRAL] = createStreakSprite('226,234,244');
    this.streakSprites[TINT_ERS] = createStreakSprite('150,236,255');
    this.streakSprites[TINT_DRS] = createStreakSprite('255,238,208');

    // Stop 0.707 = middle of a screen edge, 1 = corner. All stay clear of the central 40%.
    this.vignetteSprite = createEdgeSprite([
      [0.48, 'rgba(3,5,10,0)'],
      [0.7, 'rgba(3,5,10,0.3)'],
      [1, 'rgba(3,5,10,0.95)'],
    ]);
    this.mistSprite = createEdgeSprite([
      [0.46, 'rgba(196,210,222,0)'],
      [0.72, 'rgba(196,210,222,0.45)'],
      [1, 'rgba(206,218,228,1)'],
    ]);
    this.redSprite = createEdgeSprite([
      [0.5, 'rgba(255,120,20,0)'],
      [0.64, 'rgba(255,70,16,0.28)'],
      [0.76, 'rgba(232,16,8,0.8)'],
      [1, 'rgba(200,4,0,1)'],
    ]);
    this.amberSprite = createEdgeSprite([
      [0.56, 'rgba(255,170,40,0)'],
      [0.74, 'rgba(255,158,30,0.6)'],
      [1, 'rgba(255,140,16,1)'],
    ]);
  }

  // --- Rain droplets ---

  private spawnDroplet(i: number, throughVisor: boolean): void {
    // Uniform in the square, then anything in the keep-out box is pushed along its ray into the outer band
    const inner = throughVisor ? 0.5 : 0.7;
    let x = rand(-1, 1);
    let y = rand(-1, 1);
    const edge = Math.max(Math.abs(x), Math.abs(y), 0.01);
    if (edge < inner) {
      const k = rand(inner, 1) / edge;
      x *= k;
      y *= k;
    }
    const size = Math.random();
    this.dX[i] = x;
    this.dY[i] = y;
    this.dVx[i] = 0;
    this.dVy[i] = 0;
    this.dR[i] = throughVisor ? 3.5 + 9.5 * size * size : 2.5 + 3 * size * size;
    this.dAge[i] = 0;
    this.dLife[i] = rand(3, 7);
    this.dPhase[i] = rand(0, Math.PI * 2);
    this.dSprite[i] = (Math.random() * DROP_VARIANTS) | 0;
  }

  private stepDroplets(
    dt: number,
    speed: number,
    latG: number,
    brakeG: number,
    isWet: boolean,
    throughVisor: boolean
  ): void {
    const capacity = throughVisor ? DROP_COUNT : DROP_COUNT_EXTERNAL;
    if (isWet) {
      const rate = (9 + 26 * clamp(speed / 260, 0, 1)) * (throughVisor ? 1 : 0.3);
      this.spawnAccum = Math.min(this.spawnAccum + rate * dt, 4);
    } else {
      this.spawnAccum = 0;
      if (this.liveDrops === 0) return;
    }

    const airflow = (speed / 200) * (speed / 200) * 3.2;
    const blow = smoothstep(BLOW_OFF_KMH, 265, speed);
    const push = airflow * (1 + 1.5 * blow);
    const drain = (isWet ? 1 : 1.8) + 7 * blow;
    const shrink = Math.exp(-1.6 * blow * dt);
    const shake = Math.min(1, this.kerbAmt + this.impactLeft / IMPACT_FADE_S);
    const settle = 1 / (1 + DROP_DRAG * dt);

    let live = 0;
    for (let i = 0; i < DROP_COUNT; i++) {
      if (this.dLife[i] <= 0) {
        if (this.spawnAccum < 1 || i >= capacity) continue;
        this.spawnAccum -= 1;
        this.spawnDroplet(i, throughVisor);
      }
      // Slots beyond this camera's capacity fade out within a few frames of a camera cut
      this.dLife[i] -= dt * (i < capacity ? drain : 40);
      if (this.dLife[i] <= 0) continue;
      this.dAge[i] += dt;

      const x = this.dX[i];
      const y = this.dY[i];
      const dist = Math.sqrt(x * x + y * y) + 1e-4;
      // Surface tension: big beads run freely, small ones cling, and every bead sticks and slips as it goes
      this.dPhase[i] += dt * 2.6;
      const slip = 0.6 + 0.4 * Math.sin(this.dPhase[i]);
      const mobility = clamp(0.35 + this.dR[i] * 0.09, 0.4, 1.4) * (slip + (1 - slip) * Math.max(blow, shake));

      const ax = (x / dist) * push - latG * 0.9;
      const ay = (y / dist) * push - push * 0.45 + 0.35 + brakeG * 0.25;
      this.dVx[i] = (this.dVx[i] + ax * mobility * dt) * settle;
      this.dVy[i] = (this.dVy[i] + ay * mobility * dt) * settle;
      this.dX[i] = x + (this.dVx[i] * dt) / this.aspect;
      this.dY[i] = y + this.dVy[i] * dt;
      this.dR[i] *= shrink;

      const out = Math.max(Math.abs(this.dX[i]), Math.abs(this.dY[i]));
      if (out > 1.12 || out < CLEAR_HALF) {
        this.dLife[i] = 0;
        continue;
      }
      live++;
    }
    this.liveDrops = live;
  }

  // --- Speed streaks ---

  private spawnStreak(i: number, tint: number, scatter: boolean): void {
    const along = rand(-1, 1);
    const side = Math.random() < 0.5 ? -1 : 1;
    const vertical = Math.random() < 0.62; // favour the left / right edges, where optic flow is strongest
    this.sEx[i] = vertical ? side : along;
    this.sEy[i] = vertical ? along : side;
    this.sM[i] = scatter ? rand(STREAK_INNER, 1.1) : STREAK_INNER;
    this.sLen[i] = rand(0.1, 0.24);
    this.sRate[i] = rand(0.75, 1.5);
    this.sTint[i] = tint;
  }

  private stepStreaks(dt: number, tint: number): void {
    if (this.speedAmt < MIN_ALPHA) return;
    const flow = (0.55 + 0.55 * this.speedAmt + 0.3 * this.boostAmt) * dt;
    for (let i = 0; i < STREAK_COUNT; i++) {
      this.sM[i] += flow * this.sRate[i];
      if (this.sM[i] - this.sLen[i] > 1) this.spawnStreak(i, tint, false);
    }
  }

  // --- Rendering ---

  private draw(): void {
    const ctx = this.ctx;
    const canvas = this.canvas;
    if (!ctx || !canvas) return;

    const env = this.impactLeft / IMPACT_FADE_S;
    const flash = env * env * (0.35 + 0.65 * this.impactLevel);
    const red = flash * 0.62 * smoothstep(0.1, 0.55, this.impactLevel);
    const amber = Math.max(flash * 0.42 * (1 - smoothstep(0.3, 0.9, this.impactLevel)), this.kerbAmt * 0.07);
    const mist = this.wetAmt * (0.17 - 0.05 * this.visorAmt);
    const vignette = this.vignetteAmt * 0.42;

    const active =
      this.liveDrops > 0 ||
      this.speedAmt > MIN_ALPHA ||
      mist > MIN_ALPHA ||
      vignette > MIN_ALPHA ||
      red > MIN_ALPHA ||
      amber > MIN_ALPHA;
    if (active !== this.shown) {
      this.shown = active;
      canvas.style.visibility = active ? 'visible' : 'hidden';
    }
    if (!active) return;

    if (this.sizeDirty) this.resize();
    if (this.halfW < 1 || this.halfH < 1) return;

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    this.drawEdge(ctx, this.mistSprite, mist, 1);
    this.drawEdge(ctx, this.vignetteSprite, vignette, 1.22 - 0.22 * this.vignetteAmt);
    if (this.speedAmt > MIN_ALPHA) this.drawStreaks(ctx);
    if (this.liveDrops > 0) this.drawDroplets(ctx);
    this.drawEdge(ctx, this.amberSprite, amber, 1);
    this.drawEdge(ctx, this.redSprite, red, 1);
  }

  /** Stretches an edge sprite over the screen. scale > 1 pushes its ramp outward, off the edges. */
  private drawEdge(ctx: CanvasRenderingContext2D, sprite: HTMLCanvasElement | null, alpha: number, scale: number): void {
    if (!sprite || alpha <= MIN_ALPHA) return;
    const hw = this.halfW;
    const hh = this.halfH;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = Math.min(1, alpha);
    ctx.drawImage(sprite, hw - hw * scale, hh - hh * scale, hw * 2 * scale, hh * 2 * scale);
  }

  private drawStreaks(ctx: CanvasRenderingContext2D): void {
    const hw = this.halfW;
    const hh = this.halfH;
    const peak = 0.14 + 0.1 * this.speedAmt + 0.12 * this.boostAmt;
    const density = STREAK_COUNT * Math.min(1, this.speedAmt * 1.25);
    const halfWidth = this.unit * (1.1 + 0.5 * this.boostAmt);

    for (let i = 0; i < density; i++) {
      const head = Math.min(this.sM[i], 1.02);
      const tail = Math.max(this.sM[i] - this.sLen[i], STREAK_INNER);
      if (head - tail < 0.01) continue;
      const alpha = peak * Math.min(1, density - i) * smoothstep(STREAK_INNER, 0.86, head);
      if (alpha < MIN_ALPHA) continue;

      const ex = this.sEx[i] * hw;
      const ey = this.sEy[i] * hh;
      const dx = ex * (head - tail);
      const dy = ey * (head - tail);
      const inv = 1 / Math.sqrt(dx * dx + dy * dy);
      const w = (halfWidth * 2) / STREAK_H;
      const c = -dy * inv * w;
      const d = dx * inv * w;
      ctx.globalAlpha = alpha;
      ctx.setTransform(
        dx / STREAK_W,
        dy / STREAK_W,
        c,
        d,
        hw + ex * tail - c * STREAK_H * 0.5,
        hh + ey * tail - d * STREAK_H * 0.5
      );
      ctx.drawImage(this.streakSprites[this.sTint[i]], 0, 0);
    }
  }

  private drawDroplets(ctx: CanvasRenderingContext2D): void {
    const hw = this.halfW;
    const hh = this.halfH;
    const opacity = 0.42 + 0.5 * this.visorAmt;

    for (let i = 0; i < DROP_COUNT; i++) {
      const life = this.dLife[i];
      if (life <= 0) continue;

      // Stretch along the slide direction with a symmetric matrix, so the lighting stays upright
      const vx = this.dVx[i];
      const vy = this.dVy[i];
      const v = Math.sqrt(vx * vx + vy * vy);
      const along = 1 + Math.min(v * 0.9, 2.2);
      const across = 1 / Math.sqrt(along);
      const inv = v > 1e-4 ? 1 / v : 0;
      const ux = vx * inv;
      const uy = vy * inv;
      const r = this.dR[i] * this.unit * (0.55 + 0.45 * Math.min(1, this.dAge[i] / 0.12));
      const k = r / DROP_SPRITE_R;
      const a = (across + (along - across) * ux * ux) * k;
      const b = (along - across) * ux * uy * k;
      const d = (across + (along - across) * uy * uy) * k;

      // Fade by the droplet's nearest edge (not its centre), so stretched beads cannot reach into the clear zone
      const extX = (Math.sqrt(a * a + b * b) * DROP_SPRITE_R) / hw;
      const extY = (Math.sqrt(b * b + d * d) * DROP_SPRITE_R) / hh;
      const nearest = Math.max(Math.abs(this.dX[i]) - extX, Math.abs(this.dY[i]) - extY);
      const alpha =
        opacity *
        smoothstep(CLEAR_HALF, CLEAR_FADE_END, nearest) *
        Math.min(1, this.dAge[i] / 0.08) *
        Math.min(1, life / 0.6);
      if (alpha < MIN_ALPHA) continue;

      const half = DROP_SPRITE_PX / 2;
      ctx.globalAlpha = alpha;
      ctx.setTransform(
        a,
        b,
        b,
        d,
        hw + this.dX[i] * hw - (a + b) * half,
        hh + this.dY[i] * hh - (b + d) * half
      );
      ctx.drawImage(this.dropSprites[this.dSprite[i]], 0, 0);
    }
  }
}
