import * as THREE from 'three';
import './style.css';
import { GyroController } from './controls/GyroController';
import { Circuit, TrackId } from './sim/Circuit';
import { BrakingAssistLevel, CarDamageState, DamageMode, F1Physics, TcLevel } from './sim/F1Physics';
import { F1Audio } from './sim/F1Audio';
import { buildCircuitScene, BuiltTrackScene } from './render/TrackBuilder';
import { CameraMode, F1Cockpit } from './render/F1Cockpit';
import { VFXManager } from './render/VFXManager';
import { AtmosphereManager, TimeOfDay } from './render/AtmosphereManager';
import { GhostCar } from './sim/GhostCar';
import { TrackMinimap } from './ui/Minimap';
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
let activeTrackId: TrackId = 'monza';
let circuit = new Circuit(activeTrackId);
let builtTrack: BuiltTrackScene = buildCircuitScene(circuit);
scene.add(builtTrack.group);

const physics = new F1Physics(circuit);
const cockpit = new F1Cockpit();
scene.add(cockpit.root);
scene.add(cockpit.smokeGroup);

const vfx = new VFXManager();
scene.add(vfx.group);

const ghost = new GhostCar();
scene.add(ghost.mesh);
ghost.loadForTrack(activeTrackId);

const aiCars = new AICarManager(circuit);
scene.add(aiCars.group);

const gyro = new GyroController();
const audio = new F1Audio();

// Camera Rig: Default = F1 25 TV Pod (T-Cam above airbox); Switchable to Cockpit (invisible center Halo!)
let cameraMode: CameraMode = 'tcam';
const camera = new THREE.PerspectiveCamera(56, window.innerWidth / window.innerHeight, 0.16, 2600);
const cameraRig = new THREE.Group();
cameraRig.position.set(0, 1.46, 0.28);
cameraRig.add(camera);
cockpit.root.add(cameraRig);
let baseCameraFov = 56;

let headX = 0;
let headY = 0;
let headZ = 0;
let headLookYaw = 0;

// Crash impact camera jolt (decays over IMPACT_SHAKE_DUR)
const IMPACT_SHAKE_DUR = 0.35;
let impactShake = 0;
let impactShakeAge = IMPACT_SHAKE_DUR;
let lastProcessedImpactId = 0;

// --- DOM Elements ---
const landscapeStage = document.getElementById('landscape-stage')!;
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

  if (aspect >= 1) {
    // Native landscape (iPad 4:3, iPhone unlocked, Desktop)
    const targetHFovRad = (88 * Math.PI) / 180;
    const vFovFromH = 2 * Math.atan(Math.tan(targetHFovRad * 0.5) / aspect);
    baseCameraFov = Math.max(54, Math.min(68, (vFovFromH * 180) / Math.PI));
  } else {
    // Portrait-locked phone held sideways
    const targetShortFovRad = (55 * Math.PI) / 180;
    const vFovRad = 2 * Math.atan(Math.tan(targetShortFovRad * 0.5) / aspect);
    baseCameraFov = (vFovRad * 180) / Math.PI;
  }
  camera.fov = baseCameraFov;
  camera.updateProjectionMatrix();

  applyLandscapeLayout(gyro.getForcedLandscapeHudAngleDeg());
}

function setCameraMode(mode: CameraMode): void {
  cameraMode = mode;
  cockpit.setCameraMode(mode);
  btnCam.title = mode === 'tcam' ? 'Camera: T-Cam (tap for Cockpit)' : 'Camera: Cockpit (tap for T-Cam)';
  document.querySelectorAll<HTMLButtonElement>('[data-cam-mode]').forEach((b) => {
    b.classList.toggle('active', b.dataset.camMode === mode);
  });
  if (running) {
    showToast(mode === 'tcam' ? 'T-CAM (F1 25)' : 'COCKPIT · CENTER HALO HIDDEN');
  }
}

document.querySelectorAll<HTMLButtonElement>('[data-cam-mode]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const m = btn.dataset.camMode as CameraMode;
    if (m === 'tcam' || m === 'cockpit') setCameraMode(m);
  });
});

btnCam.addEventListener('click', () => {
  setCameraMode(cameraMode === 'tcam' ? 'cockpit' : 'tcam');
});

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

function switchTrack(trackId: TrackId): void {
  if (trackId === activeTrackId) return;
  activeTrackId = trackId;

  scene.remove(builtTrack.group);
  builtTrack.group.traverse((obj) => {
    if (obj instanceof THREE.Mesh) {
      obj.geometry.dispose();
      if (Array.isArray(obj.material)) obj.material.forEach((m) => m.dispose());
      else obj.material.dispose();
    }
  });

  circuit = new Circuit(trackId);
  builtTrack = buildCircuitScene(circuit);
  builtTrack.racingLineMesh.visible = setRacingLine.checked;
  scene.add(builtTrack.group);
  physics.setCircuit(circuit);
  aiCars.setCircuit(circuit);
  minimap.setCircuit(circuit);
  ghost.loadForTrack(trackId);
  vfx.clearSkids();

  lapNumber = 1;
  lapTimeSec = 0;
  bestLapSec = null;
  passedHalfway = false;
  prevProgress = 0;
  elBestWrap.classList.add('hidden');
  elTrackName.textContent = circuit.def.name;

  document.querySelectorAll<HTMLButtonElement>('.track-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.track === trackId);
  });

  showToast(`LOADED ${circuit.def.name} (${circuit.def.country})`);
}

document.querySelectorAll<HTMLButtonElement>('.track-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    const id = btn.dataset.track as TrackId;
    if (id === 'monza' || id === 'redbullring') {
      switchTrack(id);
    }
  });
});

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

gyro.onShiftUp = triggerShiftUp;
gyro.onShiftDown = triggerShiftDown;
gyro.onDrsToggle = () => physics.toggleDrs();
gyro.onResetCar = () => {
  physics.resetToNearestTrack();
  showToast('RESET ON TRACK');
};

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
      atmosphere.setTimeOfDay(m);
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
  physics.resetToNearestTrack();
  showToast('RESET ON TRACK');
});

elTerminalPill.addEventListener('click', (e) => {
  e.stopPropagation();
  physics.resetToNearestTrack();
  showToast('CAR REPAIRED · RESET ON TRACK');
});

document.getElementById('btn-settings')!.addEventListener('click', () => {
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

  const residual = 1 - Math.min(1, impactShakeAge / IMPACT_SHAKE_DUR);
  impactShake = Math.max(impactShake * residual * residual, 0.3 + 0.7 * imp.severity);
  impactShakeAge = 0;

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

// --- Main Loop (240 Hz Fixed Physics + Horizon-Locked Rendering) ---
let lastFrameTime = performance.now();
let physicsAccum = 0;
const PHYSICS_DT = 1 / 240;

function animate(now: number): void {
  requestAnimationFrame(animate);

  const frameDt = Math.min(0.05, Math.max(0.001, (now - lastFrameTime) / 1000));
  lastFrameTime = now;

  const ctrl = gyro.update(frameDt);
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

  const simActive = running && settingsDrawer.classList.contains('drawer-hidden');
  if (simActive) {
    updateStartLights(frameDt);
    // Hold smoothly on the grid (full brake, no throttle) while the red lights are on
    const holdOnGrid = startLightsActive;
    physicsAccum += frameDt;
    let substeps = 0;
    while (physicsAccum >= PHYSICS_DT && substeps < 12) {
      physics.step(
        PHYSICS_DT,
        ctrl.steer,
        holdOnGrid ? 0 : effectiveThrottleIn,
        holdOnGrid ? 1 : effectiveBrakeIn
      );
      physicsAccum -= PHYSICS_DT;
      substeps++;
    }
  }

  if (simActive && !startLightsActive) {
    lapTimeSec += frameDt;
    const prog = physics.telemetry.trackSample.progress;
    ghost.recordSample(lapTimeSec, physics.telemetry);
    if (prog > 0.42 && prog < 0.65) {
      passedHalfway = true;
    }
    if (passedHalfway && prevProgress > 0.85 && prog < 0.15) {
      const isNewBest = bestLapSec === null || lapTimeSec < bestLapSec;
      ghost.onLapCompleted(lapTimeSec, isNewBest, activeTrackId);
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
  cockpit.update(t, ctrl.visualWheelAngleDeg, frameDt, now, ghostOut.deltaSec);
  processImpact(t.damage, t.yaw, t.speedMs);
  vfx.update(t, frameDt);
  builtTrack.updateDynamicRacingLine(t.trackSample.index, t.speedMs);

  // Driver/T-Cam G-force head shift + apex look-in
  const hAlpha = Math.min(1, frameDt * 12);
  const gScale = cameraMode === 'tcam' ? 0.55 : 1.0;
  headX += (Math.max(-0.04, Math.min(0.04, -t.gLat * 0.011 * gScale)) - headX) * hAlpha;
  headY += (Math.max(-0.02, Math.min(0.02, t.kerbVibration * 0.012)) - headY) * hAlpha;
  headZ += (Math.max(-0.035, Math.min(0.035, t.gLong * 0.008 * gScale)) - headZ) * hAlpha;
  headLookYaw += (-ctrl.steer * (cameraMode === 'tcam' ? 0.045 : 0.075) - headLookYaw) * Math.min(1, frameDt * 8);

  // Crash jolt: quadratic-decay multi-frequency shake (~13 Hz) over IMPACT_SHAKE_DUR
  if (impactShakeAge < IMPACT_SHAKE_DUR) impactShakeAge += frameDt;
  const shakeU = Math.min(1, impactShakeAge / IMPACT_SHAKE_DUR);
  const shakeAmp = impactShake * (1 - shakeU) * (1 - shakeU);
  const st = now * 0.001;
  const shakeX = shakeAmp * 0.055 * Math.sin(st * 83);
  const shakeY = shakeAmp * 0.04 * Math.sin(st * 97 + 1.3);
  const shakePitch = shakeAmp * 0.028 * Math.sin(st * 89 + 0.7);
  const shakeRoll = shakeAmp * 0.032 * Math.sin(st * 71 + 2.1);

  if (cameraMode === 'tcam') {
    // F1 25 Default TV Pod (T-Cam) above airbox looking cleanly over helmet, halo, sidepods & front tires!
    cameraRig.position.set(headX + shakeX, 1.46 + headY + shakeY, 0.28 + headZ);
  } else {
    // First-person cockpit eye view (with center Halo column invisible!)
    cameraRig.position.set(headX + shakeX, 0.84 + headY + shakeY, -0.20 + headZ);
  }

  // Dynamic subtle speed FOV boost (+4.5° at 330 km/h like F1 25!)
  const speedFovBoost = Math.max(0, Math.min(4.8, ((t.speedKmh - 130) / 210) * 4.8));
  const targetFov = baseCameraFov + speedFovBoost;
  if (Math.abs(camera.fov - targetFov) > 0.04) {
    camera.fov += (targetFov - camera.fov) * Math.min(1, frameDt * 8);
    camera.updateProjectionMatrix();
  }

  // HORIZON-LOCKED CAMERA
  camera.rotation.order = 'YXZ';
  camera.rotation.y = headLookYaw;
  const basePitch = cameraMode === 'tcam' ? -0.165 : -0.055;
  camera.rotation.x = basePitch + cockpit.gradePitch + t.pitchVisualRad * 0.45 + shakePitch;
  camera.rotation.z = ctrl.horizonRollRad + shakeRoll;

  // Keep sky dome & real-time sun shadow frustum centered on the car!
  atmosphere.followCar(t.x, t.y, t.z);

  if (running) {
    audio.update(t);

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
