export interface FoleyCaptureResult {
  pcm: Float32Array;
  sampleRate: number;
  durationSec: number;
  peaks: number[];
  label: string;
}

const MAX_FOLEY_SAMPLES = 96000;

/**
 * Compute normalized absolute peak waveform bars for compact UI preview.
 */
export function computePeaks(pcm: Float32Array, bins = 32): number[] {
  const count = Math.max(1, bins);
  const out: number[] = new Array(count).fill(0);
  if (pcm.length === 0) return out;
  const step = pcm.length / count;
  let globalMax = 0;
  for (let i = 0; i < count; i += 1) {
    const start = Math.floor(i * step);
    const end = Math.min(pcm.length, Math.max(start + 1, Math.floor((i + 1) * step)));
    let maxVal = 0;
    for (let j = start; j < end; j += 1) {
      const a = Math.abs(pcm[j]);
      if (a > maxVal) maxVal = a;
    }
    out[i] = maxVal;
    if (maxVal > globalMax) globalMax = maxVal;
  }
  if (globalMax > 1e-5) {
    for (let i = 0; i < count; i += 1) {
      out[i] = out[i] / globalMax;
    }
  }
  return out;
}

/**
 * Trim leading/trailing silence (with 10 ms attack pad) and normalize peak to 0.9.
 */
export function trimAndNormalize(
  raw: Float32Array,
  sampleRate: number,
  maxSamples = MAX_FOLEY_SAMPLES,
): Float32Array {
  if (raw.length === 0) return new Float32Array(0);
  const threshold = 0.015;
  const pad = Math.floor(sampleRate * 0.01);

  let first = 0;
  while (first < raw.length && Math.abs(raw[first]) < threshold) {
    first += 1;
  }
  if (first >= raw.length) {
    // Signal is quiet/silent: preserve up to maxSamples without amplifying noise floor wildly
    const slice = raw.slice(0, Math.min(raw.length, maxSamples));
    return slice;
  }

  let last = raw.length - 1;
  while (last > first && Math.abs(raw[last]) < threshold) {
    last -= 1;
  }

  const start = Math.max(0, first - pad);
  const end = Math.min(raw.length, last + pad + 1);
  const trimmedLen = Math.min(maxSamples, Math.max(1, end - start));
  const out = new Float32Array(trimmedLen);

  let peak = 0;
  for (let i = 0; i < trimmedLen; i += 1) {
    const v = raw[start + i];
    out[i] = v;
    const a = Math.abs(v);
    if (a > peak) peak = a;
  }

  if (peak > 1e-4) {
    const scale = 0.9 / peak;
    for (let i = 0; i < trimmedLen; i += 1) {
      out[i] *= scale;
    }
  }
  return out;
}

function finalizeFoley(
  raw: Float32Array,
  sampleRate: number,
  label: string,
  maxSamples = MAX_FOLEY_SAMPLES,
): FoleyCaptureResult {
  const pcm = trimAndNormalize(raw, sampleRate, maxSamples);
  return {
    pcm,
    sampleRate,
    durationSec: sampleRate > 0 ? pcm.length / sampleRate : 0,
    peaks: computePeaks(pcm, 32),
    label,
  };
}

function concatFloat32(chunks: Float32Array[], maxSamples: number): Float32Array {
  let total = 0;
  for (let i = 0; i < chunks.length; i += 1) total += chunks[i].length;
  const len = Math.min(total, maxSamples);
  const out = new Float32Array(len);
  let offset = 0;
  for (let i = 0; i < chunks.length && offset < len; i += 1) {
    const chunk = chunks[i];
    const copyLen = Math.min(chunk.length, len - offset);
    out.set(chunk.subarray(0, copyLen), offset);
    offset += copyLen;
  }
  return out;
}

const CAPTURE_WORKLET_CODE = `
class FoleyCapProcessor extends AudioWorkletProcessor {
  process(inputs) {
    const input = inputs[0];
    if (input && input[0] && input[0].length > 0) {
      this.port.postMessage(input[0].slice());
    }
    return true;
  }
}
registerProcessor('phonorium-foley-cap', FoleyCapProcessor);
`;

/**
 * Record up to `maxSeconds` of raw mono microphone foley (echo/noise suppression disabled),
 * auto-stopping at `maxSeconds`, trimming silence, normalizing peak to 0.9, and returning 32 peaks.
 */
export async function recordMicFoley(
  maxSeconds = 2.0,
  onProgress?: (p: number) => void,
): Promise<FoleyCaptureResult> {
  if (
    typeof navigator === 'undefined' ||
    !navigator.mediaDevices ||
    typeof navigator.mediaDevices.getUserMedia !== 'function'
  ) {
    throw new Error('Microphone capture is unavailable in this browser.');
  }

  const clampedSec = Math.max(0.25, Math.min(2.0, maxSeconds));
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
    },
  });

  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const ctx = new AudioCtx();
  let workletUrl: string | null = null;
  let sourceNode: MediaStreamAudioSourceNode | null = null;
  let workletNode: AudioWorkletNode | null = null;
  let silentGain: GainNode | null = null;

  try {
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }
    const sampleRate = ctx.sampleRate;
    const maxSamples = Math.min(MAX_FOLEY_SAMPLES, Math.floor(clampedSec * sampleRate));

    let raw: Float32Array;
    const canUseWorklet = Boolean(ctx.audioWorklet && typeof URL.createObjectURL === 'function');

    if (canUseWorklet) {
      try {
        const blob = new Blob([CAPTURE_WORKLET_CODE], { type: 'application/javascript' });
        workletUrl = URL.createObjectURL(blob);
        await ctx.audioWorklet.addModule(workletUrl);
        sourceNode = ctx.createMediaStreamSource(stream);
        workletNode = new AudioWorkletNode(ctx, 'phonorium-foley-cap', {
          numberOfInputs: 1,
          numberOfOutputs: 1,
          outputChannelCount: [1],
        });
        silentGain = ctx.createGain();
        silentGain.gain.value = 0;

        sourceNode.connect(workletNode);
        workletNode.connect(silentGain);
        silentGain.connect(ctx.destination);

        const chunks: Float32Array[] = [];
        let collected = 0;

        await new Promise<void>((resolve) => {
          const startedAt = performance.now();
          let finished = false;
          const finish = () => {
            if (finished) return;
            finished = true;
            clearInterval(timer);
            if (onProgress) onProgress(1);
            resolve();
          };

          const timer = window.setInterval(() => {
            const elapsed = (performance.now() - startedAt) / 1000;
            if (onProgress) onProgress(Math.min(1, elapsed / clampedSec));
            if (elapsed >= clampedSec) finish();
          }, 30);

          if (workletNode) {
            workletNode.port.onmessage = (ev: MessageEvent<Float32Array>) => {
              if (finished) return;
              const block = ev.data;
              chunks.push(block);
              collected += block.length;
              if (onProgress) {
                onProgress(Math.min(1, collected / maxSamples));
              }
              if (collected >= maxSamples) finish();
            };
          }
        });

        raw = concatFloat32(chunks, maxSamples);
      } catch {
        raw = await recordWithMediaRecorderFallback(stream, ctx, clampedSec, maxSamples, onProgress);
      }
    } else {
      raw = await recordWithMediaRecorderFallback(stream, ctx, clampedSec, maxSamples, onProgress);
    }

    return finalizeFoley(raw, sampleRate, 'Mic Foley', maxSamples);
  } finally {
    if (sourceNode) sourceNode.disconnect();
    if (workletNode) {
      workletNode.port.onmessage = null;
      workletNode.disconnect();
    }
    if (silentGain) silentGain.disconnect();
    if (workletUrl) URL.revokeObjectURL(workletUrl);
    for (const track of stream.getTracks()) {
      track.stop();
    }
    try {
      await ctx.close();
    } catch {
      // ignore close errors
    }
  }
}

async function recordWithMediaRecorderFallback(
  stream: MediaStream,
  ctx: AudioContext,
  clampedSec: number,
  maxSamples: number,
  onProgress?: (p: number) => void,
): Promise<Float32Array> {
  if (typeof MediaRecorder === 'undefined') {
    throw new Error('AudioWorklet and MediaRecorder are both unavailable.');
  }
  const parts: BlobPart[] = [];
  const recorder = new MediaRecorder(stream);
  const startedAt = performance.now();
  const timer = window.setInterval(() => {
    if (onProgress) {
      onProgress(Math.min(1, (performance.now() - startedAt) / (clampedSec * 1000)));
    }
  }, 30);

  await new Promise<void>((resolve, reject) => {
    recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) parts.push(ev.data);
    };
    recorder.onerror = () => reject(new Error('Microphone recording failed.'));
    recorder.onstop = () => resolve();
    recorder.start();
    window.setTimeout(() => {
      if (recorder.state !== 'inactive') recorder.stop();
    }, clampedSec * 1000);
  });

  clearInterval(timer);
  if (onProgress) onProgress(1);
  const blob = new Blob(parts, { type: recorder.mimeType || 'audio/webm' });
  const arr = await blob.arrayBuffer();
  const decoded = await ctx.decodeAudioData(arr);
  const ch0 = decoded.getChannelData(0);
  return ch0.slice(0, Math.min(ch0.length, maxSamples));
}

function createRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return (s / 4294967296) * 2 - 1;
  };
}

/**
 * Deterministic synthetic foley presets for instant mic-less testing & demo playback.
 */
export function synthesizeDemoFoley(
  kind: 'mug-tap' | 'paper-crinkle' | 'whistle',
  sampleRate = 48000,
): FoleyCaptureResult {
  const sr = Math.max(8000, Math.min(96000, sampleRate));

  if (kind === 'mug-tap') {
    const len = Math.min(MAX_FOLEY_SAMPLES, Math.floor(sr * 0.65));
    const buf = new Float32Array(len);
    const rand = createRng(1024);
    const hits = [
      { at: 0.02, amp: 1.0, f0: 1180 },
      { at: 0.24, amp: 0.62, f0: 1245 },
    ];
    for (const hit of hits) {
      const start = Math.floor(hit.at * sr);
      for (let i = start; i < len; i += 1) {
        const t = (i - start) / sr;
        const m0 = Math.sin(2 * Math.PI * hit.f0 * t) * Math.exp(-t * 14);
        const m1 = Math.sin(2 * Math.PI * hit.f0 * 2.41 * t) * Math.exp(-t * 28) * 0.45;
        const m2 = Math.sin(2 * Math.PI * hit.f0 * 4.18 * t) * Math.exp(-t * 52) * 0.22;
        const click = t < 0.004 ? rand() * Math.exp(-t * 950) * 0.65 : 0;
        buf[i] += (m0 + m1 + m2 + click) * hit.amp;
      }
    }
    return finalizeFoley(buf, sr, 'Mug Tap');
  }

  if (kind === 'paper-crinkle') {
    const len = Math.min(MAX_FOLEY_SAMPLES, Math.floor(sr * 1.15));
    const buf = new Float32Array(len);
    const rand = createRng(4099);
    const bursts = [0.03, 0.14, 0.23, 0.37, 0.49, 0.64, 0.78, 0.92];
    let prev = 0;
    for (let i = 0; i < len; i += 1) {
      const t = i / sr;
      let env = 0;
      for (let b = 0; b < bursts.length; b += 1) {
        const dt = t - bursts[b];
        if (dt >= 0 && dt < 0.09) {
          env += Math.exp(-dt * 42) * (0.6 + 0.4 * Math.sin(dt * 210 + b));
        }
      }
      const white = rand();
      const hp = white - prev * 0.86;
      prev = white;
      const crackle = Math.abs(white) > 0.88 ? Math.sign(white) * 1.8 : 0;
      buf[i] = (hp * 0.7 + crackle * 0.3) * env;
    }
    return finalizeFoley(buf, sr, 'Paper Crinkle');
  }

  // 'whistle': warm miniature wooden whistle glide with soft vibrato & breath
  const len = Math.min(MAX_FOLEY_SAMPLES, Math.floor(sr * 1.05));
  const buf = new Float32Array(len);
  const rand = createRng(8191);
  let phase = 0;
  let lp = 0;
  for (let i = 0; i < len; i += 1) {
    const t = i / sr;
    const attack = Math.min(1, t / 0.045);
    const release = t > 0.78 ? Math.max(0, 1 - (t - 0.78) / 0.24) : 1;
    const env = attack * release * release;
    const glide = 698.46 * (1 + 0.22 * (1 - Math.exp(-t * 5.2)));
    const vibrato = Math.sin(2 * Math.PI * 5.4 * t) * 11 * Math.min(1, t / 0.22);
    phase += (2 * Math.PI * (glide + vibrato)) / sr;
    const tone = Math.sin(phase) + 0.09 * Math.sin(phase * 2);
    lp = lp * 0.82 + rand() * 0.18;
    const breath = (rand() - lp) * 0.11;
    buf[i] = (tone + breath) * env;
  }
  return finalizeFoley(buf, sr, 'Whistle');
}
