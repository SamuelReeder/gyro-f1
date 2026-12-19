export type LandscapeSide = 'left' | 'right';
export type TiltStyle = 'brake-tilt' | 'two-way';

export interface ControlInput {
  /** Normalized steering [-1 (full left) .. +1 (full right)] */
  steer: number;
  /** Physical device rotation angle from calibrated level in degrees */
  physicalAngleDeg: number;
  /** Scaled visual F1 steering wheel angle in degrees (-180 .. +180) */
  visualWheelAngleDeg: number;
  /** Normalized throttle [0 .. 1] */
  throttle: number;
  /** Normalized brake [0 .. 1] */
  brake: number;
  /** Camera roll angle in radians to keep the 3D horizon locked to real-world gravity */
  horizonRollRad: number;
  /** Base HUD rotation in degrees (0 on landscape/iPad/desktop, +90 or -90 on portrait-locked phone) */
  hudBaseAngleDeg: number;
  /** True when live device orientation data is actively flowing */
  gyroActive: boolean;
  /** Raw pitch delta from neutral in degrees (+ = tilted away, - = tilted toward) */
  pitchDeltaDeg: number;
}

export interface GyroSettings {
  /** Physical device rotation angle in degrees for full steering lock (default 45° -> 180° visual wheel!) */
  maxLockDeg: number;
  /** Pitch angle in degrees for 100% throttle or 100% brake (default 14°) */
  pedalPitchRangeDeg: number;
  /** Deadzone in degrees around neutral pitch for clean coasting */
  pedalDeadzoneDeg: number;
  /** Deadzone in degrees around center steering */
  steerDeadzoneDeg: number;
  /** Steering linearity exponent (1.0 = linear, 1.2 = calmer straight-line center) */
  steerLinearity: number;
  /** Invert throttle/brake tilt direction */
  invertPedals: boolean;
  /** Tilt pedal style: 'brake-tilt' (Relaxed = Full Gas, Tilt Back = Feather -> Brake) or 'two-way' */
  tiltStyle: TiltStyle;
  /** Keep 3D horizon locked to real world */
  horizonLock: boolean;
  /** Preferred horizontal phone grip when Portrait Lock is ON ('left' = notch left, 'right' = notch right) */
  landscapeSide: LandscapeSide;
}

const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function wrapPi(rad: number): number {
  let a = rad;
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

function nearestCardinalRad(rad: number): number {
  const halfPi = Math.PI * 0.5;
  return wrapPi(Math.round(rad / halfPi) * halfPi);
}

/**
 * Device-independent Gravity-Projected IMU Controller for iPhone, iPad, and Android.
 *
 * Never relies on `screen.orientation.angle` (which varies across iPad/iPhone generations!).
 * Instead:
 * - When the browser viewport is ALREADY landscape (`innerWidth >= innerHeight`, e.g. iPad or unlocked iPhone):
 *   `hudBaseAngle = 0°` and `baseCanvasRoll = 0°`. On Start, steering anchors to the nearest gravity-level
 *   90° axis; on manual ZERO, steering & pitch immediately zero to your exact current hold!
 * - When the browser viewport is portrait (`innerHeight > innerWidth`, e.g. Portrait-locked iPhone):
 *   Forces landscape UI (`±90°`, flip-able) and anchors steering to horizontal gravity, so even if you
 *   tap Start while upright in portrait and then turn sideways to landscape, the view levels out at 0°.
 * - Maps comfortable ±45° physical rotation to full ±180° visual F1 steering wheel rotation while
 *   counter-rotating the 3D camera by the exact physical angle for rock-solid horizon lock.
 */
export class GyroController {
  public settings: GyroSettings = {
    maxLockDeg: 45,
    pedalPitchRangeDeg: 18,
    pedalDeadzoneDeg: 2.8,
    steerDeadzoneDeg: 2.2,
    steerLinearity: 1.45,
    invertPedals: false,
    tiltStyle: 'brake-tilt',
    horizonLock: true,
    landscapeSide: 'left',
  };

  private gyroListening = false;
  private hasSensorSample = false;
  private calibrated = false;

  // Latest unit gravity vector in device local coordinates
  private gx = 0;
  private gy = 1;
  private gz = 0;

  // Calibration reference in device-plane coordinates
  private neutralPitchRad = 0;
  private neutralUpAngleRad = 0;

  // Continuous unwrapped physical steering angle relative to neutralUpAngleRad
  private prevRawUpAngleRad = 0;
  private unwrappedSteerRad = 0;
  private smoothedSteerRad = 0;
  private smoothedPitchDeltaRad = 0;
  private smoothedHorizonRollRad = 0;

  // Desktop keyboard fallback state
  private desktopMode = false;
  private keys = new Set<string>();
  private desktopPhysicalDeg = 0;
  private desktopThrottle = 0;
  private desktopBrake = 0;

  private onOrientationBound: (e: DeviceOrientationEvent) => void;
  private onKeyDownBound: (e: KeyboardEvent) => void;
  private onKeyUpBound: (e: KeyboardEvent) => void;
  private onScreenChangeBound: () => void;

  public onShiftUp?: () => void;
  public onShiftDown?: () => void;
  public onDrsToggle?: () => void;
  public onResetCar?: () => void;

  constructor() {
    this.onOrientationBound = this.handleOrientation.bind(this);
    this.onKeyDownBound = this.handleKeyDown.bind(this);
    this.onKeyUpBound = this.handleKeyUp.bind(this);
    this.onScreenChangeBound = () => {
      // If Safari/iPadOS itself rotates the viewport, re-zero cleanly after layout settles
      if (this.calibrated && this.hasSensorSample) {
        window.setTimeout(() => this.calibrate(true), 140);
      }
    };
    window.addEventListener('keydown', this.onKeyDownBound);
    window.addEventListener('keyup', this.onKeyUpBound);
    window.addEventListener('orientationchange', this.onScreenChangeBound);
  }

  private isPortraitViewport(): boolean {
    if (typeof window === 'undefined') return false;
    return window.innerHeight > window.innerWidth;
  }

  /** Returns the base CSS/canvas rotation needed to force Landscape ONLY on portrait viewports */
  public getForcedLandscapeHudAngleDeg(): number {
    if (!this.isPortraitViewport()) return 0;
    return this.settings.landscapeSide === 'left' ? 90 : -90;
  }

  public setLandscapeSide(side: LandscapeSide): void {
    const prev = this.settings.landscapeSide;
    this.settings.landscapeSide = side;
    if (prev !== side && this.calibrated && this.isPortraitViewport()) {
      // Flip neutral gravity reference by 180° to match the opposite sideways grip
      this.neutralUpAngleRad = wrapPi(this.neutralUpAngleRad + Math.PI);
      this.resyncFromCurrentSensor();
    }
  }

  public toggleLandscapeSide(): LandscapeSide {
    const next: LandscapeSide = this.settings.landscapeSide === 'left' ? 'right' : 'left';
    this.setLandscapeSide(next);
    return next;
  }

  public async requestPermissionAndStart(): Promise<{ ok: boolean; message: string }> {
    this.desktopMode = false;

    if (typeof window === 'undefined' || !('DeviceOrientationEvent' in window)) {
      return { ok: false, message: 'DeviceOrientation API unavailable in this browser.' };
    }

    if (!window.isSecureContext && location.hostname !== 'localhost' && location.hostname !== '127.0.0.1') {
      return {
        ok: false,
        message: 'iOS / iPadOS requires an HTTPS link to access motion sensors.',
      };
    }

    try {
      const doe = DeviceOrientationEvent as unknown as {
        requestPermission?: () => Promise<'granted' | 'denied'>;
      };
      if (typeof doe.requestPermission === 'function') {
        const res = await doe.requestPermission();
        if (res !== 'granted') {
          return {
            ok: false,
            message: 'Motion sensor permission denied. Reload Safari and allow Motion Access.',
          };
        }
      }

      const dme = DeviceMotionEvent as unknown as {
        requestPermission?: () => Promise<'granted' | 'denied'>;
      };
      if (typeof dme?.requestPermission === 'function') {
        try {
          await dme.requestPermission();
        } catch {
          // DeviceOrientation alone is sufficient
        }
      }
    } catch (err) {
      return {
        ok: false,
        message: `Sensor permission error: ${err instanceof Error ? err.message : String(err)}`,
      };
    }

    if (!this.gyroListening) {
      window.addEventListener('deviceorientation', this.onOrientationBound, true);
      this.gyroListening = true;
    }

    const start = performance.now();
    while (!this.hasSensorSample && performance.now() - start < 700) {
      await new Promise((r) => setTimeout(r, 30));
    }

    if (!this.hasSensorSample) {
      return {
        ok: false,
        message: 'No gyro samples received. Try Desktop mode or check Safari Motion settings.',
      };
    }

    // Initial launch calibration: smart gravity-snapped landscape zeroing!
    this.calibrate(true);
    return { ok: true, message: 'Gyro calibrated!' };
  }

  public enableDesktopMode(): void {
    this.desktopMode = true;
    this.calibrated = true;
    this.desktopPhysicalDeg = 0;
    this.smoothedSteerRad = 0;
    this.smoothedHorizonRollRad = 0;
  }

  /**
   * Calibrates neutral pitch and steering zero.
   *
   * @param snapToGravity
   *  - `true` (initial launch / orientation change): snaps steering reference to true horizontal
   *    gravity (and if launched in portrait on a portrait-locked phone, offsets by ±90° so turning
   *    sideways to landscape lands cleanly at 0°!).
   *  - `false` (manual ZERO tap): IMMEDIATELY zeroes steering, horizon roll, AND pedal pitch to
   *    the user's exact current hold so ZERO always works 100% reliably on every iPad & iPhone!
   */
  public calibrate(snapToGravity = false): void {
    const baseRollRad = this.getForcedLandscapeHudAngleDeg() * DEG2RAD;

    if (!this.hasSensorSample) {
      this.neutralPitchRad = 0;
      this.neutralUpAngleRad = baseRollRad;
      this.prevRawUpAngleRad = baseRollRad;
      this.unwrappedSteerRad = 0;
      this.smoothedSteerRad = 0;
      this.smoothedPitchDeltaRad = 0;
      this.smoothedHorizonRollRad = baseRollRad;
      this.calibrated = true;
      return;
    }

    this.neutralPitchRad = Math.asin(clamp(this.gz, -0.92, 0.92));
    this.smoothedPitchDeltaRad = 0;

    const planarLen = Math.hypot(this.gx, this.gy);
    const rawUpAngle = planarLen > 0.15 ? Math.atan2(this.gx, this.gy) : 0;

    if (!snapToGravity) {
      // Manual ZERO tap: immediately center steering & horizon to exact current hold!
      this.neutralUpAngleRad = rawUpAngle;
      this.prevRawUpAngleRad = rawUpAngle;
      this.unwrappedSteerRad = 0;
      this.smoothedSteerRad = 0;
      this.smoothedHorizonRollRad = baseRollRad;
      this.calibrated = true;
      return;
    }

    // Smart initial launch calibration:
    if (!this.isPortraitViewport()) {
      // Already in native Landscape (iPad / unlocked iPhone):
      // Snap to nearest true gravity cardinal axis if held roughly level (within ±32°),
      // otherwise use exact rawUpAngle!
      const cardinal = nearestCardinalRad(rawUpAngle);
      this.neutralUpAngleRad =
        Math.abs(wrapPi(rawUpAngle - cardinal)) < 32 * DEG2RAD ? cardinal : rawUpAngle;
    } else {
      // Portrait-locked phone (`h > w`): force landscape!
      // Check if user is ALREADY holding the phone sideways (rawUpAngle near ±90°)
      // OR still holding it vertically in portrait (rawUpAngle near 0° / 180°).
      const distToPos90 = Math.abs(wrapPi(rawUpAngle - Math.PI * 0.5));
      const distToNeg90 = Math.abs(wrapPi(rawUpAngle + Math.PI * 0.5));
      if (distToPos90 < 38 * DEG2RAD) {
        this.settings.landscapeSide = 'left';
        this.neutralUpAngleRad = Math.PI * 0.5;
      } else if (distToNeg90 < 38 * DEG2RAD) {
        this.settings.landscapeSide = 'right';
        this.neutralUpAngleRad = -Math.PI * 0.5;
      } else {
        // User tapped Start while still upright in Portrait: anchor zero to chosen landscape side
        // so turning phone sideways immediately lands at 0° steering & level horizon!
        const cardinalPortrait = nearestCardinalRad(rawUpAngle);
        const offset = this.settings.landscapeSide === 'left' ? Math.PI * 0.5 : -Math.PI * 0.5;
        this.neutralUpAngleRad = wrapPi(cardinalPortrait + offset);
      }
    }

    this.resyncFromCurrentSensor();
    this.calibrated = true;
  }

  private resyncFromCurrentSensor(): void {
    const baseRollRad = this.getForcedLandscapeHudAngleDeg() * DEG2RAD;
    const planarLen = Math.hypot(this.gx, this.gy);
    const rawUpAngle = planarLen > 0.15 ? Math.atan2(this.gx, this.gy) : this.neutralUpAngleRad;

    this.prevRawUpAngleRad = rawUpAngle;
    this.unwrappedSteerRad = wrapPi(this.neutralUpAngleRad - rawUpAngle);
    this.smoothedSteerRad = this.unwrappedSteerRad;
    this.smoothedHorizonRollRad = baseRollRad - this.smoothedSteerRad;
  }

  private handleOrientation(e: DeviceOrientationEvent): void {
    if (e.beta === null || e.gamma === null) return;

    const beta = e.beta * DEG2RAD;
    const gamma = e.gamma * DEG2RAD;

    const cosB = Math.cos(beta);
    const sinB = Math.sin(beta);
    const cosG = Math.cos(gamma);
    const sinG = Math.sin(gamma);

    // Exact unit vector of world UP (0,0,1) expressed in device local coordinates
    let gx = -sinG * cosB;
    let gy = sinB;
    let gz = cosG * cosB;

    const len = Math.hypot(gx, gy, gz);
    if (len > 1e-5) {
      gx /= len;
      gy /= len;
      gz /= len;
    }

    this.gx = gx;
    this.gy = gy;
    this.gz = gz;

    if (!this.hasSensorSample) {
      this.hasSensorSample = true;
      if (this.calibrated) {
        this.calibrate(true);
      }
      return;
    }

    if (!this.calibrated) return;

    // Update steering when device isn't laid almost completely flat (> 78° flat)
    const planarLen = Math.hypot(gx, gy);
    if (planarLen > 0.2) {
      const rawUpAngle = Math.atan2(gx, gy);
      const deltaUp = wrapPi(rawUpAngle - this.prevRawUpAngleRad);

      if (Math.abs(deltaUp) < 0.85) {
        this.unwrappedSteerRad -= deltaUp;
        this.unwrappedSteerRad = clamp(this.unwrappedSteerRad, -Math.PI * 1.15, Math.PI * 1.15);
        this.prevRawUpAngleRad = rawUpAngle;
      } else {
        this.unwrappedSteerRad = wrapPi(this.neutralUpAngleRad - rawUpAngle);
        this.prevRawUpAngleRad = rawUpAngle;
      }
    }
  }

  private handleKeyDown(e: KeyboardEvent): void {
    const code = e.code;
    if (!this.keys.has(code)) {
      if (code === 'KeyE' || code === 'ShiftRight') this.onShiftUp?.();
      if (code === 'KeyQ' || code === 'ShiftLeft') this.onShiftDown?.();
      if (code === 'KeyF' || code === 'Space') this.onDrsToggle?.();
      if (code === 'KeyR') this.onResetCar?.();
    }
    this.keys.add(code);
  }

  private handleKeyUp(e: KeyboardEvent): void {
    this.keys.delete(e.code);
  }

  public update(dt: number): ControlInput {
    const safeDt = clamp(dt, 0.001, 0.05);
    const hudBaseAngleDeg = this.getForcedLandscapeHudAngleDeg();

    if (this.desktopMode || !this.hasSensorSample) {
      return this.updateDesktop(safeDt, hudBaseAngleDeg);
    }

    const alphaSteer = 1 - Math.exp(-safeDt / 0.028);
    const prevSmoothedSteer = this.smoothedSteerRad;
    this.smoothedSteerRad += (this.unwrappedSteerRad - this.smoothedSteerRad) * alphaSteer;

    // Adaptive pitch smoothing + horizontal-shaft cos(steer) pitch compensation:
    // When holding an iPad/iPhone tilted back (neutralPitchRad > 0) and turning the wheel like a
    // real steering column, sin(pitch) naturally drops by ~cos(steer). Compensating by that exact
    // geometric drop keeps pitchDelta = 0° while cornering so steering NEVER cancels throttle!
    const steerVel = Math.abs(this.smoothedSteerRad - prevSmoothedSteer) / safeDt;
    const pitchTau = 0.045 + Math.min(0.11, steerVel * 0.06);
    const alphaPitch = 1 - Math.exp(-safeDt / pitchTau);

    const cosSteer = Math.cos(clamp(this.smoothedSteerRad, -Math.PI * 0.45, Math.PI * 0.45));
    const compensatedNeutralGz = Math.sin(this.neutralPitchRad) * (0.15 + 0.85 * cosSteer);
    const expectedNeutralPitchRad = Math.asin(clamp(compensatedNeutralGz, -0.95, 0.95));

    const currentPitchRad = Math.asin(clamp(this.gz, -1, 1));
    const targetPitchDelta = currentPitchRad - expectedNeutralPitchRad;
    this.smoothedPitchDeltaRad += (targetPitchDelta - this.smoothedPitchDeltaRad) * alphaPitch;

    const physicalAngleDeg = this.smoothedSteerRad * RAD2DEG;
    const steer = this.mapSteering(physicalAngleDeg);

    // Scale smaller physical turns (±45°) into full ±180° visual F1 wheel rotation!
    const visualWheelAngleDeg = steer * 180;

    const pitchDeltaDeg = this.smoothedPitchDeltaRad * RAD2DEG;
    const { throttle, brake } = this.mapPedals(pitchDeltaDeg);

    // Horizon lock: baseRoll is 0° on native landscape (iPad/unlocked phone) or ±90° on portrait-locked phone!
    const baseCanvasRollRad = hudBaseAngleDeg * DEG2RAD;
    const targetHorizonRoll = this.settings.horizonLock
      ? baseCanvasRollRad - this.smoothedSteerRad
      : baseCanvasRollRad;

    const alphaRoll = 1 - Math.exp(-safeDt / 0.012);
    this.smoothedHorizonRollRad += (targetHorizonRoll - this.smoothedHorizonRollRad) * alphaRoll;

    return {
      steer,
      physicalAngleDeg,
      visualWheelAngleDeg,
      throttle,
      brake,
      horizonRollRad: this.smoothedHorizonRollRad,
      hudBaseAngleDeg,
      gyroActive: true,
      pitchDeltaDeg,
    };
  }

  private updateDesktop(dt: number, hudBaseAngleDeg: number): ControlInput {
    const steerLeft = this.keys.has('KeyA') || this.keys.has('ArrowLeft');
    const steerRight = this.keys.has('KeyD') || this.keys.has('ArrowRight');
    const gas = this.keys.has('KeyW') || this.keys.has('ArrowUp');
    const brk = this.keys.has('KeyS') || this.keys.has('ArrowDown');

    const lock = this.settings.maxLockDeg;
    const steerRate = lock * 1.85;
    const returnRate = lock * 3.6;

    if (steerLeft && !steerRight) {
      this.desktopPhysicalDeg = Math.max(-lock, this.desktopPhysicalDeg - steerRate * dt);
    } else if (steerRight && !steerLeft) {
      this.desktopPhysicalDeg = Math.min(lock, this.desktopPhysicalDeg + steerRate * dt);
    } else {
      if (Math.abs(this.desktopPhysicalDeg) < returnRate * dt) {
        this.desktopPhysicalDeg = 0;
      } else {
        this.desktopPhysicalDeg -= Math.sign(this.desktopPhysicalDeg) * returnRate * dt;
      }
    }

    const pedalRise = 5.5;
    const pedalFall = 7.5;
    this.desktopThrottle = gas
      ? Math.min(1, this.desktopThrottle + pedalRise * dt)
      : Math.max(0, this.desktopThrottle - pedalFall * dt);
    this.desktopBrake = brk
      ? Math.min(1, this.desktopBrake + pedalRise * dt)
      : Math.max(0, this.desktopBrake - pedalFall * dt);

    const steer = this.mapSteering(this.desktopPhysicalDeg);

    return {
      steer,
      physicalAngleDeg: this.desktopPhysicalDeg,
      visualWheelAngleDeg: steer * 180,
      throttle: this.desktopThrottle,
      brake: this.desktopBrake,
      horizonRollRad: hudBaseAngleDeg * DEG2RAD,
      hudBaseAngleDeg,
      gyroActive: false,
      pitchDeltaDeg: (this.desktopThrottle - this.desktopBrake) * this.settings.pedalPitchRangeDeg,
    };
  }

  private mapSteering(physicalAngleDeg: number): number {
    const dz = this.settings.steerDeadzoneDeg;
    const absA = Math.abs(physicalAngleDeg);
    if (absA <= dz) return 0;

    const maxEffective = Math.max(8, this.settings.maxLockDeg - dz);
    const norm = clamp((absA - dz) / maxEffective, 0, 1);
    const curved = Math.pow(norm, this.settings.steerLinearity);
    return Math.sign(physicalAngleDeg) * curved;
  }

  private mapPedals(pitchDeltaDeg: number): { throttle: number; brake: number } {
    const signed = this.settings.invertPedals ? -pitchDeltaDeg : pitchDeltaDeg;
    const dz = this.settings.pedalDeadzoneDeg;

    if (this.settings.tiltStyle === 'brake-tilt') {
      // Option 1: Relaxed neutral grip = 100% Full Gas!
      // Pull top edge toward you (signed < 0) smoothly feathers throttle 100%->0%, coasts, then brakes 0%->100%!
      const pullBackDeg = -signed;
      if (pullBackDeg <= dz) {
        return { throttle: 1.0, brake: 0 };
      }

      const range = Math.max(8, this.settings.pedalPitchRangeDeg);
      const featherSpan = range * 0.36; // e.g. 2.5° -> 9.0°: smooth 100% -> 0% throttle feathering
      const coastSpan = 1.5;            // e.g. 9.0° -> 10.5°: clean coast band
      const brakeSpan = range * 0.64;   // e.g. 10.5° -> 22.0°: progressive 0% -> 100% braking

      const featherEnd = dz + featherSpan;
      const brakeStart = featherEnd + coastSpan;

      if (pullBackDeg < featherEnd) {
        const t = clamp((pullBackDeg - dz) / featherSpan, 0, 1);
        const throttle = Math.pow(1 - t, 1.15);
        return { throttle, brake: 0 };
      }
      if (pullBackDeg <= brakeStart) {
        return { throttle: 0, brake: 0 };
      }
      const bNorm = clamp((pullBackDeg - brakeStart) / brakeSpan, 0, 1);
      const brake = Math.pow(bNorm, 1.1);
      return { throttle: 0, brake };
    }

    // Classic Two-Way Tilt (tilt away = throttle, pull toward = brake)
    const range = Math.max(4, this.settings.pedalPitchRangeDeg - dz);
    if (signed > dz) {
      const raw = clamp((signed - dz) / range, 0, 1);
      const throttle = Math.pow(raw, 1.12);
      return { throttle, brake: 0 };
    }
    if (signed < -dz) {
      const raw = clamp((-signed - dz) / range, 0, 1);
      const brake = Math.pow(raw, 1.08);
      return { throttle: 0, brake };
    }
    return { throttle: 0, brake: 0 };
  }

  public dispose(): void {
    window.removeEventListener('deviceorientation', this.onOrientationBound, true);
    window.removeEventListener('keydown', this.onKeyDownBound);
    window.removeEventListener('keyup', this.onKeyUpBound);
    window.removeEventListener('orientationchange', this.onScreenChangeBound);
  }
}
