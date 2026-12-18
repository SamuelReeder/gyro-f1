import * as THREE from 'three';

export type TrackId = 'monza' | 'redbullring' | 'spa' | 'monaco';
export type SurfaceType = 'asphalt' | 'kerb' | 'offtrack';
export type RunoffType = 'grass' | 'asphalt' | 'gravel';

export interface CornerDef {
  name: string;
  startProgress: number;
  endProgress: number;
}

export interface DrsZoneDef {
  startProgress: number;
  endProgress: number;
}

export interface TrackDefinition {
  id: TrackId;
  name: string;
  country: string;
  controlPoints: Array<[number, number, number]>;
  halfWidth: number;
  runoffHalfWidth: number;
  corners: CornerDef[];
  drsZones: DrsZoneDef[];
  alpineMountains: boolean;
}

export interface TrackSample {
  index: number;
  progress: number;
  lateralOffset: number;
  height: number;
  tangent: THREE.Vector3;
  right: THREE.Vector3;
  normal: THREE.Vector3;
  center: THREE.Vector3;
  surface: SurfaceType;
  frictionMul: number;
  rollingDragMul: number;
  onKerb: boolean;
  wallPenetration: number;
  wallPushDirX: number;
  wallPushDirZ: number;
  sector: 1 | 2 | 3;
  inDrsZone: boolean;
  cornerName: string;
}

export interface TrackNode {
  pos: THREE.Vector3;
  tangent: THREE.Vector3;
  right: THREE.Vector3;
  normal: THREE.Vector3;
  bankRad: number;
  curvature: number; // + right turn, - left turn (1/m)
  dist: number;
  progress: number;
  leftKerb: boolean;
  rightKerb: boolean;
  leftBarrierDist: number;
  rightBarrierDist: number;
  leftRunoffType: RunoffType;
  rightRunoffType: RunoffType;
  isMonzaEscapeZone: boolean;
  /** True along the covered Monaco Tunnel section (false on every other circuit) */
  isTunnel: boolean;
  leftRunoffWidth: number;
  rightRunoffWidth: number;
  /** Ideal F1 speed (m/s) through this point for dynamic racing line & braking assist */
  idealSpeedMs: number;
  /** Braking zone intensity [0 = full throttle, 0.5 = lift, 1 = heavy braking] */
  brakeZoneIntensity: number;
  /** Ideal lateral racing-line offset (- = left, + = right) */
  racingLineOffset: number;
}

export interface BrakingBoard {
  pos: THREE.Vector3;
  tangent: THREE.Vector3;
  right: THREE.Vector3;
  distanceMeters: 150 | 100 | 50;
  side: 1 | -1;
}

/**
 * Faithfully proportioned real-world Formula 1 Grand Prix circuits:
 * 1. Autodromo Nazionale Monza (Italian GP, ~5.75 km)
 * 2. Red Bull Ring, Spielberg (Austrian GP, ~4.32 km, 65m elevation change)
 * 3. Circuit de Spa-Francorchamps (Belgian GP, ~7.0 km, ~100m Ardennes elevation change)
 * 4. Circuit de Monaco, Monte Carlo (Monaco GP, ~3.34 km, 40m harbour-to-Casino elevation change)
 */
export const TRACK_DEFINITIONS: Record<TrackId, TrackDefinition> = {
  monza: {
    id: 'monza',
    name: 'MONZA',
    country: 'ITALY',
    halfWidth: 7.4,
    runoffHalfWidth: 19.0,
    alpineMountains: false,
    controlPoints: [
      // Start/Finish Main Straight (heading North -Z)
      [0, 0, 560],
      [0, 0, 220],
      [0, 0, -140],
      [0, 0, -490],

      // T1-T2 Variante del Rettifilo (iconic heavy-braking right-left chicane)
      [4, 0, -560],
      [34, 0, -600],
      [20, 0, -650],
      [48, 0.2, -705],

      // T3 Curva Grande / Biassono (sweeping flat-out right-hander)
      [115, 0.8, -795],
      [225, 1.5, -875],
      [365, 2.2, -905],
      [515, 2.8, -885],
      [655, 3.3, -820],

      // T4-T5 Variante della Roggia (left-right chicane)
      [740, 3.8, -755],
      [760, 3.8, -708],
      [818, 4.0, -728],
      [875, 4.3, -680],

      // T6 Curva di Lesmo 1
      [975, 5.2, -600],
      [1045, 5.6, -515],
      [1050, 5.2, -415],

      // Chute & T7 Curva di Lesmo 2
      [1020, 4.8, -305],
      [990, 4.3, -210],
      [925, 3.8, -145],
      [825, 3.2, -110],

      // Serraglio Straight (heading SW toward Ascari)
      [660, 2.4, -55],
      [495, 1.8, 20],
      [365, 1.4, 110],

      // T8-T9-T10 Variante Ascari (fast left-right-left)
      [300, 1.2, 185],
      [342, 1.2, 260],
      [288, 0.9, 335],
      [322, 0.8, 415],

      // Rettilineo Centrale Back Straight (heading South +Z)
      [325, 0.5, 620],
      [325, 0.3, 850],
      [318, 0.1, 1055],

      // T11 Curva Alboreto (Parabolica — long opening-radius 180° right-hander)
      [295, 0, 1155],
      [230, 0, 1225],
      [135, 0, 1235],
      [48, 0, 1165],
      [8, 0, 1025],
      [0, 0, 810],
    ],
    corners: [
      { name: 'MAIN STRAIGHT', startProgress: 0.0, endProgress: 0.14 },
      { name: 'T1-2 RETTIFILO', startProgress: 0.14, endProgress: 0.21 },
      { name: 'T3 CURVA GRANDE', startProgress: 0.21, endProgress: 0.33 },
      { name: 'T4-5 ROGGIA', startProgress: 0.33, endProgress: 0.41 },
      { name: 'T6 LESMO 1', startProgress: 0.41, endProgress: 0.48 },
      { name: 'T7 LESMO 2', startProgress: 0.48, endProgress: 0.56 },
      { name: 'SERRAGLIO', startProgress: 0.56, endProgress: 0.66 },
      { name: 'T8-10 ASCARI', startProgress: 0.66, endProgress: 0.75 },
      { name: 'BACK STRAIGHT', startProgress: 0.75, endProgress: 0.87 },
      { name: 'T11 PARABOLICA', startProgress: 0.87, endProgress: 0.98 },
      { name: 'MAIN STRAIGHT', startProgress: 0.98, endProgress: 1.0 },
    ],
    drsZones: [
      { startProgress: 0.01, endProgress: 0.13 },
      { startProgress: 0.76, endProgress: 0.87 },
    ],
  },

  redbullring: {
    id: 'redbullring',
    name: 'RED BULL RING',
    country: 'AUSTRIA',
    halfWidth: 7.4,
    runoffHalfWidth: 20.0,
    alpineMountains: true,
    controlPoints: [
      // Start/Finish Main Straight (uphill heading North -Z)
      [0, 0, 250],
      [0, 7, 10],
      [0, 16, -240],
      [0, 24, -460],

      // T1 Niki Lauda Kurve (steep uphill 95° right)
      [25, 27, -535],
      [110, 31, -560],

      // T2 kink & steep uphill DRS straight (+35m climb!)
      [255, 41, -565],
      [425, 53, -595],
      [605, 62, -638],
      [735, 65, -665],

      // T3 Remus Hairpin (tight uphill right-hand switchback)
      [795, 65, -630],
      [780, 63, -555],
      [715, 58, -485],

      // Long downhill DRS straight toward T4
      [580, 47, -365],
      [460, 35, -245],
      [365, 27, -145],

      // T4 Schlossgold (heavy braking downhill right)
      [315, 24, -80],
      [325, 23, -10],
      [395, 22, 45],

      // T5-T6 Rauch & T7 Würth (high-G sweeping left-handers)
      [515, 21, 100],
      [580, 19, 195],
      [535, 16, 305],
      [425, 13, 360],
      [300, 10, 375],

      // T8-T9 Rindt & T10 Red Bull Mobile (fast double right onto straight)
      [190, 7, 390],
      [105, 4.5, 415],
      [30, 1.8, 390],
      [4, 0.4, 335],
    ],
    corners: [
      { name: 'MAIN STRAIGHT', startProgress: 0.0, endProgress: 0.16 },
      { name: 'T1 LAUDA KURVE', startProgress: 0.16, endProgress: 0.24 },
      { name: 'T2 UPHILL DRS', startProgress: 0.24, endProgress: 0.37 },
      { name: 'T3 REMUS HAIRPIN', startProgress: 0.37, endProgress: 0.47 },
      { name: 'DOWNHILL DRS', startProgress: 0.47, endProgress: 0.58 },
      { name: 'T4 SCHLOSSGOLD', startProgress: 0.58, endProgress: 0.67 },
      { name: 'T6-7 RAUCH / WÜRTH', startProgress: 0.67, endProgress: 0.85 },
      { name: 'T9-10 RINDT', startProgress: 0.85, endProgress: 0.97 },
      { name: 'MAIN STRAIGHT', startProgress: 0.97, endProgress: 1.0 },
    ],
    drsZones: [
      { startProgress: 0.01, endProgress: 0.15 },
      { startProgress: 0.25, endProgress: 0.37 },
      { startProgress: 0.48, endProgress: 0.57 },
    ],
  },

  spa: {
    id: 'spa',
    name: 'SPA-FRANCORCHAMPS',
    country: 'BELGIUM',
    halfWidth: 7.4,
    runoffHalfWidth: 20.0,
    alpineMountains: true,
    controlPoints: [
      // Start/Finish Main Straight (gently downhill heading North -Z toward La Source)
      [0, 27, 600],
      [0, 25.5, 260],
      [0, 23, -90],
      [0, 21, -330],

      // T1 La Source (tight ~150° downhill right hairpin)
      [8, 20, -398],
      [36, 19.5, -440],
      [78, 19, -446],
      [110, 18.5, -418],
      [130, 17.5, -365],

      // Downhill plunge past the old pits to the Eau Rouge valley floor (~20m drop)
      [170, 12, -230],
      [215, 5.5, -90],
      [245, 1.5, 0],
      [268, 0, 70],

      // T2-T4 Eau Rouge (left) / Raidillon (right-left) — flat-out, steep +40m climb
      [334, 6, 168],
      [388, 20, 266],
      [508, 35, 362],
      [605, 40, 386],

      // Kemmel Straight (long uphill cresting DRS blast ~850m)
      [810, 48, 434],
      [1062, 58, 496],
      [1297, 68, 553],
      [1440, 73, 588],

      // T5-T7 Les Combes (R-L) & Malmedy (R) heavy-braking chicane at the summit
      [1500, 75, 604],
      [1536, 75, 626],
      [1550, 75, 664],
      [1568, 74.5, 700],
      [1600, 74, 728],
      [1622, 73, 762],
      [1630, 71.5, 815],

      // Downhill to T8 Bruxelles (Rivage) right hairpin
      [1640, 65, 920],
      [1644, 58, 1030],
      [1636, 54, 1098],
      [1610, 52.5, 1140],
      [1570, 51.5, 1150],
      [1530, 50.5, 1130],

      // T9 No Name (left)
      [1478, 48.5, 1112],
      [1425, 46, 1130],

      // T10-T11 Pouhon (ultra-fast downhill double-apex left)
      [1360, 41, 1190],
      [1310, 35, 1285],
      [1290, 28, 1395],
      [1292, 21, 1505],

      // T12-T14 Fagnes (R-L) & Stavelot (R) down at the valley floor
      [1290, 13, 1600],
      [1262, 4, 1670],
      [1250, -5, 1745],
      [1250, -14, 1830],
      [1228, -22, 1905],
      [1180, -25, 1945],
      [1110, -25, 1955],

      // Courbe Paul Frère & the long flat-out climb back north
      [1000, -22, 1920],
      [860, -15, 1820],
      [740, -8, 1680],
      [650, -1, 1520],
      [600, 6, 1360],

      // T17 Blanchimont (flat-out high-G left sweeper)
      [560, 12, 1210],
      [490, 18, 1080],
      [390, 22, 975],
      [280, 25, 895],

      // T18-T19 Bus Stop Chicane (heavy braking right-left onto the straight)
      [170, 26.5, 830],
      [118, 27, 800],
      [92, 27, 762],
      [78, 27, 722],
      [48, 27, 692],
      [14, 27, 660],
    ],
    corners: [
      { name: 'MAIN STRAIGHT', startProgress: 0.0, endProgress: 0.14 },
      { name: 'T1 LA SOURCE', startProgress: 0.14, endProgress: 0.185 },
      { name: 'EAU ROUGE DESCENT', startProgress: 0.185, endProgress: 0.245 },
      { name: 'T2-4 EAU ROUGE / RAIDILLON', startProgress: 0.245, endProgress: 0.32 },
      { name: 'KEMMEL STRAIGHT', startProgress: 0.32, endProgress: 0.452 },
      { name: 'T5-7 LES COMBES / MALMEDY', startProgress: 0.452, endProgress: 0.5 },
      { name: 'T8 BRUXELLES', startProgress: 0.5, endProgress: 0.565 },
      { name: 'T9 NO NAME', startProgress: 0.565, endProgress: 0.588 },
      { name: 'T10-11 POUHON', startProgress: 0.588, endProgress: 0.65 },
      { name: 'T12-14 FAGNES / STAVELOT', startProgress: 0.65, endProgress: 0.735 },
      { name: 'PAUL FRÈRE', startProgress: 0.735, endProgress: 0.855 },
      { name: 'T17 BLANCHIMONT', startProgress: 0.855, endProgress: 0.945 },
      { name: 'T18-19 BUS STOP', startProgress: 0.945, endProgress: 0.995 },
      { name: 'MAIN STRAIGHT', startProgress: 0.995, endProgress: 1.0 },
    ],
    drsZones: [
      { startProgress: 0.01, endProgress: 0.13 },
      { startProgress: 0.33, endProgress: 0.445 },
    ],
  },

  monaco: {
    id: 'monaco',
    name: 'MONACO',
    country: 'MONTE CARLO',
    halfWidth: 5.8,
    runoffHalfWidth: 10.0,
    alpineMountains: false,
    controlPoints: [
      // Start/Finish Boulevard Albert 1er (heading North -Z, harbour level)
      [0, 2, 227],
      [0, 2, 153.6],
      [0, 2, 80.3],
      [0, 2, 6.9],
      [0, 2, -66.5],
      [0, 2.1, -139.9],
      [0, 2.4, -150.9],

      // T1 Sainte Devote (90° right; escape road continues straight on)
      [2.3, 2.6, -159.4],
      [8.5, 3, -165.6],
      [17, 3.4, -167.9],

      // T2 Beau Rivage (steep uphill curved sweep, +38m to Casino Square)
      [28, 4, -167.9],
      [90, 7.3, -167.9],
      [152, 10.4, -167.9],
      [197.6, 12.8, -171.4],
      [242.2, 15.2, -181.8],
      [284.7, 17.5, -198.8],
      [324.1, 19.9, -222.1],
      [380.2, 23.5, -261.4],
      [436.3, 27.3, -300.7],
      [492.4, 31.1, -340],
      [548.5, 34.9, -379.3],
      [557.5, 35.6, -385.6],

      // T3 Massenet (long left over the crest)
      [572.9, 37.1, -399.7],
      [584.1, 38.7, -417.3],
      [590.4, 40.3, -437.2],
      [595.6, 41.8, -466.8],

      // T4 Casino Square (hilltop plaza right at y = 42m)
      [603.1, 42, -483.9],
      [617.5, 42, -495.8],
      [635.7, 42, -499.8],
      [653.8, 41.5, -495.1],
      [663.5, 41, -490],
      [706.3, 37.8, -467.2],
      [749.2, 34.4, -444.4],
      [758.9, 33.6, -439.3],

      // T5 Mirabeau Haute (downhill heavy-braking right)
      [765.5, 33, -433.7],
      [769.1, 32.4, -425.8],
      [771.3, 31.6, -415],
      [782.6, 27.7, -362.2],
      [784.9, 26.9, -351.4],

      // T6 Fairmont Grand Hotel Hairpin (slowest left-hand switchback in F1)
      [787.4, 26.4, -346.2],
      [792, 26, -342.6],
      [797.7, 25.5, -341.6],
      [803.3, 25, -343.2],
      [807.6, 24.6, -347.2],
      [809.5, 24.1, -352.7],
      [810.7, 23.3, -363.7],
      [814.4, 20.8, -399.5],
      [815.6, 20.1, -410.4],

      // T7 Mirabeau Bas (right)
      [818.4, 19.5, -419.1],
      [824.5, 18.9, -425.9],
      [832.9, 18.3, -429.6],
      [843.6, 17.5, -431.9],
      [885.7, 14.6, -440.9],
      [927.8, 11.8, -449.8],
      [938.5, 11.2, -452.1],

      // T8 Portier (right onto the seafront)
      [949.4, 10.7, -451.5],
      [958.5, 10.3, -445.6],
      [963.4, 9.9, -435.9],
      [962.9, 9.5, -425.1],
      [953.6, 8.7, -396.5],

      // T9 The Tunnel (fast curving right along the sea)
      [935.7, 8.1, -353],
      [911.4, 7.6, -312.6],
      [881.2, 7.2, -276.4],
      [845.9, 6.8, -245.2],
      [806.3, 6.4, -219.7],
      [763.3, 5.9, -200.5],
      [717.9, 5.5, -188],

      // Downhill tunnel exit to the harbour
      [651.4, 4.5, -175.1],
      [584.9, 3.5, -162.2],
      [518.4, 2.4, -149.2],
      [451.9, 2, -136.3],
      [441.1, 2, -134.2],

      // T10-T11 Nouvelle Chicane (left-right)
      [434.4, 2, -131.8],
      [428.7, 2, -127.6],
      [423, 2, -123.4],
      [416.3, 2, -121],

      // Harbour front
      [405.5, 2, -118.9],
      [341.8, 2, -106.6],
      [278.2, 2, -94.2],
      [214.5, 2, -81.8],
      [150.8, 2, -69.4],
      [140, 2, -67.3],

      // T12 Tabac (fast left along the yacht harbour)
      [117.8, 2, -59],
      [99.4, 2, -43.9],
      [87, 2, -23.6],
      [81.9, 2, -0.4],
      [81.3, 2, 10.6],
      [80, 2, 35.5],
      [79.4, 2, 46.5],

      // T13-T16 Swimming Pool (left-right, right-left)
      [80, 2, 60.9],
      [83.4, 2, 74.9],
      [86.8, 2, 88.8],
      [87.4, 2, 103.2],
      [86.8, 2, 114.2],
      [83, 2, 186.1],
      [82.5, 2, 197.1],
      [80.6, 2, 209.4],
      [76.5, 2, 221.1],
      [72.3, 2, 232.9],
      [70.5, 2, 245.2],
      [69.9, 2, 256.2],
      [66.5, 2, 320.1],
      [63.2, 2, 384],
      [62.6, 2, 395],

      // T17 La Rascasse (tight right)
      [59.5, 2, 404.2],
      [52, 2, 410.5],
      [42.4, 2, 411.9],
      [33.4, 2, 408.1],
      [27.7, 2, 400.2],
      [24, 2, 389.9],
      [6.2, 2, 341],
      [2.4, 2, 330.7],

      // T18 Anthony Noghes (right onto Start/Finish)
      [0.6, 2, 323.9],
      [0, 2, 317],
      [0, 2, 306],
      [0, 2, 266.5],
    ],
    corners: [
      { name: 'BOULEVARD ALBERT 1ER', startProgress: 0.0, endProgress: 0.105 },
      { name: 'T1 SAINTE DEVOTE', startProgress: 0.105, endProgress: 0.125 },
      { name: 'T2 BEAU RIVAGE', startProgress: 0.125, endProgress: 0.3 },
      { name: 'T3 MASSENET', startProgress: 0.3, endProgress: 0.322 },
      { name: 'T4 CASINO SQUARE', startProgress: 0.322, endProgress: 0.36 },
      { name: 'T5 MIRABEAU HAUTE', startProgress: 0.36, endProgress: 0.4 },
      { name: 'T6 FAIRMONT HAIRPIN', startProgress: 0.4, endProgress: 0.43 },
      { name: 'T7-8 MIRABEAU BAS / PORTIER', startProgress: 0.43, endProgress: 0.5 },
      { name: 'T9 TUNNEL', startProgress: 0.5, endProgress: 0.61 },
      { name: 'T10-11 NOUVELLE CHICANE', startProgress: 0.61, endProgress: 0.715 },
      { name: 'T12 TABAC', startProgress: 0.715, endProgress: 0.815 },
      { name: 'T13-16 SWIMMING POOL', startProgress: 0.815, endProgress: 0.89 },
      { name: 'T17 LA RASCASSE', startProgress: 0.89, endProgress: 0.958 },
      { name: 'T18 ANTHONY NOGHES', startProgress: 0.958, endProgress: 0.978 },
      { name: 'BOULEVARD ALBERT 1ER', startProgress: 0.978, endProgress: 1.0 },
    ],
    drsZones: [{ startProgress: 0.01, endProgress: 0.1 }],
  },
};

export class Circuit {
  public readonly def: TrackDefinition;
  public readonly halfWidth: number;
  public readonly kerbWidth = 1.3;
  public readonly runoffHalfWidth: number;
  public readonly nodes: TrackNode[] = [];
  public readonly totalLength: number;
  public readonly brakingBoards: BrakingBoard[] = [];
  public readonly boundsMin = new THREE.Vector3(Infinity, Infinity, Infinity);
  public readonly boundsMax = new THREE.Vector3(-Infinity, -Infinity, -Infinity);

  private readonly numSamples = 960;
  // Speed-dependent F1 braking deceleration curve (~92% human-achievable threshold):
  // aBrake(v) = 21.0 + 0.0032 * v^2  (~48 m/s² / 4.9G at 330 km/h, ~34 m/s² at 230 km/h, ~23 m/s² at 90 km/h)
  private readonly brakeDecelBase = 21.0;
  private readonly brakeDecelAeroK = 0.0032;

  constructor(trackId: TrackId = 'monza') {
    this.def = TRACK_DEFINITIONS[trackId];
    this.halfWidth = this.def.halfWidth;
    this.runoffHalfWidth = this.def.runoffHalfWidth;

    const controlVecs = this.def.controlPoints.map(([x, y, z]) => new THREE.Vector3(x, y, z));
    const curve = new THREE.CatmullRomCurve3(controlVecs, true, 'centripetal', 0.5);

    const pts = curve.getSpacedPoints(this.numSamples);
    pts.pop();

    const up = new THREE.Vector3(0, 1, 0);
    let cumDist = 0;

    for (let i = 0; i < pts.length; i++) {
      const prev = pts[(i - 1 + pts.length) % pts.length];
      const curr = pts[i];
      const next = pts[(i + 1) % pts.length];

      if (i > 0) {
        cumDist += curr.distanceTo(prev);
      }

      this.boundsMin.min(curr);
      this.boundsMax.max(curr);

      const tangent = new THREE.Vector3().subVectors(next, prev).normalize();
      const rightFlat = new THREE.Vector3().crossVectors(tangent, up).normalize();

      // Signed horizontal curvature (+ = right turn, - = left turn)
      const v1 = new THREE.Vector3(curr.x - prev.x, 0, curr.z - prev.z);
      const v2 = new THREE.Vector3(next.x - curr.x, 0, next.z - curr.z);
      const segLen = Math.max(0.1, (v1.length() + v2.length()) * 0.5);
      v1.normalize();
      v2.normalize();
      const crossY = v1.x * v2.z - v1.z * v2.x;
      const signedCurv = Math.asin(Math.max(-1, Math.min(1, crossY))) / segLen;

      // Realistic gentle road camber into corners (up to ~3.8°)
      const bankRad = Math.max(-0.065, Math.min(0.065, -signedCurv * 3.0));
      const bankQuat = new THREE.Quaternion().setFromAxisAngle(tangent, bankRad);
      const right = rightFlat.clone().applyQuaternion(bankQuat).normalize();
      const normal = new THREE.Vector3().crossVectors(right, tangent).normalize();

      const absCurv = Math.abs(signedCurv);
      const leftKerb = absCurv > 0.0046 && (signedCurv < 0 || absCurv > 0.0085);
      const rightKerb = absCurv > 0.0046 && (signedCurv > 0 || absCurv > 0.0085);

      this.nodes.push({
        pos: curr.clone(),
        tangent,
        right,
        normal,
        bankRad,
        curvature: signedCurv,
        dist: cumDist,
        progress: 0,
        leftKerb,
        rightKerb,
        leftBarrierDist: this.runoffHalfWidth,
        rightBarrierDist: this.runoffHalfWidth,
        leftRunoffType: 'grass',
        rightRunoffType: 'grass',
        isMonzaEscapeZone: false,
        isTunnel: false,
        leftRunoffWidth: this.runoffHalfWidth,
        rightRunoffWidth: this.runoffHalfWidth,
        idealSpeedMs: 92,
        brakeZoneIntensity: 0,
        racingLineOffset: 0,
      });
    }

    this.totalLength = cumDist + pts[0].distanceTo(pts[pts.length - 1]);
    for (let i = 0; i < this.nodes.length; i++) {
      this.nodes[i].progress = this.nodes[i].dist / this.totalLength;
    }

    this.configureRunoffsAndBarriers();
    this.dilateKerbs(2);
    this.computeIdealSpeedProfile();
    this.buildBrakingBoards();
  }

  /**
   * Computes exact braking distance (meters) using the speed-dependent F1 aero braking curve:
   *   aBrake(v) = 21.0 + 0.0032 * v^2
   * Exact integral: ∫ (v / (A + B*v^2)) dv = ln((A + B*v0^2) / (A + B*v1^2)) / (2*B)
   */
  public computeBrakingDistance(fromSpeedMs: number, toSpeedMs: number): number {
    const v0 = Math.max(0, fromSpeedMs);
    const v1 = Math.max(0, toSpeedMs);
    if (v0 <= v1) return 0;
    const A = this.brakeDecelBase;
    const B = this.brakeDecelAeroK;
    return Math.log((A + B * v0 * v0) / (A + B * v1 * v1)) / (2 * B);
  }

  /**
   * Configures authentic per-section barrier distances, open paved escape zones,
   * and outer gravel traps for Monza, Red Bull Ring, Spa and Monaco, with curvature-safe inner clamping.
   */
  private configureRunoffsAndBarriers(): void {
    const n = this.nodes.length;
    const isMonza = this.def.id === 'monza';
    const isSpa = this.def.id === 'spa';
    const isMonaco = this.def.id === 'monaco';

    for (let i = 0; i < n; i++) {
      const nd = this.nodes[i];
      const p = nd.progress;

      let leftDist = isMonza ? 20.0 : 22.0;
      let rightDist = isMonza ? 20.0 : 22.0;
      let leftType: RunoffType = 'grass';
      let rightType: RunoffType = 'grass';
      let isEscape = false;

      if (isMonza) {
        if (p < 0.135 || p > 0.975) {
          // Main Straight: authentic close pit wall on left (15m), grandstand wall on right (22m)
          leftDist = 15.0;
          rightDist = 22.0;
          leftType = 'asphalt';
          rightType = 'grass';
        } else if (p >= 0.135 && p <= 0.215) {
          // T1-2 Variante del Rettifilo: massive wide-open paved asphalt escape zone (55m outside/escape, 32m inside)
          leftDist = 55.0;
          rightDist = 32.0;
          leftType = 'asphalt';
          rightType = 'asphalt';
          isEscape = true;
        } else if (p >= 0.325 && p <= 0.415) {
          // T4-5 Variante della Roggia: wide 45m open asphalt escape runoff
          leftDist = 45.0;
          rightDist = 45.0;
          leftType = 'asphalt';
          rightType = 'asphalt';
          isEscape = true;
        } else if (p > 0.415 && p <= 0.56) {
          // T6-7 Curva di Lesmo 1 & 2 (right-handers): authentic outer gravel traps (28m outside on left)
          leftDist = 28.0;
          rightDist = 18.0;
          leftType = 'gravel';
          rightType = 'grass';
        } else if (p >= 0.64 && p <= 0.755) {
          // T8-10 Variante Ascari: wide 42m outer gravel/asphalt runoff
          leftDist = 42.0;
          rightDist = 42.0;
          leftType = 'gravel';
          rightType = p < 0.675 ? 'gravel' : 'asphalt';
        } else if (p >= 0.84 && p <= 0.975) {
          // T11 Curva Alboreto (Parabolica, long right-hander): wide 46m iconic Monza paved asphalt outer runoff
          leftDist = 46.0;
          rightDist = 20.0;
          leftType = 'asphalt';
          rightType = 'grass';
        }
      } else if (isSpa) {
        // Circuit de Spa-Francorchamps (Belgium)
        const set = (l: number, r: number, lt: RunoffType, rt: RunoffType): void => {
          leftDist = l;
          rightDist = r;
          leftType = lt;
          rightType = rt;
        };
        if (p < 0.13 || p > 0.995) {
          // Main Straight: pit wall on left (15m), grandstands on right (22m)
          set(15.0, 22.0, 'asphalt', 'grass');
        } else if (p <= 0.19) {
          // T1 La Source (right hairpin): wide red/yellow paved outer runoff on left
          set(48.0, 22.0, 'asphalt', 'asphalt');
        } else if (p >= 0.245 && p <= 0.325) {
          // T2-4 Eau Rouge / Raidillon (L-R-L, net left): wide painted asphalt runoff, widest on outside right
          set(30.0, 42.0, 'asphalt', 'asphalt');
        } else if (p >= 0.445 && p <= 0.5) {
          // T5-7 Les Combes / Malmedy chicane: gravel traps both sides
          set(34.0, 30.0, 'gravel', 'gravel');
        } else if (p > 0.5 && p <= 0.565) {
          // T8 Bruxelles (right hairpin): paved outer runoff on left
          set(40.0, 22.0, 'asphalt', 'grass');
        } else if (p > 0.565 && p <= 0.59) {
          // T9 No Name (left)
          set(22.0, 28.0, 'grass', 'grass');
        } else if (p > 0.59 && p <= 0.65) {
          // T10-11 Pouhon (fast double-apex left): wide paved outer runoff on right
          set(22.0, 46.0, 'grass', 'asphalt');
        } else if (p > 0.65 && p <= 0.735) {
          // T12-14 Fagnes / Stavelot (R-L-R): outer gravel traps
          set(36.0, 26.0, 'gravel', 'gravel');
        } else if (p >= 0.855 && p <= 0.945) {
          // T17 Blanchimont (flat-out left): outer gravel on right
          set(22.0, 34.0, 'grass', 'gravel');
        } else if (p > 0.945 && p <= 0.995) {
          // T18-19 Bus Stop chicane: wide red/yellow paved runoff both sides
          set(40.0, 40.0, 'asphalt', 'asphalt');
        }
      } else if (isMonaco) {
        // Circuit de Monaco: Armco hard against the street on both sides, paved all the way to the rail
        leftType = 'asphalt';
        rightType = 'asphalt';
        leftDist = this.halfWidth + 3.4;
        rightDist = this.halfWidth + 3.4;
        nd.isTunnel = p >= 0.5 && p <= 0.61;
        if (nd.isTunnel) {
          leftDist = this.halfWidth + 2.6;
          rightDist = this.halfWidth + 2.6;
        } else if (p < 0.1 || p > 0.98) {
          // Boulevard Albert 1er: slightly wider pit straight
          leftDist = this.halfWidth + 4.5;
          rightDist = this.halfWidth + 4.5;
        } else if (p <= 0.125) {
          // T1 Sainte Devote (right): paved escape road on the outside left
          leftDist = 26.0;
        } else if (p >= 0.675 && p <= 0.71) {
          // T10-11 Nouvelle Chicane (left-right): escape road straight on, outside right
          rightDist = 18.0;
        }
      } else {
        // Red Bull Ring (Spielberg, Austria)
        if (p < 0.165 || p > 0.985) {
          // Main Straight: pit wall on inside right (16m), grandstand on left (22m)
          leftDist = 22.0;
          rightDist = 16.0;
          leftType = 'grass';
          rightType = 'asphalt';
        } else if (p >= 0.165 && p <= 0.255) {
          // T1 Niki Lauda Kurve (right-hander): wide Austrian paved asphalt runoff on outside left
          leftDist = 44.0;
          rightDist = 22.0;
          leftType = 'asphalt';
          rightType = 'asphalt';
        } else if (p >= 0.37 && p <= 0.48) {
          // T3 Remus Hairpin (tight uphill right): huge 48m paved asphalt outer runoff on left
          leftDist = 48.0;
          rightDist = 24.0;
          leftType = 'asphalt';
          rightType = 'grass';
        } else if (p >= 0.58 && p <= 0.69) {
          // T4 Schlossgold (downhill left in spline): wide 44m paved asphalt outer runoff on right
          leftDist = 24.0;
          rightDist = 44.0;
          leftType = 'grass';
          rightType = 'asphalt';
        } else if (p > 0.69 && p <= 0.855) {
          // T6-7 Rauch / Würth: authentic outer gravel traps
          if (p <= 0.725) {
            leftDist = 22.0;
            rightDist = 34.0;
            leftType = 'grass';
            rightType = 'gravel';
          } else {
            leftDist = 36.0;
            rightDist = 22.0;
            leftType = 'gravel';
            rightType = 'grass';
          }
        } else if (p > 0.855 && p <= 0.985) {
          // T9-10 Rindt (fast double right): wide 42m paved asphalt outer runoff on left
          leftDist = 42.0;
          rightDist = 22.0;
          leftType = 'asphalt';
          rightType = 'asphalt';
        }
      }

      nd.leftBarrierDist = leftDist;
      nd.rightBarrierDist = rightDist;
      nd.leftRunoffType = leftType;
      nd.rightRunoffType = rightType;
      nd.isMonzaEscapeZone = isEscape;
    }

    // 1. Smooth section-to-section barrier flares so walls transition organically
    for (let pass = 0; pass < 10; pass++) {
      const nextL = new Float32Array(n);
      const nextR = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        const p = this.nodes[(i - 1 + n) % n];
        const c = this.nodes[i];
        const nx = this.nodes[(i + 1) % n];
        nextL[i] = (p.leftBarrierDist + c.leftBarrierDist * 2 + nx.leftBarrierDist) * 0.25;
        nextR[i] = (p.rightBarrierDist + c.rightBarrierDist * 2 + nx.rightBarrierDist) * 0.25;
      }
      for (let i = 0; i < n; i++) {
        this.nodes[i].leftBarrierDist = nextL[i];
        this.nodes[i].rightBarrierDist = nextR[i];
      }
    }

    // 2. Curvature-safe inner clamping so inner strips/barriers NEVER self-intersect in tight chicanes/hairpins
    const minInner = this.halfWidth + 3.0;
    for (let i = 0; i < n; i++) {
      const nd = this.nodes[i];
      const absCurv = Math.abs(nd.curvature);
      if (absCurv > 0.002) {
        const safeInner = Math.max(minInner, 0.45 / absCurv);
        if (nd.curvature > 0.002) {
          nd.rightBarrierDist = Math.min(nd.rightBarrierDist, safeInner);
        } else {
          nd.leftBarrierDist = Math.min(nd.leftBarrierDist, safeInner);
        }
      }
    }

    // 3. Minimum-biased smoothing passes so pinched inner corners blend smoothly without ever exceeding safeInner
    for (let pass = 0; pass < 4; pass++) {
      const nextL = new Float32Array(n);
      const nextR = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        const p = this.nodes[(i - 1 + n) % n];
        const c = this.nodes[i];
        const nx = this.nodes[(i + 1) % n];
        nextL[i] = Math.min(c.leftBarrierDist, (p.leftBarrierDist + c.leftBarrierDist * 2 + nx.leftBarrierDist) * 0.25);
        nextR[i] = Math.min(c.rightBarrierDist, (p.rightBarrierDist + c.rightBarrierDist * 2 + nx.rightBarrierDist) * 0.25);
      }
      for (let i = 0; i < n; i++) {
        this.nodes[i].leftBarrierDist = nextL[i];
        this.nodes[i].rightBarrierDist = nextR[i];
      }
    }

    // 4. Keep legacy leftRunoffWidth / rightRunoffWidth strictly synced to leftBarrierDist / rightBarrierDist
    for (let i = 0; i < n; i++) {
      this.nodes[i].leftRunoffWidth = this.nodes[i].leftBarrierDist;
      this.nodes[i].rightRunoffWidth = this.nodes[i].rightBarrierDist;
    }
  }

  /**
   * Computes realistic backward-integrated F1 braking & speed profile around the lap
   * using the speed-dependent aero deceleration curve aBrake(v) = 21.0 + 0.0032 * v^2.
   * Powers both the 3D green/yellow/red Dynamic Racing Line and Braking Assist!
   */
  private computeIdealSpeedProfile(): void {
    const n = this.nodes.length;
    const stepLen = this.totalLength / n;
    const vMax = 94; // ~338 km/h
    const A = this.brakeDecelBase;
    const B = this.brakeDecelAeroK;
    const expFactor = Math.exp(2 * B * stepLen);

    // 1. Cornering speed limit from curvature (higher aero grip at higher speed)
    const rawLimit = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      // Look across a small window to capture tight chicanes cleanly
      let maxCurv = 0;
      for (let k = -2; k <= 2; k++) {
        maxCurv = Math.max(maxCurv, Math.abs(this.nodes[(i + k + n) % n].curvature));
      }
      if (maxCurv < 0.0012) {
        rawLimit[i] = vMax;
      } else {
        // Effective F1 lateral acceleration (~22 m/s^2 low speed up to ~44 m/s^2 with downforce)
        const vEst = Math.sqrt(28 / maxCurv);
        const aeroLatG = Math.min(44, 17 + 0.0042 * vEst * vEst);
        rawLimit[i] = Math.max(17, Math.min(vMax, Math.sqrt(aeroLatG / maxCurv)));
      }
    }

    // 2. Exact speed-dependent backward braking pass (2 full laps to wrap seamlessly around start/finish)
    // Solving computeBrakingDistance(vAllow, vNext) === stepLen:
    //   (A + B * vAllow^2) = (A + B * vNext^2) * exp(2 * B * stepLen)
    const ideal = new Float32Array(rawLimit);
    for (let pass = 0; pass < 2; pass++) {
      for (let i = n - 1; i >= 0; i--) {
        const nextIdx = (i + 1) % n;
        const vNext = ideal[nextIdx];
        const vSqAllow = ((A + B * vNext * vNext) * expFactor - A) / B;
        const vAllow = Math.sqrt(Math.max(0, vSqAllow));
        if (vAllow < ideal[i]) {
          ideal[i] = vAllow;
        }
      }
    }

    // 3. Assign idealSpeedMs, exact-synchronized brakeZoneIntensity, and smooth racing-line apex hugging
    for (let i = 0; i < n; i++) {
      const nd = this.nodes[i];
      nd.idealSpeedMs = ideal[i];

      // Required local deceleration right at node i (and 2 nodes ahead for a brief yellow lift warning)
      const v0 = ideal[i];
      const v1 = ideal[(i + 1) % n];
      const v2 = ideal[(i + 2) % n];
      const v3 = ideal[(i + 3) % n];

      const aAvail = A + B * v0 * v0;
      const decNow = Math.max(0, (v0 * v0 - v1 * v1) / (2 * stepLen));
      const decSoon = Math.max(0, (v1 * v1 - v3 * v3) / (4 * stepLen));
      // Full RED (>= 0.80) right where idealSpeedMs starts braking; brief YELLOW (~0.35) ~12m before
      const intensityNow = Math.min(1, decNow / (aAvail * 0.72));
      const intensityWarn = Math.min(0.42, (decSoon / (aAvail * 0.85)) * 0.42);
      const smallLift = Math.max(0, (v0 - v2) / 14);
      nd.brakeZoneIntensity = Math.max(0, Math.min(1, Math.max(intensityNow, intensityWarn, smallLift)));

      // Gently pull racing line toward inside apex in corners, outside on entry/exit
      const curv = nd.curvature;
      const targetLat = Math.max(-this.halfWidth * 0.58, Math.min(this.halfWidth * 0.58, curv * 320));
      nd.racingLineOffset = targetLat;
    }

    // Smooth racing line lateral offset so the ribbon flows like real rubber
    for (let pass = 0; pass < 6; pass++) {
      const sm = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        sm[i] =
          (this.nodes[(i - 2 + n) % n].racingLineOffset +
            this.nodes[(i - 1 + n) % n].racingLineOffset * 2 +
            this.nodes[i].racingLineOffset * 3 +
            this.nodes[(i + 1) % n].racingLineOffset * 2 +
            this.nodes[(i + 2) % n].racingLineOffset) /
          9;
      }
      for (let i = 0; i < n; i++) {
        this.nodes[i].racingLineOffset = sm[i];
      }
    }
  }

  private dilateKerbs(radius: number): void {
    const n = this.nodes.length;
    const origL = this.nodes.map((nd) => nd.leftKerb);
    const origR = this.nodes.map((nd) => nd.rightKerb);
    for (let i = 0; i < n; i++) {
      let l = false;
      let r = false;
      for (let k = -radius; k <= radius; k++) {
        const idx = (i + k + n) % n;
        if (origL[idx]) l = true;
        if (origR[idx]) r = true;
      }
      this.nodes[i].leftKerb = l;
      this.nodes[i].rightKerb = r;
    }
  }

  private buildBrakingBoards(): void {
    const n = this.nodes.length;
    const stepLen = this.totalLength / n;
    let lastBoardIdx = -60;

    for (let i = 0; i < n; i++) {
      const currC = Math.abs(this.nodes[i].curvature);
      const prevC = Math.abs(this.nodes[(i - 10 + n) % n].curvature);
      if (currC > 0.0082 && prevC < 0.0032 && i - lastBoardIdx > 55) {
        lastBoardIdx = i;
        const side: 1 | -1 = this.nodes[i].curvature > 0 ? -1 : 1;
        const distances: Array<150 | 100 | 50> = [150, 100, 50];
        for (const d of distances) {
          const offsetNodes = Math.round(d / stepLen);
          const bIdx = (i - offsetNodes + n) % n;
          const nd = this.nodes[bIdx];
          const boardPos = nd.pos
            .clone()
            .addScaledVector(nd.right, side * (this.halfWidth + 2.8));
          boardPos.y += 1.05;
          this.brakingBoards.push({
            pos: boardPos,
            tangent: nd.tangent.clone(),
            right: nd.right.clone(),
            distanceMeters: d,
            side,
          });
        }
      }
    }
  }

  public getStartTransform(): { pos: THREE.Vector3; yaw: number } {
    const nd = this.nodes[10];
    const yaw = Math.atan2(-nd.tangent.x, -nd.tangent.z);
    return {
      pos: nd.pos.clone(),
      yaw,
    };
  }

  private getCornerName(progress: number): string {
    for (const c of this.def.corners) {
      if (progress >= c.startProgress && progress <= c.endProgress) {
        return c.name;
      }
    }
    return this.def.name;
  }

  private isProgressInDrs(progress: number): boolean {
    for (const z of this.def.drsZones) {
      if (progress >= z.startProgress && progress <= z.endProgress) return true;
    }
    return false;
  }

  public samplePoint(x: number, z: number, hintIndex = -1): TrackSample {
    const n = this.nodes.length;
    let bestIdx = 0;
    let bestDistSq = Infinity;

    if (hintIndex >= 0 && hintIndex < n) {
      const windowRadius = 34;
      for (let offset = -windowRadius; offset <= windowRadius; offset++) {
        const idx = (hintIndex + offset + n) % n;
        const p = this.nodes[idx].pos;
        const dx = x - p.x;
        const dz = z - p.z;
        const dSq = dx * dx + dz * dz;
        if (dSq < bestDistSq) {
          bestDistSq = dSq;
          bestIdx = idx;
        }
      }
    }

    if (bestDistSq > 4500) {
      bestDistSq = Infinity;
      for (let i = 0; i < n; i++) {
        const p = this.nodes[i].pos;
        const dx = x - p.x;
        const dz = z - p.z;
        const dSq = dx * dx + dz * dz;
        if (dSq < bestDistSq) {
          bestDistSq = dSq;
          bestIdx = i;
        }
      }
    }

    const nd = this.nodes[bestIdx];
    const nextNd = this.nodes[(bestIdx + 1) % n];
    const prevNd = this.nodes[(bestIdx - 1 + n) % n];

    const dx = x - nd.pos.x;
    const dz = z - nd.pos.z;
    const along = dx * nd.tangent.x + dz * nd.tangent.z;

    let a = nd;
    let b = nextNd;
    let t = 0;

    if (along >= 0) {
      const segLen = Math.max(0.01, nd.pos.distanceTo(nextNd.pos));
      t = Math.min(1, along / segLen);
    } else {
      a = prevNd;
      b = nd;
      const segLen = Math.max(0.01, prevNd.pos.distanceTo(nd.pos));
      t = Math.max(0, 1 + along / segLen);
    }

    const center = new THREE.Vector3().lerpVectors(a.pos, b.pos, t);
    const tangent = new THREE.Vector3().lerpVectors(a.tangent, b.tangent, t).normalize();
    const right = new THREE.Vector3().lerpVectors(a.right, b.right, t).normalize();
    const normal = new THREE.Vector3().lerpVectors(a.normal, b.normal, t).normalize();

    const relX = x - center.x;
    const relZ = z - center.z;
    const lateralOffset = relX * right.x + relZ * right.z;

    const clampedLatForBank = Math.max(-this.halfWidth - 2.5, Math.min(this.halfWidth + 2.5, lateralOffset));
    const height = center.y + clampedLatForBank * right.y;

    const absLat = Math.abs(lateralOffset);
    const hasKerbOnSide = lateralOffset > 0 ? nd.rightKerb : nd.leftKerb;
    const localBarrierLimit =
      lateralOffset > 0
        ? a.rightBarrierDist + (b.rightBarrierDist - a.rightBarrierDist) * t
        : a.leftBarrierDist + (b.leftBarrierDist - a.leftBarrierDist) * t;
    const sideRunoffType = lateralOffset > 0 ? nd.rightRunoffType : nd.leftRunoffType;

    let surface: SurfaceType = 'asphalt';
    let frictionMul = 1.0;
    let rollingDragMul = 1.0;
    let onKerb = false;

    if (absLat <= this.halfWidth) {
      surface = 'asphalt';
      frictionMul = 1.0;
    } else if (hasKerbOnSide && absLat <= this.halfWidth + this.kerbWidth) {
      surface = 'kerb';
      frictionMul = 0.88;
      rollingDragMul = 1.28;
      onKerb = true;
    } else if (absLat <= this.halfWidth + 2.2) {
      surface = 'asphalt';
      frictionMul = 0.91;
      rollingDragMul = 1.12;
    } else {
      surface = 'offtrack';
      if (sideRunoffType === 'asphalt') {
        // Paved asphalt escape runoff: realistic high-grip tarmac instead of grass bogging
        frictionMul = 0.9;
        rollingDragMul = 1.15;
      } else if (sideRunoffType === 'gravel') {
        // Deep FIA gravel trap: heavy deceleration and low lateral grip
        frictionMul = 0.42;
        rollingDragMul = 5.2;
      } else {
        // Grass verge
        frictionMul = 0.48;
        rollingDragMul = 3.8;
      }
    }

    let wallPenetration = 0;
    let wallPushDirX = 0;
    let wallPushDirZ = 0;
    if (absLat > localBarrierLimit) {
      wallPenetration = absLat - localBarrierLimit;
      const sign = lateralOffset > 0 ? -1 : 1;
      wallPushDirX = right.x * sign;
      wallPushDirZ = right.z * sign;
    }

    const progress = (a.progress + (b.progress < a.progress ? 1 - a.progress : b.progress - a.progress) * t) % 1;
    const sector: 1 | 2 | 3 = progress < 0.333 ? 1 : progress < 0.666 ? 2 : 3;

    return {
      index: bestIdx,
      progress,
      lateralOffset,
      height,
      tangent,
      right,
      normal,
      center,
      surface,
      frictionMul,
      rollingDragMul,
      onKerb,
      wallPenetration,
      wallPushDirX,
      wallPushDirZ,
      sector,
      inDrsZone: this.isProgressInDrs(progress),
      cornerName: this.getCornerName(progress),
    };
  }
}
