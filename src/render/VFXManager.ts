import * as THREE from 'three';
import { CarTelemetry } from '../sim/F1Physics';

export interface CrashBurstParams {
  worldX: number;
  worldY: number;
  worldZ: number;
  normalX: number;
  normalZ: number;
  carVx: number;
  carVz: number;
  severity: number; // 0..1
  detachedParts?: string[];
}

/*
 * Coordinate convention (matches F1Physics / F1Cockpit):
 *   +X right, +Y up, -Z forward, yaw rotates around +Y (yaw = 0 faces -Z).
 *   Car-local (lx, lz) -> world: x = lx*cos(yaw) + lz*sin(yaw), z = -lx*sin(yaw) + lz*cos(yaw).
 *   t.y is the ground height under the car origin.
 *
 * All effects use fixed-capacity pools (swap-remove compaction, mesh.count = alive) so there are
 * zero per-frame allocations and a constant, small number of draw calls.
 */

const GRAVITY = 9.81;

// Wheel layout (FL, FR, RL, RR)
const WHEEL_LX = [-0.86, 0.86, -0.84, 0.84];
const WHEEL_LZ = [-2.04, -2.04, 1.56, 1.56];
const SKID_HALF_WIDTH = [0.15, 0.15, 0.19, 0.19];

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function rand(min: number, max: number): number {
  return min + Math.random() * (max - min);
}

// ---------------------------------------------------------------------------------------------
// Sparks: additive, velocity-stretched tapered cross-quad streaks
// ---------------------------------------------------------------------------------------------

function createSparkGeometry(): THREE.BufferGeometry {
  // Two crossed tapered quads spanning z in [-1, 0]: head (wide, z=0) at the particle position,
  // tail (narrow, z=-1) trailing behind along -velocity.
  const tail = 0.2;
  const positions = new Float32Array([
    // XZ plane
    -0.5, 0, 0, 0.5, 0, 0, 0.5 * tail, 0, -1, -0.5 * tail, 0, -1,
    // YZ plane
    0, -0.5, 0, 0, 0.5, 0, 0, 0.5 * tail, -1, 0, -0.5 * tail, -1,
  ]);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  g.setIndex([0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7]);
  return g;
}

class SparkPool {
  public readonly mesh: THREE.InstancedMesh;
  private readonly cap: number;
  private count = 0;
  private readonly px: Float32Array;
  private readonly py: Float32Array;
  private readonly pz: Float32Array;
  private readonly vx: Float32Array;
  private readonly vy: Float32Array;
  private readonly vz: Float32Array;
  private readonly life: Float32Array;
  private readonly maxLife: Float32Array;
  private readonly ground: Float32Array;
  private readonly tint: Float32Array; // 0 = titanium golden-white, 1 = orange impact
  private readonly matArr: Float32Array;
  private readonly colArr: Float32Array;

  constructor(cap: number) {
    this.cap = cap;
    this.px = new Float32Array(cap);
    this.py = new Float32Array(cap);
    this.pz = new Float32Array(cap);
    this.vx = new Float32Array(cap);
    this.vy = new Float32Array(cap);
    this.vz = new Float32Array(cap);
    this.life = new Float32Array(cap);
    this.maxLife = new Float32Array(cap);
    this.ground = new Float32Array(cap);
    this.tint = new Float32Array(cap);

    const mat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      blending: THREE.AdditiveBlending,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false,
      fog: false,
    });
    this.mesh = new THREE.InstancedMesh(createSparkGeometry(), mat, cap);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3), 3);
    this.mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 3;
    this.mesh.count = 0;
    this.mesh.visible = false;
    this.matArr = this.mesh.instanceMatrix.array as Float32Array;
    this.colArr = this.mesh.instanceColor.array as Float32Array;
  }

  public spawn(
    x: number, y: number, z: number,
    vx: number, vy: number, vz: number,
    life: number, ground: number, tint: number
  ): void {
    if (this.count >= this.cap) return;
    const i = this.count++;
    this.px[i] = x; this.py[i] = y; this.pz[i] = z;
    this.vx[i] = vx; this.vy[i] = vy; this.vz[i] = vz;
    this.life[i] = life; this.maxLife[i] = life;
    this.ground[i] = ground; this.tint[i] = tint;
  }

  private copy(dst: number, src: number): void {
    this.px[dst] = this.px[src]; this.py[dst] = this.py[src]; this.pz[dst] = this.pz[src];
    this.vx[dst] = this.vx[src]; this.vy[dst] = this.vy[src]; this.vz[dst] = this.vz[src];
    this.life[dst] = this.life[src]; this.maxLife[dst] = this.maxLife[src];
    this.ground[dst] = this.ground[src]; this.tint[dst] = this.tint[src];
  }

  public update(dt: number): void {
    const drag = Math.exp(-1.15 * dt);
    const m = this.matArr;
    const c = this.colArr;
    let i = 0;
    while (i < this.count) {
      this.life[i] -= dt;
      if (this.life[i] <= 0) {
        this.copy(i, --this.count);
        continue;
      }

      let vx = this.vx[i] * drag;
      let vy = this.vy[i] * drag - GRAVITY * dt;
      let vz = this.vz[i] * drag;
      let px = this.px[i] + vx * dt;
      let py = this.py[i] + vy * dt;
      const pz = this.pz[i] + vz * dt;
      const g = this.ground[i];
      if (py < g) {
        py = g;
        if (vy < 0) vy = -vy * 0.32;
        vx *= 0.7;
        vz *= 0.7;
        this.life[i] -= 0.03; // lose heat on each tarmac skip
      }
      this.px[i] = px; this.py[i] = py; this.pz[i] = pz;
      this.vx[i] = vx; this.vy[i] = vy; this.vz[i] = vz;

      // Orientation basis: d along velocity, side = d x up, up' = side x d
      const speed = Math.sqrt(vx * vx + vy * vy + vz * vz);
      let dx = 0, dy = -1, dz = 0;
      if (speed > 1e-3) {
        dx = vx / speed; dy = vy / speed; dz = vz / speed;
      }
      let sx = -dz, sz = dx; // cross(d, up) with up = (0,1,0) -> (-dz, 0, dx)
      let sy = 0;
      let sl = Math.sqrt(sx * sx + sz * sz);
      if (sl < 1e-4) {
        sx = 1; sy = 0; sz = 0; sl = 1;
      }
      sx /= sl; sz /= sl;
      const ux = sy * dz - sz * dy;
      const uy = sz * dx - sx * dz;
      const uz = sx * dy - sy * dx;

      const lifeFrac = this.life[i] / this.maxLife[i];
      const tint = this.tint[i];
      const isFlashStreak = tint >= 1.5;
      const len = isFlashStreak
        ? Math.min(0.95, Math.max(0.12, speed * 0.032))
        : Math.min(0.65, Math.max(0.05, speed * 0.022));
      const w = (isFlashStreak ? 0.036 : 0.024) * (0.55 + 0.45 * lifeFrac);

      const o = i * 16;
      m[o] = sx * w; m[o + 1] = sy * w; m[o + 2] = sz * w; m[o + 3] = 0;
      m[o + 4] = ux * w; m[o + 5] = uy * w; m[o + 6] = uz * w; m[o + 7] = 0;
      m[o + 8] = dx * len; m[o + 9] = dy * len; m[o + 10] = dz * len; m[o + 11] = 0;
      m[o + 12] = px; m[o + 13] = py; m[o + 14] = pz; m[o + 15] = 1;

      // Heat ramp: blinding white-hot flash -> fiery orange-gold -> ember out
      const h = lifeFrac;
      const co = i * 3;
      if (isFlashStreak) {
        const b = Math.min(1, lifeFrac * 2.8) * 1.95;
        c[co] = b;
        c[co + 1] = (0.34 + 0.64 * Math.pow(h, 0.7)) * b;
        c[co + 2] = (0.04 + 0.92 * h * h) * b;
      } else {
        const b = Math.min(1, lifeFrac * 2.4) * (1.28 + 0.22 * tint);
        const gStart = 0.96 - 0.08 * tint;
        const gEnd = 0.36 - 0.1 * tint;
        const bStart = 0.78 - 0.2 * tint;
        const bEnd = 0.05;
        c[co] = b;
        c[co + 1] = (gEnd + (gStart - gEnd) * h) * b;
        c[co + 2] = (bEnd + (bStart - bEnd) * h * h) * b;
      }
      i++;
    }
    this.mesh.count = this.count;
    this.mesh.visible = this.count > 0;
    if (this.count > 0) {
      this.mesh.instanceMatrix.needsUpdate = true;
      this.mesh.instanceColor!.needsUpdate = true;
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Dust: camera-facing soft puffs (billboarded in the vertex shader), per-instance alpha
// ---------------------------------------------------------------------------------------------

function createPuffTexture(): THREE.DataTexture {
  const size = 64;
  const data = new Uint8Array(size * size * 4);
  // Deterministic lumpy cloud: union of a few soft blobs, clipped by a radial falloff
  const blobs = [
    [0.0, 0.0, 0.42], [-0.18, 0.12, 0.28], [0.2, 0.1, 0.26],
    [0.08, -0.2, 0.27], [-0.14, -0.16, 0.24], [0.02, 0.24, 0.22],
  ];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = (x + 0.5) / size - 0.5;
      const v = (y + 0.5) / size - 0.5;
      let a = 0;
      for (const [bx, by, br] of blobs) {
        const d2 = ((u - bx) * (u - bx) + (v - by) * (v - by)) / (br * br);
        a += Math.exp(-d2 * 2.2);
      }
      const r = Math.sqrt(u * u + v * v) * 2;
      const edge = clamp01(1 - r);
      a = clamp01(a * 0.75) * edge * edge * (3 - 2 * edge);
      const o = (y * size + x) * 4;
      data[o] = 255; data[o + 1] = 255; data[o + 2] = 255;
      data[o + 3] = Math.round(a * 255);
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

class DustPool {
  public readonly mesh: THREE.InstancedMesh;
  private readonly cap: number;
  private count = 0;
  private readonly px: Float32Array;
  private readonly py: Float32Array;
  private readonly pz: Float32Array;
  private readonly vx: Float32Array;
  private readonly vy: Float32Array;
  private readonly vz: Float32Array;
  private readonly life: Float32Array;
  private readonly maxLife: Float32Array;
  private readonly size0: Float32Array;
  private readonly size1: Float32Array;
  private readonly rot: Float32Array;
  private readonly rotRate: Float32Array;
  private readonly alpha0: Float32Array;
  private readonly ground: Float32Array;
  private readonly cr: Float32Array;
  private readonly cg: Float32Array;
  private readonly cb: Float32Array;
  private readonly alphaAttr: THREE.InstancedBufferAttribute;
  private readonly matArr: Float32Array;
  private readonly colArr: Float32Array;
  private readonly alphaArr: Float32Array;

  constructor(cap: number) {
    this.cap = cap;
    this.px = new Float32Array(cap);
    this.py = new Float32Array(cap);
    this.pz = new Float32Array(cap);
    this.vx = new Float32Array(cap);
    this.vy = new Float32Array(cap);
    this.vz = new Float32Array(cap);
    this.life = new Float32Array(cap);
    this.maxLife = new Float32Array(cap);
    this.size0 = new Float32Array(cap);
    this.size1 = new Float32Array(cap);
    this.rot = new Float32Array(cap);
    this.rotRate = new Float32Array(cap);
    this.alpha0 = new Float32Array(cap);
    this.ground = new Float32Array(cap);
    this.cr = new Float32Array(cap);
    this.cg = new Float32Array(cap);
    this.cb = new Float32Array(cap);

    const geo = new THREE.PlaneGeometry(1, 1);
    this.alphaAttr = new THREE.InstancedBufferAttribute(new Float32Array(cap), 1);
    this.alphaAttr.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('instanceAlpha', this.alphaAttr);

    const mat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      map: createPuffTexture(),
      transparent: true,
      depthWrite: false,
    });
    mat.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          '#include <common>\nattribute float instanceAlpha;\nvarying float vInstAlpha;'
        )
        .replace(
          '#include <project_vertex>',
          [
            'vInstAlpha = instanceAlpha;',
            'vec4 mvPosition = modelViewMatrix * vec4( instanceMatrix[3].xyz, 1.0 );',
            'mvPosition.xy += mat2( instanceMatrix[0].xy, instanceMatrix[1].xy ) * transformed.xy;',
            'gl_Position = projectionMatrix * mvPosition;',
          ].join('\n')
        );
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying float vInstAlpha;')
        .replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.a *= vInstAlpha;');
    };
    mat.customProgramCacheKey = () => 'vfx-dust-billboard-v1';

    this.mesh = new THREE.InstancedMesh(geo, mat, cap);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3), 3);
    this.mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 2;
    this.mesh.count = 0;
    this.mesh.visible = false;
    this.matArr = this.mesh.instanceMatrix.array as Float32Array;
    this.colArr = this.mesh.instanceColor.array as Float32Array;
    this.alphaArr = this.alphaAttr.array as Float32Array;
  }

  public spawn(
    x: number, y: number, z: number,
    vx: number, vy: number, vz: number,
    life: number, size0: number, size1: number, alpha0: number, ground: number,
    r: number, g: number, b: number
  ): void {
    if (this.count >= this.cap) return;
    const i = this.count++;
    this.px[i] = x; this.py[i] = y; this.pz[i] = z;
    this.vx[i] = vx; this.vy[i] = vy; this.vz[i] = vz;
    this.life[i] = life; this.maxLife[i] = life;
    this.size0[i] = size0; this.size1[i] = size1;
    this.rot[i] = Math.random() * Math.PI * 2;
    this.rotRate[i] = rand(-1.4, 1.4);
    this.alpha0[i] = alpha0; this.ground[i] = ground;
    this.cr[i] = r; this.cg[i] = g; this.cb[i] = b;
  }

  private copy(dst: number, src: number): void {
    this.px[dst] = this.px[src]; this.py[dst] = this.py[src]; this.pz[dst] = this.pz[src];
    this.vx[dst] = this.vx[src]; this.vy[dst] = this.vy[src]; this.vz[dst] = this.vz[src];
    this.life[dst] = this.life[src]; this.maxLife[dst] = this.maxLife[src];
    this.size0[dst] = this.size0[src]; this.size1[dst] = this.size1[src];
    this.rot[dst] = this.rot[src]; this.rotRate[dst] = this.rotRate[src];
    this.alpha0[dst] = this.alpha0[src]; this.ground[dst] = this.ground[src];
    this.cr[dst] = this.cr[src]; this.cg[dst] = this.cg[src]; this.cb[dst] = this.cb[src];
  }

  public update(dt: number): void {
    const dragH = Math.exp(-2.2 * dt);
    const dragV = Math.exp(-1.6 * dt);
    const m = this.matArr;
    const c = this.colArr;
    const al = this.alphaArr;
    let i = 0;
    while (i < this.count) {
      this.life[i] -= dt;
      if (this.life[i] <= 0) {
        this.copy(i, --this.count);
        continue;
      }
      this.vx[i] *= dragH;
      this.vz[i] *= dragH;
      this.vy[i] = this.vy[i] * dragV - 2.4 * dt; // light, slow-settling dust
      this.px[i] += this.vx[i] * dt;
      this.py[i] += this.vy[i] * dt;
      this.pz[i] += this.vz[i] * dt;
      if (this.py[i] < this.ground[i]) {
        this.py[i] = this.ground[i];
        if (this.vy[i] < 0) this.vy[i] = 0;
      }
      this.rot[i] += this.rotRate[i] * dt;

      const age = 1 - this.life[i] / this.maxLife[i];
      const grow = 1 - (1 - age) * (1 - age);
      const s = this.size0[i] + (this.size1[i] - this.size0[i]) * grow;
      const cs = Math.cos(this.rot[i]) * s;
      const sn = Math.sin(this.rot[i]) * s;
      const fadeIn = age < 0.1 ? age / 0.1 : 1;
      const fadeOut = Math.pow(1 - age, 1.6);

      const o = i * 16;
      m[o] = cs; m[o + 1] = sn; m[o + 2] = 0; m[o + 3] = 0;
      m[o + 4] = -sn; m[o + 5] = cs; m[o + 6] = 0; m[o + 7] = 0;
      m[o + 8] = 0; m[o + 9] = 0; m[o + 10] = 1; m[o + 11] = 0;
      m[o + 12] = this.px[i]; m[o + 13] = this.py[i]; m[o + 14] = this.pz[i]; m[o + 15] = 1;

      const co = i * 3;
      c[co] = this.cr[i]; c[co + 1] = this.cg[i]; c[co + 2] = this.cb[i];
      al[i] = this.alpha0[i] * fadeIn * fadeOut;
      i++;
    }
    this.mesh.count = this.count;
    this.mesh.visible = this.count > 0;
    if (this.count > 0) {
      this.mesh.instanceMatrix.needsUpdate = true;
      this.mesh.instanceColor!.needsUpdate = true;
      this.alphaAttr.needsUpdate = true;
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Rigid debris: tumbling instanced chunks with orientation-aware ground contact
// ---------------------------------------------------------------------------------------------

class RigidPool {
  public readonly mesh: THREE.InstancedMesh;
  private readonly cap: number;
  private count = 0;
  private readonly hx: number;
  private readonly hy: number;
  private readonly hz: number;
  private readonly p: Float32Array; // xyz
  private readonly v: Float32Array; // xyz
  private readonly q: Float32Array; // xyzw
  private readonly w: Float32Array; // angular velocity xyz (rad/s)
  private readonly s: Float32Array; // scale xyz
  private readonly col: Float32Array; // rgb
  private readonly life: Float32Array;
  private readonly ground: Float32Array;
  private readonly colArr: Float32Array;
  private readonly tmpM = new THREE.Matrix4();
  private readonly tmpP = new THREE.Vector3();
  private readonly tmpQ = new THREE.Quaternion();
  private readonly tmpS = new THREE.Vector3();
  private readonly tmpE = new THREE.Euler();

  /** halfX/Y/Z: geometry-local half extents (unscaled) used for ground contact. */
  constructor(
    geometry: THREE.BufferGeometry,
    material: THREE.Material,
    cap: number,
    halfX: number,
    halfY: number,
    halfZ: number
  ) {
    this.cap = cap;
    this.hx = halfX;
    this.hy = halfY;
    this.hz = halfZ;
    this.p = new Float32Array(cap * 3);
    this.v = new Float32Array(cap * 3);
    this.q = new Float32Array(cap * 4);
    this.w = new Float32Array(cap * 3);
    this.s = new Float32Array(cap * 3);
    this.col = new Float32Array(cap * 3);
    this.life = new Float32Array(cap);
    this.ground = new Float32Array(cap);

    this.mesh = new THREE.InstancedMesh(geometry, material, cap);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3), 3);
    this.mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = true;
    this.mesh.count = 0;
    this.mesh.visible = false;
    this.colArr = this.mesh.instanceColor.array as Float32Array;
  }

  public spawn(
    x: number, y: number, z: number,
    vx: number, vy: number, vz: number,
    sx: number, sy: number, sz: number,
    wx: number, wy: number, wz: number,
    life: number, ground: number,
    r: number, g: number, b: number
  ): void {
    if (this.count >= this.cap) return;
    const i = this.count++;
    const i3 = i * 3;
    const i4 = i * 4;
    this.p[i3] = x; this.p[i3 + 1] = y; this.p[i3 + 2] = z;
    this.v[i3] = vx; this.v[i3 + 1] = vy; this.v[i3 + 2] = vz;
    this.s[i3] = sx; this.s[i3 + 1] = sy; this.s[i3 + 2] = sz;
    this.w[i3] = wx; this.w[i3 + 1] = wy; this.w[i3 + 2] = wz;
    this.col[i3] = r; this.col[i3 + 1] = g; this.col[i3 + 2] = b;
    // Random initial orientation
    this.tmpQ.setFromEuler(this.tmpE.set(rand(0, 6.283), rand(0, 6.283), rand(0, 6.283)));
    this.q[i4] = this.tmpQ.x; this.q[i4 + 1] = this.tmpQ.y;
    this.q[i4 + 2] = this.tmpQ.z; this.q[i4 + 3] = this.tmpQ.w;
    this.life[i] = life;
    this.ground[i] = ground;
  }

  private copy(dst: number, src: number): void {
    const d3 = dst * 3, s3 = src * 3, d4 = dst * 4, s4 = src * 4;
    for (let k = 0; k < 3; k++) {
      this.p[d3 + k] = this.p[s3 + k];
      this.v[d3 + k] = this.v[s3 + k];
      this.w[d3 + k] = this.w[s3 + k];
      this.s[d3 + k] = this.s[s3 + k];
      this.col[d3 + k] = this.col[s3 + k];
    }
    for (let k = 0; k < 4; k++) this.q[d4 + k] = this.q[s4 + k];
    this.life[dst] = this.life[src];
    this.ground[dst] = this.ground[src];
  }

  public update(dt: number): void {
    const groundFric = Math.exp(-6 * dt);
    const groundSpin = Math.exp(-7 * dt);
    const airSpin = Math.exp(-0.25 * dt);
    let i = 0;
    while (i < this.count) {
      this.life[i] -= dt;
      if (this.life[i] <= 0) {
        this.copy(i, --this.count);
        continue;
      }
      const i3 = i * 3;
      const i4 = i * 4;

      // Linear
      this.v[i3 + 1] -= GRAVITY * dt;
      this.p[i3] += this.v[i3] * dt;
      this.p[i3 + 1] += this.v[i3 + 1] * dt;
      this.p[i3 + 2] += this.v[i3 + 2] * dt;

      // Angular: q += 0.5 * dt * (w ⊗ q)
      const wx = this.w[i3], wy = this.w[i3 + 1], wz = this.w[i3 + 2];
      let qx = this.q[i4], qy = this.q[i4 + 1], qz = this.q[i4 + 2], qw = this.q[i4 + 3];
      const h = 0.5 * dt;
      const nx = qx + h * (wx * qw + wy * qz - wz * qy);
      const ny = qy + h * (wy * qw + wz * qx - wx * qz);
      const nz = qz + h * (wz * qw + wx * qy - wy * qx);
      const nw = qw + h * (-wx * qx - wy * qy - wz * qz);
      const ql = Math.sqrt(nx * nx + ny * ny + nz * nz + nw * nw) || 1;
      qx = nx / ql; qy = ny / ql; qz = nz / ql; qw = nw / ql;
      this.q[i4] = qx; this.q[i4 + 1] = qy; this.q[i4 + 2] = qz; this.q[i4 + 3] = qw;

      // Lowest vertical extent of the oriented box (y-row of rotation matrix · half extents)
      const sx = this.s[i3], sy = this.s[i3 + 1], sz = this.s[i3 + 2];
      const r10 = 2 * (qx * qy + qw * qz);
      const r11 = 1 - 2 * (qx * qx + qz * qz);
      const r12 = 2 * (qy * qz - qw * qx);
      const ext = Math.abs(r10) * this.hx * sx + Math.abs(r11) * this.hy * sy + Math.abs(r12) * this.hz * sz;
      const floorY = this.ground[i] + ext;

      let spinDamp = airSpin;
      if (this.p[i3 + 1] <= floorY) {
        this.p[i3 + 1] = floorY;
        const vy = this.v[i3 + 1];
        if (vy < -1.2) {
          // Bounce: lose energy, scramble the tumble a little
          this.v[i3 + 1] = -vy * 0.3;
          this.v[i3] *= 0.72;
          this.v[i3 + 2] *= 0.72;
          this.w[i3] = this.w[i3] * 0.65 + rand(-3, 3);
          this.w[i3 + 1] *= 0.65;
          this.w[i3 + 2] = this.w[i3 + 2] * 0.65 + rand(-3, 3);
        } else {
          // Sliding / settling
          this.v[i3 + 1] = 0;
          this.v[i3] *= groundFric;
          this.v[i3 + 2] *= groundFric;
          spinDamp = groundSpin;
        }
      }
      this.w[i3] *= spinDamp;
      this.w[i3 + 1] *= spinDamp;
      this.w[i3 + 2] *= spinDamp;

      // Fade by shrinking over the last 0.8 s (opaque lit material)
      const fade = Math.min(1, this.life[i] / 0.8);
      this.tmpP.set(this.p[i3], this.p[i3 + 1], this.p[i3 + 2]);
      this.tmpQ.set(qx, qy, qz, qw);
      this.tmpS.set(sx * fade, sy * fade, sz * fade);
      this.tmpM.compose(this.tmpP, this.tmpQ, this.tmpS);
      this.mesh.setMatrixAt(i, this.tmpM);
      this.colArr[i3] = this.col[i3];
      this.colArr[i3 + 1] = this.col[i3 + 1];
      this.colArr[i3 + 2] = this.col[i3 + 2];
      i++;
    }
    this.mesh.count = this.count;
    this.mesh.visible = this.count > 0;
    if (this.count > 0) {
      this.mesh.instanceMatrix.needsUpdate = true;
      this.mesh.instanceColor!.needsUpdate = true;
    }
  }
}

function createShardGeometry(): THREE.BufferGeometry {
  const pts: [number, number][] = [
    [-0.5, -0.18], [-0.12, -0.5], [0.08, -0.22], [0.5, -0.34], [0.32, 0.05],
    [0.46, 0.4], [0.02, 0.26], [-0.3, 0.5], [-0.22, 0.1],
  ];
  const shape = new THREE.Shape(pts.map(([x, y]) => new THREE.Vector2(x, y)));
  const g = new THREE.ExtrudeGeometry(shape, { depth: 0.04, bevelEnabled: false });
  g.translate(0, 0, -0.02);
  return g;
}

// ---------------------------------------------------------------------------------------------
// Skidmarks: 400-quad ring buffer ribbon laid on tarmac
// ---------------------------------------------------------------------------------------------

const SKID_QUADS = 400;
const SKID_MIN_SEG = 0.45; // m

class SkidMarks {
  public readonly mesh: THREE.Mesh;
  private readonly geo: THREE.BufferGeometry;
  private readonly pos: Float32Array;
  private readonly col: Float32Array;
  private readonly quadAlpha = new Float32Array(SKID_QUADS);
  private head = 0;
  private filled = 0;
  private dirty = false;

  // Per-wheel ribbon state
  private readonly active = [false, false, false, false];
  private readonly hasEdges = [false, false, false, false];
  private readonly cx = new Float32Array(4);
  private readonly cz = new Float32Array(4);
  private readonly lx = new Float32Array(4);
  private readonly lz = new Float32Array(4);
  private readonly rx = new Float32Array(4);
  private readonly rz = new Float32Array(4);

  constructor() {
    this.pos = new Float32Array(SKID_QUADS * 4 * 3);
    this.col = new Float32Array(SKID_QUADS * 4 * 4);
    const idx = new Uint16Array(SKID_QUADS * 6);
    for (let q = 0; q < SKID_QUADS; q++) {
      const v = q * 4;
      const o = q * 6;
      idx[o] = v; idx[o + 1] = v + 1; idx[o + 2] = v + 2;
      idx[o + 3] = v + 2; idx[o + 4] = v + 1; idx[o + 5] = v + 3;
    }
    this.geo = new THREE.BufferGeometry();
    const posAttr = new THREE.BufferAttribute(this.pos, 3);
    posAttr.setUsage(THREE.DynamicDrawUsage);
    const colAttr = new THREE.BufferAttribute(this.col, 4);
    colAttr.setUsage(THREE.DynamicDrawUsage);
    this.geo.setAttribute('position', posAttr);
    this.geo.setAttribute('color', colAttr);
    this.geo.setIndex(new THREE.BufferAttribute(idx, 1));
    this.geo.setDrawRange(0, 0);

    const mat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      vertexColors: true,
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
      side: THREE.FrontSide,
    });
    this.mesh = new THREE.Mesh(this.geo, mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 1;
  }

  public clear(): void {
    this.head = 0;
    this.filled = 0;
    this.dirty = false;
    for (let w = 0; w < 4; w++) {
      this.active[w] = false;
      this.hasEdges[w] = false;
    }
    this.geo.setDrawRange(0, 0);
  }

  /** Break the ribbon for a wheel (condition stopped). */
  public release(w: number): void {
    this.active[w] = false;
    this.hasEdges[w] = false;
  }

  public feed(w: number, x: number, y: number, z: number, intensity: number): void {
    if (!this.active[w]) {
      this.active[w] = true;
      this.hasEdges[w] = false;
      this.cx[w] = x;
      this.cz[w] = z;
      return;
    }
    const dx = x - this.cx[w];
    const dz = z - this.cz[w];
    const len = Math.sqrt(dx * dx + dz * dz);
    if (len > 6) {
      // Teleport / reset: restart ribbon
      this.hasEdges[w] = false;
      this.cx[w] = x;
      this.cz[w] = z;
      return;
    }
    if (len < SKID_MIN_SEG) return;

    const hw = SKID_HALF_WIDTH[w];
    const px = (-dz / len) * hw;
    const pz = (dx / len) * hw;
    if (!this.hasEdges[w]) {
      this.lx[w] = this.cx[w] + px; this.lz[w] = this.cz[w] + pz;
      this.rx[w] = this.cx[w] - px; this.rz[w] = this.cz[w] - pz;
      this.hasEdges[w] = true;
    }
    const nlx = x + px, nlz = z + pz;
    const nrx = x - px, nrz = z - pz;
    this.addQuad(this.lx[w], this.lz[w], this.rx[w], this.rz[w], nlx, nlz, nrx, nrz, y, 0.32 + 0.48 * clamp01(intensity));
    this.lx[w] = nlx; this.lz[w] = nlz;
    this.rx[w] = nrx; this.rz[w] = nrz;
    this.cx[w] = x;
    this.cz[w] = z;
  }

  private addQuad(
    ax: number, az: number, bx: number, bz: number,
    cx: number, cz: number, dx: number, dz: number,
    y: number, alpha: number
  ): void {
    const q = this.head;
    const o = q * 12;
    // Slots: 0=a(prevL) 1=b(prevR) 2=c(curL) 3=d(curR); triangles (0,1,2), (2,1,3).
    // Ensure strictly upward (+Y) winding: normal.y of (v1-v0)x(v2-v0) must be > 0.
    const ny = (cx - ax) * (bz - az) - (bx - ax) * (cz - az);
    let s1x = bx, s1z = bz, s2x = cx, s2z = cz;
    if (ny < 0) {
      s1x = cx; s1z = cz; s2x = bx; s2z = bz;
    }
    const p = this.pos;
    p[o] = ax; p[o + 1] = y; p[o + 2] = az;
    p[o + 3] = s1x; p[o + 4] = y; p[o + 5] = s1z;
    p[o + 6] = s2x; p[o + 7] = y; p[o + 8] = s2z;
    p[o + 9] = dx; p[o + 10] = y; p[o + 11] = dz;
    this.quadAlpha[q] = alpha;

    this.head = (this.head + 1) % SKID_QUADS;
    if (this.filled < SKID_QUADS) this.filled++;
    this.dirty = true;
  }

  public flush(): void {
    if (!this.dirty) return;
    this.dirty = false;
    // Fade the oldest 40% of the ring smoothly toward zero before they are overwritten.
    const fadeStart = SKID_QUADS * 0.6;
    const fadeSpan = SKID_QUADS - fadeStart;
    const c = this.col;
    for (let q = 0; q < this.filled; q++) {
      const rank = (this.head - 1 - q + SKID_QUADS) % SKID_QUADS; // 0 = newest
      let f = 1;
      if (rank > fadeStart) {
        const k = clamp01(1 - (rank - fadeStart) / fadeSpan);
        f = k * k * (3 - 2 * k);
      }
      const a = this.quadAlpha[q] * f;
      for (let v = 0; v < 4; v++) {
        const o = (q * 4 + v) * 4;
        c[o] = 0.03; c[o + 1] = 0.03; c[o + 2] = 0.034; c[o + 3] = a;
      }
    }
    this.geo.setDrawRange(0, this.filled * 6);
    (this.geo.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    (this.geo.getAttribute('color') as THREE.BufferAttribute).needsUpdate = true;
  }
}

// ---------------------------------------------------------------------------------------------
// Incandescent Impact Flash: brief additive fiery orange-white flash burst at barrier contact
// ---------------------------------------------------------------------------------------------

function createFlashTexture(): THREE.DataTexture {
  const size = 64;
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = (x + 0.5) / size - 0.5;
      const v = (y + 0.5) / size - 0.5;
      const r = Math.sqrt(u * u + v * v) * 2;
      const core = Math.exp(-r * r * 7.5);
      const halo = Math.exp(-r * r * 2.2) * 0.55;
      const edge = clamp01(1 - r);
      const a = clamp01((core + halo) * edge);
      const o = (y * size + x) * 4;
      data[o] = 255;
      data[o + 1] = Math.round(clamp01(0.5 + 0.5 * core) * 255);
      data[o + 2] = Math.round(clamp01(0.12 + 0.88 * core * core) * 255);
      data[o + 3] = Math.round(a * 255);
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

class ImpactFlashPool {
  public readonly mesh: THREE.InstancedMesh;
  private readonly cap: number;
  private count = 0;
  private readonly px: Float32Array;
  private readonly py: Float32Array;
  private readonly pz: Float32Array;
  private readonly life: Float32Array;
  private readonly maxLife: Float32Array;
  private readonly size0: Float32Array;
  private readonly size1: Float32Array;
  private readonly alphaAttr: THREE.InstancedBufferAttribute;
  private readonly matArr: Float32Array;
  private readonly colArr: Float32Array;
  private readonly alphaArr: Float32Array;

  constructor(cap: number) {
    this.cap = cap;
    this.px = new Float32Array(cap);
    this.py = new Float32Array(cap);
    this.pz = new Float32Array(cap);
    this.life = new Float32Array(cap);
    this.maxLife = new Float32Array(cap);
    this.size0 = new Float32Array(cap);
    this.size1 = new Float32Array(cap);

    const geo = new THREE.PlaneGeometry(1, 1);
    this.alphaAttr = new THREE.InstancedBufferAttribute(new Float32Array(cap), 1);
    this.alphaAttr.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('instanceAlpha', this.alphaAttr);

    const mat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      map: createFlashTexture(),
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      toneMapped: false,
      fog: false,
    });
    mat.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          '#include <common>\nattribute float instanceAlpha;\nvarying float vInstAlpha;'
        )
        .replace(
          '#include <project_vertex>',
          [
            'vInstAlpha = instanceAlpha;',
            'vec4 mvPosition = modelViewMatrix * vec4( instanceMatrix[3].xyz, 1.0 );',
            'mvPosition.xy += mat2( instanceMatrix[0].xy, instanceMatrix[1].xy ) * transformed.xy;',
            'gl_Position = projectionMatrix * mvPosition;',
          ].join('\n')
        );
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying float vInstAlpha;')
        .replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.a *= vInstAlpha;');
    };
    mat.customProgramCacheKey = () => 'vfx-impact-flash-v1';

    this.mesh = new THREE.InstancedMesh(geo, mat, cap);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3), 3);
    this.mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 4;
    this.mesh.count = 0;
    this.mesh.visible = false;
    this.matArr = this.mesh.instanceMatrix.array as Float32Array;
    this.colArr = this.mesh.instanceColor.array as Float32Array;
    this.alphaArr = this.alphaAttr.array as Float32Array;
  }

  public spawn(x: number, y: number, z: number, life: number, size0: number, size1: number): void {
    const i = this.count < this.cap ? this.count++ : 0;
    this.px[i] = x; this.py[i] = y; this.pz[i] = z;
    this.life[i] = life; this.maxLife[i] = life;
    this.size0[i] = size0; this.size1[i] = size1;
  }

  private copy(dst: number, src: number): void {
    this.px[dst] = this.px[src]; this.py[dst] = this.py[src]; this.pz[dst] = this.pz[src];
    this.life[dst] = this.life[src]; this.maxLife[dst] = this.maxLife[src];
    this.size0[dst] = this.size0[src]; this.size1[dst] = this.size1[src];
  }

  public update(dt: number): void {
    const m = this.matArr;
    const c = this.colArr;
    const al = this.alphaArr;
    let i = 0;
    while (i < this.count) {
      this.life[i] -= dt;
      if (this.life[i] <= 0) {
        this.copy(i, --this.count);
        continue;
      }
      const lf = this.life[i] / this.maxLife[i];
      const age = 1 - lf;
      const s = this.size0[i] + (this.size1[i] - this.size0[i]) * (1 - lf * lf);
      const o = i * 16;
      m[o] = s; m[o + 1] = 0; m[o + 2] = 0; m[o + 3] = 0;
      m[o + 4] = 0; m[o + 5] = s; m[o + 6] = 0; m[o + 7] = 0;
      m[o + 8] = 0; m[o + 9] = 0; m[o + 10] = 1; m[o + 11] = 0;
      m[o + 12] = this.px[i]; m[o + 13] = this.py[i]; m[o + 14] = this.pz[i]; m[o + 15] = 1;

      const b = 1.65 * Math.pow(lf, 0.75);
      const co = i * 3;
      c[co] = b;
      c[co + 1] = (0.42 + 0.56 * lf) * b;
      c[co + 2] = (0.08 + 0.85 * lf * lf) * b;
      al[i] = clamp01((age < 0.08 ? age / 0.08 : 1) * Math.pow(lf, 1.35));
      i++;
    }
    this.mesh.count = this.count;
    this.mesh.visible = this.count > 0;
    if (this.count > 0) {
      this.mesh.instanceMatrix.needsUpdate = true;
      this.mesh.instanceColor!.needsUpdate = true;
      this.alphaAttr.needsUpdate = true;
    }
  }
}

// ---------------------------------------------------------------------------------------------
// VFXManager
// ---------------------------------------------------------------------------------------------

export class VFXManager {
  public readonly group: THREE.Group;

  private readonly sparks: SparkPool;
  private readonly dust: DustPool;
  private readonly flashes: ImpactFlashPool;
  private readonly skids: SkidMarks;
  private readonly carbonShards: RigidPool;
  private readonly paintShards: RigidPool;
  private readonly wingPlanes: RigidPool;
  private readonly endplates: RigidPool;
  private readonly noses: RigidPool;
  private readonly tires: RigidPool;

  private floorSparkAccum = 0;
  private kerbSparkAccum = 0;
  private damageSparkAccum = 0;
  private dustAccum = [0, 0];
  private bottomingTimer = 0.8;
  private bottomingBurst = 0;

  constructor() {
    this.group = new THREE.Group();
    this.group.name = 'VFXManager';

    this.skids = new SkidMarks();
    this.sparks = new SparkPool(1350);
    this.dust = new DustPool(480);
    this.flashes = new ImpactFlashPool(10);

    const carbonMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.78, metalness: 0.12 });
    const paintMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.32, metalness: 0.35 });
    const rubberMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.92, metalness: 0 });

    const shardGeo = createShardGeometry();
    this.carbonShards = new RigidPool(shardGeo, carbonMat, 110, 0.5, 0.5, 0.02);
    this.paintShards = new RigidPool(shardGeo, paintMat, 70, 0.5, 0.5, 0.02);

    this.wingPlanes = new RigidPool(new THREE.BoxGeometry(1.0, 0.03, 0.34), paintMat, 8, 0.5, 0.015, 0.17);
    this.endplates = new RigidPool(new THREE.BoxGeometry(0.025, 0.3, 0.46), carbonMat, 8, 0.0125, 0.15, 0.23);
    const noseGeo = new THREE.ConeGeometry(0.17, 1.0, 12);
    noseGeo.rotateX(-Math.PI / 2); // tip toward -Z
    this.noses = new RigidPool(noseGeo, paintMat, 3, 0.17, 0.17, 0.5);
    const tireGeo = new THREE.CylinderGeometry(0.36, 0.36, 0.32, 20);
    tireGeo.rotateZ(Math.PI / 2); // axle along X
    this.tires = new RigidPool(tireGeo, rubberMat, 4, 0.16, 0.36, 0.36);

    this.group.add(
      this.skids.mesh,
      this.dust.mesh,
      this.sparks.mesh,
      this.flashes.mesh,
      this.carbonShards.mesh,
      this.paintShards.mesh,
      this.wingPlanes.mesh,
      this.endplates.mesh,
      this.noses.mesh,
      this.tires.mesh
    );
  }

  public update(t: CarTelemetry, dt: number): void {
    dt = Math.min(Math.max(dt, 0), 0.05);

    const cosY = Math.cos(t.yaw);
    const sinY = Math.sin(t.yaw);
    const fwdX = -sinY;
    const fwdZ = -cosY;
    const rightX = cosY;
    const rightZ = -sinY;
    const carVx = fwdX * t.speedMs;
    const carVz = fwdZ * t.speedMs;

    this.updateSkids(t, cosY, sinY);
    this.spawnFloorSparks(t, dt, cosY, sinY, carVx, carVz, rightX, rightZ);
    this.spawnDust(t, dt, cosY, sinY, carVx, carVz, rightX, rightZ);

    this.sparks.update(dt);
    this.dust.update(dt);
    this.flashes.update(dt);
    this.carbonShards.update(dt);
    this.paintShards.update(dt);
    this.wingPlanes.update(dt);
    this.endplates.update(dt);
    this.noses.update(dt);
    this.tires.update(dt);
  }

  public clearSkids(): void {
    this.skids.clear();
  }

  public triggerCrashBurst(params: CrashBurstParams): void {
    const sev = clamp01(params.severity);
    const ox = params.worldX;
    const oy = params.worldY;
    const oz = params.worldZ;
    const ground = oy + 0.05;
    const cvx = params.carVx;
    const cvz = params.carVz;

    let nx = params.normalX;
    let nz = params.normalZ;
    let nl = Math.sqrt(nx * nx + nz * nz);
    if (nl < 1e-4) {
      // Fall back to opposite of car travel
      nx = -cvx; nz = -cvz;
      nl = Math.sqrt(nx * nx + nz * nz);
      if (nl < 1e-4) { nx = 0; nz = 1; nl = 1; }
    }
    nx /= nl; nz /= nl;
    const tx = -nz; // tangent along barrier
    const tz = nx;
    const power = 0.5 + sev;

    // --- Carbon fibre + painted bodywork shards (30..60) ---
    const shardCount = Math.round(30 + 30 * sev);
    for (let k = 0; k < shardCount; k++) {
      const out = rand(2.5, 9.5) * power;
      const tan = rand(-4, 4) * power;
      const carry = rand(0.2, 0.55);
      const s = 0.06 + Math.pow(Math.random(), 2) * 0.26;
      const painted = Math.random() < 0.38;
      const pool = painted ? this.paintShards : this.carbonShards;
      let r: number, g: number, b: number;
      if (painted) {
        r = rand(0.5, 0.62); g = rand(0.005, 0.02); b = rand(0.02, 0.04);
      } else {
        const gray = rand(0.018, 0.04);
        r = gray; g = gray; b = gray * 1.12;
      }
      pool.spawn(
        ox + rand(-0.6, 0.6), oy + rand(0.2, 0.8), oz + rand(-0.6, 0.6),
        nx * out + tx * tan + cvx * carry,
        rand(1.5, 7) * power,
        nz * out + tz * tan + cvz * carry,
        s * rand(0.6, 1.4), s * rand(0.6, 1.2), s,
        rand(-26, 26), rand(-26, 26), rand(-26, 26),
        rand(4.5, 8), ground,
        r, g, b
      );
    }

    // --- Incandescent barrier impact flash glow (white-hot -> fiery orange) ---
    this.flashes.spawn(
      ox + nx * 0.18,
      oy + 0.38,
      oz + nz * 0.18,
      0.11 + 0.08 * sev,
      0.95 + 1.15 * sev,
      2.6 + 3.2 * sev
    );
    if (sev >= 0.45) {
      this.flashes.spawn(
        ox + nx * 0.35 + tx * rand(-0.4, 0.4),
        oy + rand(0.25, 0.65),
        oz + nz * 0.35 + tz * rand(-0.4, 0.4),
        0.13 + 0.09 * sev,
        0.75 + 0.9 * sev,
        2.1 + 2.6 * sev
      );
    }

    // --- High-intensity incandescent white/orange flash streaks off the barrier contact ---
    const flashStreakCount = Math.round(28 + 80 * sev);
    for (let k = 0; k < flashStreakCount; k++) {
      const spd = rand(10, 32) * (0.65 + 0.65 * sev);
      let dx = nx * 1.15 + rand(-0.85, 0.85) + tx * rand(-0.95, 0.95);
      let dy = rand(0.08, 0.95);
      let dz = nz * 1.15 + rand(-0.85, 0.85) + tz * rand(-0.95, 0.95);
      const dl = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1;
      dx /= dl; dy /= dl; dz /= dl;
      this.sparks.spawn(
        ox + rand(-0.25, 0.25), oy + rand(0.15, 0.6), oz + rand(-0.25, 0.25),
        dx * spd + cvx * 0.28, dy * spd, dz * spd + cvz * 0.28,
        rand(0.18, 0.52), ground, 2
      );
    }

    // --- Impact sparks: fierce orange-white fan off the barrier normal ---
    const sparkCount = Math.round(110 + 300 * sev);
    for (let k = 0; k < sparkCount; k++) {
      const spd = rand(5, 25) * (0.6 + 0.65 * sev);
      let dx = nx + rand(-0.9, 0.9) + tx * rand(-0.85, 0.85);
      let dy = rand(0.1, 1.15);
      let dz = nz + rand(-0.9, 0.9) + tz * rand(-0.85, 0.85);
      const dl = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1;
      dx /= dl; dy /= dl; dz /= dl;
      this.sparks.spawn(
        ox + rand(-0.32, 0.32), oy + rand(0.1, 0.62), oz + rand(-0.32, 0.32),
        dx * spd + cvx * 0.3, dy * spd, dz * spd + cvz * 0.3,
        rand(0.35, 1.15), ground, 1
      );
    }

    // --- Dense carbon-composite & TecPro dust cloud burst on barrier impact ---
    const cloudCount = Math.round(12 + 32 * sev);
    for (let k = 0; k < cloudCount; k++) {
      const out = rand(1.4, 7.5) * power;
      const tan = rand(-5.2, 5.2) * power;
      const carry = rand(0.14, 0.42);
      const isCarbonSoot = Math.random() < 0.72;
      let r: number, g: number, b: number;
      if (isCarbonSoot) {
        const dark = rand(0.06, 0.17);
        r = dark; g = dark * 1.0; b = dark * 1.08;
      } else {
        // Barrier ash / concrete / tire-wall dust puff
        const ash = rand(0.28, 0.46);
        r = ash; g = ash * 0.96; b = ash * 0.9;
      }
      this.dust.spawn(
        ox + nx * rand(0.1, 0.8) + tx * rand(-0.7, 0.7),
        oy + rand(0.18, 0.85),
        oz + nz * rand(0.1, 0.8) + tz * rand(-0.7, 0.7),
        nx * out + tx * tan + cvx * carry,
        rand(1.4, 5.2) * (0.65 + 0.65 * sev),
        nz * out + tz * tan + cvz * carry,
        rand(0.85, 1.95) * (0.8 + 0.45 * sev),
        rand(0.45, 0.9) * (0.8 + 0.4 * sev),
        rand(2.0, 4.2) * (0.75 + 0.55 * sev),
        rand(0.46, 0.78) * (0.65 + 0.35 * sev),
        ground,
        r, g, b
      );
    }

    // --- Large unmistakable detached-part chunks ---
    const parts = params.detachedParts;
    if (!parts || parts.length === 0) return;
    const launchChunk = (pool: RigidPool, side: number, scale: number, r: number, g: number, b: number): void => {
      const out = rand(4, 9) * power;
      const carry = rand(0.35, 0.6);
      pool.spawn(
        ox + tx * side * 0.5 + rand(-0.2, 0.2), oy + rand(0.3, 0.6), oz + tz * side * 0.5 + rand(-0.2, 0.2),
        nx * out + tx * side * rand(1, 4) + cvx * carry,
        rand(4, 9) * (0.6 + sev),
        nz * out + tz * side * rand(1, 4) + cvz * carry,
        scale, scale, scale,
        rand(-16, 16), rand(-12, 12), rand(-16, 16),
        rand(9, 12), ground,
        r, g, b
      );
    };
    const CR = 0.56, CG = 0.012, CB = 0.03; // crimson (linear)
    const KC = 0.028; // carbon (linear)
    for (const part of parts) {
      switch (part) {
        case 'frontWingLeft':
        case 'frontWingRight': {
          const side = part === 'frontWingLeft' ? -1 : 1;
          launchChunk(this.wingPlanes, side, rand(0.85, 1.0), CR, CG, CB);
          launchChunk(this.wingPlanes, side, rand(0.55, 0.75), KC, KC, KC * 1.1);
          launchChunk(this.endplates, side, 1, KC, KC, KC * 1.1);
          break;
        }
        case 'noseCone':
          launchChunk(this.noses, 0, 1, CR, CG, CB);
          break;
        case 'rearWing':
          launchChunk(this.wingPlanes, 0, 1.05, KC, KC, KC * 1.1);
          launchChunk(this.endplates, -1, 1.1, CR, CG, CB);
          launchChunk(this.endplates, 1, 1.1, CR, CG, CB);
          break;
        case 'sidepodLeft':
        case 'sidepodRight': {
          const side = part === 'sidepodLeft' ? -1 : 1;
          launchChunk(this.wingPlanes, side, 0.95, CR, CG, CB);
          launchChunk(this.endplates, side, 0.9, KC, KC, KC * 1.1);
          break;
        }
        case 'wheelFL':
        case 'wheelFR':
        case 'wheelRL':
        case 'wheelRR': {
          const side = part === 'wheelFL' || part === 'wheelRL' ? -1 : 1;
          launchChunk(this.tires, side, 1, 0.018, 0.018, 0.018);
          launchChunk(this.endplates, side, 0.8, KC, KC, KC * 1.1); // suspension/fairing fragment
          break;
        }
        default:
          break;
      }
    }
  }

  // -------------------------------------------------------------------------------------------

  private updateSkids(t: CarTelemetry, cosY: number, sinY: number): void {
    const groundY = t.y + 0.035;
    for (let w = 0; w < 4; w++) {
      const wh = t.wheels[w];
      const isFront = w < 2;
      const slip = Math.abs(wh.slipAngleRad);
      let intensity = 0;
      if (wh.locked && t.speedMs > 2) intensity = Math.max(intensity, isFront ? 1 : 0.85);
      if (!isFront && wh.spinning && t.speedMs > 1) intensity = Math.max(intensity, 0.85);
      if (slip > 0.14 && t.speedMs > 12) intensity = Math.max(intensity, clamp01((slip - 0.14) / 0.18 + 0.35));

      if (intensity <= 0 || t.offTrack) {
        this.skids.release(w);
        continue;
      }
      const lx = WHEEL_LX[w];
      const lz = WHEEL_LZ[w];
      const x = t.x + lx * cosY + lz * sinY;
      const z = t.z - lx * sinY + lz * cosY;
      this.skids.feed(w, x, groundY, z, intensity);
    }
    this.skids.flush();
  }

  private spawnFloorSparks(
    t: CarTelemetry, dt: number, cosY: number, sinY: number,
    carVx: number, carVz: number, rightX: number, rightZ: number
  ): void {
    // Ground-effect bottoming: intermittent bursts from the rear plank above 225 km/h
    if (t.speedKmh > 225) {
      if (this.bottomingBurst > 0) {
        this.bottomingBurst -= dt;
        this.floorSparkAccum += dt * (220 + (t.speedKmh - 225) * 2.5);
      } else {
        this.bottomingTimer -= dt;
        if (this.bottomingTimer <= 0) {
          this.bottomingBurst = rand(0.06, 0.2);
          this.bottomingTimer = rand(0.3, 1.6) / (1 + (t.speedKmh - 225) / 80);
        }
      }
    } else {
      this.bottomingBurst = 0;
      this.floorSparkAccum = 0;
    }

    // Kerb strike: intense continuous shower
    const kerbStrike = t.onKerb && t.speedMs > 28;
    if (kerbStrike) {
      this.kerbSparkAccum += dt * (260 + (t.speedMs - 28) * 9 + t.kerbVibration * 200);
    } else {
      this.kerbSparkAccum = 0;
    }

    // Kerb side bias from which wheels are on the kerb
    let kerbBias = 0;
    if (t.wheels[0].onKerb || t.wheels[2].onKerb) kerbBias -= 0.25;
    if (t.wheels[1].onKerb || t.wheels[3].onKerb) kerbBias += 0.25;

    // Scraping broken corner / detached wheel / hanging front wing sparks
    const dmg = t.damage;
    const anyWheelOff = dmg.wheelDetachedFL || dmg.wheelDetachedFR || dmg.wheelDetachedRL || dmg.wheelDetachedRR;
    const anyHanging = dmg.hangingWingLeft > 0.3 || dmg.hangingWingRight > 0.3;
    if ((anyWheelOff || anyHanging) && t.speedMs > 5) {
      this.damageSparkAccum += dt * (95 + t.speedMs * 7.5) * (anyWheelOff ? 1.25 : 0.65);
    } else {
      this.damageSparkAccum = 0;
    }

    const ground = t.y + 0.03;
    while (this.floorSparkAccum >= 1) {
      this.floorSparkAccum -= 1;
      this.emitFloorSpark(t, cosY, sinY, carVx, carVz, rightX, rightZ, ground, 0, 3.2);
    }
    while (this.kerbSparkAccum >= 1) {
      this.kerbSparkAccum -= 1;
      this.emitFloorSpark(t, cosY, sinY, carVx, carVz, rightX, rightZ, ground, kerbBias, 4.8);
    }
    while (this.damageSparkAccum >= 1) {
      this.damageSparkAccum -= 1;
      let biasX = 0;
      if (dmg.wheelDetachedFL || dmg.wheelDetachedRL || dmg.hangingWingLeft > 0.3) biasX -= 0.45;
      if (dmg.wheelDetachedFR || dmg.wheelDetachedRR || dmg.hangingWingRight > 0.3) biasX += 0.45;
      this.emitFloorSpark(t, cosY, sinY, carVx, carVz, rightX, rightZ, ground, biasX, 4.4);
    }
  }

  private emitFloorSpark(
    t: CarTelemetry, cosY: number, sinY: number,
    carVx: number, carVz: number, rightX: number, rightZ: number,
    ground: number, biasX: number, upMax: number
  ): void {
    // Under the plank/skid blocks: rear half of the floor
    const lx = rand(-0.35, 0.35) + biasX;
    const lz = rand(0.2, 1.5);
    const x = t.x + lx * cosY + lz * sinY;
    const z = t.z - lx * sinY + lz * cosY;
    // Sparks keep only a fraction of car velocity -> stream backward relative to the car
    const carry = rand(0.15, 0.5);
    const lat = rand(-3, 3) + biasX * 6;
    this.sparks.spawn(
      x, t.y + 0.05, z,
      carVx * carry + rightX * lat,
      rand(0.6, upMax),
      carVz * carry + rightZ * lat,
      rand(0.22, 0.55), ground, 0
    );
  }

  private spawnDust(
    t: CarTelemetry, dt: number, cosY: number, sinY: number,
    carVx: number, carVz: number, rightX: number, rightZ: number
  ): void {
    if (!(t.offTrack && t.speedMs > 8)) {
      this.dustAccum[0] = 0;
      this.dustAccum[1] = 0;
      return;
    }
    const rate = 18 + t.speedMs * 1.1;
    const speedK = 0.6 + Math.min(1.2, t.speedMs / 60);
    const ground = t.y + 0.05;
    for (let k = 0; k < 2; k++) {
      this.dustAccum[k] += dt * rate;
      const side = k === 0 ? -1 : 1;
      while (this.dustAccum[k] >= 1) {
        this.dustAccum[k] -= 1;
        const lx = side * 0.84 + rand(-0.2, 0.2);
        const lz = 1.56 + rand(0.2, 0.6);
        const x = t.x + lx * cosY + lz * sinY;
        const z = t.z - lx * sinY + lz * cosY;
        const carry = rand(0.2, 0.5);
        const outward = side * rand(0.4, 2.4);
        // Warm sandy -> earthy (linear-ish)
        const m = Math.random();
        const r = 0.62 - 0.2 * m;
        const g = 0.5 - 0.18 * m;
        const b = 0.33 - 0.14 * m;
        this.dust.spawn(
          x, t.y + rand(0.12, 0.35), z,
          carVx * carry + rightX * outward + rand(-0.8, 0.8),
          rand(1.5, 4.5) * speedK,
          carVz * carry + rightZ * outward + rand(-0.8, 0.8),
          rand(0.9, 1.8), rand(0.35, 0.6), rand(1.6, 3.2) * speedK, rand(0.42, 0.65), ground,
          r, g, b
        );
      }
    }
  }
}
