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
 * 1. Autodromo Nazionale Monza (Italian GP, 5.793 km)
 * 2. Red Bull Ring, Spielberg (Austrian GP, ~4.32 km, 65m elevation change)
 * 3. Circuit de Spa-Francorchamps (Belgian GP, ~7.0 km, ~100m Ardennes elevation change)
 * 4. Circuit de Monaco, Monte Carlo (Monaco GP, ~3.34 km, 40m harbour-to-Casino elevation change)
 * 5. Silverstone Circuit (British GP, ~5.89 km, ~12m of gentle rolling airfield elevation)
 * 6. Suzuka Circuit (Japanese GP, ~5.81 km, the only figure-8 in F1: the back straight bridges the run out of Degner)
 */
// Plan views adapted from bacinger/f1-circuits. See CIRCUIT-LICENSE.md.
// Local metres, start straight towards -Z. Y is an authored elevation profile,
// not survey data. Distances and line offsets use the final 3D ribbon.
export const TRACK_DEFINITIONS: Record<TrackId, TrackDefinition> = {
  monza: {
    id: 'monza',
    name: 'MONZA',
    country: 'ITALY',
    halfWidth: 7.4,
    runoffHalfWidth: 19.0,
    alpineMountains: false,
    controlPoints: [
      [0, 0.0, 0], [0, 0.0, -430.89], [1.27, 0.0, -611.65],
      [2.43, 0.0, -619.12], [7.19, 0.0, -623.77], [13.47, 0.0, -625.31],
      [21.39, 0.0, -624.98], [28.8, 0.0, -625.05], [35.59, 0.0, -626.19],
      [39.93, 0.0, -630.24], [43.14, 0.0, -635.77], [43.67, 0.0, -640.5],
      [43.23, 0.0, -645.72], [9.15, 0.11, -741.36], [3.24, 0.23, -767.67],
      [-0.2, 0.29, -791.62], [-0.57, 0.36, -817.95], [-1.8, 0.68, -946.32],
      [0.15, 0.73, -967.49], [3.08, 0.78, -987.29], [8.21, 0.83, -1008.73],
      [15.45, 0.89, -1032.02], [24.13, 0.96, -1054.88], [37.64, 1.03, -1080.84],
      [51.97, 1.09, -1102.5], [71.64, 1.17, -1127.4], [93.33, 1.25, -1149.81],
      [117.89, 1.33, -1170.78], [144.51, 1.41, -1189.35], [174.83, 1.5, -1207.8],
      [205.62, 1.58, -1221.48], [239.7, 1.68, -1234.31], [278.59, 1.78, -1244.55],
      [318.71, 1.88, -1251.64], [475.03, 2.27, -1278.58], [666.91, 3.01, -1306.51],
      [678.31, 3.08, -1308.48], [684.01, 3.12, -1312.21], [688.61, 3.17, -1317.85],
      [693.05, 3.32, -1340.91], [695.32, 3.37, -1347.36], [699.53, 3.41, -1351.96],
      [707.15, 3.46, -1355.18], [732.89, 3.63, -1362.17], [760.83, 3.82, -1370.8],
      [800.14, 4.18, -1387.33], [975.42, 5.64, -1463.34], [990.7, 5.75, -1468.33],
      [1005.45, 5.86, -1469.58], [1019.87, 5.96, -1468.13], [1030.3, 5.98, -1464.88],
      [1040.49, 5.94, -1459.94], [1050.18, 5.9, -1454.4], [1062.73, 5.84, -1442.84],
      [1070.01, 5.8, -1433.52], [1075.62, 5.75, -1421.82], [1079.09, 5.7, -1408.49],
      [1094.14, 5.4, -1323.4], [1121.33, 4.72, -1178.25], [1121.98, 4.62, -1165.12],
      [1120.37, 4.56, -1156.5], [1117.34, 4.5, -1148.87], [1111.81, 4.44, -1143.15],
      [1101.42, 4.35, -1134.89], [988.85, 3.37, -1061.08], [897.46, 2.79, -999.12],
      [840.53, 2.58, -961.1], [813.02, 2.48, -941.89], [782.38, 2.36, -916.15],
      [760.48, 2.27, -896.31], [741.82, 2.18, -876.85], [644.73, 1.76, -777.98],
      [576.15, 1.46, -704.22], [430.79, 1.0, -552.89], [343.3, 1.0, -461.66],
      [331.54, 1.0, -447.48], [327.21, 1.0, -438.72], [326.98, 1.0, -430.33],
      [327.83, 1.0, -420.35], [332.96, 1.0, -398.66], [334.91, 1.0, -386.77],
      [336.38, 0.97, -369.46], [335.78, 0.93, -359.91], [333.08, 0.88, -347.62],
      [328.77, 0.83, -333.06], [320.82, 0.76, -318.09], [309.66, 0.69, -302.39],
      [296.47, 0.61, -289.2], [285.75, 0.56, -279.35], [280.36, 0.52, -271.97],
      [276.57, 0.48, -262.27], [273.86, 0.42, -244.61], [270.95, 0.11, -164.81],
      [268.03, 0.0, -79.77], [254.19, 0.0, 681.76], [253.24, 0.0, 709.21],
      [251.14, 0.0, 722.13], [245.8, 0.0, 735.65], [237.93, 0.0, 746.93],
      [228.64, 0.0, 757.22], [215.24, 0.0, 767.74], [200.14, 0.0, 774.83],
      [182.5, 0.0, 779.57], [167.19, 0.0, 779.76], [152.73, 0.0, 777.86],
      [135.67, 0.0, 772.94], [118.99, 0.0, 766.99], [106.34, 0.0, 759.69],
      [91.12, 0.0, 749.92], [73.6, 0.0, 733.99], [61.25, 0.0, 719.29],
      [50.21, 0.0, 703.35], [40.22, 0.0, 684.2], [30.59, 0.0, 662.91],
      [22.7, 0.0, 640.89], [18.27, 0.0, 621.83], [12.6, 0.0, 592.83],
      [9.64, 0.0, 563.58], [6.82, 0.0, 535.89], [0.75, 0.0, 481.11],
      [-4.27, 0.0, 433.04], [-7.78, 0.0, 380.73], [-7.63, 0.0, 311.79],
      [-3.55, 0.0, 93.36],
    ],
    corners: [
      { name: 'MAIN STRAIGHT', startProgress: 0.0, endProgress: 0.095 },
      { name: 'T1-2 RETTIFILO', startProgress: 0.095, endProgress: 0.137 },
      { name: 'T3 CURVA GRANDE', startProgress: 0.137, endProgress: 0.303 },
      { name: 'T4-5 ROGGIA', startProgress: 0.303, endProgress: 0.346 },
      { name: 'T6 LESMO 1', startProgress: 0.346, endProgress: 0.414 },
      { name: 'T7 LESMO 2', startProgress: 0.414, endProgress: 0.49 },
      { name: 'SERRAGLIO', startProgress: 0.49, endProgress: 0.604 },
      { name: 'T8-10 ASCARI', startProgress: 0.604, endProgress: 0.685 },
      { name: 'BACK STRAIGHT', startProgress: 0.685, endProgress: 0.815 },
      { name: 'T11 PARABOLICA', startProgress: 0.815, endProgress: 0.936 },
      { name: 'MAIN STRAIGHT', startProgress: 0.936, endProgress: 1.0 },
    ],
    drsZones: [
      { startProgress: 0.0068, endProgress: 0.0882 },
      { startProgress: 0.6958, endProgress: 0.815 },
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
      [0, 0.0, 0], [0, 5.99, -89.56], [-1.37, 22.52, -311.78],
      [1.34, 23.27, -326.35], [12.5, 23.94, -333.58], [47.83, 26.06, -341.38],
      [129.91, 30.32, -373.93], [222.84, 34.4, -408.22], [303.48, 38.38, -433.15],
      [382.14, 42.23, -454.53], [540.16, 48.9, -481.73], [582.42, 50.61, -489.56],
      [633.9, 52.76, -505.14], [696.52, 55.37, -533.52], [785.16, 58.53, -584.72],
      [866.93, 63.53, -632.17], [876.59, 63.71, -633.76], [885.64, 63.87, -630.88],
      [888.21, 64.03, -622.28], [886.74, 64.34, -604.56], [878.83, 63.79, -550.04],
      [866.84, 61.02, -496.61], [851.78, 59.34, -442.1], [832.9, 57.73, -391.43],
      [807.18, 55.56, -333.72], [722.66, 48.34, -158.93], [689.21, 44.5, -77.79],
      [633.3, 34.36, 101.85], [624.31, 33.56, 115.31], [611.75, 32.96, 121.69],
      [599.62, 32.44, 122.16], [588.1, 31.92, 118.16], [578.25, 31.39, 110.44],
      [557.09, 29.99, 85.38], [543.64, 29.0, 66.44], [527.26, 27.44, 33.77],
      [519.22, 25.99, 0.58], [516.91, 24.78, -37.68], [520.89, 24.22, -77.48],
      [534.07, 23.69, -116.64], [600.09, 22.19, -264.82], [603.03, 22.0, -286.3],
      [601.48, 21.94, -304.83], [595.15, 21.88, -322.28], [584.91, 21.82, -338.95],
      [570.8, 21.76, -351.49], [554.18, 21.71, -360.6], [538.11, 21.65, -365.74],
      [519.63, 21.6, -367.9], [505.2, 21.55, -366.64], [354.12, 21.07, -326.45],
      [336.97, 21.01, -317.52], [319.06, 20.75, -300.94], [307.77, 20.45, -279.32],
      [303.95, 20.17, -256.65], [307.45, 19.84, -230.71], [315.28, 19.61, -213.25],
      [329.71, 19.31, -193.66], [343.83, 19.02, -175.09], [355.11, 18.75, -156.25],
      [362.59, 18.48, -135.28], [369.36, 18.17, -111.22], [372.31, 17.77, -79.29],
      [370.83, 17.38, -47.22], [312.1, 13.65, 194.33], [267.57, 10.27, 380.28],
      [261.96, 9.86, 399.66], [250.22, 9.43, 416.93], [234.41, 9.01, 429.52],
      [215.33, 8.58, 437.86], [191.98, 8.1, 441.85], [54.8, 4.59, 445.8],
      [42.56, 4.27, 444.91], [34.52, 4.03, 440.42], [28.98, 3.82, 434.32],
      [21.25, 3.32, 416.5], [14.77, 2.83, 393.92], [8.73, 2.38, 365.34],
      [4.13, 1.88, 333.53], [1.91, 1.63, 296.71],
    ],
    corners: [
      { name: 'MAIN STRAIGHT', startProgress: 0.0, endProgress: 0.057 },
      { name: 'T1 LAUDA KURVE', startProgress: 0.057, endProgress: 0.101 },
      { name: 'T2 UPHILL DRS', startProgress: 0.101, endProgress: 0.267 },
      { name: 'T3 REMUS HAIRPIN', startProgress: 0.267, endProgress: 0.32 },
      { name: 'DOWNHILL DRS', startProgress: 0.32, endProgress: 0.457 },
      { name: 'T4 SCHLOSSGOLD', startProgress: 0.457, endProgress: 0.545 },
      { name: 'T6-7 RAUCH / WÜRTH', startProgress: 0.545, endProgress: 0.816 },
      { name: 'T9-10 RINDT', startProgress: 0.816, endProgress: 0.924 },
      { name: 'MAIN STRAIGHT', startProgress: 0.924, endProgress: 1.0 },
    ],
    drsZones: [
      { startProgress: 0.0036, endProgress: 0.0534 },
      { startProgress: 0.1138, endProgress: 0.267 },
      { startProgress: 0.3325, endProgress: 0.4445 },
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
      [0, 27.0, 0], [0, 19.1, -229.14], [3.39, 18.77, -237.49],
      [11.7, 18.43, -241.86], [22.66, 18.02, -239.84], [31.24, 17.57, -231.21],
      [54.38, 16.03, -196.23], [111.61, 13.33, -113.21], [136.2, 12.35, -68.15],
      [158.94, 10.91, -16.31], [177.39, 9.39, 33.6], [187.94, 8.02, 80.27],
      [235.86, 1.41, 346.48], [240.7, 3.87, 362.62], [252.42, 7.47, 384.36],
      [272.9, 13.98, 423.99], [279.07, 17.35, 446.29], [280.12, 21.15, 472.35],
      [277.86, 24.36, 494.2], [271.78, 27.75, 516.7], [255.48, 32.88, 555.34],
      [250.7, 33.9, 569.58], [248.31, 34.89, 583.9], [247.84, 36.28, 604.21],
      [254.13, 43.45, 766.1], [258.23, 47.48, 868.99], [255.18, 48.72, 904.8],
      [251.55, 49.62, 930.63], [242.08, 51.02, 970.09], [182.72, 59.61, 1211.94],
      [93.5, 72.67, 1579.71], [71.26, 72.62, 1667.67], [65.33, 72.55, 1680.61],
      [55.29, 72.48, 1692.99], [41.76, 72.41, 1699.78], [25.87, 72.34, 1702.91],
      [8.21, 72.26, 1702.45], [-4.24, 72.2, 1705.61], [-14.95, 72.14, 1711.58],
      [-27.2, 72.07, 1722.83], [-34.28, 71.99, 1736.91], [-62.8, 71.55, 1829.11],
      [-71.26, 71.48, 1843.05], [-81.47, 71.41, 1854.18], [-99.44, 71.32, 1862.68],
      [-116.65, 71.24, 1865.56], [-407.05, 58.22, 1890.36], [-423.34, 57.34, 1888.37],
      [-436.71, 56.53, 1881.24], [-448.26, 55.64, 1869.23], [-454.9, 54.78, 1854.49],
      [-456.15, 53.9, 1838.09], [-452.61, 53.14, 1824.3], [-446.03, 52.35, 1811.09],
      [-435.2, 51.69, 1801.47], [-420.88, 51.04, 1793.33], [-405.34, 50.42, 1790.78],
      [-282.26, 46.12, 1786.62], [-266.62, 45.64, 1782.19], [-255.43, 45.25, 1775.22],
      [-246.45, 44.84, 1764.67], [-239.19, 44.33, 1749.41], [-213.58, 40.59, 1617.34],
      [-199.41, 39.4, 1565.53], [-146.36, 34.62, 1410.98], [-113.77, 31.49, 1323.53],
      [-108.85, 30.96, 1308.21], [-107.09, 30.34, 1289.81], [-109.03, 29.77, 1272.88],
      [-114.85, 29.06, 1252.57], [-123.99, 28.38, 1234.61], [-136.37, 27.72, 1219.05],
      [-151.66, 27.06, 1206.7], [-203.97, 24.95, 1171.88], [-226.09, 24.15, 1162.31],
      [-248.19, 23.38, 1156.87], [-272.22, 22.57, 1154.05], [-293.99, 21.84, 1155.61],
      [-321.9, 20.88, 1162.02], [-343.2, 20.09, 1172.2], [-369.82, 19.04, 1189.12],
      [-495.06, 11.4, 1288.49], [-606.65, 3.37, 1376.76], [-626.72, 2.04, 1388.94],
      [-645.42, 0.94, 1394.57], [-666.67, -0.26, 1394.5], [-685.38, -1.35, 1389.84],
      [-700.58, -2.32, 1381.79], [-713.75, -3.32, 1370.01], [-723.14, -4.24, 1356.8],
      [-736.48, -5.88, 1330.89], [-746.98, -6.86, 1317.04], [-762.22, -7.97, 1304.73],
      [-780.05, -9.07, 1296.97], [-798.24, -10.12, 1293.12], [-816.65, -11.16, 1294.8],
      [-831.02, -12.03, 1300.47], [-849.36, -13.17, 1308.75], [-1009.46, -20.0, 1392.93],
      [-1022.28, -20.0, 1395.87], [-1035.68, -20.0, 1395.54], [-1049.64, -20.0, 1391.16],
      [-1063.02, -20.0, 1382.35], [-1071.89, -20.0, 1369.94], [-1105.11, -20.0, 1295.77],
      [-1124.6, -20.0, 1251.95], [-1126.72, -20.0, 1236.21], [-1127.9, -20.0, 1217.93],
      [-1125.7, -20.0, 1202.2], [-1120.69, -20.0, 1185.02], [-1112.56, -20.0, 1169.09],
      [-1099.34, -20.0, 1151.84], [-1084.33, -20.0, 1139.21], [-1064.93, -20.0, 1123.04],
      [-1035.78, -20.0, 1098.44], [-995.99, -20.0, 1074.54], [-956.88, -20.0, 1056.28],
      [-902.94, -17.59, 1038.15], [-817.56, -13.62, 1016.01], [-771.06, -11.51, 1009.32],
      [-734.52, -9.86, 1009.01], [-551.49, -1.21, 1016.14], [-523.75, 0.14, 1015.02],
      [-495.73, 1.51, 1011], [-468.2, 2.88, 1004.37], [-442.41, 4.21, 994.83],
      [-417.19, 5.55, 983.8], [-378.13, 7.66, 959.6], [-343.42, 9.21, 934.58],
      [-263.71, 12.55, 876.55], [-247.83, 13.26, 863.12], [-233.71, 13.98, 847.02],
      [-219.95, 14.88, 824.55], [-211.84, 15.69, 801.93], [-202.04, 17.93, 736.56],
      [-190.98, 19.81, 664.7], [-176.3, 21.6, 575.51], [-167.65, 22.24, 544.2],
      [-155.61, 23.0, 508], [-142.39, 23.69, 475.58], [-130.34, 24.27, 448.52],
      [-70.69, 26.23, 325.65], [-64.77, 26.26, 318.74], [-56.87, 26.29, 315.94],
      [-48.54, 26.33, 318.27], [-37.18, 26.38, 327.2], [-24.36, 26.44, 334.54],
      [-14.54, 26.48, 337.71], [-5.08, 26.52, 334.63], [0.55, 26.55, 328.22],
      [2.41, 26.6, 316.54], [-0.44, 26.91, 217.32],
    ],
    corners: [
      { name: 'MAIN STRAIGHT', startProgress: 0.0, endProgress: 0.023 },
      { name: 'T1 LA SOURCE', startProgress: 0.023, endProgress: 0.051 },
      { name: 'EAU ROUGE DESCENT', startProgress: 0.051, endProgress: 0.123 },
      { name: 'T2-4 EAU ROUGE / RAIDILLON', startProgress: 0.123, endProgress: 0.17 },
      { name: 'KEMMEL STRAIGHT', startProgress: 0.17, endProgress: 0.312 },
      { name: 'T5-7 LES COMBES / MALMEDY', startProgress: 0.312, endProgress: 0.372 },
      { name: 'T8 BRUXELLES', startProgress: 0.372, endProgress: 0.438 },
      { name: 'T9 NO NAME', startProgress: 0.438, endProgress: 0.469 },
      { name: 'T10-11 POUHON', startProgress: 0.469, endProgress: 0.58 },
      { name: 'T12-14 FAGNES / STAVELOT', startProgress: 0.58, endProgress: 0.739 },
      { name: 'PAUL FRÈRE', startProgress: 0.739, endProgress: 0.838 },
      { name: 'T17 BLANCHIMONT', startProgress: 0.838, endProgress: 0.929 },
      { name: 'T18-19 BUS STOP', startProgress: 0.929, endProgress: 0.966 },
      { name: 'MAIN STRAIGHT', startProgress: 0.966, endProgress: 1.0 },
    ],
    drsZones: [
      { startProgress: 0.0016, endProgress: 0.0214 },
      { startProgress: 0.1808, endProgress: 0.3045 },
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
      [0, 2.0, 0], [-0.1, 2.0, -7.41], [0.02, 2.0, -47.54],
      [3.07, 2.0, -99.32], [7.92, 2.0, -132.69], [13.07, 2.0, -158],
      [19.72, 2.0, -184.09], [27.35, 2.0, -201.83], [35.34, 2.0, -217.58],
      [39.54, 2.08, -227.35], [42.19, 2.55, -236.1], [43.53, 3.04, -249.78],
      [44.51, 3.33, -258.21], [47.95, 3.52, -262.79], [55.37, 3.79, -265.09],
      [72.89, 4.39, -266.72], [88.07, 4.92, -265.19], [109.11, 6.12, -264.72],
      [138.44, 7.9, -264.18], [164.64, 10.23, -264.99], [232.38, 16.44, -274.65],
      [270.14, 19.89, -279.31], [304.21, 22.98, -279.89], [327.31, 25.09, -278.44],
      [346.04, 26.82, -282.27], [401.06, 32.05, -299.2], [425, 34.29, -305.19],
      [459.03, 35.43, -307.8], [487.13, 35.88, -307.66], [514.03, 36.32, -308.26],
      [529.54, 36.57, -311.31], [549.14, 36.92, -319.96], [567.06, 37.29, -333.94],
      [577.84, 37.55, -346.36], [583.83, 37.8, -360.14], [585.37, 38.04, -375.26],
      [584.88, 38.48, -389.77], [581.56, 39.02, -406.16], [576.29, 39.57, -422.04],
      [565.96, 40.05, -432.8], [556.31, 40.55, -444.91], [551.57, 40.79, -450.45],
      [547.29, 41.03, -456.26], [543.7, 41.45, -468.63], [543.55, 41.78, -478.81],
      [547.09, 41.87, -487.42], [554.62, 41.17, -498.85], [561.29, 40.65, -506.67],
      [581.33, 39.42, -525.64], [684.26, 34.33, -629.91], [691.47, 33.97, -637.42],
      [700.69, 33.65, -638.68], [711.02, 33.26, -634.02], [717.62, 32.92, -626.75],
      [721.64, 32.53, -616.24], [721.16, 32.14, -605.14], [720.08, 31.82, -596.04],
      [719.88, 31.56, -588.52], [723.07, 31.21, -579.03], [727.27, 30.8, -571.54],
      [734.96, 29.4, -556.54], [739.76, 28.25, -543.56], [741.24, 27.6, -535.89],
      [743.89, 27.15, -531.11], [748.87, 26.7, -528.92], [755.11, 26.18, -529.82],
      [760.26, 25.64, -533.81], [762.58, 25.07, -540.23], [760.45, 24.53, -546.3],
      [753.67, 23.74, -552.93], [735.39, 20.51, -584.68], [733.19, 19.83, -591.99],
      [734.08, 19.24, -598.64], [736.56, 18.8, -603.46], [739.66, 18.41, -607.87],
      [750.97, 17.53, -611.75], [767.87, 16.27, -613.57], [777.2, 15.57, -615.6],
      [786.83, 14.84, -617.92], [800.08, 13.85, -620.51], [813.96, 12.82, -619.51],
      [820.69, 12.22, -614.8], [821.76, 11.36, -603.14], [809.63, 8.68, -537.68],
      [789.66, 8.04, -471.45], [772.85, 7.62, -429.89], [756.66, 7.31, -400.89],
      [731.44, 6.97, -368.69], [703.98, 6.79, -342.34], [665.14, 6.56, -310.66],
      [612.9, 6.29, -288.24], [582.3, 6.14, -278.37], [523.48, 5.58, -260.64],
      [484.59, 4.76, -253.21], [428.04, 3.42, -248.23], [392.05, 2.86, -247.83],
      [372.86, 2.71, -247.01], [368.87, 2.66, -242.06], [367.95, 2.62, -237.35],
      [366.02, 2.57, -231.99], [362.85, 2.53, -226.92], [354.54, 2.46, -225.31],
      [343.09, 2.37, -225.06], [331.75, 2.26, -233.93], [325.04, 2.2, -235.35],
      [224.68, 2.0, -236.75], [174.73, 2.0, -236.79], [128.69, 2.0, -236.27],
      [115.96, 2.0, -236.2], [107.46, 2.0, -235.97], [100.56, 2.0, -230.66],
      [88.45, 2.0, -213.47], [77.85, 2.0, -196.63], [68.85, 2.0, -179.54],
      [64.19, 2.0, -167.14], [58, 2.0, -145.25], [52.2, 2.0, -107.07],
      [51.22, 2.0, -97.52], [53.06, 2.0, -90.59], [57.74, 2.0, -83.48],
      [68.79, 2.0, -72.62], [75.98, 2.0, -63.79], [78.38, 2.0, -55.1],
      [78.09, 2.0, -43.07], [80.32, 2.0, 40.27], [81.84, 2.0, 55.04],
      [82.3, 2.0, 59.73], [81.1, 2.0, 65.76], [76.8, 2.0, 70.1],
      [68.1, 2.0, 74.48], [59.63, 2.0, 77.19], [56.99, 2.0, 82.45],
      [56.83, 2.0, 94.26], [62, 2.0, 121.98], [67.33, 2.0, 143.06],
      [73.44, 2.0, 159.96], [84.8, 2.0, 182.6], [100.2, 2.0, 203.44],
      [112.34, 2.0, 212.99], [126.17, 2.0, 222.1], [133.11, 2.0, 226.51],
      [136.25, 2.0, 231.24], [138.67, 2.0, 244.8], [135.61, 2.0, 251.34],
      [128.32, 2.0, 254.34], [97.41, 2.0, 257.86], [80.43, 2.0, 258.1],
      [69.46, 2.0, 256.73], [59.94, 2.0, 253.88], [54.46, 2.0, 248.34],
      [51.28, 2.0, 243.94], [52.44, 2.0, 234.85], [52.06, 2.0, 227.35],
      [50.48, 2.0, 217.99], [36.73, 2.0, 194.89], [27.31, 2.0, 173.34],
      [19.89, 2.0, 157.14], [13.84, 2.0, 127.61], [2.77, 2.0, 46.25],
      [0.28, 2.0, 20.18],
    ],
    corners: [
      { name: 'BOULEVARD ALBERT 1ER', startProgress: 0.0, endProgress: 0.073 },
      { name: 'T1 SAINTE DEVOTE', startProgress: 0.073, endProgress: 0.094 },
      { name: 'T2 BEAU RIVAGE', startProgress: 0.094, endProgress: 0.198 },
      { name: 'T3 MASSENET', startProgress: 0.198, endProgress: 0.255 },
      { name: 'T4 CASINO SQUARE', startProgress: 0.255, endProgress: 0.304 },
      { name: 'T5 MIRABEAU HAUTE', startProgress: 0.304, endProgress: 0.38 },
      { name: 'T6 FAIRMONT HAIRPIN', startProgress: 0.38, endProgress: 0.406 },
      { name: 'T7-8 MIRABEAU BAS / PORTIER', startProgress: 0.406, endProgress: 0.463 },
      { name: 'T9 TUNNEL', startProgress: 0.463, endProgress: 0.605 },
      { name: 'T10-11 NOUVELLE CHICANE', startProgress: 0.605, endProgress: 0.685 },
      { name: 'T12 TABAC', startProgress: 0.685, endProgress: 0.755 },
      { name: 'T13-16 SWIMMING POOL', startProgress: 0.755, endProgress: 0.86 },
      { name: 'T17 LA RASCASSE', startProgress: 0.86, endProgress: 0.91 },
      { name: 'T18 ANTHONY NOGHES', startProgress: 0.91, endProgress: 0.949 },
      { name: 'BOULEVARD ALBERT 1ER', startProgress: 0.949, endProgress: 1.0 },
    ],
    drsZones: [{ startProgress: 0.007, endProgress: 0.0695 }],
  },

  silverstone: {
    id: 'silverstone',
    name: 'Silverstone GP',
    country: 'Great Britain',
    halfWidth: 7.4,
    runoffHalfWidth: 20.0,
    alpineMountains: false,
    controlPoints: [
      [0, 4.0, 0], [0, 5.0, -189.79], [0.57, 5.0, -271.68],
      [1.49, 5.0, -287.7], [8.69, 5.0, -308.38], [22.84, 5.0, -325.83],
      [36.69, 5.0, -337.15], [57.6, 5.0, -350.51], [118.66, 4.62, -384.12],
      [138.33, 4.47, -395.83], [157.6, 4.31, -409.33], [176.61, 4.12, -428.54],
      [192.11, 3.95, -448.29], [202.07, 3.78, -471.23], [246.32, 2.53, -648.12],
      [249.91, 2.45, -658.73], [255.42, 2.36, -670.25], [264.04, 2.28, -678.26],
      [273.07, 2.21, -681.12], [284.01, 2.13, -680.23], [292.95, 2.07, -676.56],
      [364.06, 1.56, -623.78], [377.2, 1.49, -618.69], [389.66, 1.42, -618.97],
      [399.35, 1.36, -625.69], [406.16, 1.29, -638.21], [406.2, 1.22, -651.44],
      [403.67, 1.16, -663.41], [394.76, 1.01, -691.69], [386.81, 1.12, -715.36],
      [377.53, 1.25, -737.47], [366.39, 1.38, -757.29], [353.58, 1.52, -777.38],
      [337.29, 1.67, -795.93], [326.72, 1.74, -801.73], [308.16, 1.85, -805.33],
      [-315.97, 6.0, -859.11], [-330.74, 6.0, -857.77], [-350.02, 6.0, -854.22],
      [-368.94, 6.0, -843.65], [-385.1, 5.96, -828.03], [-396.38, 5.89, -805.48],
      [-396.75, 5.85, -792.56], [-392.31, 5.81, -777.43], [-353.05, 5.57, -710.9],
      [-347.68, 5.51, -695.22], [-348.92, 5.45, -678.26], [-357.36, 5.39, -661.25],
      [-370.52, 5.32, -647.79], [-390.2, 5.25, -639.45], [-407.81, 5.19, -638.45],
      [-421.93, 5.13, -642.23], [-435.69, 5.08, -648.82], [-445.62, 5.03, -659.74],
      [-452.97, 5.05, -674.05], [-459.66, 5.24, -701.36], [-484.24, 6.09, -831.37],
      [-482.84, 6.27, -860.96], [-479.58, 6.43, -887.33], [-472.36, 6.65, -921.93],
      [-464.31, 6.81, -947.35], [-449.46, 6.99, -973.34], [-435.24, 7.14, -994.07],
      [-398.87, 7.47, -1029.95], [-272.69, 8.64, -1146.48], [-134.24, 9.44, -1273.12],
      [-106.66, 9.53, -1291.73], [-81.23, 9.6, -1300.56], [-61.31, 9.66, -1301.93],
      [-31.51, 9.74, -1295.7], [-5.55, 9.81, -1282.45], [22.64, 9.9, -1262.35],
      [68.11, 9.94, -1226.44], [113.25, 9.72, -1191.53], [157.08, 9.46, -1148.31],
      [183.29, 9.3, -1120.09], [243.7, 9.2, -1049.29], [293.61, 9.85, -987.56],
      [315.01, 10.07, -964.93], [341.99, 10.29, -949.1], [384.28, 10.61, -930.54],
      [405.76, 10.78, -917.94], [416.02, 10.91, -903.88], [425.16, 11.03, -885.2],
      [450.96, 11.36, -799.64], [469.8, 11.49, -771.68], [488.31, 11.58, -755.54],
      [509.8, 11.67, -746.18], [561.11, 11.87, -730.6], [579.08, 11.96, -719.1],
      [594.11, 11.95, -700.84], [603, 11.87, -680.57], [602.27, 11.77, -650.23],
      [593.55, 11.71, -621.63], [578.92, 11.63, -585.99], [567.67, 11.56, -558.12],
      [564, 11.51, -532.84], [568.74, 11.42, -492.1], [583.17, 11.14, -405.28],
      [657.38, 6.02, 65.43], [668.85, 3.91, 202.98], [669.4, 3.67, 238.37],
      [665.13, 3.51, 260.74], [655.47, 3.36, 280.78], [642.24, 3.22, 297.52],
      [626.18, 3.09, 307.87], [606.52, 2.94, 316.9], [587.64, 2.81, 321.54],
      [567.43, 2.67, 321.17], [544.56, 2.51, 313.41], [536.6, 2.45, 309.69],
      [493.66, 2.12, 287], [451.66, 1.81, 269.48], [412.57, 1.45, 258.44],
      [387.22, 1.05, 252.74], [359.96, 1.0, 247.79], [313.39, 1.0, 241.08],
      [201.8, 1.0, 216.1], [193.14, 1.0, 216.85], [184.42, 1.0, 222.14],
      [179.34, 1.0, 232.06], [171.83, 1.26, 272.93], [165.7, 1.35, 282.27],
      [156.65, 1.44, 287.8], [147.35, 1.52, 290.3], [130.02, 1.66, 288.41],
      [111.08, 1.82, 285.65], [84.45, 2.04, 278.27], [60.44, 2.26, 266.9],
      [38.94, 2.47, 252.91], [16.56, 2.7, 235.65], [9.2, 2.79, 227.4],
      [4.12, 2.88, 217.39], [2.53, 2.98, 205.42], [0, 3.21, 178.14],
    ],
    corners: [
      { name: 'HAMILTON STRAIGHT', startProgress: 0.0, endProgress: 0.039 },
      { name: 'T1 ABBEY', startProgress: 0.039, endProgress: 0.074 },
      { name: 'T2 FARM', startProgress: 0.074, endProgress: 0.12 },
      { name: 'T3 VILLAGE', startProgress: 0.12, endProgress: 0.143 },
      { name: 'T4 THE LOOP', startProgress: 0.143, endProgress: 0.18 },
      { name: 'T5 AINTREE', startProgress: 0.18, endProgress: 0.21 },
      { name: 'WELLINGTON STRAIGHT', startProgress: 0.21, endProgress: 0.294 },
      { name: 'T6 BROOKLANDS', startProgress: 0.294, endProgress: 0.334 },
      { name: 'T7 LUFFIELD', startProgress: 0.334, endProgress: 0.382 },
      { name: 'T8 WOODCOTE', startProgress: 0.382, endProgress: 0.429 },
      { name: 'NATIONAL PITS STRAIGHT', startProgress: 0.429, endProgress: 0.492 },
      { name: 'T9 COPSE', startProgress: 0.492, endProgress: 0.537 },
      { name: 'MAGGOTTS APPROACH', startProgress: 0.537, endProgress: 0.587 },
      { name: 'T10-11 MAGGOTTS', startProgress: 0.587, endProgress: 0.624 },
      { name: 'T12-13 BECKETTS', startProgress: 0.624, endProgress: 0.672 },
      { name: 'T14 CHAPEL', startProgress: 0.672, endProgress: 0.707 },
      { name: 'HANGAR STRAIGHT', startProgress: 0.707, endProgress: 0.813 },
      { name: 'T15 STOWE', startProgress: 0.813, endProgress: 0.879 },
      { name: 'VALE', startProgress: 0.879, endProgress: 0.914 },
      { name: 'T16-18 CLUB', startProgress: 0.914, endProgress: 0.98 },
      { name: 'HAMILTON STRAIGHT', startProgress: 0.98, endProgress: 1.0 },
    ],
    drsZones: [
      { startProgress: 0.2133, endProgress: 0.2873 }, // Wellington Straight
      { startProgress: 0.7126, endProgress: 0.8056 }, // Hangar Straight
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
      [0, 8.0, 0], [0, 6.7, -189.22], [1.97, 4.33, -412.93],
      [3.72, 4.02, -435.3], [10.39, 3.74, -454.6], [18.52, 3.49, -470.24],
      [29.53, 3.26, -483.06], [39.44, 3.08, -491.72], [84.72, 2.34, -520.4],
      [99.28, 2.13, -525.64], [114.51, 2.04, -526.13], [125.35, 2.11, -524.2],
      [141.31, 2.24, -516.44], [153.02, 2.34, -505.99], [162.58, 2.47, -490.53],
      [166.83, 2.61, -470.54], [163.63, 2.81, -441.13], [145.95, 3.86, -289.27],
      [149.49, 4.01, -268.86], [157.17, 4.26, -256.84], [170.69, 4.62, -240.99],
      [203.65, 5.36, -213.17], [216.37, 5.74, -194.51], [221.26, 6.07, -176.44],
      [221.15, 6.38, -158.19], [216.56, 6.63, -144.09], [184.35, 7.94, -74.93],
      [178.52, 8.3, -55.21], [178.12, 8.65, -34.46], [182.66, 8.97, -16.39],
      [191.58, 9.33, 2.57], [204.17, 9.67, 17.8], [242.25, 10.54, 50.45],
      [257.23, 10.94, 68.67], [264.6, 11.24, 84.61], [269.14, 11.6, 104.85],
      [267.11, 11.97, 126.13], [261.29, 12.3, 144.7], [253.02, 12.6, 159.92],
      [242.51, 12.88, 172.29], [231.33, 13.12, 180.91], [169.36, 14.21, 216.97],
      [157.76, 14.36, 225.09], [145.76, 14.54, 238.53], [140.2, 14.67, 249.36],
      [134.17, 14.86, 266.74], [132.23, 15.04, 284.2], [138.1, 15.27, 306.11],
      [147.62, 15.54, 329.91], [159.57, 15.84, 357.32], [171.63, 16.11, 379.62],
      [181.98, 16.29, 394.57], [198.29, 16.55, 413.47], [219.47, 16.84, 431.63],
      [236.94, 16.94, 444.99], [254.16, 16.74, 452.95], [269.64, 16.57, 457.57],
      [293.78, 16.31, 464.77], [321.24, 16.03, 469.82], [357.4, 15.65, 470.1],
      [389.07, 15.32, 466.22], [531.13, 13.23, 439.21], [538.89, 12.84, 437.28],
      [552.39, 12.12, 444.01], [663.51, 5.63, 520.59], [669.47, 5.21, 526.98],
      [672.58, 4.67, 537.65], [668.71, 4.13, 548.15], [664.29, 3.7, 556.04],
      [626.33, 0.05, 633.71], [546.49, 2.21, 772.49], [531.95, 2.62, 798.12],
      [523.56, 2.83, 810.21], [512.78, 3.04, 820.9], [500.53, 3.27, 831.09],
      [485.39, 3.51, 839.61], [469.7, 3.76, 847.52], [421.19, 4.39, 871.93],
      [414.54, 4.48, 876.38], [411.33, 4.55, 882.81], [410.37, 4.63, 890.38],
      [412.72, 4.72, 898.55], [417.33, 4.81, 905.7], [423.72, 4.89, 910.28],
      [434.42, 5.01, 911.38], [446.92, 5.14, 907.89], [506.19, 5.81, 886.06],
      [552.31, 6.32, 870.79], [580.84, 6.64, 862.71], [601.79, 6.86, 859.18],
      [617.51, 7.01, 858.95], [643.66, 7.1, 859.58], [667.67, 7.19, 864.5],
      [689.4, 7.27, 873.73], [723.39, 7.41, 894.47], [753.07, 7.54, 917.1],
      [773.32, 7.64, 936.67], [794.38, 7.76, 963.7], [815.98, 7.89, 995.07],
      [837.74, 7.95, 1033.09], [849.99, 7.85, 1058.86], [858.73, 7.76, 1083.89],
      [864.85, 7.67, 1109.33], [869.19, 7.56, 1138.79], [870.61, 7.44, 1172.9],
      [868.12, 7.35, 1199.59], [863.09, 7.25, 1226.9], [831.82, 6.74, 1317.06],
      [820.64, 6.29, 1358.62], [817.65, 6.1, 1376.49], [819.8, 5.92, 1393.31],
      [827.6, 5.73, 1409.33], [840.2, 5.52, 1424.56], [858.45, 5.27, 1438.98],
      [876.99, 5.05, 1450.35], [896.17, 4.82, 1460.22], [917.35, 4.58, 1466.83],
      [938.42, 4.36, 1467.73], [956.57, 4.16, 1461.72], [969.74, 4.0, 1452],
      [981.6, 4.0, 1435.86], [987.61, 4.0, 1421.5], [992.08, 4.0, 1405.7],
      [991.34, 4.0, 1388.76], [987.49, 4.0, 1358.12], [980.81, 4.0, 1322.09],
      [975.03, 4.0, 1285.95], [965.06, 4.0, 1243.29], [951.74, 4.0, 1196.82],
      [936.64, 4.21, 1151.06], [915.42, 4.57, 1105.12], [897.34, 4.89, 1062.95],
      [875.3, 5.21, 1023.84], [837.95, 5.71, 962.19], [798.97, 6.42, 891.82],
      [749.49, 7.43, 809.39], [698.43, 8.43, 730.01], [664.29, 9.08, 673.63],
      [622.03, 9.66, 598.5], [610.84, 9.77, 583.14], [597.1, 9.88, 571],
      [579.81, 10.0, 561.41], [561.96, 10.12, 553.36], [527.42, 10.34, 541.71],
      [493.35, 10.55, 533.78], [462.78, 10.73, 529.48], [428.39, 10.94, 528.35],
      [358.93, 11.19, 532.47], [263.94, 11.5, 537.92], [238.86, 11.58, 537.87],
      [222.09, 11.63, 536.51], [207.08, 11.68, 534.88], [196.8, 11.72, 533.27],
      [192.8, 11.73, 530.52], [189.59, 11.75, 524.39], [186.48, 11.82, 503.6],
      [183.81, 11.87, 489.12], [178.43, 11.9, 481.18], [170.71, 11.93, 476.93],
      [158.52, 11.97, 475.61], [135.89, 11.92, 476.6], [112.71, 11.75, 474.96],
      [90.82, 11.59, 468.34], [69.62, 11.4, 453.62], [52.02, 11.23, 437.26],
      [35.86, 11.05, 417.05], [22.68, 10.85, 393.24], [12.73, 10.68, 371.55],
      [3.68, 10.45, 340.19], [-0.56, 10.21, 307.35], [-1.97, 9.94, 270.07],
    ],
    corners: [
      { name: 'MAIN STRAIGHT', startProgress: 0.0, endProgress: 0.0732 },
      { name: 'T1-2 FIRST CURVE', startProgress: 0.0732, endProgress: 0.1353 },
      { name: 'T3-6 ESSES', startProgress: 0.1353, endProgress: 0.2386 },
      { name: 'T7 DUNLOP', startProgress: 0.2386, endProgress: 0.3258 },
      { name: 'T8 DEGNER 1', startProgress: 0.3258, endProgress: 0.3679 },
      { name: 'T9 DEGNER 2', startProgress: 0.3679, endProgress: 0.392 },
      { name: 'UNDERPASS', startProgress: 0.392, endProgress: 0.413 },
      { name: 'T10-11 HAIRPIN', startProgress: 0.413, endProgress: 0.4767 },
      { name: 'T12 200R', startProgress: 0.4767, endProgress: 0.5844 },
      { name: 'T13-14 SPOON', startProgress: 0.5844, endProgress: 0.6657 },
      { name: 'BACK STRAIGHT', startProgress: 0.6657, endProgress: 0.795 },
      { name: 'CROSSOVER BRIDGE', startProgress: 0.795, endProgress: 0.808 },
      { name: 'T15 130R', startProgress: 0.808, endProgress: 0.848 },
      { name: 'T16-17 CASIO TRIANGLE', startProgress: 0.848, endProgress: 0.906 },
      { name: 'T18 LAST CURVE', startProgress: 0.906, endProgress: 0.9472 },
      { name: 'MAIN STRAIGHT', startProgress: 0.9472, endProgress: 1.0 },
    ],
    drsZones: [
      { startProgress: 0.005, endProgress: 0.0702 }, // Main Straight
      { startProgress: 0.6775, endProgress: 0.7901 }, // Back Straight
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
    curve.arcLengthDivisions = 8192;

    const pts = curve.getSpacedPoints(this.numSamples);
    pts.pop();

    // Smooth digitisation noise over a short arc before differentiating for tyre
    // grip, kerbs and camera bank. Preserve the nominal 3D lap length.
    const plan = pts.map(p => p.clone());
    for (let i = 0; i < pts.length; i++) {
      const at = (j: number) => plan[(i + j + plan.length) % plan.length];
      pts[i].multiplyScalar(0.6).addScaledVector(at(-1), 0.2).addScaledVector(at(1), 0.2);
    }
    const metres: Record<TrackId, number> = {
      monza: 5793, redbullring: 4318, spa: 7004, monaco: 3337, silverstone: 5891, suzuka: 5807,
    };
    const length = pts.reduce((sum, p, i) => sum + p.distanceTo(pts[(i + 1) % pts.length]), 0);
    for (const p of pts) p.multiplyScalar(metres[trackId] / length);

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
        if (p < 0.0916 || p > 0.9305) {
          // Main Straight: authentic close pit wall on left (15m), grandstand wall on right (22m)
          leftDist = 15.0;
          rightDist = 22.0;
          leftType = 'asphalt';
          rightType = 'grass';
        } else if (p >= 0.0916 && p <= 0.1439) {
          // T1-2 Variante del Rettifilo: massive wide-open paved asphalt escape zone (55m outside/escape, 32m inside)
          leftDist = 55.0;
          rightDist = 32.0;
          leftType = 'asphalt';
          rightType = 'asphalt';
          isEscape = true;
        } else if (p >= 0.2961 && p <= 0.3509) {
          // T4-5 Variante della Roggia: wide 45m open asphalt escape runoff
          leftDist = 45.0;
          rightDist = 45.0;
          leftType = 'asphalt';
          rightType = 'asphalt';
          isEscape = true;
        } else if (p > 0.3509 && p <= 0.49) {
          // T6-7 Curva di Lesmo 1 & 2 (right-handers): authentic outer gravel traps (28m outside on left)
          leftDist = 28.0;
          rightDist = 18.0;
          leftType = 'gravel';
          rightType = 'grass';
        } else if (p >= 0.5812 && p <= 0.6904) {
          // T8-10 Variante Ascari: wide 42m outer gravel/asphalt runoff
          leftDist = 42.0;
          rightDist = 42.0;
          leftType = 'gravel';
          rightType = p < 0.6175 ? 'gravel' : 'asphalt';
        } else if (p >= 0.7825 && p <= 0.9305) {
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
        if (p < 0.0214 || p > 0.966) {
          // Main Straight: pit wall on left (15m), grandstands on right (22m)
          set(15.0, 22.0, 'asphalt', 'grass');
        } else if (p <= 0.057) {
          // T1 La Source (right hairpin): wide red/yellow paved outer runoff on left
          set(48.0, 22.0, 'asphalt', 'asphalt');
        } else if (p >= 0.123 && p <= 0.1754) {
          // T2-4 Eau Rouge / Raidillon (L-R-L, net left): wide painted asphalt runoff, widest on outside right
          set(30.0, 42.0, 'asphalt', 'asphalt');
        } else if (p >= 0.3045 && p <= 0.372) {
          // T5-7 Les Combes / Malmedy chicane: gravel traps both sides
          set(34.0, 30.0, 'gravel', 'gravel');
        } else if (p > 0.372 && p <= 0.438) {
          // T8 Bruxelles (right hairpin): paved outer runoff on left
          set(40.0, 22.0, 'asphalt', 'grass');
        } else if (p > 0.438 && p <= 0.4726) {
          // T9 No Name (left)
          set(22.0, 28.0, 'grass', 'grass');
        } else if (p > 0.4726 && p <= 0.58) {
          // T10-11 Pouhon (fast double-apex left): wide paved outer runoff on right
          set(22.0, 46.0, 'grass', 'asphalt');
        } else if (p > 0.58 && p <= 0.739) {
          // T12-14 Fagnes / Stavelot (R-L-R): outer gravel traps
          set(36.0, 26.0, 'gravel', 'gravel');
        } else if (p >= 0.838 && p <= 0.929) {
          // T17 Blanchimont (flat-out left): outer gravel on right
          set(22.0, 34.0, 'grass', 'gravel');
        } else if (p > 0.929 && p <= 0.966) {
          // T18-19 Bus Stop chicane: wide red/yellow paved runoff both sides
          set(40.0, 40.0, 'asphalt', 'asphalt');
        }
      } else if (isMonaco) {
        // Circuit de Monaco: Armco hard against the street on both sides, paved all the way to the rail
        leftType = 'asphalt';
        rightType = 'asphalt';
        leftDist = this.halfWidth + 3.4;
        rightDist = this.halfWidth + 3.4;
        nd.isTunnel = p >= 0.463 && p <= 0.605;
        if (nd.isTunnel) {
          leftDist = this.halfWidth + 2.6;
          rightDist = this.halfWidth + 2.6;
        } else if (p < 0.0695 || p > 0.9536) {
          // Boulevard Albert 1er: slightly wider pit straight
          leftDist = this.halfWidth + 4.5;
          rightDist = this.halfWidth + 4.5;
        } else if (p <= 0.094) {
          // T1 Sainte Devote (right): paved escape road on the outside left
          leftDist = 26.0;
        } else if (p >= 0.6545 && p <= 0.6812) {
          // T10-11 Nouvelle Chicane (left-right): escape road straight on, outside right
          rightDist = 18.0;
        }
      } else if (isSilverstone) {
        // Silverstone: broad airfield verges, then one zone per corner outside: [from, to, side, barrier, type, gravelFrom]
        // gravelFrom turns the outer part of a paved runoff into a gravel trap, as rebuilt at the real circuit
        leftDist = 22.0;
        rightDist = 20.0;
        if (p < 0.0331 || p > 0.9713) {
          // Hamilton Straight: pit wall on the right (infield), grandstands on the left
          rightDist = 15.0;
          rightType = 'asphalt';
        }
        const zones: RunoffZone[] = [
          [0.0374, 0.081, -1, 46, 'asphalt', Infinity], // T1 Abbey
          [0.084, 0.112, 1, 26, 'asphalt', Infinity], // T2 Farm
          [0.116, 0.147, -1, 38, 'asphalt', 26], // T3 Village
          [0.1496, 0.1823, 1, 32, 'asphalt', Infinity], // T4 The Loop
          [0.1496, 0.176, -1, 13, 'grass', Infinity], // T4 The Loop infield (tight inside the hairpin)
          [0.1869, 0.21, 1, 28, 'asphalt', Infinity], // T5 Aintree
          [0.2849, 0.3267, 1, 48, 'asphalt', 30], // T6 Brooklands
          [0.3316, 0.3854, -1, 46, 'asphalt', 24], // T7 Luffield
          [0.3921, 0.434, -1, 28, 'asphalt', Infinity], // T8 Woodcote
          [0.488, 0.5505, -1, 58, 'asphalt', 36], // T9 Copse
          [0.5822, 0.6815, -1, 36, 'asphalt', 22], // T10-13 Maggotts / Becketts
          [0.5822, 0.7089, 1, 36, 'asphalt', 22], // T10-14 Maggotts / Becketts / Chapel
          [0.8056, 0.883, -1, 60, 'asphalt', 36], // T15 Stowe
          [0.9086, 0.9327, 1, 34, 'asphalt', Infinity], // T16 Club (left)
          [0.9265, 0.9675, -1, 44, 'asphalt', 28], // T17-18 Club (long right)
        ];
        applyZones(zones);
      } else if (isSuzuka) {
        // Suzuka: narrow old-school verges with deep gravel outside the corners, same zone format as Silverstone
        if (p < 0.0702 || p > 0.952) {
          // Main Straight: pit wall on the right (infield), grandstands on the left
          leftDist = 18.0;
          rightDist = 15.0;
          rightType = 'asphalt';
        } else {
          leftDist = 19.0;
          rightDist = 19.0;
        }
        applyZones([
          [0.0772, 0.1253, -1, 46, 'asphalt', 22], // T1-2 First Curve
          [0.1454, 0.2286, -1, 25, 'gravel', Infinity], // T3-6 Esses
          [0.1454, 0.2286, 1, 25, 'gravel', Infinity], // T3-6 Esses
          [0.2426, 0.2927, 1, 28, 'gravel', Infinity], // T7 Dunlop
          [0.3409, 0.3669, -1, 28, 'gravel', Infinity], // T8 Degner 1
          [0.375, 0.389, -1, 30, 'asphalt', 17], // T9 Degner 2
          [0.4541, 0.4796, 1, 36, 'asphalt', 20], // T11 Hairpin
          [0.5149, 0.5776, -1, 14, 'grass', Infinity], // T12 200R, only 36 m from the back straight alongside
          [0.6775, 0.7558, -1, 14, 'grass', Infinity], // Back Straight, beside 200R
          [0.5952, 0.6598, 1, 46, 'asphalt', 22], // T13-14 Spoon
          [0.8183, 0.8411, 1, 30, 'asphalt', 20], // T15 130R
          [0.8824, 0.906, -1, 28, 'asphalt', Infinity], // T16 Casio Triangle
          [0.8824, 0.906, 1, 24, 'asphalt', Infinity], // T17 Casio Triangle
          [0.9118, 0.9386, -1, 26, 'asphalt', 18], // T18 Last Curve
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
        if (p < 0.0598 || p > 0.962) {
          // Main Straight: pit wall on inside right (16m), grandstand on left (22m)
          leftDist = 22.0;
          rightDist = 16.0;
          leftType = 'grass';
          rightType = 'asphalt';
        } else if (p >= 0.0598 && p <= 0.1202) {
          // T1 Niki Lauda Kurve (right-hander): wide Austrian paved asphalt runoff on outside left
          leftDist = 44.0;
          rightDist = 22.0;
          leftType = 'asphalt';
          rightType = 'asphalt';
        } else if (p >= 0.267 && p <= 0.3325) {
          // T3 Remus Hairpin (tight uphill right): huge 48m paved asphalt outer runoff on left
          leftDist = 48.0;
          rightDist = 24.0;
          leftType = 'asphalt';
          rightType = 'grass';
        } else if (p >= 0.457 && p <= 0.5751) {
          // T4 Schlossgold: downhill right, paved escape on the left
          leftDist = 44.0;
          rightDist = 24.0;
          leftType = 'asphalt';
          rightType = 'grass';
        } else if (p > 0.5751 && p <= 0.8205) {
          // T6-7 Rauch / Würth: authentic outer gravel traps
          if (p <= 0.6278) {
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
        } else if (p > 0.8205 && p <= 0.962) {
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
        rawLimit[i] = Math.max(11, Math.min(vMax, Math.sqrt(aeroLatG / maxCurv)));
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
    // Arc distance to turn-in, not a node count. A short straight can
    // straddle the timing stripe (notably La Source).
    let last = -Infinity;
    for (let i = 0; i < n; i++) {
      const turn = this.nodes[i];
      if (Math.abs(turn.curvature) < 0.0082 ||
          Math.abs(this.nodes[(i + n - 10) % n].curvature) >= 0.0032 || turn.dist - last < 215) continue;
      last = turn.dist;
      const side = turn.curvature > 0 ? -1 : 1;
      for (const distanceMeters of [150, 100, 50] as const) {
        const s = (turn.dist + this.totalLength - distanceMeters) % this.totalLength;
        let j = n - 1;
        while (j > 0 && this.nodes[j].dist > s) j--;
        const a = this.nodes[j], b = this.nodes[(j + 1) % n];
        const t = (s - a.dist) / ((b.dist || this.totalLength) - a.dist);
        const right = a.right.clone().lerp(b.right, t).normalize();
        const tangent = a.tangent.clone().lerp(b.tangent, t).normalize();
        const wall = side === 1 ? a.rightBarrierDist : a.leftBarrierDist;
        const pos = a.pos.clone().lerp(b.pos, t).addScaledVector(right, side * Math.min(wall - 0.65, this.halfWidth + 2.8));
        pos.y += 1.05;
        this.brakingBoards.push({ pos, tangent, right, distanceMeters, side });
      }
    }
  }

  // Six staggered starters occupy the final 50 metres before the timing line.
  get gridIndex(): number { return this.nodes.length - Math.round(50 * this.nodes.length / this.totalLength); }

  public getStartTransform(): { pos: THREE.Vector3; yaw: number } {
    const nd = this.nodes[this.gridIndex];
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
