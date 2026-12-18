import type { Circuit } from '../sim/Circuit';

const REDRAW_INTERVAL_MS = 1000 / 30;
const PAD_FRACTION = 0.1;

/**
 * Top-down vector minimap. World X → screen right, world Z → screen down
 * (so -Z / "north" is up). Static track ribbon is cached to an offscreen canvas;
 * per-frame work is one drawImage + a few dots, throttled to ~30 Hz.
 */
export class TrackMinimap {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D | null;
  private readonly staticLayer: HTMLCanvasElement;
  private circuit: Circuit | null = null;

  private dpr = 1;
  private cssW = 0;
  private cssH = 0;
  private scale = 1;
  private offX = 0;
  private offY = 0;
  private lastDrawMs = -Infinity;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.staticLayer = document.createElement('canvas');
  }

  public setCircuit(circuit: Circuit): void {
    this.circuit = circuit;
    this.layout();
    this.lastDrawMs = -Infinity;
  }

  public update(
    carX: number,
    carZ: number,
    carYaw: number,
    ghostPos?: { x: number; z: number } | null,
    aiDots?: Array<{ x: number; z: number; color: string }>
  ): void {
    const ctx = this.ctx;
    if (!ctx || !this.circuit) return;

    const now = performance.now();
    if (now - this.lastDrawMs < REDRAW_INTERVAL_MS) return;
    this.lastDrawMs = now;

    if (this.sizeChanged()) this.layout();
    if (this.cssW <= 0 || this.cssH <= 0) return;

    const dpr = this.dpr;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.drawImage(this.staticLayer, 0, 0);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const unit = Math.min(this.cssW, this.cssH) / 100;

    if (aiDots) {
      for (const d of aiDots) {
        ctx.fillStyle = d.color;
        ctx.beginPath();
        ctx.arc(this.sx(d.x), this.sy(d.z), Math.max(1.6, unit * 1.8), 0, Math.PI * 2);
        ctx.fill();
      }
    }

    if (ghostPos) {
      ctx.save();
      ctx.shadowColor = 'rgba(47,230,255,0.9)';
      ctx.shadowBlur = unit * 4;
      ctx.fillStyle = 'rgba(47,230,255,0.85)';
      ctx.beginPath();
      ctx.arc(this.sx(ghostPos.x), this.sy(ghostPos.z), Math.max(1.8, unit * 2.1), 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // Player arrow. Forward in world = (-sin yaw, -cos yaw) → identical screen direction.
    const px = this.sx(carX);
    const py = this.sy(carZ);
    const size = Math.max(4, unit * 4.6);
    ctx.save();
    ctx.translate(px, py);
    ctx.rotate(Math.atan2(-Math.cos(carYaw), -Math.sin(carYaw)));
    ctx.shadowColor = 'rgba(255,40,64,0.95)';
    ctx.shadowBlur = unit * 5;
    ctx.fillStyle = '#ff2a44';
    ctx.strokeStyle = 'rgba(255,255,255,0.9)';
    ctx.lineWidth = Math.max(0.75, unit * 0.45);
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(size, 0);
    ctx.lineTo(-size * 0.7, size * 0.62);
    ctx.lineTo(-size * 0.38, 0);
    ctx.lineTo(-size * 0.7, -size * 0.62);
    ctx.closePath();
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.stroke();
    ctx.restore();
  }

  // ---------------------------------------------------------------------------

  private sx(x: number): number {
    return this.offX + x * this.scale;
  }

  private sy(z: number): number {
    return this.offY + z * this.scale;
  }

  private readCssSize(): [number, number] {
    const w = this.canvas.clientWidth || this.canvas.width;
    const h = this.canvas.clientHeight || this.canvas.height;
    return [w, h];
  }

  private sizeChanged(): boolean {
    const [w, h] = this.readCssSize();
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    return w !== this.cssW || h !== this.cssH || dpr !== this.dpr;
  }

  /** Recomputes the projection and rebuilds the cached static track layer. */
  private layout(): void {
    const circuit = this.circuit;
    if (!circuit) return;

    const [w, h] = this.readCssSize();
    this.cssW = w;
    this.cssH = h;
    this.dpr = Math.min(3, window.devicePixelRatio || 1);
    const pxW = Math.max(1, Math.round(w * this.dpr));
    const pxH = Math.max(1, Math.round(h * this.dpr));
    this.canvas.width = pxW;
    this.canvas.height = pxH;
    this.staticLayer.width = pxW;
    this.staticLayer.height = pxH;
    if (w <= 0 || h <= 0) return;

    // Aspect-preserving fit of XZ bounds with padding.
    const minX = circuit.boundsMin.x;
    const maxX = circuit.boundsMax.x;
    const minZ = circuit.boundsMin.z;
    const maxZ = circuit.boundsMax.z;
    const pad = Math.min(w, h) * PAD_FRACTION;
    const spanX = Math.max(1, maxX - minX);
    const spanZ = Math.max(1, maxZ - minZ);
    this.scale = Math.min((w - pad * 2) / spanX, (h - pad * 2) / spanZ);
    this.offX = w / 2 - ((minX + maxX) / 2) * this.scale;
    this.offY = h / 2 - ((minZ + maxZ) / 2) * this.scale;

    const ctx = this.staticLayer.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const nodes = circuit.nodes;
    const path = new Path2D();
    for (let i = 0; i < nodes.length; i++) {
      const p = nodes[i].pos;
      if (i === 0) path.moveTo(this.sx(p.x), this.sy(p.z));
      else path.lineTo(this.sx(p.x), this.sy(p.z));
    }
    path.closePath();

    const unit = Math.min(w, h) / 100;
    const ribbon = Math.max(1.5, unit * 2.4);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    // Subtle dark shadow under the ribbon
    ctx.strokeStyle = 'rgba(0,0,0,0.45)';
    ctx.lineWidth = ribbon * 2.2;
    ctx.stroke(path);
    // Translucent track ribbon
    ctx.strokeStyle = 'rgba(255,255,255,0.28)';
    ctx.lineWidth = ribbon;
    ctx.stroke(path);

    // Start/Finish tick across the track at node 0
    const s = nodes[0];
    const cx = this.sx(s.pos.x);
    const cy = this.sy(s.pos.z);
    const rLen = Math.hypot(s.right.x, s.right.z) || 1;
    const rx = s.right.x / rLen;
    const rz = s.right.z / rLen;
    const half = ribbon * 1.9;
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = Math.max(1, unit * 0.8);
    ctx.lineCap = 'butt';
    ctx.beginPath();
    ctx.moveTo(cx - rx * half, cy - rz * half);
    ctx.lineTo(cx + rx * half, cy + rz * half);
    ctx.stroke();
  }
}
