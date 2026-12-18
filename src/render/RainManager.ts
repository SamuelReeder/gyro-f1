import * as THREE from 'three';
import { CarTelemetry } from '../sim/F1Physics';

/*
 * Wet-weather visuals: car-following angled rain streaks + rooster-tail tire spray.
 *
 * Coordinate convention (matches F1Physics / VFXManager):
 *   +X right, +Y up, -Z forward, yaw = 0 faces -Z.
 *   Car-local (lx, lz) -> world: x = lx*cos(yaw) + lz*sin(yaw), z = -lx*sin(yaw) + lz*cos(yaw).
 *
 * Both effects are single InstancedMesh draws with fixed-capacity pools (zero per-frame allocations).
 */

const RAIN_COUNT = 260;
const SPRAY_COUNT = 140;

// Rain volume around the car (car-local): 24m wide x 12m tall x 28m long, biased ahead of the cockpit
const BOX_HALF_X = 12;
const BOX_HEIGHT = 12;
const BOX_Z_MIN = -20;
const BOX_Z_MAX = 8;
const BOX_DEPTH = BOX_Z_MAX - BOX_Z_MIN;
const RAIN_FALL_MS = 10.5;

// Wheel layout (FL, FR, RL, RR) in car-local space (+Z rearward), same as VFXManager
const WHEEL_LX = [-0.86, 0.86, -0.84, 0.84];
const WHEEL_LZ = [-2.04, -2.04, 1.56, 1.56];
const WHEEL_SPRAY_WEIGHT = [0.4, 0.4, 1.0, 1.0];
const DIFFUSER_LZ = 2.35;
const DIFFUSER_WEIGHT = 1.2;
const SPRAY_TOTAL_WEIGHT = 0.4 + 0.4 + 1.0 + 1.0 + DIFFUSER_WEIGHT;
const SPRAY_MIN_KMH = 25;
const SPRAY_MAX_RATE = 165; // puffs/s at full intensity

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function rand(min: number, max: number): number {
  return min + Math.random() * (max - min);
}

function createStreakGeometry(): THREE.BufferGeometry {
  // Two crossed tapered quads spanning z in [-1, 0]; head at z = 0, tail at z = -1 (trailing along -velocity)
  const tail = 0.35;
  const positions = new Float32Array([
    -0.5, 0, 0, 0.5, 0, 0, 0.5 * tail, 0, -1, -0.5 * tail, 0, -1,
    0, -0.5, 0, 0, 0.5, 0, 0, 0.5 * tail, -1, 0, -0.5 * tail, -1,
  ]);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  g.setIndex([0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7]);
  return g;
}

function createMistTexture(): THREE.DataTexture {
  const size = 32;
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = ((x + 0.5) / size - 0.5) * 2;
      const v = ((y + 0.5) / size - 0.5) * 2;
      const e = clamp01(1 - Math.sqrt(u * u + v * v));
      const o = (y * size + x) * 4;
      data[o] = 255; data[o + 1] = 255; data[o + 2] = 255;
      data[o + 3] = Math.round(e * e * (3 - 2 * e) * 255);
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

export class RainManager {
  public readonly group: THREE.Group;
  public enabled = false;

  // Rain streaks (car-local offsets, wrapped inside the volume)
  private readonly rain: THREE.InstancedMesh;
  private readonly rainArr: Float32Array;
  private readonly rx = new Float32Array(RAIN_COUNT);
  private readonly ry = new Float32Array(RAIN_COUNT);
  private readonly rz = new Float32Array(RAIN_COUNT);
  private readonly rFall = new Float32Array(RAIN_COUNT);

  // Spray puffs (world space)
  private readonly spray: THREE.InstancedMesh;
  private readonly sprayArr: Float32Array;
  private readonly sprayAlphaAttr: THREE.InstancedBufferAttribute;
  private readonly sprayAlphaArr: Float32Array;
  private sprayCount = 0;
  private sprayAccum = 0;
  private readonly px = new Float32Array(SPRAY_COUNT);
  private readonly py = new Float32Array(SPRAY_COUNT);
  private readonly pz = new Float32Array(SPRAY_COUNT);
  private readonly vx = new Float32Array(SPRAY_COUNT);
  private readonly vy = new Float32Array(SPRAY_COUNT);
  private readonly vz = new Float32Array(SPRAY_COUNT);
  private readonly life = new Float32Array(SPRAY_COUNT);
  private readonly maxLife = new Float32Array(SPRAY_COUNT);
  private readonly size0 = new Float32Array(SPRAY_COUNT);
  private readonly size1 = new Float32Array(SPRAY_COUNT);
  private readonly rot = new Float32Array(SPRAY_COUNT);
  private readonly alpha0 = new Float32Array(SPRAY_COUNT);
  private readonly ground = new Float32Array(SPRAY_COUNT);

  constructor() {
    this.group = new THREE.Group();
    this.group.name = 'RainManager';
    this.group.visible = false;

    // --- Rain streaks ---
    const rainMat = new THREE.MeshBasicMaterial({
      color: 0xc8d4e0,
      transparent: true,
      opacity: 0.32,
      depthWrite: false,
      side: THREE.DoubleSide,
      fog: false,
    });
    this.rain = new THREE.InstancedMesh(createStreakGeometry(), rainMat, RAIN_COUNT);
    this.rain.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.rain.frustumCulled = false;
    this.rain.renderOrder = 4;
    this.rainArr = this.rain.instanceMatrix.array as Float32Array;
    for (let i = 0; i < RAIN_COUNT; i++) {
      this.rx[i] = rand(-BOX_HALF_X, BOX_HALF_X);
      this.ry[i] = rand(0, BOX_HEIGHT);
      this.rz[i] = rand(BOX_Z_MIN, BOX_Z_MAX);
      this.rFall[i] = RAIN_FALL_MS * rand(0.85, 1.15);
    }

    // --- Spray puffs: camera-facing billboards with per-instance alpha ---
    const sprayGeo = new THREE.PlaneGeometry(1, 1);
    this.sprayAlphaAttr = new THREE.InstancedBufferAttribute(new Float32Array(SPRAY_COUNT), 1);
    this.sprayAlphaAttr.setUsage(THREE.DynamicDrawUsage);
    sprayGeo.setAttribute('instanceAlpha', this.sprayAlphaAttr);
    const sprayMat = new THREE.MeshBasicMaterial({
      color: 0xd6dde4,
      map: createMistTexture(),
      transparent: true,
      depthWrite: false,
    });
    sprayMat.onBeforeCompile = (shader) => {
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
    sprayMat.customProgramCacheKey = () => 'rain-spray-billboard-v1';
    this.spray = new THREE.InstancedMesh(sprayGeo, sprayMat, SPRAY_COUNT);
    this.spray.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.spray.frustumCulled = false;
    this.spray.renderOrder = 2;
    this.spray.count = 0;
    this.spray.visible = false;
    this.sprayArr = this.spray.instanceMatrix.array as Float32Array;
    this.sprayAlphaArr = this.sprayAlphaAttr.array as Float32Array;

    this.group.add(this.spray, this.rain);
  }

  public setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    this.group.visible = enabled;
    if (!enabled) {
      this.sprayCount = 0;
      this.sprayAccum = 0;
      this.spray.count = 0;
      this.spray.visible = false;
    }
  }

  public update(t: CarTelemetry, dt: number): void {
    if (!this.enabled) return;
    dt = Math.min(Math.max(dt, 0), 0.05);
    const cosY = Math.cos(t.yaw);
    const sinY = Math.sin(t.yaw);
    this.updateRain(t, dt, cosY, sinY);
    this.updateSpray(t, dt, cosY, sinY);
  }

  private updateRain(t: CarTelemetry, dt: number, cosY: number, sinY: number): void {
    const m = this.rainArr;
    const speed = t.speedMs;
    const baseY = t.y;
    for (let i = 0; i < RAIN_COUNT; i++) {
      const fall = this.rFall[i];
      // Car-local relative velocity: rain falls and streams rearward (+Z) at car speed
      const lvx = 0.6;
      const lvy = -fall;
      const lvz = speed;

      let lx = this.rx[i] + lvx * dt;
      let ly = this.ry[i] + lvy * dt;
      let lz = this.rz[i] + lvz * dt;
      if (ly < 0) {
        ly += BOX_HEIGHT;
        lx = rand(-BOX_HALF_X, BOX_HALF_X);
        lz = rand(BOX_Z_MIN, BOX_Z_MAX);
      }
      if (lz > BOX_Z_MAX) {
        lz -= BOX_DEPTH;
        lx = rand(-BOX_HALF_X, BOX_HALF_X);
        ly = rand(0, BOX_HEIGHT);
      }
      if (lx > BOX_HALF_X) lx -= BOX_HALF_X * 2;
      this.rx[i] = lx; this.ry[i] = ly; this.rz[i] = lz;

      // Streak direction along relative velocity (world space)
      const inv = 1 / Math.sqrt(lvx * lvx + lvy * lvy + lvz * lvz);
      const ldx = lvx * inv;
      const ldz = lvz * inv;
      const dx = ldx * cosY + ldz * sinY;
      const dy = lvy * inv;
      const dz = -ldx * sinY + ldz * cosY;
      // side = d x up
      let sx = -dz, sz = dx;
      const sl = Math.sqrt(sx * sx + sz * sz);
      if (sl < 1e-4) { sx = 1; sz = 0; } else { sx /= sl; sz /= sl; }
      const ux = -sz * dy;
      const uy = sz * dx - sx * dz;
      const uz = sx * dy;

      const relSpeed = 1 / inv;
      const len = Math.min(2.4, Math.max(0.45, relSpeed * 0.028));
      const w = 0.014;

      const o = i * 16;
      m[o] = sx * w; m[o + 1] = 0; m[o + 2] = sz * w; m[o + 3] = 0;
      m[o + 4] = ux * w; m[o + 5] = uy * w; m[o + 6] = uz * w; m[o + 7] = 0;
      m[o + 8] = dx * len; m[o + 9] = dy * len; m[o + 10] = dz * len; m[o + 11] = 0;
      m[o + 12] = t.x + lx * cosY + lz * sinY;
      m[o + 13] = baseY + ly;
      m[o + 14] = t.z - lx * sinY + lz * cosY;
      m[o + 15] = 1;
    }
    this.rain.instanceMatrix.needsUpdate = true;
  }

  private spawnSpray(
    t: CarTelemetry, cosY: number, sinY: number,
    lx: number, lz: number, ly: number, strength: number, intensity: number, isDiffuser: boolean
  ): void {
    if (this.sprayCount >= SPRAY_COUNT) return;
    const i = this.sprayCount++;
    const jx = lx + rand(-0.14, 0.14);
    const jz = lz + rand(0, 0.3);
    this.px[i] = t.x + jx * cosY + jz * sinY;
    this.py[i] = t.y + ly;
    this.pz[i] = t.z - jx * sinY + jz * cosY;

    // Shed water keeps a fraction of car velocity, kicked up and outward, then air drag lets it trail behind
    const fwdX = -sinY;
    const fwdZ = -cosY;
    const carFrac = rand(0.45, 0.7);
    const out = isDiffuser ? rand(-1.2, 1.2) : Math.sign(lx) * rand(0.6, 2.4);
    const back = rand(1, 4) * intensity;
    const lvx = out;
    const lvz = back;
    this.vx[i] = fwdX * t.speedMs * carFrac + lvx * cosY + lvz * sinY;
    this.vz[i] = fwdZ * t.speedMs * carFrac - lvx * sinY + lvz * cosY;
    this.vy[i] = rand(1.2, isDiffuser ? 5.0 : 3.6) * (0.5 + 0.5 * intensity);

    const life = rand(0.6, 1.1) * (isDiffuser ? 1.25 : 1);
    this.life[i] = life;
    this.maxLife[i] = life;
    this.size0[i] = rand(0.35, 0.6) * (0.7 + 0.3 * strength);
    this.size1[i] = rand(2.0, 3.2) * (0.6 + 0.4 * strength) * (isDiffuser ? 1.3 : 1);
    this.rot[i] = Math.random() * Math.PI * 2;
    this.alpha0[i] = (0.1 + 0.18 * intensity) * (0.6 + 0.4 * strength);
    this.ground[i] = t.y + 0.05;
  }

  private copySpray(dst: number, src: number): void {
    this.px[dst] = this.px[src]; this.py[dst] = this.py[src]; this.pz[dst] = this.pz[src];
    this.vx[dst] = this.vx[src]; this.vy[dst] = this.vy[src]; this.vz[dst] = this.vz[src];
    this.life[dst] = this.life[src]; this.maxLife[dst] = this.maxLife[src];
    this.size0[dst] = this.size0[src]; this.size1[dst] = this.size1[src];
    this.rot[dst] = this.rot[src]; this.alpha0[dst] = this.alpha0[src];
    this.ground[dst] = this.ground[src];
  }

  private updateSpray(t: CarTelemetry, dt: number, cosY: number, sinY: number): void {
    // Emission: smooth ramp from 25 km/h, full rooster tail by ~200 km/h
    const kmh = t.speedMs * 3.6;
    const ramp = clamp01((kmh - SPRAY_MIN_KMH) / 175);
    const intensity = ramp * ramp * (3 - 2 * ramp);
    if (intensity > 0) {
      this.sprayAccum += SPRAY_MAX_RATE * intensity * dt;
      while (this.sprayAccum >= 1) {
        this.sprayAccum -= 1;
        // Weighted pick: rear tires & diffuser dominate, fronts contribute a lighter plume
        let pick = Math.random() * SPRAY_TOTAL_WEIGHT;
        let src = 0;
        while (src < 4 && pick >= WHEEL_SPRAY_WEIGHT[src]) {
          pick -= WHEEL_SPRAY_WEIGHT[src];
          src++;
        }
        if (src < 4) {
          this.spawnSpray(t, cosY, sinY, WHEEL_LX[src], WHEEL_LZ[src] + 0.38, 0.12, WHEEL_SPRAY_WEIGHT[src], intensity, false);
        } else {
          this.spawnSpray(t, cosY, sinY, rand(-0.45, 0.45), DIFFUSER_LZ, 0.32, DIFFUSER_WEIGHT, intensity, true);
        }
      }
    } else {
      this.sprayAccum = 0;
    }

    const dragH = Math.exp(-3.2 * dt);
    const dragV = Math.exp(-2.0 * dt);
    const m = this.sprayArr;
    const al = this.sprayAlphaArr;
    let i = 0;
    while (i < this.sprayCount) {
      this.life[i] -= dt;
      if (this.life[i] <= 0) {
        this.copySpray(i, --this.sprayCount);
        continue;
      }
      this.vx[i] *= dragH;
      this.vz[i] *= dragH;
      this.vy[i] = this.vy[i] * dragV - 1.2 * dt; // fine mist hangs in the air
      this.px[i] += this.vx[i] * dt;
      this.py[i] += this.vy[i] * dt;
      this.pz[i] += this.vz[i] * dt;
      if (this.py[i] < this.ground[i]) {
        this.py[i] = this.ground[i];
        if (this.vy[i] < 0) this.vy[i] = 0;
      }

      const age = 1 - this.life[i] / this.maxLife[i];
      const grow = 1 - (1 - age) * (1 - age);
      const s = this.size0[i] + (this.size1[i] - this.size0[i]) * grow;
      const cs = Math.cos(this.rot[i]) * s;
      const sn = Math.sin(this.rot[i]) * s;
      const fadeIn = age < 0.08 ? age / 0.08 : 1;
      const fadeOut = (1 - age) * (1 - age);

      const o = i * 16;
      m[o] = cs; m[o + 1] = sn; m[o + 2] = 0; m[o + 3] = 0;
      m[o + 4] = -sn; m[o + 5] = cs; m[o + 6] = 0; m[o + 7] = 0;
      m[o + 8] = 0; m[o + 9] = 0; m[o + 10] = 1; m[o + 11] = 0;
      m[o + 12] = this.px[i]; m[o + 13] = this.py[i]; m[o + 14] = this.pz[i]; m[o + 15] = 1;
      al[i] = this.alpha0[i] * fadeIn * fadeOut;
      i++;
    }
    this.spray.count = this.sprayCount;
    this.spray.visible = this.sprayCount > 0;
    if (this.sprayCount > 0) {
      this.spray.instanceMatrix.needsUpdate = true;
      this.sprayAlphaAttr.needsUpdate = true;
    }
  }
}
