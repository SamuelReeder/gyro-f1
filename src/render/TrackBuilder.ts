import * as THREE from 'three';
import { Circuit, RunoffType, TrackId } from '../sim/Circuit';

export interface BuiltTrackScene {
  group: THREE.Group;
  racingLineMesh: THREE.Mesh;
  /** Updates the 3D racing line colors dynamically based on car's live speed vs ideal cornering/braking curve (F1 25 style!) */
  updateDynamicRacingLine: (carNodeIdx: number, carSpeedMs: number) => void;
}

function createAsphaltTextures(): { map: THREE.CanvasTexture; roughnessMap: THREE.CanvasTexture } {
  const w = 1024;
  const h = 1024;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#22252c';
  ctx.fillRect(0, 0, w, h);

  const img = ctx.getImageData(0, 0, w, h);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const n = (Math.random() - 0.5) * 32;
    d[i] = Math.max(0, Math.min(255, d[i] + n));
    d[i + 1] = Math.max(0, Math.min(255, d[i + 1] + n));
    d[i + 2] = Math.max(0, Math.min(255, d[i + 2] + n));
  }
  ctx.putImageData(img, 0, 0);

  // Dual rubbered-in F1 slick tire tracks
  const groove = ctx.createLinearGradient(0, 0, w, 0);
  groove.addColorStop(0.0, 'rgba(0,0,0,0)');
  groove.addColorStop(0.24, 'rgba(8,10,14,0.34)');
  groove.addColorStop(0.42, 'rgba(255,255,255,0.03)');
  groove.addColorStop(0.58, 'rgba(255,255,255,0.03)');
  groove.addColorStop(0.76, 'rgba(8,10,14,0.34)');
  groove.addColorStop(1.0, 'rgba(0,0,0,0)');
  ctx.fillStyle = groove;
  ctx.fillRect(0, 0, w, h);

  ctx.fillStyle = 'rgba(255,255,255,0.035)';
  for (let y = 128; y < h; y += 256) {
    ctx.fillRect(42, y, w - 84, 3);
  }

  // Crisp FIA white track-limit lines
  ctx.fillStyle = '#f4f7fc';
  ctx.fillRect(20, 0, 24, h);
  ctx.fillRect(w - 44, 0, 24, h);

  const map = new THREE.CanvasTexture(canvas);
  map.wrapS = THREE.ClampToEdgeWrapping;
  map.wrapT = THREE.RepeatWrapping;
  map.anisotropy = 8;
  map.colorSpace = THREE.SRGBColorSpace;

  const rCanvas = document.createElement('canvas');
  rCanvas.width = 256;
  rCanvas.height = 256;
  const rCtx = rCanvas.getContext('2d')!;
  rCtx.fillStyle = '#c8c8c8';
  rCtx.fillRect(0, 0, 256, 256);
  const rGrad = rCtx.createLinearGradient(0, 0, 256, 0);
  rGrad.addColorStop(0.0, 'rgba(120,120,120,0)');
  rGrad.addColorStop(0.25, 'rgba(90,90,90,0.85)');
  rGrad.addColorStop(0.5, 'rgba(180,180,180,0.15)');
  rGrad.addColorStop(0.75, 'rgba(90,90,90,0.85)');
  rGrad.addColorStop(1.0, 'rgba(120,120,120,0)');
  rCtx.fillStyle = rGrad;
  rCtx.fillRect(0, 0, 256, 256);
  const roughnessMap = new THREE.CanvasTexture(rCanvas);
  roughnessMap.wrapS = THREE.ClampToEdgeWrapping;
  roughnessMap.wrapT = THREE.RepeatWrapping;

  return { map, roughnessMap };
}

function createRunoffAsphaltTexture(trackId: TrackId): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext('2d')!;

  // Lighter weathered paved escape-road tarmac (visually distinct from the main racing line tarmac!)
  ctx.fillStyle = '#363b44';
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

  if (trackId === 'redbullring') {
    // Iconic Red Bull Ring painted Austrian red/white runoff chevron stripes!
    ctx.fillStyle = 'rgba(218, 28, 34, 0.72)';
    for (let y = 0; y < 512; y += 96) {
      ctx.fillRect(0, y, 160, 48);
    }
    ctx.fillStyle = 'rgba(244, 247, 250, 0.65)';
    for (let y = 48; y < 512; y += 96) {
      ctx.fillRect(0, y, 160, 48);
    }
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

  ctx.fillStyle = '#333942';
  ctx.fillRect(0, 0, 128, 256);

  ctx.fillStyle = trackId === 'monza' ? '#1c6d3b' : '#b81c22';
  ctx.fillRect(88, 0, 40, 256);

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

function createGrassTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#31622c';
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
  ctx.fillText('APEX 180', 130, 92);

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
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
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

export function buildCircuitScene(circuit: Circuit): BuiltTrackScene {
  const group = new THREE.Group();
  const nodes = circuit.nodes;
  const n = nodes.length;
  const hw = circuit.halfWidth;
  const kw = circuit.kerbWidth;
  const apronW = 2.4;

  // --- 1. Main Asphalt Road Ribbon (100% Upward Winding + Specular Groove Sheen) ---
  const roadPos: number[] = [];
  const roadNorm: number[] = [];
  const roadUv: number[] = [];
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

    const v = vDist / 16;
    roadUv.push(0, v, 1, v);

    if (i < n) {
      const a = i * 2;
      pushUpwardQuad(roadIdx, a, a + 1, a + 2, a + 3);
    }
  }

  const roadGeo = new THREE.BufferGeometry();
  roadGeo.setAttribute('position', new THREE.Float32BufferAttribute(roadPos, 3));
  roadGeo.setAttribute('normal', new THREE.Float32BufferAttribute(roadNorm, 3));
  roadGeo.setAttribute('uv', new THREE.Float32BufferAttribute(roadUv, 2));
  roadGeo.setIndex(roadIdx);

  const asphaltTex = createAsphaltTextures();
  const roadMat = new THREE.MeshStandardMaterial({
    map: asphaltTex.map,
    roughnessMap: asphaltTex.roughnessMap,
    roughness: 0.72,
    metalness: 0.08,
  });
  const roadMesh = new THREE.Mesh(roadGeo, roadMat);
  roadMesh.receiveShadow = true;
  roadMesh.renderOrder = 2;
  group.add(roadMesh);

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
  const grassTex = createGrassTexture();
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
    outerDropY: number,
    mat: THREE.Material,
    uvScaleU: number,
    uvScaleV: number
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
      const dropL = side === 1 ? innerDropY : outerDropY;
      const dropR = side === 1 ? outerDropY : innerDropY;
      const uL = side === 1 ? 0 : Math.abs(offOuter - offInner) / uvScaleU;
      const uR = side === 1 ? Math.abs(offOuter - offInner) / uvScaleU : 0;

      const pL = nd.pos.clone().addScaledVector(nd.right, offL);
      const pR = nd.pos.clone().addScaledVector(nd.right, offR);
      pL.y -= dropL;
      pR.y -= dropR;

      pos.push(pL.x, pL.y, pL.z, pR.x, pR.y, pR.z);
      norm.push(nd.normal.x, nd.normal.y, nd.normal.z, nd.normal.x, nd.normal.y, nd.normal.z);
      uv.push(uL, vDist / uvScaleV, uR, vDist / uvScaleV);

      if (i < n) {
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
      if (rType !== targetType) continue;

      const inner = hw + apronW;
      const outer0 = (side === 1 ? nd.rightBarrierDist : nd.leftBarrierDist) + 1.4;
      const outer1 = (side === 1 ? next.rightBarrierDist : next.leftBarrierDist) + 1.4;

      const offL0 = side === 1 ? inner : -outer0;
      const offR0 = side === 1 ? outer0 : -inner;
      const offL1 = side === 1 ? inner : -outer1;
      const offR1 = side === 1 ? outer1 : -inner;

      const a = nd.pos.clone().addScaledVector(nd.right, offL0);
      const b = nd.pos.clone().addScaledVector(nd.right, offR0);
      const c = next.pos.clone().addScaledVector(next.right, offL1);
      const d = next.pos.clone().addScaledVector(next.right, offR1);

      const dropIn = 0.02;
      const dropOut = 0.14;
      a.y -= side === 1 ? dropIn : dropOut;
      b.y -= side === 1 ? dropOut : dropIn;
      c.y -= side === 1 ? dropIn : dropOut;
      d.y -= side === 1 ? dropOut : dropIn;

      pos.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z, d.x, d.y, d.z);
      for (let k = 0; k < 4; k++) norm.push(0, 1, 0);

      const w0 = Math.abs(outer0 - inner) / uvScale;
      const w1 = Math.abs(outer1 - inner) / uvScale;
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
  const barrierTex = createBarrierTexture(circuit.def.name);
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
      const u = dist / 26;
      uv.push(u, 1, u, 0);

      if (i < n && i % 5 === 0) {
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

    // Iconic Historic Old Monza Oval Banking Concrete Bridge over Serraglio Straight (~progress 0.605)!
    const oldBridgeNd = nodes[Math.floor(0.605 * n) % n];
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
  const segs = 92;

  const terrainGeo = new THREE.PlaneGeometry(terrainSize, terrainSize, segs, segs);
  terrainGeo.rotateX(-Math.PI / 2);
  const tPos = terrainGeo.attributes.position as THREE.BufferAttribute;

  const stride = 4;
  for (let vi = 0; vi < tPos.count; vi++) {
    const wx = tPos.getX(vi) + centerX;
    const wz = tPos.getZ(vi) + centerZ;
    tPos.setX(vi, wx);
    tPos.setZ(vi, wz);

    let nearestDistSq = Infinity;
    let nearestY = 0;
    for (let k = 0; k < n; k += stride) {
      const p = nodes[k].pos;
      const dx = wx - p.x;
      const dz = wz - p.z;
      const dSq = dx * dx + dz * dz;
      if (dSq < nearestDistSq) {
        nearestDistSq = dSq;
        nearestY = p.y;
      }
    }

    const d = Math.sqrt(nearestDistSq);
    let y = nearestY - 1.9;
    if (d >= 74) {
      const farT = Math.min(1, (d - 74) / 380);
      const gentleRoll =
        Math.sin(wx * 0.0045) * Math.cos(wz * 0.0045) * (circuit.def.alpineMountains ? 26 : 5) +
        Math.sin((wx + wz) * 0.009) * (circuit.def.alpineMountains ? 10 : 2);
      const mountainRise = circuit.def.alpineMountains ? farT * farT * 58 : farT * farT * 8;
      y = nearestY - 1.8 + farT * (gentleRoll + mountainRise);
    }
    tPos.setY(vi, y);
  }
  terrainGeo.computeVertexNormals();

  const terrainTex = createGrassTexture();
  terrainTex.repeat.set(95, 95);
  const terrainMesh = new THREE.Mesh(
    terrainGeo,
    new THREE.MeshStandardMaterial({
      map: terrainTex,
      color: circuit.def.alpineMountains ? 0x6f9464 : 0x628a58,
      roughness: 0.98,
    })
  );
  terrainMesh.renderOrder = 0;
  group.add(terrainMesh);

  // --- 7. Start/Finish Line, Grid Boxes, Start Gantry & DRS Lines ---
  const startIdx = 22;
  const startNode = nodes[startIdx];
  const sfMesh = new THREE.Mesh(
    new THREE.PlaneGeometry(hw * 1.94, 3.4),
    new THREE.MeshStandardMaterial({
      map: createStartLineTexture(),
      roughness: 0.78,
      polygonOffset: true,
      polygonOffsetFactor: -5,
      polygonOffsetUnits: -5,
    })
  );
  sfMesh.position.copy(startNode.pos).add(new THREE.Vector3(0, 0.055, 0));
  sfMesh.rotation.x = -Math.PI / 2;
  sfMesh.rotation.z = Math.atan2(-startNode.tangent.x, -startNode.tangent.z);
  sfMesh.renderOrder = 5;
  group.add(sfMesh);

  const gridBoxMat = new THREE.MeshBasicMaterial({
    color: 0xf4f6fa,
    polygonOffset: true,
    polygonOffsetFactor: -5,
    polygonOffsetUnits: -5,
  });
  const gridLineGeo = new THREE.PlaneGeometry(2.6, 0.22);
  const gridSideGeo = new THREE.PlaneGeometry(0.18, 1.3);
  for (let slot = 0; slot < 12; slot++) {
    const nodeIdx = (startIdx - 2 - slot + n) % n;
    const gnd = nodes[nodeIdx];
    const lat = (slot % 2 === 0 ? -1 : 1) * 3.1;
    const slotGroup = new THREE.Group();
    slotGroup.position.copy(gnd.pos).addScaledVector(gnd.right, lat);
    slotGroup.position.y += 0.04;
    slotGroup.rotation.y = Math.atan2(-gnd.tangent.x, -gnd.tangent.z);

    const frontLine = new THREE.Mesh(gridLineGeo, gridBoxMat);
    frontLine.rotation.x = -Math.PI / 2;
    const leftTick = new THREE.Mesh(gridSideGeo, gridBoxMat);
    leftTick.rotation.x = -Math.PI / 2;
    leftTick.position.set(-1.22, 0, 0.65);
    const rightTick = new THREE.Mesh(gridSideGeo, gridBoxMat);
    rightTick.rotation.x = -Math.PI / 2;
    rightTick.position.set(1.22, 0, 0.65);
    slotGroup.add(frontLine, leftTick, rightTick);
    group.add(slotGroup);
  }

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

  for (let p = -2; p <= 2; p++) {
    const pod = new THREE.Mesh(new THREE.BoxGeometry(0.68, 1.2, 0.42), pillarMat);
    pod.position.set(p * 1.48, 6.85, 0.38);
    const bulb = new THREE.Mesh(
      new THREE.CircleGeometry(0.2, 12),
      new THREE.MeshBasicMaterial({ color: 0x16ff66 })
    );
    bulb.position.set(p * 1.48, 6.62, 0.61);
    gantry.add(pod, bulb);
  }
  gantry.add(leftPillar, rightPillar, crossBeam, redStrip);
  group.add(gantry);

  // Overhead F1 Sponsor Bridges
  const bridgeLabels = [
    `${circuit.def.name} · ${circuit.def.country}`,
    'APEX 180 · FORMULA SIM',
    'PIRELLI · DRS ZONE',
  ];
  const bridgeFracs = [0.085, 0.51, 0.81];
  bridgeFracs.forEach((frac, bIdx) => {
    const nd = nodes[Math.floor(frac * n) % n];
    const bridge = new THREE.Group();
    bridge.position.copy(nd.pos);
    bridge.rotation.y = Math.atan2(-nd.tangent.x, -nd.tangent.z);

    const spanW = (hw + 4.5) * 2;
    const bMat = new THREE.MeshStandardMaterial({
      map: createBridgeBannerTexture(bridgeLabels[bIdx]),
      roughness: 0.4,
    });
    const deck = new THREE.Mesh(new THREE.BoxGeometry(spanW, 2.3, 2.2), [
      pillarMat, pillarMat, pillarMat, pillarMat, bMat, bMat,
    ]);
    deck.position.y = 7.4;

    const legL = new THREE.Mesh(new THREE.BoxGeometry(1.4, 8.5, 2.2), pillarMat);
    legL.position.set(-(hw + 4.2), 4.25, 0);
    const legR = new THREE.Mesh(new THREE.BoxGeometry(1.4, 8.5, 2.2), pillarMat);
    legR.position.set(hw + 4.2, 4.25, 0);
    bridge.add(deck, legL, legR);
    group.add(bridge);
  });

  // --- 8. Pit Lane Complex, Pit Wall, FIA Flag Panels & DRS Tarmac Lines ---
  const pitNode = nodes[16];
  const pitBuilding = new THREE.Group();
  pitBuilding.position.copy(pitNode.pos).addScaledVector(pitNode.right, -(hw + 16));
  pitBuilding.rotation.y = Math.atan2(-pitNode.tangent.x, -pitNode.tangent.z);

  const pitTex = createPitBuildingTexture();
  pitTex.repeat.set(2.5, 1);
  const pitFacadeMat = new THREE.MeshStandardMaterial({ map: pitTex, roughness: 0.5 });
  const pitSideMat = new THREE.MeshStandardMaterial({ color: 0x1d222c, roughness: 0.7 });
  const pitBox = new THREE.Mesh(new THREE.BoxGeometry(14, 10.5, 175), [
    pitFacadeMat, pitSideMat, pitSideMat, pitSideMat, pitSideMat, pitSideMat,
  ]);
  pitBox.position.y = 5.25;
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
  pitBuilding.add(pitBox, pitRoof, pitWall, pitWallStripe);
  group.add(pitBuilding);

  const panelFrameMat = new THREE.MeshStandardMaterial({ color: 0x151820, metalness: 0.6, roughness: 0.4 });
  const panelGreenMat = new THREE.MeshBasicMaterial({ color: 0x18ff66 });
  for (let i = 0; i < n; i += 48) {
    const nd = nodes[i];
    if (nd.isMonzaEscapeZone) continue; // Keep Monza T1/Roggia escape zones wide open!
    const side: 1 | -1 = nd.curvature >= 0 ? -1 : 1;
    const fPanel = new THREE.Group();
    fPanel.position.copy(nd.pos).addScaledVector(nd.right, side * (hw + 4.6));
    fPanel.position.y += 2.3;
    fPanel.rotation.y = Math.atan2(-nd.tangent.x, -nd.tangent.z);

    const frame = new THREE.Mesh(new THREE.BoxGeometry(1.15, 0.88, 0.16), panelFrameMat);
    const screen = new THREE.Mesh(new THREE.PlaneGeometry(0.96, 0.68), panelGreenMat);
    screen.position.z = 0.09;
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.1, 2.5, 6), panelFrameMat);
    pole.position.y = -1.45;
    fPanel.add(frame, screen, pole);
    group.add(fPanel);
  }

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
    line.rotation.x = -Math.PI / 2;
    line.rotation.z = Math.atan2(-dnd.tangent.x, -dnd.tangent.z);
    line.renderOrder = 5;
    group.add(line);
  }

  // --- 9. Detailed Tiered Spectator Grandstands ---
  const crowdTex = createCrowdTexture();
  crowdTex.repeat.set(3, 1);
  const crowdMat = new THREE.MeshStandardMaterial({ map: crowdTex, roughness: 0.85 });
  const standShellMat = new THREE.MeshStandardMaterial({ color: 0x222833, roughness: 0.7 });
  const canopyMat = new THREE.MeshStandardMaterial({ color: 0xedf2f7, roughness: 0.45 });

  const standFracs = [0.025, 0.07, 0.125, 0.68, 0.915];
  for (let s = 0; s < standFracs.length; s++) {
    const sIdx = Math.floor(standFracs[s] * n) % n;
    const nd = nodes[sIdx];
    const side: 1 | -1 = s < 3 ? 1 : s % 2 === 0 ? 1 : -1;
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

    const canopy = new THREE.Mesh(new THREE.BoxGeometry(15.5, 0.55, 62), canopyMat);
    canopy.position.set(side * -0.8, 11.6, 0);
    canopy.rotation.z = side * 0.08;

    const accentTrim = new THREE.Mesh(
      new THREE.BoxGeometry(0.4, 0.85, 62),
      new THREE.MeshStandardMaterial({ color: 0xe10600 })
    );
    accentTrim.position.set(side * -8.3, 11.1, 0);

    stand.add(deck, backWall, canopy, accentTrim);
    group.add(stand);
  }

  // --- 10. 150m / 100m / 50m Braking Marker Boards ---
  const boardTextures: Record<number, THREE.CanvasTexture> = {
    150: createBrakingBoardTexture(150),
    100: createBrakingBoardTexture(100),
    50: createBrakingBoardTexture(50),
  };
  const boardGeo = new THREE.BoxGeometry(1.65, 1.2, 0.14);
  const postMat = new THREE.MeshStandardMaterial({ color: 0x333840 });

  for (const b of circuit.brakingBoards) {
    const holder = new THREE.Group();
    holder.position.copy(b.pos);
    holder.rotation.y = Math.atan2(-b.tangent.x, -b.tangent.z);

    const bMat = new THREE.MeshStandardMaterial({ map: boardTextures[b.distanceMeters], roughness: 0.45 });
    const panel = new THREE.Mesh(boardGeo, bMat);
    const post = new THREE.Mesh(new THREE.BoxGeometry(0.14, 1.2, 0.14), postMat);
    post.position.y = -0.82;
    holder.add(panel, post);
    group.add(holder);
  }

  // --- 11. Detailed Multi-Part Non-Triangular 3D Forest Trees (Dense Monza Park Oaks & Styrian Pines!) ---
  const treePlacements: Array<{ x: number; y: number; z: number; scale: number; rotY: number; isPine: boolean }> = [];
  const isAlpine = circuit.def.alpineMountains;

  // Dense multi-row forest belts wrapping the circuit outside barriers (leaving clear sightlines on main straight pit/grandstand side)
  for (let i = 0; i < n; i += 2) {
    const nd = nodes[i];
    const onMainStraight = nd.progress < 0.11;
    for (const side of [-1, 1] as const) {
      if (onMainStraight && side === -1) continue; // Keep pit lane clear
      const barrierDist = side === 1 ? nd.rightBarrierDist : nd.leftBarrierDist;

      // 2 depth rows of woodland trees for authentic Monza Royal Park / Spielberg forest density!
      const rows = isAlpine ? 2 : 2;
      for (let r = 0; r < rows; r++) {
        const hash = Math.sin(i * 12.9898 + side * 78.233 + r * 37.719) * 43758.5453;
        const rnd = hash - Math.floor(hash);
        if (onMainStraight && r === 0 && rnd < 0.72) continue;
        if (rnd < 0.24) continue;

        const distOut = barrierDist + 7.5 + r * 20 + rnd * 18;
        const px = nd.pos.x + nd.right.x * side * distOut;
        const pz = nd.pos.z + nd.right.z * side * distOut;
        const check = circuit.samplePoint(px, pz);
        const nearestBarrier = check.lateralOffset >= 0 ? nodes[check.index].rightBarrierDist : nodes[check.index].leftBarrierDist;
        if (Math.abs(check.lateralOffset) < nearestBarrier + 5.5) continue;

        treePlacements.push({
          x: px,
          y: check.height - 0.5,
          z: pz,
          scale: 0.85 + rnd * 0.75,
          rotY: rnd * Math.PI * 2,
          // Monza = 90% lush Royal Park broadleaf oaks; Red Bull Ring = 70% multi-tiered alpine spruce + 30% oaks
          isPine: isAlpine ? rnd < 0.72 : rnd < 0.1,
        });
      }
    }
  }

  const oakTrees = treePlacements.filter((t) => !t.isPine);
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

  // Distant horizon mountain ridge
  const mountainMat = new THREE.MeshStandardMaterial({
    color: 0x4b627d,
    roughness: 0.95,
    flatShading: true,
  });
  const peakCount = isAlpine ? 30 : 18;
  for (let i = 0; i < peakCount; i++) {
    const ang = (i / peakCount) * Math.PI * 2;
    const rad = Math.max(spanX, spanZ) * 0.62 + (i % 3) * 180;
    const h = (isAlpine ? 185 : 85) + ((i * 53) % 135);
    const w = 240 + ((i * 29) % 150);
    const peak = new THREE.Mesh(new THREE.ConeGeometry(w, h, 6), mountainMat);
    peak.position.set(centerX + Math.cos(ang) * rad, h * 0.35 - 10, centerZ + Math.sin(ang) * rad);
    group.add(peak);
  }

  return { group, racingLineMesh, updateDynamicRacingLine };
}
