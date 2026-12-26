import type { DioramaPatch } from '../types/phonorium.ts';

export interface TranscriptionProgress {
  status: string;
  progress?: number;
}

export interface BuiltInAiProbe {
  available: boolean;
  api: string | null;
}

interface BuiltInLanguageModelSession {
  prompt(input: string): Promise<string>;
  destroy?: () => void;
}

interface BuiltInLanguageModelFactory {
  availability?: () => Promise<string>;
  create(options?: Record<string, unknown>): Promise<BuiltInLanguageModelSession>;
}

interface BuiltInSummarizerSession {
  summarize(input: string): Promise<string>;
  destroy?: () => void;
}

interface BuiltInSummarizerFactory {
  availability?: () => Promise<string>;
  create(options?: Record<string, unknown>): Promise<BuiltInSummarizerSession>;
}

interface GlobalAiSurface {
  LanguageModel?: BuiltInLanguageModelFactory;
  Summarizer?: BuiltInSummarizerFactory;
  ai?: {
    languageModel?: BuiltInLanguageModelFactory;
    summarizer?: BuiltInSummarizerFactory;
  };
}

type AsrPipelineFn = (
  audio: Float32Array,
  options?: { return_timestamps?: boolean; language?: string; task?: string },
) => Promise<{ text: string } | Array<{ text: string }>>;

let cachedTranscriber: AsrPipelineFn | null = null;
let loadingPromise: Promise<AsrPipelineFn> | null = null;

export function detectSafariOrIOSWebKit(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  const isIOS =
    /iPhone|iPad|iPod/i.test(ua) ||
    (/Macintosh/i.test(ua) && typeof navigator.maxTouchPoints === 'number' && navigator.maxTouchPoints > 1);
  const isOtherBrowser = /Chrome|Chromium|CriOS|FxiOS|Edg|EdgiOS|OPR|OPiOS|Android/i.test(ua);
  const isSafari = /Safari/i.test(ua) && !isOtherBrowser;
  return isIOS || isSafari;
}

function resampleTo16kMono(pcm: Float32Array, sourceRate: number): Float32Array {
  const targetRate = 16000;
  if (pcm.length === 0) return new Float32Array(0);
  if (!Number.isFinite(sourceRate) || sourceRate <= 0 || Math.abs(sourceRate - targetRate) < 1) {
    return pcm.slice();
  }

  const ratio = sourceRate / targetRate;
  const outLength = Math.max(1, Math.floor(pcm.length / ratio));
  const out = new Float32Array(outLength);

  for (let i = 0; i < outLength; i++) {
    const srcPos = i * ratio;
    const idx = Math.floor(srcPos);
    const frac = srcPos - idx;
    const a = pcm[idx] ?? 0;
    const b = pcm[Math.min(idx + 1, pcm.length - 1)] ?? a;
    out[i] = a + (b - a) * frac;
  }

  return out;
}

function formatSnippet(rawText: string): string {
  const cleaned = rawText
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '';
  if (cleaned.length <= 64) return cleaned;
  return cleaned.slice(0, 61).trimEnd() + '...';
}

const TRANSFORMERS_CDN_URL =
  'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2/dist/transformers.web.min.js';

interface TransformersRuntime {
  env?: {
    allowLocalModels?: boolean;
    backends?: {
      onnx?: {
        wasm?: {
          numThreads?: number;
          proxy?: boolean;
        };
      };
    };
  };
  pipeline(
    task: string,
    model: string,
    options?: Record<string, unknown>,
  ): Promise<unknown>;
}

async function loadWhisperPipeline(onProgress?: (info: TranscriptionProgress) => void): Promise<AsrPipelineFn> {
  if (cachedTranscriber) return cachedTranscriber;
  if (loadingPromise) return loadingPromise;

  loadingPromise = (async () => {
    onProgress?.({ status: 'loading-runtime', progress: 0.02 });
    const transformers = (await import(/* @vite-ignore */ TRANSFORMERS_CDN_URL)) as TransformersRuntime;
    const isWebKit = detectSafariOrIOSWebKit();

    if (transformers.env) {
      transformers.env.allowLocalModels = false;
      const onnx = transformers.env.backends?.onnx;
      if (onnx?.wasm) {
        if (isWebKit || typeof crossOriginIsolated === 'undefined' || !crossOriginIsolated) {
          onnx.wasm.numThreads = 1;
        }
        if (isWebKit) {
          // Avoid WebKit 26.2+ ONNX JSEP/WebGPU memory leak by staying on plain single-threaded WASM.
          onnx.wasm.proxy = false;
        }
      }
    }

    onProgress?.({
      status: isWebKit ? 'loading-model-wasm-safari' : 'loading-model-wasm',
      progress: 0.05,
    });

    const progressCallback = (ev: { status?: string; progress?: number }) => {
      const normalized =
        typeof ev.progress === 'number' && Number.isFinite(ev.progress)
          ? Math.min(1, Math.max(0, ev.progress > 1 ? ev.progress / 100 : ev.progress))
          : undefined;
      onProgress?.({
        status: ev.status ?? 'downloading',
        progress: normalized,
      });
    };

    const pipe = await transformers.pipeline(
      'automatic-speech-recognition',
      'Xenova/whisper-tiny.en',
      {
        device: 'wasm',
        dtype: 'q8',
        progress_callback: progressCallback,
      },
    );

    const asr = pipe as unknown as AsrPipelineFn;
    cachedTranscriber = asr;
    return asr;
  })();

  try {
    return await loadingPromise;
  } catch (err) {
    loadingPromise = null;
    throw err;
  }
}

export async function transcribeVoiceMemo(
  pcm: Float32Array,
  sampleRate: number,
  onProgress?: (info: TranscriptionProgress) => void,
): Promise<string> {
  if (!pcm || pcm.length === 0) {
    return '';
  }

  const transcriber = await loadWhisperPipeline(onProgress);
  onProgress?.({ status: 'transcribing', progress: 0.92 });

  const audio16k = resampleTo16kMono(pcm, sampleRate);
  const result = await transcriber(audio16k, { return_timestamps: false });
  const text = Array.isArray(result) ? result[0]?.text ?? '' : result.text ?? '';
  onProgress?.({ status: 'done', progress: 1 });
  return formatSnippet(text);
}

function getGlobalAi(): GlobalAiSurface {
  const g = typeof window !== 'undefined' ? window : typeof self !== 'undefined' ? self : null;
  return (g ?? {}) as unknown as GlobalAiSurface;
}

export function probeChromeBuiltInAI(): BuiltInAiProbe {
  if (typeof window === 'undefined' && typeof self === 'undefined') {
    return { available: false, api: null };
  }
  const g = getGlobalAi();

  if (g.LanguageModel && typeof g.LanguageModel.create === 'function') {
    return { available: true, api: 'LanguageModel' };
  }
  if (g.ai?.languageModel && typeof g.ai.languageModel.create === 'function') {
    return { available: true, api: 'self.ai.languageModel' };
  }
  if (g.Summarizer && typeof g.Summarizer.create === 'function') {
    return { available: true, api: 'Summarizer' };
  }
  if (g.ai?.summarizer && typeof g.ai.summarizer.create === 'function') {
    return { available: true, api: 'self.ai.summarizer' };
  }

  return { available: false, api: null };
}

export async function draftLinerNotes(patch: DioramaPatch): Promise<string | null> {
  const probe = probeChromeBuiltInAI();
  if (!probe.available) return null;

  const g = getGlobalAi();
  const materialCounts = new Map<string, number>();
  for (const token of patch.tokens) {
    materialCounts.set(token.material, (materialCounts.get(token.material) ?? 0) + 1);
  }
  const materialsSummary =
    Array.from(materialCounts.entries())
      .map(([mat, count]) => `${count} ${mat}`)
      .join(', ') || 'bare stage';

  const promptText = [
    'Write 3 brief cassette J-card liner note lines (timestamps 00:00, 00:04, 00:09, max 8 words each) for this miniature acoustic diorama patch.',
    `Title: ${patch.title}`,
    `Materials: ${materialsSummary}`,
    `Tape: wow ${Math.round(patch.tape.wow * 100)}%, flutter ${Math.round(patch.tape.flutter * 100)}%, saturation ${Math.round(patch.tape.saturation * 100)}%, speed ${patch.tape.speed.toFixed(2)}x, rain ${patch.tape.ambientRain ? 'on' : 'off'}.`,
    patch.foleyTranscript ? `Foley memo: "${patch.foleyTranscript}"` : '',
  ]
    .filter(Boolean)
    .join('\n');

  const lm = g.LanguageModel ?? g.ai?.languageModel;
  if (lm && typeof lm.create === 'function') {
    try {
      if (typeof lm.availability === 'function') {
        const avail = await lm.availability();
        if (avail === 'unavailable' || avail === 'no') return null;
      }
      const session = await lm.create();
      try {
        const response = await session.prompt(promptText);
        const trimmed = response.trim();
        return trimmed.length > 0 ? trimmed.slice(0, 400) : null;
      } finally {
        session.destroy?.();
      }
    } catch {
      return null;
    }
  }

  const summarizer = g.Summarizer ?? g.ai?.summarizer;
  if (summarizer && typeof summarizer.create === 'function') {
    try {
      if (typeof summarizer.availability === 'function') {
        const avail = await summarizer.availability();
        if (avail === 'unavailable' || avail === 'no') return null;
      }
      const session = await summarizer.create({ type: 'key-points', length: 'short' });
      try {
        const response = await session.summarize(promptText);
        const trimmed = response.trim();
        return trimmed.length > 0 ? trimmed.slice(0, 400) : null;
      } finally {
        session.destroy?.();
      }
    } catch {
      return null;
    }
  }

  return null;
}
