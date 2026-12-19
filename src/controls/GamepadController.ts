import { steeringLimit } from './Steering';

export interface GamepadInput {
  connected: boolean;
  /** True when the player moved the stick/triggers recently */
  active: boolean;
  /** Normalized steering [-1 (full left) .. +1 (full right)] */
  steer: number;
  /** Normalized throttle [0 .. 1] */
  throttle: number;
  /** Normalized brake [0 .. 1] */
  brake: number;
}

// W3C "standard" mapping indices (DualSense, Xbox, MFi)
const AXIS_LEFT_X = 0;
const BTN_B_CIRCLE = 1;
const BTN_X_SQUARE = 2;
const BTN_Y_TRIANGLE = 3;
const BTN_LEFT_BUMPER = 4;
const BTN_RIGHT_BUMPER = 5;
const BTN_LEFT_TRIGGER = 6;
const BTN_RIGHT_TRIGGER = 7;
const BTN_SELECT = 8;

const STEER_DEADZONE = 0.06;
const STEER_LINEARITY = 1.3;
/** Exponential steering response rate (1/s): ~90% of the way to the stick in 0.1 s */
const STEER_RESPONSE = 24;
/** Hides trigger rest noise so it can't drag the brakes or pin `active` on */
const TRIGGER_DEADZONE = 0.02;
const ACTIVE_HOLD_S = 2;

const RUMBLE_MIN_INTERVAL_MS = 100;
/** A hit this much stronger than the current rumble bypasses the throttle */
const RUMBLE_OVERRIDE_STEP = 0.25;
const RUMBLE_MAX_DURATION_MS = 5000;

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

/** Removes the deadzone and rescales the remaining travel to [0 .. 1] */
function applyDeadzone(magnitude: number, deadzone: number): number {
  return clamp((magnitude - deadzone) / (1 - deadzone), 0, 1);
}

/** Polls the first standard-mapped gamepad; call `update` once per frame. */
export class GamepadController {
  public onShiftUp?: () => void;
  public onShiftDown?: () => void;
  public onDrsToggle?: () => void;
  public onErsToggle?: () => void;
  public onCameraToggle?: () => void;
  public onResetCar?: () => void;

  private padIndex = -1;
  private prevPressed: boolean[] = [];
  private smoothedSteer = 0;
  private activeTimer = 0;
  private lastRumbleMs = -Infinity;
  private lastRumbleMag = 0;

  constructor() {}

  public update(dt: number, speedKmh = 0): GamepadInput {
    const pad = this.findPad();
    if (!pad) {
      this.padIndex = -1;
      this.smoothedSteer = 0;
      this.activeTimer = 0;
      return { connected: false, active: false, steer: 0, throttle: 0, brake: 0 };
    }

    const pressed = pad.buttons.map((b) => b.pressed);
    if (pad.index !== this.padIndex) {
      // Browsers expose a pad on its first button press: don't treat that press as a command
      this.padIndex = pad.index;
      this.prevPressed = pressed;
      this.smoothedSteer = 0;
      this.activeTimer = 0;
    }
    const prev = this.prevPressed;
    this.prevPressed = pressed;

    const x = pad.axes[AXIS_LEFT_X] ?? 0;
    const steerTarget =
      Math.sign(x) * Math.pow(applyDeadzone(Math.abs(x), STEER_DEADZONE), STEER_LINEARITY);
    // Keep small inputs steady, but release the old lock quickly when
    // catching a slide. Apply the speed-dependent lock after filtering.
    const rate = steerTarget * this.smoothedSteer <= 0 ? 44 : STEER_RESPONSE;
    this.smoothedSteer += (steerTarget - this.smoothedSteer) * (1 - Math.exp(-rate * dt));
    if (Math.abs(steerTarget - this.smoothedSteer) < 0.001) this.smoothedSteer = steerTarget;

    const throttle = applyDeadzone(pad.buttons[BTN_RIGHT_TRIGGER]?.value ?? 0, TRIGGER_DEADZONE);
    const brake = applyDeadzone(pad.buttons[BTN_LEFT_TRIGGER]?.value ?? 0, TRIGGER_DEADZONE);

    const inUse = steerTarget !== 0 || throttle > 0 || brake > 0;
    this.activeTimer = inUse ? ACTIVE_HOLD_S : Math.max(0, this.activeTimer - dt);

    const justPressed = (i: number) => pressed[i] && !prev[i];
    if (justPressed(BTN_RIGHT_BUMPER)) this.onShiftUp?.();
    if (justPressed(BTN_LEFT_BUMPER)) this.onShiftDown?.();
    if (justPressed(BTN_Y_TRIANGLE)) this.onDrsToggle?.();
    if (justPressed(BTN_B_CIRCLE)) this.onErsToggle?.();
    if (justPressed(BTN_SELECT)) this.onCameraToggle?.();
    if (justPressed(BTN_X_SQUARE)) this.onResetCar?.();

    return {
      connected: true,
      active: this.activeTimer > 0,
      steer: this.smoothedSteer * steeringLimit(speedKmh),
      throttle,
      brake,
    };
  }

  /** Safe to call every frame: repeats are throttled, only clearly stronger hits cut in early. */
  public rumble(weakMag: number, strongMag: number, durationMs: number): void {
    const weak = clamp(weakMag, 0, 1);
    const strong = clamp(strongMag, 0, 1);
    const peak = Math.max(weak, strong);
    if (!(peak > 0 && durationMs > 0)) return;

    const now = performance.now();
    if (
      now - this.lastRumbleMs < RUMBLE_MIN_INTERVAL_MS &&
      peak < this.lastRumbleMag + RUMBLE_OVERRIDE_STEP
    ) {
      return;
    }

    const actuator = this.findPad()?.vibrationActuator;
    if (!actuator) return;
    this.lastRumbleMs = now;
    this.lastRumbleMag = peak;

    try {
      // playEffect can throw synchronously or reject (unsupported effect, pad asleep)
      actuator
        .playEffect('dual-rumble', {
          startDelay: 0,
          duration: Math.min(durationMs, RUMBLE_MAX_DURATION_MS),
          weakMagnitude: weak,
          strongMagnitude: strong,
        })
        ?.catch(() => {});
    } catch {
      // Haptics are optional
    }
  }

  /** Keeps the current pad while it stays connected, otherwise picks the first standard one */
  private findPad(): Gamepad | null {
    if (typeof navigator === 'undefined' || typeof navigator.getGamepads !== 'function') return null;
    let pads: (Gamepad | null)[];
    try {
      pads = Array.from(navigator.getGamepads());
    } catch {
      return null; // Blocked by Permissions-Policy (e.g. embedded iframe)
    }
    const usable = pads.filter((p) => p?.connected && p.mapping === 'standard');
    return usable.find((p) => p?.index === this.padIndex) ?? usable[0] ?? null;
  }
}
