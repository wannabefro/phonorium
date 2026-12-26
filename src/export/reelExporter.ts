import {
  AudioBufferSource,
  BufferTarget,
  CanvasSource,
  Mp4OutputFormat,
  Output,
  QUALITY_HIGH,
  WebMOutputFormat,
  getFirstEncodableAudioCodec,
  getFirstEncodableVideoCodec,
} from 'mediabunny';
import type { ExportAspect, ExportProgress, ExportResult } from '../types/phonorium.ts';

export interface ReelExportOptions {
  aspect: ExportAspect;
  durationSec: number;
  fps?: number;
  renderFrame: (
    ctx: CanvasRenderingContext2D,
    width: number,
    height: number,
    elapsedSec: number,
    progress: number,
  ) => void;
  audioStart?: () => void;
  audioStop?: () => Promise<AudioBuffer | null>;
  audioStream?: MediaStream | null;
  title?: string;
  preferFormat?: 'mp4' | 'webm';
  signal?: AbortSignal;
  onProgress?: (progress: ExportProgress) => void;
}

export interface CodecProbeResult {
  webCodecsVideoAvc: boolean;
  webCodecsVideoVp9: boolean;
  webCodecsAudioAac: boolean;
  webCodecsAudioOpus: boolean;
  mediabunnyVideoCodec: string | null;
  mediabunnyAudioCodec: string | null;
  mediaRecorderAvailable: boolean;
}

let hasWarmedEncoder = false;

function getDimensions(aspect: ExportAspect): { width: number; height: number } {
  return aspect === '9:16' ? { width: 720, height: 1280 } : { width: 720, height: 720 };
}

function createExportCanvas(width: number, height: number): {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
} {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) {
    throw new Error('Could not initialize 2D export canvas context.');
  }
  return { canvas, ctx };
}

function waitNextFrame(targetMs: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(new DOMException('Export canceled', 'AbortError'));
  }
  const remaining = targetMs - performance.now();
  if (remaining <= 4) {
    return new Promise<void>((resolve, reject) => {
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(() => {
          if (signal?.aborted) {
            reject(new DOMException('Export canceled', 'AbortError'));
          } else {
            resolve();
          }
        });
      } else {
        setTimeout(resolve, 0);
      }
    });
  }
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('Export canceled', 'AbortError'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, Math.max(0, Math.floor(remaining)));
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function waitPaintTick(): Promise<void> {
  return new Promise<void>((resolve) => {
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => resolve());
    } else {
      setTimeout(resolve, 16);
    }
  });
}

async function probeVideoConfig(config: VideoEncoderConfig): Promise<boolean> {
  if (typeof VideoEncoder === 'undefined' || typeof VideoEncoder.isConfigSupported !== 'function') {
    return false;
  }
  try {
    const res = await VideoEncoder.isConfigSupported(config);
    return Boolean(res.supported);
  } catch {
    return false;
  }
}

async function probeAudioConfig(config: AudioEncoderConfig): Promise<boolean> {
  if (typeof AudioEncoder === 'undefined' || typeof AudioEncoder.isConfigSupported !== 'function') {
    return false;
  }
  try {
    const res = await AudioEncoder.isConfigSupported(config);
    return Boolean(res.supported);
  } catch {
    return false;
  }
}

export async function probeExportCodecs(
  width = 720,
  height = 1280,
  fps = 30,
): Promise<CodecProbeResult> {
  const [avc, vp9, aac, opus] = await Promise.all([
    probeVideoConfig({
      codec: 'avc1.42001f',
      width,
      height,
      bitrate: 3_500_000,
      framerate: fps,
    }),
    probeVideoConfig({
      codec: 'vp09.00.10.08',
      width,
      height,
      bitrate: 3_000_000,
      framerate: fps,
    }),
    probeAudioConfig({
      codec: 'mp4a.40.2',
      sampleRate: 48000,
      numberOfChannels: 2,
      bitrate: 128_000,
    }),
    probeAudioConfig({
      codec: 'opus',
      sampleRate: 48000,
      numberOfChannels: 2,
      bitrate: 128_000,
    }),
  ]);

  let mbVideo: string | null = null;
  let mbAudio: string | null = null;

  if (typeof VideoEncoder !== 'undefined') {
    try {
      mbVideo = await getFirstEncodableVideoCodec(['avc', 'vp9'], {
        width,
        height,
        quality: QUALITY_HIGH,
        frameRate: fps,
      });
    } catch {
      mbVideo = null;
    }
  }

  if (typeof AudioEncoder !== 'undefined') {
    try {
      mbAudio = await getFirstEncodableAudioCodec(['aac', 'opus'], {
        numberOfChannels: 2,
        sampleRate: 48000,
        quality: QUALITY_HIGH,
      });
    } catch {
      mbAudio = null;
    }
  }

  return {
    webCodecsVideoAvc: avc,
    webCodecsVideoVp9: vp9,
    webCodecsAudioAac: aac,
    webCodecsAudioOpus: opus,
    mediabunnyVideoCodec: mbVideo,
    mediabunnyAudioCodec: mbAudio,
    mediaRecorderAvailable: typeof MediaRecorder === 'function',
  };
}

function normalizeAudioBuffer(
  raw: AudioBuffer | null,
  targetDurationSec: number,
  fallbackSampleRate = 48000,
): AudioBuffer {
  const sampleRate = raw?.sampleRate && raw.sampleRate >= 8000 ? raw.sampleRate : fallbackSampleRate;
  const targetLength = Math.max(1, Math.round(targetDurationSec * sampleRate));
  const channels = 2;
  const out = new AudioBuffer({
    length: targetLength,
    numberOfChannels: channels,
    sampleRate,
  });

  if (!raw || raw.length === 0) {
    return out;
  }

  const copyLength = Math.min(raw.length, targetLength);
  for (let ch = 0; ch < channels; ch++) {
    const srcChannel = ch < raw.numberOfChannels ? raw.getChannelData(ch) : raw.getChannelData(0);
    const dstChannel = out.getChannelData(ch);
    dstChannel.set(srcChannel.subarray(0, copyLength));

    // Gentle 20ms tail fade-out avoids clicks when clipping loop audio to reel duration.
    const fadeSamples = Math.min(Math.floor(sampleRate * 0.02), copyLength);
    for (let i = 0; i < fadeSamples; i++) {
      const idx = copyLength - 1 - i;
      dstChannel[idx] *= i / Math.max(1, fadeSamples);
    }
  }

  return out;
}

function isAbortError(err: unknown): boolean {
  return err instanceof DOMException && err.name === 'AbortError';
}

function pickRecorderMimeType(): string {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') {
    return '';
  }
  const candidates = [
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=vp8,opus',
    'video/webm;codecs=vp9',
    'video/webm;codecs=vp8',
    'video/webm',
  ];
  for (const mime of candidates) {
    try {
      if (MediaRecorder.isTypeSupported(mime)) return mime;
    } catch {
      // Ignore probe error and try next MIME candidate.
    }
  }
  return '';
}

async function exportWithMediaRecorder(
  options: ReelExportOptions,
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  fps: number,
  startedAtMs: number,
  reason: string,
): Promise<ExportResult> {
  if (typeof MediaRecorder !== 'function' || typeof canvas.captureStream !== 'function') {
    throw new Error(`Export unavailable: ${reason}, and MediaRecorder is unsupported in this browser.`);
  }

  options.onProgress?.({
    stage: 'fallback',
    progress: 0.08,
    message: `Using MediaRecorder WebM fallback (${reason}).`,
    codecInfo: 'MediaRecorder · WebM',
  });

  const mimeType = pickRecorderMimeType();
  const canvasStream = canvas.captureStream(fps);
  const combinedTracks: MediaStreamTrack[] = [...canvasStream.getVideoTracks()];
  if (options.audioStream) {
    for (const track of options.audioStream.getAudioTracks()) {
      combinedTracks.push(track);
    }
  }
  const stream = new MediaStream(combinedTracks);

  let recorder: MediaRecorder;
  try {
    recorder = mimeType
      ? new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 3_000_000 })
      : new MediaRecorder(stream);
  } catch {
    recorder = new MediaRecorder(stream);
  }

  const chunks: Blob[] = [];
  let recorderError: Error | null = null;

  const stoppedPromise = new Promise<Blob>((resolve, reject) => {
    recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) chunks.push(ev.data);
    };
    recorder.onerror = () => {
      recorderError = new Error('MediaRecorder failed during recording.');
      reject(recorderError);
    };
    recorder.onstop = () => {
      if (recorderError) return;
      const finalMime = recorder.mimeType || mimeType || 'video/webm';
      resolve(new Blob(chunks, { type: finalMime }));
    };
  });

  const totalFrames = Math.max(1, Math.round(options.durationSec * fps));
  const frameIntervalMs = 1000 / fps;
  let audioStarted = false;

  try {
    // Prime first frame before recorder starts so frame 0 is crisp.
    options.renderFrame(ctx, width, height, 0, 0);
    recorder.start(250);
    if (options.audioStart) {
      options.audioStart();
      audioStarted = true;
    }

    const captureStart = performance.now();
    for (let i = 0; i < totalFrames; i++) {
      if (options.signal?.aborted) {
        throw new DOMException('Export canceled', 'AbortError');
      }
      const elapsedSec = i / fps;
      const progress = (i + 1) / totalFrames;
      options.renderFrame(ctx, width, height, elapsedSec, progress);
      options.onProgress?.({
        stage: 'recording',
        progress: 0.1 + progress * 0.8,
        message: `Recording WebM fallback… ${Math.round(progress * 100)}%`,
        codecInfo: 'MediaRecorder · WebM',
      });
      await waitNextFrame(captureStart + (i + 1) * frameIntervalMs, options.signal);
    }

    if (recorder.state !== 'inactive') {
      recorder.stop();
    }
    if (audioStarted && options.audioStop) {
      audioStarted = false;
      await options.audioStop().catch(() => null);
    }

    const blob = await stoppedPromise;
    const finalMime = blob.type || mimeType || 'video/webm';
    const url = URL.createObjectURL(blob);
    const encodeMs = Math.round(performance.now() - startedAtMs);

    options.onProgress?.({
      stage: 'done',
      progress: 1,
      message: 'WebM reel ready.',
      codecInfo: 'MediaRecorder · WebM',
    });

    return {
      blob,
      url,
      mimeType: finalMime,
      extension: 'webm',
      durationSec: options.durationSec,
      encoderUsed: `MediaRecorder (${finalMime})`,
      byteSize: blob.size,
      encodeMs,
    };
  } catch (err) {
    if (recorder.state !== 'inactive') {
      try {
        recorder.stop();
      } catch {
        // Ignore stop errors during cleanup.
      }
    }
    if (audioStarted && options.audioStop) {
      await options.audioStop().catch(() => null);
    }
    throw err;
  } finally {
    for (const track of canvasStream.getTracks()) {
      track.stop();
    }
  }
}

export async function exportReel(options: ReelExportOptions): Promise<ExportResult> {
  const startedAtMs = performance.now();
  const fps = options.fps ?? 30;
  const durationSec = Math.max(1, options.durationSec);
  const { width, height } = getDimensions(options.aspect);
  const wantAudio = Boolean(options.audioStart && options.audioStop);

  options.onProgress?.({
    stage: 'probing',
    progress: 0.02,
    message: 'Probing hardware video and audio encoders…',
  });

  const { canvas, ctx } = createExportCanvas(width, height);
  const probe = await probeExportCodecs(width, height, fps);

  const canMp4 = probe.webCodecsVideoAvc && (!wantAudio || probe.webCodecsAudioAac);
  const canWebm = probe.webCodecsVideoVp9 && (!wantAudio || probe.webCodecsAudioOpus);

  let formatChoice: 'mp4' | 'webm' | null = null;
  if (options.preferFormat === 'webm') {
    if (canWebm) formatChoice = 'webm';
    else if (canMp4) formatChoice = 'mp4';
  } else {
    if (canMp4) formatChoice = 'mp4';
    else if (canWebm) formatChoice = 'webm';
  }

  if (!formatChoice) {
    const missingReason =
      !probe.webCodecsVideoAvc && !probe.webCodecsVideoVp9
        ? 'WebCodecs video encoder unavailable'
        : 'WebCodecs audio encoder unavailable';
    return exportWithMediaRecorder(options, canvas, ctx, width, height, fps, startedAtMs, missingReason);
  }

  const videoCodec = formatChoice === 'mp4' ? 'avc' : 'vp9';
  const audioCodec = formatChoice === 'mp4' ? 'aac' : 'opus';
  const codecInfo =
    formatChoice === 'mp4'
      ? wantAudio
        ? 'WebCodecs · H.264 + AAC (MP4)'
        : 'WebCodecs · H.264 (MP4)'
      : wantAudio
        ? 'WebCodecs · VP9 + Opus (WebM)'
        : 'WebCodecs · VP9 (WebM)';

  if (!hasWarmedEncoder) {
    options.onProgress?.({
      stage: 'warming',
      progress: 0.05,
      message: 'Warming up hardware encoder...',
      codecInfo,
    });
    hasWarmedEncoder = true;
    await waitPaintTick();
  }

  const target = new BufferTarget();
  const output =
    formatChoice === 'mp4'
      ? new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target })
      : new Output({ format: new WebMOutputFormat(), target });

  const videoSource = new CanvasSource(canvas, {
    codec: videoCodec,
    quality: QUALITY_HIGH,
    keyFrameInterval: 2,
  });
  output.addVideoTrack(videoSource, { frameRate: fps });

  let audioSource: AudioBufferSource | null = null;
  if (wantAudio) {
    audioSource = new AudioBufferSource({
      codec: audioCodec,
      quality: QUALITY_HIGH,
    });
    output.addAudioTrack(audioSource);
  }

  if (options.title) {
    output.setMetadataTags({ title: options.title });
  }

  let audioStarted = false;
  let outputStarted = false;
  let outputFinalized = false;

  try {
    await output.start();
    outputStarted = true;

    const totalFrames = Math.max(1, Math.round(durationSec * fps));
    const frameDurationSec = 1 / fps;
    const frameIntervalMs = 1000 / fps;

    if (wantAudio && options.audioStart) {
      options.audioStart();
      audioStarted = true;
    }

    const captureStart = performance.now();
    for (let i = 0; i < totalFrames; i++) {
      if (options.signal?.aborted) {
        throw new DOMException('Export canceled', 'AbortError');
      }

      const elapsedSec = i * frameDurationSec;
      const progress = (i + 1) / totalFrames;
      options.renderFrame(ctx, width, height, elapsedSec, progress);

      await videoSource.add(elapsedSec, frameDurationSec);

      options.onProgress?.({
        stage: 'recording',
        progress: 0.08 + progress * 0.78,
        message: `Capturing & encoding frame ${i + 1}/${totalFrames}`,
        codecInfo,
      });

      if (i + 1 < totalFrames) {
        await waitNextFrame(captureStart + (i + 1) * frameIntervalMs, options.signal);
      }
    }

    let rawAudio: AudioBuffer | null = null;
    if (audioStarted && options.audioStop) {
      audioStarted = false;
      rawAudio = await options.audioStop();
    }

    videoSource.close();

    options.onProgress?.({
      stage: 'muxing',
      progress: 0.92,
      message: wantAudio ? 'Muxing synchronized audio track…' : 'Finalizing container…',
      codecInfo,
    });

    if (audioSource) {
      const normalized = normalizeAudioBuffer(rawAudio, totalFrames * frameDurationSec);
      await audioSource.add(normalized);
      audioSource.close();
    }

    await output.finalize();
    outputFinalized = true;

    const buffer = target.buffer;
    if (!buffer || buffer.byteLength === 0) {
      throw new Error('Mediabunny produced an empty output buffer.');
    }

    const mimeType =
      (await output.getMimeType().catch(() => '')) ||
      (formatChoice === 'mp4' ? 'video/mp4' : 'video/webm');
    const blob = new Blob([buffer], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const encodeMs = Math.round(performance.now() - startedAtMs);

    options.onProgress?.({
      stage: 'done',
      progress: 1,
      message: `${formatChoice.toUpperCase()} reel ready (${Math.round(blob.size / 1024)} KB).`,
      codecInfo,
    });

    return {
      blob,
      url,
      mimeType,
      extension: formatChoice,
      durationSec: totalFrames * frameDurationSec,
      encoderUsed: codecInfo,
      byteSize: blob.size,
      encodeMs,
    };
  } catch (err) {
    if (audioStarted && options.audioStop) {
      await options.audioStop().catch(() => null);
    }
    if (outputStarted && !outputFinalized) {
      await output.cancel().catch(() => {});
    }
    if (isAbortError(err)) {
      throw err;
    }

    const message = err instanceof Error ? err.message : 'WebCodecs encoder failure';
    return exportWithMediaRecorder(options, canvas, ctx, width, height, fps, startedAtMs, message);
  }
}
