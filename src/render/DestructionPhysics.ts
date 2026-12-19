import * as THREE from 'three';
import type { CarTelemetry } from '../sim/F1Physics';
import { DETACH_THRESHOLD, WHEEL_DETACH_THRESHOLD } from '../sim/DamageModel';

export type DestructionPartKind = 'frontWingHalf' | 'noseCone' | 'wheel' | 'rearWing' | 'sidepod';

export interface DetachedPartSpawnEvent {
  worldX: number;
  worldY: number;
  worldZ: number;
  normalX: number;
  normalZ: number;
  carVx: number;
  carVz: number;
  carYaw?: number;
  severity: number; // 0..1
  detachedParts: string[];
  /** Optional primary team livery hex color override (e.g. for an AI rival car). */
  liveryColor?: number;
}

const GRAVITY = 14.0; // m/s^2 snappy crash gravity
const BASE_RESTITUTION = 0.42;
const WHEEL_RESTITUTION = 0.54;
const MAX_ACTIVE_RIGID_PARTS = 28;
const SHRAPNEL_POOL_CAP = 20;
const SPARK_POOL_CAP = 420;
const PUFF_POOL_CAP = 190;
const FLAME_POOL_CAP = 72;

const WHEEL_LOCAL_POS: ReadonlyArray<readonly [number, number, number]> = [
  [-0.86, 0.36, -2.04], // FL
  [0.86, 0.36, -2.04], // FR
  [-0.84, 0.36, 1.56], // RL
  [0.84, 0.36, 1.56], // RR
];

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function rand(min: number, max: number): number {
  return min + Math.random() * (max - min);
}

// -----------------------------------------------------------------------------
// Procedural shared textures (puffs & flames)
// -----------------------------------------------------------------------------

function createSoftCloudTexture(): THREE.DataTexture {
  const size = 64;
  const data = new Uint8Array(size * size * 4);
  const blobs: ReadonlyArray<readonly [number, number, number]> = [
    [0.0, 0.0, 0.44],
    [-0.18, 0.12, 0.28],
    [0.2, 0.09, 0.27],
    [0.07, -0.19, 0.28],
    [-0.14, -0.15, 0.25],
    [0.02, 0.22, 0.23],
  ];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = (x + 0.5) / size - 0.5;
      const v = (y + 0.5) / size - 0.5;
      let a = 0;
      for (let b = 0; b < blobs.length; b++) {
        const bx = blobs[b][0];
        const by = blobs[b][1];
        const br = blobs[b][2];
        const d2 = ((u - bx) * (u - bx) + (v - by) * (v - by)) / (br * br);
        a += Math.exp(-d2 * 2.15);
      }
      const r = Math.sqrt(u * u + v * v) * 2;
      const edge = clamp01(1 - r);
      a = clamp01(a * 0.78) * edge * edge * (3 - 2 * edge);
      const o = (y * size + x) * 4;
      data[o] = 255;
      data[o + 1] = 255;
      data[o + 2] = 255;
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

function createFlameTexture(): THREE.DataTexture {
  const size = 64;
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = (x + 0.5) / size - 0.5;
      const v = (y + 0.5) / size; // 0 = bottom, 1 = top tip
      // Teardrop licking flame profile (wider near base, tapered toward top)
      const width = 0.42 * Math.sin(Math.pow(v, 0.65) * Math.PI);
      const dx = width > 1e-4 ? u / width : 10;
      const core = Math.exp(-dx * dx * 2.2) * Math.sin(v * Math.PI);
      const hotCore = Math.exp(-(u * u * 18 + (v - 0.28) * (v - 0.28) * 9));
      const a = clamp01(core * 1.15);
      const o = (y * size + x) * 4;
      data[o] = 255;
      data[o + 1] = Math.round(clamp01(0.45 + hotCore * 0.55) * 255);
      data[o + 2] = Math.round(clamp01(0.08 + hotCore * 0.85) * 255);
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

function createSparkStreakGeometry(): THREE.BufferGeometry {
  const tail = 0.18;
  const positions = new Float32Array([
    -0.5, 0, 0, 0.5, 0, 0, 0.5 * tail, 0, -1, -0.5 * tail, 0, -1,
    0, -0.5, 0, 0, 0.5, 0, 0, 0.5 * tail, -1, 0, -0.5 * tail, -1,
  ]);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  g.setIndex([0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7]);
  return g;
}

function createShrapnelPlateGeometry(): THREE.BufferGeometry {
  const pts: ReadonlyArray<readonly [number, number]> = [
    [-0.14, -0.05],
    [-0.03, -0.14],
    [0.09, -0.1],
    [0.16, 0.02],
    [0.08, 0.13],
    [-0.06, 0.11],
    [-0.15, 0.04],
  ];
  const shape = new THREE.Shape(pts.map(([x, y]) => new THREE.Vector2(x, y)));
  const g = new THREE.ExtrudeGeometry(shape, { depth: 0.016, bevelEnabled: false });
  g.translate(0, 0, -0.008);
  return g;
}

// -----------------------------------------------------------------------------
// Pooled Billboard Puff Emitter (Steam & Dark Engine Smoke / Additive Fire)
// -----------------------------------------------------------------------------

class BillboardParticlePool {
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
  private readonly buoyancy: Float32Array;
  private readonly cr: Float32Array;
  private readonly cg: Float32Array;
  private readonly cb: Float32Array;
  private readonly alphaAttr: THREE.InstancedBufferAttribute;
  private readonly matArr: Float32Array;
  private readonly colArr: Float32Array;
  private readonly alphaArr: Float32Array;

  constructor(cap: number, texture: THREE.Texture, additive: boolean, renderOrder: number) {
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
    this.buoyancy = new Float32Array(cap);
    this.cr = new Float32Array(cap);
    this.cg = new Float32Array(cap);
    this.cb = new Float32Array(cap);

    const geo = new THREE.PlaneGeometry(1, 1);
    this.alphaAttr = new THREE.InstancedBufferAttribute(new Float32Array(cap), 1);
    this.alphaAttr.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('instanceAlpha', this.alphaAttr);

    const mat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      map: texture,
      transparent: true,
      depthWrite: false,
      blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
      toneMapped: !additive,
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
    mat.customProgramCacheKey = () => (additive ? 'destr-flame-bb-v1' : 'destr-puff-bb-v1');

    this.mesh = new THREE.InstancedMesh(geo, mat, cap);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3), 3);
    this.mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = renderOrder;
    this.mesh.count = 0;
    this.mesh.visible = false;
    this.matArr = this.mesh.instanceMatrix.array as Float32Array;
    this.colArr = this.mesh.instanceColor.array as Float32Array;
    this.alphaArr = this.alphaAttr.array as Float32Array;
  }

  public spawn(
    x: number,
    y: number,
    z: number,
    vx: number,
    vy: number,
    vz: number,
    life: number,
    size0: number,
    size1: number,
    alpha0: number,
    buoyancy: number,
    r: number,
    g: number,
    b: number,
    rotRateMax = 1.6
  ): void {
    let i: number;
    if (this.count < this.cap) {
      i = this.count++;
    } else {
      // Recycle oldest slot (slot 0) via swap-style overwrite of lowest remaining life
      let oldest = 0;
      let minL = this.life[0];
      for (let k = 1; k < this.count; k++) {
        if (this.life[k] < minL) {
          minL = this.life[k];
          oldest = k;
        }
      }
      i = oldest;
    }
    this.px[i] = x;
    this.py[i] = y;
    this.pz[i] = z;
    this.vx[i] = vx;
    this.vy[i] = vy;
    this.vz[i] = vz;
    this.life[i] = life;
    this.maxLife[i] = life;
    this.size0[i] = size0;
    this.size1[i] = size1;
    this.rot[i] = rotRateMax > 0 ? rand(0, Math.PI * 2) : rand(-0.22, 0.22);
    this.rotRate[i] = rand(-rotRateMax, rotRateMax);
    this.alpha0[i] = alpha0;
    this.buoyancy[i] = buoyancy;
    this.cr[i] = r;
    this.cg[i] = g;
    this.cb[i] = b;
  }

  private copy(dst: number, src: number): void {
    this.px[dst] = this.px[src];
    this.py[dst] = this.py[src];
    this.pz[dst] = this.pz[src];
    this.vx[dst] = this.vx[src];
    this.vy[dst] = this.vy[src];
    this.vz[dst] = this.vz[src];
    this.life[dst] = this.life[src];
    this.maxLife[dst] = this.maxLife[src];
    this.size0[dst] = this.size0[src];
    this.size1[dst] = this.size1[src];
    this.rot[dst] = this.rot[src];
    this.rotRate[dst] = this.rotRate[src];
    this.alpha0[dst] = this.alpha0[src];
    this.buoyancy[dst] = this.buoyancy[src];
    this.cr[dst] = this.cr[src];
    this.cg[dst] = this.cg[src];
    this.cb[dst] = this.cb[src];
  }

  public update(dt: number): void {
    const dragH = Math.exp(-2.1 * dt);
    const dragV = Math.exp(-1.1 * dt);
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
      this.vy[i] = this.vy[i] * dragV + this.buoyancy[i] * dt;
      this.px[i] += this.vx[i] * dt;
      this.py[i] += this.vy[i] * dt;
      this.pz[i] += this.vz[i] * dt;
      this.rot[i] += this.rotRate[i] * dt;

      const age = 1 - this.life[i] / this.maxLife[i];
      const grow = 1 - (1 - age) * (1 - age);
      const s = this.size0[i] + (this.size1[i] - this.size0[i]) * grow;
      const cs = Math.cos(this.rot[i]) * s;
      const sn = Math.sin(this.rot[i]) * s;
      const fadeIn = age < 0.12 ? age / 0.12 : 1;
      const fadeOut = Math.pow(1 - age, 1.5);

      const o = i * 16;
      m[o] = cs;
      m[o + 1] = sn;
      m[o + 2] = 0;
      m[o + 3] = 0;
      m[o + 4] = -sn;
      m[o + 5] = cs;
      m[o + 6] = 0;
      m[o + 7] = 0;
      m[o + 8] = 0;
      m[o + 9] = 0;
      m[o + 10] = 1;
      m[o + 11] = 0;
      m[o + 12] = this.px[i];
      m[o + 13] = this.py[i];
      m[o + 14] = this.pz[i];
      m[o + 15] = 1;

      const co = i * 3;
      c[co] = this.cr[i];
      c[co + 1] = this.cg[i];
      c[co + 2] = this.cb[i];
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

  public clear(): void {
    this.count = 0;
    this.mesh.count = 0;
    this.mesh.visible = false;
  }
}

// -----------------------------------------------------------------------------
// Pooled Bounce & Scraping Titanium Spark Emitter (1 draw call)
// -----------------------------------------------------------------------------

class DestructionSparkPool {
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
  private readonly hot: Float32Array; // 0 = titanium gold-white, 1 = fiery orange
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
    this.hot = new Float32Array(cap);

    const mat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      blending: THREE.AdditiveBlending,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false,
      fog: false,
    });
    this.mesh = new THREE.InstancedMesh(createSparkStreakGeometry(), mat, cap);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3), 3);
    this.mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 4;
    this.mesh.count = 0;
    this.mesh.visible = false;
    this.matArr = this.mesh.instanceMatrix.array as Float32Array;
    this.colArr = this.mesh.instanceColor.array as Float32Array;
  }

  public spawn(
    x: number,
    y: number,
    z: number,
    vx: number,
    vy: number,
    vz: number,
    life: number,
    ground: number,
    hot: number
  ): void {
    if (this.count >= this.cap) return;
    const i = this.count++;
    this.px[i] = x;
    this.py[i] = y;
    this.pz[i] = z;
    this.vx[i] = vx;
    this.vy[i] = vy;
    this.vz[i] = vz;
    this.life[i] = life;
    this.maxLife[i] = life;
    this.ground[i] = ground;
    this.hot[i] = hot;
  }

  private copy(dst: number, src: number): void {
    this.px[dst] = this.px[src];
    this.py[dst] = this.py[src];
    this.pz[dst] = this.pz[src];
    this.vx[dst] = this.vx[src];
    this.vy[dst] = this.vy[src];
    this.vz[dst] = this.vz[src];
    this.life[dst] = this.life[src];
    this.maxLife[dst] = this.maxLife[src];
    this.ground[dst] = this.ground[src];
    this.hot[dst] = this.hot[src];
  }

  public update(dt: number, groundYFn?: (x: number, z: number) => number): void {
    const drag = Math.exp(-1.1 * dt);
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
      const px = this.px[i] + vx * dt;
      let py = this.py[i] + vy * dt;
      const pz = this.pz[i] + vz * dt;
      const g = groundYFn ? groundYFn(px, pz) + 0.03 : this.ground[i];
      if (py < g) {
        py = g;
        if (vy < 0) vy = -vy * 0.36;
        vx *= 0.72;
        vz *= 0.72;
        this.life[i] -= 0.025;
      }
      this.px[i] = px;
      this.py[i] = py;
      this.pz[i] = pz;
      this.vx[i] = vx;
      this.vy[i] = vy;
      this.vz[i] = vz;

      const speed = Math.sqrt(vx * vx + vy * vy + vz * vz);
      let dx = 0;
      let dy = -1;
      let dz = 0;
      if (speed > 1e-3) {
        dx = vx / speed;
        dy = vy / speed;
        dz = vz / speed;
      }
      let sx = -dz;
      let sz = dx;
      let sl = Math.sqrt(sx * sx + sz * sz);
      if (sl < 1e-4) {
        sx = 1;
        sz = 0;
        sl = 1;
      }
      sx /= sl;
      sz /= sl;
      const ux = -sz * dy;
      const uy = sz * dx - sx * dz;
      const uz = sx * dy;

      const lf = this.life[i] / this.maxLife[i];
      const len = Math.min(0.75, Math.max(0.06, speed * 0.024));
      const w = 0.026 * (0.55 + 0.45 * lf);

      const o = i * 16;
      m[o] = sx * w;
      m[o + 1] = 0;
      m[o + 2] = sz * w;
      m[o + 3] = 0;
      m[o + 4] = ux * w;
      m[o + 5] = uy * w;
      m[o + 6] = uz * w;
      m[o + 7] = 0;
      m[o + 8] = dx * len;
      m[o + 9] = dy * len;
      m[o + 10] = dz * len;
      m[o + 11] = 0;
      m[o + 12] = px;
      m[o + 13] = py;
      m[o + 14] = pz;
      m[o + 15] = 1;

      const b = Math.min(1, lf * 2.5) * 1.45;
      const ht = this.hot[i];
      const co = i * 3;
      c[co] = b;
      c[co + 1] = (0.34 - 0.1 * ht + (0.62 - 0.04 * ht) * lf) * b;
      c[co + 2] = (0.05 + (0.72 - 0.35 * ht) * lf * lf) * b;
      i++;
    }
    this.mesh.count = this.count;
    this.mesh.visible = this.count > 0;
    if (this.count > 0) {
      this.mesh.instanceMatrix.needsUpdate = true;
      this.mesh.instanceColor!.needsUpdate = true;
    }
  }

  public clear(): void {
    this.count = 0;
    this.mesh.count = 0;
    this.mesh.visible = false;
  }
}

// -----------------------------------------------------------------------------
// Rigid-body slot definitions
// -----------------------------------------------------------------------------

interface RigidAssemblySlot {
  kind: DestructionPartKind;
  mesh: THREE.Group;
  paintMat: THREE.MeshStandardMaterial;
  active: boolean;
  age: number;
  maxLife: number;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  quat: THREE.Quaternion;
  angVel: THREE.Vector3;
  halfExtents: THREE.Vector3;
  groundFallbackY: number;
  restitution: number;
  bounces: number;
}

interface ShrapnelSlot {
  active: boolean;
  age: number;
  maxLife: number;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  quat: THREE.Quaternion;
  angVel: THREE.Vector3;
  scale: THREE.Vector3;
  color: THREE.Color;
  groundFallbackY: number;
}

// -----------------------------------------------------------------------------
// Multi-mesh 3D F1 Assembly Builders (pre-allocated in constructor)
// -----------------------------------------------------------------------------

interface SharedDestructionMaterials {
  carbon: THREE.MeshStandardMaterial;
  carbonGloss: THREE.MeshStandardMaterial;
  rubber: THREE.MeshStandardMaterial;
  rimMetal: THREE.MeshStandardMaterial;
  pirelliStripe: THREE.MeshStandardMaterial;
  goldAccent: THREE.MeshStandardMaterial;
  wheelNut: THREE.MeshStandardMaterial;
}

function buildFrontWingHalfAssembly(
  paintMat: THREE.MeshStandardMaterial,
  mats: SharedDestructionMaterials
): THREE.Group {
  const g = new THREE.Group();

  // Main carbon lower airfoil plane (swept multi-plane look)
  const mainPlane = new THREE.Mesh(new THREE.BoxGeometry(0.86, 0.026, 0.34), mats.carbon);
  mainPlane.position.set(0, -0.02, 0.02);
  mainPlane.rotation.y = 0.1;
  mainPlane.castShadow = true;
  g.add(mainPlane);

  // Secondary painted upper aero flap
  const flap1 = new THREE.Mesh(new THREE.BoxGeometry(0.8, 0.022, 0.16), paintMat);
  flap1.position.set(-0.02, 0.032, 0.09);
  flap1.rotation.set(0.24, 0.1, 0);
  flap1.castShadow = true;
  g.add(flap1);

  // Tertiary carbon top wicker flap
  const flap2 = new THREE.Mesh(new THREE.BoxGeometry(0.72, 0.018, 0.11), mats.carbonGloss);
  flap2.position.set(-0.04, 0.072, 0.15);
  flap2.rotation.set(0.38, 0.1, 0);
  g.add(flap2);

  // Sculpted painted outer endplate
  const endplate = new THREE.Mesh(new THREE.BoxGeometry(0.028, 0.25, 0.46), paintMat);
  endplate.position.set(0.42, 0.075, 0.03);
  endplate.rotation.z = -0.08;
  endplate.castShadow = true;
  g.add(endplate);

  // Carbon endplate footplate + diveplane vane
  const footplate = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.018, 0.44), mats.carbon);
  footplate.position.set(0.44, -0.035, 0.03);
  g.add(footplate);

  const diveplane = new THREE.Mesh(new THREE.BoxGeometry(0.055, 0.015, 0.24), mats.goldAccent);
  diveplane.position.set(0.45, 0.09, 0.04);
  diveplane.rotation.x = 0.16;
  g.add(diveplane);

  return g;
}

function buildNoseConeAssembly(
  paintMat: THREE.MeshStandardMaterial,
  mats: SharedDestructionMaterials
): THREE.Group {
  const g = new THREE.Group();

  // Tapered main painted nose body (frustum aligned along Z, tip toward -Z)
  const noseGeo = new THREE.CylinderGeometry(0.075, 0.185, 1.05, 8);
  noseGeo.rotateX(Math.PI / 2);
  noseGeo.scale(1.18, 0.68, 1);
  const noseBody = new THREE.Mesh(noseGeo, paintMat);
  noseBody.castShadow = true;
  g.add(noseBody);

  // Exposed dark carbon crash tip cap
  const tipGeo = new THREE.CylinderGeometry(0.035, 0.078, 0.18, 8);
  tipGeo.rotateX(Math.PI / 2);
  tipGeo.scale(1.15, 0.65, 1);
  const tip = new THREE.Mesh(tipGeo, mats.carbonGloss);
  tip.position.set(0, -0.008, -0.6);
  g.add(tip);

  // Center accent crest stripe
  const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.048, 0.014, 0.78), mats.goldAccent);
  stripe.position.set(0, 0.082, 0.04);
  stripe.rotation.x = -0.07;
  g.add(stripe);

  // Twin vertical carbon front-wing mounting pylons underneath nose
  const pylonGeo = new THREE.BoxGeometry(0.022, 0.2, 0.26);
  const pylonL = new THREE.Mesh(pylonGeo, mats.carbon);
  pylonL.position.set(-0.075, -0.11, -0.26);
  const pylonR = new THREE.Mesh(pylonGeo, mats.carbon);
  pylonR.position.set(0.075, -0.11, -0.26);
  g.add(pylonL, pylonR);

  return g;
}

function buildWheelWishboneAssembly(
  mats: SharedDestructionMaterials
): THREE.Group {
  const g = new THREE.Group();

  // 18-inch Pirelli F1 rubber slick (axle along local X)
  const tireGeo = new THREE.CylinderGeometry(0.36, 0.36, 0.34, 24);
  tireGeo.rotateZ(Math.PI / 2);
  const tire = new THREE.Mesh(tireGeo, mats.rubber);
  tire.castShadow = true;
  g.add(tire);

  // Slightly bevelled sidewall shoulders
  const shoulderGeo = new THREE.TorusGeometry(0.315, 0.045, 8, 24);
  shoulderGeo.rotateY(Math.PI / 2);
  const shOut = new THREE.Mesh(shoulderGeo, mats.rubber);
  shOut.position.x = 0.145;
  const shIn = new THREE.Mesh(shoulderGeo, mats.rubber);
  shIn.position.x = -0.145;
  g.add(shOut, shIn);

  // Bright Pirelli compound sidewall stripe rings on both faces
  const stripeGeo = new THREE.RingGeometry(0.245, 0.275, 24);
  stripeGeo.rotateY(Math.PI / 2);
  const stripeOut = new THREE.Mesh(stripeGeo, mats.pirelliStripe);
  stripeOut.position.x = 0.174;
  const stripeIn = new THREE.Mesh(stripeGeo, mats.pirelliStripe);
  stripeIn.rotation.y = -Math.PI / 2;
  stripeIn.position.x = -0.174;
  g.add(stripeOut, stripeIn);

  // Metallic wheel barrel + 5 rim spokes + anodized center lock nut
  const barrelGeo = new THREE.CylinderGeometry(0.215, 0.215, 0.31, 18);
  barrelGeo.rotateZ(Math.PI / 2);
  const barrel = new THREE.Mesh(barrelGeo, mats.rimMetal);
  g.add(barrel);

  const spokeGeo = new THREE.BoxGeometry(0.03, 0.38, 0.036);
  for (let s = 0; s < 5; s++) {
    const spoke = new THREE.Mesh(spokeGeo, mats.rimMetal);
    spoke.position.x = 0.14;
    spoke.rotation.x = (s * Math.PI) / 5;
    g.add(spoke);
  }

  const nutGeo = new THREE.CylinderGeometry(0.048, 0.056, 0.06, 6);
  nutGeo.rotateZ(Math.PI / 2);
  const nut = new THREE.Mesh(nutGeo, mats.wheelNut);
  nut.position.x = 0.17;
  g.add(nut);

  // Snapped carbon-fiber wishbone + upright assembly hanging off the inboard hub
  const upright = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.22, 0.14), mats.carbon);
  upright.position.set(-0.2, 0, 0);
  g.add(upright);

  const armGeo = new THREE.BoxGeometry(0.46, 0.022, 0.042);
  const upperArmA = new THREE.Mesh(armGeo, mats.carbonGloss);
  upperArmA.position.set(-0.38, 0.09, -0.07);
  upperArmA.rotation.y = 0.28;
  const upperArmB = new THREE.Mesh(armGeo, mats.carbonGloss);
  upperArmB.position.set(-0.38, 0.09, 0.08);
  upperArmB.rotation.y = -0.32;
  const lowerArm = new THREE.Mesh(armGeo, mats.carbon);
  lowerArm.position.set(-0.36, -0.085, 0.01);
  lowerArm.rotation.z = 0.14;
  g.add(upperArmA, upperArmB, lowerArm);

  return g;
}

function buildRearWingAssembly(
  paintMat: THREE.MeshStandardMaterial,
  mats: SharedDestructionMaterials
): THREE.Group {
  const g = new THREE.Group();

  // Lower carbon mainplane
  const lowerPlane = new THREE.Mesh(new THREE.BoxGeometry(0.96, 0.032, 0.28), mats.carbon);
  lowerPlane.position.set(0, -0.02, 0);
  lowerPlane.rotation.x = 0.18;
  lowerPlane.castShadow = true;
  g.add(lowerPlane);

  // Upper painted DRS flap element
  const upperFlap = new THREE.Mesh(new THREE.BoxGeometry(0.94, 0.028, 0.2), paintMat);
  upperFlap.position.set(0, 0.13, 0.08);
  upperFlap.rotation.x = 0.42;
  upperFlap.castShadow = true;
  g.add(upperFlap);

  // Curved left & right rear wing endplates (two angled panels each for curved sweep)
  for (const side of [-1, 1] as const) {
    const epMain = new THREE.Mesh(new THREE.BoxGeometry(0.028, 0.44, 0.42), paintMat);
    epMain.position.set(side * 0.485, 0.05, 0.04);
    epMain.castShadow = true;
    g.add(epMain);

    const epCurve = new THREE.Mesh(new THREE.BoxGeometry(0.026, 0.22, 0.34), mats.carbonGloss);
    epCurve.position.set(side * 0.47, -0.2, 0.01);
    epCurve.rotation.z = side * 0.16;
    g.add(epCurve);
  }

  // Central swan-neck carbon pylon stub
  const pylon = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.28, 0.18), mats.carbon);
  pylon.position.set(0, -0.14, -0.05);
  g.add(pylon);

  return g;
}

function buildSidepodPanelAssembly(
  paintMat: THREE.MeshStandardMaterial,
  mats: SharedDestructionMaterials
): THREE.Group {
  const g = new THREE.Group();

  // Curved painted sidepod cowling shell (extruded aerodynamic profile)
  const shape = new THREE.Shape();
  shape.moveTo(-0.56, -0.14);
  shape.quadraticCurveTo(-0.22, 0.19, 0.24, 0.16);
  shape.quadraticCurveTo(0.52, 0.12, 0.56, -0.08);
  shape.lineTo(0.48, -0.16);
  shape.quadraticCurveTo(0.0, 0.04, -0.48, -0.18);
  shape.closePath();

  const shellGeo = new THREE.ExtrudeGeometry(shape, { depth: 0.28, bevelEnabled: false });
  shellGeo.translate(0, 0, -0.14);
  shellGeo.rotateY(Math.PI / 2);
  const shell = new THREE.Mesh(shellGeo, paintMat);
  shell.castShadow = true;
  g.add(shell);

  // Carbon cooling louvre panel along upper shoulder
  const louvre = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.024, 0.62), mats.carbonGloss);
  louvre.position.set(0, 0.12, 0.04);
  louvre.rotation.x = -0.12;
  g.add(louvre);

  // Exposed dark carbon lower undercut edge
  const undercut = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.026, 0.92), mats.carbon);
  undercut.position.set(0, -0.14, 0);
  g.add(undercut);

  return g;
}

// -----------------------------------------------------------------------------
// DestructionPhysics
// -----------------------------------------------------------------------------

export class DestructionPhysics {
  public readonly group: THREE.Group;

  private liveryColorHex = 0xdc0c18;
  private readonly sharedMats: SharedDestructionMaterials;
  private readonly majorSlots: RigidAssemblySlot[] = [];
  private readonly shrapnelSlots: ShrapnelSlot[] = [];
  private readonly shrapnelMesh: THREE.InstancedMesh;
  private readonly shrapnelColArr: Float32Array;

  private readonly sparks: DestructionSparkPool;
  private readonly puffs: BillboardParticlePool; // white radiator steam + thick dark engine smoke
  private readonly flames: BillboardParticlePool; // additive flickering orange engine fire
  private readonly fireLight: THREE.PointLight;

  private steamAccum = 0;
  private smokeAccum = 0;
  private fireAccum = 0;
  private scrapeSparkAccum = 0;
  private elapsedTime = 0;

  // Reusable scratch math objects (zero per-frame GC allocations)
  private readonly tmpVecA = new THREE.Vector3();
  private readonly tmpVecB = new THREE.Vector3();
  private readonly tmpVecC = new THREE.Vector3();
  private readonly tmpQuat = new THREE.Quaternion();
  private readonly tmpEuler = new THREE.Euler();
  private readonly tmpMat = new THREE.Matrix4();
  private readonly tmpCol = new THREE.Color();

  constructor(initialLiveryHex = 0xdc0c18) {
    this.liveryColorHex = initialLiveryHex;
    this.group = new THREE.Group();
    this.group.name = 'DestructionPhysics';

    this.sharedMats = {
      carbon: new THREE.MeshStandardMaterial({ color: 0x181c24, roughness: 0.74, metalness: 0.16 }),
      carbonGloss: new THREE.MeshStandardMaterial({ color: 0x1e2430, roughness: 0.42, metalness: 0.25 }),
      rubber: new THREE.MeshStandardMaterial({ color: 0x141518, roughness: 0.92, metalness: 0.04 }),
      rimMetal: new THREE.MeshStandardMaterial({ color: 0x626b78, roughness: 0.34, metalness: 0.82 }),
      pirelliStripe: new THREE.MeshStandardMaterial({
        color: 0xe5192b,
        emissive: 0x330408,
        roughness: 0.5,
        metalness: 0.05,
        side: THREE.DoubleSide,
      }),
      goldAccent: new THREE.MeshStandardMaterial({ color: 0xf5c542, roughness: 0.35, metalness: 0.55 }),
      wheelNut: new THREE.MeshStandardMaterial({ color: 0xe61018, roughness: 0.32, metalness: 0.65 }),
    };

    // Pre-allocate pooled 3D multi-mesh F1 assemblies
    this.allocateMajorPool('frontWingHalf', 4, new THREE.Vector3(0.46, 0.14, 0.24), BASE_RESTITUTION);
    this.allocateMajorPool('noseCone', 2, new THREE.Vector3(0.2, 0.15, 0.58), BASE_RESTITUTION);
    this.allocateMajorPool('wheel', 4, new THREE.Vector3(0.24, 0.36, 0.36), WHEEL_RESTITUTION);
    this.allocateMajorPool('rearWing', 2, new THREE.Vector3(0.5, 0.24, 0.24), BASE_RESTITUTION);
    this.allocateMajorPool('sidepod', 3, new THREE.Vector3(0.18, 0.19, 0.56), BASE_RESTITUTION);

    // Pre-allocate pooled carbon-fiber shrapnel plates (single InstancedMesh = 1 draw call)
    const shrapnelGeo = createShrapnelPlateGeometry();
    const shrapnelMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.56,
      metalness: 0.22,
    });
    this.shrapnelMesh = new THREE.InstancedMesh(shrapnelGeo, shrapnelMat, SHRAPNEL_POOL_CAP);
    this.shrapnelMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.shrapnelMesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(SHRAPNEL_POOL_CAP * 3), 3);
    this.shrapnelMesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
    this.shrapnelMesh.frustumCulled = false;
    this.shrapnelMesh.castShadow = true;
    this.shrapnelMesh.count = 0;
    this.shrapnelMesh.visible = false;
    this.shrapnelColArr = this.shrapnelMesh.instanceColor.array as Float32Array;
    this.group.add(this.shrapnelMesh);

    for (let i = 0; i < SHRAPNEL_POOL_CAP; i++) {
      this.shrapnelSlots.push({
        active: false,
        age: 0,
        maxLife: 8,
        pos: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        quat: new THREE.Quaternion(),
        angVel: new THREE.Vector3(),
        scale: new THREE.Vector3(1, 1, 1),
        color: new THREE.Color(0x1b2028),
        groundFallbackY: 0,
      });
    }

    // Pooled sparks, steam/smoke puffs, additive fire flames, and flickering orange PointLight
    this.sparks = new DestructionSparkPool(SPARK_POOL_CAP);
    this.puffs = new BillboardParticlePool(PUFF_POOL_CAP, createSoftCloudTexture(), false, 2);
    this.flames = new BillboardParticlePool(FLAME_POOL_CAP, createFlameTexture(), true, 3);

    this.fireLight = new THREE.PointLight(0xff5a12, 0, 10, 2);
    this.fireLight.visible = false;

    this.group.add(this.sparks.mesh, this.puffs.mesh, this.flames.mesh, this.fireLight);
  }

  private allocateMajorPool(
    kind: DestructionPartKind,
    count: number,
    halfExtents: THREE.Vector3,
    restitution: number
  ): void {
    for (let i = 0; i < count; i++) {
      const paintMat = new THREE.MeshStandardMaterial({
        color: this.liveryColorHex,
        roughness: 0.28,
        metalness: 0.36,
      });
      let mesh: THREE.Group;
      if (kind === 'frontWingHalf') {
        mesh = buildFrontWingHalfAssembly(paintMat, this.sharedMats);
      } else if (kind === 'noseCone') {
        mesh = buildNoseConeAssembly(paintMat, this.sharedMats);
      } else if (kind === 'wheel') {
        mesh = buildWheelWishboneAssembly(this.sharedMats);
      } else if (kind === 'rearWing') {
        mesh = buildRearWingAssembly(paintMat, this.sharedMats);
      } else {
        mesh = buildSidepodPanelAssembly(paintMat, this.sharedMats);
      }
      mesh.visible = false;
      this.group.add(mesh);

      this.majorSlots.push({
        kind,
        mesh,
        paintMat,
        active: false,
        age: 0,
        maxLife: 14,
        pos: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        quat: new THREE.Quaternion(),
        angVel: new THREE.Vector3(),
        halfExtents: halfExtents.clone(),
        groundFallbackY: 0,
        restitution,
        bounces: 0,
      });
    }
  }

  /** Sets the default primary livery hex color used for newly detached wings, nose cones, and sidepods. */
  public setLiveryColor(hex: number): void {
    this.liveryColorHex = hex;
  }

  /** Optionally updates the Pirelli compound sidewall stripe hex color (e.g. soft red / med yellow / hard white). */
  public setTireCompoundColor(hex: number): void {
    this.sharedMats.pirelliStripe.color.setHex(hex);
  }

  private countActiveMajor(): number {
    let n = 0;
    for (let i = 0; i < this.majorSlots.length; i++) {
      if (this.majorSlots[i].active) n++;
    }
    return n;
  }

  private countActiveShrapnel(): number {
    let n = 0;
    for (let i = 0; i < this.shrapnelSlots.length; i++) {
      if (this.shrapnelSlots[i].active) n++;
    }
    return n;
  }

  private trimShrapnelForBudget(neededMajorSlots: number): void {
    let total = this.countActiveMajor() + this.countActiveShrapnel() + neededMajorSlots;
    while (total > MAX_ACTIVE_RIGID_PARTS) {
      let oldestIdx = -1;
      let maxAge = -1;
      for (let i = 0; i < this.shrapnelSlots.length; i++) {
        const s = this.shrapnelSlots[i];
        if (s.active && s.age > maxAge) {
          maxAge = s.age;
          oldestIdx = i;
        }
      }
      if (oldestIdx < 0) break;
      this.shrapnelSlots[oldestIdx].active = false;
      total--;
    }
  }

  private acquireMajorSlot(kind: DestructionPartKind): RigidAssemblySlot | null {
    let oldestSame: RigidAssemblySlot | null = null;
    for (let i = 0; i < this.majorSlots.length; i++) {
      const slot = this.majorSlots[i];
      if (slot.kind !== kind) continue;
      if (!slot.active) return slot;
      if (!oldestSame || slot.age > oldestSame.age) {
        oldestSame = slot;
      }
    }
    return oldestSame;
  }

  private acquireShrapnelSlot(): ShrapnelSlot | null {
    const activeTotal = this.countActiveMajor() + this.countActiveShrapnel();
    let oldest: ShrapnelSlot | null = null;
    for (let i = 0; i < this.shrapnelSlots.length; i++) {
      const s = this.shrapnelSlots[i];
      if (!s.active) {
        if (activeTotal < MAX_ACTIVE_RIGID_PARTS) return s;
      } else if (!oldest || s.age > oldest.age) {
        oldest = s;
      }
    }
    return oldest;
  }

  /**
   * Launches pooled 3D multi-mesh detached F1 parts + 12..20 carbon shrapnel plates from a crash impact.
   */
  public spawnDetachedParts(event: DetachedPartSpawnEvent): void {
    const sev = clamp01(event.severity);
    const paintHex = event.liveryColor ?? this.liveryColorHex;
    const ox = event.worldX;
    const oy = event.worldY;
    const oz = event.worldZ;
    const groundY = oy - 0.25;
    const cvx = event.carVx;
    const cvz = event.carVz;

    let nx = event.normalX;
    let nz = event.normalZ;
    let nl = Math.hypot(nx, nz);
    if (nl < 1e-4) {
      nx = -cvx;
      nz = -cvz;
      nl = Math.hypot(nx, nz);
      if (nl < 1e-4) {
        nx = 0;
        nz = 1;
        nl = 1;
      }
    }
    nx /= nl;
    nz /= nl;
    const tx = -nz; // tangent along barrier
    const tz = nx;

    const power = 0.6 + sev * 0.9;
    const parts = event.detachedParts || [];
    const baseYaw = event.carYaw ?? Math.atan2(-cvx, -cvz);

    if (parts.length > 0) {
      this.trimShrapnelForBudget(parts.length);
    }

    const launchMajor = (
      kind: DestructionPartKind,
      side: number,
      upMin: number,
      upMax: number,
      outMin: number,
      outMax: number,
      carryMin: number,
      carryMax: number,
      spinScale: number
    ): void => {
      const slot = this.acquireMajorSlot(kind);
      if (!slot) return;

      slot.active = true;
      slot.age = 0;
      slot.maxLife = kind === 'wheel' ? rand(13, 17) : rand(10, 14);
      slot.bounces = 0;
      slot.groundFallbackY = groundY;
      slot.paintMat.color.setHex(paintHex);

      // Mirror left-side front wing / wheel assembly cleanly
      const mirrorX = kind === 'frontWingHalf' && side < 0 ? -1 : kind === 'wheel' && side < 0 ? -1 : 1;
      slot.mesh.scale.set(mirrorX, 1, 1);

      slot.pos.set(
        ox + tx * side * 0.45 + rand(-0.22, 0.22),
        oy + rand(0.22, 0.55),
        oz + tz * side * 0.45 + rand(-0.22, 0.22)
      );

      const outSpd = rand(outMin, outMax) * power;
      const tanSpd = side * rand(1.5, 4.8) + rand(-1.8, 1.8);
      const carry = rand(carryMin, carryMax);
      slot.vel.set(
        nx * outSpd + tx * tanSpd + cvx * carry,
        rand(upMin, upMax) * (0.65 + 0.55 * sev),
        nz * outSpd + tz * tanSpd + cvz * carry
      );

      slot.quat.setFromEuler(
        this.tmpEuler.set(rand(-0.4, 0.4), baseYaw + rand(-0.5, 0.5), rand(-0.4, 0.4))
      );

      if (kind === 'wheel') {
        // Wheels kick off with heavy forward-roll angular velocity + chaotic wobble
        const rollRate = Math.hypot(slot.vel.x, slot.vel.z) / 0.36;
        slot.angVel.set(
          rollRate * rand(0.7, 1.25) * (Math.random() < 0.5 ? 1 : -1),
          rand(-6.5, 6.5),
          rand(-5.5, 5.5)
        );
      } else {
        slot.angVel.set(
          rand(-14, 14) * spinScale,
          rand(-12, 12) * spinScale,
          rand(-14, 14) * spinScale
        );
      }

      slot.mesh.position.copy(slot.pos);
      slot.mesh.quaternion.copy(slot.quat);
      slot.mesh.visible = true;
    };

    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      switch (part) {
        case 'frontWingLeft':
          launchMajor('frontWingHalf', -1, 4.2, 8.2, 4.5, 9.2, 0.35, 0.62, 1.15);
          break;
        case 'frontWingRight':
          launchMajor('frontWingHalf', 1, 4.2, 8.2, 4.5, 9.2, 0.35, 0.62, 1.15);
          break;
        case 'noseCone':
          launchMajor('noseCone', 0, 5.0, 9.4, 5.2, 10.5, 0.38, 0.68, 1.0);
          break;
        case 'rearWing':
          launchMajor('rearWing', 0, 5.5, 9.8, 3.8, 8.2, 0.3, 0.55, 0.9);
          break;
        case 'sidepodLeft':
          launchMajor('sidepod', -1, 3.6, 7.2, 4.8, 9.5, 0.32, 0.58, 0.95);
          break;
        case 'sidepodRight':
          launchMajor('sidepod', 1, 3.6, 7.2, 4.8, 9.5, 0.32, 0.58, 0.95);
          break;
        case 'wheelFL':
          launchMajor('wheel', -1, 4.8, 9.2, 5.5, 11.5, 0.48, 0.78, 1.0);
          break;
        case 'wheelFR':
          launchMajor('wheel', 1, 4.8, 9.2, 5.5, 11.5, 0.48, 0.78, 1.0);
          break;
        case 'wheelRL':
          launchMajor('wheel', -1, 4.4, 8.6, 5.0, 10.5, 0.45, 0.74, 1.0);
          break;
        case 'wheelRR':
          launchMajor('wheel', 1, 4.4, 8.6, 5.0, 10.5, 0.45, 0.74, 1.0);
          break;
        default:
          break;
      }
    }

    // Spawn 12..20 small carbon-fiber & painted shrapnel plates (bounded cleanly by MAX_ACTIVE_RIGID_PARTS)
    const desiredShrapnel = Math.round(12 + 8 * sev);
    const paintColor = this.tmpCol.setHex(paintHex);
    for (let k = 0; k < desiredShrapnel; k++) {
      const slot = this.acquireShrapnelSlot();
      if (!slot) break;
      slot.active = true;
      slot.age = 0;
      slot.maxLife = rand(5.5, 9.5);
      slot.groundFallbackY = groundY;
      slot.pos.set(ox + rand(-0.55, 0.55), oy + rand(0.15, 0.75), oz + rand(-0.55, 0.55));
      const out = rand(3.0, 11.0) * power;
      const tan = rand(-5.5, 5.5) * power;
      const carry = rand(0.22, 0.58);
      slot.vel.set(
        nx * out + tx * tan + cvx * carry,
        rand(2.5, 9.5) * power,
        nz * out + tz * tan + cvz * carry
      );
      slot.quat.setFromEuler(this.tmpEuler.set(rand(0, 6.283), rand(0, 6.283), rand(0, 6.283)));
      slot.angVel.set(rand(-24, 24), rand(-24, 24), rand(-24, 24));
      const s = rand(0.65, 1.55);
      slot.scale.set(s * rand(0.7, 1.35), s * rand(0.7, 1.25), rand(0.8, 1.4));
      if (Math.random() < 0.34) {
        slot.color.copy(paintColor);
      } else {
        const g = rand(0.05, 0.12);
        slot.color.setRGB(g, g * 1.04, g * 1.15);
      }
    }

    // Initial hot spark scatter from the tearing metal/carbon joints
    const jointSparks = Math.round(18 + 30 * sev);
    for (let s = 0; s < jointSparks; s++) {
      const spd = rand(5, 16) * power;
      this.sparks.spawn(
        ox + rand(-0.35, 0.35),
        oy + rand(0.15, 0.55),
        oz + rand(-0.35, 0.35),
        nx * spd + tx * rand(-6, 6) + cvx * 0.3,
        rand(1.5, 7.5) * power,
        nz * spd + tz * rand(-6, 6) + cvz * 0.3,
        rand(0.28, 0.72),
        groundY + 0.03,
        1
      );
    }
  }

  /** Emits a short bounce spark spray where a rigid part strikes the tarmac. */
  private emitBounceSparks(
    x: number,
    y: number,
    z: number,
    vx: number,
    vz: number,
    impactVy: number,
    count: number
  ): void {
    const energy = clamp01(impactVy / 10);
    for (let k = 0; k < count; k++) {
      this.sparks.spawn(
        x + rand(-0.14, 0.14),
        y + 0.04,
        z + rand(-0.14, 0.14),
        vx * rand(0.25, 0.65) + rand(-3.5, 3.5),
        rand(1.2, 4.8) * (0.5 + 0.7 * energy),
        vz * rand(0.25, 0.65) + rand(-3.5, 3.5),
        rand(0.18, 0.46),
        y + 0.02,
        0
      );
    }
  }

  /** Transforms a car-local offset into world coordinates using carRoot (with telemetry fallback). */
  private carLocalToWorld(
    lx: number,
    ly: number,
    lz: number,
    telemetry: CarTelemetry,
    carRoot: THREE.Object3D,
    useRootMatrix: boolean,
    out: THREE.Vector3
  ): THREE.Vector3 {
    if (useRootMatrix) {
      return out.set(lx, ly, lz).applyMatrix4(carRoot.matrixWorld);
    }
    const cosY = Math.cos(telemetry.yaw);
    const sinY = Math.sin(telemetry.yaw);
    return out.set(
      telemetry.x + lx * cosY + lz * sinY,
      telemetry.y + ly,
      telemetry.z - lx * sinY + lz * cosY
    );
  }

  /**
   * Advances all 3D rigid-body detached parts, bounce sparks, radiator steam, dark engine smoke,
   * flickering engine fire, and scraping titanium sparks.
   */
  public update(
    dt: number,
    telemetry: CarTelemetry,
    carRoot: THREE.Object3D,
    groundYFn?: (x: number, z: number) => number
  ): void {
    const clampedDt = Math.min(Math.max(dt, 0), 0.05);
    if (clampedDt <= 0) return;
    this.elapsedTime += clampedDt;

    this.updateMajorAssemblies(clampedDt, groundYFn);
    this.updateShrapnel(clampedDt, groundYFn);
    this.updateCarDestructionFX(clampedDt, telemetry, carRoot, groundYFn);

    this.sparks.update(clampedDt, groundYFn);
    this.puffs.update(clampedDt);
    this.flames.update(clampedDt);
  }

  private updateMajorAssemblies(dt: number, groundYFn?: (x: number, z: number) => number): void {
    const airSpinDamp = Math.exp(-0.22 * dt);
    const slideFric = Math.exp(-4.4 * dt);
    const slideSpinDamp = Math.exp(-6.0 * dt);
    const wheelRollFric = Math.exp(-0.55 * dt);

    for (let i = 0; i < this.majorSlots.length; i++) {
      const slot = this.majorSlots[i];
      if (!slot.active) continue;

      slot.age += dt;
      if (slot.age >= slot.maxLife) {
        slot.active = false;
        slot.mesh.visible = false;
        continue;
      }

      // Gravity & linear integration
      slot.vel.y -= GRAVITY * dt;
      slot.pos.addScaledVector(slot.vel, dt);

      // Angular quaternion integration: q += 0.5 * dt * (w ⊗ q)
      const wx = slot.angVel.x;
      const wy = slot.angVel.y;
      const wz = slot.angVel.z;
      const q = slot.quat;
      const h = 0.5 * dt;
      const nx = q.x + h * (wx * q.w + wy * q.z - wz * q.y);
      const ny = q.y + h * (wy * q.w + wz * q.x - wx * q.z);
      const nz = q.z + h * (wz * q.w + wx * q.y - wy * q.x);
      const nw = q.w + h * (-wx * q.x - wy * q.y - wz * q.z);
      const ql = Math.hypot(nx, ny, nz, nw) || 1;
      q.set(nx / ql, ny / ql, nz / ql, nw / ql);

      // Orientation-aware lowest vertical extent
      const r10 = 2 * (q.x * q.y + q.w * q.z);
      const r11 = 1 - 2 * (q.x * q.x + q.z * q.z);
      const r12 = 2 * (q.y * q.z - q.w * q.x);
      const he = slot.halfExtents;
      const verticalExt = Math.abs(r10) * he.x + Math.abs(r11) * he.y + Math.abs(r12) * he.z;

      const groundY = groundYFn ? groundYFn(slot.pos.x, slot.pos.z) : slot.groundFallbackY;
      const floorY = groundY + verticalExt;

      let spinDamp = airSpinDamp;
      if (slot.pos.y <= floorY) {
        slot.pos.y = floorY;
        const vy = slot.vel.y;
        const horizSpd = Math.hypot(slot.vel.x, slot.vel.z);

        if (slot.kind === 'wheel') {
          // Check whether wheel axle (local X) is roughly horizontal -> rolls & bounces wildly!
          const axleY = Math.abs(r10);
          const uprightRoll = axleY < 0.72;
          if (vy < -1.1) {
            const impactVy = -vy;
            slot.vel.y = impactVy * slot.restitution;
            slot.vel.x *= uprightRoll ? 0.88 : 0.72;
            slot.vel.z *= uprightRoll ? 0.88 : 0.72;
            slot.angVel.x = (horizSpd / 0.36) * (slot.angVel.x >= 0 ? 1 : -1) + rand(-2, 2);
            slot.angVel.y = slot.angVel.y * 0.72 + rand(-3.5, 3.5);
            slot.angVel.z = slot.angVel.z * 0.72 + rand(-2.8, 2.8);
            slot.bounces++;
            if (impactVy > 2.2) {
              this.emitBounceSparks(slot.pos.x, groundY, slot.pos.z, slot.vel.x, slot.vel.z, impactVy, 6);
            }
          } else {
            slot.vel.y = 0;
            const fric = uprightRoll ? wheelRollFric : slideFric;
            slot.vel.x *= fric;
            slot.vel.z *= fric;
            if (uprightRoll && horizSpd > 0.4) {
              // Couple wheel rolling spin directly to horizontal speed
              slot.angVel.x = (horizSpd / 0.36) * (slot.angVel.x >= 0 ? 1 : -1);
              slot.angVel.y *= Math.exp(-2.2 * dt);
              slot.angVel.z *= Math.exp(-3.0 * dt);
              spinDamp = 1;
            } else {
              spinDamp = slideSpinDamp;
            }
          }
        } else {
          // Carbon / painted aero bodywork & wings
          if (vy < -1.2) {
            const impactVy = -vy;
            slot.vel.y = impactVy * slot.restitution;
            slot.vel.x *= 0.74;
            slot.vel.z *= 0.74;
            slot.angVel.x = slot.angVel.x * 0.68 + rand(-4.5, 4.5);
            slot.angVel.y = slot.angVel.y * 0.7 + rand(-3.0, 3.0);
            slot.angVel.z = slot.angVel.z * 0.68 + rand(-4.5, 4.5);
            slot.bounces++;
            if (impactVy > 2.0) {
              this.emitBounceSparks(
                slot.pos.x,
                groundY,
                slot.pos.z,
                slot.vel.x,
                slot.vel.z,
                impactVy,
                Math.min(12, Math.round(4 + impactVy * 1.1))
              );
            }
          } else {
            slot.vel.y = 0;
            slot.vel.x *= slideFric;
            slot.vel.z *= slideFric;
            spinDamp = slideSpinDamp;
            if (horizSpd > 7.5 && Math.random() < dt * 16) {
              this.emitBounceSparks(slot.pos.x, groundY, slot.pos.z, slot.vel.x, slot.vel.z, 3.0, 2);
            }
          }
        }
      }

      if (spinDamp !== 1) {
        slot.angVel.multiplyScalar(spinDamp);
      }

      // Smooth fade-out shrink over final 0.9s
      const rem = slot.maxLife - slot.age;
      const fade = rem < 0.9 ? Math.max(0.001, rem / 0.9) : 1;
      const signX = slot.mesh.scale.x < 0 ? -1 : 1;
      slot.mesh.scale.set(signX * fade, fade, fade);
      slot.mesh.position.copy(slot.pos);
      slot.mesh.quaternion.copy(slot.quat);
    }
  }

  private updateShrapnel(dt: number, groundYFn?: (x: number, z: number) => number): void {
    const airSpinDamp = Math.exp(-0.25 * dt);
    const groundFric = Math.exp(-5.4 * dt);
    const groundSpinDamp = Math.exp(-7.0 * dt);
    let visibleCount = 0;

    for (let i = 0; i < this.shrapnelSlots.length; i++) {
      const s = this.shrapnelSlots[i];
      if (!s.active) continue;

      s.age += dt;
      if (s.age >= s.maxLife) {
        s.active = false;
        continue;
      }

      s.vel.y -= GRAVITY * dt;
      s.pos.addScaledVector(s.vel, dt);

      const q = s.quat;
      const h = 0.5 * dt;
      const wx = s.angVel.x;
      const wy = s.angVel.y;
      const wz = s.angVel.z;
      const nx = q.x + h * (wx * q.w + wy * q.z - wz * q.y);
      const ny = q.y + h * (wy * q.w + wz * q.x - wx * q.z);
      const nz = q.z + h * (wz * q.w + wx * q.y - wy * q.x);
      const nw = q.w + h * (-wx * q.x - wy * q.y - wz * q.z);
      const ql = Math.hypot(nx, ny, nz, nw) || 1;
      q.set(nx / ql, ny / ql, nz / ql, nw / ql);

      const groundY = groundYFn ? groundYFn(s.pos.x, s.pos.z) : s.groundFallbackY;
      const floorY = groundY + 0.03 * s.scale.x;

      let spinDamp = airSpinDamp;
      if (s.pos.y <= floorY) {
        s.pos.y = floorY;
        if (s.vel.y < -1.3) {
          const impactVy = -s.vel.y;
          s.vel.y = impactVy * BASE_RESTITUTION;
          s.vel.x *= 0.72;
          s.vel.z *= 0.72;
          s.angVel.x = s.angVel.x * 0.65 + rand(-5, 5);
          s.angVel.y *= 0.65;
          s.angVel.z = s.angVel.z * 0.65 + rand(-5, 5);
          if (impactVy > 3.5 && Math.random() < 0.45) {
            this.emitBounceSparks(s.pos.x, groundY, s.pos.z, s.vel.x, s.vel.z, impactVy, 2);
          }
        } else {
          s.vel.y = 0;
          s.vel.x *= groundFric;
          s.vel.z *= groundFric;
          spinDamp = groundSpinDamp;
        }
      }
      s.angVel.multiplyScalar(spinDamp);

      const rem = s.maxLife - s.age;
      const fade = rem < 0.75 ? Math.max(0.001, rem / 0.75) : 1;
      this.tmpVecA.copy(s.scale).multiplyScalar(fade);
      this.tmpMat.compose(s.pos, s.quat, this.tmpVecA);
      this.shrapnelMesh.setMatrixAt(visibleCount, this.tmpMat);

      const co = visibleCount * 3;
      this.shrapnelColArr[co] = s.color.r;
      this.shrapnelColArr[co + 1] = s.color.g;
      this.shrapnelColArr[co + 2] = s.color.b;
      visibleCount++;
    }

    this.shrapnelMesh.count = visibleCount;
    this.shrapnelMesh.visible = visibleCount > 0;
    if (visibleCount > 0) {
      this.shrapnelMesh.instanceMatrix.needsUpdate = true;
      this.shrapnelMesh.instanceColor!.needsUpdate = true;
    }
  }

  private updateCarDestructionFX(
    dt: number,
    telemetry: CarTelemetry,
    carRoot: THREE.Object3D,
    groundYFn?: (x: number, z: number) => number
  ): void {
    const d = telemetry.damage;
    const useRootMatrix =
      carRoot.position.lengthSq() > 1e-6 || telemetry.x * telemetry.x + telemetry.z * telemetry.z < 1;
    if (useRootMatrix) {
      carRoot.updateMatrixWorld(false);
    }

    const fwdX = -Math.sin(telemetry.yaw);
    const fwdZ = -Math.cos(telemetry.yaw);
    const carVx = fwdX * telemetry.speedMs;
    const carVz = fwdZ * telemetry.speedMs;

    // 1. Radiator White Steam Plume (when radiatorSteam > 0.1)
    if (d.radiatorSteam > 0.1) {
      const rate = 16 + d.radiatorSteam * 34;
      this.steamAccum += dt * rate;
      while (this.steamAccum >= 1) {
        this.steamAccum -= 1;
        const side = d.sidepodLeft > d.sidepodRight ? -1 : d.sidepodRight > d.sidepodLeft ? 1 : Math.random() < 0.5 ? -1 : 1;
        const lx = side * rand(0.42, 0.66);
        const ly = rand(0.5, 0.68);
        const lz = rand(0.15, 0.72);
        this.carLocalToWorld(lx, ly, lz, telemetry, carRoot, useRootMatrix, this.tmpVecA);
        const carry = rand(0.24, 0.44);
        const shade = rand(0.84, 0.96);
        this.puffs.spawn(
          this.tmpVecA.x,
          this.tmpVecA.y,
          this.tmpVecA.z,
          carVx * carry + rand(-0.9, 0.9),
          rand(2.0, 4.4) * (0.65 + 0.55 * d.radiatorSteam),
          carVz * carry + rand(-0.9, 0.9),
          rand(0.85, 1.55),
          rand(0.26, 0.44),
          rand(1.35, 2.55) * (0.75 + 0.4 * d.radiatorSteam),
          rand(0.32, 0.52) * clamp01(0.45 + 0.55 * d.radiatorSteam),
          1.4,
          shade,
          shade * 1.01,
          Math.min(1, shade * 1.04)
        );
      }
    } else {
      this.steamAccum = 0;
    }

    // 2. Thick Dark Engine Smoke (when engineFire > 0.1 or severe terminal blowup)
    const darkSmokeLevel = Math.max(d.engineFire, d.terminalCrash && d.radiatorSteam > 0.45 ? d.radiatorSteam * 0.7 : 0);
    if (darkSmokeLevel > 0.1) {
      const rate = 14 + darkSmokeLevel * 28;
      this.smokeAccum += dt * rate;
      while (this.smokeAccum >= 1) {
        this.smokeAccum -= 1;
        const lx = rand(-0.24, 0.24);
        const ly = rand(0.62, 0.8);
        const lz = rand(0.85, 1.42);
        this.carLocalToWorld(lx, ly, lz, telemetry, carRoot, useRootMatrix, this.tmpVecA);
        const carry = rand(0.18, 0.36);
        const soot = rand(0.05, 0.14);
        this.puffs.spawn(
          this.tmpVecA.x,
          this.tmpVecA.y,
          this.tmpVecA.z,
          carVx * carry + rand(-0.7, 0.7),
          rand(2.4, 4.8) * (0.7 + 0.45 * darkSmokeLevel),
          carVz * carry + rand(-0.7, 0.7),
          rand(1.3, 2.3),
          rand(0.38, 0.62),
          rand(2.0, 3.6) * (0.75 + 0.35 * darkSmokeLevel),
          rand(0.55, 0.78) * clamp01(0.5 + 0.5 * darkSmokeLevel),
          1.8,
          soot,
          soot * 0.96,
          soot * 0.94
        );
      }
    } else {
      this.smokeAccum = 0;
    }

    // 3. Flickering Orange Engine Fire Glow (flames + dynamic PointLight when engineFire > 0.1)
    if (d.engineFire > 0.1) {
      const rate = 24 + d.engineFire * 42;
      this.fireAccum += dt * rate;
      while (this.fireAccum >= 1) {
        this.fireAccum -= 1;
        const lx = rand(-0.22, 0.22);
        const ly = rand(0.52, 0.74);
        const lz = rand(0.82, 1.48);
        this.carLocalToWorld(lx, ly, lz, telemetry, carRoot, useRootMatrix, this.tmpVecA);
        const carry = rand(0.3, 0.55);
        const hot = Math.random();
        this.flames.spawn(
          this.tmpVecA.x,
          this.tmpVecA.y,
          this.tmpVecA.z,
          carVx * carry + rand(-0.6, 0.6),
          rand(1.8, 4.2) * (0.7 + 0.4 * d.engineFire),
          carVz * carry + rand(-0.6, 0.6),
          rand(0.16, 0.36),
          rand(0.32, 0.54) * (0.75 + 0.45 * d.engineFire),
          rand(0.52, 0.95) * (0.75 + 0.45 * d.engineFire),
          rand(0.68, 0.95),
          2.6,
          1.25,
          0.38 + hot * 0.45,
          0.04 + hot * 0.18,
          0.45
        );
      }

      // Position and flicker warm orange PointLight above the engine bay
      this.carLocalToWorld(0, 1.15, 1.12, telemetry, carRoot, useRootMatrix, this.tmpVecB);
      this.fireLight.position.copy(this.tmpVecB);
      const t = this.elapsedTime;
      const flicker =
        0.5 +
        0.28 * Math.sin(t * 29.0) +
        0.15 * Math.sin(t * 47.3 + 1.4) +
        0.12 * Math.cos(t * 73.1);
      this.fireLight.intensity = (1.9 + flicker * 2.6) * d.engineFire;
      this.fireLight.visible = true;
    } else {
      this.fireAccum = 0;
      this.fireLight.intensity = 0;
      this.fireLight.visible = false;
    }

    // 4. Scraping Nose / Floor / Collapsed Suspension Titanium Spark Shower
    const detachedWheels =
      (d.wheelDetachedFL ? 1 : 0) +
      (d.wheelDetachedFR ? 1 : 0) +
      (d.wheelDetachedRL ? 1 : 0) +
      (d.wheelDetachedRR ? 1 : 0);
    const collapsedSusp =
      d.suspensionFL >= 0.65 ||
      d.suspensionFR >= 0.65 ||
      d.suspensionRL >= 0.65 ||
      d.suspensionRR >= 0.65;
    const scrapingWing =
      d.frontWingLeft >= DETACH_THRESHOLD ||
      d.frontWingRight >= DETACH_THRESHOLD ||
      d.noseCone >= DETACH_THRESHOLD ||
      d.hangingWingLeft > 0.25 ||
      d.hangingWingRight > 0.25;

    if (telemetry.speedMs > 5 && (detachedWheels > 0 || collapsedSusp || scrapingWing)) {
      const intensity = clamp01(
        detachedWheels * 0.55 +
          (collapsedSusp ? 0.35 : 0) +
          (scrapingWing ? 0.35 : 0)
      );
      const rate = (55 + telemetry.speedMs * 5.2) * intensity;
      this.scrapeSparkAccum += dt * rate;

      const rightX = Math.cos(telemetry.yaw);
      const rightZ = -Math.sin(telemetry.yaw);

      while (this.scrapeSparkAccum >= 1) {
        this.scrapeSparkAccum -= 1;

        // Pick an active scraping emitter point on the car
        let lx = 0;
        let lz = -2.35;
        if (detachedWheels > 0 || collapsedSusp) {
          // Cycle probabilistically across whichever corner(s) are dragging
          const suspVals = [d.suspensionFL, d.suspensionFR, d.suspensionRL, d.suspensionRR];
          const detFlags = [d.wheelDetachedFL, d.wheelDetachedFR, d.wheelDetachedRL, d.wheelDetachedRR];
          let chosen = -1;
          let count = 0;
          for (let w = 0; w < 4; w++) {
            if (detFlags[w] || suspVals[w] >= Math.min(0.65, WHEEL_DETACH_THRESHOLD)) {
              count++;
              if (Math.random() < 1 / count) chosen = w;
            }
          }
          if (chosen >= 0) {
            lx = WHEEL_LOCAL_POS[chosen][0] * 0.85 + rand(-0.14, 0.14);
            lz = WHEEL_LOCAL_POS[chosen][2] + rand(-0.22, 0.22);
          }
        } else {
          // Scraping nose / hanging wing endplate
          const bias =
            d.frontWingLeft >= DETACH_THRESHOLD || d.hangingWingLeft > 0.25
              ? d.frontWingRight >= DETACH_THRESHOLD || d.hangingWingRight > 0.25
                ? rand(-0.55, 0.55)
                : rand(-0.68, -0.18)
              : rand(0.18, 0.68);
          lx = bias;
          lz = rand(-2.75, -1.95);
        }

        this.carLocalToWorld(lx, 0.06, lz, telemetry, carRoot, useRootMatrix, this.tmpVecC);
        const gY = groundYFn ? groundYFn(this.tmpVecC.x, this.tmpVecC.z) : telemetry.y;
        const carry = rand(0.12, 0.44);
        const latSpread = rand(-3.6, 3.6);
        this.sparks.spawn(
          this.tmpVecC.x,
          gY + 0.05,
          this.tmpVecC.z,
          carVx * carry + rightX * latSpread,
          rand(0.9, 4.4),
          carVz * carry + rightZ * latSpread,
          rand(0.2, 0.52),
          gY + 0.03,
          Math.random() < 0.22 ? 1 : 0
        );
      }
    } else {
      this.scrapeSparkAccum = 0;
    }
  }

  /** Clears all active detached rigid parts, shrapnel, sparks, steam, smoke, and engine fire. */
  public reset(): void {
    for (let i = 0; i < this.majorSlots.length; i++) {
      this.majorSlots[i].active = false;
      this.majorSlots[i].mesh.visible = false;
    }
    for (let i = 0; i < this.shrapnelSlots.length; i++) {
      this.shrapnelSlots[i].active = false;
    }
    this.shrapnelMesh.count = 0;
    this.shrapnelMesh.visible = false;

    this.sparks.clear();
    this.puffs.clear();
    this.flames.clear();
    this.fireLight.intensity = 0;
    this.fireLight.visible = false;

    this.steamAccum = 0;
    this.smokeAccum = 0;
    this.fireAccum = 0;
    this.scrapeSparkAccum = 0;
  }
}
