import { CarTelemetry } from './F1Physics';

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

/**
 * Build a custom PeriodicWave for one V6 cylinder bank oscillating at the crankshaft
 * frequency f_crank = RPM / 60 (75 Hz at 4,500 RPM -> 220 Hz at 13,200 RPM).
 *
 * Emphasizes:
 *  - 1x  (deep crankshaft mechanical pulse)
 *  - 3x  (primary V6 4-stroke firing frequency = 3 explosions per rev)
 *  - 6x  (2nd firing harmonic — classic Ferrari/Honda F1 rasp)
 *  - 9x & 12x (high-RPM upper exhaust edge, rolled off smoothly so it never sounds digital)
 *
 * Non-uniform per-bank harmonic phases prevent spiky sawtooth buzz and create organic
 * twin-bank combustion waveform texture.
 */
function createV6BankWave(ctx: AudioContext, phaseSeed: number): PeriodicWave {
  const numHarmonics = 19;
  const real = new Float32Array(numHarmonics + 1);
  const imag = new Float32Array(numHarmonics + 1);

  // Tailored F1 V6 harmonic envelope (index = harmonic multiple of f_crank)
  const mags: number[] = [
    0.0,  // 0: DC
    0.56, // 1x: deep crankshaft mechanical pulse
    0.26, // 2x: lower mechanical body
    1.00, // 3x: primary V6 firing order (3 firings / rev) — strongest!
    0.20, // 4x: warm exhaust body
    0.16, // 5x: mechanical grit
    0.78, // 6x: 2nd firing harmonic — signature F1 rasp
    0.13, // 7x
    0.15, // 8x
    0.50, // 9x: 3rd firing harmonic — aggressive upper bark
    0.09, // 10x
    0.07, // 11x
    0.30, // 12x: 4th firing harmonic — high-RPM screaming edge
    0.04, // 13x
    0.035,// 14x
    0.13, // 15x: 5th firing harmonic — smooth top sparkle
    0.025,// 16x
    0.018,// 17x
    0.05, // 18x: gentle upper tail
    0.012,// 19x
  ];

  for (let k = 1; k <= numHarmonics; k++) {
    const mag = mags[k] ?? 0;
    // Deterministic acoustic phase dispersion so twin banks phase organically
    const phase = phaseSeed * k * 1.17 + Math.sin(k * 2.31 + phaseSeed) * 0.9;
    real[k] = mag * Math.cos(phase);
    imag[k] = mag * Math.sin(phase);
  }

  return ctx.createPeriodicWave(real, imag);
}

/**
 * Build a 4-stroke half-order PeriodicWave oscillating at f_cycle = f_crank * 0.5
 * (full 720-degree 4-stroke combustion cycle).
 *
 * Its 3rd harmonic is 1.5x f_crank (single-bank 3-cylinder firing frequency) and its
 * 9th harmonic is 4.5x f_crank, supplying authentic V6 half-order snarl & throaty growl
 * that integer crank harmonics alone cannot produce.
 */
function createV6HalfOrderWave(ctx: AudioContext): PeriodicWave {
  const numHarmonics = 12;
  const real = new Float32Array(numHarmonics + 1);
  const imag = new Float32Array(numHarmonics + 1);

  const mags: number[] = [
    0.0,  // 0: DC
    0.22, // 0.5x f_crank: deep 4-stroke cycle rumble
    0.40, // 1.0x f_crank: crank sub-reinforcement
    0.96, // 1.5x f_crank: single-bank firing frequency (classic V6 throat!)
    0.16, // 2.0x f_crank
    0.18, // 2.5x f_crank
    0.52, // 3.0x f_crank: full-engine firing reinforcement
    0.10, // 3.5x f_crank
    0.08, // 4.0x f_crank
    0.34, // 4.5x f_crank: single-bank 3rd harmonic snarl
    0.05, // 5.0x f_crank
    0.04, // 5.5x f_crank
    0.15, // 6.0x f_crank
  ];

  for (let k = 1; k <= numHarmonics; k++) {
    const mag = mags[k] ?? 0;
    const phase = k * 0.83 + 0.4;
    real[k] = mag * Math.cos(phase);
    imag[k] = mag * Math.sin(phase);
  }

  return ctx.createPeriodicWave(real, imag);
}

/**
 * Create an asymmetric soft-clipping WaveShaper curve.
 * Driven lightly off-throttle -> clean/throaty coasting;
 * Driven hard at 100% throttle -> fierce even+odd harmonic F1 combustion bark.
 */
function createAsymmetricClipCurve(): Float32Array<ArrayBuffer> {
  const samples = 512;
  const curve = new Float32Array(new ArrayBuffer(samples * 4));
  for (let i = 0; i < samples; i++) {
    const x = (i * 2) / (samples - 1) - 1;
    if (x >= 0) {
      curve[i] = Math.tanh(x * 2.25);
    } else {
      // Softer negative half-wave knee produces rich even-harmonic exhaust warmth
      curve[i] = Math.tanh(x * 1.48) * 0.92;
    }
  }
  return curve;
}

/** Seamlessly looping pink (1/f) noise, the spectral basis of a distant stadium crowd. */
function createPinkNoiseBuffer(ctx: AudioContext, seconds: number): AudioBuffer {
  const len = Math.floor(ctx.sampleRate * seconds);
  const fade = Math.floor(ctx.sampleRate * 0.25);
  const raw = new Float32Array(len + fade);
  let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
  for (let i = 0; i < raw.length; i++) {
    // Paul Kellet's refined white -> pink filter
    const w = Math.random() * 2 - 1;
    b0 = 0.99886 * b0 + w * 0.0555179;
    b1 = 0.99332 * b1 + w * 0.0750759;
    b2 = 0.969 * b2 + w * 0.153852;
    b3 = 0.8665 * b3 + w * 0.3104856;
    b4 = 0.55 * b4 + w * 0.5329522;
    b5 = -0.7616 * b5 - w * 0.016898;
    raw[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11;
    b6 = w * 0.115926;
  }
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const data = buf.getChannelData(0);
  data.set(raw.subarray(0, len));
  // Equal-power crossfade of the overrun into the head so the loop point never clicks
  for (let i = 0; i < fade; i++) {
    const a = (i / fade) * Math.PI * 0.5;
    data[i] = raw[i] * Math.sin(a) + raw[len + i] * Math.cos(a);
  }
  return buf;
}

const SPEED_OF_SOUND = 343; // m/s
const RIVAL_FLYBY_RANGE_M = 25;
/** Ambience updates arrive every rendered frame; without one for this long (pause) the layer fades itself out. */
const AMBIENCE_HOLD_SEC = 0.25;

/**
 * Procedural Web Audio modern Formula 1 1.6L V6 Turbo-Hybrid Power Unit synthesizer
 * with dynamic 3-path exhaust resonance, load-dependent asymmetric saturation,
 * real upshift ignition-cut BRAP / downshift rev-match blips / overrun burble,
 * speed-linked straight-cut gearbox & MGU-K whine, tire scrub/lockup, kerbs, and wind.
 *
 * iOS Safari reliability guarantees:
 * - `unlockAndStart()` MUST be called SYNCHRONOUSLY inside a click/touchstart handler BEFORE any `await`!
 * - Uses `navigator.audioSession.type = 'playback'` (iOS 17+) so engine audio plays
 *   even when the iPhone side silent switch is ON.
 * - Plays a 1-sample silent buffer immediately to force iOS WebKit audio hardware wake-up.
 * - Includes a gentle compressor/limiter so sound is rich and loud on phone speakers without clipping.
 */
export class F1Audio {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private transientBus: GainNode | null = null;
  private noiseBuf: AudioBuffer | null = null;

  // V6 Twin-Bank + Half-Order Combustion Oscillators
  private oscBankA: OscillatorNode | null = null;
  private oscBankB: OscillatorNode | null = null;
  private oscHalf: OscillatorNode | null = null;
  private halfGain: GainNode | null = null;
  private jitterGain: GainNode | null = null;

  // Load-dependent asymmetric saturation stage
  private driveGain: GainNode | null = null;
  private postDriveGain: GainNode | null = null;

  // Dynamic 3-Path Exhaust Resonance Architecture
  private lowFilter: BiquadFilterNode | null = null;
  private lowGain: GainNode | null = null;
  private midFilter: BiquadFilterNode | null = null;
  private midGain: GainNode | null = null;
  private highFilter: BiquadFilterNode | null = null;
  private highGain: GainNode | null = null;

  // Gearshift ignition-cut / rev-match envelope & engine master gain
  private ignitionCutGain: GainNode | null = null;
  private engineGain: GainNode | null = null;

  // Subtle MGU-K / straight-cut gearbox whine (strictly speed-linked)
  private oscGearbox: OscillatorNode | null = null;
  private gearboxFilter: BiquadFilterNode | null = null;
  private gearboxGain: GainNode | null = null;

  // Tire scrub + lockup screech
  private tireScrubFilter: BiquadFilterNode | null = null;
  private tireScrubGain: GainNode | null = null;
  private tireLockFilter: BiquadFilterNode | null = null;
  private tireLockGain: GainNode | null = null;

  // Restrained wind & punchy kerb thuds
  private windFilter: BiquadFilterNode | null = null;
  private windGain: GainNode | null = null;
  private kerbOsc: OscillatorNode | null = null;
  private kerbGain: GainNode | null = null;

  // Gravel-trap stone spray & titanium skid-block floor scrape sparks
  private gravelFilter: BiquadFilterNode | null = null;
  private gravelGain: GainNode | null = null;
  private scrapeFilter: BiquadFilterNode | null = null;
  private scrapeGain: GainNode | null = null;
  private nextStoneTickTime = 0;

  // Wet tarmac water-spray hiss & enclosed tunnel exhaust echo (stereo ping-pong feedback delay)
  private rainSprayFilter: BiquadFilterNode | null = null;
  private rainSprayGain: GainNode | null = null;
  private tunnelWetGain: GainNode | null = null;
  private nextBottomScrapeTime = 0;
  private lastImpactId = 0;

  // AI rival Doppler fly-by (V6 harmonics + air whoosh) & grandstand crowd ambience
  private rivalOsc: OscillatorNode | null = null;
  private rivalToneFilter: BiquadFilterNode | null = null;
  private rivalWhooshFilter: BiquadFilterNode | null = null;
  private rivalGain: GainNode | null = null;
  private rivalAudible = false;
  private rivalPassSpeed = 0; // held closing speed (m/s)
  private rivalLastTime = 0;
  private crowdFilter: BiquadFilterNode | null = null;
  private crowdGain: GainNode | null = null;
  private crowdAudible = false;

  // Dynamic state tracking for real gearshift & overrun events
  private hasPrevGear = false;
  private prevGear = 1;
  private lastShiftTime = -1;
  private downshiftBlipUntil = -1;
  private lastDownshiftTime = -1;
  private downshiftChain = 0; // consecutive rapid downshifts
  private nextCrackleTime = 0;

  public enabled = true;
  private initialized = false;

  /**
   * Call SYNCHRONOUSLY inside a user gesture handler (click/pointerdown/touchstart)!
   */
  public unlockAndStart(): void {
    // Allow audio playback even when iPhone physical Silent Switch is flipped ON (iOS 17+ Safari)
    try {
      const nav = navigator as Navigator & { audioSession?: { type: string } };
      if (nav.audioSession) {
        nav.audioSession.type = 'playback';
      }
    } catch {
      // Ignore on browsers without AudioSession API
    }

    if (this.initialized) {
      if (this.ctx && this.ctx.state !== 'running') {
        void this.ctx.resume();
      }
      return;
    }

    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    const ctx = new AudioCtx();
    this.ctx = ctx;

    // Immediate 1-sample buffer trigger to unlock iOS Safari audio output hardware
    try {
      const silentBuf = ctx.createBuffer(1, 1, 22050);
      const silentSrc = ctx.createBufferSource();
      silentSrc.buffer = silentBuf;
      silentSrc.connect(ctx.destination);
      silentSrc.start(0);
    } catch {
      // Safe fallback
    }

    if (ctx.state === 'suspended') {
      void ctx.resume();
    }

    // Master dynamics compressor / phone-speaker protector
    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.value = -11;
    compressor.knee.value = 14;
    compressor.ratio.value = 5;
    compressor.attack.value = 0.004;
    compressor.release.value = 0.085;
    compressor.connect(ctx.destination);

    const master = ctx.createGain();
    master.gain.value = this.enabled ? 0.62 : 0;
    master.connect(compressor);
    this.masterGain = master;

    // Dedicated bus for shift pops, downshift barks & off-throttle overrun crackles
    const transientBus = ctx.createGain();
    transientBus.gain.value = 0.95;
    transientBus.connect(master);
    this.transientBus = transientBus;

    // --- 1. Custom V6 Twin-Bank Combustion Oscillators (PeriodicWave) ---
    const waveBankA = createV6BankWave(ctx, 0.35);
    const waveBankB = createV6BankWave(ctx, 1.92);
    const waveHalf = createV6HalfOrderWave(ctx);

    const oscBankA = ctx.createOscillator();
    oscBankA.setPeriodicWave(waveBankA);
    oscBankA.frequency.value = 75;

    const oscBankB = ctx.createOscillator();
    oscBankB.setPeriodicWave(waveBankB);
    oscBankB.frequency.value = 75 * 1.0042;

    const oscHalf = ctx.createOscillator();
    oscHalf.setPeriodicWave(waveHalf);
    oscHalf.frequency.value = 37.5;

    const bankAGain = ctx.createGain();
    bankAGain.gain.value = 0.56;
    const bankBGain = ctx.createGain();
    bankBGain.gain.value = 0.54;
    const halfGain = ctx.createGain();
    halfGain.gain.value = 0.40;

    // Very subtle mechanical micro-jitter on Bank B so combustion breathes organically
    const jitterLfo = ctx.createOscillator();
    jitterLfo.type = 'triangle';
    jitterLfo.frequency.value = 18.7;
    const jitterGain = ctx.createGain();
    jitterGain.gain.value = 0.35;
    jitterLfo.connect(jitterGain).connect(oscBankB.frequency);

    // --- 2. Load-Dependent Asymmetric Soft-Clipping Saturation ---
    const driveGain = ctx.createGain();
    driveGain.gain.value = 0.55;

    const shaper = ctx.createWaveShaper();
    shaper.curve = createAsymmetricClipCurve();
    shaper.oversample = '2x';

    // Strip any DC offset created by asymmetric clipping
    const dcBlock = ctx.createBiquadFilter();
    dcBlock.type = 'highpass';
    dcBlock.frequency.value = 38;
    dcBlock.Q.value = 0.7;

    const postDriveGain = ctx.createGain();
    postDriveGain.gain.value = 0.92;

    oscBankA.connect(bankAGain).connect(driveGain);
    oscBankB.connect(bankBGain).connect(driveGain);
    oscHalf.connect(halfGain).connect(driveGain);
    driveGain.connect(shaper).connect(dcBlock).connect(postDriveGain);

    // --- 3. Dynamic 3-Path Exhaust Resonance Architecture ---
    // Path 1: Low Chest Rumble (260-420 Hz)
    const lowFilter = ctx.createBiquadFilter();
    lowFilter.type = 'lowpass';
    lowFilter.frequency.value = 280;
    lowFilter.Q.value = 1.15;
    const lowGain = ctx.createGain();
    lowGain.gain.value = 0.45;

    // Path 2: Mid Exhaust Growl (600-1450 Hz) — scales aggressively with throttle load!
    const midFilter = ctx.createBiquadFilter();
    midFilter.type = 'bandpass';
    midFilter.frequency.value = 720;
    midFilter.Q.value = 1.15;
    const midGain = ctx.createGain();
    midGain.gain.value = 0.22;

    // Path 3: High RPM Scream (1900-3600 Hz) — swells smoothly above 8,500 RPM!
    const highFilter = ctx.createBiquadFilter();
    highFilter.type = 'bandpass';
    highFilter.frequency.value = 2050;
    highFilter.Q.value = 1.5;
    const highGain = ctx.createGain();
    highGain.gain.value = 0.04;

    // Warm speaker-friendly exhaust body shelf + ignition-cut envelope node
    const exhaustBody = ctx.createBiquadFilter();
    exhaustBody.type = 'lowshelf';
    exhaustBody.frequency.value = 220;
    exhaustBody.gain.value = 3.5;

    const ignitionCutGain = ctx.createGain();
    ignitionCutGain.gain.value = 1.0;

    const engineGain = ctx.createGain();
    engineGain.gain.value = 0.42;

    postDriveGain.connect(lowFilter).connect(lowGain).connect(exhaustBody);
    postDriveGain.connect(midFilter).connect(midGain).connect(exhaustBody);
    postDriveGain.connect(highFilter).connect(highGain).connect(exhaustBody);
    exhaustBody.connect(ignitionCutGain).connect(engineGain).connect(master);

    // --- 4. Subtle MGU-K / Straight-Cut Gearbox Whine (strictly speed-linked) ---
    const oscGearbox = ctx.createOscillator();
    oscGearbox.type = 'triangle';
    oscGearbox.frequency.value = 420;
    const gearboxFilter = ctx.createBiquadFilter();
    gearboxFilter.type = 'lowpass';
    gearboxFilter.frequency.value = 2400;
    gearboxFilter.Q.value = 0.7;
    const gearboxGain = ctx.createGain();
    gearboxGain.gain.value = 0;
    oscGearbox.connect(gearboxFilter).connect(gearboxGain).connect(master);

    // --- Shared white noise buffer for pops, overrun crackles, tire slip & wind ---
    const noiseLen = ctx.sampleRate * 2;
    const noiseBuf = ctx.createBuffer(1, noiseLen, ctx.sampleRate);
    const data = noiseBuf.getChannelData(0);
    for (let i = 0; i < noiseLen; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    this.noiseBuf = noiseBuf;

    const mkLoopNoise = () => {
      const src = ctx.createBufferSource();
      src.buffer = noiseBuf;
      src.loop = true;
      src.start();
      return src;
    };

    // --- 5. Tire Lateral Scrub, Front Lockup Screech, Restrained Wind & Kerbs ---
    const tireScrubFilter = ctx.createBiquadFilter();
    tireScrubFilter.type = 'bandpass';
    tireScrubFilter.frequency.value = 900;
    tireScrubFilter.Q.value = 3.8;
    const tireScrubGain = ctx.createGain();
    tireScrubGain.gain.value = 0;
    mkLoopNoise().connect(tireScrubFilter).connect(tireScrubGain).connect(master);

    const tireLockFilter = ctx.createBiquadFilter();
    tireLockFilter.type = 'bandpass';
    tireLockFilter.frequency.value = 1750;
    tireLockFilter.Q.value = 7.5;
    const tireLockGain = ctx.createGain();
    tireLockGain.gain.value = 0;
    mkLoopNoise().connect(tireLockFilter).connect(tireLockGain).connect(master);

    const windFilter = ctx.createBiquadFilter();
    windFilter.type = 'bandpass';
    windFilter.frequency.value = 480;
    windFilter.Q.value = 0.55;
    const windGain = ctx.createGain();
    windGain.gain.value = 0;
    mkLoopNoise().connect(windFilter).connect(windGain).connect(master);

    const kerbOsc = ctx.createOscillator();
    kerbOsc.type = 'square';
    kerbOsc.frequency.value = 48;
    const kerbFilter = ctx.createBiquadFilter();
    kerbFilter.type = 'lowpass';
    kerbFilter.frequency.value = 155;
    kerbFilter.Q.value = 2.2;
    const kerbGain = ctx.createGain();
    kerbGain.gain.value = 0;
    kerbOsc.connect(kerbFilter).connect(kerbGain).connect(master);

    // Gravel trap: crunchy high-frequency stone spray against floor & sidepods
    const gravelHp = ctx.createBiquadFilter();
    gravelHp.type = 'highpass';
    gravelHp.frequency.value = 1300;
    gravelHp.Q.value = 0.7;
    const gravelFilter = ctx.createBiquadFilter();
    gravelFilter.type = 'bandpass';
    gravelFilter.frequency.value = 3000;
    gravelFilter.Q.value = 0.9;
    const gravelGain = ctx.createGain();
    gravelGain.gain.value = 0;
    mkLoopNoise().connect(gravelHp).connect(gravelFilter).connect(gravelGain).connect(master);

    // Titanium skid-block scrape: bright metallic sizzle
    const scrapeHp = ctx.createBiquadFilter();
    scrapeHp.type = 'highpass';
    scrapeHp.frequency.value = 2600;
    scrapeHp.Q.value = 0.8;
    const scrapeFilter = ctx.createBiquadFilter();
    scrapeFilter.type = 'bandpass';
    scrapeFilter.frequency.value = 4800;
    scrapeFilter.Q.value = 2.6;
    const scrapeGain = ctx.createGain();
    scrapeGain.gain.value = 0;
    mkLoopNoise().connect(scrapeHp).connect(scrapeFilter).connect(scrapeGain).connect(master);

    // Wet tarmac water spray: broadband hiss of tires slicing standing water + rooster-tail mist
    const rainSprayHp = ctx.createBiquadFilter();
    rainSprayHp.type = 'highpass';
    rainSprayHp.frequency.value = 700;
    rainSprayHp.Q.value = 0.6;
    const rainSprayFilter = ctx.createBiquadFilter();
    rainSprayFilter.type = 'bandpass';
    rainSprayFilter.frequency.value = 1800;
    rainSprayFilter.Q.value = 0.75;
    const rainSprayGain = ctx.createGain();
    rainSprayGain.gain.value = 0;
    mkLoopNoise().connect(rainSprayHp).connect(rainSprayFilter).connect(rainSprayGain).connect(master);

    // Tunnel exhaust echo: 42ms stereo ping-pong feedback delay fed from the exhaust bus,
    // damped in the loop so the concrete-wall slapback stays warm rather than metallic
    const tunnelDelayL = ctx.createDelay(0.2);
    tunnelDelayL.delayTime.value = 0.042;
    const tunnelDelayR = ctx.createDelay(0.2);
    tunnelDelayR.delayTime.value = 0.042;
    const tunnelDampL = ctx.createBiquadFilter();
    tunnelDampL.type = 'lowpass';
    tunnelDampL.frequency.value = 2600;
    const tunnelDampR = ctx.createBiquadFilter();
    tunnelDampR.type = 'lowpass';
    tunnelDampR.frequency.value = 2600;
    const tunnelFbL = ctx.createGain();
    tunnelFbL.gain.value = 0.42;
    const tunnelFbR = ctx.createGain();
    tunnelFbR.gain.value = 0.42;
    const tunnelMerger = ctx.createChannelMerger(2);
    const tunnelWetGain = ctx.createGain();
    tunnelWetGain.gain.value = 0;
    engineGain.connect(tunnelDelayL);
    tunnelDelayL.connect(tunnelDampL).connect(tunnelFbL).connect(tunnelDelayR);
    tunnelDelayR.connect(tunnelDampR).connect(tunnelFbR).connect(tunnelDelayL);
    tunnelDelayL.connect(tunnelMerger, 0, 0);
    tunnelDelayR.connect(tunnelMerger, 0, 1);
    tunnelMerger.connect(tunnelWetGain).connect(master);

    // AI rival fly-by: V6 bank + air whoosh, both band-passed and Doppler-shifted in updateRivalFlyby()
    const rivalOsc = ctx.createOscillator();
    rivalOsc.setPeriodicWave(waveBankB);
    rivalOsc.frequency.value = 160;
    const rivalToneFilter = ctx.createBiquadFilter();
    rivalToneFilter.type = 'bandpass';
    rivalToneFilter.frequency.value = 900;
    rivalToneFilter.Q.value = 0.9;
    const rivalWhooshFilter = ctx.createBiquadFilter();
    rivalWhooshFilter.type = 'bandpass';
    rivalWhooshFilter.frequency.value = 700;
    rivalWhooshFilter.Q.value = 0.8;
    const rivalWhooshMix = ctx.createGain();
    rivalWhooshMix.gain.value = 0.6;
    const rivalGain = ctx.createGain();
    rivalGain.gain.value = 0;
    rivalOsc.connect(rivalToneFilter).connect(rivalGain);
    mkLoopNoise().connect(rivalWhooshFilter).connect(rivalWhooshMix).connect(rivalGain);
    rivalGain.connect(master);

    // Grandstand crowd: low-passed pink noise with a vocal-range lift and a slow, uneven cheer swell
    const crowdSrc = ctx.createBufferSource();
    crowdSrc.buffer = createPinkNoiseBuffer(ctx, 5);
    crowdSrc.loop = true;
    const crowdHp = ctx.createBiquadFilter();
    crowdHp.type = 'highpass';
    crowdHp.frequency.value = 180;
    const crowdVoice = ctx.createBiquadFilter();
    crowdVoice.type = 'peaking';
    crowdVoice.frequency.value = 620;
    crowdVoice.Q.value = 0.8;
    crowdVoice.gain.value = 7;
    const crowdFilter = ctx.createBiquadFilter();
    crowdFilter.type = 'lowpass';
    crowdFilter.frequency.value = 800;
    crowdFilter.Q.value = 0.5;
    const crowdSwell = ctx.createGain();
    crowdSwell.gain.value = 0.8;
    const crowdGain = ctx.createGain();
    crowdGain.gain.value = 0;
    crowdSrc.connect(crowdHp).connect(crowdVoice).connect(crowdFilter).connect(crowdSwell).connect(crowdGain);
    crowdGain.connect(master);
    for (const [hz, depth] of [[0.43, 0.13], [1.7, 0.07]]) {
      const lfo = ctx.createOscillator();
      lfo.frequency.value = hz;
      const lfoDepth = ctx.createGain();
      lfoDepth.gain.value = depth;
      lfo.connect(lfoDepth).connect(crowdSwell.gain);
      lfo.start();
    }

    // Start all continuous sources synchronously
    rivalOsc.start();
    crowdSrc.start();
    oscBankA.start();
    oscBankB.start();
    oscHalf.start();
    jitterLfo.start();
    oscGearbox.start();
    kerbOsc.start();

    this.oscBankA = oscBankA;
    this.oscBankB = oscBankB;
    this.oscHalf = oscHalf;
    this.halfGain = halfGain;
    this.jitterGain = jitterGain;
    this.driveGain = driveGain;
    this.postDriveGain = postDriveGain;
    this.lowFilter = lowFilter;
    this.lowGain = lowGain;
    this.midFilter = midFilter;
    this.midGain = midGain;
    this.highFilter = highFilter;
    this.highGain = highGain;
    this.ignitionCutGain = ignitionCutGain;
    this.engineGain = engineGain;
    this.oscGearbox = oscGearbox;
    this.gearboxFilter = gearboxFilter;
    this.gearboxGain = gearboxGain;
    this.tireScrubFilter = tireScrubFilter;
    this.tireScrubGain = tireScrubGain;
    this.tireLockFilter = tireLockFilter;
    this.tireLockGain = tireLockGain;
    this.windFilter = windFilter;
    this.windGain = windGain;
    this.kerbOsc = kerbOsc;
    this.kerbGain = kerbGain;
    this.gravelFilter = gravelFilter;
    this.gravelGain = gravelGain;
    this.scrapeFilter = scrapeFilter;
    this.scrapeGain = scrapeGain;
    this.rainSprayFilter = rainSprayFilter;
    this.rainSprayGain = rainSprayGain;
    this.tunnelWetGain = tunnelWetGain;
    this.rivalOsc = rivalOsc;
    this.rivalToneFilter = rivalToneFilter;
    this.rivalWhooshFilter = rivalWhooshFilter;
    this.rivalGain = rivalGain;
    this.crowdFilter = crowdFilter;
    this.crowdGain = crowdGain;
    this.initialized = true;
  }

  public ensureResumed(): void {
    if (this.ctx && this.ctx.state !== 'running') {
      void this.ctx.resume();
    }
  }

  public setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) {
      this.hasPrevGear = false;
    }
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(enabled ? 0.62 : 0, this.ctx.currentTime, 0.04);
    }
  }

  /**
   * F1 TV broadcast race-start tone: 620 Hz 110ms beep per red light, crisp 1040 Hz 220ms on LIGHTS OUT.
   */
  public playStartBeep(lightsOut = false): void {
    if (!this.initialized || !this.ctx || !this.transientBus || !this.enabled) return;
    const ctx = this.ctx;
    const start = ctx.currentTime + 0.005;
    const freq = lightsOut ? 1040 : 620;
    const dur = lightsOut ? 0.22 : 0.11;
    const peak = lightsOut ? 0.3 : 0.24;
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.value = freq;
    const env = ctx.createGain();
    // Flat-topped broadcast tone with ~5ms click-free attack/release
    env.gain.setValueAtTime(0, start);
    env.gain.linearRampToValueAtTime(peak, start + 0.005);
    env.gain.setValueAtTime(peak, start + dur - 0.006);
    env.gain.linearRampToValueAtTime(0, start + dur);
    osc.connect(env).connect(this.transientBus);
    osc.start(start);
    osc.stop(start + dur + 0.02);
    osc.onended = () => {
      osc.disconnect();
      env.disconnect();
    };
  }

  /**
   * Upshift: sharp 45ms ignition-cut torque dip + low-mid exhaust "BRAP" pop burst.
   */
  private triggerUpshiftCutAndPop(now: number, load: number): void {
    if (!this.ctx || !this.ignitionCutGain || !this.transientBus || !this.noiseBuf) return;

    // 1. Sharp 45ms ignition-cut dip on engine bus with crisp re-engagement punch
    const ig = this.ignitionCutGain.gain;
    ig.cancelScheduledValues(now);
    ig.setValueAtTime(1.0, now);
    ig.linearRampToValueAtTime(0.16, now + 0.007);
    ig.setValueAtTime(0.16, now + 0.038);
    ig.linearRampToValueAtTime(1.14, now + 0.052);
    ig.setTargetAtTime(1.0, now + 0.056, 0.025);

    const intensity = clamp(0.45 + load * 0.55, 0.45, 1.0);

    // 2. Low-mid exhaust pop burst (filtered noise transient)
    const noiseSrc = this.ctx.createBufferSource();
    noiseSrc.buffer = this.noiseBuf;
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(420, now);
    bp.frequency.exponentialRampToValueAtTime(210, now + 0.068);
    bp.Q.value = 1.65;

    const env = this.ctx.createGain();
    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(0.42 * intensity, now + 0.005);
    env.gain.exponentialRampToValueAtTime(0.0001, now + 0.072);

    noiseSrc.connect(bp).connect(env).connect(this.transientBus);
    const offset = Math.random() * Math.max(0.1, this.noiseBuf.duration - 0.12);
    noiseSrc.start(now, offset, 0.08);
    noiseSrc.onended = () => {
      noiseSrc.disconnect();
      bp.disconnect();
      env.disconnect();
    };

    // 3. Chest-thumping low exhaust pressure pop pulse
    const popOsc = this.ctx.createOscillator();
    popOsc.type = 'triangle';
    popOsc.frequency.setValueAtTime(148, now);
    popOsc.frequency.exponentialRampToValueAtTime(62, now + 0.055);

    const popEnv = this.ctx.createGain();
    popEnv.gain.setValueAtTime(0.0001, now);
    popEnv.gain.linearRampToValueAtTime(0.32 * intensity, now + 0.004);
    popEnv.gain.exponentialRampToValueAtTime(0.0001, now + 0.06);

    popOsc.connect(popEnv).connect(this.transientBus);
    popOsc.start(now);
    popOsc.stop(now + 0.065);
    popOsc.onended = () => {
      popOsc.disconnect();
      popEnv.disconnect();
    };
  }

  /**
   * Downshift: punchy 75ms rev-match throttle blip (formant/gain swell + crisp bark).
   */
  private triggerDownshiftBlip(now: number, rpmNorm: number): void {
    if (!this.ctx || !this.ignitionCutGain || !this.transientBus || !this.noiseBuf) return;

    this.downshiftBlipUntil = now + 0.078;

    // Brief 75ms engine swell for rev-match blip
    const ig = this.ignitionCutGain.gain;
    ig.cancelScheduledValues(now);
    ig.setValueAtTime(1.0, now);
    ig.linearRampToValueAtTime(1.32, now + 0.015);
    ig.linearRampToValueAtTime(1.18, now + 0.048);
    ig.setTargetAtTime(1.0, now + 0.055, 0.025);

    // Crisp mid-exhaust rev-match bark transient
    const noiseSrc = this.ctx.createBufferSource();
    noiseSrc.buffer = this.noiseBuf;
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(680 + rpmNorm * 420, now);
    bp.frequency.exponentialRampToValueAtTime(340 + rpmNorm * 180, now + 0.072);
    bp.Q.value = 2.1;

    const env = this.ctx.createGain();
    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(0.24, now + 0.008);
    env.gain.exponentialRampToValueAtTime(0.0001, now + 0.075);

    noiseSrc.connect(bp).connect(env).connect(this.transientBus);
    const offset = Math.random() * Math.max(0.1, this.noiseBuf.duration - 0.12);
    noiseSrc.start(now, offset, 0.082);
    noiseSrc.onended = () => {
      noiseSrc.disconnect();
      bp.disconnect();
      env.disconnect();
    };
  }

  /**
   * Rapid high-RPM downshifts: a short volley of unburnt-fuel exhaust pops, each a filtered noise crack
   * over a sub-bass thump. Every further downshift in quick succession adds pops and punch.
   */
  private triggerDownshiftPops(now: number, rpmNorm: number, throttle: number, chain: number): void {
    const heat = clamp((rpmNorm - 0.32) / 0.28, 0, 1);
    if (heat <= 0) return;
    const amp = (0.45 + heat * 0.3 + chain * 0.1) * (1 - throttle * 0.6);
    const pops = 2 + Math.round(heat * 1.5) + Math.min(chain, 2);

    let st = now + 0.035; // land just behind the rev-match bark
    for (let i = 0; i < pops; i++) {
      const decay = 1 - (i / pops) * 0.5;
      const peak = amp * decay * (0.75 + Math.random() * 0.5);
      const f = 340 + Math.random() * 460;
      this.playNoiseBurst(st, 0.022 + Math.random() * 0.02, 'bandpass', f, f * 0.55, 1.6, 0.85 * peak);
      this.playNoiseBurst(st, 0.009, 'bandpass', 2100 + Math.random() * 900, 1500, 1.2, 0.26 * peak);
      if (i % 2 === 0) this.playToneSweep(st, 'sine', 125, 48, 0.055, 0.4 * peak);
      st += 0.026 + Math.random() * 0.04;
    }
    // The regular overrun burble picks up once the volley is done
    this.nextCrackleTime = Math.max(this.nextCrackleTime, st + 0.03);
  }

  /**
   * Subtle off-throttle exhaust overrun crackle / burble pulse (like F1 overrun decel).
   */
  private triggerOverrunCrackle(now: number, intensity: number): void {
    if (!this.ctx || !this.transientBus || !this.noiseBuf) return;

    const firePop = (startTime: number, ampScale: number) => {
      if (!this.ctx || !this.transientBus || !this.noiseBuf) return;
      const dur = 0.024 + Math.random() * 0.026;
      const noiseSrc = this.ctx.createBufferSource();
      noiseSrc.buffer = this.noiseBuf;

      const bp = this.ctx.createBiquadFilter();
      bp.type = 'bandpass';
      const baseFreq = 210 + Math.random() * 270;
      bp.frequency.setValueAtTime(baseFreq, startTime);
      bp.frequency.exponentialRampToValueAtTime(baseFreq * 0.65, startTime + dur);
      bp.Q.value = 2.2 + Math.random() * 2.2;

      const env = this.ctx.createGain();
      const peak = (0.08 + Math.random() * 0.08) * intensity * ampScale;
      env.gain.setValueAtTime(0.0001, startTime);
      env.gain.linearRampToValueAtTime(peak, startTime + 0.0035);
      env.gain.exponentialRampToValueAtTime(0.0001, startTime + dur);

      noiseSrc.connect(bp).connect(env).connect(this.transientBus);
      const offset = Math.random() * Math.max(0.1, this.noiseBuf.duration - 0.1);
      noiseSrc.start(startTime, offset, dur + 0.008);
      noiseSrc.onended = () => {
        noiseSrc.disconnect();
        bp.disconnect();
        env.disconnect();
      };
    };

    firePop(now, 1.0);
    // Occasional fast double-flutter for organic exhaust burble cadence
    if (Math.random() < 0.38) {
      firePop(now + 0.02 + Math.random() * 0.015, 0.65);
    }
  }

  /** One-shot filtered noise burst on the transient bus (auto-disconnects). */
  private playNoiseBurst(
    start: number,
    dur: number,
    type: BiquadFilterType,
    freq: number,
    freqEnd: number,
    q: number,
    peak: number
  ): void {
    if (!this.ctx || !this.transientBus || !this.noiseBuf) return;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    const filt = this.ctx.createBiquadFilter();
    filt.type = type;
    filt.frequency.setValueAtTime(freq, start);
    filt.frequency.exponentialRampToValueAtTime(Math.max(20, freqEnd), start + dur);
    filt.Q.value = q;
    const env = this.ctx.createGain();
    env.gain.setValueAtTime(0.0001, start);
    env.gain.linearRampToValueAtTime(Math.max(0.0002, peak), start + Math.min(0.004, dur * 0.2));
    env.gain.exponentialRampToValueAtTime(0.0001, start + dur);
    src.connect(filt).connect(env).connect(this.transientBus);
    const offset = Math.random() * Math.max(0.1, this.noiseBuf.duration - dur - 0.05);
    src.start(start, offset, dur + 0.01);
    src.onended = () => {
      src.disconnect();
      filt.disconnect();
      env.disconnect();
    };
  }

  /** One-shot pitch-swept oscillator on the transient bus (auto-disconnects). */
  private playToneSweep(start: number, type: OscillatorType, f0: number, f1: number, dur: number, peak: number): void {
    if (!this.ctx || !this.transientBus) return;
    const osc = this.ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(f0, start);
    osc.frequency.exponentialRampToValueAtTime(Math.max(20, f1), start + dur);
    const env = this.ctx.createGain();
    env.gain.setValueAtTime(0.0001, start);
    env.gain.linearRampToValueAtTime(Math.max(0.0002, peak), start + 0.004);
    env.gain.exponentialRampToValueAtTime(0.0001, start + dur);
    osc.connect(env).connect(this.transientBus);
    osc.start(start);
    osc.stop(start + dur + 0.02);
    osc.onended = () => {
      osc.disconnect();
      env.disconnect();
    };
  }

  /**
   * Barrier impact: deep low-frequency thump + carbon-fibre shatter/crunch + brief metallic rattle,
   * all scaled by impact severity (0..1).
   */
  private triggerCrash(now: number, severity: number): void {
    const sev = clamp(Number.isFinite(severity) ? severity : 0, 0, 1);
    const amp = 0.3 + sev * 0.7;

    // 1. Deep barrier thump (chest-hit sine drop + low noise body)
    const thumpDur = 0.28 + sev * 0.4;
    this.playToneSweep(now, 'sine', 96 + sev * 20, 30, thumpDur, 0.95 * amp);
    this.playToneSweep(now, 'triangle', 190, 55, thumpDur * 0.5, 0.35 * amp);
    this.playNoiseBurst(now, 0.12 + sev * 0.22, 'lowpass', 520, 140, 0.9, 0.7 * amp);

    // 2. Carbon-fibre shatter / crunch: bright broadband burst + scattered splinter cracks
    this.playNoiseBurst(now + 0.004, 0.1 + sev * 0.2, 'bandpass', 3400, 1700, 0.7, 0.62 * amp);
    const shards = 4 + Math.round(sev * 10);
    for (let i = 0; i < shards; i++) {
      const st = now + 0.01 + Math.random() * (0.08 + sev * 0.28);
      const f = 1800 + Math.random() * 4200;
      this.playNoiseBurst(st, 0.012 + Math.random() * 0.03, 'bandpass', f, f * 0.7, 3 + Math.random() * 4, (0.18 + Math.random() * 0.22) * amp);
    }

    // 3. Brief metallic rattle: inharmonic ringing partials + loose-part ticks
    const partials = [523, 1187, 1913, 2741];
    for (let i = 0; i < partials.length; i++) {
      const f = partials[i] * (0.94 + Math.random() * 0.12);
      this.playToneSweep(now + 0.02 + i * 0.006, 'triangle', f, f * 0.97, 0.18 + sev * 0.3, (0.07 - i * 0.012) * amp);
    }
    const ticks = 3 + Math.round(sev * 7);
    for (let i = 0; i < ticks; i++) {
      const st = now + 0.08 + Math.random() * (0.25 + sev * 0.45);
      const f = 2600 + Math.random() * 2600;
      this.playNoiseBurst(st, 0.018 + Math.random() * 0.02, 'bandpass', f, f, 9, (0.08 + Math.random() * 0.1) * amp);
    }
  }

  /**
   * Glides an ambience layer to `level`, then pre-schedules its own fade to true zero in case updates stop.
   * Each call replaces the fade scheduled by the one before.
   */
  private driveAmbience(gain: AudioParam, level: number, now: number, tc: number): void {
    const fadeAt = level > 0 ? now + AMBIENCE_HOLD_SEC : now;
    gain.cancelScheduledValues(now);
    if (level > 0) gain.setTargetAtTime(level, now, tc);
    gain.setTargetAtTime(0, fadeAt, tc);
    gain.setValueAtTime(0, fadeAt + tc * 10);
  }

  /**
   * Doppler pass-by of the nearest AI car; call every frame. Silent beyond 25 m.
   * @param nearestDistMeters distance to the nearest rival (Infinity when there is none)
   * @param closingSpeedMps rate the gap is shrinking: positive = approaching, negative = receding
   * @param rivalRpmNorm rival engine speed, 0 = idle .. 1 = limiter
   */
  public updateRivalFlyby(nearestDistMeters: number, closingSpeedMps: number, rivalRpmNorm: number): void {
    if (!this.initialized || !this.ctx || !this.enabled || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const prox = clamp(1 - (nearestDistMeters >= 0 ? nearestDistMeters : Infinity) / RIVAL_FLYBY_RANGE_M, 0, 1);
    if (prox <= 0) {
      if (this.rivalAudible) this.driveAmbience(this.rivalGain!.gain, 0, now, 0.06);
      this.rivalAudible = false;
      this.rivalPassSpeed = 0;
      return;
    }

    const closing = clamp(Number.isFinite(closingSpeedMps) ? closingSpeedMps : 0, -120, 120);
    const rpmNorm = clamp(Number.isFinite(rivalRpmNorm) ? rivalRpmNorm : 0.7, 0, 1);

    // Closing speed crosses zero at the exact moment of the pass, so hold its recent peak for loudness
    const dt = this.rivalAudible ? Math.max(0, now - this.rivalLastTime) : 0;
    this.rivalPassSpeed = Math.max(Math.abs(closing), this.rivalPassSpeed * Math.exp(-dt / 0.7));
    this.rivalLastTime = now;

    const doppler = SPEED_OF_SOUND / (SPEED_OF_SOUND - closing);
    const fCrank = (75 + rpmNorm * 145) * doppler;
    const tc = this.rivalAudible ? 0.035 : 0.001; // no audible pitch glide from the previous rival
    this.rivalOsc!.frequency.setTargetAtTime(fCrank, now, tc);
    this.rivalToneFilter!.frequency.setTargetAtTime(fCrank * 4.5, now, tc);
    this.rivalWhooshFilter!.frequency.setTargetAtTime((450 + prox * 900) * doppler, now, tc);

    // A rival merely sitting alongside is a murmur; a fast pass swells
    const rush = clamp(this.rivalPassSpeed / 22, 0, 1);
    this.driveAmbience(this.rivalGain!.gain, Math.pow(prox, 1.5) * (0.12 + rush * 0.88) * 0.5, now, 0.04);
    this.rivalAudible = true;
  }

  /**
   * Grandstand cheer when blasting past at speed; call every frame. Silent below 100 km/h.
   * @param nearGrandstandIntensity 0 = no stand nearby .. 1 = right in front of the main grandstand
   */
  public updateCrowdAmbience(nearGrandstandIntensity: number, speedKmh: number): void {
    if (!this.initialized || !this.ctx || !this.enabled || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const near = clamp(Number.isFinite(nearGrandstandIntensity) ? nearGrandstandIntensity : 0, 0, 1);
    const pace = clamp(((Number.isFinite(speedKmh) ? speedKmh : 0) - 100) / 180, 0, 1);
    const excitement = near * pace * pace * (3 - 2 * pace);
    if (excitement <= 0) {
      if (this.crowdAudible) this.driveAmbience(this.crowdGain!.gain, 0, now, 0.35);
      this.crowdAudible = false;
      return;
    }
    // A louder crowd is also a brighter one
    this.crowdFilter!.frequency.setTargetAtTime(700 + excitement * 800, now, 0.2);
    this.driveAmbience(this.crowdGain!.gain, excitement * 0.16, now, 0.22);
    this.crowdAudible = true;
  }

  public update(t: CarTelemetry): void {
    // Track impact ids even while muted so stale crashes never replay on unmute
    const impact = t.damage ? t.damage.lastImpact : null;
    const newImpact = impact && impact.id !== this.lastImpactId ? impact : null;
    if (impact) this.lastImpactId = impact.id;

    if (!this.initialized || !this.ctx || !this.enabled) return;
    if (this.ctx.state !== 'running') return;

    const now = this.ctx.currentTime;
    const maxRpm = Math.max(8000, Number.isFinite(t.maxRpm) ? t.maxRpm : 13200);
    const rpm = clamp(Number.isFinite(t.rpm) ? t.rpm : 4500, 2200, maxRpm + 800);
    const rpmNorm = clamp((rpm - 4500) / (maxRpm - 4500), 0, 1);
    const throttle = clamp(Number.isFinite(t.throttleApplied) ? t.throttleApplied : 0, 0, 1);
    const brake = clamp(Number.isFinite(t.brakeApplied) ? t.brakeApplied : 0, 0, 1);
    const speedMs = Math.max(0, Number.isFinite(t.speedMs) ? t.speedMs : 0);
    const speedKmh = Math.max(0, Number.isFinite(t.speedKmh) ? t.speedKmh : 0);
    const gear = t.gear;

    // --- Real Gearshift Detection (Upshift BRAP Cut / Downshift Rev-Match Blip) ---
    if (!this.hasPrevGear) {
      this.prevGear = gear;
      this.hasPrevGear = true;
    } else if (gear !== this.prevGear) {
      if (now - this.lastShiftTime > 0.06) {
        if (gear > this.prevGear && this.prevGear >= 1) {
          this.triggerUpshiftCutAndPop(now, throttle);
          this.lastShiftTime = now;
        } else if (gear < this.prevGear && gear >= 1) {
          const rapid = this.lastDownshiftTime >= 0 && now - this.lastDownshiftTime < 0.5;
          this.downshiftChain = rapid ? Math.min(3, this.downshiftChain + 1) : 0;
          this.lastDownshiftTime = now;
          this.triggerDownshiftBlip(now, rpmNorm);
          this.triggerDownshiftPops(now, rpmNorm, throttle, this.downshiftChain);
          this.lastShiftTime = now;
        }
      }
      this.prevGear = gear;
    }

    // Active rev-match blip contribution (decays cleanly over ~75ms)
    const blipEnv =
      now < this.downshiftBlipUntil ? clamp((this.downshiftBlipUntil - now) / 0.078, 0, 1) : 0;
    const effLoad = clamp(Math.max(throttle, blipEnv * 0.92), 0, 1);

    // --- Off-Throttle Exhaust Overrun Burble / Crackle ---
    if (throttle < 0.08 && rpm > 6800 && gear >= 1 && now >= this.nextCrackleTime) {
      const overrunIntensity = clamp((rpm - 6800) / (maxRpm - 6800), 0.15, 1.0);
      this.triggerOverrunCrackle(now, overrunIntensity);
      const minInterval = 0.048 + (1 - overrunIntensity) * 0.045;
      this.nextCrackleTime = now + minInterval + Math.random() * 0.075;
    }

    // --- 1. Twin-Bank V6 Crankshaft & Half-Order Pitch Tracking ---
    // Crankshaft frequency f_crank = RPM / 60 (75 Hz @ 4,500 RPM -> 220 Hz @ 13,200 RPM)
    const fCrank = rpm / 60;
    this.oscBankA!.frequency.setTargetAtTime(fCrank, now, 0.012);
    // ~0.42% detune between Bank A & Bank B for authentic twin-bank V6 phasing
    this.oscBankB!.frequency.setTargetAtTime(fCrank * 1.0042, now, 0.012);
    // 4-stroke cycle half-order oscillator (generates 1.5x single-bank & 4.5x snarl)
    this.oscHalf!.frequency.setTargetAtTime(fCrank * 0.5, now, 0.012);

    // Half-order growl is fullest at low/mid RPM and under throttle load
    const halfLevel = 0.34 + effLoad * 0.14 - rpmNorm * 0.10;
    this.halfGain!.gain.setTargetAtTime(clamp(halfLevel, 0.22, 0.50), now, 0.02);

    // Subtle combustion jitter (slightly livelier at idle and full load)
    this.jitterGain!.gain.setTargetAtTime(0.28 + (1 - rpmNorm) * 0.22 + effLoad * 0.18, now, 0.03);

    // --- 2. Load-Dependent Asymmetric WaveShaper Drive ---
    // Clean/throaty off-throttle (0.44) -> fierce raspy combustion growl on 100% throttle (1.92)
    const drive = 0.44 + effLoad * 1.18 + rpmNorm * 0.30;
    this.driveGain!.gain.setTargetAtTime(drive, now, 0.014);
    // Gentle gain compensation so dynamic range feels punchy without muddying the limiter
    const postDrive = 1.02 / (0.64 + drive * 0.34);
    this.postDriveGain!.gain.setTargetAtTime(postDrive, now, 0.016);

    // --- 3. Dynamic 3-Path Exhaust Resonance Mixing ---
    // Path 1: Low Chest Rumble (260-420 Hz)
    const lowFreq = 260 + rpmNorm * 125 + effLoad * 35;
    const lowAmp = 0.44 + effLoad * 0.24 - rpmNorm * 0.09;
    this.lowFilter!.frequency.setTargetAtTime(lowFreq, now, 0.016);
    this.lowGain!.gain.setTargetAtTime(clamp(lowAmp, 0.28, 0.72), now, 0.016);

    // Path 2: Mid Exhaust Growl (600-1450 Hz) — huge ON-THROTTLE BARK vs hollow off-throttle!
    const midFreq = 600 + rpmNorm * 580 + effLoad * 240 + blipEnv * 110;
    const midAmp = 0.15 + effLoad * 0.78 + rpmNorm * 0.14 + blipEnv * 0.18;
    this.midFilter!.frequency.setTargetAtTime(clamp(midFreq, 600, 1480), now, 0.014);
    this.midGain!.gain.setTargetAtTime(clamp(midAmp, 0.14, 1.05), now, 0.014);

    // Path 3: High RPM Scream (1900-3600 Hz) — swells smoothly above ~8,500 RPM!
    const screamNorm = clamp((rpm - 8300) / Math.max(1000, maxRpm - 8300), 0, 1);
    const screamCurve = Math.pow(screamNorm, 1.35);
    const highFreq = 1900 + rpmNorm * 1450 + effLoad * 250;
    const highAmp = (0.03 + screamCurve * 0.66) * (0.42 + effLoad * 0.58) + blipEnv * 0.10;
    this.highFilter!.frequency.setTargetAtTime(clamp(highFreq, 1900, 3600), now, 0.016);
    this.highGain!.gain.setTargetAtTime(clamp(highAmp, 0.02, 0.74), now, 0.018);

    // Overall engine bus level scales naturally with throttle load and RPM
    const engVol = 0.34 + effLoad * 0.26 + rpmNorm * 0.14 + blipEnv * 0.08;
    this.engineGain!.gain.setTargetAtTime(clamp(engVol, 0.28, 0.78), now, 0.016);

    // --- 4. Realistic MGU-K / Straight-Cut Gearbox Whine (strictly speed-linked, <= 0.038) ---
    // 2026 ERS: Overtake deploy = crisp upward electric surge; harvesting = slower regen pitch glide down
    const ersOvertake = !!t.ers?.overtakeActive;
    const ersHarvest = !ersOvertake && !!t.ers?.harvesting;
    const ersPitchMul = ersOvertake ? 1.14 : ersHarvest ? 0.86 : 1;
    const whineHz = (340 + speedMs * 24.0) * ersPitchMul;
    this.oscGearbox!.frequency.setTargetAtTime(whineHz, now, ersHarvest ? 0.14 : 0.025);
    this.gearboxFilter!.frequency.setTargetAtTime(
      clamp(1200 + speedMs * 24 + (ersOvertake ? 900 : 0), 1200, 4300),
      now,
      0.03
    );
    const speedWhineNorm = clamp((speedMs - 2.5) / 76, 0, 1);
    const whineLoad =
      0.52 + throttle * 0.30 + brake * 0.26 + (ersOvertake ? 0.34 : ersHarvest ? 0.2 : 0); // MGU-K deploy/regen
    const whineGain = clamp(speedWhineNorm * 0.034 * whineLoad, 0, ersOvertake || ersHarvest ? 0.048 : 0.038);
    this.gearboxGain!.gain.setTargetAtTime(whineGain, now, 0.03);

    // --- 5. Tire Scrub, Front Lockup Screech, Restrained Wind & Kerb Thuds ---
    const speedFactor = clamp(speedMs / 16, 0, 1);
    const scrubIntensity = clamp((t.peakSlipAngleDeg - 4.0) / 9.5, 0, 1) * speedFactor;
    const spinScrub = clamp(t.rearWheelspin, 0, 1) * 0.88 * speedFactor;
    const totalScrub = Math.max(scrubIntensity, spinScrub);
    this.tireScrubFilter!.frequency.setTargetAtTime(730 + totalScrub * 690, now, 0.024);
    this.tireScrubGain!.gain.setTargetAtTime(totalScrub * 0.30, now, 0.024);

    // Front braking lockup screech
    const lockup = clamp(t.frontLockup, 0, 1);
    const lockVol = lockup * speedFactor * 0.38;
    this.tireLockFilter!.frequency.setTargetAtTime(1480 + lockup * 580, now, 0.02);
    this.tireLockGain!.gain.setTargetAtTime(lockVol, now, 0.02);

    // Restrained aerodynamic wind rush (strictly <= 0.14 so wind never sounds like a vacuum!)
    const windNorm = clamp(Math.pow(speedKmh / 330, 1.85), 0, 1);
    this.windFilter!.frequency.setTargetAtTime(290 + windNorm * 680, now, 0.05);
    this.windGain!.gain.setTargetAtTime(clamp(windNorm * 0.135, 0, 0.14), now, 0.05);

    // Punchy low-end kerb rumble thuds
    if (t.onKerb && speedMs > 4) {
      const kerbHz = clamp(28 + speedMs * 1.15, 28, 102);
      this.kerbOsc!.frequency.setTargetAtTime(kerbHz, now, 0.015);
      this.kerbGain!.gain.setTargetAtTime(clamp(speedMs / 32, 0.22, 0.48), now, 0.014);
    } else {
      this.kerbGain!.gain.setTargetAtTime(0, now, 0.025);
    }

    // --- 6. Barrier Crash Impact ---
    if (newImpact) this.triggerCrash(now, newImpact.severity);

    // --- 7. Gravel Trap Stone Spray (full in gravel, softer on grass/paved runoff) ---
    const ts = t.trackSample;
    const offtrack = t.offTrack || (ts && ts.surface === 'offtrack');
    if (offtrack && speedMs > 8) {
      const drag = ts ? ts.rollingDragMul : 5;
      const runoffMix = drag > 4.5 ? 1 : drag > 3 ? 0.3 : 0.12; // gravel 5.2 / grass 3.8 / asphalt 1.15
      const spray = clamp((speedMs - 8) / 40, 0.15, 1) * runoffMix;
      // Random gain/pitch jitter per frame gives the crunchy stone rattle texture
      const jitter = 0.7 + Math.random() * 0.6;
      this.gravelFilter!.frequency.setTargetAtTime(2200 + spray * 1800 + Math.random() * 900, now, 0.01);
      this.gravelGain!.gain.setTargetAtTime(spray * 0.32 * jitter, now, 0.012);
      if (runoffMix >= 1 && now >= this.nextStoneTickTime) {
        const f = 2400 + Math.random() * 4200;
        this.playNoiseBurst(now, 0.01 + Math.random() * 0.02, 'bandpass', f, f * 0.8, 6, (0.08 + Math.random() * 0.12) * spray);
        this.nextStoneTickTime = now + 0.008 + Math.random() * (0.05 - spray * 0.035);
      }
    } else {
      this.gravelGain!.gain.setTargetAtTime(0, now, 0.04);
    }

    // --- 8. Titanium Skid-Block Floor Scrape Sparks (kerb strikes / high-speed bottoming) ---
    if (t.onKerb && speedMs > 30) {
      const scrape = clamp((speedMs - 30) / 45, 0.3, 1);
      this.scrapeFilter!.frequency.setTargetAtTime(3800 + Math.random() * 2600, now, 0.008);
      this.scrapeGain!.gain.setTargetAtTime(scrape * 0.16 * (0.6 + Math.random() * 0.8), now, 0.01);
    } else {
      this.scrapeGain!.gain.setTargetAtTime(0, now, 0.03);
    }
    if (speedKmh > 240 && now >= this.nextBottomScrapeTime) {
      if (this.nextBottomScrapeTime > 0) {
        const hs = clamp((speedKmh - 240) / 90, 0, 1);
        const dur = 0.08 + Math.random() * 0.18;
        this.playNoiseBurst(now, dur, 'bandpass', 5200 + Math.random() * 1800, 3600, 2.4, 0.07 + hs * 0.09);
        this.playNoiseBurst(now, dur * 0.6, 'highpass', 7000, 5200, 0.8, 0.04 + hs * 0.05);
      }
      this.nextBottomScrapeTime = now + 0.7 + Math.random() * 2.6;
    } else if (speedKmh <= 240) {
      this.nextBottomScrapeTime = 0;
    }

    // --- 9. Wet Tarmac Water-Spray Hiss (rises smoothly above 15 km/h) ---
    const sprayNorm = t.weather === 'wet' ? clamp((speedMs - 15 / 3.6) / 80, 0, 1) : 0;
    this.rainSprayFilter!.frequency.setTargetAtTime(1300 + sprayNorm * 2600, now, 0.08);
    this.rainSprayGain!.gain.setTargetAtTime(Math.pow(sprayNorm, 0.8) * 0.2, now, 0.08);

    // --- 10. Enclosed Tunnel Exhaust Echo (Monaco tunnel concrete-wall slapback) ---
    const inTunnel = !!(t.trackSample as { isTunnel?: boolean } | undefined)?.isTunnel;
    this.tunnelWetGain!.gain.setTargetAtTime(inTunnel ? 0.34 : 0, now, 0.12);
  }
}
