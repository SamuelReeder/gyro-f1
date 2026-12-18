import * as THREE from 'three';

export type TrackId = 'monza' | 'redbullring' | 'spa' | 'monaco' | 'silverstone' | 'suzuka';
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
  /** The lap crosses over itself on a bridge: enables elevation-aware projection in samplePoint() */
  figureEight?: boolean;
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
  /** Lateral distance (m) beyond which the runoff turns into a deep gravel trap; Infinity when there is none */
  leftGravelFrom: number;
  rightGravelFrom: number;
  isMonzaEscapeZone: boolean;
  /** True along the covered Monaco Tunnel section (false on every other circuit) */
  isTunnel: boolean;
  /** True where the road is carried on the crossover bridge deck (figure-8 circuits only) */
  isBridge: boolean;
  leftRunoffWidth: number;
  rightRunoffWidth: number;
  /** Ideal F1 speed (m/s) through this point for dynamic racing line & braking assist */
  idealSpeedMs: number;
  /** Braking zone intensity [0 = full throttle, 0.5 = lift, 1 = heavy braking] */
  brakeZoneIntensity: number;
  /** Ideal lateral racing-line offset (- = left, + = right) */
  racingLineOffset: number;
}

/** Corner runoff zone: [from, to, side, barrier distance, surface, gravelFrom] */
type RunoffZone = [number, number, 1 | -1, number, RunoffType, number];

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
 * 5. Silverstone Circuit (British GP, ~5.89 km, ~12m of gentle rolling airfield elevation)
 * 6. Suzuka Circuit (Japanese GP, ~5.81 km, the only figure-8 in F1: the back straight bridges the run out of Degner)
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

  silverstone: {
    id: 'silverstone',
    name: 'Silverstone GP',
    country: 'Great Britain',
    halfWidth: 7.4,
    runoffHalfWidth: 20.0,
    alpineMountains: false,
    controlPoints: [
      // Hamilton Straight (Start/Finish, heading -Z)
      [1.82, 4, 0],
      [0, 4.07, -18.92],
      [0, 4.13, -38.09],
      [0, 4.25, -83.71],
      [0, 4.34, -129.36],
      [0, 4.42, -175.01],
      [0, 4.5, -220.66],
      [0, 4.58, -266.31],
      [0, 4.67, -311.95],
      [0, 4.78, -357.6],
      [0, 4.88, -403.08],
      [1.36, 4.92, -422.03],

      // T1 Abbey (fast right)
      [3.39, 4.95, -440.59],
      [7.11, 4.98, -458.51],
      [13.05, 4.99, -475.48],
      [21.47, 5, -491.26],
      [32.28, 4.99, -505.74],
      [45.07, 4.96, -519],
      [59.3, 4.9, -531.23],
      [74.46, 4.83, -542.72],
      [90.14, 4.74, -553.73],
      [127.68, 4.5, -579.35],

      // T2 Farm (flat-out left)
      [143.17, 4.38, -590.55],
      [158, 4.26, -602.45],
      [171.79, 4.15, -615.39],
      [184.17, 4.03, -629.6],
      [194.84, 3.92, -645.14],
      [203.57, 3.8, -661.94],
      [210.64, 3.66, -679.65],
      [216.53, 3.51, -697.9],
      [221.66, 3.36, -716.45],
      [232.55, 2.98, -760.76],
      [243.25, 2.59, -805.12],
      [247.9, 2.44, -823.78],

      // T3 Village (tight right)
      [251.8, 2.32, -838.4],
      [255.11, 2.24, -848.88],
      [259.38, 2.16, -858.83],
      [265.78, 2.09, -867],
      [274.57, 2.02, -871.74],
      [284.57, 1.95, -872.7],
      [294.67, 1.88, -870.22],
      [304.36, 1.81, -865.43],
      [317.01, 1.7, -857.18],
      [332.72, 1.58, -846.04],
      [348.39, 1.46, -834.82],

      // T4 The Loop (slow left hairpin)
      [360.88, 1.38, -826.22],
      [370.25, 1.32, -820.63],
      [379.79, 1.28, -816.45],
      [389.16, 1.24, -814.82],
      [397.6, 1.22, -816.69],
      [404.12, 1.2, -822.25],
      [408.22, 1.2, -830.66],
      [409.9, 1.21, -840.72],
      [409.61, 1.22, -851.41],
      [407.02, 1.24, -866.15],
      [401.79, 1.29, -884.62],
      [395.4, 1.35, -902.78],

      // T5 Aintree (flat left)
      [388, 1.42, -920.55],
      [379.55, 1.5, -937.85],
      [370.06, 1.59, -954.59],
      [361.81, 1.66, -967.34],
      [352.61, 1.73, -979.32],
      [341.83, 1.8, -989.49],
      [329, 1.88, -996.56],
      [314.55, 1.98, -1000.29],
      [299.58, 2.08, -1002.47],

      // Wellington Straight (DRS zone 1)
      [280.44, 2.22, -1004.45],
      [234.97, 2.61, -1008.4],
      [189.49, 3.05, -1012.23],
      [144, 3.51, -1016.04],
      [98.51, 3.98, -1019.84],
      [53.02, 4.42, -1023.65],
      [7.53, 4.81, -1027.49],
      [-37.96, 5.14, -1031.35],
      [-83.44, 5.49, -1035.19],
      [-128.94, 5.83, -1038.97],
      [-174.44, 6.14, -1042.65],
      [-219.95, 6.4, -1046.2],
      [-265.46, 6.56, -1049.67],
      [-310.94, 6.59, -1052.52],

      // T6 Brooklands (long left)
      [-326.01, 6.56, -1052.41],
      [-340.86, 6.5, -1050.71],
      [-355.21, 6.42, -1046.73],
      [-368.65, 6.32, -1040.19],
      [-380.67, 6.22, -1031.39],
      [-390.51, 6.12, -1020.45],
      [-395.67, 6.05, -1011.14],
      [-398.98, 5.95, -997.2],
      [-397.6, 5.87, -982.83],
      [-392.37, 5.81, -968.97],
      [-385.03, 5.77, -955.76],
      [-374.9, 5.71, -939.38],

      // T7 Luffield (long right hairpin)
      [-367.13, 5.67, -926.32],
      [-360.24, 5.63, -912.85],
      [-355.27, 5.59, -898.75],
      [-353.42, 5.55, -884.11],
      [-355.34, 5.52, -869.58],
      [-361.04, 5.49, -856.14],
      [-370.28, 5.46, -845.01],
      [-382.46, 5.44, -837.28],
      [-396.47, 5.42, -833.49],
      [-411.09, 5.41, -833.65],
      [-425.18, 5.4, -837.6],
      [-437.8, 5.4, -845],
      [-448.09, 5.42, -855.4],
      [-455.6, 5.46, -868.07],
      [-460.62, 5.51, -882.17],
      [-464.19, 5.57, -896.89],
      [-468.05, 5.67, -915.75],
      [-476.98, 5.95, -960.52],

      // T8 Woodcote (flat right)
      [-484.89, 6.28, -1005.41],
      [-486.83, 6.42, -1024.48],
      [-487.36, 6.56, -1043.61],
      [-486.47, 6.7, -1062.74],
      [-484.32, 6.84, -1081.78],
      [-480.98, 6.96, -1100.63],
      [-476.26, 7.08, -1119.07],
      [-469.81, 7.2, -1136.87],
      [-461.46, 7.33, -1153.83],
      [-451.35, 7.46, -1169.86],
      [-439.81, 7.59, -1185.01],

      // National Pits Straight
      [-427.24, 7.73, -1199.45],
      [-414.02, 7.86, -1213.39],
      [-381.49, 8.19, -1245.36],
      [-348.37, 8.5, -1276.76],
      [-315.02, 8.79, -1307.94],
      [-281.53, 9.04, -1338.95],
      [-247.87, 9.25, -1369.78],
      [-213.98, 9.46, -1400.36],
      [-179.72, 9.66, -1430.43],
      [-164.98, 9.74, -1442.67],

      // T9 Copse (very fast right)
      [-149.89, 9.81, -1454.31],
      [-134.3, 9.87, -1464.98],
      [-118.08, 9.92, -1474.27],
      [-101.2, 9.96, -1481.78],
      [-83.74, 9.99, -1487.11],
      [-65.9, 10, -1489.96],
      [-47.95, 9.99, -1490.13],
      [-30.17, 9.97, -1487.56],
      [-12.76, 9.94, -1482.43],
      [4.15, 9.89, -1475.09],

      // Run to Maggotts
      [20.56, 9.83, -1466.04],
      [36.53, 9.76, -1455.79],
      [52.14, 9.69, -1444.72],
      [87.95, 9.51, -1416.61],
      [122.36, 9.35, -1386.7],
      [155.23, 9.23, -1355.1],
      [186.56, 9.2, -1321.96],
      [216.67, 9.3, -1287.66],
      [246.11, 9.5, -1252.78],
      [275.44, 9.77, -1217.81],
      [288.05, 9.89, -1203.27],

      // T10-T11 Maggotts (fast left-right)
      [301.09, 10.02, -1189.18],
      [314.87, 10.14, -1175.9],
      [329.62, 10.27, -1163.8],
      [345.41, 10.38, -1153.09],
      [362.05, 10.49, -1143.7],
      [378.96, 10.58, -1134.9],
      [391.91, 10.65, -1127.57],
      [403.87, 10.71, -1119.17],
      [414.35, 10.78, -1109.24],
      [423.09, 10.84, -1097.71],
      [430.21, 10.9, -1084.86],
      [437.59, 10.98, -1067.4],
      [444.05, 11.06, -1049.34],

      // T12-T13 Becketts (left-right)
      [450.44, 11.13, -1031.21],
      [457.46, 11.2, -1013.38],
      [465.75, 11.28, -996.25],
      [475.88, 11.35, -980.37],
      [485.42, 11.41, -969.13],
      [496.35, 11.46, -959.34],
      [508.56, 11.52, -951.11],
      [525.39, 11.59, -942.72],
      [543, 11.66, -935.65],
      [556.8, 11.71, -929.97],
      [569.92, 11.77, -923.3],
      [581.81, 11.83, -915.07],
      [591.93, 11.9, -905.03],
      [599.84, 11.97, -893.29],
      [605.26, 12.03, -880.17],
      [608.11, 12.09, -866.14],
      [608.53, 12.13, -851.64],
      [606.86, 12.17, -837],
      [602.49, 12.2, -818.57],
      [596.53, 12.2, -800.39],

      // T14 Chapel (left onto the straight)
      [589.99, 12.18, -782.34],
      [583.9, 12.14, -764.2],
      [579.27, 12.09, -745.78],
      [576.81, 12.04, -727.04],
      [576.71, 11.97, -708.07],

      // Hangar Straight (DRS zone 2)
      [578.28, 11.9, -689.02],
      [580.73, 11.82, -669.97],
      [587.61, 11.63, -624.86],
      [594.76, 11.37, -579.78],
      [602, 11.07, -534.71],
      [609.26, 10.73, -489.64],
      [616.48, 10.35, -444.57],
      [623.6, 9.94, -399.48],
      [630.66, 9.51, -354.38],
      [637.74, 8.99, -309.28],
      [644.92, 8.38, -264.2],
      [652.31, 7.71, -219.15],
      [659.91, 7, -174.14],
      [666.67, 6.28, -129.02],
      [671.62, 5.59, -83.66],
      [674.94, 4.95, -38.14],

      // T15 Stowe (heavy-braking right)
      [677.32, 4.31, 7.43],
      [677.86, 4.04, 26.63],
      [677.37, 3.78, 45.7],
      [675.66, 3.57, 60.49],
      [672.28, 3.37, 74.81],
      [666.96, 3.17, 88.4],
      [659.62, 2.98, 100.96],
      [650.39, 2.8, 112.19],
      [639.5, 2.63, 121.78],
      [627.23, 2.48, 129.41],
      [613.87, 2.33, 134.8],
      [599.76, 2.18, 137.77],
      [585.29, 2.03, 138.31],
      [570.79, 1.88, 136.56],
      [556.48, 1.73, 132.86],

      // Vale
      [538.76, 1.54, 126.12],
      [521.32, 1.35, 118.18],
      [479.82, 0.97, 99.36],
      [461.91, 0.84, 92.32],
      [443.72, 0.73, 86.02],
      [425.29, 0.66, 80.47],
      [406.66, 0.61, 75.62],
      [361.99, 0.6, 66.36],
      [317.02, 0.63, 58.52],
      [272.18, 0.67, 49.97],
      [227.66, 0.72, 40.11],

      // T16-T18 Club chicane (left, then long right)
      [216.84, 0.73, 38.33],
      [206.36, 0.75, 38.58],
      [197.05, 0.77, 42.24],
      [189.79, 0.78, 49.33],
      [184.86, 0.8, 58.69],
      [181.56, 0.83, 69.11],
      [178.44, 0.88, 79.68],
      [174.21, 0.95, 89.72],
      [168.17, 1.04, 98.48],
      [160.12, 1.14, 105.04],
      [150.41, 1.25, 108.7],
      [139.8, 1.37, 109.67],
      [124.95, 1.55, 108.16],
      [110.18, 1.74, 104.85],
      [91.84, 1.99, 99.11],
      [74.07, 2.23, 91.81],
      [57.08, 2.46, 82.88],
      [41.12, 2.75, 72.29],
      [29.62, 3.01, 62.72],
      [19.83, 3.28, 51.88],
      [12.35, 3.53, 39.69],
      [7.12, 3.75, 26.43],
      [2.92, 3.95, 8.59],
    ],
    corners: [
      { name: 'HAMILTON STRAIGHT', startProgress: 0.0, endProgress: 0.073 },
      { name: 'T1 ABBEY', startProgress: 0.073, endProgress: 0.108 },
      { name: 'T2 FARM', startProgress: 0.108, endProgress: 0.154 },
      { name: 'T3 VILLAGE', startProgress: 0.154, endProgress: 0.178 },
      { name: 'T4 THE LOOP', startProgress: 0.178, endProgress: 0.206 },
      { name: 'T5 AINTREE', startProgress: 0.206, endProgress: 0.232 },
      { name: 'WELLINGTON STRAIGHT', startProgress: 0.232, endProgress: 0.333 },
      { name: 'T6 BROOKLANDS', startProgress: 0.333, endProgress: 0.366 },
      { name: 'T7 LUFFIELD', startProgress: 0.366, endProgress: 0.415 },
      { name: 'T8 WOODCOTE', startProgress: 0.415, endProgress: 0.457 },
      { name: 'NATIONAL PITS STRAIGHT', startProgress: 0.457, endProgress: 0.52 },
      { name: 'T9 COPSE', startProgress: 0.52, endProgress: 0.555 },
      { name: 'MAGGOTTS APPROACH', startProgress: 0.555, endProgress: 0.618 },
      { name: 'T10-11 MAGGOTTS', startProgress: 0.618, endProgress: 0.656 },
      { name: 'T12-13 BECKETTS', startProgress: 0.656, endProgress: 0.71 },
      { name: 'T14 CHAPEL', startProgress: 0.71, endProgress: 0.732 },
      { name: 'HANGAR STRAIGHT', startProgress: 0.732, endProgress: 0.846 },
      { name: 'T15 STOWE', startProgress: 0.846, endProgress: 0.89 },
      { name: 'VALE', startProgress: 0.89, endProgress: 0.942 },
      { name: 'T16-18 CLUB', startProgress: 0.942, endProgress: 0.995 },
      { name: 'HAMILTON STRAIGHT', startProgress: 0.995, endProgress: 1.0 },
    ],
    drsZones: [
      { startProgress: 0.236, endProgress: 0.325 }, // Wellington Straight
      { startProgress: 0.738, endProgress: 0.838 }, // Hangar Straight
    ],
  },

  suzuka: {
    id: 'suzuka',
    name: 'Suzuka Circuit',
    country: 'Japan',
    halfWidth: 7.4,
    runoffHalfWidth: 20.0,
    alpineMountains: false,
    figureEight: true,
    controlPoints: [
      // Main Straight (Start/Finish + DRS zone 1, heading -Z, gently downhill)
      [0, 8, 0],
      [-0.2, 7.78, -46],
      [-0.4, 7.58, -92],
      [-0.7, 7.36, -138],
      [-0.9, 7.11, -184],
      [-0.9, 6.83, -230.1],
      [-1, 6.45, -276.1],
      [-1, 5.88, -322.1],
      [-0.8, 5.19, -368.2],
      [0.7, 4.47, -414.1],
      [2.3, 4.27, -427.8],

      // T1-T2 First Curve (fast double-apex right at the foot of the hill)
      [5.3, 4.07, -441.3],
      [9.9, 3.88, -454.2],
      [15.9, 3.71, -466.7],
      [23.7, 3.56, -478],
      [33.5, 3.4, -487.9],
      [44.4, 3.23, -496.5],
      [64.4, 2.95, -509.8],
      [76.5, 2.79, -516.7],
      [89.2, 2.64, -522.1],
      [102.6, 2.51, -524.9],
      [116.2, 2.39, -524.3],
      [129.2, 2.3, -520.4],
      [140.9, 2.24, -513.4],
      [150.7, 2.2, -503.9],
      [158, 2.2, -492.4],
      [162.3, 2.22, -479.4],
      [163.6, 2.26, -465.8],
      [162.8, 2.3, -451.9],
      [160, 2.42, -428.1],
      [154, 2.7, -382.4],

      // T3-T6 The Esses (left-right-left-right, climbing)
      [148.3, 3.05, -336.8],
      [145.4, 3.4, -304.9],
      [145.4, 3.59, -291],
      [147.4, 3.8, -277.4],
      [152.2, 4.03, -264.7],
      [159.8, 4.27, -253.2],
      [169, 4.52, -242.8],
      [186.9, 4.97, -226.9],
      [197.3, 5.23, -217.6],
      [206.6, 5.5, -207.3],
      [213.7, 5.75, -195.5],
      [218.2, 6, -182.6],
      [219.9, 6.24, -169],
      [218.5, 6.47, -155.4],
      [214.5, 6.71, -142.1],
      [204.9, 7.11, -120.2],
      [185.8, 7.91, -78.4],
      [181.5, 8.15, -65.1],
      [179, 8.4, -51.5],
      [178.9, 8.64, -37.7],
      [181.2, 8.88, -24.1],
      [185.7, 9.13, -11],
      [192.2, 9.37, 1.2],
      [200.5, 9.61, 12.3],
      [210.2, 9.86, 22.3],
      [228.4, 10.27, 37.9],
      [245.8, 10.68, 54.3],
      [254.4, 10.92, 65.2],
      [261.3, 11.18, 77.2],
      [266.1, 11.43, 90.2],
      [268.4, 11.7, 103.7],
      [268.3, 11.96, 117.5],
      [265.7, 12.23, 131.1],
      [261.2, 12.49, 144.2],
      [254.7, 12.75, 156.5],
      [246.3, 13.01, 167.4],

      // T7 Dunlop Curve (long sweeping uphill left)
      [236.2, 13.26, 176.8],
      [224.8, 13.51, 184.9],
      [204.2, 13.91, 197.1],
      [176.6, 14.39, 213.3],
      [165.1, 14.59, 221.2],
      [154.9, 14.76, 230.4],
      [146.5, 14.92, 241.4],
      [140.4, 15.06, 253.8],
      [136.5, 15.21, 267],
      [135.1, 15.35, 280.6],
      [136.8, 15.49, 294.2],
      [140.6, 15.63, 307.6],
      [149.4, 15.87, 329.9],
      [162.6, 16.16, 359],
      [174.4, 16.37, 379.9],
      [188.4, 16.55, 399.3],
      [204.8, 16.71, 416.7],
      [223.1, 16.84, 432.3],
      [234.4, 16.9, 440.5],
      [246.4, 16.95, 447.4],
      [259.2, 16.98, 452.9],
      [282, 17, 460.2],
      [305.3, 16.97, 466],
      [329, 16.87, 469.2],
      [353, 16.72, 469.6],
      [376.8, 16.53, 467.6],

      // Crest and drop to T8 Degner 1 (right)
      [408.5, 16.23, 462.7],
      [453.7, 15.57, 454.3],
      [498.9, 14.13, 445.5],
      [522.4, 13.21, 440.8],
      [530.1, 12.89, 439.7],
      [537.7, 12.58, 439.5],
      [545.1, 12.26, 440.5],
      [552.3, 11.93, 442.9],
      [564.4, 11.3, 449.4],
      [584.6, 10.12, 462.3],

      // T9 Degner 2 (tight right)
      [622.7, 7.65, 488.1],
      [659.7, 5.11, 515.2],
      [665.1, 4.69, 520.7],
      [669.2, 4.27, 526.8],
      [671.5, 3.82, 533.4],
      [671.6, 3.33, 540.5],
      [670, 2.84, 547.7],
      [664.7, 2, 560.4],

      // Underpass: the low point of the lap, beneath the back straight
      [654.4, 0.87, 582],
      [634.4, 0, 623.4],
      [612.5, 0.21, 663.9],

      // T10 kink and T11 Hairpin (tight left)
      [589.7, 0.75, 703.9],
      [566.6, 1.54, 743.7],
      [543.7, 2.32, 783.6],
      [530.9, 2.67, 803.8],
      [521.9, 2.87, 814.4],
      [511.7, 3.07, 823.9],
      [500.5, 3.27, 832.1],
      [479.6, 3.61, 843.8],
      [451, 4.04, 858.2],
      [429.6, 4.35, 869.1],
      [422.8, 4.44, 873.2],
      [417.7, 4.54, 878.9],
      [415.5, 4.63, 886.2],
      [416.2, 4.72, 894],
      [419.5, 4.81, 901.1],
      [424.7, 4.89, 906.8],
      [431.8, 4.98, 909.9],
      [439.6, 5.06, 910.1],
      [447.3, 5.15, 908.3],
      [460.5, 5.3, 903.8],

      // T12 200R (long sweeping right)
      [503.7, 5.78, 887.9],
      [547.2, 6.23, 873],
      [577.9, 6.51, 863.9],
      [601.4, 6.69, 859.4],
      [625.3, 6.84, 858.1],
      [649.2, 6.97, 859.3],
      [662.9, 7.03, 861.7],
      [676.3, 7.08, 865.6],
      [698.1, 7.18, 875.3],
      [718.8, 7.27, 887.5],
      [745, 7.39, 905.9],
      [763.4, 7.47, 921.2],
      [780.2, 7.55, 938.3],
      [795.2, 7.62, 957],
      [813.8, 7.69, 983],
      [830.9, 7.75, 1010.1],
      [846.2, 7.79, 1038.2],
      [856.1, 7.8, 1060],
      [864, 7.8, 1082.6],
      [869.9, 7.78, 1105.9],
      [873.9, 7.74, 1129.5],
      [876, 7.69, 1153.4],
      [876, 7.63, 1177.4],
      [873.7, 7.56, 1201.2],

      // T13-T14 Spoon Curve (double-apex left, dropping away)
      [869.1, 7.47, 1224.8],
      [862.3, 7.38, 1247.7],
      [851.6, 7.26, 1277.9],
      [836.9, 6.98, 1321.5],
      [828.9, 6.63, 1352.5],
      [826.5, 6.45, 1366.2],
      [826.2, 6.26, 1379.9],
      [828.9, 6.07, 1393.3],
      [834.6, 5.89, 1405.7],
      [842.7, 5.7, 1416.9],
      [852.5, 5.53, 1426.8],
      [863.4, 5.37, 1435.4],
      [883.6, 5.09, 1448.3],
      [905.2, 4.79, 1458.7],
      [918.4, 4.62, 1463],
      [932, 4.46, 1465.2],
      [945.7, 4.3, 1464.7],
      [958.8, 4.16, 1461.1],
      [970.6, 4.03, 1454.3],
      [980.5, 3.93, 1444.8],
      [988.2, 3.85, 1433.5],
      [993.8, 3.77, 1420.8],
      [997.3, 3.69, 1407.5],
      [998.3, 3.61, 1393.7],
      [997.5, 3.54, 1379.9],
      [994.2, 3.43, 1356.1],

      // Back Straight (DRS zone 2, climbing to the crossover)
      [988.5, 3.33, 1324.6],
      [980.4, 3.31, 1279.3],
      [973.1, 3.38, 1248.1],
      [960.5, 3.58, 1203.9],
      [946.3, 3.86, 1160.1],
      [937.3, 4.02, 1137.9],
      [923.7, 4.24, 1108.9],
      [910.9, 4.46, 1079.6],
      [900.7, 4.64, 1057.9],
      [889.1, 4.83, 1036.9],
      [865.3, 5.25, 997.5],
      [841.5, 5.71, 958.1],
      [819, 6.2, 917.9],
      [796.2, 6.69, 878],
      [772.5, 7.19, 838.5],
      [748.1, 7.74, 799.5],
      [723, 8.32, 760.9],
      [698.1, 8.83, 722.2],
      [674.1, 9.2, 683],

      // Crossover Bridge (9.6 m above the underpass) into T15 130R (flat-out left)
      [658.3, 9.39, 655.2],
      [641.7, 9.56, 627.9],
      [622.3, 9.71, 602.6],
      [599.4, 9.85, 580.5],
      [573.4, 10.01, 562.2],
      [544.8, 10.2, 548.3],
      [514.4, 10.41, 538.9],

      // Run to the chicane
      [483, 10.64, 533.7],
      [451.2, 10.87, 530],
      [427.3, 11.03, 528.1],
      [403.4, 11.18, 528.7],
      [371.5, 11.35, 531.1],
      [325.5, 11.55, 534.2],
      [279.6, 11.73, 536.9],

      // T16-T17 Casio Triangle (tight right-left)
      [247.6, 11.85, 537.6],
      [223.7, 11.91, 536],
      [215.7, 11.93, 535.2],
      [207.8, 11.95, 534.1],
      [200.6, 11.97, 531.8],
      [195, 11.98, 527.1],
      [191.9, 11.99, 520.3],
      [190.3, 11.99, 512.5],
      [189.1, 12, 504.6],
      [187.8, 12, 496.8],
      [185.4, 12, 489.3],
      [181.3, 11.99, 482.9],
      [175.1, 11.97, 478.5],
      [167.8, 11.95, 476.3],

      // T18 last curve (right, back onto the Main Straight)
      [159.9, 11.93, 475.6],
      [145.9, 11.88, 476],
      [122, 11.77, 475],
      [108.4, 11.69, 472.5],
      [95.3, 11.61, 467.9],
      [83.2, 11.52, 461.2],
      [71.9, 11.43, 453],
      [54.4, 11.27, 436.7],
      [39.4, 11.11, 418.1],
      [27.1, 10.95, 397.6],
      [16.8, 10.79, 375.9],
      [9, 10.6, 353.3],
      [3.8, 10.41, 329.9],
      [1, 10.2, 306.1],
      [-0.5, 9.92, 274.2],
      [-1, 9.54, 228.1],
      [-0.8, 9.2, 182.1],
      [-0.6, 8.87, 136.1],
      [-0.3, 8.55, 90.1],
      [-0.1, 8.25, 44],
    ],
    corners: [
      { name: 'MAIN STRAIGHT', startProgress: 0.0, endProgress: 0.073 },
      { name: 'T1-2 FIRST CURVE', startProgress: 0.073, endProgress: 0.135 },
      { name: 'T3-6 ESSES', startProgress: 0.135, endProgress: 0.238 },
      { name: 'T7 DUNLOP', startProgress: 0.238, endProgress: 0.325 },
      { name: 'T8 DEGNER 1', startProgress: 0.325, endProgress: 0.367 },
      { name: 'T9 DEGNER 2', startProgress: 0.367, endProgress: 0.391 },
      { name: 'UNDERPASS', startProgress: 0.391, endProgress: 0.41 },
      { name: 'T10-11 HAIRPIN', startProgress: 0.41, endProgress: 0.475 },
      { name: 'T12 200R', startProgress: 0.475, endProgress: 0.585 },
      { name: 'T13-14 SPOON', startProgress: 0.585, endProgress: 0.668 },
      { name: 'BACK STRAIGHT', startProgress: 0.668, endProgress: 0.8 },
      { name: 'CROSSOVER BRIDGE', startProgress: 0.8, endProgress: 0.813 },
      { name: 'T15 130R', startProgress: 0.813, endProgress: 0.848 },
      { name: 'T16-17 CASIO TRIANGLE', startProgress: 0.848, endProgress: 0.902 },
      { name: 'T18 LAST CURVE', startProgress: 0.902, endProgress: 0.945 },
      { name: 'MAIN STRAIGHT', startProgress: 0.945, endProgress: 1.0 },
    ],
    drsZones: [
      { startProgress: 0.005, endProgress: 0.07 }, // Main Straight
      { startProgress: 0.68, endProgress: 0.795 }, // Back Straight
    ],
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
  /** Nodes where the lap passes under (`underIdx`) and over (`overIdx`) itself; null on every non-figure-8 circuit */
  public readonly crossover: { underIdx: number; overIdx: number } | null;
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
    // Silverstone and Suzuka pack dense corner points next to long straights: resolve arc length finely so nodes stay evenly spaced
    if (trackId === 'silverstone' || trackId === 'suzuka') curve.arcLengthDivisions = 4000;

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
        leftGravelFrom: Infinity,
        rightGravelFrom: Infinity,
        isMonzaEscapeZone: false,
        isTunnel: false,
        isBridge: false,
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

    this.crossover = this.def.figureEight ? this.findCrossover() : null;
    this.configureRunoffsAndBarriers();
    this.markBridgeNodes();
    this.dilateKerbs(2);
    this.computeIdealSpeedProfile();
    this.buildBrakingBoards();
  }

  /** Finds where the centreline crosses itself in plan view, split into its lower and upper passes */
  private findCrossover(): { underIdx: number; overIdx: number } | null {
    const n = this.nodes.length;
    for (let i = 0; i < n; i++) {
      const a = this.nodes[i].pos;
      const b = this.nodes[(i + 1) % n].pos;
      for (let j = i + 2; j < n; j++) {
        if ((j + 1) % n === i) continue;
        const c = this.nodes[j].pos;
        const d = this.nodes[(j + 1) % n].pos;
        const den = (b.x - a.x) * (d.z - c.z) - (b.z - a.z) * (d.x - c.x);
        if (Math.abs(den) < 1e-6) continue;
        const t = ((c.x - a.x) * (d.z - c.z) - (c.z - a.z) * (d.x - c.x)) / den;
        const u = ((c.x - a.x) * (b.z - a.z) - (c.z - a.z) * (b.x - a.x)) / den;
        if (t < 0 || t >= 1 || u < 0 || u >= 1) continue;
        const nearI = t < 0.5 ? i : (i + 1) % n;
        const nearJ = u < 0.5 ? j : (j + 1) % n;
        return this.nodes[nearI].pos.y < this.nodes[nearJ].pos.y
          ? { underIdx: nearI, overIdx: nearJ }
          : { underIdx: nearJ, overIdx: nearI };
      }
    }
    return null;
  }

  /** Flags every upper node whose deck edge hangs over the lower road corridor (its barriers plus room for the piers) */
  private markBridgeNodes(): void {
    if (!this.crossover) return;
    const n = this.nodes.length;
    const { underIdx, overIdx } = this.crossover;
    const under = this.nodes[underIdx];
    const flatLen = Math.hypot(under.tangent.x, under.tangent.z);
    const corridor = Math.max(under.leftBarrierDist, under.rightBarrierDist) + 5;
    for (let k = -14; k <= 14; k++) {
      const nd = this.nodes[(overIdx + k + n) % n];
      for (const lat of [-(nd.leftBarrierDist + 2), 0, nd.rightBarrierDist + 2]) {
        const dx = nd.pos.x + nd.right.x * lat - under.pos.x;
        const dz = nd.pos.z + nd.right.z * lat - under.pos.z;
        if (Math.abs(dx * under.tangent.z - dz * under.tangent.x) / flatLen < corridor) nd.isBridge = true;
      }
    }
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
   * and outer gravel traps for Monza, Red Bull Ring, Spa, Monaco, Silverstone and Suzuka, with curvature-safe inner clamping.
   */
  private configureRunoffsAndBarriers(): void {
    const n = this.nodes.length;
    const isMonza = this.def.id === 'monza';
    const isSpa = this.def.id === 'spa';
    const isMonaco = this.def.id === 'monaco';
    const isSilverstone = this.def.id === 'silverstone';
    const isSuzuka = this.def.id === 'suzuka';

    for (let i = 0; i < n; i++) {
      const nd = this.nodes[i];
      const p = nd.progress;

      let leftDist = isMonza ? 20.0 : 22.0;
      let rightDist = isMonza ? 20.0 : 22.0;
      let leftType: RunoffType = 'grass';
      let rightType: RunoffType = 'grass';
      let isEscape = false;
      const applyZones = (zones: RunoffZone[]): void => {
        const pad = 0.008; // surfaces run past the wide section so paving and gravel taper out with the barrier flare
        for (const [from, to, side, dist, type, gravelFrom] of zones) {
          if (p < from - pad || p > to + pad) continue;
          const wide = p >= from && p <= to;
          if (side === 1) {
            if (wide) rightDist = dist;
            rightType = type;
            nd.rightGravelFrom = Math.min(nd.rightGravelFrom, gravelFrom);
          } else {
            if (wide) leftDist = dist;
            leftType = type;
            nd.leftGravelFrom = Math.min(nd.leftGravelFrom, gravelFrom);
          }
        }
      };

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
      } else if (isSilverstone) {
        // Silverstone: broad airfield verges, then one zone per corner outside: [from, to, side, barrier, type, gravelFrom]
        // gravelFrom turns the outer part of a paved runoff into a gravel trap, as rebuilt at the real circuit
        leftDist = 22.0;
        rightDist = 20.0;
        if (p < 0.062 || p > 0.988) {
          // Hamilton Straight: pit wall on the right (infield), grandstands on the left
          rightDist = 15.0;
          rightType = 'asphalt';
        }
        const zones: RunoffZone[] = [
          [0.07, 0.115, -1, 46, 'asphalt', Infinity], // T1 Abbey
          [0.118, 0.146, 1, 26, 'asphalt', Infinity], // T2 Farm
          [0.15, 0.181, -1, 38, 'asphalt', 26], // T3 Village
          [0.183, 0.208, 1, 32, 'asphalt', Infinity], // T4 The Loop
          [0.183, 0.203, -1, 13, 'grass', Infinity], // T4 The Loop infield (tight inside the hairpin)
          [0.212, 0.232, 1, 28, 'asphalt', Infinity], // T5 Aintree
          [0.322, 0.36, 1, 48, 'asphalt', 30], // T6 Brooklands
          [0.364, 0.418, -1, 46, 'asphalt', 24], // T7 Luffield
          [0.424, 0.462, -1, 28, 'asphalt', Infinity], // T8 Woodcote
          [0.516, 0.572, -1, 58, 'asphalt', 36], // T9 Copse
          [0.612, 0.716, -1, 36, 'asphalt', 22], // T10-13 Maggotts / Becketts
          [0.612, 0.734, 1, 36, 'asphalt', 22], // T10-14 Maggotts / Becketts / Chapel
          [0.838, 0.896, -1, 60, 'asphalt', 36], // T15 Stowe
          [0.934, 0.957, 1, 34, 'asphalt', Infinity], // T16 Club (left)
          [0.952, 0.985, -1, 44, 'asphalt', 28], // T17-18 Club (long right)
        ];
        applyZones(zones);
      } else if (isSuzuka) {
        // Suzuka: narrow old-school verges with deep gravel outside the corners, same zone format as Silverstone
        if (p < 0.07 || p > 0.95) {
          // Main Straight: pit wall on the right (infield), grandstands on the left
          leftDist = 18.0;
          rightDist = 15.0;
          rightType = 'asphalt';
        } else {
          leftDist = 19.0;
          rightDist = 19.0;
        }
        applyZones([
          [0.077, 0.125, -1, 46, 'asphalt', 22], // T1-2 First Curve
          [0.145, 0.228, -1, 25, 'gravel', Infinity], // T3-6 Esses
          [0.145, 0.228, 1, 25, 'gravel', Infinity], // T3-6 Esses
          [0.242, 0.292, 1, 28, 'gravel', Infinity], // T7 Dunlop
          [0.34, 0.366, -1, 28, 'gravel', Infinity], // T8 Degner 1
          [0.374, 0.388, -1, 30, 'asphalt', 17], // T9 Degner 2
          [0.452, 0.478, 1, 36, 'asphalt', 20], // T11 Hairpin
          [0.514, 0.578, -1, 14, 'grass', Infinity], // T12 200R, only 36 m from the back straight alongside
          [0.68, 0.76, -1, 14, 'grass', Infinity], // Back Straight, beside 200R
          [0.596, 0.662, 1, 46, 'asphalt', 22], // T13-14 Spoon
          [0.822, 0.842, 1, 30, 'asphalt', 20], // T15 130R
          [0.88, 0.902, -1, 28, 'asphalt', Infinity], // T16 Casio Triangle
          [0.88, 0.902, 1, 24, 'asphalt', Infinity], // T17 Casio Triangle
          [0.908, 0.936, -1, 26, 'asphalt', 18], // T18 Last Curve
        ]);
        if (this.crossover) {
          // Crossover: both roads run between close walls, paved to the barrier, so neither can spill into the other
          const stepLen = this.totalLength / n;
          const fromUnder = (i - this.crossover.underIdx) * stepLen;
          const fromOver = (i - this.crossover.overIdx) * stepLen;
          const inUnderpass = Math.abs(fromUnder) < 60;
          if (inUnderpass || (fromOver > -110 && fromOver < 62)) {
            leftDist = rightDist = this.halfWidth + (inUnderpass ? 3.4 : 2.6);
            leftType = rightType = 'asphalt';
            nd.leftGravelFrom = nd.rightGravelFrom = Infinity;
          }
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
    const flarePasses = isSilverstone ? 30 : 10; // wider runoffs need a longer, shallower flare
    for (let pass = 0; pass < flarePasses; pass++) {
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

  /**
   * Projects a world position onto the nearest track section.
   * Where the lap crosses over itself two sections share the same (x, z), so on figure-8 circuits the right deck is
   * picked by elevation: `y` when given, otherwise the height of the hinted node. `hintIndex` (the previous sample's
   * index) also restricts the search to the ±200 m around it, which never contains both decks.
   */
  public samplePoint(x: number, z: number, hintIndex = -1, y?: number): TrackSample {
    const n = this.nodes.length;
    let bestIdx = 0;
    let bestDistSq = Infinity;
    const hasHint = hintIndex >= 0 && hintIndex < n;
    const refY = this.crossover ? y ?? (hasHint ? this.nodes[hintIndex].pos.y : undefined) : undefined;
    // Squared-distance penalty for nodes on another deck; zero within 3 m so gradients never skew the projection
    const deckPenalty = (nodeY: number): number => {
      if (refY === undefined) return 0;
      const excess = Math.max(0, Math.abs(refY - nodeY) - 3);
      return excess * excess * 12;
    };

    if (hasHint) {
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

    // Search the whole lap when the hint is missing, far away, or on the other deck from the caller's `y`
    const wrongDeck = y !== undefined && deckPenalty(this.nodes[bestIdx].pos.y) > 0;
    if (bestDistSq > 4500 || wrongDeck) {
      bestDistSq = Infinity;
      for (let i = 0; i < n; i++) {
        const p = this.nodes[i].pos;
        const dx = x - p.x;
        const dz = z - p.z;
        const dSq = dx * dx + dz * dz + deckPenalty(p.y);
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
    const inGravelTrap = absLat > (lateralOffset > 0 ? nd.rightGravelFrom : nd.leftGravelFrom);
    const sideRunoffType = inGravelTrap ? 'gravel' : lateralOffset > 0 ? nd.rightRunoffType : nd.leftRunoffType;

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
