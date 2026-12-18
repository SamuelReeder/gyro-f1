import * as THREE from 'three';
import './style.css';
import { GyroController } from './controls/GyroController';
import { GamepadController, GamepadInput } from './controls/GamepadController';
import { Circuit, TRACK_DEFINITIONS, TrackId, TrackSample } from './sim/Circuit';
import { AeroBalance, BrakingAssistLevel, CarDamageState, DamageMode, F1Physics, TcLevel, WeatherMode } from './sim/F1Physics';
import { F1Audio } from './sim/F1Audio';
import { buildCircuitScene, BuiltTrackScene } from './render/TrackBuilder';
import { F1Cockpit, TeamLivery } from './render/F1Cockpit';
import { CameraDirector, ExtendedCameraMode } from './render/CameraDirector';
import { ReplayFrame, ReplaySystem } from './render/ReplaySystem';
import { VisorInput, VisorOverlay } from './render/VisorOverlay';
import { RainManager } from './render/RainManager';
import { VFXManager } from './render/VFXManager';
import { AtmosphereManager, TimeOfDay } from './render/AtmosphereManager';
import { GhostCar } from './sim/GhostCar';
import { TrackMinimap } from './ui/Minimap';
import { SectorStatus, TelemetryTracker } from './ui/TelemetryHistory';
import { AICarManager, AIDot } from './sim/AICars';
import type { TireCompound } from './sim/TireERSModel';

type PedalMode = 'brake-tilt' | 'two-way' | 'sliders';
type AssistPreset = 'rookie' | 'sport' | 'sim';

// Declare top-level runtime state BEFORE any setup helpers reference it (prevents ES Module TDZ ReferenceError!)
let running = false;

// Surface any unexpected runtime error cleanly on mobile/iPad instead of failing silently to a black screen
window.addEventListener('error', (ev) => {
  const statusEl = document.getElementById('sensor-status');
  if (statusEl) statusEl.textContent = `Runtime error: ${ev.message}`;
});

// --- Core Renderer & Scene ---
const canvas = document.getElementById('game-canvas') as HTMLCanvasElement;
const renderer = new THREE.WebGLRenderer({
  canvas,
  antialias: true,
  powerPreference: 'high-performance',
});
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.14;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;

const scene = new THREE.Scene();

const hemiLight = new THREE.HemisphereLight(0xe4f2ff, 0x3b523b, 1.05);
scene.add(hemiLight);

// Car-following directional sun casting crisp soft F1 ground shadows!
const sunLight = new THREE.DirectionalLight(0xfff5e0, 2.35);
sunLight.position.set(18, 28, 12);
sunLight.castShadow = true;
sunLight.shadow.mapSize.width = 1024;
sunLight.shadow.mapSize.height = 1024;
sunLight.shadow.camera.near = 2;
sunLight.shadow.camera.far = 75;
sunLight.shadow.camera.left = -9;
sunLight.shadow.camera.right = 9;
sunLight.shadow.camera.top = 9;
sunLight.shadow.camera.bottom = -9;
sunLight.shadow.bias = -0.0005;
scene.add(sunLight);
scene.add(sunLight.target);

// Day / Sunset / Night sky dome, fog, IBL environment & car-following sun
const atmosphere = new AtmosphereManager(scene, renderer, hemiLight, sunLight);

// --- Circuit & Simulation Modules ---
const TRACK_STORAGE_KEY = 'f1gyro.track.v1';

function isTrackId(v: string | null | undefined): v is TrackId {
  return typeof v === 'string' && Object.hasOwn(TRACK_DEFINITIONS, v);
}

function loadSavedTrack(): TrackId {
  try {
    const saved = localStorage.getItem(TRACK_STORAGE_KEY);
    if (isTrackId(saved)) return saved;
  } catch {
    // Storage blocked: start on the default circuit
  }
  return 'monza';
}

let activeTrackId: TrackId = loadSavedTrack();
let circuit = new Circuit(activeTrackId);
let builtTrack: BuiltTrackScene = buildCircuitScene(circuit);
scene.add(builtTrack.group);

const physics = new F1Physics(circuit);
const cockpit = new F1Cockpit();
scene.add(cockpit.root);
scene.add(cockpit.smokeGroup);

const vfx = new VFXManager();
scene.add(vfx.group);

const rain = new RainManager();
scene.add(rain.group);

const ghost = new GhostCar();
scene.add(ghost.mesh);
ghost.loadForTrack(activeTrackId);

const aiCars = new AICarManager(circuit);
scene.add(aiCars.group);

const gyro = new GyroController();
const gamepad = new GamepadController();
const audio = new F1Audio();

const telemetryTracker = new TelemetryTracker();
telemetryTracker.resetForTrack(activeTrackId);

// Camera Rig: CameraDirector owns the pose (T-Cam / Cockpit / Nose / Chase), FOV, shake & horizon lock
const camera = new THREE.PerspectiveCamera(56, window.innerWidth / window.innerHeight, 0.16, 2600);
const cameraRig = new THREE.Group();
cameraRig.add(camera);
cockpit.root.add(cameraRig);
const cameraDirector = new CameraDirector(camera, cameraRig);
const replay = new ReplaySystem();

let lastProcessedImpactId = 0;

// --- DOM Elements ---
const landscapeStage = document.getElementById('landscape-stage')!;
const visor = new VisorOverlay(landscapeStage);
const elReplayBar = document.getElementById('replay-bar')!;
const btnReplayPause = document.getElementById('btn-replay-pause')!;
const btnReplaySpeed = document.getElementById('btn-replay-speed')!;
const btnReplayExit = document.getElementById('btn-replay-exit')!;
const elBarReplay = document.getElementById('bar-replay') as HTMLDivElement;
const startOverlay = document.getElementById('start-overlay')!;
const hudRoot = document.getElementById('hud-root')!;
const touchPedalsEl = document.getElementById('touch-pedals')!;
const btnPedalBrake = document.getElementById('btn-pedal-brake')!;
const btnPedalGas = document.getElementById('btn-pedal-gas')!;
const padBrakeFill = document.getElementById('pad-brake-fill') as HTMLDivElement;
const padGasFill = document.getElementById('pad-gas-fill') as HTMLDivElement;
const sensorStatus = document.getElementById('sensor-status')!;
const hudToast = document.getElementById('hud-toast')!;
const settingsDrawer = document.getElementById('settings-drawer')!;

const elTrackName = document.getElementById('hud-track-name')!;
const elCorner = document.getElementById('hud-corner')!;
const elLap = document.getElementById('hud-lap')!;
const elLapTime = document.getElementById('hud-laptime')!;
const elBestWrap = document.getElementById('hud-best-wrap')!;
const elBest = document.getElementById('hud-best')!;
const elStatusPill = document.getElementById('hud-status-pill')!;
const elDelta = document.getElementById('hud-delta')!;
const elErsPill = document.getElementById('hud-ers')!;
const elBarErs = document.getElementById('bar-ers') as HTMLDivElement;
const elStartLights = document.getElementById('start-lights')!;
const startLightLeds = Array.from(elStartLights.querySelectorAll<HTMLElement>('.sl-led'));
const elMinimap = document.getElementById('hud-minimap') as HTMLCanvasElement;
const minimap = new TrackMinimap(elMinimap);
minimap.setCircuit(circuit);
const elTowPill = document.getElementById('hud-tow')!;
const elBarTow = document.getElementById('bar-tow') as HTMLDivElement;
const elSectorPill = document.getElementById('hud-sector-pill')!;
const elSectorName = document.getElementById('hud-sector-name')!;
const elSectorTime = document.getElementById('hud-sector-time')!;
const elSectorDelta = document.getElementById('hud-sector-delta')!;
const elLapHistory = document.getElementById('lap-history')!;
const elSpeedTrap = document.getElementById('val-speed-trap')!;
const elBestSectors = document.getElementById('val-best-sectors')!;
const elSpeed = document.getElementById('hud-speed')!;
const elGear = document.getElementById('hud-gear')!;
const elBarRpm = document.getElementById('bar-rpm') as HTMLDivElement;
const elBarBrake = document.getElementById('bar-brake') as HTMLDivElement;
const elBarThrottle = document.getElementById('bar-throttle') as HTMLDivElement;
const btnCam = document.getElementById('btn-cam')!;
const elDamageBadge = document.getElementById('hud-damage-badge')!;
const elTerminalPill = document.getElementById('hud-terminal-pill')!;
const damageZoneEls = Array.from(elDamageBadge.querySelectorAll<SVGElement>('[data-dmg]'));
const damageZoneCls = damageZoneEls.map(() => '');

const paddleLeft = document.getElementById('paddle-left')!;
const paddleRight = document.getElementById('paddle-right')!;
const paddleFlashL = document.getElementById('paddle-flash-l')!;
const paddleFlashR = document.getElementById('paddle-flash-r')!;

let toastTimeout: number | undefined;
function showToast(msg: string): void {
  hudToast.textContent = msg;
  hudToast.classList.add('visible');
  if (toastTimeout) window.clearTimeout(toastTimeout);
  toastTimeout = window.setTimeout(() => hudToast.classList.remove('visible'), 1900);
}

/** Highlights the buttons whose `data-*` value matches, across both the Launch sheet and the Pit Wall. */
function setActiveButton(key: 'camMode' | 'track' | 'weather' | 'livery' | 'aero', value: string): void {
  const attr = key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
  document.querySelectorAll<HTMLButtonElement>(`button[data-${attr}]`).forEach((b) => {
    b.classList.toggle('active', b.dataset[key] === value);
  });
}

// --- Pedal Modes (Brake-Tilt [Relaxed=Gas] | 2-Way Tilt | Analog Thumb Sliders) ---
let pedalMode: PedalMode = 'brake-tilt';
let launchRampTimer = 0;
const brakePointerLevels = new Map<number, number>();
const gasPointerLevels = new Map<number, number>();
let touchBrakeSmoothed = 0;
let touchGasSmoothed = 0;

function syncTouchPedalVisibility(): void {
  const showSliders = running && pedalMode === 'sliders';
  touchPedalsEl.classList.toggle('hidden', !showSliders);
  hudRoot.classList.toggle('thumb-mode', showSliders);
  btnPedalGas.classList.remove('hidden');
}

function setPedalMode(mode: PedalMode): void {
  pedalMode = mode;
  gyro.settings.tiltStyle = mode === 'two-way' ? 'two-way' : 'brake-tilt';
  document.querySelectorAll<HTMLButtonElement>('[data-pedal-mode]').forEach((b) => {
    b.classList.toggle('active', b.dataset.pedalMode === mode);
  });
  syncTouchPedalVisibility();
  if (running) {
    showToast(
      mode === 'brake-tilt'
        ? 'RELAXED = FULL GAS · TILT BACK = FEATHER → BRAKE'
        : mode === 'two-way'
          ? '2-WAY TILT: FORWARD = GAS · BACK = BRAKE'
          : 'THUMB SLIDERS: SLIDE UP/DOWN FOR ANALOG GAS & BRAKE'
    );
  }
}

document.querySelectorAll<HTMLButtonElement>('[data-pedal-mode]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const mode = btn.dataset.pedalMode as PedalMode;
    if (mode === 'brake-tilt' || mode === 'two-way' || mode === 'sliders') setPedalMode(mode);
  });
});

function computePadAnalogLevel(el: HTMLElement, e: PointerEvent): number {
  const rect = el.getBoundingClientRect();
  let frac = 1.0;
  if (appliedHudAngle === 90 && rect.width > 1) {
    frac = (e.clientX - rect.left) / rect.width;
  } else if (appliedHudAngle === -90 && rect.width > 1) {
    frac = (rect.right - e.clientX) / rect.width;
  } else if (rect.height > 1) {
    frac = (rect.bottom - e.clientY) / rect.height;
  }
  // Upper 30% of pad = clean 100% full press; sliding down smoothly modulates 20% -> 100%!
  const clamped = Math.max(0, Math.min(1, frac));
  return Math.max(0.2, Math.min(1.0, 0.2 + (clamped / 0.72) * 0.8));
}

function bindPedalSlider(el: HTMLElement, mapRef: Map<number, number>): void {
  const down = (e: PointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
    audio.ensureResumed();
    mapRef.set(e.pointerId, computePadAnalogLevel(el, e));
    el.classList.add('pressed');
    try {
      el.setPointerCapture(e.pointerId);
    } catch {
      // Ignore on browsers without capture
    }
  };
  const move = (e: PointerEvent) => {
    if (!mapRef.has(e.pointerId)) return;
    e.preventDefault();
    mapRef.set(e.pointerId, computePadAnalogLevel(el, e));
  };
  const up = (e: PointerEvent) => {
    mapRef.delete(e.pointerId);
    if (mapRef.size === 0) el.classList.remove('pressed');
  };
  el.addEventListener('pointerdown', down);
  el.addEventListener('pointermove', move);
  el.addEventListener('pointerup', up);
  el.addEventListener('pointercancel', up);
  el.addEventListener('lostpointercapture', up);
}

bindPedalSlider(btnPedalBrake, brakePointerLevels);
bindPedalSlider(btnPedalGas, gasPointerLevels);

// Re-resume iOS AudioContext on any tap during play
window.addEventListener(
  'pointerdown',
  () => {
    if (running) audio.ensureResumed();
  },
  { passive: true }
);

// --- Always-Landscape Stage & Camera Projection ---
let appliedHudAngle = 999;
let appliedW = 0;
let appliedH = 0;
function applyLandscapeLayout(angleDeg: number): void {
  const w = window.innerWidth;
  const h = window.innerHeight;
  if (angleDeg === appliedHudAngle && w === appliedW && h === appliedH) return;

  appliedHudAngle = angleDeg;
  appliedW = w;
  appliedH = h;
  const isRotated90 = Math.abs(angleDeg) === 90;
  landscapeStage.style.width = isRotated90 ? `${h}px` : `${w}px`;
  landscapeStage.style.height = isRotated90 ? `${w}px` : `${h}px`;
  landscapeStage.style.transform = `translate(-50%, -50%) rotate(${angleDeg}deg)`;
}

function updateCameraProjection(): void {
  const w = window.innerWidth;
  const h = window.innerHeight;
  renderer.setSize(w, h, false);
  const aspect = w / Math.max(1, h);
  camera.aspect = aspect;
  let baseFov: number;

  if (aspect >= 1) {
    // Native landscape (iPad 4:3, iPhone unlocked, Desktop)
    const targetHFovRad = (88 * Math.PI) / 180;
    const vFovFromH = 2 * Math.atan(Math.tan(targetHFovRad * 0.5) / aspect);
    baseFov = Math.max(54, Math.min(68, (vFovFromH * 180) / Math.PI));
  } else {
    // Portrait-locked phone held sideways
    const targetShortFovRad = (55 * Math.PI) / 180;
    const vFovRad = 2 * Math.atan(Math.tan(targetShortFovRad * 0.5) / aspect);
    baseFov = (vFovRad * 180) / Math.PI;
  }
  cameraDirector.setBaseFov(baseFov);
  camera.updateProjectionMatrix(); // aspect may have changed even when the FOV did not

  applyLandscapeLayout(gyro.getForcedLandscapeHudAngleDeg());
}

const CAMERA_LABELS: Record<ExtendedCameraMode, string> = {
  tcam: 'T-CAM',
  cockpit: 'COCKPIT',
  nose: 'NOSE',
  chase: 'CHASE',
};

/** Syncs cockpit visibility (center Halo / driver) and every picker to the director's current mode. */
function onCameraModeChanged(): void {
  const mode = cameraDirector.mode;
  cockpit.setCameraMode(cameraDirector.getCockpitVisibilityMode());
  btnCam.title = `Camera: ${CAMERA_LABELS[mode]}`;
  setActiveButton('camMode', mode);
  if (running) showToast(CAMERA_LABELS[mode]);
}

function cycleCamera(): void {
  cameraDirector.cycleMode();
  onCameraModeChanged();
}

document.querySelectorAll<HTMLButtonElement>('[data-cam-mode]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const mode = btn.dataset.camMode;
    if (!mode || !(mode in CAMERA_LABELS)) return;
    cameraDirector.setMode(mode as ExtendedCameraMode);
    onCameraModeChanged();
  });
});

btnCam.addEventListener('click', cycleCamera);

updateCameraProjection();
window.addEventListener('resize', updateCameraProjection);
window.addEventListener('orientationchange', () => setTimeout(updateCameraProjection, 80));

// --- Lap Timing & Track Switching ---
let lapNumber = 1;
let lapTimeSec = 0;
let bestLapSec: number | null = null;
let prevProgress = 0;
let passedHalfway = false;

function formatLapTime(sec: number): string {
  const mins = Math.floor(sec / 60);
  const rem = sec - mins * 60;
  const whole = Math.floor(rem);
  const hundredths = Math.floor((rem - whole) * 100);
  return `${mins}:${String(whole).padStart(2, '0')}.${String(hundredths).padStart(2, '0')}`;
}

/** Frees geometry, materials and canvas textures so hopping between circuits never leaks GPU memory. */
function disposeTrackScene(group: THREE.Group): void {
  group.traverse((obj) => {
    const { geometry, material } = obj as Partial<THREE.Mesh>;
    if (obj instanceof THREE.InstancedMesh) obj.dispose();
    geometry?.dispose();
    if (!material) return;
    for (const mat of Array.isArray(material) ? material : [material]) {
      for (const value of Object.values(mat)) {
        if (value instanceof THREE.Texture) value.dispose();
      }
      mat.dispose();
    }
  });
}

function switchTrack(trackId: TrackId): void {
  if (trackId === activeTrackId) return;
  activeTrackId = trackId;
  try {
    localStorage.setItem(TRACK_STORAGE_KEY, trackId);
  } catch {
    // Private mode: the choice just lasts for this session
  }

  scene.remove(builtTrack.group);
  disposeTrackScene(builtTrack.group);

  circuit = new Circuit(trackId);
  builtTrack = buildCircuitScene(circuit);
  builtTrack.racingLineMesh.visible = setRacingLine.checked;
  scene.add(builtTrack.group);
  physics.setCircuit(circuit);
  aiCars.setCircuit(circuit);
  minimap.setCircuit(circuit);
  ghost.loadForTrack(trackId);
  vfx.clearSkids();
  telemetryTracker.resetForTrack(trackId);
  renderLapHistory();
  hideSectorSplit();
  applyWetTarmac();

  physicsAccum = 0;
  inTunnel = false;
  lapNumber = 1;
  lapTimeSec = 0;
  bestLapSec = null;
  passedHalfway = false;
  prevProgress = 0;
  elBestWrap.classList.add('hidden');
  elTrackName.textContent = circuit.def.name;

  setActiveButton('track', trackId);
  showToast(`LOADED ${circuit.def.name} (${circuit.def.country})`.toUpperCase());
}

document.querySelectorAll<HTMLButtonElement>('.track-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    const id = btn.dataset.track;
    if (isTrackId(id)) switchTrack(id);
  });
});
setActiveButton('track', activeTrackId);

// --- Wet Weather (physics grip + rain/spray VFX + overcast light + glossy tarmac) ---
const WET_SKY_TINT = 0xa08c7c; // warm multiply greys out the blue sky
let inTunnel = false;

/** The road ribbon is the only roughness-mapped surface TrackBuilder creates. */
function applyWetTarmac(): void {
  const wet = physics.settings.weather === 'wet';
  builtTrack.group.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    const mat: unknown = obj.material;
    if (!(mat instanceof THREE.MeshStandardMaterial) || !mat.roughnessMap) return;
    mat.roughness = wet ? 0.34 : 0.72;
    mat.metalness = wet ? 0.18 : 0.08;
    mat.color.set(wet ? 0x8c8a88 : 0xffffff);
  });
}

/** Re-applies the time-of-day preset, then layers overcast light and thicker haze on top when wet. */
function applyAtmosphere(mode: TimeOfDay): void {
  atmosphere.setTimeOfDay(mode);
  const wet = physics.settings.weather === 'wet';
  scene.environmentIntensity = wet ? 0.45 : 1; // reflections use the untinted clear sky, so dim them
  if (!wet) return;
  (atmosphere.skyDome.material as THREE.MeshBasicMaterial).color.set(WET_SKY_TINT);
  sunLight.intensity *= 0.4;
  hemiLight.intensity *= 0.85;
  if (scene.fog instanceof THREE.FogExp2) {
    scene.fog.density *= 1.7;
    scene.fog.color.multiplyScalar(0.72);
  }
}

/** No rain falls under the Monaco tunnel roof. */
function syncRain(): void {
  const on = physics.settings.weather === 'wet' && !inTunnel;
  if (rain.enabled !== on) rain.setEnabled(on);
}

function setWeather(mode: WeatherMode): void {
  if (mode === physics.settings.weather) return;
  physics.settings.weather = mode;
  // F1Cockpit (green Inter sidewalls) and F1Audio (spray hiss) read it from telemetry; publish now, even if paused
  physics.telemetry.weather = mode;
  applyAtmosphere(atmosphere.currentMode);
  applyWetTarmac();
  syncRain();
  setActiveButton('weather', mode);
  if (running) showToast(mode === 'wet' ? 'WET TRACK · INTERMEDIATES FITTED' : 'DRY TRACK · SLICKS FITTED');
}

document.querySelectorAll<HTMLButtonElement>('button[data-weather]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const mode = btn.dataset.weather;
    if (mode === 'dry' || mode === 'wet') setWeather(mode);
  });
});

// --- Team Livery (persisted) ---
const LIVERY_STORAGE_KEY = 'f1gyro.livery.v1';

function isLivery(v: unknown): v is TeamLivery {
  return v === 'scuderia' || v === 'papaya' || v === 'silver' || v === 'bull';
}

function setLivery(livery: TeamLivery): void {
  cockpit.setLivery(livery);
  setActiveButton('livery', livery);
  try {
    localStorage.setItem(LIVERY_STORAGE_KEY, livery);
  } catch {
    // Private mode: the choice just lasts for this session
  }
}

document.querySelectorAll<HTMLButtonElement>('button[data-livery]').forEach((btn) => {
  btn.addEventListener('click', () => {
    if (isLivery(btn.dataset.livery)) setLivery(btn.dataset.livery);
  });
});

try {
  const saved = localStorage.getItem(LIVERY_STORAGE_KEY);
  if (isLivery(saved)) setLivery(saved);
} catch {
  // Storage blocked: keep the default livery
}

// --- Car Setup: Aero / Brake Bias / Diff Lock (persisted, applied live) ---
const SETUP_STORAGE_KEY = 'f1gyro.setup.v1';
const AERO_TOASTS: Record<AeroBalance, string> = {
  low: 'AERO LOW · LESS DRAG, LESS GRIP',
  balanced: 'AERO BALANCED',
  high: 'AERO HIGH · MORE GRIP, MORE DRAG',
};
const rngBrakeBias = document.getElementById('rng-brake-bias') as HTMLInputElement;
const rngDiffLock = document.getElementById('rng-diff-lock') as HTMLInputElement;
const valBrakeBias = document.getElementById('val-brake-bias')!;
const valDiffLock = document.getElementById('val-diff-lock')!;

function syncSetupControls(): void {
  const { aeroBalance, brakeBias, diffLock } = physics.setup;
  setActiveButton('aero', aeroBalance);
  rngBrakeBias.value = String(brakeBias);
  rngDiffLock.value = String(diffLock);
  valBrakeBias.textContent = `${brakeBias}%`;
  valDiffLock.textContent = `${diffLock}%`;
}

function updateSetup(patch: Parameters<F1Physics['applySetup']>[0]): void {
  physics.applySetup(patch);
  syncSetupControls();
  try {
    localStorage.setItem(SETUP_STORAGE_KEY, JSON.stringify(physics.setup));
  } catch {
    // Private mode: the setup just lasts for this session
  }
}

document.querySelectorAll<HTMLButtonElement>('button[data-aero]').forEach((btn) => {
  btn.addEventListener('click', () => {
    updateSetup({ aeroBalance: btn.dataset.aero });
    if (running) showToast(AERO_TOASTS[physics.setup.aeroBalance]);
  });
});
rngBrakeBias.addEventListener('input', () => updateSetup({ brakeBias: rngBrakeBias.valueAsNumber }));
rngDiffLock.addEventListener('input', () => updateSetup({ diffLock: rngDiffLock.valueAsNumber }));

try {
  const saved: unknown = JSON.parse(localStorage.getItem(SETUP_STORAGE_KEY) ?? 'null');
  if (saved && typeof saved === 'object') physics.applySetup(saved);
} catch {
  // Storage blocked or corrupt: keep the default setup
}
syncSetupControls();

// --- Broadcast Sector Splits & Pit Wall Lap History ---
let sectorPillTimeout: number | undefined;

function hideSectorSplit(): void {
  window.clearTimeout(sectorPillTimeout);
  elSectorPill.classList.remove('visible');
}

function showSectorSplit(sector: 1 | 2 | 3, timeSec: number, status: SectorStatus, deltaSec: number | null): void {
  elSectorName.textContent = `S${sector}`;
  elSectorTime.textContent = telemetryTracker.formatTime(timeSec);
  elSectorDelta.textContent = deltaSec === null ? '' : `${deltaSec < 0 ? '-' : '+'}${Math.abs(deltaSec).toFixed(3)}`;
  elSectorPill.className = `sector-pill visible ${status}`;
  window.clearTimeout(sectorPillTimeout);
  sectorPillTimeout = window.setTimeout(hideSectorSplit, 2500);
}

/** TelemetryTracker reports S1/S2 as events; S3 closes inside completeLap(), so its split is judged here. */
function completeTrackedLap(lap: number, lapSec: number): void {
  const prevBest = telemetryTracker.bestSectors[2];
  const prevLapS3 = telemetryTracker.laps.at(-1)?.sectors[2] ?? 0;
  const s3 = telemetryTracker.completeLap(lap, lapSec, activeTrackId).sectors[2];
  if (s3 > 0) {
    const status: SectorStatus =
      telemetryTracker.bestSectors[2] !== prevBest ? 'purple' : prevLapS3 > 0 && s3 < prevLapS3 ? 'green' : 'yellow';
    showSectorSplit(3, s3, status, prevBest === null ? null : s3 - prevBest);
  }
  renderLapHistory();
}

function renderLapHistory(): void {
  const { laps, bestSectors, bestSpeedTrapKmh } = telemetryTracker;
  const fmt = (sec: number | null): string => (sec ? telemetryTracker.formatTime(sec) : '--.---');
  elSpeedTrap.textContent = bestSpeedTrapKmh > 0 ? `${Math.round(bestSpeedTrapKmh)} KM/H` : '---';
  elBestSectors.textContent = bestSectors.map(fmt).join(' · ');

  if (laps.length === 0) {
    elLapHistory.textContent = 'No laps completed yet';
    elLapHistory.classList.add('empty');
    return;
  }
  elLapHistory.classList.remove('empty');
  const fastest = Math.min(...laps.filter((l) => l.valid).map((l) => l.totalSec));
  const row = (cells: string[], cls: string): HTMLElement => {
    const el = document.createElement('div');
    el.className = `lap-row ${cls}`;
    for (const text of cells) el.appendChild(document.createElement('span')).textContent = text;
    return el;
  };
  elLapHistory.replaceChildren(
    row(['LAP', 'S1', 'S2', 'S3', 'TIME', 'TOP'], 'head'),
    ...[...laps]
      .reverse()
      .map((l) =>
        row(
          [`L${l.lapNumber}`, ...l.sectors.map(fmt), fmt(l.totalSec), `${Math.round(l.topSpeedKmh)}`],
          !l.valid ? 'invalid' : l.totalSec === fastest ? 'best' : ''
        )
      )
  );
}

// --- Fullscreen & Immersive Toggle ---
let immersiveMode = false;
async function toggleFullscreen(): Promise<void> {
  const doc = document as Document & {
    webkitFullscreenElement?: Element;
    webkitExitFullscreen?: () => Promise<void>;
  };
  const el = document.documentElement as HTMLElement & {
    webkitRequestFullscreen?: () => Promise<void>;
  };

  const isNativeFull = Boolean(doc.fullscreenElement || doc.webkitFullscreenElement);
  let nativeWorked = false;

  try {
    if (isNativeFull) {
      if (doc.exitFullscreen) await doc.exitFullscreen();
      else if (doc.webkitExitFullscreen) await doc.webkitExitFullscreen();
      nativeWorked = true;
      immersiveMode = false;
    } else if (el.requestFullscreen) {
      await el.requestFullscreen();
      nativeWorked = true;
      immersiveMode = true;
    } else if (el.webkitRequestFullscreen) {
      await el.webkitRequestFullscreen();
      nativeWorked = true;
      immersiveMode = true;
    }
  } catch {
    nativeWorked = false;
  }

  if (!nativeWorked) {
    immersiveMode = !immersiveMode;
    if (running) {
      showToast(
        immersiveMode
          ? 'CLEAN VIEW · Share → Add to Home Screen for edge-to-edge'
          : 'HUD RESTORED'
      );
    } else {
      sensorStatus.textContent = 'iPhone Safari: tap Share → Add to Home Screen for edge-to-edge';
    }
  }

  hudRoot.classList.toggle('immersive', immersiveMode);
  document.getElementById('btn-fullscreen')!.title = immersiveMode ? 'Exit Clean View' : 'Clean / Fullscreen';
}

function flipLandscape(): void {
  const next = gyro.toggleLandscapeSide();
  applyLandscapeLayout(gyro.getForcedLandscapeHudAngleDeg());
  if (running) {
    showToast(`LANDSCAPE FLIPPED (${next === 'left' ? 'NOTCH LEFT' : 'NOTCH RIGHT'})`);
  } else {
    sensorStatus.textContent = `Landscape orientation: ${next === 'left' ? 'Notch Left' : 'Notch Right'}`;
  }
}

// --- Shift Paddles ---
function flashPaddle(el: HTMLElement): void {
  el.classList.add('active');
  window.setTimeout(() => el.classList.remove('active'), 140);
}

function triggerShiftDown(): void {
  if (!running) return;
  physics.shiftDown();
  flashPaddle(paddleFlashL);
}

function triggerShiftUp(): void {
  if (!running) return;
  physics.shiftUp();
  flashPaddle(paddleFlashR);
}

paddleLeft.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  audio.ensureResumed();
  triggerShiftDown();
});
paddleRight.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  audio.ensureResumed();
  triggerShiftUp();
});

elStatusPill.addEventListener('pointerdown', (e) => {
  e.stopPropagation();
  physics.toggleDrs();
});

function toggleErs(): void {
  if (!running) return;
  physics.toggleErsOvertake();
  if (!physics.telemetry.ers.overtakeActive && physics.telemetry.ers.battery <= 0.02) showToast('ERS BATTERY DEPLETED');
}

elErsPill.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  e.stopPropagation();
  toggleErs();
});

window.addEventListener('keydown', (e) => {
  if (e.code === 'KeyX' && !e.repeat) toggleErs();
});

function isDriving(): boolean {
  return running && settingsDrawer.classList.contains('drawer-hidden');
}

gyro.onShiftUp = triggerShiftUp;
gyro.onShiftDown = triggerShiftDown;
gyro.onDrsToggle = () => physics.toggleDrs();
gyro.onResetCar = () => {
  physics.resetToNearestTrack();
  showToast('RESET ON TRACK');
};

// --- Bluetooth Gamepad (buttons only act while driving; sticks & triggers are blended in animate()) ---
const whenDriving = (fn: () => void) => () => {
  if (isDriving()) fn();
};
gamepad.onShiftUp = whenDriving(triggerShiftUp);
gamepad.onShiftDown = whenDriving(triggerShiftDown);
gamepad.onDrsToggle = whenDriving(() => physics.toggleDrs());
gamepad.onErsToggle = whenDriving(toggleErs);
gamepad.onCameraToggle = whenDriving(cycleCamera);
gamepad.onResetCar = whenDriving(() => gyro.onResetCar?.());

interface DriveInput {
  steer: number;
  throttle: number;
  brake: number;
}

/** Deliberate change on gyro / touch / keys that takes the car back from an idle pad. */
const PAD_HANDOVER_DELTA = 0.15;
let padConnected = false;
let padInControl = false;
let padBlend = 0;
const manualRef: DriveInput = { steer: 0, throttle: 0, brake: 0 };

/**
 * Cross-fades between the pad and gyro / touch / keys. Control stays with the pad once it is used, even while
 * it is idle: in BRAKE TILT a resting phone means full throttle, so an idle timeout would launch a coasting car.
 */
function blendGamepad(manual: DriveInput, pad: GamepadInput, dt: number): DriveInput {
  if (pad.connected !== padConnected) {
    padConnected = pad.connected;
    const msg = padConnected ? 'GAMEPAD CONNECTED' : 'GAMEPAD DISCONNECTED';
    if (running) showToast(msg);
    else sensorStatus.textContent = msg;
  }

  if (pad.active) {
    padInControl = true;
    Object.assign(manualRef, manual);
  } else if (
    !pad.connected ||
    Math.abs(manual.steer - manualRef.steer) > PAD_HANDOVER_DELTA ||
    Math.abs(manual.throttle - manualRef.throttle) > PAD_HANDOVER_DELTA ||
    Math.abs(manual.brake - manualRef.brake) > PAD_HANDOVER_DELTA
  ) {
    padInControl = false;
  }

  padBlend = THREE.MathUtils.damp(padBlend, padInControl ? 1 : 0, 18, dt);
  const { lerp } = THREE.MathUtils;
  return {
    steer: lerp(manual.steer, pad.steer, padBlend),
    throttle: lerp(manual.throttle, pad.throttle, padBlend),
    brake: lerp(manual.brake, pad.brake, padBlend),
  };
}

let crashRumbleUntil = 0;

function rumbleCrash(severity: number): void {
  if (!padInControl) return;
  const durationMs = 180 + 320 * severity;
  crashRumbleUntil = performance.now() + durationMs;
  gamepad.rumble(0.4 + 0.6 * severity, 0.5 + 0.5 * severity, durationMs);
}

/** Continuous kerb buzz (light motor) and lockup judder (heavy motor); a crash jolt always plays out first. */
function updateRoadRumble(): void {
  if (!padInControl || performance.now() < crashRumbleUntil) return;
  const t = physics.telemetry;
  const kerb = t.onKerb && t.speedMs > 5 ? Math.min(1, 0.3 + t.speedMs / 110) : 0;
  const lockup = t.frontLockup > 0.28 && t.speedMs > 3 ? t.frontLockup : 0;
  gamepad.rumble(Math.max(kerb * 0.7, lockup * 0.3), Math.max(kerb * 0.25, lockup * 0.75), 130);
}

// --- Assists & Tuning Controls ---
const rngLock = document.getElementById('rng-lock') as HTMLInputElement;
const rngPitch = document.getElementById('rng-pitch') as HTMLInputElement;
const valLock = document.getElementById('val-lock')!;
const valPitch = document.getElementById('val-pitch')!;

const setSteerAssist = document.getElementById('set-steer-assist') as HTMLInputElement;
const setRacingLine = document.getElementById('set-racing-line') as HTMLInputElement;
const setAbs = document.getElementById('set-abs') as HTMLInputElement;
const setAutoShift = document.getElementById('set-auto-shift') as HTMLInputElement;
const setHorizonLock = document.getElementById('set-horizon-lock') as HTMLInputElement;
const setInvertPedals = document.getElementById('set-invert-pedals') as HTMLInputElement;
const setHalo = document.getElementById('set-halo') as HTMLInputElement;
const setAudio = document.getElementById('set-audio') as HTMLInputElement;
const setGhost = document.getElementById('set-ghost') as HTMLInputElement;
const setMinimap = document.getElementById('set-minimap') as HTMLInputElement;
const setAi = document.getElementById('set-ai') as HTMLInputElement;

function syncSegButtons(): void {
  document.querySelectorAll<HTMLButtonElement>('[data-brake-assist]').forEach((b) => {
    b.classList.toggle('active', b.dataset.brakeAssist === physics.settings.brakingAssist);
  });
  document.querySelectorAll<HTMLButtonElement>('[data-tc]').forEach((b) => {
    b.classList.toggle('active', b.dataset.tc === physics.settings.tractionControl);
  });
  document.querySelectorAll<HTMLButtonElement>('[data-damage-mode]').forEach((b) => {
    b.classList.toggle('active', b.dataset.damageMode === physics.settings.damageMode);
  });
  document.querySelectorAll<HTMLButtonElement>('[data-tire]').forEach((b) => {
    b.classList.toggle('active', b.dataset.tire === physics.settings.tireCompound);
  });
  document.querySelectorAll<HTMLButtonElement>('[data-tod]').forEach((b) => {
    b.classList.toggle('active', b.dataset.tod === atmosphere.currentMode);
  });
}

function syncSettingsFromDrawer(): void {
  gyro.settings.maxLockDeg = Number(rngLock.value);
  gyro.settings.pedalPitchRangeDeg = Number(rngPitch.value);
  gyro.settings.horizonLock = setHorizonLock.checked;
  gyro.settings.invertPedals = setInvertPedals.checked;

  physics.settings.steeringAssist = setSteerAssist.checked;
  physics.settings.abs = setAbs.checked;
  physics.settings.autoShift = setAutoShift.checked;

  builtTrack.racingLineMesh.visible = setRacingLine.checked;
  cockpit.setHaloVisible(setHalo.checked);
  audio.setEnabled(setAudio.checked);
  ghost.enabled = setGhost.checked;
  aiCars.enabled = setAi.checked;
  elMinimap.classList.toggle('hidden', !setMinimap.checked);

  valLock.textContent = `${rngLock.value}° → 180°`;
  valPitch.textContent = `${rngPitch.value}°`;
  syncSegButtons();
}

function applyAssistPreset(preset: AssistPreset): void {
  document.querySelectorAll<HTMLButtonElement>('[data-assist-preset]').forEach((b) => {
    b.classList.toggle('active', b.dataset.assistPreset === preset);
  });

  if (preset === 'rookie') {
    physics.settings.brakingAssist = 'low';
    physics.settings.tractionControl = 'full';
    setSteerAssist.checked = true;
    setRacingLine.checked = true;
    setAbs.checked = true;
    setAutoShift.checked = true;
  } else if (preset === 'sport') {
    physics.settings.brakingAssist = 'off';
    physics.settings.tractionControl = 'med';
    setSteerAssist.checked = false;
    setRacingLine.checked = true;
    setAbs.checked = true;
    setAutoShift.checked = true;
  } else {
    physics.settings.brakingAssist = 'off';
    physics.settings.tractionControl = 'off';
    setSteerAssist.checked = false;
    setRacingLine.checked = false;
    setAbs.checked = false;
    setAutoShift.checked = false;
  }

  syncSettingsFromDrawer();
  if (running) {
    showToast(
      preset === 'rookie'
        ? 'ROOKIE ASSISTS: BRAKE LOW · STEER · TC FULL · ABS'
        : preset === 'sport'
          ? 'SPORT: TC MED · ABS · RACING LINE'
          : 'PURE SIM: ALL ASSISTS OFF'
    );
  }
}

document.querySelectorAll<HTMLButtonElement>('[data-assist-preset]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const p = btn.dataset.assistPreset as AssistPreset;
    if (p === 'rookie' || p === 'sport' || p === 'sim') applyAssistPreset(p);
  });
});

document.querySelectorAll<HTMLButtonElement>('[data-brake-assist]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const lvl = btn.dataset.brakeAssist as BrakingAssistLevel;
    if (lvl === 'off' || lvl === 'low' || lvl === 'high') {
      physics.settings.brakingAssist = lvl;
      syncSegButtons();
    }
  });
});

document.querySelectorAll<HTMLButtonElement>('[data-tc]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const lvl = btn.dataset.tc as TcLevel;
    if (lvl === 'off' || lvl === 'med' || lvl === 'full') {
      physics.settings.tractionControl = lvl;
      syncSegButtons();
    }
  });
});

document.querySelectorAll<HTMLButtonElement>('[data-damage-mode]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const mode = btn.dataset.damageMode as DamageMode;
    if (mode === 'off' || mode === 'reduced' || mode === 'sim') {
      physics.settings.damageMode = mode;
      syncSegButtons();
    }
  });
});

document.querySelectorAll<HTMLButtonElement>('[data-tire]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const c = btn.dataset.tire as TireCompound;
    if (c === 'soft' || c === 'medium' || c === 'hard') {
      physics.setTireCompound(c);
      syncSegButtons();
      if (running) showToast(`FRESH ${c.toUpperCase()} PIRELLIS FITTED`);
    }
  });
});

document.querySelectorAll<HTMLButtonElement>('[data-tod]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const m = btn.dataset.tod as TimeOfDay;
    if (m === 'day' || m === 'sunset' || m === 'night') {
      applyAtmosphere(m);
      syncSegButtons();
    }
  });
});

[
  rngLock,
  rngPitch,
  setSteerAssist,
  setRacingLine,
  setAbs,
  setAutoShift,
  setHorizonLock,
  setInvertPedals,
  setHalo,
  setAudio,
  setGhost,
  setMinimap,
  setAi,
].forEach(
  (el) => el.addEventListener('input', syncSettingsFromDrawer)
);

// --- F1 5-Red-Lights Start (one LED every 0.5s → LIGHTS OUT at 2.6s; tap pod to skip) ---
const START_LIGHT_STEP = 0.5;
const START_LIGHTS_OUT_AT = 2.6;
let startLightsActive = false;
let startLightsT = 0;
let startLightsLit = 0;
let startLightsHideTimeout: number | undefined;

function setStartLightsLit(n: number): void {
  startLightsLit = n;
  startLightLeds.forEach((led, i) => led.classList.toggle('on', i < n));
}

function beginStartLights(): void {
  startLightsActive = true;
  startLightsT = 0;
  setStartLightsLit(1);
  audio.playStartBeep(false);
  if (startLightsHideTimeout) window.clearTimeout(startLightsHideTimeout);
  elStartLights.classList.remove('hidden', 'go');
}

function lightsOut(): void {
  if (!startLightsActive) return;
  startLightsActive = false;
  setStartLightsLit(0);
  audio.playStartBeep(true);
  elStartLights.classList.add('go');
  startLightsHideTimeout = window.setTimeout(() => elStartLights.classList.add('hidden'), 650);
}

function updateStartLights(dt: number): void {
  if (!startLightsActive) return;
  startLightsT += dt;
  if (startLightsT >= START_LIGHTS_OUT_AT) {
    lightsOut();
    return;
  }
  const lit = Math.min(5, 1 + Math.floor(startLightsT / START_LIGHT_STEP));
  if (lit > startLightsLit) {
    setStartLightsLit(lit);
    audio.playStartBeep(false);
  }
}

elStartLights.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  e.stopPropagation();
  lightsOut();
});

function enterDrivingMode(): void {
  syncSettingsFromDrawer();
  elTrackName.textContent = circuit.def.name;
  startOverlay.classList.add('hidden');
  hudRoot.classList.remove('hud-hidden');
  running = true;
  launchRampTimer = 0.85;
  syncTouchPedalVisibility();
  beginStartLights();
}

// CRITICAL FOR iOS SAFARI AUDIO: Unlock AudioContext SYNCHRONOUSLY BEFORE any `await`!
document.getElementById('btn-start-gyro')!.addEventListener('click', async () => {
  audio.unlockAndStart();
  sensorStatus.textContent = 'Enabling motion sensors...';
  const result = await gyro.requestPermissionAndStart();
  if (!result.ok) {
    sensorStatus.textContent = result.message;
    return;
  }
  audio.ensureResumed();
  enterDrivingMode();
  showToast(
    pedalMode === 'brake-tilt'
      ? 'RELAXED = FULL GAS · TILT BACK = FEATHER → BRAKE'
      : pedalMode === 'two-way'
        ? '2-WAY TILT · FORWARD = GAS · BACK = BRAKE'
        : 'GYRO STEER (±45° → 180°) · ANALOG THUMB PEDALS'
  );
});

document.getElementById('btn-start-desktop')!.addEventListener('click', () => {
  audio.unlockAndStart();
  gyro.enableDesktopMode();
  enterDrivingMode();
  showToast('DESKTOP: A/D STEER · W/S PEDALS · Q/E SHIFT · F DRS');
});

document.getElementById('btn-start-flip')!.addEventListener('click', flipLandscape);
document.getElementById('btn-flip')!.addEventListener('click', flipLandscape);

document.getElementById('btn-start-full')!.addEventListener('click', () => void toggleFullscreen());
document.getElementById('btn-fullscreen')!.addEventListener('click', () => void toggleFullscreen());

document.getElementById('btn-recal')!.addEventListener('click', () => {
  audio.ensureResumed();
  gyro.calibrate();
  showToast('PEDAL NEUTRAL & LANDSCAPE ZEROED');
});

document.getElementById('btn-reset')!.addEventListener('click', () => {
  replay.clear();
  visor.reset();
  physics.resetToNearestTrack();
  showToast('RESET ON TRACK');
});

function syncReplayUi(): void {
  const active = replay.isActive();
  elReplayBar.classList.toggle('hidden', !active);
  hudRoot.classList.toggle('replay-active', active);
  btnReplayPause.textContent = replay.isPaused() ? 'PLAY' : 'PAUSE';
  btnReplaySpeed.textContent = `${replay.getSpeed().toFixed(2).replace(/\.00$/, '.0')}x`;
}

function startReplaySession(): void {
  if (!replay.startReplay()) {
    showToast('DRIVE A FEW SECONDS FIRST FOR REPLAY');
    return;
  }
  settingsDrawer.classList.add('drawer-hidden');
  visor.reset();
  syncReplayUi();
}

function exitReplaySession(): void {
  if (!replay.isActive()) return;
  replay.stopReplay();
  syncReplayUi();
}

document.getElementById('btn-replay')!.addEventListener('click', startReplaySession);
btnReplayPause.addEventListener('click', () => {
  replay.togglePause();
  syncReplayUi();
});
btnReplaySpeed.addEventListener('click', () => {
  replay.cycleSpeed();
  syncReplayUi();
});
btnReplayExit.addEventListener('click', exitReplaySession);
window.addEventListener('keydown', (e) => {
  if (e.code === 'KeyR' && running && !e.repeat) {
    if (replay.isActive()) exitReplaySession();
    else startReplaySession();
  }
});

elTerminalPill.addEventListener('click', (e) => {
  e.stopPropagation();
  physics.resetToNearestTrack();
  showToast('CAR REPAIRED · RESET ON TRACK');
});

document.getElementById('btn-settings')!.addEventListener('click', () => {
  renderLapHistory();
  settingsDrawer.classList.remove('drawer-hidden');
});

document.getElementById('btn-close-settings')!.addEventListener('click', () => {
  audio.ensureResumed();
  settingsDrawer.classList.add('drawer-hidden');
});

document.getElementById('btn-recal-drawer')!.addEventListener('click', () => {
  gyro.calibrate();
  settingsDrawer.classList.add('drawer-hidden');
  showToast('ZEROED TO LANDSCAPE');
});

// Initialize default Rookie assists cleanly
applyAssistPreset('rookie');
renderLapHistory();

// --- Crash Feedback (VFX burst, camera jolt, toast, damage badge) ---
const DETACH_TOASTS: Array<[string, string]> = [
  ['noseCone', 'NOSE DETACHED'],
  ['frontWingLeft', 'FRONT WING DAMAGED'],
  ['frontWingRight', 'FRONT WING DAMAGED'],
  ['rearWing', 'REAR WING DAMAGED'],
  ['floor', 'FLOOR DAMAGED'],
  ['sidepodLeft', 'SIDEPOD DAMAGED'],
  ['sidepodRight', 'SIDEPOD DAMAGED'],
  ['suspensionFL', 'SUSPENSION DAMAGED'],
  ['suspensionFR', 'SUSPENSION DAMAGED'],
  ['suspensionRL', 'SUSPENSION DAMAGED'],
  ['suspensionRR', 'SUSPENSION DAMAGED'],
];

function processImpact(d: CarDamageState, yaw: number, speedMs: number): void {
  const imp = d.lastImpact;
  if (!imp || imp.id === lastProcessedImpactId) return;
  lastProcessedImpactId = imp.id;

  vfx.triggerCrashBurst({
    worldX: imp.worldX,
    worldY: imp.worldY,
    worldZ: imp.worldZ,
    normalX: imp.normalX,
    normalZ: imp.normalZ,
    carVx: -Math.sin(yaw) * speedMs,
    carVz: -Math.cos(yaw) * speedMs,
    severity: imp.severity,
    detachedParts: imp.detachedParts,
  });

  cameraDirector.triggerImpactShake(imp.severity);
  visor.triggerImpact(imp.severity);
  rumbleCrash(imp.severity);

  const parts = imp.detachedParts;
  if (parts.length === 0) return;
  if (d.terminalCrash && parts.some((p) => p.startsWith('wheel'))) {
    showToast('TERMINAL CRASH · TAP RESET');
    return;
  }
  const hit = DETACH_TOASTS.find(([k]) => parts.includes(k));
  if (hit) showToast(hit[1]);
}

function updateDamageHud(d: CarDamageState): void {
  elDamageBadge.classList.toggle('visible', d.overall >= 0.05);
  elTerminalPill.classList.toggle('hidden', !d.terminalCrash);
  const vals = d as unknown as Record<string, number>;
  damageZoneEls.forEach((el, i) => {
    const key = el.dataset.dmg!;
    const v = key === 'floor' ? Math.max(d.floor, d.sidepodLeft, d.sidepodRight) : vals[key];
    const cls = v >= 0.65 ? 'dmg-crit' : v >= 0.2 ? 'dmg-warn' : '';
    if (cls === damageZoneCls[i]) return;
    if (damageZoneCls[i]) el.classList.remove(damageZoneCls[i]);
    if (cls) el.classList.add(cls);
    damageZoneCls[i] = cls;
  });
}

// --- Live PB Delta Badge (green = ahead, red = behind) ---
let lastDeltaText = '';
function updateDeltaBadge(deltaSec: number | null): void {
  const text = deltaSec === null ? '' : `${deltaSec <= 0 ? '-' : '+'}${Math.abs(deltaSec).toFixed(2)}s`;
  if (text === lastDeltaText) return;
  lastDeltaText = text;
  elDelta.textContent = text;
  elDelta.classList.toggle('hidden', deltaSec === null);
  elDelta.classList.toggle('ahead', deltaSec !== null && deltaSec <= 0);
  elDelta.classList.toggle('behind', deltaSec !== null && deltaSec > 0);
}

// --- AI Slipstream Tow & Car-to-Car Contact ---
const LIGHT_CONTACT_MS = 1;
let playerVx = 0;
let playerVz = 0;

/** World velocity over the last physics step (telemetry has no slide direction or reverse sign). */
function trackPlayerVelocity(prevX: number, prevZ: number, dt: number): void {
  const t = physics.telemetry;
  playerVx = (t.x - prevX) / dt;
  playerVz = (t.z - prevZ) / dt;
  if (Math.hypot(playerVx, playerVz) > t.speedMs + 3) {
    // Reset or barrier push-out moved the car: fall back to its heading
    playerVx = -Math.sin(t.yaw) * t.speedMs;
    playerVz = -Math.cos(t.yaw) * t.speedMs;
  }
}

function updateCarInteraction(): void {
  const t = physics.telemetry;
  const { slipstream, collision: c } = aiCars.queryPlayerInteraction(t.x, t.y, t.z, t.yaw, playerVx, playerVz);
  physics.setExternalSlipstream(slipstream);
  if (!c) return;

  const impactBefore = t.damage.lastImpact;
  physics.applyExternalCollision(
    c.pushX,
    c.pushZ,
    c.normalX,
    c.normalZ,
    c.relSpeedMs,
    c.hitWorldX,
    c.hitWorldY,
    c.hitWorldZ
  );
  // Real hits publish a damage impact, which drives sparks, shards, crash audio, shake and rumble through
  // processImpact() / F1Audio. Wheel-banging below that threshold still gets a light jolt.
  if (t.damage.lastImpact === impactBefore && c.relSpeedMs > LIGHT_CONTACT_MS) {
    cameraDirector.triggerImpactShake(0);
    if (performance.now() >= crashRumbleUntil) rumbleCrash(0); // never cut a bigger crash rumble short
  }
}

// --- TOW micro-indicator (hysteresis so it never flickers at the edge of the wake) ---
const TOW_MIN_KMH = 80; // sitting behind a rival on the grid is not a tow
let towVisible = false;
function updateTowPill(slipstream: number, speedKmh: number): void {
  towVisible = speedKmh > TOW_MIN_KMH && slipstream > (towVisible ? 0.05 : 0.14);
  elTowPill.classList.toggle('visible', towVisible);
  if (towVisible) elBarTow.style.width = `${Math.round(slipstream * 100)}%`;
}

// --- Main Loop (240 Hz Fixed Physics + Horizon-Locked Rendering) ---
let lastFrameTime = performance.now();
let physicsAccum = 0;
const PHYSICS_DT = 1 / 240;
let prevNearestRivalDist = Infinity;

const replaySample: ReplayFrame = {
  x: 0,
  y: 0,
  z: 0,
  heading: 0,
  pitch: 0,
  roll: 0,
  speed: 0,
  steerAngle: 0,
  rpm: 0,
  gear: 1,
  drsActive: false,
  ersActive: false,
  brakeLight: false,
};

const visorInput: VisorInput = {
  speedKmh: 0,
  latG: 0,
  brakeG: 0,
  isWet: false,
  cameraMode: 'tcam',
  drsActive: false,
  ersActive: false,
  kerbVibration: 0,
};

function animate(now: number): void {
  requestAnimationFrame(animate);

  const frameDt = Math.min(0.05, Math.max(0.001, (now - lastFrameTime) / 1000));
  lastFrameTime = now;

  // TV Broadcast Instant Replay Mode
  if (replay.isActive()) {
    const rf = replay.updatePlayback(frameDt, camera, circuit);
    if (!rf) {
      exitReplaySession();
    } else {
      cockpit.root.position.set(rf.x, rf.y, rf.z);
      cockpit.root.rotation.order = 'YXZ';
      cockpit.root.rotation.set(rf.pitch, rf.heading, rf.roll);
      atmosphere.followCar(rf.x, rf.y, rf.z);
      elBarReplay.style.width = `${(replay.getProgress() * 100).toFixed(1)}%`;
      renderer.render(scene, camera);
      return;
    }
  }

  const ctrl = gyro.update(frameDt);
  const pad = gamepad.update(frameDt);
  applyLandscapeLayout(ctrl.hudBaseAngleDeg);

  // Compute smooth analog touch slider values
  let rawTouchGas = 0;
  gasPointerLevels.forEach((v) => {
    if (v > rawTouchGas) rawTouchGas = v;
  });
  let rawTouchBrake = 0;
  brakePointerLevels.forEach((v) => {
    if (v > rawTouchBrake) rawTouchBrake = v;
  });

  const riseAlpha = 1 - Math.exp(-frameDt / 0.055);
  const fallAlpha = 1 - Math.exp(-frameDt / 0.035);
  touchGasSmoothed += (rawTouchGas - touchGasSmoothed) * (rawTouchGas > touchGasSmoothed ? riseAlpha : fallAlpha);
  touchBrakeSmoothed +=
    (rawTouchBrake - touchBrakeSmoothed) * (rawTouchBrake > touchBrakeSmoothed ? riseAlpha : fallAlpha);

  padGasFill.style.height = `${Math.round(touchGasSmoothed * 100)}%`;
  padBrakeFill.style.height = `${Math.round(touchBrakeSmoothed * 100)}%`;

  let effectiveThrottleIn = ctrl.throttle;
  let effectiveBrakeIn = ctrl.brake;

  if (pedalMode === 'sliders') {
    effectiveThrottleIn = Math.max(touchGasSmoothed, ctrl.gyroActive ? 0 : ctrl.throttle);
    effectiveBrakeIn = Math.max(touchBrakeSmoothed, ctrl.gyroActive ? 0 : ctrl.brake);
  } else if (pedalMode === 'brake-tilt' && ctrl.gyroActive) {
    // Smooth 0.55s grid launch after tapping DRIVE so hands settle cleanly before full power kicks in
    if (launchRampTimer > 0) {
      launchRampTimer = Math.max(0, launchRampTimer - frameDt);
      const launchScale = launchRampTimer > 0.4 ? 0 : (0.4 - launchRampTimer) / 0.4;
      effectiveThrottleIn *= launchScale;
    }
  }

  const drive = blendGamepad(
    { steer: ctrl.steer, throttle: effectiveThrottleIn, brake: effectiveBrakeIn },
    pad,
    frameDt
  );

  const simActive = isDriving();
  if (simActive) {
    updateStartLights(frameDt);
    // Hold smoothly on the grid (full brake, no throttle) while the red lights are on
    const holdOnGrid = startLightsActive;
    physicsAccum += frameDt;
    let substeps = 0;
    while (physicsAccum >= PHYSICS_DT && substeps < 12) {
      const { x: prevX, z: prevZ } = physics.telemetry;
      physics.step(
        PHYSICS_DT,
        drive.steer,
        holdOnGrid ? 0 : drive.throttle,
        holdOnGrid ? 1 : drive.brake
      );
      trackPlayerVelocity(prevX, prevZ, PHYSICS_DT);
      physicsAccum -= PHYSICS_DT;
      substeps++;
    }
  }

  if (simActive && !startLightsActive) {
    lapTimeSec += frameDt;
    const tel = physics.telemetry;
    const prog = tel.trackSample.progress;
    ghost.recordSample(lapTimeSec, tel);
    const split = telemetryTracker.update(
      tel.trackSample.sector,
      lapTimeSec,
      tel.speedKmh,
      Math.hypot(tel.gLat, tel.gLong),
      tel.offTrack
    );
    if (split) showSectorSplit(split.sector, split.timeSec, split.status, split.deltaSec);
    if (prog > 0.42 && prog < 0.65) {
      passedHalfway = true;
    }
    if (passedHalfway && prevProgress > 0.85 && prog < 0.15) {
      const isNewBest = bestLapSec === null || lapTimeSec < bestLapSec;
      ghost.onLapCompleted(lapTimeSec, isNewBest, activeTrackId);
      completeTrackedLap(lapNumber, lapTimeSec);
      if (isNewBest) {
        bestLapSec = lapTimeSec;
        elBest.textContent = formatLapTime(bestLapSec);
        elBestWrap.classList.remove('hidden');
        showToast(`BEST LAP · ${formatLapTime(bestLapSec)}`);
      } else {
        showToast(`LAP ${lapNumber} · ${formatLapTime(lapTimeSec)}`);
      }
      lapNumber += 1;
      lapTimeSec = 0;
      passedHalfway = false;
    }
    prevProgress = prog;
  }

  const t = physics.telemetry;
  const ghostOut = ghost.update(lapTimeSec, t.trackSample.progress);
  const aiDots: AIDot[] = aiCars.update(simActive ? frameDt : 0, t.x, t.z, t.speedMs);
  if (simActive) {
    updateCarInteraction();
    updateRoadRumble();
  }

  // F1Audio reads the tunnel flag off the track sample, but only the Circuit node carries it
  inTunnel = circuit.nodes[t.trackSample.index].isTunnel;
  (t.trackSample as TrackSample & { isTunnel?: boolean }).isTunnel = inTunnel;
  syncRain();

  cockpit.update(t, drive.steer * 180, frameDt, now, ghostOut.deltaSec);
  processImpact(t.damage, t.yaw, t.speedMs);
  vfx.update(t, frameDt);
  rain.update(t, running && !simActive ? 0 : frameDt);
  builtTrack.updateDynamicRacingLine(t.trackSample.index, t.speedMs);

  cameraDirector.update(t, drive.steer, ctrl.horizonRollRad, cockpit.gradePitch, frameDt);

  // Record 30 Hz ring buffer for 15-second F1 TV Instant Replay
  if (simActive && !startLightsActive) {
    replaySample.x = t.x;
    replaySample.y = t.y;
    replaySample.z = t.z;
    replaySample.heading = t.yaw;
    replaySample.pitch = cockpit.gradePitch;
    replaySample.roll = 0;
    replaySample.speed = t.speedMs;
    replaySample.steerAngle = drive.steer * 0.45;
    replaySample.rpm = t.rpm;
    replaySample.gear = t.gear;
    replaySample.drsActive = t.drsActive;
    replaySample.ersActive = t.ers.overtakeActive;
    replaySample.brakeLight = t.brakeApplied > 0.15;
    replay.record(frameDt, replaySample);
  }

  // Helmet Visor Raindrops & High-Speed Peripheral Warp
  visorInput.speedKmh = t.speedKmh;
  visorInput.latG = t.gLat;
  visorInput.brakeG = Math.max(0, -t.gLong);
  visorInput.isWet = physics.settings.weather === 'wet' && !inTunnel;
  visorInput.cameraMode = cameraDirector.mode;
  visorInput.drsActive = t.drsActive;
  visorInput.ersActive = t.ers.overtakeActive;
  visorInput.kerbVibration = t.kerbVibration;
  visor.update(frameDt, visorInput);

  // Keep sky dome & real-time sun shadow frustum centered on the car!
  atmosphere.followCar(t.x, t.y, t.z);

  if (running) {
    audio.update(t);

    // Rival Doppler flyby & start/finish grandstand crowd ambience
    let minRivalDist = Infinity;
    for (let i = 0; i < aiDots.length; i++) {
      const d = Math.hypot(aiDots[i].x - t.x, aiDots[i].z - t.z);
      if (d < minRivalDist) minRivalDist = d;
    }
    const closingSpeed =
      Number.isFinite(minRivalDist) && Number.isFinite(prevNearestRivalDist)
        ? (prevNearestRivalDist - minRivalDist) / frameDt
        : 0;
    prevNearestRivalDist = minRivalDist;
    audio.updateRivalFlyby(minRivalDist, closingSpeed, 0.78);

    const p = t.trackSample.progress;
    const distStart = Math.min(p, 1 - p);
    const crowdNear = Math.max(0, 1 - distStart / 0.08);
    audio.updateCrowdAmbience(crowdNear, t.speedKmh);

    elCorner.textContent = t.trackSample.cornerName;
    elLap.textContent = String(lapNumber);
    elLapTime.textContent = formatLapTime(lapTimeSec);
    updateDeltaBadge(startLightsActive ? null : ghostOut.deltaSec);
    if (setMinimap.checked) minimap.update(t.x, t.z, t.yaw, ghostOut.ghostPos, aiDots);
    elSpeed.textContent = String(Math.round(t.speedKmh));
    elGear.textContent = t.gear === 0 ? 'N' : t.gear === -1 ? 'R' : String(t.gear);
    updateDamageHud(t.damage);

    const rpmPct = Math.max(0, Math.min(100, ((t.rpm - 4500) / (t.maxRpm - 4500)) * 100));
    elBarRpm.style.width = `${rpmPct.toFixed(1)}%`;
    elBarBrake.style.width = `${Math.round(t.brakeApplied * 100)}%`;
    elBarThrottle.style.width = `${Math.round(t.throttleApplied * 100)}%`;
    elBarErs.style.width = `${(t.ers.battery * 100).toFixed(1)}%`;
    elErsPill.classList.toggle('boost', t.ers.overtakeActive);
    elErsPill.classList.toggle('harvest', t.ers.harvesting && !t.ers.overtakeActive);

    updateTowPill(t.slipstream, t.speedKmh);

    if (t.frontLockup > 0.28) {
      elStatusPill.textContent = 'LOCKUP';
      elStatusPill.className = 'status-pill lockup';
    } else if (t.drsActive) {
      elStatusPill.textContent = 'DRS OPEN';
      elStatusPill.className = 'status-pill drs-on';
    } else if (t.drsAvailable) {
      elStatusPill.textContent = 'TAP DRS';
      elStatusPill.className = 'status-pill drs-ready';
    } else {
      elStatusPill.className = 'status-pill hidden';
    }
  }

  renderer.render(scene, camera);
}

requestAnimationFrame(animate);
