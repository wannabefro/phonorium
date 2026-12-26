import { mountNavBar } from '../components/navBar';
import {
  DEFAULT_ENVIRONMENT_ID,
  ENVIRONMENT_IDS,
  ENVIRONMENTS,
  getEnvironmentSpec,
  isValidEnvironmentId,
} from '../data/environments';
import { CASSETTE_SWATCHES, MATERIAL_CATALOG, clonePreset, getPresetById } from '../data/presets';
import { initTheme, type ThemeMode } from '../utils/theme';
import { XrayDrawer } from '../xray/xrayDrawer';
import { createDioramaStage, type DioramaStageController } from '../bench/dioramaScene';
import { HtmlInCanvasController, supportsHtmlInCanvas } from '../bench/htmlInCanvas';
import { GamepadInput } from '../bench/gamepadInput';
import { AudioEngine } from '../audio/audioEngine';
import {
  recordMicFoley,
  synthesizeDemoFoley,
  computePeaks,
  type FoleyCaptureResult,
} from '../audio/foleyRecorder';
import { MidiInputManager, isWebMidiSupported } from '../audio/midiInput';
import {
  exportPatchFile,
  getPatch,
  getStats,
  loadFoley,
  saveFoley,
  savePatch,
} from '../storage/storageClient';
import { decodePatchFromHash, encodePatchToHash } from '../storage/patchCodec';
import type { JamRoom } from '../p2p/jamRoom';
import {
  detectSafariOrIOSWebKit,
  draftLinerNotes,
  probeChromeBuiltInAI,
  transcribeVoiceMemo,
} from '../ai/localAi';
import type {
  AcousticMaterial,
  DioramaPatch,
  DroppedTokenSpec,
  EnvironmentId,
  ExportAspect,
  PeerCursor,
  RenderQuality,
  TapeParams,
} from '../types/phonorium';

const MATERIAL_ORDER: AcousticMaterial[] = ['glass', 'porcelain', 'wood', 'brass', 'raindrop'];

const DEFAULT_TAPE: TapeParams = {
  wow: 0.24,
  flutter: 0.14,
  saturation: 0.22,
  feedback: 0.42,
  mix: 0.45,
  speed: 1.0,
  playing: true,
  looping: true,
  ambientRain: true,
};

function sanitizeTransitionIdent(id: string): string {
  const cleaned = id.replace(/[^a-zA-Z0-9_-]/g, '-');
  return cleaned.length > 0 ? cleaned : 'default';
}

function getLuminance(hex: string): number {
  const raw = hex.replace('#', '');
  if (!/^[0-9a-fA-F]{6}$/.test(raw)) return 0.4;
  const r = parseInt(raw.slice(0, 2), 16) / 255;
  const g = parseInt(raw.slice(2, 4), 16) / 255;
  const b = parseInt(raw.slice(4, 6), 16) / 255;
  const toLinear = (c: number) => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function createRoomCode(): string {
  const words = ['hinoki', 'brass', 'kiln', 'celadon', 'prism', 'rain', 'tape', 'bowl'];
  const word = words[Math.floor(Math.random() * words.length)];
  const num = Math.floor(1000 + Math.random() * 9000);
  return `${word}-${num}`;
}

function getEl<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing required element #${id}`);
  return el as T;
}

function isEditableFocused(): boolean {
  const active = document.activeElement;
  if (!active) return false;
  const tag = active.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (active as HTMLElement).isContentEditable;
}

function togglePopoverEl(el: HTMLElement): void {
  if ('showPopover' in HTMLElement.prototype && el.hasAttribute('popover')) {
    try {
      if (el.matches(':popover-open')) {
        el.hidePopover();
      } else {
        el.showPopover();
      }
      return;
    } catch {
      // fall through
    }
  }
  const open = el.getAttribute('data-open') === 'true';
  // Close sibling fallback popovers
  for (const pop of document.querySelectorAll('.rail-popover[data-open="true"]')) {
    if (pop !== el) pop.setAttribute('data-open', 'false');
  }
  el.setAttribute('data-open', String(!open));
}

function openPopoverEl(el: HTMLElement): void {
  if ('showPopover' in HTMLElement.prototype && el.hasAttribute('popover')) {
    try {
      if (!el.matches(':popover-open')) el.showPopover();
      return;
    } catch {
      // fall through
    }
  }
  for (const pop of document.querySelectorAll('.rail-popover[data-open="true"]')) {
    if (pop !== el) pop.setAttribute('data-open', 'false');
  }
  el.setAttribute('data-open', 'true');
}

function drawWaveform(canvas: HTMLCanvasElement, peaks: number[]): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const w = canvas.width;
  const h = canvas.height;
  ctx.clearRect(0, 0, w, h);

  const styles = getComputedStyle(document.documentElement);
  const accent = styles.getPropertyValue('--accent').trim() || '#c64729';
  const muted = styles.getPropertyValue('--ink-soft').trim() || '#7d7569';

  ctx.strokeStyle = 'rgba(128,120,108,0.28)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, h / 2);
  ctx.lineTo(w, h / 2);
  ctx.stroke();

  if (peaks.length === 0) return;
  const barSlot = w / peaks.length;
  const barW = Math.max(2, barSlot - 3);
  for (let i = 0; i < peaks.length; i++) {
    const val = Math.max(0.06, Math.min(1, peaks[i]));
    const bh = val * (h - 10);
    const x = i * barSlot + (barSlot - barW) / 2;
    const y = (h - bh) / 2;
    ctx.fillStyle = val > 0.12 ? accent : muted;
    ctx.beginPath();
    ctx.roundRect(x, y, barW, bh, 1.5);
    ctx.fill();
  }
}

async function resolveInitialPatch(): Promise<{
  patch: DioramaPatch;
  foley?: FoleyCaptureResult;
  autoRoom: string | null;
  explicitEnv: EnvironmentId | null;
}> {
  const params = new URLSearchParams(window.location.search);
  const autoRoom = params.get('room');
  const rawEnv = params.get('env');
  const explicitEnv = isValidEnvironmentId(rawEnv) ? rawEnv : null;

  // 1. #patch=... hash
  if (window.location.hash.includes('patch=')) {
    const decoded = await decodePatchFromHash(window.location.hash);
    if (decoded) {
      return { patch: decoded, autoRoom, explicitEnv };
    }
  }

  // 2. ?id=... from local OPFS archive
  const idParam = params.get('id');
  if (idParam) {
    const loaded = await getPatch(idParam);
    if (loaded) {
      const foleyRow = await loadFoley(idParam);
      let foley: FoleyCaptureResult | undefined;
      if (foleyRow && foleyRow.pcm.length > 0) {
        foley = {
          pcm: foleyRow.pcm,
          sampleRate: foleyRow.sampleRate,
          durationSec: foleyRow.pcm.length / foleyRow.sampleRate,
          peaks: computePeaks(foleyRow.pcm, 32),
          label: 'Saved Foley',
        };
      }
      return { patch: loaded, foley, autoRoom, explicitEnv };
    }
  }

  // 3. ?preset=...
  const presetParam = params.get('preset');
  if (presetParam) {
    return { patch: getPresetById(presetParam), autoRoom, explicitEnv };
  }

  // 4. Default rain-on-brass
  return { patch: getPresetById('rain-on-brass'), autoRoom, explicitEnv };
}

async function bootWorkbench(): Promise<void> {
  const currentTheme = initTheme();

  // Mount X-Ray drawer & navigation bar
  let navHandle: ReturnType<typeof mountNavBar> | null = null;
  const xrayDrawer = new XrayDrawer({
    onOpenChange(open) {
      navHandle?.setXrayOpen(open);
    },
  });
  navHandle = mountNavBar('bench', {
    overlay: true,
    mountTarget: getEl<HTMLElement>('nav-mount'),
    onToggleXray: () => xrayDrawer.toggle(),
  });

  // Resolve DOM handles
  const canvas = getEl<HTMLCanvasElement>('stage-canvas');
  const jcardForm = getEl<HTMLFormElement>('cassette-jcard');
  const jcardDock = getEl<HTMLElement>('jcard-dock-container');
  const jcardProjectedNote = getEl<HTMLElement>('jcard-projected-note');
  const jcardModeBtn = getEl<HTMLButtonElement>('btn-jcard-mode');
  const jcardTitle = getEl<HTMLInputElement>('jcard-title');
  const jcardSubtitle = getEl<HTMLInputElement>('jcard-subtitle');
  const jcardNotes = getEl<HTMLTextAreaElement>('jcard-notes');
  const jcardShellTag = getEl<HTMLElement>('jcard-shell-tag');

  const cassetteBadge = getEl<HTMLButtonElement>('cassette-badge');
  const badgeTitle = getEl<HTMLElement>('badge-title');
  const badgeSubtitle = getEl<HTMLElement>('badge-subtitle');

  const statusEnvDot = getEl<HTMLElement>('status-env-dot');
  const statusEnvName = getEl<HTMLElement>('status-env-name');
  const statusBackend = getEl<HTMLElement>('status-backend');
  const statusFps = getEl<HTMLElement>('status-fps');
  const statusAudioLed = getEl<HTMLElement>('status-audio-led');
  const statusVoices = getEl<HTMLElement>('status-voices');

  const envRailDot = getEl<HTMLElement>('env-rail-dot');
  const envPopoverMeta = getEl<HTMLElement>('env-popover-meta');
  const envCardList = getEl<HTMLElement>('env-card-list');
  const qualityDesc = getEl<HTMLElement>('quality-desc');
  const envLocationNote = getEl<HTMLElement>('env-location-note');

  const interruptBanner = getEl<HTMLElement>('audio-interrupt-banner');
  const resumeAudioBtn = getEl<HTMLButtonElement>('resume-audio-btn');
  const toastEl = getEl<HTMLElement>('bench-toast');

  const materialSelect = getEl<HTMLSelectElement>('material-select');
  const btnFoleyMic = getEl<HTMLButtonElement>('btn-foley-mic');
  const btnFoleyMicLabel = getEl<HTMLElement>('btn-foley-mic-label');
  const btnPlay = getEl<HTMLButtonElement>('btn-play');
  const btnPlayLabel = getEl<HTMLElement>('btn-play-label');
  const btnRain = getEl<HTMLButtonElement>('btn-rain');
  const btnOrbit = getEl<HTMLButtonElement>('btn-orbit');
  const btnClear = getEl<HTMLButtonElement>('btn-clear');

  const btnTapeReset = getEl<HTMLButtonElement>('btn-tape-reset');
  const swatchesMount = getEl<HTMLElement>('cassette-swatches');
  const shellColorInput = getEl<HTMLInputElement>('shell-color-input');
  const shellColorHex = getEl<HTMLElement>('shell-color-hex');
  const midiStatus = getEl<HTMLElement>('midi-status');

  const foleyWaveform = getEl<HTMLCanvasElement>('foley-waveform');
  const foleyMeta = getEl<HTMLElement>('foley-meta');
  const btnDropFoley = getEl<HTMLButtonElement>('btn-drop-foley');
  const btnRecordFoleyInline = getEl<HTMLButtonElement>('btn-record-foley-inline');
  const btnDemoMug = getEl<HTMLButtonElement>('btn-demo-mug');
  const btnDemoPaper = getEl<HTMLButtonElement>('btn-demo-paper');

  const btnTranscribe = getEl<HTMLButtonElement>('btn-transcribe');
  const btnDraftNotes = getEl<HTMLButtonElement>('btn-draft-notes');
  const safariWasmNote = getEl<HTMLElement>('safari-wasm-note');
  const aiStatus = getEl<HTMLElement>('ai-status');
  const aiProgress = getEl<HTMLProgressElement>('ai-progress');

  const jamDot = getEl<HTMLElement>('jam-dot');
  const jamStatusPill = getEl<HTMLElement>('jam-status-pill');
  const jamJoinPanel = getEl<HTMLElement>('jam-join-panel');
  const jamActivePanel = getEl<HTMLElement>('jam-active-panel');
  const btnJamCreate = getEl<HTMLButtonElement>('btn-jam-create');
  const jamJoinForm = getEl<HTMLFormElement>('jam-join-form');
  const jamRoomInput = getEl<HTMLInputElement>('jam-room-input');
  const jamRoomId = getEl<HTMLElement>('jam-room-id');
  const btnJamLeave = getEl<HTMLButtonElement>('btn-jam-leave');
  const btnJamCopy = getEl<HTMLButtonElement>('btn-jam-copy');
  const btnJamAudio = getEl<HTMLButtonElement>('btn-jam-audio');
  const jamPeerCount = getEl<HTMLElement>('jam-peer-count');
  const jamPeersList = getEl<HTMLUListElement>('jam-peers-list');
  const jamErrorNote = getEl<HTMLElement>('jam-error-note');
  const jamPopover = getEl<HTMLElement>('jam-popover');
  const jcardPopover = getEl<HTMLElement>('jcard-popover');

  const exportCodecBadge = getEl<HTMLElement>('export-codec-badge');
  const btnPressReel = getEl<HTMLButtonElement>('btn-press-reel');
  const exportStatusWrap = getEl<HTMLElement>('export-status-wrap');
  const exportStatusMsg = getEl<HTMLElement>('export-status-msg');
  const exportPct = getEl<HTMLElement>('export-pct');
  const exportProgress = getEl<HTMLProgressElement>('export-progress');
  const reelVideo = getEl<HTMLVideoElement>('reel-preview-video');
  const reelMeta = getEl<HTMLElement>('reel-meta');
  const btnDownloadReel = getEl<HTMLAnchorElement>('btn-download-reel');

  const shareStorageChip = getEl<HTMLElement>('share-storage-chip');
  const btnSaveOpfs = getEl<HTMLButtonElement>('btn-save-opfs');
  const btnCopyLink = getEl<HTMLButtonElement>('btn-copy-link');
  const btnDownloadPatch = getEl<HTMLButtonElement>('btn-download-patch');
  const shareLinkPreview = getEl<HTMLElement>('share-link-preview');

  // Progressive Invoker Commands fallback ONLY when native commandForElement is unavailable
  if (!('commandForElement' in HTMLButtonElement.prototype)) {
    for (const btn of document.querySelectorAll<HTMLButtonElement>('[commandfor][command="toggle-popover"]')) {
      btn.addEventListener('click', () => {
        const targetId = btn.getAttribute('commandfor');
        const target = targetId ? document.getElementById(targetId) : null;
        if (target) togglePopoverEl(target);
      });
    }
  }

  // Subtle progressive popover="hint" hover tooltips
  if ('showPopover' in HTMLElement.prototype) {
    let hintTimer: number | null = null;
    for (const btn of document.querySelectorAll<HTMLButtonElement>('[data-hint]')) {
      const hintId = btn.dataset.hint;
      const hintEl = hintId ? document.getElementById(hintId) : null;
      if (!hintEl) continue;

      const showHint = () => {
        if (hintTimer) clearTimeout(hintTimer);
        hintTimer = window.setTimeout(() => {
          if (document.querySelector('.rail-popover:popover-open')) return;
          const r = btn.getBoundingClientRect();
          hintEl.style.position = 'fixed';
          hintEl.style.left = `${Math.max(12, Math.min(window.innerWidth - 220, r.left + r.width / 2 - 90))}px`;
          hintEl.style.top = `${Math.max(12, r.top - 36)}px`;
          try {
            hintEl.showPopover();
          } catch {
            // ignore
          }
        }, 420);
      };
      const hideHint = () => {
        if (hintTimer) {
          clearTimeout(hintTimer);
          hintTimer = null;
        }
        try {
          if (hintEl.matches(':popover-open')) hintEl.hidePopover();
        } catch {
          // ignore
        }
      };
      btn.addEventListener('pointerenter', showHint);
      btn.addEventListener('pointerleave', hideHint);
      btn.addEventListener('focus', showHint);
      btn.addEventListener('blur', hideHint);
      btn.addEventListener('click', hideHint);
    }
  }

  // Transient toast helper
  let toastTimer: number | null = null;
  function showToast(message: string, durationMs = 2800): void {
    toastEl.textContent = message;
    toastEl.hidden = false;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => {
      toastEl.hidden = true;
    }, durationMs);
  }

  // Resolve initial patch
  const resolved = await resolveInitialPatch();
  const activePatch: DioramaPatch = clonePreset(resolved.patch);
  let activeEnvironment: EnvironmentId = resolved.explicitEnv
    ? resolved.explicitEnv
    : isValidEnvironmentId(activePatch.environment)
      ? activePatch.environment
      : DEFAULT_ENVIRONMENT_ID;
  activePatch.environment = activeEnvironment;
  let currentFoley: FoleyCaptureResult | null = resolved.foley ?? null;
  let lastReelUrl: string | null = null;
  let orbitMode = false;
  let isRecordingFoley = false;
  let isExporting = false;
  let audioUnlocked = false;
  let audioUnlockPromise: Promise<void> | null = null;
  let exportAspect: ExportAspect = '9:16';
  let exportDuration = 5;
  let jamRoom: JamRoom | null = null;
  let sharingAudio = false;

  // Audio & MIDI
  const audioEngine = new AudioEngine();
  audioEngine.setEnvironment(activeEnvironment);
  const midiManager = new MidiInputManager();
  if (!isWebMidiSupported()) {
    midiStatus.textContent = 'Unavailable in browser';
  } else {
    midiStatus.textContent = 'Click stage to scan';
  }

  // Create 3D diorama stage handle early so audio telemetry can feed the 3D VU needle
  let stage: DioramaStageController | null = null;
  let htmlInCanvas: HtmlInCanvasController | null = null;

  audioEngine.onInterrupted(() => {
    interruptBanner.hidden = false;
  });

  audioEngine.onTelemetry((tel) => {
    const level = Math.max(tel.rmsLeft, tel.rmsRight);
    stage?.setAudioLevel(level);
    statusAudioLed.dataset.active = tel.activeVoices > 0 || level > 0.008 ? 'true' : 'false';
    statusVoices.textContent = `${tel.activeVoices}v`;
    xrayDrawer.updateRuntime({ audio: tel });
  });

  resumeAudioBtn.addEventListener('click', async () => {
    try {
      await audioEngine.resume();
      interruptBanner.hidden = true;
      showToast('Studio audio resumed');
    } catch {
      showToast('Tap the stage to wake audio');
    }
  });

  async function ensureAudioUnlocked(): Promise<void> {
    if (audioUnlocked) {
      if (audioEngine.getTelemetry().state === 'suspended') {
        await audioEngine.resume().catch(() => {});
      }
      return;
    }
    if (!audioUnlockPromise) {
      audioUnlockPromise = (async () => {
        try {
          await audioEngine.unlock();
          audioEngine.setTape(activePatch.tape);
          audioEngine.setEnvironment(activeEnvironment);
          if (currentFoley) {
            audioEngine.loadFoley(currentFoley.pcm, currentFoley.sampleRate);
          }
          audioUnlocked = true;
          interruptBanner.hidden = true;

          // Attach progressive Web MIDI after gesture
          if (isWebMidiSupported()) {
            const devices = await midiManager.connect(
              (ev) => {
                audioEngine.trigger(ev);
                stage?.triggerDropAt(ev.x, ev.z, activePatch.activeMaterial);
              },
              {
                getMaterial: () => activePatch.activeMaterial,
                onDevicesChange: (list) => {
                  midiStatus.textContent = list.length > 0 ? list.join(', ') : 'No MIDI device';
                },
              },
            );
            midiStatus.textContent = devices.length > 0 ? devices.join(', ') : 'No MIDI device';
          }
        } catch {
          audioUnlockPromise = null;
        }
      })();
    }
    await audioUnlockPromise;
  }

  stage = await createDioramaStage({
    canvas,
    mode: 'bench',
    initialPatch: activePatch,
    onFirstInteraction: () => {
      void ensureAudioUnlocked();
    },
    onCollision: (ev) => {
      if (audioUnlocked) {
        audioEngine.trigger(ev);
      }
    },
    onBow: (ev) => {
      if (audioUnlocked) {
        audioEngine.bow(ev);
      }
    },
    onSurfaceBrush: (ev) => {
      audioEngine.brushSurface(ev);
    },
    onPointerMove: (x, z, active) => {
      jamRoom?.sendCursor(x, z, activePatch.activeMaterial, active);
    },
    onTelemetry: (tel) => {
      statusBackend.textContent = tel.backend === 'WebGPU' ? 'WebGPU' : 'WebGL 2';
      statusBackend.classList.toggle('ph-chip-ok', tel.backend === 'WebGPU');
      statusBackend.title = `${tel.backend} · ${tel.adapterName}`;
      statusFps.textContent = `${Math.round(tel.fps)} FPS`;
      xrayDrawer.updateRuntime({ renderer: tel });
    },
  });

  // Sync theme changes to 3D stage
  stage.setTheme(currentTheme);
  const onThemeChange = (ev: Event) => {
    const mode = (ev as CustomEvent<ThemeMode>).detail;
    stage?.setTheme(mode);
    drawWaveform(foleyWaveform, currentFoley?.peaks ?? []);
    htmlInCanvas?.markDirty();
  };
  window.addEventListener('phonorium:theme', onThemeChange);

  // Initialize HTML-in-Canvas controller (falls back to docked popover form when unsupported)
  htmlInCanvas = new HtmlInCanvasController({
    canvas,
    jcardEl: jcardForm,
    dockContainer: jcardDock,
    getJCardProjection: (cssW, cssH) => stage?.getJCardMVP(cssW, cssH) ?? null,
    onModeChange: (mode) => {
      stage?.setHtmlInCanvasMode(mode);
      const inCanvas = mode !== 'popover-fallback';
      jcardProjectedNote.hidden = !inCanvas;
      jcardModeBtn.textContent = inCanvas ? 'Dock Here' : '3D Stage';
      jcardModeBtn.disabled = !supportsHtmlInCanvas();
      jcardModeBtn.title = supportsHtmlInCanvas()
        ? 'Toggle between 3D HTML-in-Canvas projection and docked panel'
        : 'HTML-in-Canvas requires Chrome 157+';
    },
  });

  if (!supportsHtmlInCanvas()) {
    jcardModeBtn.disabled = true;
    jcardModeBtn.textContent = 'Docked';
    jcardProjectedNote.hidden = true;
  }

  jcardModeBtn.addEventListener('click', () => {
    if (!htmlInCanvas || !htmlInCanvas.isSupported()) return;
    htmlInCanvas.setDocked(!htmlInCanvas.isDocked());
  });

  // Local AI capability detection
  if (detectSafariOrIOSWebKit()) {
    safariWasmNote.hidden = false;
  }
  const builtInAi = probeChromeBuiltInAI();
  if (builtInAi.available) {
    btnDraftNotes.hidden = false;
  }

  // Cassette Shell Color Swatches
  const swatchButtons: HTMLButtonElement[] = [];
  for (const sw of CASSETTE_SWATCHES) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'shell-swatch';
    b.style.setProperty('--swatch', sw.shellHex);
    b.title = sw.name;
    b.setAttribute('aria-label', `${sw.name} (${sw.shellHex})`);
    b.dataset.hex = sw.shellHex.toLowerCase();
    b.addEventListener('click', () => {
      applyShellColor(sw.shellHex);
      jamRoom?.updateMeta({ shellColor: sw.shellHex });
    });
    swatchesMount.appendChild(b);
    swatchButtons.push(b);
  }

  function applyShellColor(hex: string): void {
    const normalized = /^#[0-9a-fA-F]{6}$/.test(hex) ? hex.toLowerCase() : '#b8924a';
    activePatch.shellColor = normalized;
    activePatch.updatedAt = Date.now();
    cassetteBadge.style.setProperty('--shell', normalized);
    jcardForm.style.setProperty('--shell', normalized);
    const tone = getLuminance(normalized) > 0.45 ? 'light' : 'dark';
    jcardForm.dataset.shellTone = tone;
    cassetteBadge.dataset.shellTone = tone;
    shellColorInput.value = normalized;
    shellColorHex.textContent = normalized;

    const matched = CASSETTE_SWATCHES.find((s) => s.shellHex.toLowerCase() === normalized);
    jcardShellTag.textContent = matched ? matched.name.toUpperCase() : normalized.toUpperCase();
    for (const btn of swatchButtons) {
      btn.setAttribute('aria-pressed', String(btn.dataset.hex === normalized));
    }
    stage?.setShellColor(normalized);
    htmlInCanvas?.markDirty();
  }

  shellColorInput.addEventListener('input', () => {
    applyShellColor(shellColorInput.value);
    jamRoom?.updateMeta({ shellColor: shellColorInput.value });
  });

  // Sync J-card & View Transition badge
  function syncMetaUI(): void {
    cassetteBadge.style.viewTransitionName = `cassette-${sanitizeTransitionIdent(activePatch.id)}`;
    badgeTitle.textContent = activePatch.title || 'Untitled Study';
    badgeSubtitle.textContent = activePatch.subtitle || 'Acoustic sketch';
    if (document.activeElement !== jcardTitle) jcardTitle.value = activePatch.title;
    if (document.activeElement !== jcardSubtitle) jcardSubtitle.value = activePatch.subtitle;
    if (document.activeElement !== jcardNotes) jcardNotes.value = activePatch.notes;
    htmlInCanvas?.markDirty();
  }

  jcardForm.addEventListener('submit', (e) => e.preventDefault());
  const handleMetaEdit = () => {
    activePatch.title = jcardTitle.value;
    activePatch.subtitle = jcardSubtitle.value;
    activePatch.notes = jcardNotes.value;
    activePatch.updatedAt = Date.now();
    badgeTitle.textContent = activePatch.title || 'Untitled Study';
    badgeSubtitle.textContent = activePatch.subtitle || 'Acoustic sketch';
    htmlInCanvas?.markDirty();
    jamRoom?.updateMeta({
      title: activePatch.title,
      subtitle: activePatch.subtitle,
      notes: activePatch.notes,
    });
  };
  jcardTitle.addEventListener('input', handleMetaEdit);
  jcardSubtitle.addEventListener('input', handleMetaEdit);
  jcardNotes.addEventListener('input', handleMetaEdit);

  // Acoustic Environment Cards & Render Fidelity Switch
  const envCardButtons: HTMLButtonElement[] = [];
  for (const envSpec of ENVIRONMENTS) {
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'env-card';
    card.dataset.env = envSpec.id;
    card.style.setProperty('--env-swatch', envSpec.swatchHex);
    card.style.setProperty('--env-accent', envSpec.accentHex);
    card.setAttribute('aria-pressed', String(envSpec.id === activeEnvironment));

    const swatch = document.createElement('span');
    swatch.className = 'env-card-swatch';
    swatch.setAttribute('aria-hidden', 'true');

    const body = document.createElement('span');
    body.className = 'env-card-body';

    const top = document.createElement('span');
    top.className = 'env-card-top';
    const nameEl = document.createElement('span');
    nameEl.className = 'env-card-name';
    nameEl.textContent = envSpec.name;
    const decayEl = document.createElement('span');
    decayEl.className = 'env-card-decay';
    decayEl.textContent = `${envSpec.reverbDecaySec.toFixed(2)}s`;
    top.append(nameEl, decayEl);

    const taglineEl = document.createElement('span');
    taglineEl.className = 'env-card-tagline';
    taglineEl.textContent = envSpec.tagline;

    const metaEl = document.createElement('span');
    metaEl.className = 'env-card-meta';
    metaEl.textContent = `${envSpec.surfaceLabel} · ${envSpec.acousticsLabel}`;

    body.append(top, taglineEl, metaEl);
    card.append(swatch, body);

    card.addEventListener('click', () => {
      void ensureAudioUnlocked();
      applyEnvironment(envSpec.id, { broadcast: true, announce: true });
    });

    envCardList.appendChild(card);
    envCardButtons.push(card);
  }

  function applyEnvironment(
    envId: EnvironmentId,
    opts: { broadcast?: boolean; announce?: boolean } = {},
  ): void {
    const spec = getEnvironmentSpec(envId);
    activeEnvironment = spec.id;
    activePatch.environment = spec.id;
    activePatch.updatedAt = Date.now();

    statusEnvName.textContent = spec.shortName;
    statusEnvDot.style.setProperty('--env-swatch', spec.swatchHex);
    envRailDot.style.setProperty('--env-swatch', spec.swatchHex);
    envPopoverMeta.textContent = `${spec.reverbDecaySec.toFixed(2)}s RT60`;
    envLocationNote.textContent = spec.locationNote;

    for (const btn of envCardButtons) {
      btn.setAttribute('aria-pressed', String(btn.dataset.env === spec.id));
    }

    stage?.setEnvironment(spec.id);
    audioEngine.setEnvironment(spec.id);

    if (opts.broadcast) {
      jamRoom?.updateMeta({ environment: spec.id });
    }
    if (opts.announce) {
      showToast(`World: ${spec.name} (${spec.reverbDecaySec.toFixed(2)}s)`);
    }
  }

  function cycleEnvironment(): void {
    const idx = ENVIRONMENT_IDS.indexOf(activeEnvironment);
    const next = ENVIRONMENT_IDS[(idx + 1) % ENVIRONMENT_IDS.length];
    void ensureAudioUnlocked();
    applyEnvironment(next, { broadcast: true, announce: true });
  }

  const qualityButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-quality]'));
  function applyQuality(quality: RenderQuality, announce = false): void {
    for (const btn of qualityButtons) {
      btn.setAttribute('aria-pressed', String(btn.dataset.quality === quality));
    }
    qualityDesc.textContent =
      quality === 'cinema' ? 'Transmission + full props' : 'Fast translucent fallback';
    stage?.setQuality(quality);
    if (announce) {
      showToast(`Render fidelity: ${quality === 'cinema' ? 'Cinema' : 'Balanced'}`);
    }
  }

  for (const btn of qualityButtons) {
    btn.addEventListener('click', () => {
      const q = btn.dataset.quality;
      if (q !== 'cinema' && q !== 'balanced') return;
      applyQuality(q, true);
    });
  }

  // Material picker
  function applyMaterial(mat: AcousticMaterial): void {
    if (!MATERIAL_ORDER.includes(mat)) return;
    activePatch.activeMaterial = mat;
    materialSelect.value = mat;
    const entry = MATERIAL_CATALOG.find((m) => m.id === mat);
    if (entry) {
      materialSelect.style.setProperty('--active-swatch', entry.swatchHex);
    }
    stage?.setActiveMaterial(mat);
  }

  materialSelect.addEventListener('change', () => {
    applyMaterial(materialSelect.value as AcousticMaterial);
    void ensureAudioUnlocked();
  });

  // Tape parameter sliders
  const sliderDefs: Array<{
    key: 'wow' | 'flutter' | 'saturation' | 'feedback' | 'mix' | 'speed';
    inputId: string;
    valId: string;
    format: (v: number) => string;
  }> = [
    { key: 'wow', inputId: 'slider-wow', valId: 'val-wow', format: (v) => `${Math.round(v * 100)}%` },
    { key: 'flutter', inputId: 'slider-flutter', valId: 'val-flutter', format: (v) => `${Math.round(v * 100)}%` },
    { key: 'saturation', inputId: 'slider-saturation', valId: 'val-saturation', format: (v) => `${Math.round(v * 100)}%` },
    { key: 'feedback', inputId: 'slider-feedback', valId: 'val-feedback', format: (v) => `${Math.round(v * 100)}%` },
    { key: 'mix', inputId: 'slider-mix', valId: 'val-mix', format: (v) => `${Math.round(v * 100)}%` },
    { key: 'speed', inputId: 'slider-speed', valId: 'val-speed', format: (v) => `${v.toFixed(2)}×` },
  ];

  function syncTapeUI(): void {
    for (const def of sliderDefs) {
      const input = getEl<HTMLInputElement>(def.inputId);
      const valEl = getEl<HTMLElement>(def.valId);
      const v = activePatch.tape[def.key];
      input.value = String(v);
      valEl.textContent = def.format(v);
    }
    btnPlay.setAttribute('aria-pressed', String(activePatch.tape.playing));
    btnPlayLabel.textContent = activePatch.tape.playing ? 'Play' : 'Paused';
    btnRain.setAttribute('aria-pressed', String(activePatch.tape.ambientRain));
  }

  function pushTape(broadcast = true): void {
    activePatch.updatedAt = Date.now();
    audioEngine.setTape(activePatch.tape);
    stage?.setTape(activePatch.tape);
    if (broadcast) jamRoom?.updateTape(activePatch.tape);
  }

  for (const def of sliderDefs) {
    const input = getEl<HTMLInputElement>(def.inputId);
    const valEl = getEl<HTMLElement>(def.valId);
    input.addEventListener('input', () => {
      const v = parseFloat(input.value);
      activePatch.tape[def.key] = v;
      valEl.textContent = def.format(v);
      void ensureAudioUnlocked();
      pushTape();
    });
  }

  btnTapeReset.addEventListener('click', () => {
    activePatch.tape = { ...DEFAULT_TAPE, playing: activePatch.tape.playing, ambientRain: activePatch.tape.ambientRain };
    syncTapeUI();
    pushTape();
    showToast('Tape parameters reset');
  });

  function togglePlay(): void {
    activePatch.tape.playing = !activePatch.tape.playing;
    syncTapeUI();
    void ensureAudioUnlocked();
    pushTape();
  }

  function toggleRain(): void {
    activePatch.tape.ambientRain = !activePatch.tape.ambientRain;
    syncTapeUI();
    void ensureAudioUnlocked();
    pushTape();
  }

  function toggleOrbit(): void {
    orbitMode = !orbitMode;
    btnOrbit.setAttribute('aria-pressed', String(orbitMode));
    canvas.dataset.orbit = String(orbitMode);
    stage?.setOrbitMode(orbitMode);
    showToast(orbitMode ? 'Orbit mode: drag to turn camera' : 'Drop mode: click stage to drop');
  }

  function clearStageTokens(): void {
    activePatch.tokens = [];
    stage?.clearTokens();
    showToast('Stage cleared');
  }

  btnPlay.addEventListener('click', togglePlay);
  btnRain.addEventListener('click', toggleRain);
  btnOrbit.addEventListener('click', toggleOrbit);
  btnClear.addEventListener('click', clearStageTokens);

  // Foley helpers
  function applyFoleyResult(res: FoleyCaptureResult, dropImmediately: boolean): void {
    currentFoley = res;
    activePatch.hasFoleyBuffer = true;
    audioEngine.loadFoley(res.pcm, res.sampleRate);
    drawWaveform(foleyWaveform, res.peaks);
    foleyMeta.textContent = `${res.label} · ${res.durationSec.toFixed(2)}s`;
    btnDropFoley.disabled = false;
    btnTranscribe.disabled = false;
    if (dropImmediately) {
      dropFoleyToken();
    }
  }

  function dropFoleyToken(): void {
    if (!currentFoley) return;
    void ensureAudioUnlocked();
    const spec: DroppedTokenSpec = {
      id: `foley-${Date.now().toString(36)}`,
      material: 'foley',
      x: -0.35 + (Math.random() - 0.5) * 0.9,
      z: 0.45 + (Math.random() - 0.5) * 0.6,
      pitchHz: 440,
      velocity: 0.85,
      foleyId: activePatch.id,
      createdAt: Date.now(),
    };
    activePatch.tokens.push(spec);
    stage?.spawnToken(spec);
    audioEngine.trigger({
      material: 'foley',
      pitchHz: 440,
      velocity: 0.88,
      x: spec.x,
      y: 0.9,
      z: spec.z,
      foleyId: spec.foleyId,
    });
    jamRoom?.broadcastToken(spec);
    showToast(`Dropped ${currentFoley.label}`);
  }

  async function runMicFoleyCapture(): Promise<void> {
    if (isRecordingFoley) return;
    isRecordingFoley = true;
    btnFoleyMic.setAttribute('aria-pressed', 'true');
    btnFoleyMicLabel.textContent = 'Rec…';
    btnFoleyMic.style.setProperty('--rec-progress', '0');
    stage?.setRecording(true);
    await ensureAudioUnlocked();

    try {
      const res = await recordMicFoley(2.0, (p) => {
        btnFoleyMic.style.setProperty('--rec-progress', p.toFixed(3));
      });
      applyFoleyResult(res, true);
      showToast(`Captured ${res.durationSec.toFixed(1)}s foley`);
    } catch {
      showToast('Mic unavailable — try Demo Mug Tap in J-Card', 3800);
      openPopoverEl(jcardPopover);
    } finally {
      isRecordingFoley = false;
      btnFoleyMic.setAttribute('aria-pressed', 'false');
      btnFoleyMicLabel.textContent = '2s Mic';
      btnFoleyMic.style.setProperty('--rec-progress', '0');
      stage?.setRecording(false);
    }
  }

  btnFoleyMic.addEventListener('click', () => {
    void runMicFoleyCapture();
  });
  btnRecordFoleyInline.addEventListener('click', () => {
    void runMicFoleyCapture();
  });
  btnDropFoley.addEventListener('click', dropFoleyToken);

  btnDemoMug.addEventListener('click', async () => {
    await ensureAudioUnlocked();
    const sr = audioEngine.getTelemetry().sampleRate || 48000;
    applyFoleyResult(synthesizeDemoFoley('mug-tap', sr), true);
  });

  btnDemoPaper.addEventListener('click', async () => {
    await ensureAudioUnlocked();
    const sr = audioEngine.getTelemetry().sampleRate || 48000;
    applyFoleyResult(synthesizeDemoFoley('paper-crinkle', sr), true);
  });

  // Opt-in Whisper-tiny transcription
  btnTranscribe.addEventListener('click', async () => {
    if (!currentFoley) return;
    btnTranscribe.disabled = true;
    aiStatus.hidden = false;
    aiProgress.hidden = false;
    aiProgress.value = 5;
    aiStatus.textContent = 'Loading Whisper-tiny (~41 MB, local WASM)...';

    try {
      const snippet = await transcribeVoiceMemo(
        currentFoley.pcm,
        currentFoley.sampleRate,
        (info) => {
          const pct = typeof info.progress === 'number' ? Math.round(info.progress * 100) : 0;
          if (pct > 0) aiProgress.value = pct;
          aiStatus.textContent = `${info.status}${pct > 0 ? ` · ${pct}%` : ''}`;
        },
      );
      if (snippet) {
        activePatch.foleyTranscript = snippet;
        const line = `Memo: "${snippet}"`;
        activePatch.notes = activePatch.notes ? `${activePatch.notes}\n${line}` : line;
        jcardNotes.value = activePatch.notes;
        aiStatus.textContent = `Transcribed: "${snippet}"`;
        jamRoom?.updateMeta({ notes: activePatch.notes });
      } else {
        aiStatus.textContent = 'No speech detected in foley buffer.';
      }
    } catch (err) {
      aiStatus.textContent = `Transcription failed: ${err instanceof Error ? err.message : 'offline'}`;
    } finally {
      btnTranscribe.disabled = false;
    }
  });

  // Chrome Built-in AI liner notes
  btnDraftNotes.addEventListener('click', async () => {
    btnDraftNotes.disabled = true;
    aiStatus.hidden = false;
    aiStatus.textContent = 'Drafting liner notes with Built-in AI...';
    try {
      const drafted = await draftLinerNotes(activePatch);
      if (drafted) {
        activePatch.notes = drafted;
        jcardNotes.value = drafted;
        aiStatus.textContent = 'Liner notes updated.';
        jamRoom?.updateMeta({ notes: drafted });
      } else {
        aiStatus.textContent = 'Built-in AI returned empty notes.';
      }
    } finally {
      btnDraftNotes.disabled = false;
    }
  });

  // P2P Jam Room
  function updateJamUI(): void {
    if (!jamRoom) {
      jamDot.dataset.live = '';
      jamStatusPill.textContent = 'Offline';
      jamStatusPill.className = 'ph-chip';
      jamJoinPanel.hidden = false;
      jamActivePanel.hidden = true;
      jamErrorNote.hidden = true;
      return;
    }
    const status = jamRoom.getStatus();
    const peers = jamRoom.getPeers();
    jamJoinPanel.hidden = true;
    jamActivePanel.hidden = false;
    jamRoomId.textContent = jamRoom.getRoomId();

    if (status.connected) {
      jamDot.dataset.live = status.peerCount > 0 ? 'true' : 'local';
      jamStatusPill.textContent = status.relayState;
      jamStatusPill.className = status.peerCount > 0 ? 'ph-chip ph-chip-ok' : 'ph-chip ph-chip-warn';
    } else {
      jamDot.dataset.live = 'local';
      jamStatusPill.textContent = status.relayState || 'offline';
      jamStatusPill.className = 'ph-chip ph-chip-warn';
    }

    if (status.error) {
      jamErrorNote.hidden = false;
      jamErrorNote.textContent = status.error;
    } else {
      jamErrorNote.hidden = true;
    }

    jamPeerCount.textContent = String(peers.length + 1);
    jamPeersList.replaceChildren();
    const selfItem = document.createElement('li');
    selfItem.className = 'peer-item';
    const selfDot = document.createElement('span');
    selfDot.className = 'peer-swatch';
    selfDot.style.background = status.selfColor || activePatch.shellColor;
    const selfLabel = document.createElement('span');
    selfLabel.textContent = `${status.selfName || 'You'} (you)`;
    selfItem.append(selfDot, selfLabel);
    jamPeersList.appendChild(selfItem);

    for (const peer of peers) {
      const li = document.createElement('li');
      li.className = 'peer-item';
      const dot = document.createElement('span');
      dot.className = 'peer-swatch';
      dot.style.background = peer.color;
      const label = document.createElement('span');
      label.textContent = `${peer.name} · ${peer.material}`;
      li.append(dot, label);
      jamPeersList.appendChild(li);
    }
  }

  const remoteAudioEls = new Map<string, HTMLAudioElement>();
  function clearRemoteAudio(): void {
    for (const audio of remoteAudioEls.values()) {
      audio.srcObject = null;
      audio.remove();
    }
    remoteAudioEls.clear();
  }

  async function connectJamRoom(roomCode: string): Promise<void> {
    const clean = roomCode.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '-').slice(0, 32);
    if (!clean) return;
    jamRoom?.dispose();
    clearRemoteAudio();
    jamRoomInput.value = clean;

    const { JamRoom: JamRoomCtor } = await import('../p2p/jamRoom');
    jamRoom = new JamRoomCtor({
      roomId: clean,
      initialPatch: activePatch,
      onPeersChange: (peers: PeerCursor[]) => {
        stage?.setPeerCursors(peers);
        updateJamUI();
      },
      onToken: (token: DroppedTokenSpec) => {
        activePatch.tokens.push(token);
        stage?.spawnToken(token);
      },
      onTape: (tape: TapeParams) => {
        activePatch.tape = { ...tape };
        syncTapeUI();
        pushTape(false);
      },
      onMeta: (meta) => {
        if (meta.title !== undefined) activePatch.title = meta.title;
        if (meta.subtitle !== undefined) activePatch.subtitle = meta.subtitle;
        if (meta.notes !== undefined) activePatch.notes = meta.notes;
        if (meta.shellColor !== undefined) applyShellColor(meta.shellColor);
        if (meta.activeMaterial !== undefined) applyMaterial(meta.activeMaterial);
        if (meta.environment !== undefined && isValidEnvironmentId(meta.environment)) {
          applyEnvironment(meta.environment, { broadcast: false, announce: false });
        }
        syncMetaUI();
      },
      onRemoteStream: (stream, peerId) => {
        let el = remoteAudioEls.get(peerId);
        if (!el) {
          el = document.createElement('audio');
          el.autoplay = true;
          el.hidden = true;
          document.body.appendChild(el);
          remoteAudioEls.set(peerId, el);
        }
        el.srcObject = stream;
        void el.play().catch(() => {});
      },
      onStatusChange: () => {
        updateJamUI();
      },
    });

    await jamRoom.join();
    updateJamUI();
    showToast(`Joined jam room ${clean}`);
  }

  btnJamCreate.addEventListener('click', () => {
    void connectJamRoom(createRoomCode());
  });

  jamJoinForm.addEventListener('submit', (e) => {
    e.preventDefault();
    void connectJamRoom(jamRoomInput.value || createRoomCode());
  });

  btnJamLeave.addEventListener('click', () => {
    jamRoom?.dispose();
    jamRoom = null;
    clearRemoteAudio();
    sharingAudio = false;
    btnJamAudio.setAttribute('aria-pressed', 'false');
    stage?.setPeerCursors([]);
    updateJamUI();
    showToast('Left jam room');
  });

  btnJamCopy.addEventListener('click', async () => {
    if (!jamRoom) return;
    try {
      await navigator.clipboard.writeText(jamRoom.getRoomUrl());
      showToast('Invite link copied');
    } catch {
      showToast(jamRoom.getRoomUrl(), 4500);
    }
  });

  btnJamAudio.addEventListener('click', async () => {
    if (!jamRoom) return;
    await ensureAudioUnlocked();
    sharingAudio = !sharingAudio;
    const stream = sharingAudio ? audioEngine.getMediaStream() : null;
    await jamRoom.shareAudioStream(stream);
    btnJamAudio.setAttribute('aria-pressed', String(sharingAudio && Boolean(stream)));
    showToast(stream ? 'Streaming live audio to peers' : 'Stopped live audio share');
  });

  // Export Press Reel
  for (const btn of document.querySelectorAll<HTMLButtonElement>('[data-aspect]')) {
    btn.addEventListener('click', () => {
      exportAspect = btn.dataset.aspect as ExportAspect;
      for (const b of document.querySelectorAll<HTMLButtonElement>('[data-aspect]')) {
        b.setAttribute('aria-pressed', String(b === btn));
      }
    });
  }

  for (const btn of document.querySelectorAll<HTMLButtonElement>('[data-duration]')) {
    btn.addEventListener('click', () => {
      exportDuration = Number(btn.dataset.duration) || 5;
      for (const b of document.querySelectorAll<HTMLButtonElement>('[data-duration]')) {
        b.setAttribute('aria-pressed', String(b === btn));
      }
    });
  }

  btnPressReel.addEventListener('click', async () => {
    if (isExporting || !stage) return;
    isExporting = true;
    btnPressReel.disabled = true;
    exportStatusWrap.hidden = false;
    exportStatusMsg.textContent = 'Warming up hardware encoder...';
    exportProgress.value = 0.04;
    exportPct.textContent = '4%';

    await ensureAudioUnlocked();

    try {
      const { exportReel } = await import('../export/reelExporter');
      const result = await exportReel({
        aspect: exportAspect,
        durationSec: exportDuration,
        fps: 30,
        title: activePatch.title,
        renderFrame: (ctx, w, h, elapsedSec) => {
          const wave = audioEngine.getWaveformData();
          const binCount = 20;
          const step = Math.max(1, Math.floor(wave.length / binCount));
          const waveformPeaks: number[] = [];
          for (let i = 0; i < binCount; i++) {
            let maxVal = 0;
            for (let j = i * step; j < Math.min(wave.length, (i + 1) * step); j++) {
              const a = Math.abs(wave[j]);
              if (a > maxVal) maxVal = a;
            }
            waveformPeaks.push(Math.min(1, maxVal * 2.4));
          }
          stage?.captureCompositeFrame(ctx, w, h, {
            title: activePatch.title,
            subtitle: activePatch.subtitle,
            shellColor: activePatch.shellColor,
            elapsedSec,
            durationSec: exportDuration,
            waveformPeaks,
          });
        },
        audioStart: () => {
          void audioEngine.startAudioCapture();
        },
        audioStop: () => audioEngine.stopAudioCapture(),
        audioStream: audioEngine.getMediaStream(),
        onProgress: (info) => {
          exportStatusMsg.textContent = info.message;
          exportProgress.value = info.progress;
          exportPct.textContent = `${Math.round(info.progress * 100)}%`;
          if (info.codecInfo) {
            exportCodecBadge.textContent = info.codecInfo;
          }
        },
      });

      if (lastReelUrl) URL.revokeObjectURL(lastReelUrl);
      lastReelUrl = result.url;
      reelVideo.src = result.url;
      btnDownloadReel.href = result.url;
      btnDownloadReel.download = `${activePatch.id || 'phonorium'}.${result.extension}`;
      btnDownloadReel.textContent = `Download .${result.extension}`;
      btnDownloadReel.hidden = false;
      reelMeta.textContent = `${result.extension.toUpperCase()} · ${formatBytes(result.byteSize)} · ${result.encoderUsed}`;
      exportStatusMsg.textContent = `Ready in ${(result.encodeMs / 1000).toFixed(1)}s`;
      reelVideo.play().catch(() => {});
      showToast(`Pressed ${result.extension.toUpperCase()} (${formatBytes(result.byteSize)})`);
    } catch (err) {
      exportStatusMsg.textContent = `Export failed: ${err instanceof Error ? err.message : 'error'}`;
    } finally {
      isExporting = false;
      btnPressReel.disabled = false;
    }
  });

  // Save & Share
  async function refreshStorageChip(): Promise<void> {
    try {
      const stats = await getStats();
      shareStorageChip.textContent =
        stats.backend === 'opfs-sync'
          ? 'OPFS Sync'
          : stats.backend === 'opfs-async'
            ? 'OPFS Async'
            : stats.backend;
      xrayDrawer.updateRuntime({ storage: stats });
    } catch {
      // ignore
    }
  }

  btnSaveOpfs.addEventListener('click', async () => {
    try {
      const stats = await savePatch(activePatch);
      if (currentFoley) {
        await saveFoley(activePatch.id, currentFoley.pcm, currentFoley.sampleRate);
      }
      shareStorageChip.textContent = stats.persisted ? `${stats.backend} · persisted` : stats.backend;
      xrayDrawer.updateRuntime({ storage: stats });
      showToast('Saved to local archive');
    } catch {
      showToast('Could not save patch locally');
    }
  });

  btnCopyLink.addEventListener('click', async () => {
    const encoded = await encodePatchToHash(activePatch);
    const url = `${window.location.origin}/bench/#patch=${encoded}`;
    shareLinkPreview.hidden = false;
    shareLinkPreview.textContent = `${encoded.length} chars · ${encoded.startsWith('v1.') ? 'deflate-raw' : 'raw'} hash`;
    try {
      await navigator.clipboard.writeText(url);
      showToast('Compressed #patch= link copied');
    } catch {
      window.location.hash = `patch=${encoded}`;
      showToast('Updated URL hash for sharing');
    }
  });

  btnDownloadPatch.addEventListener('click', () => {
    exportPatchFile(activePatch, currentFoley?.pcm, currentFoley?.sampleRate);
    showToast('Downloaded .phonorium file');
  });

  // Apply initial state to DOM
  applyShellColor(activePatch.shellColor);
  applyMaterial(activePatch.activeMaterial);
  applyEnvironment(activeEnvironment, { broadcast: false, announce: false });
  applyQuality(stage.getQuality(), false);
  syncMetaUI();
  syncTapeUI();
  if (currentFoley) {
    applyFoleyResult(currentFoley, false);
  } else {
    drawWaveform(foleyWaveform, []);
  }
  void refreshStorageChip();

  if (resolved.autoRoom) {
    openPopoverEl(jamPopover);
    void connectJamRoom(resolved.autoRoom);
  }

  // Keyboard shortcuts (ignored inside text inputs/selects)
  const onKeydown = (e: KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || e.altKey || isEditableFocused()) return;
    if (e.code === 'Space') {
      e.preventDefault();
      togglePlay();
      return;
    }
    const key = e.key.toLowerCase();
    if (key >= '1' && key <= '5') {
      const mat = MATERIAL_ORDER[Number(key) - 1];
      if (mat) {
        applyMaterial(mat);
        showToast(`Material: ${mat}`);
      }
      return;
    }
    if (key === 'e') {
      cycleEnvironment();
    } else if (key === 'r') {
      toggleRain();
    } else if (key === 'c') {
      clearStageTokens();
    } else if (key === 'o') {
      toggleOrbit();
    } else if (key === 'x') {
      xrayDrawer.toggle();
    }
  };
  window.addEventListener('keydown', onKeydown);

  // Sync HTML-in-Canvas projection & poll Gamepad
  const gamepad = new GamepadInput();
  let lastFrameTs = performance.now();
  let rafId = 0;
  let disposed = false;

  const uiLoop = (ts: number) => {
    if (disposed) return;
    const dt = Math.min(0.05, Math.max(0.001, (ts - lastFrameTs) / 1000));
    lastFrameTs = ts;

    if (!document.hidden) {
      htmlInCanvas?.update();

      const gp = gamepad.poll(dt);
      if (gp.connected) {
        stage?.setTilt(gp.tiltX, gp.tiltZ);
        if (gp.orbitDeltaX !== 0 || gp.orbitDeltaY !== 0) {
          stage?.orbitBy(gp.orbitDeltaX, gp.orbitDeltaY);
        }
        if (gp.dropPressed) {
          void ensureAudioUnlocked();
          stage?.triggerDropAt(0, 0, activePatch.activeMaterial);
        }
        if (gp.bowPressed) {
          void ensureAudioUnlocked();
          stage?.bowChimesBurst();
        }
        if (gp.togglePlayPressed) {
          togglePlay();
        }
      }
    }

    rafId = requestAnimationFrame(uiLoop);
  };
  rafId = requestAnimationFrame(uiLoop);

  // Cleanup on unload
  window.addEventListener('pagehide', () => {
    disposed = true;
    cancelAnimationFrame(rafId);
    window.removeEventListener('keydown', onKeydown);
    window.removeEventListener('phonorium:theme', onThemeChange);
    if (lastReelUrl) URL.revokeObjectURL(lastReelUrl);
    clearRemoteAudio();
    jamRoom?.dispose();
    htmlInCanvas?.dispose();
    midiManager.dispose();
    audioEngine.dispose();
    stage?.dispose();
    navHandle?.destroy();
    xrayDrawer.destroy();
  });
}

void bootWorkbench();
