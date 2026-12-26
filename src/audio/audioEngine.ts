import {
  DEFAULT_ENVIRONMENT_ID,
  getEnvironmentSpec,
  isValidEnvironmentId,
} from '../data/environments.ts';
import {
  MATERIAL_ID_MAP,
  type AudioTelemetry,
  type BowEvent,
  type BrushZone,
  type CollisionEvent,
  type EnvironmentId,
  type EnvironmentSpec,
  type SurfaceBrushEvent,
  type TapeParams,
} from '../types/phonorium.ts';
import { MidiInputManager } from './midiInput.ts';
import {
  createRoomImpulseBuffer,
  startAmbientBed,
  updateAmbientBed,
  type AmbientBedHandle,
} from './roomAcoustics.ts';

const MAX_FOLEY_SAMPLES = 96000;

interface WorkletTelemetryMsg {
  type: 'telemetry';
  meterL: number;
  meterR: number;
  activeVoices: number;
  wasmLoaded: boolean;
  quantumFrames: number;
}

interface WorkletWasmReadyMsg {
  type: 'wasm-ready';
  loaded: boolean;
  error?: string;
}

interface WorkletCaptureChunkMsg {
  type: 'capture-chunk';
  left: Float32Array;
  right: Float32Array;
}

interface WorkletCaptureFlushedMsg {
  type: 'capture-flushed';
}

type WorkletMessage =
  | WorkletTelemetryMsg
  | WorkletWasmReadyMsg
  | WorkletCaptureChunkMsg
  | WorkletCaptureFlushedMsg;

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

function resampleLinear(input: Float32Array, fromRate: number, toRate: number): Float32Array {
  if (input.length === 0 || fromRate === toRate || fromRate <= 0 || toRate <= 0) {
    return input.length > MAX_FOLEY_SAMPLES ? input.subarray(0, MAX_FOLEY_SAMPLES) : input;
  }
  const ratio = fromRate / toRate;
  const targetLen = Math.min(MAX_FOLEY_SAMPLES, Math.max(1, Math.round(input.length / ratio)));
  const out = new Float32Array(targetLen);
  for (let i = 0; i < targetLen; i += 1) {
    const pos = i * ratio;
    const i0 = Math.floor(pos);
    const i1 = Math.min(input.length - 1, i0 + 1);
    const frac = pos - i0;
    out[i] = input[i0] + (input[i1] - input[i0]) * frac;
  }
  return out;
}

/**
 * Spatial audio router managing Phonorium's AudioWorklet + Rust WASM DSP kernel,
 * parallel stereo + native HRTF PannerNode bus, MediaStream/AudioBuffer reel capture tap,
 * iOS Safari suspension recovery, and progressive Web MIDI input.
 */
export class AudioEngine {
  private ctx: AudioContext | null = null;
  private workletNode: AudioWorkletNode | null = null;
  private stereoGain: GainNode | null = null;
  private spatialGain: GainNode | null = null;
  private panner: PannerNode | null = null;
  private dryBus: GainNode | null = null;
  private dryGain: GainNode | null = null;
  private reverbSend: GainNode | null = null;
  private roomLowpass: BiquadFilterNode | null = null;
  private convolver: ConvolverNode | null = null;
  private reverbReturn: GainNode | null = null;
  private brushBus: GainNode | null = null;
  private brushPanner: StereoPannerNode | null = null;
  private brushNoiseBuffer: AudioBuffer | null = null;
  private ambientBed: AmbientBedHandle | null = null;
  private masterMerge: GainNode | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private analyser: AnalyserNode | null = null;
  private mediaStreamDest: MediaStreamAudioDestinationNode | null = null;
  private waveformBuf = new Float32Array(1024);

  private currentEnv: EnvironmentId = DEFAULT_ENVIRONMENT_ID;
  private appliedEnv: EnvironmentId | null = null;
  private lastBrushTimeByZone = new Map<BrushZone, number>();

  private midi = new MidiInputManager();
  private midiDevices: string[] = [];

  private unlockPromise: Promise<void> | null = null;
  private wasmLoaded = false;
  private wasmBytes = 0;
  private activeVoices = 0;
  private rmsLeft = 0;
  private rmsRight = 0;
  private quantumFrames = 128;
  private foleySeconds = 0;
  private wasRunning = false;

  private pendingTape: TapeParams | null = null;
  private pendingFoley: { pcm: Float32Array; sampleRate: number } | null = null;

  private telemetryListeners = new Set<(t: AudioTelemetry) => void>();
  private interruptedListeners = new Set<() => void>();

  private captureActive = false;
  private captureLeft: Float32Array[] = [];
  private captureRight: Float32Array[] = [];
  private flushWaiters: Array<() => void> = [];

  async unlock(): Promise<void> {
    if (this.ctx && this.workletNode) {
      if (this.ctx.state !== 'running') {
        try {
          await this.ctx.resume();
        } catch {
          // Autoplay policies may require another gesture
        }
      }
      if (this.ctx.state === 'running') {
        this.wasRunning = true;
      }
      this.emitTelemetry();
      return;
    }

    if (this.unlockPromise) {
      return this.unlockPromise;
    }

    this.unlockPromise = this.initAudioGraph().finally(() => {
      this.unlockPromise = null;
    });
    return this.unlockPromise;
  }

  async resume(): Promise<void> {
    if (!this.ctx) {
      return this.unlock();
    }
    try {
      await this.ctx.resume();
    } catch {
      // Ignore transient autoplay denial
    }
    if (this.ctx.state === 'running') {
      this.wasRunning = true;
    }
    this.emitTelemetry();
  }

  private async initAudioGraph(): Promise<void> {
    if (typeof window === 'undefined') return;
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    const ctx = new AudioCtx({ latencyHint: 'interactive' });
    this.ctx = ctx;

    ctx.onstatechange = () => {
      const state = ctx.state as string;
      if (state === 'running') {
        this.wasRunning = true;
      } else if (this.wasRunning && (state === 'suspended' || state === 'interrupted')) {
        for (const cb of this.interruptedListeners) {
          cb();
        }
      }
      this.emitTelemetry();
    };

    try {
      await ctx.resume();
      if (ctx.state === 'running') {
        this.wasRunning = true;
      }
    } catch {
      // May still finish setup and resume on next gesture
    }

    // Configure HRTF listener slightly above and in front of the diorama plate
    const listener = ctx.listener;
    if ('positionX' in listener) {
      listener.positionX.value = 0;
      listener.positionY.value = 0.25;
      listener.positionZ.value = 2.4;
      listener.forwardX.value = 0;
      listener.forwardY.value = -0.1;
      listener.forwardZ.value = -1;
      listener.upX.value = 0;
      listener.upY.value = 1;
      listener.upZ.value = 0;
    }

    await ctx.audioWorklet.addModule('/audio/phonorium-worklet.js');

    const workletNode = new AudioWorkletNode(ctx, 'phonorium-dsp-processor', {
      numberOfInputs: 0,
      numberOfOutputs: 1,
      outputChannelCount: [2],
    });
    this.workletNode = workletNode;

    workletNode.port.onmessage = (event: MessageEvent<WorkletMessage>) => {
      this.handleWorkletMessage(event.data);
    };

    // Preserve wide stereo tape field while blending a subtle 3D HRTF cue bus
    const stereoGain = ctx.createGain();
    stereoGain.gain.value = 0.78;

    const spatialGain = ctx.createGain();
    spatialGain.gain.value = 0.36;

    const panner = ctx.createPanner();
    panner.panningModel = 'HRTF';
    panner.distanceModel = 'inverse';
    panner.refDistance = 1.0;
    panner.maxDistance = 18.0;
    panner.rolloffFactor = 0.65;
    if ('positionX' in panner) {
      panner.positionX.value = 0;
      panner.positionY.value = 0.15;
      panner.positionZ.value = 0;
    } else {
      (panner as unknown as { setPosition(x: number, y: number, z: number): void }).setPosition(
        0,
        0.15,
        0,
      );
    }

    const spec = getEnvironmentSpec(this.currentEnv);

    const dryBus = ctx.createGain();
    dryBus.gain.value = 1.0;

    const dryGain = ctx.createGain();
    dryGain.gain.value = 0.96;

    const reverbSend = ctx.createGain();
    reverbSend.gain.value = spec.reverbWet;

    const roomLowpass = ctx.createBiquadFilter();
    roomLowpass.type = 'lowpass';
    roomLowpass.frequency.value = spec.roomLowpassHz;
    roomLowpass.Q.value = 0.65;

    const convolver = ctx.createConvolver();
    convolver.normalize = false;
    try {
      convolver.buffer = createRoomImpulseBuffer(ctx, this.currentEnv);
      this.appliedEnv = this.currentEnv;
    } catch {
      // Continue dry if ConvolverNode buffer assignment fails.
    }

    const reverbReturn = ctx.createGain();
    reverbReturn.gain.value = 0.95;

    const brushBus = ctx.createGain();
    brushBus.gain.value = 0.95;

    const brushPanner = ctx.createStereoPanner();
    brushPanner.pan.value = 0;

    const masterMerge = ctx.createGain();
    masterMerge.gain.value = 0.96;

    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.value = -12;
    compressor.knee.value = 18;
    compressor.ratio.value = 4;
    compressor.attack.value = 0.004;
    compressor.release.value = 0.16;

    const analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    analyser.smoothingTimeConstant = 0.72;
    this.waveformBuf = new Float32Array(analyser.fftSize);

    const mediaStreamDest =
      typeof ctx.createMediaStreamDestination === 'function'
        ? ctx.createMediaStreamDestination()
        : null;

    workletNode.connect(stereoGain);
    stereoGain.connect(dryBus);

    workletNode.connect(spatialGain);
    spatialGain.connect(panner);
    panner.connect(dryBus);

    brushBus.connect(brushPanner);
    brushPanner.connect(dryBus);

    dryBus.connect(dryGain);
    dryGain.connect(masterMerge);

    dryBus.connect(reverbSend);
    reverbSend.connect(roomLowpass);
    roomLowpass.connect(convolver);
    convolver.connect(reverbReturn);
    reverbReturn.connect(masterMerge);

    // Build reusable stereo noise buffer for low-allocation tactile brushSurface grains
    const noiseLen = Math.max(1024, Math.round(ctx.sampleRate * 1.0));
    const brushNoiseBuffer = ctx.createBuffer(2, noiseLen, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch += 1) {
      const data = brushNoiseBuffer.getChannelData(ch);
      let state = (0x12345678 ^ (ch * 0x9e3779b9)) >>> 0;
      for (let i = 0; i < noiseLen; i += 1) {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        data[i] = (state / 2147483648) - 1;
      }
    }

    const ambientBed = startAmbientBed(
      ctx,
      masterMerge,
      this.currentEnv,
      this.shouldEnableAmbientBed(spec),
    );

    masterMerge.connect(compressor);
    compressor.connect(analyser);
    analyser.connect(ctx.destination);
    if (mediaStreamDest) {
      analyser.connect(mediaStreamDest);
    }

    this.stereoGain = stereoGain;
    this.spatialGain = spatialGain;
    this.panner = panner;
    this.dryBus = dryBus;
    this.dryGain = dryGain;
    this.reverbSend = reverbSend;
    this.roomLowpass = roomLowpass;
    this.convolver = convolver;
    this.reverbReturn = reverbReturn;
    this.brushBus = brushBus;
    this.brushPanner = brushPanner;
    this.brushNoiseBuffer = brushNoiseBuffer;
    this.ambientBed = ambientBed;
    this.masterMerge = masterMerge;
    this.compressor = compressor;
    this.analyser = analyser;
    this.mediaStreamDest = mediaStreamDest;

    // Fetch and transfer the compiled zero-dependency Rust WASM DSP binary
    try {
      const response = await fetch('/audio/phonorium_dsp.wasm');
      if (response.ok) {
        const bytes = await response.arrayBuffer();
        this.wasmBytes = bytes.byteLength;
        workletNode.port.postMessage({ type: 'init-wasm', bytes }, [bytes]);
      }
    } catch {
      // Worklet cleanly runs its JS modal fallback if WASM fails to fetch
    }

    // Flush any tape / foley state configured prior to audio unlock
    if (this.pendingTape) {
      workletNode.port.postMessage({ type: 'tape', tape: this.pendingTape });
    }
    if (this.pendingFoley) {
      this.sendFoleyToWorklet(this.pendingFoley.pcm, this.pendingFoley.sampleRate);
    }

    this.emitTelemetry();
  }

  private handleWorkletMessage(msg: WorkletMessage): void {
    if (!msg || !msg.type) return;
    switch (msg.type) {
      case 'wasm-ready':
        this.wasmLoaded = Boolean(msg.loaded);
        this.emitTelemetry();
        break;
      case 'telemetry':
        this.rmsLeft = msg.meterL;
        this.rmsRight = msg.meterR;
        this.activeVoices = msg.activeVoices;
        this.wasmLoaded = Boolean(msg.wasmLoaded);
        this.quantumFrames = msg.quantumFrames || 128;
        this.emitTelemetry();
        break;
      case 'capture-chunk':
        if (msg.left && msg.right && msg.left.length > 0) {
          this.captureLeft.push(msg.left);
          this.captureRight.push(msg.right);
        }
        break;
      case 'capture-flushed': {
        const waiters = this.flushWaiters;
        this.flushWaiters = [];
        for (const resolve of waiters) resolve();
        break;
      }
      default:
        break;
    }
  }

  private updatePannerPosition(x: number, y: number, z: number): void {
    if (!this.panner || !this.ctx) return;
    const now = this.ctx.currentTime;
    const px = clamp(x, -4, 4);
    const py = clamp(y, -1, 3);
    const pz = clamp(z, -4, 4);
    if ('positionX' in this.panner) {
      this.panner.positionX.setTargetAtTime(px, now, 0.025);
      this.panner.positionY.setTargetAtTime(py, now, 0.025);
      this.panner.positionZ.setTargetAtTime(pz, now, 0.025);
    } else {
      (
        this.panner as unknown as { setPosition(x: number, y: number, z: number): void }
      ).setPosition(px, py, pz);
    }
  }

  trigger(event: CollisionEvent): void {
    if (!this.workletNode) return;
    const materialId = MATERIAL_ID_MAP[event.material] ?? 0;
    const pan = clamp(event.x / 2.6, -1, 1);
    const velocity = clamp(event.velocity, 0.02, 1);
    const pitchHz = clamp(event.pitchHz, 40, 6000);
    this.updatePannerPosition(event.x * 0.85, Math.max(0.05, event.y * 0.5), event.z * 0.85);
    this.workletNode.port.postMessage({
      type: 'trigger',
      materialId,
      pitchHz,
      velocity,
      pan,
    });
  }

  bow(event: BowEvent): void {
    if (!this.workletNode) return;
    const pan = clamp(event.x / 2.6, -1, 1);
    const energy = clamp(event.energy, 0, 1);
    const pitchHz = clamp(event.pitchHz, 80, 2200);
    this.updatePannerPosition(event.x * 0.85, 0.35, event.z * 0.85);
    this.workletNode.port.postMessage({
      type: 'bow',
      energy,
      pitchHz,
      pan,
    });
  }

  private shouldEnableAmbientBed(spec: EnvironmentSpec): boolean {
    if (!this.pendingTape) return true;
    return this.pendingTape.ambientRain || !spec.defaultRain;
  }

  getEnvironment(): EnvironmentId {
    return this.currentEnv;
  }

  setEnvironment(envId: EnvironmentId): void {
    if (!isValidEnvironmentId(envId)) return;
    this.currentEnv = envId;
    const spec = getEnvironmentSpec(envId);

    if (!this.ctx) return;
    const now = this.ctx.currentTime;

    if (this.convolver && this.appliedEnv !== envId) {
      try {
        this.convolver.buffer = createRoomImpulseBuffer(this.ctx, envId);
        this.appliedEnv = envId;
      } catch {
        // Keep previous impulse if ConvolverNode rejects swap.
      }
    }
    this.reverbSend?.gain.setTargetAtTime(spec.reverbWet, now, 0.08);
    this.roomLowpass?.frequency.setTargetAtTime(spec.roomLowpassHz, now, 0.08);
    updateAmbientBed(this.ambientBed, envId, this.shouldEnableAmbientBed(spec));
  }

  private spawnNoiseGrain(opts: {
    freq: number;
    endFreq?: number;
    q: number;
    gain: number;
    durationSec: number;
    attackSec?: number;
    filterType?: BiquadFilterType;
  }): void {
    if (!this.ctx || !this.brushBus || !this.brushNoiseBuffer) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const dur = Math.max(0.015, opts.durationSec);
    const attack = Math.min(dur * 0.45, Math.max(0.003, opts.attackSec ?? 0.008));

    const src = ctx.createBufferSource();
    src.buffer = this.brushNoiseBuffer;
    const maxOffset = Math.max(0.01, this.brushNoiseBuffer.duration - dur - 0.02);
    const offset = Math.random() * maxOffset;

    const filter = ctx.createBiquadFilter();
    filter.type = opts.filterType ?? 'bandpass';
    filter.frequency.setValueAtTime(clamp(opts.freq, 120, 14000), now);
    if (opts.endFreq !== undefined) {
      filter.frequency.exponentialRampToValueAtTime(clamp(opts.endFreq, 120, 14000), now + dur);
    }
    filter.Q.value = Math.max(0.3, opts.q);

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(Math.max(0.0005, opts.gain), now + attack);
    env.gain.exponentialRampToValueAtTime(0.0001, now + dur);

    src.connect(filter);
    filter.connect(env);
    env.connect(this.brushBus);

    src.onended = () => {
      src.disconnect();
      filter.disconnect();
      env.disconnect();
    };
    src.start(now, offset, dur + 0.01);
  }

  private spawnSineChirp(opts: {
    startHz: number;
    endHz: number;
    gain: number;
    durationSec: number;
  }): void {
    if (!this.ctx || !this.brushBus) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const dur = Math.max(0.018, opts.durationSec);

    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(clamp(opts.startHz, 120, 9000), now);
    osc.frequency.exponentialRampToValueAtTime(clamp(opts.endHz, 120, 9000), now + dur);

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(Math.max(0.0005, opts.gain), now + 0.004);
    env.gain.exponentialRampToValueAtTime(0.0001, now + dur);

    osc.connect(env);
    env.connect(this.brushBus);

    osc.onended = () => {
      osc.disconnect();
      env.disconnect();
    };
    osc.start(now);
    osc.stop(now + dur + 0.01);
  }

  /**
   * Real-time tactile "mouse-as-hand" surface friction & micro-interaction synthesis
   * routed through stereo panning and the active environment's convolution reverb.
   */
  brushSurface(event: SurfaceBrushEvent): void {
    if (!this.ctx || !this.brushBus || !this.brushPanner || !this.brushNoiseBuffer) return;
    const speed = clamp(Number.isFinite(event.speed) ? event.speed : 0.25, 0, 1);
    if (speed < 0.015) return;

    const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const minIntervalMs =
      event.zone === 'kalimba'
        ? 45
        : event.zone === 'tape-scrub'
          ? 34
          : event.zone === 'table' || event.zone === 'water'
            ? 28
            : 22;
    const lastMs = this.lastBrushTimeByZone.get(event.zone) ?? -Infinity;
    if (nowMs - lastMs < minIntervalMs) return;
    this.lastBrushTimeByZone.set(event.zone, nowMs);

    const now = this.ctx.currentTime;
    const pan = clamp(event.x / 2.6, -1, 1);
    this.brushPanner.pan.setTargetAtTime(pan, now, 0.02);
    this.updatePannerPosition(event.x * 0.85, 0.2, event.z * 0.85);

    const envId = isValidEnvironmentId(event.environment) ? event.environment : this.currentEnv;

    switch (event.zone) {
      case 'table': {
        let freq = 950 + speed * 750;
        let q = 1.8;
        let gain = 0.03 + speed * 0.048;
        let dur = 0.068;

        if (envId === 'kyoto-garden') {
          freq = 1700 + speed * 1200;
          q = 2.2;
          gain = 0.028 + speed * 0.052;
        } else if (envId === 'echo-cistern') {
          freq = 1320 + speed * 940;
          q = 1.4;
          gain = 0.032 + speed * 0.056;
          dur = 0.078;
        } else if (envId === 'clockmaker-conservatory') {
          freq = 560 + speed * 380;
          q = 0.9;
          gain = 0.026 + speed * 0.038;
          dur = 0.082;
        } else if (envId === 'tidal-cove') {
          freq = 2050 + speed * 1350;
          q = 2.0;
          gain = 0.028 + speed * 0.052;
        }

        this.spawnNoiseGrain({ freq, q, gain, durationSec: dur, attackSec: 0.01 });
        break;
      }
      case 'water': {
        this.spawnNoiseGrain({
          freq: 520 + speed * 420,
          endFreq: 1180 + speed * 900,
          q: 2.6,
          gain: 0.035 + speed * 0.055,
          durationSec: 0.11,
          attackSec: 0.014,
        });
        if (Math.random() < 0.28 + speed * 0.3) {
          const base = 740 + Math.random() * 640;
          this.spawnSineChirp({
            startHz: base,
            endHz: base * (1.55 + Math.random() * 0.45),
            gain: 0.018 + speed * 0.022,
            durationSec: 0.042,
          });
        }
        break;
      }
      case 'bowl': {
        const pitchHz = event.pitchHz ?? 523.25;
        this.bow({
          energy: clamp(0.28 + speed * 0.72, 0.25, 1),
          pitchHz,
          x: event.x,
          z: event.z,
        });
        this.spawnNoiseGrain({
          freq: clamp(pitchHz * 2.2, 650, 3800),
          q: 5.5,
          gain: 0.014 + speed * 0.018,
          durationSec: 0.06,
          attackSec: 0.012,
        });
        break;
      }
      case 'prism': {
        const pitchHz = event.pitchHz ?? 1046.5;
        this.bow({
          energy: clamp(0.22 + speed * 0.65, 0.2, 0.95),
          pitchHz,
          x: event.x,
          z: event.z,
        });
        this.spawnNoiseGrain({
          freq: clamp(pitchHz * 3.0, 2600, 9200),
          q: 4.5,
          gain: 0.012 + speed * 0.02,
          durationSec: 0.075,
          attackSec: 0.015,
          filterType: 'bandpass',
        });
        break;
      }
      case 'kalimba': {
        const pitchHz = event.pitchHz ?? 523.25;
        this.trigger({
          material: 'wood',
          pitchHz,
          velocity: clamp(0.35 + speed * 0.55, 0.3, 0.92),
          x: event.x,
          y: 0.25,
          z: event.z,
        });
        this.spawnSineChirp({
          startHz: clamp(pitchHz * 2.756, 320, 6200),
          endHz: clamp(pitchHz * 2.73, 320, 6200),
          gain: 0.022 + speed * 0.024,
          durationSec: 0.075,
        });
        break;
      }
      case 'tape-scrub': {
        this.spawnNoiseGrain({
          freq: 2600 + speed * 1400,
          q: 3.4,
          gain: 0.04 + speed * 0.04,
          durationSec: 0.02,
          attackSec: 0.002,
        });
        this.spawnNoiseGrain({
          freq: 620 + speed * 1100,
          endFreq: 420 + speed * 620,
          q: 1.5,
          gain: 0.025 + speed * 0.042,
          durationSec: 0.088,
          attackSec: 0.01,
        });
        break;
      }
    }
  }

  setTape(tape: TapeParams): void {
    this.pendingTape = { ...tape };
    if (this.ambientBed) {
      const spec = getEnvironmentSpec(this.currentEnv);
      updateAmbientBed(this.ambientBed, this.currentEnv, this.shouldEnableAmbientBed(spec));
    }
    if (!this.workletNode) return;
    this.workletNode.port.postMessage({ type: 'tape', tape: this.pendingTape });
  }

  loadFoley(pcm: Float32Array, sampleRate: number): void {
    this.pendingFoley = { pcm: pcm.slice(), sampleRate };
    const effectiveRate = this.ctx ? this.ctx.sampleRate : sampleRate || 48000;
    const resampled = resampleLinear(pcm, sampleRate, effectiveRate);
    this.foleySeconds = effectiveRate > 0 ? resampled.length / effectiveRate : 0;
    if (this.workletNode) {
      this.sendFoleyToWorklet(pcm, sampleRate);
    }
    this.emitTelemetry();
  }

  private sendFoleyToWorklet(pcm: Float32Array, sampleRate: number): void {
    if (!this.workletNode || !this.ctx) return;
    const targetSr = this.ctx.sampleRate;
    const resampled = resampleLinear(pcm, sampleRate, targetSr);
    const copy = new Float32Array(Math.min(resampled.length, MAX_FOLEY_SAMPLES));
    copy.set(resampled.subarray(0, copy.length));
    this.foleySeconds = targetSr > 0 ? copy.length / targetSr : 0;
    this.workletNode.port.postMessage({ type: 'foley', pcm: copy }, [copy.buffer]);
  }

  getMediaStream(): MediaStream | null {
    return this.mediaStreamDest ? this.mediaStreamDest.stream : null;
  }

  async startAudioCapture(): Promise<void> {
    this.captureLeft = [];
    this.captureRight = [];
    this.captureActive = true;
    if (this.workletNode) {
      this.workletNode.port.postMessage({ type: 'capture', active: true });
    }
  }

  async stopAudioCapture(): Promise<AudioBuffer> {
    const sampleRate = this.ctx ? this.ctx.sampleRate : 48000;
    if (this.workletNode && this.captureActive) {
      this.captureActive = false;
      await new Promise<void>((resolve) => {
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          resolve();
        };
        const timer = window.setTimeout(finish, 350);
        this.flushWaiters.push(() => {
          window.clearTimeout(timer);
          finish();
        });
        this.workletNode?.port.postMessage({ type: 'capture', active: false });
      });
    } else {
      this.captureActive = false;
    }

    let totalSamples = 0;
    for (let i = 0; i < this.captureLeft.length; i += 1) {
      totalSamples += this.captureLeft[i].length;
    }

    const frameCount = Math.max(1, totalSamples);
    const buffer = this.ctx
      ? this.ctx.createBuffer(2, frameCount, sampleRate)
      : new AudioBuffer({ numberOfChannels: 2, length: frameCount, sampleRate });

    if (totalSamples > 0) {
      const chL = buffer.getChannelData(0);
      const chR = buffer.getChannelData(1);
      let offset = 0;
      for (let i = 0; i < this.captureLeft.length; i += 1) {
        const chunkL = this.captureLeft[i];
        const chunkR = this.captureRight[i];
        chL.set(chunkL, offset);
        chR.set(chunkR, offset);
        offset += chunkL.length;
      }
    }

    this.captureLeft = [];
    this.captureRight = [];
    return buffer;
  }

  getWaveformData(): Float32Array {
    if (this.analyser) {
      this.analyser.getFloatTimeDomainData(this.waveformBuf);
    } else {
      this.waveformBuf.fill(0);
    }
    return this.waveformBuf;
  }

  getTelemetry(): AudioTelemetry {
    return {
      state: this.ctx ? this.ctx.state : 'uninitialized',
      sampleRate: this.ctx ? this.ctx.sampleRate : 0,
      quantumFrames: this.quantumFrames,
      wasmLoaded: this.wasmLoaded,
      wasmBytes: this.wasmBytes,
      activeVoices: this.activeVoices,
      rmsLeft: this.rmsLeft,
      rmsRight: this.rmsRight,
      foleySeconds: this.foleySeconds,
      midiDevices: [...this.midiDevices],
      crossOriginIsolated: typeof globalThis !== 'undefined' && Boolean(globalThis.crossOriginIsolated),
    };
  }

  onTelemetry(cb: (t: AudioTelemetry) => void): () => void {
    this.telemetryListeners.add(cb);
    cb(this.getTelemetry());
    return () => {
      this.telemetryListeners.delete(cb);
    };
  }

  onInterrupted(cb: () => void): () => void {
    this.interruptedListeners.add(cb);
    return () => {
      this.interruptedListeners.delete(cb);
    };
  }

  async attachMidi(onTrigger: (event: CollisionEvent) => void): Promise<string[]> {
    const devices = await this.midi.connect(onTrigger, {
      onDevicesChange: (names) => {
        this.midiDevices = names;
        this.emitTelemetry();
      },
    });
    this.midiDevices = devices;
    this.emitTelemetry();
    return devices;
  }

  private emitTelemetry(): void {
    if (this.telemetryListeners.size === 0) return;
    const snap = this.getTelemetry();
    for (const cb of this.telemetryListeners) {
      cb(snap);
    }
  }

  dispose(): void {
    this.midi.dispose();
    this.midiDevices = [];
    this.telemetryListeners.clear();
    this.interruptedListeners.clear();
    this.flushWaiters = [];
    this.captureLeft = [];
    this.captureRight = [];
    this.captureActive = false;

    if (this.workletNode) {
      this.workletNode.port.onmessage = null;
      this.workletNode.disconnect();
      this.workletNode = null;
    }
    this.ambientBed?.dispose();
    this.ambientBed = null;

    this.stereoGain?.disconnect();
    this.spatialGain?.disconnect();
    this.panner?.disconnect();
    this.dryBus?.disconnect();
    this.dryGain?.disconnect();
    this.reverbSend?.disconnect();
    this.roomLowpass?.disconnect();
    this.convolver?.disconnect();
    this.reverbReturn?.disconnect();
    this.brushBus?.disconnect();
    this.brushPanner?.disconnect();
    this.masterMerge?.disconnect();
    this.compressor?.disconnect();
    this.analyser?.disconnect();
    this.mediaStreamDest?.disconnect();

    this.stereoGain = null;
    this.spatialGain = null;
    this.panner = null;
    this.dryBus = null;
    this.dryGain = null;
    this.reverbSend = null;
    this.roomLowpass = null;
    this.convolver = null;
    this.reverbReturn = null;
    this.brushBus = null;
    this.brushPanner = null;
    this.brushNoiseBuffer = null;
    this.appliedEnv = null;
    this.lastBrushTimeByZone.clear();
    this.masterMerge = null;
    this.compressor = null;
    this.analyser = null;
    this.mediaStreamDest = null;

    if (this.ctx) {
      this.ctx.onstatechange = null;
      void this.ctx.close().catch(() => {});
      this.ctx = null;
    }
    this.wasmLoaded = false;
    this.activeVoices = 0;
    this.rmsLeft = 0;
    this.rmsRight = 0;
    this.wasRunning = false;
  }
}
