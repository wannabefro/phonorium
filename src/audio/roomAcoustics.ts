import { getEnvironmentSpec } from '../data/environments.ts';
import type { EnvironmentId, EnvironmentSpec } from '../types/phonorium.ts';

export interface ImpulseResponseSamples {
  left: Float32Array;
  right: Float32Array;
  durationSec: number;
}

export interface AmbientBedHandle {
  update(envId: EnvironmentId, enabled: boolean): void;
  dispose(): void;
}

function hashString(input: string): number {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface EarlyTap {
  timeMs: number;
  gainL: number;
  gainR: number;
}

const EARLY_REFLECTIONS: Record<EnvironmentId, readonly EarlyTap[]> = {
  'hinoki-atelier': [
    { timeMs: 5.5, gainL: 0.42, gainR: 0.24 },
    { timeMs: 11.2, gainL: 0.21, gainR: 0.36 },
    { timeMs: 17.8, gainL: 0.28, gainR: 0.16 },
    { timeMs: 24.6, gainL: 0.14, gainR: 0.25 },
    { timeMs: 32.1, gainL: 0.19, gainR: 0.12 },
    { timeMs: 41.4, gainL: 0.09, gainR: 0.15 },
  ],
  'kyoto-garden': [
    { timeMs: 9.4, gainL: 0.36, gainR: 0.28 },
    { timeMs: 18.7, gainL: 0.22, gainR: 0.34 },
    { timeMs: 31.5, gainL: 0.26, gainR: 0.19 },
    { timeMs: 46.2, gainL: 0.15, gainR: 0.23 },
    { timeMs: 63.8, gainL: 0.18, gainR: 0.11 },
    { timeMs: 82.0, gainL: 0.1, gainR: 0.14 },
  ],
  'echo-cistern': [
    { timeMs: 14.0, gainL: 0.44, gainR: 0.3 },
    { timeMs: 29.5, gainL: 0.26, gainR: 0.42 },
    { timeMs: 52.0, gainL: 0.36, gainR: 0.24 },
    { timeMs: 79.4, gainL: 0.21, gainR: 0.34 },
    { timeMs: 118.2, gainL: 0.28, gainR: 0.19 },
    { timeMs: 164.0, gainL: 0.16, gainR: 0.24 },
    { timeMs: 221.5, gainL: 0.14, gainR: 0.12 },
  ],
  'clockmaker-conservatory': [
    { timeMs: 7.2, gainL: 0.4, gainR: 0.28 },
    { timeMs: 14.1, gainL: 0.24, gainR: 0.38 },
    { timeMs: 22.8, gainL: 0.29, gainR: 0.21 },
    { timeMs: 35.6, gainL: 0.17, gainR: 0.26 },
    { timeMs: 48.9, gainL: 0.18, gainR: 0.14 },
    { timeMs: 64.5, gainL: 0.11, gainR: 0.16 },
  ],
  'tidal-cove': [
    { timeMs: 12.6, gainL: 0.38, gainR: 0.26 },
    { timeMs: 25.4, gainL: 0.2, gainR: 0.36 },
    { timeMs: 43.2, gainL: 0.28, gainR: 0.18 },
    { timeMs: 68.5, gainL: 0.16, gainR: 0.26 },
    { timeMs: 97.4, gainL: 0.21, gainR: 0.15 },
    { timeMs: 132.0, gainL: 0.12, gainR: 0.16 },
  ],
};

/**
 * Pure-JS zero-asset stereo room impulse generator suitable for both browser Web Audio
 * ConvolverNode buffers and deterministic Node/Vitest verification.
 */
export function generateRoomImpulseSamples(
  spec: EnvironmentSpec,
  sampleRate: number,
): ImpulseResponseSamples {
  const sr = Math.max(8000, Math.min(192000, Math.round(Number.isFinite(sampleRate) ? sampleRate : 48000)));
  const decaySec = Math.max(0.25, Math.min(4.2, spec.reverbDecaySec));
  const durationSec = Math.min(4.5, Math.max(0.45, decaySec * 1.15));
  const length = Math.max(512, Math.round(durationSec * sr));

  const left = new Float32Array(length);
  const right = new Float32Array(length);

  const baseSeed = hashString(`phonorium-ir-${spec.id}`);
  const rngL = mulberry32(baseSeed ^ 0x9e3779b9);
  const rngR = mulberry32(baseSeed ^ 0x85ebca6b);

  const preDelaySec =
    spec.id === 'echo-cistern'
      ? 0.022
      : spec.id === 'tidal-cove'
        ? 0.016
        : spec.id === 'kyoto-garden'
          ? 0.012
          : spec.id === 'clockmaker-conservatory'
            ? 0.008
            : 0.005;
  const preDelaySamples = Math.min(length - 64, Math.round(preDelaySec * sr));
  const fadeInSamples = Math.max(32, Math.round(0.014 * sr));
  const fadeOutSamples = Math.max(64, Math.round(0.045 * sr));

  // Add discrete room early reflections first.
  const taps = EARLY_REFLECTIONS[spec.id] ?? EARLY_REFLECTIONS['hinoki-atelier'];
  for (const tap of taps) {
    const idx = Math.round((tap.timeMs / 1000) * sr);
    if (idx >= 1 && idx < length - 2) {
      left[idx] += tap.gainL * 0.72;
      right[idx] += tap.gainR * 0.72;
      // Softly smear reflection energy over two adjacent samples to mimic wall diffusion.
      left[idx + 1] += tap.gainL * 0.24;
      right[idx + 1] += tap.gainR * 0.24;
      left[idx - 1] += tap.gainL * 0.14;
      right[idx - 1] += tap.gainR * 0.14;
    }
  }

  // Synthesize decorrelated diffuse tail with progressive air absorption damping.
  let lpL = 0;
  let lpR = 0;
  let prevRawL = 0;
  let prevRawR = 0;
  const maxFc = Math.max(1200, Math.min(sr * 0.42, spec.roomLowpassHz));
  const minFc = Math.max(850, maxFc * 0.32);

  for (let i = preDelaySamples; i < length; i += 1) {
    const t = (i - preDelaySamples) / sr;
    const progress = t / durationSec;

    // T60 exponential decay (-60 dB at t = decaySec) with smooth diffuse bloom.
    const decayEnv = Math.exp((-6.907755 * t) / decaySec);
    const bloomEnv = i - preDelaySamples < fadeInSamples ? (i - preDelaySamples) / fadeInSamples : 1;
    const tailFade =
      i >= length - fadeOutSamples ? (length - 1 - i) / Math.max(1, fadeOutSamples - 1) : 1;
    const env = decayEnv * bloomEnv * tailFade;

    // Mild pinking via first-order averaging before dynamic air-damping lowpass.
    const wL = rngL() * 2 - 1;
    const wR = rngR() * 2 - 1;
    const srcL = 0.7 * wL + 0.3 * prevRawL;
    const srcR = 0.7 * wR + 0.3 * prevRawR;
    prevRawL = wL;
    prevRawR = wR;

    const cutoffHz = maxFc + (minFc - maxFc) * Math.min(1, progress * 1.15);
    const coeff = Math.min(0.92, Math.max(0.05, 1 - Math.exp((-2 * Math.PI * cutoffHz) / sr)));
    lpL += coeff * (srcL - lpL);
    lpR += coeff * (srcR - lpR);

    // Subtle mid/side cross-coupling keeps stereo image cohesive on headphones.
    const tailL = (lpL * 0.88 + lpR * 0.12) * env * 0.42;
    const tailR = (lpR * 0.88 + lpL * 0.12) * env * 0.42;

    left[i] += tailL;
    right[i] += tailR;
  }

  // Normalize peak headroom conservatively so long cistern tails never clip ConvolverNode.
  let peak = 0;
  let energy = 0;
  for (let i = 0; i < length; i += 1) {
    const aL = Math.abs(left[i]);
    const aR = Math.abs(right[i]);
    if (aL > peak) peak = aL;
    if (aR > peak) peak = aR;
    energy += left[i] * left[i] + right[i] * right[i];
  }

  const targetScale =
    peak > 1e-6
      ? Math.min(0.65 / peak, 1.35 / Math.sqrt(Math.max(0.01, energy / sr)))
      : 1;
  if (Number.isFinite(targetScale) && targetScale > 0) {
    for (let i = 0; i < length; i += 1) {
      left[i] *= targetScale;
      right[i] *= targetScale;
    }
  }

  // Ensure silent endpoints to prevent impulse boundary clicks.
  left[length - 1] = 0;
  right[length - 1] = 0;

  return { left, right, durationSec };
}

export function createRoomImpulseBuffer(
  ctx: BaseAudioContext,
  envId: EnvironmentId,
): AudioBuffer {
  const spec = getEnvironmentSpec(envId);
  const { left, right } = generateRoomImpulseSamples(spec, ctx.sampleRate);
  const buffer = ctx.createBuffer(2, left.length, ctx.sampleRate);
  buffer.getChannelData(0).set(left);
  buffer.getChannelData(1).set(right);
  return buffer;
}

function createLoopingPinkNoiseBuffer(ctx: BaseAudioContext, seconds = 4.0, seed = 4242): AudioBuffer {
  const sr = ctx.sampleRate;
  const len = Math.max(1024, Math.round(seconds * sr));
  const buffer = ctx.createBuffer(2, len, sr);
  const rngL = mulberry32(seed);
  const rngR = mulberry32(seed ^ 0x517cc1b7);

  for (let ch = 0; ch < 2; ch += 1) {
    const rng = ch === 0 ? rngL : rngR;
    const data = buffer.getChannelData(ch);
    let b0 = 0;
    let b1 = 0;
    let b2 = 0;
    for (let i = 0; i < len; i += 1) {
      const white = rng() * 2 - 1;
      b0 = 0.997 * b0 + white * 0.029;
      b1 = 0.985 * b1 + white * 0.032;
      b2 = 0.95 * b2 + white * 0.048;
      data[i] = (b0 + b1 + b2 + white * 0.022) * 0.9;
    }
    // Normalize channel so gain settings map predictably (~-28 dB atmospheric floor).
    let peak = 0;
    for (let i = 0; i < len; i += 1) {
      const a = Math.abs(data[i]);
      if (a > peak) peak = a;
    }
    if (peak > 1e-5) {
      const scale = 0.8 / peak;
      for (let i = 0; i < len; i += 1) {
        data[i] *= scale;
      }
    }
    // Short crossfade at loop seam so wrap-around is seamless.
    const xfade = Math.min(2048, Math.floor(len * 0.05));
    for (let i = 0; i < xfade; i += 1) {
      const a = i / xfade;
      data[len - xfade + i] = data[len - xfade + i] * (1 - a) + data[i] * a;
    }
  }
  return buffer;
}

function createEscapementLoopBuffer(ctx: BaseAudioContext): AudioBuffer {
  const sr = ctx.sampleRate;
  const len = Math.max(1024, Math.round(1.0 * sr)); // Two soft ticks per second (0.5s apart)
  const buffer = ctx.createBuffer(2, len, sr);
  const rng = mulberry32(9001);
  const chL = buffer.getChannelData(0);
  const chR = buffer.getChannelData(1);

  const offsets = [0, Math.floor(len * 0.5)];
  for (let tIdx = 0; tIdx < offsets.length; tIdx += 1) {
    const start = offsets[tIdx];
    const amp = tIdx === 0 ? 0.55 : 0.36;
    const tickLen = Math.round(0.011 * sr);
    for (let i = 0; i < tickLen; i += 1) {
      const idx = start + i;
      if (idx >= len) break;
      const t = i / sr;
      const env = Math.exp(-t / 0.0022);
      const click = (Math.sin(2 * Math.PI * 2450 * t) * 0.55 + (rng() * 2 - 1) * 0.45) * env * amp;
      chL[idx] = click * (tIdx === 0 ? 0.85 : 0.45);
      chR[idx] = click * (tIdx === 0 ? 0.45 : 0.85);
    }
  }
  return buffer;
}

/**
 * Starts a subtle, zero-asset procedural ambient bed routed to `destination` (~-28 dB peak)
 * covering all 5 Phonorium acoustic environments.
 */
export function startAmbientBed(
  ctx: BaseAudioContext,
  destination: AudioNode,
  initialEnvId: EnvironmentId,
  enabled = true,
): AmbientBedHandle {
  const master = ctx.createGain();
  master.gain.value = enabled ? 1.0 : 0.0;
  master.connect(destination);

  const noiseBuf = createLoopingPinkNoiseBuffer(ctx, 4.0, 0x2f6e2b1);
  const noiseSrc = ctx.createBufferSource();
  noiseSrc.buffer = noiseBuf;
  noiseSrc.loop = true;

  // Bed 1: Filtered noise channel (atelier-air, rain-courtyard, tidal-wash, damp cistern noise)
  const noiseFilter = ctx.createBiquadFilter();
  noiseFilter.type = 'bandpass';
  noiseFilter.frequency.value = 520;
  noiseFilter.Q.value = 0.6;
  const noiseGain = ctx.createGain();
  noiseGain.gain.value = 0.0;

  // Slow swell LFO for rain shimmer / coastal tidal wash
  const swellLfo = ctx.createOscillator();
  swellLfo.type = 'sine';
  swellLfo.frequency.value = 0.12;
  const swellDepth = ctx.createGain();
  swellDepth.gain.value = 0.0;

  noiseSrc.connect(noiseFilter);
  noiseFilter.connect(noiseGain);
  noiseGain.connect(master);
  swellLfo.connect(swellDepth);
  swellDepth.connect(noiseGain.gain);

  // Bed 2: Soft low-frequency vaulted cistern drone
  const droneOsc1 = ctx.createOscillator();
  droneOsc1.type = 'sine';
  droneOsc1.frequency.value = 65.41; // C2
  const droneOsc2 = ctx.createOscillator();
  droneOsc2.type = 'sine';
  droneOsc2.frequency.value = 98.0; // G2
  const droneFilter = ctx.createBiquadFilter();
  droneFilter.type = 'lowpass';
  droneFilter.frequency.value = 180;
  const droneGain = ctx.createGain();
  droneGain.gain.value = 0.0;

  droneOsc1.connect(droneFilter);
  droneOsc2.connect(droneFilter);
  droneFilter.connect(droneGain);
  droneGain.connect(master);

  // Bed 3: Quiet clockmaker escapement micro-tick loop
  const tickBuf = createEscapementLoopBuffer(ctx);
  const tickSrc = ctx.createBufferSource();
  tickSrc.buffer = tickBuf;
  tickSrc.loop = true;
  const tickFilter = ctx.createBiquadFilter();
  tickFilter.type = 'bandpass';
  tickFilter.frequency.value = 2200;
  tickFilter.Q.value = 1.6;
  const tickGain = ctx.createGain();
  tickGain.gain.value = 0.0;

  tickSrc.connect(tickFilter);
  tickFilter.connect(tickGain);
  tickGain.connect(master);

  noiseSrc.start();
  swellLfo.start();
  droneOsc1.start();
  droneOsc2.start();
  tickSrc.start();

  let disposed = false;

  const handle: AmbientBedHandle = {
    update(envId: EnvironmentId, isEnabled: boolean): void {
      if (disposed) return;
      const spec = getEnvironmentSpec(envId);
      const now = ctx.currentTime;
      const tau = 0.25;

      master.gain.setTargetAtTime(isEnabled ? 1.0 : 0.0, now, 0.22);

      switch (spec.ambientBed) {
        case 'atelier-air':
          noiseFilter.type = 'bandpass';
          noiseFilter.frequency.setTargetAtTime(420, now, tau);
          noiseFilter.Q.setTargetAtTime(0.55, now, tau);
          noiseGain.gain.setTargetAtTime(0.022, now, tau);
          swellLfo.frequency.setTargetAtTime(0.09, now, tau);
          swellDepth.gain.setTargetAtTime(0.004, now, tau);
          droneGain.gain.setTargetAtTime(0.0, now, tau);
          tickGain.gain.setTargetAtTime(0.0, now, tau);
          break;
        case 'rain-courtyard':
          noiseFilter.type = 'bandpass';
          noiseFilter.frequency.setTargetAtTime(1650, now, tau);
          noiseFilter.Q.setTargetAtTime(0.5, now, tau);
          noiseGain.gain.setTargetAtTime(0.044, now, tau);
          swellLfo.frequency.setTargetAtTime(0.19, now, tau);
          swellDepth.gain.setTargetAtTime(0.009, now, tau);
          droneGain.gain.setTargetAtTime(0.0, now, tau);
          tickGain.gain.setTargetAtTime(0.0, now, tau);
          break;
        case 'cistern-drone':
          noiseFilter.type = 'lowpass';
          noiseFilter.frequency.setTargetAtTime(480, now, tau);
          noiseFilter.Q.setTargetAtTime(0.7, now, tau);
          noiseGain.gain.setTargetAtTime(0.028, now, tau);
          swellLfo.frequency.setTargetAtTime(0.08, now, tau);
          swellDepth.gain.setTargetAtTime(0.006, now, tau);
          droneGain.gain.setTargetAtTime(0.02, now, 0.35);
          tickGain.gain.setTargetAtTime(0.0, now, tau);
          break;
        case 'clockwork-room':
          noiseFilter.type = 'bandpass';
          noiseFilter.frequency.setTargetAtTime(600, now, tau);
          noiseFilter.Q.setTargetAtTime(0.65, now, tau);
          noiseGain.gain.setTargetAtTime(0.016, now, tau);
          swellLfo.frequency.setTargetAtTime(0.07, now, tau);
          swellDepth.gain.setTargetAtTime(0.003, now, tau);
          droneGain.gain.setTargetAtTime(0.0, now, tau);
          tickGain.gain.setTargetAtTime(0.036, now, 0.2);
          break;
        case 'tidal-wash':
          noiseFilter.type = 'lowpass';
          noiseFilter.frequency.setTargetAtTime(680, now, tau);
          noiseFilter.Q.setTargetAtTime(0.55, now, tau);
          noiseGain.gain.setTargetAtTime(0.038, now, tau);
          swellLfo.frequency.setTargetAtTime(0.11, now, tau);
          swellDepth.gain.setTargetAtTime(0.022, now, tau);
          droneGain.gain.setTargetAtTime(0.008, now, 0.35);
          tickGain.gain.setTargetAtTime(0.0, now, tau);
          break;
      }
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      try {
        noiseSrc.stop();
        swellLfo.stop();
        droneOsc1.stop();
        droneOsc2.stop();
        tickSrc.stop();
      } catch {
        // Ignore nodes already stopped.
      }
      noiseSrc.disconnect();
      noiseFilter.disconnect();
      noiseGain.disconnect();
      swellLfo.disconnect();
      swellDepth.disconnect();
      droneOsc1.disconnect();
      droneOsc2.disconnect();
      droneFilter.disconnect();
      droneGain.disconnect();
      tickSrc.disconnect();
      tickFilter.disconnect();
      tickGain.disconnect();
      master.disconnect();
    },
  };

  handle.update(initialEnvId, enabled);
  return handle;
}

export function updateAmbientBed(
  handle: AmbientBedHandle | null,
  envId: EnvironmentId,
  enabled: boolean,
): void {
  handle?.update(envId, enabled);
}
