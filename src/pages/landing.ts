import { AudioEngine } from '../audio/audioEngine';
import { createDioramaStage, type DioramaStageController } from '../bench/dioramaScene';
import { mountNavBar } from '../components/navBar';
import { clonePreset, PRESETS } from '../data/presets';
import type { AcousticMaterial, DioramaPatch, RendererTelemetry } from '../types/phonorium';
import { getInitialTheme, initTheme, type ThemeMode } from '../utils/theme';
import { formatBytes, getUploadedBytes, installUploadAuditor } from '../xray/telemetry';
import { XrayDrawer } from '../xray/xrayDrawer';

initTheme();
installUploadAuditor();

const drawer = new XrayDrawer({
  onOpenChange: (open) => nav.setXrayOpen(open),
});

const nav = mountNavBar('home', {
  overlay: true,
  onToggleXray: () => drawer.toggle(),
});

const uploadStatEl = document.getElementById('lp-upload-stat');
if (uploadStatEl) {
  uploadStatEl.textContent = formatBytes(getUploadedBytes());
}

function isLightHex(hex: string): boolean {
  const cleaned = hex.replace('#', '');
  if (!/^[0-9a-fA-F]{6}$/.test(cleaned)) return false;
  const r = parseInt(cleaned.slice(0, 2), 16) / 255;
  const g = parseInt(cleaned.slice(2, 4), 16) / 255;
  const b = parseInt(cleaned.slice(4, 6), 16) / 255;
  const lin = (c: number) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b) > 0.45;
}

function renderEditionsGrid(): void {
  const grid = document.getElementById('lp-editions-grid');
  if (!grid) return;
  grid.replaceChildren();

  PRESETS.forEach((preset: DioramaPatch, idx: number) => {
    const card = document.createElement('a');
    card.href = `/bench/?preset=${encodeURIComponent(preset.id)}`;
    card.className = 'lp-cassette-card';
    card.style.setProperty('--shell', preset.shellColor);
    card.style.setProperty('view-transition-name', `cassette-${preset.id}`);

    const shell = document.createElement('div');
    shell.className = 'lp-cassette-shell';
    shell.dataset.ink = isLightHex(preset.shellColor) ? 'dark' : 'light';

    const label = document.createElement('div');
    label.className = 'lp-cassette-label';
    const title = document.createElement('span');
    title.className = 'lp-cassette-title';
    title.textContent = preset.title;
    const code = document.createElement('span');
    code.className = 'lp-cassette-code';
    code.textContent = `ED. 0${idx + 1}`;
    label.append(title, code);

    const win = document.createElement('div');
    win.className = 'lp-cassette-window';
    win.setAttribute('aria-hidden', 'true');
    const spoolL = document.createElement('span');
    spoolL.className = 'lp-spool';
    const tape = document.createElement('span');
    tape.className = 'lp-tape-bar';
    const spoolR = document.createElement('span');
    spoolR.className = 'lp-spool';
    win.append(spoolL, tape, spoolR);

    shell.append(label, win);

    const meta = document.createElement('div');
    meta.className = 'lp-cassette-meta';

    const textCol = document.createElement('div');
    const sub = document.createElement('div');
    sub.className = 'lp-cassette-sub';
    sub.textContent = preset.subtitle;
    const specs = document.createElement('div');
    specs.className = 'lp-cassette-specs';
    specs.textContent = `${preset.tape.speed.toFixed(2)}× tape · ${preset.activeMaterial} · ${preset.tokens.length} tokens${preset.tape.ambientRain ? ' · rain' : ''}`;
    textCol.append(sub, specs);

    const openCue = document.createElement('span');
    openCue.className = 'ph-mono';
    openCue.style.fontSize = '0.7rem';
    openCue.style.letterSpacing = '0.08em';
    openCue.style.textTransform = 'uppercase';
    openCue.style.color = 'var(--ink-soft)';
    openCue.textContent = 'Load →';

    meta.append(textCol, openCue);
    card.append(shell, meta);
    grid.appendChild(card);
  });
}

renderEditionsGrid();

const heroCanvas = document.getElementById('hero-canvas') as HTMLCanvasElement | null;
const hintEl = document.getElementById('hero-hint');
const chipButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('.lp-mat-chip'));

const audio = new AudioEngine();
const initialPatch = clonePreset(PRESETS[0]);
let stage: DioramaStageController | null = null;
let audioUnlocked = false;
let activeMaterial: AcousticMaterial = initialPatch.activeMaterial;

async function ensureAudioUnlocked(): Promise<void> {
  if (audioUnlocked) {
    await audio.resume();
    return;
  }
  audioUnlocked = true;
  try {
    await audio.unlock();
    audio.setTape(initialPatch.tape);
    if (hintEl) {
      hintEl.textContent = 'Audio live · Click stage to drop · Drag chimes to bow';
    }
  } catch {
    audioUnlocked = false;
  }
}

audio.onTelemetry((audioTel) => {
  drawer.updateRuntime({ audio: audioTel });
});

function setMaterialChip(material: AcousticMaterial): void {
  activeMaterial = material;
  for (const btn of chipButtons) {
    btn.setAttribute('aria-pressed', String(btn.dataset.material === material));
  }
  stage?.setActiveMaterial(material);
}

for (const btn of chipButtons) {
  btn.addEventListener('click', () => {
    const mat = btn.dataset.material as AcousticMaterial | undefined;
    if (!mat) return;
    setMaterialChip(mat);
    void ensureAudioUnlocked().then(() => {
      if (mat === 'raindrop') {
        stage?.triggerDropAt(1.45 + (Math.random() - 0.5) * 1.1, 0.2 + (Math.random() - 0.5) * 0.8, 'raindrop');
      } else if (mat === 'brass') {
        stage?.triggerDropAt(-0.4 + (Math.random() - 0.5) * 1.4, -0.55 + (Math.random() - 0.5) * 0.5, 'brass');
      } else {
        stage?.triggerDropAt((Math.random() - 0.5) * 1.8, (Math.random() - 0.5) * 1.1, 'glass');
      }
    });
  });
}

async function initHeroStage(): Promise<void> {
  if (!heroCanvas) return;
  try {
    stage = await createDioramaStage({
      canvas: heroCanvas,
      mode: 'hero',
      initialPatch,
      onCollision: (event) => {
        if (audioUnlocked) audio.trigger(event);
      },
      onBow: (event) => {
        if (audioUnlocked) audio.bow(event);
      },
      onTelemetry: (renderer: RendererTelemetry) => {
        drawer.updateRuntime({ renderer });
        if (uploadStatEl) {
          uploadStatEl.textContent = formatBytes(getUploadedBytes());
        }
      },
      onFirstInteraction: () => {
        void ensureAudioUnlocked();
      },
    });
    stage.setTheme(getInitialTheme());
    stage.setActiveMaterial(activeMaterial);
    drawer.updateRuntime({ renderer: stage.getTelemetry() });
  } catch (err) {
    if (hintEl) {
      hintEl.textContent =
        err instanceof Error ? `Preview unavailable: ${err.message}` : '3D stage unavailable';
    }
  }
}

void initHeroStage();

window.addEventListener('phonorium:theme', (event: Event) => {
  const next = (event as CustomEvent<ThemeMode>).detail;
  stage?.setTheme(next);
});

window.addEventListener('keydown', (e) => {
  const tag = (e.target as HTMLElement | null)?.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
  if (e.key === 'x' || e.key === 'X') {
    drawer.toggle();
  }
});

window.addEventListener('pagehide', () => {
  stage?.dispose();
  audio.dispose();
  drawer.destroy();
  nav.destroy();
});
