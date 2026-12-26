import type {
  AudioTelemetry,
  CapabilityProbeItem,
  RendererTelemetry,
  StorageStats,
  TelemetrySnapshot,
} from '../types/phonorium';

let auditInstalled = false;
let uploadedBytesCounter = 0;

function estimateBodyBytes(body: BodyInit | null | undefined): number {
  if (!body) return 0;
  if (typeof body === 'string') {
    return new TextEncoder().encode(body).byteLength;
  }
  if (body instanceof ArrayBuffer) return body.byteLength;
  if (ArrayBuffer.isView(body)) return body.byteLength;
  if (typeof Blob !== 'undefined' && body instanceof Blob) return body.size;
  if (typeof URLSearchParams !== 'undefined' && body instanceof URLSearchParams) {
    return new TextEncoder().encode(body.toString()).byteLength;
  }
  if (typeof FormData !== 'undefined' && body instanceof FormData) {
    let total = 0;
    for (const [, value] of body.entries()) {
      total += typeof value === 'string' ? new TextEncoder().encode(value).byteLength : value.size;
    }
    return total;
  }
  return 0;
}

function isSameOriginUrl(rawUrl: string): boolean {
  try {
    const resolved = new URL(rawUrl, window.location.href);
    return resolved.origin === window.location.origin;
  } catch {
    return true;
  }
}

export function installUploadAuditor(): void {
  if (auditInstalled || typeof window === 'undefined') return;
  auditInstalled = true;

  if (typeof window.fetch === 'function') {
    const originalFetch = window.fetch.bind(window);
    window.fetch = function auditedFetch(input: RequestInfo | URL, init?: RequestInit) {
      const urlStr =
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
      if (method !== 'GET' && method !== 'HEAD') {
        const bytes = estimateBodyBytes(init?.body);
        if (bytes > 0 || !isSameOriginUrl(urlStr)) {
          uploadedBytesCounter += bytes;
        }
      }
      return originalFetch(input, init);
    };
  }

  if (typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
    const originalBeacon = navigator.sendBeacon.bind(navigator);
    navigator.sendBeacon = function auditedBeacon(url: string | URL, data?: BodyInit | null) {
      uploadedBytesCounter += estimateBodyBytes(data);
      return originalBeacon(url, data);
    };
  }
}

export function getUploadedBytes(): number {
  return uploadedBytesCounter;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function getLocalResourceTransfer(): { bytes: number; count: number } {
  if (typeof performance === 'undefined' || typeof performance.getEntriesByType !== 'function') {
    return { bytes: 0, count: 0 };
  }
  const entries = performance.getEntriesByType('resource') as PerformanceResourceTiming[];
  let bytes = 0;
  for (const entry of entries) {
    bytes += entry.transferSize || entry.encodedBodySize || 0;
  }
  return { bytes, count: entries.length };
}

function cssSupportsCheck(condition: string): boolean {
  try {
    return typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && CSS.supports(condition);
  } catch {
    return false;
  }
}

function detectViewTransitionRule(): boolean {
  try {
    if (typeof document === 'undefined') return false;
    for (const sheet of Array.from(document.styleSheets)) {
      try {
        for (const rule of Array.from(sheet.cssRules)) {
          const text = rule.cssText ?? '';
          if (text.includes('@view-transition')) return true;
        }
      } catch {
        // Ignore cross-origin sheets if any
      }
    }
    return 'onpageswap' in window && 'onpagereveal' in window;
  } catch {
    return false;
  }
}

export function probeHtmlInCanvas(): boolean {
  if (typeof document === 'undefined') return false;
  try {
    const canvas = document.createElement('canvas');
    canvas.setAttribute('content', 'drawable');
    return (canvas as unknown as { content?: string }).content === 'drawable';
  } catch {
    return false;
  }
}

export function probeChromeBuiltInAI(): { available: boolean; api: string | null } {
  if (typeof window === 'undefined') return { available: false, api: null };
  const w = window as unknown as Record<string, unknown>;
  const s = typeof self !== 'undefined' ? (self as unknown as Record<string, unknown>) : {};
  if ('LanguageModel' in w && w.LanguageModel) return { available: true, api: 'LanguageModel' };
  if ('Summarizer' in w && w.Summarizer) return { available: true, api: 'Summarizer' };
  const aiObj = (w.ai ?? s.ai) as Record<string, unknown> | undefined;
  if (aiObj?.languageModel) return { available: true, api: 'ai.languageModel' };
  if (aiObj?.summarizer) return { available: true, api: 'ai.summarizer' };
  return { available: false, api: null };
}

export function collectCssSupports(): CapabilityProbeItem[] {
  const hasViewTransition = detectViewTransitionRule();
  const hasStartViewTransition = typeof document !== 'undefined' && 'startViewTransition' in document;

  const items: CapabilityProbeItem[] = [
    {
      id: 'css-light-dark',
      label: 'light-dark() color function',
      tier: 1,
      tierLabel: 'Tier 1 · Baseline 2026',
      supported: cssSupportsCheck('color: light-dark(#000, #fff)'),
      detail: 'Dual warm paper / darkroom tokens driven by color-scheme',
      replaces: 'JS theme-class token duplication',
      fallback: '@supports not (...) static palette override',
    },
    {
      id: 'css-view-transition',
      label: '@view-transition (Cross-Doc MPA)',
      tier: 1,
      tierLabel: 'Tier 1 · Baseline 2026',
      supported: hasViewTransition,
      partial: !hasViewTransition && hasStartViewTransition,
      detail: hasViewTransition
        ? '@view-transition { navigation: auto } active across /, /bench/, /archive/, /xray/'
        : hasStartViewTransition
          ? 'Same-doc startViewTransition present; cross-doc rule inactive'
          : 'Standard instant MPA navigation',
      replaces: 'SPA router transition wrappers',
      fallback: 'Zero-flicker standard MPA links',
    },
    {
      id: 'css-scroll-timeline',
      label: 'animation-timeline: scroll()',
      tier: 1,
      tierLabel: 'Tier 1 · Baseline 2026',
      supported: cssSupportsCheck('animation-timeline: scroll()'),
      detail: 'Compositor-thread brass reading progress gauge',
      replaces: 'scroll event listeners & Framer scroll hooks',
      fallback: 'Hidden progress bar, full legibility',
    },
    {
      id: 'css-view-timeline',
      label: 'animation-timeline: view()',
      tier: 1,
      tierLabel: 'Tier 1 · Baseline 2026',
      supported: cssSupportsCheck('animation-timeline: view()'),
      detail: 'Zero-JS editorial section entrance choreography',
      replaces: 'IntersectionObserver reveal libraries',
      fallback: 'Content renders at full opacity immediately',
    },
    {
      id: 'css-popover-open',
      label: ':popover-open pseudo-class',
      tier: 1,
      tierLabel: 'Tier 1 · Baseline 2026',
      supported: cssSupportsCheck('selector(:popover-open)'),
      detail: 'Native top-layer styling for X-Ray HUD & bench control trays',
      replaces: 'Radix / Floating UI portal overlays',
      fallback: '[data-open="true"] JS toggle attribute',
    },
    {
      id: 'css-media-playing',
      label: 'Media pseudo-class :playing',
      tier: 1,
      tierLabel: 'Tier 1 · Baseline 2026',
      supported: cssSupportsCheck('selector(:playing)'),
      detail: 'Drives live PLAY / PAUSE / MUTE / SEEK hardware LEDs on <video>',
      replaces: 'JS video event state mirrors',
      fallback: 'Native video transport controls remain usable',
    },
    {
      id: 'css-anchor-name',
      label: 'anchor-name / position-anchor',
      tier: 2,
      tierLabel: 'Tier 2 · Progressive',
      supported: cssSupportsCheck('anchor-name: --ph') && cssSupportsCheck('position-anchor: --ph'),
      detail: 'Hardware tray popovers tethered above exact rail buttons',
      replaces: 'Popper.js / Floating UI geometry loops',
      fallback: 'Centered bottom floating tray positioning',
    },
    {
      id: 'css-contrast-color',
      label: 'contrast-color()',
      tier: 2,
      tierLabel: 'Tier 2 · Progressive',
      supported: cssSupportsCheck('color: contrast-color(#333)'),
      detail: 'Auto-legible ink on custom tinted cassette shells & buttons',
      replaces: 'TinyColor / Chroma luminance helpers',
      fallback: 'JS relative-luminance data-ink fallback attribute',
    },
    {
      id: 'css-relative-color',
      label: 'Relative color oklch(from ...)',
      tier: 1,
      tierLabel: 'Tier 1 · Baseline 2026',
      supported: cssSupportsCheck('background: oklch(from #b8924a calc(l - 0.12) c h)'),
      detail: 'Derives recessed spool window & label strip from --shell',
      replaces: 'SASS darken() / manual palette arrays',
      fallback: 'Translucent black/white depth scrim overlay',
    },
    {
      id: 'css-base-select',
      label: 'appearance: base-select',
      tier: 2,
      tierLabel: 'Tier 2 · Progressive',
      supported: cssSupportsCheck('appearance: base-select'),
      detail: 'Rich material swatch dots & harmonic ratios inside <select>',
      replaces: 'Custom ARIA listbox dropdown bundles',
      fallback: 'Clean native OS <select> control',
    },
    {
      id: 'css-field-sizing',
      label: 'field-sizing: content',
      tier: 2,
      tierLabel: 'Tier 2 · Progressive',
      supported: cssSupportsCheck('field-sizing: content'),
      detail: 'Auto-growing cassette J-card liner notes textarea',
      replaces: 'react-textarea-autosize / scrollHeight hacks',
      fallback: 'Fixed min-height scrollable textarea',
    },
    {
      id: 'css-shape',
      label: 'clip-path: shape()',
      tier: 2,
      tierLabel: 'Tier 2 · Progressive',
      supported: cssSupportsCheck('clip-path: shape(from 0% 0%, line to 100% 100%)'),
      detail: 'Responsive scalloped corner notch on cassette J-card stickers',
      replaces: 'Hardcoded SVG clipPath masks',
      fallback: 'Crisp chamfered border-radius card corners',
    },
    {
      id: 'css-random',
      label: 'CSS random() values',
      tier: 3,
      tierLabel: 'Tier 3 · Bleeding Edge',
      supported: cssSupportsCheck('width: random(1px, 2px)'),
      detail: 'Subtle tactile tilt variation on physical J-card labels',
      replaces: 'Seeded inline Math.random() style loops',
      fallback: 'Steady aligned architectural geometry',
    },
  ];

  return items;
}

export interface WebCodecsProbeResult {
  videoAvc: boolean;
  videoAvcHardware: string;
  videoVp9: boolean;
  videoVp9Hardware: string;
  audioAac: boolean;
  audioOpus: boolean;
  available: boolean;
}

export async function probeWebCodecs(): Promise<WebCodecsProbeResult> {
  const result: WebCodecsProbeResult = {
    videoAvc: false,
    videoAvcHardware: 'Unavailable',
    videoVp9: false,
    videoVp9Hardware: 'Unavailable',
    audioAac: false,
    audioOpus: false,
    available: typeof window !== 'undefined' && 'VideoEncoder' in window && 'AudioEncoder' in window,
  };

  if (typeof window === 'undefined') return result;

  if ('VideoEncoder' in window && typeof VideoEncoder.isConfigSupported === 'function') {
    try {
      const avc = await VideoEncoder.isConfigSupported({
        codec: 'avc1.42001f',
        width: 720,
        height: 720,
        bitrate: 2_500_000,
        framerate: 30,
      });
      result.videoAvc = Boolean(avc.supported);
      result.videoAvcHardware = avc.supported
        ? avc.config?.hardwareAcceleration ?? 'no-preference'
        : 'Unsupported';
    } catch {
      result.videoAvcHardware = 'Probe failed';
    }

    try {
      const vp9 = await VideoEncoder.isConfigSupported({
        codec: 'vp09.00.10.08',
        width: 720,
        height: 720,
        bitrate: 2_500_000,
        framerate: 30,
      });
      result.videoVp9 = Boolean(vp9.supported);
      result.videoVp9Hardware = vp9.supported
        ? vp9.config?.hardwareAcceleration ?? 'no-preference'
        : 'Unsupported';
    } catch {
      result.videoVp9Hardware = 'Probe failed';
    }
  }

  if ('AudioEncoder' in window && typeof AudioEncoder.isConfigSupported === 'function') {
    try {
      const aac = await AudioEncoder.isConfigSupported({
        codec: 'mp4a.40.2',
        sampleRate: 48000,
        numberOfChannels: 2,
        bitrate: 128_000,
      });
      result.audioAac = Boolean(aac.supported);
    } catch {
      result.audioAac = false;
    }

    try {
      const opus = await AudioEncoder.isConfigSupported({
        codec: 'opus',
        sampleRate: 48000,
        numberOfChannels: 2,
        bitrate: 128_000,
      });
      result.audioOpus = Boolean(opus.supported);
    } catch {
      result.audioOpus = false;
    }
  }

  return result;
}

export interface GpuProbeResult {
  apiPresent: boolean;
  adapterAvailable: boolean;
  adapterName: string;
  adapterVendor: string;
  adapterArch: string;
}

export async function probeWebGpu(): Promise<GpuProbeResult> {
  const nav = typeof navigator !== 'undefined' ? (navigator as Navigator & { gpu?: { requestAdapter?: () => Promise<{ info?: { device?: string; vendor?: string; architecture?: string; description?: string } } | null> } }) : undefined;
  if (!nav?.gpu || typeof nav.gpu.requestAdapter !== 'function') {
    return {
      apiPresent: false,
      adapterAvailable: false,
      adapterName: 'No navigator.gpu',
      adapterVendor: '—',
      adapterArch: '—',
    };
  }
  try {
    const adapter = await nav.gpu.requestAdapter();
    if (!adapter) {
      return {
        apiPresent: true,
        adapterAvailable: false,
        adapterName: 'Adapter null (fallback active)',
        adapterVendor: '—',
        adapterArch: '—',
      };
    }
    const info = adapter.info;
    return {
      apiPresent: true,
      adapterAvailable: true,
      adapterName: info?.description || info?.device || 'WebGPU Adapter',
      adapterVendor: info?.vendor || 'unknown',
      adapterArch: info?.architecture || 'unknown',
    };
  } catch (err) {
    return {
      apiPresent: true,
      adapterAvailable: false,
      adapterName: err instanceof Error ? err.message : 'Adapter request failed',
      adapterVendor: '—',
      adapterArch: '—',
    };
  }
}

export async function collectTelemetry(runtime?: {
  renderer?: RendererTelemetry;
  audio?: AudioTelemetry;
  storage?: StorageStats;
}): Promise<TelemetrySnapshot> {
  installUploadAuditor();

  const [gpu, codecs] = await Promise.all([probeWebGpu(), probeWebCodecs()]);
  const localTransfer = getLocalResourceTransfer();
  const isolated = typeof window !== 'undefined' ? Boolean(window.crossOriginIsolated) : false;
  const mediaRecorderAvailable = typeof window !== 'undefined' && 'MediaRecorder' in window;
  const htmlInCanvasSupported = probeHtmlInCanvas();
  const chromeBuiltInAi = probeChromeBuiltInAI();
  const webMidiSupported = typeof navigator !== 'undefined' && 'requestMIDIAccess' in navigator;
  const gamepadSupported = typeof navigator !== 'undefined' && 'getGamepads' in navigator;
  const compressionStreamSupported = typeof window !== 'undefined' && 'CompressionStream' in window;
  const opfsSupported =
    typeof navigator !== 'undefined' &&
    Boolean(navigator.storage && typeof navigator.storage.getDirectory === 'function');
  const popoverSupported =
    typeof HTMLElement !== 'undefined' && 'showPopover' in HTMLElement.prototype;
  const invokerSupported =
    typeof HTMLButtonElement !== 'undefined' && 'commandForElement' in HTMLButtonElement.prototype;
  const audioWorkletSupported =
    typeof window !== 'undefined' &&
    (('AudioContext' in window) || ('webkitAudioContext' in window)) &&
    typeof AudioWorkletNode !== 'undefined';

  const cssSupports = collectCssSupports();
  const codecSummary = [
    codecs.videoAvc ? 'H.264' : null,
    codecs.videoVp9 ? 'VP9' : null,
    codecs.audioAac ? 'AAC' : null,
    codecs.audioOpus ? 'Opus' : null,
  ]
    .filter(Boolean)
    .join(', ');

  const apiProbes: CapabilityProbeItem[] = [
    {
      id: 'api-audioworklet',
      label: 'AudioWorklet + Rust WASM',
      tier: 1,
      tierLabel: 'Tier 1 · Baseline 2026',
      supported: audioWorkletSupported,
      detail: audioWorkletSupported
        ? `128-sample dedicated audio thread${runtime?.audio?.wasmLoaded ? ` · ${formatBytes(runtime.audio.wasmBytes)} WASM` : ''}`
        : 'AudioWorkletNode unavailable',
      replaces: 'Sample-pack CDN downloads & main-thread ScriptProcessor',
      fallback: 'JS modal synth inside worklet / safe muted visual mode',
    },
    {
      id: 'api-opfs',
      label: 'Origin Private File System (OPFS)',
      tier: 1,
      tierLabel: 'Tier 1 · Baseline 2026',
      supported: opfsSupported,
      detail: opfsSupported
        ? runtime?.storage
          ? `${runtime.storage.backend} · ${runtime.storage.persisted ? 'Persisted' : 'Best-effort'} (${formatBytes(runtime.storage.usageBytes)})`
          : 'navigator.storage.getDirectory() available'
        : 'OPFS unavailable',
      replaces: 'Cloud database / S3 patch storage',
      fallback: 'IndexedDB / in-memory store',
    },
    {
      id: 'api-compression-stream',
      label: 'CompressionStream (deflate-raw)',
      tier: 1,
      tierLabel: 'Tier 1 · Baseline 2026',
      supported: compressionStreamSupported,
      detail: compressionStreamSupported
        ? 'Native binary patch URL-hash compression'
        : 'Missing native stream compressor',
      replaces: 'pako / fflate / lz-string bundles',
      fallback: 'u1. uncompressed Base64url patch hash',
    },
    {
      id: 'api-popover',
      label: 'HTML Popover API',
      tier: 1,
      tierLabel: 'Tier 1 · Baseline 2026',
      supported: popoverSupported,
      detail: popoverSupported
        ? 'Native top-layer light-dismiss drawers & trays'
        : 'No HTMLElement.prototype.showPopover',
      replaces: 'Custom focus-trap & z-index modal stacks',
      fallback: '[data-open="true"] attribute toggle',
    },
    {
      id: 'api-webcodecs',
      label: 'WebCodecs (Video + Audio)',
      tier: 1,
      tierLabel: 'Tier 1 · Baseline 2026',
      supported: (codecs.videoAvc || codecs.videoVp9) && (codecs.audioAac || codecs.audioOpus),
      partial:
        (codecs.videoAvc || codecs.videoVp9) !== (codecs.audioAac || codecs.audioOpus) ||
        (!codecs.videoAvc && !codecs.videoVp9 && mediaRecorderAvailable),
      detail: codecSummary
        ? `Supported: ${codecSummary} (AVC: ${codecs.videoAvcHardware})`
        : mediaRecorderAvailable
          ? 'No WebCodecs pair; MediaRecorder fallback ready'
          : 'Neither WebCodecs nor MediaRecorder detected',
      replaces: '30 MB ffmpeg.wasm / cloud render farms',
      fallback: 'MediaRecorder canvas.captureStream() → .webm',
    },
    {
      id: 'api-coi',
      label: 'Cross-Origin Isolation (COOP/COEP)',
      tier: 1,
      tierLabel: 'Tier 1 · Baseline 2026',
      supported: isolated,
      detail: isolated
        ? 'window.crossOriginIsolated === true (SharedArrayBuffer unlocked)'
        : 'Not isolated — check COOP/COEP headers',
      replaces: 'Single-threaded JS emulation',
      fallback: 'Standard MessagePort AudioWorklet buffers',
    },
    {
      id: 'api-webgpu',
      label: 'WebGPU + TSL Node Materials',
      tier: 2,
      tierLabel: 'Tier 2 · Progressive',
      supported: gpu.adapterAvailable,
      partial: gpu.apiPresent && !gpu.adapterAvailable,
      detail: gpu.adapterAvailable
        ? `${gpu.adapterName} (${gpu.adapterVendor})`
        : `${gpu.adapterName} — WebGL 2 TSL fallback`,
      replaces: 'Static pre-rendered WebGL shaders / heavy assets',
      fallback: 'Three.js WebGPURenderer({ forceWebGL: true })',
    },
    {
      id: 'api-invokers',
      label: 'Invoker Commands (commandfor)',
      tier: 2,
      tierLabel: 'Tier 2 · Progressive',
      supported: invokerSupported,
      detail: invokerSupported
        ? 'Declarative HTMLButtonElement commandfor / toggle-popover'
        : 'Not in HTMLButtonElement.prototype',
      replaces: 'Boilerplate popover open/close click handlers',
      fallback: 'Minimal progressive click listener polyfill',
    },
    {
      id: 'api-mediarecorder',
      label: 'MediaRecorder Fallback Capture',
      tier: 2,
      tierLabel: 'Tier 2 · Progressive',
      supported: mediaRecorderAvailable,
      detail: mediaRecorderAvailable
        ? 'Stream-to-WebM fallback encoder available'
        : 'MediaRecorder unavailable',
      replaces: 'Server-side transcode queues',
      fallback: 'Static snapshot download',
    },
    {
      id: 'api-gamepad',
      label: 'Gamepad API (Table Tilt)',
      tier: 2,
      tierLabel: 'Tier 2 · Progressive',
      supported: gamepadSupported,
      detail: gamepadSupported
        ? 'Dual-stick tilt & chime-bow polling ready'
        : 'navigator.getGamepads unavailable',
      replaces: 'External controller bridge apps',
      fallback: 'Pointer drag + keyboard shortcuts',
    },
    {
      id: 'api-webmidi',
      label: 'Web MIDI Hardware Input',
      tier: 2,
      tierLabel: 'Tier 2 · Progressive',
      supported: webMidiSupported,
      detail: webMidiSupported
        ? runtime?.audio?.midiDevices?.length
          ? `Connected: ${runtime.audio.midiDevices.join(', ')}`
          : 'requestMIDIAccess available (no device attached)'
        : 'Unavailable (e.g. Safari)',
      replaces: 'Desktop MIDI-to-WebSocket daemons',
      fallback: 'Pointer / touch / keys 1–5',
    },
    {
      id: 'api-html-in-canvas',
      label: 'HTML-in-Canvas (drawable)',
      tier: 3,
      tierLabel: 'Tier 3 · Bleeding Edge',
      supported: htmlInCanvasSupported,
      detail: htmlInCanvasSupported
        ? 'canvas.content === "drawable" detected (Chrome 157+)'
        : 'Not exposed in this browser — docked J-card active',
      replaces: 'Canvas2D manual text layout & hit-testing',
      fallback: 'Accessible docked HTML J-card form inside popover',
    },
    {
      id: 'api-builtin-ai',
      label: 'Chrome Built-in AI (Gemini Nano)',
      tier: 3,
      tierLabel: 'Tier 3 · Bleeding Edge',
      supported: chromeBuiltInAi.available,
      detail: chromeBuiltInAi.available
        ? `Detected ${chromeBuiltInAi.api} on-device model API`
        : 'Absent — liner-notes assist hidden gracefully',
      replaces: 'Cloud LLM API calls & keys',
      fallback: 'Manual editable liner notes on cassette J-card',
    },
  ];

  return {
    timestamp: Date.now(),
    renderer: runtime?.renderer,
    audio: runtime?.audio,
    storage: runtime?.storage,
    uploadedBytes: uploadedBytesCounter,
    downloadedResourceBytes: localTransfer.bytes,
    resourceCount: localTransfer.count,
    crossOriginIsolated: isolated,
    webCodecsVideoAvc: codecs.videoAvc,
    webCodecsVideoVp9: codecs.videoVp9,
    webCodecsAudioAac: codecs.audioAac,
    webCodecsAudioOpus: codecs.audioOpus,
    mediaRecorderAvailable,
    htmlInCanvasSupported,
    chromeBuiltInAi,
    webMidiSupported,
    gamepadSupported,
    compressionStreamSupported,
    opfsSupported,
    cssSupports,
    apiProbes,
  };
}
