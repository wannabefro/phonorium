import type {
  AudioTelemetry,
  RendererTelemetry,
  StorageStats,
  TelemetrySnapshot,
} from '../types/phonorium';
import { collectTelemetry, formatBytes, getUploadedBytes } from './telemetry';

export interface XrayRuntimePayload {
  renderer?: RendererTelemetry;
  audio?: AudioTelemetry;
  storage?: StorageStats;
}

export interface XrayDrawerOptions {
  onOpenChange?: (open: boolean) => void;
}

export class XrayDrawer {
  readonly element: HTMLElement;
  private readonly usesNativePopover: boolean;
  private readonly onOpenChange?: (open: boolean) => void;
  private runtime: XrayRuntimePayload = {};
  private snapshot: TelemetrySnapshot | null = null;
  private isOpenState = false;
  private metricEls: Record<string, HTMLElement> = {};
  private listEl: HTMLElement;
  private footerNote: HTMLElement;
  private onDocKeydown: (e: KeyboardEvent) => void;

  constructor(options: XrayDrawerOptions = {}) {
    this.onOpenChange = options.onOpenChange;
    this.usesNativePopover =
      typeof HTMLElement !== 'undefined' && 'showPopover' in HTMLElement.prototype;

    const existing = document.getElementById('xray-drawer');
    if (existing) {
      existing.remove();
    }

    const drawer = document.createElement('aside');
    drawer.id = 'xray-drawer';
    drawer.className = 'ph-xray-drawer';
    drawer.setAttribute('aria-label', 'Platform X-Ray Telemetry');
    if (this.usesNativePopover) {
      drawer.setAttribute('popover', 'auto');
    } else {
      drawer.setAttribute('data-open', 'false');
    }

    const header = document.createElement('div');
    header.className = 'ph-xray-header';

    const title = document.createElement('div');
    title.className = 'ph-xray-title';
    title.textContent = 'Platform X-Ray · Live';

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'ph-btn ph-btn-sm ph-btn-ghost';
    closeBtn.textContent = 'Close';
    closeBtn.addEventListener('click', () => this.close());
    header.append(title, closeBtn);

    const grid = document.createElement('div');
    grid.className = 'ph-xray-grid';

    const metricDefs = [
      { key: 'backend', label: 'GPU Backend', init: 'Probing...' },
      { key: 'frame', label: 'Frame Rate', init: 'Idle' },
      { key: 'audio', label: 'AudioWorklet', init: 'Tap to wake' },
      { key: 'coi', label: 'Isolation', init: window.crossOriginIsolated ? 'COOP/COEP' : 'Standard' },
      { key: 'storage', label: 'Local Storage', init: 'Checking...' },
      { key: 'upload', label: 'Network Upload', init: '0 B uploaded' },
    ];

    for (const def of metricDefs) {
      const box = document.createElement('div');
      box.className = 'ph-xray-metric';
      const label = document.createElement('div');
      label.className = 'ph-xray-metric-label';
      label.textContent = def.label;
      const val = document.createElement('div');
      val.className = 'ph-xray-metric-val';
      val.textContent = def.init;
      box.append(label, val);
      grid.appendChild(box);
      this.metricEls[def.key] = val;
    }

    const subLabel = document.createElement('div');
    subLabel.className = 'ph-xray-metric-label';
    subLabel.style.marginBottom = '0.35rem';
    subLabel.textContent = '2026 Platform Probes';

    this.listEl = document.createElement('div');
    this.listEl.className = 'ph-xray-list';

    const loadingRow = document.createElement('div');
    loadingRow.className = 'ph-xray-row';
    loadingRow.textContent = 'Running browser capability checks...';
    this.listEl.appendChild(loadingRow);

    const footer = document.createElement('div');
    footer.style.display = 'flex';
    footer.style.alignItems = 'center';
    footer.style.justifyContent = 'space-between';
    footer.style.gap = '0.5rem';
    footer.style.paddingTop = '0.6rem';
    footer.style.borderTop = '1px solid var(--hairline)';

    this.footerNote = document.createElement('span');
    this.footerNote.className = 'ph-mono';
    this.footerNote.style.fontSize = '0.64rem';
    this.footerNote.style.color = 'var(--ink-soft)';
    this.footerNote.textContent = '0 KB external CDN';

    const fullLink = document.createElement('a');
    fullLink.href = '/xray/';
    fullLink.className = 'ph-btn ph-btn-sm ph-btn-primary';
    fullLink.textContent = 'Full Teardown →';

    footer.append(this.footerNote, fullLink);
    drawer.append(header, grid, subLabel, this.listEl, footer);
    document.body.appendChild(drawer);
    this.element = drawer;

    if (this.usesNativePopover) {
      drawer.addEventListener('toggle', (ev) => {
        const nextOpen = (ev as ToggleEvent).newState === 'open';
        this.isOpenState = nextOpen;
        this.onOpenChange?.(nextOpen);
        if (nextOpen) {
          void this.refreshProbes();
        }
      });
    }

    this.onDocKeydown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && this.isOpenState) {
        this.close();
      }
    };
    document.addEventListener('keydown', this.onDocKeydown);

    void this.refreshProbes();
  }

  private async refreshProbes(): Promise<void> {
    this.snapshot = await collectTelemetry(this.runtime);
    this.renderSnapshot();
  }

  private renderSnapshot(): void {
    const snap = this.snapshot;
    const { renderer, audio, storage } = this.runtime;

    if (renderer) {
      const adapterShort =
        renderer.adapterName && renderer.adapterName !== 'unknown'
          ? renderer.adapterName.slice(0, 22)
          : renderer.backend;
      this.metricEls.backend.textContent = renderer.backend;
      this.metricEls.backend.title = `${renderer.backend} · ${renderer.adapterName} (${renderer.adapterVendor})`;
      this.metricEls.frame.textContent = `${Math.round(renderer.fps)} fps · ${renderer.frameTimeMs.toFixed(1)} ms`;
      this.footerNote.textContent = adapterShort;
    } else if (snap) {
      const webgpuProbe = snap.apiProbes.find((p) => p.id === 'api-webgpu');
      this.metricEls.backend.textContent = webgpuProbe?.supported ? 'WebGPU Ready' : 'WebGL 2 Fallback';
      this.metricEls.frame.textContent = 'No live stage';
    }

    if (audio) {
      const wasmPart = audio.wasmLoaded ? `${formatBytes(audio.wasmBytes)} WASM` : 'JS fallback';
      this.metricEls.audio.textContent = `${audio.quantumFrames} smp · ${wasmPart}`;
      this.metricEls.audio.title = `State: ${audio.state}, Active voices: ${audio.activeVoices}, SR: ${audio.sampleRate} Hz`;
    } else {
      this.metricEls.audio.textContent = '128 smp · standby';
    }

    const isolated = snap?.crossOriginIsolated ?? window.crossOriginIsolated;
    this.metricEls.coi.textContent = isolated ? 'Isolated (SAB)' : 'Standard';
    this.metricEls.coi.style.color = isolated ? 'var(--ok)' : 'var(--warn)';

    if (storage) {
      const mode = storage.backend === 'opfs-sync' ? 'OPFS Sync' : storage.backend;
      this.metricEls.storage.textContent = `${mode} · ${storage.persisted ? 'Persisted' : 'Best-effort'}`;
      this.metricEls.storage.title = `${formatBytes(storage.usageBytes)} used · ${storage.savedCount} cassettes`;
    } else if (snap) {
      this.metricEls.storage.textContent = snap.opfsSupported ? 'OPFS Ready' : 'IndexedDB';
    }

    const upBytes = getUploadedBytes();
    this.metricEls.upload.textContent = `${formatBytes(upBytes)} uploaded`;
    this.metricEls.upload.style.color = upBytes === 0 ? 'var(--ok)' : 'var(--warn)';

    if (!snap) return;
    this.listEl.replaceChildren();

    const featuredCss = snap.cssSupports.filter((item) =>
      [
        'css-view-transition',
        'css-scroll-timeline',
        'css-anchor-name',
        'css-contrast-color',
        'css-base-select',
        'css-field-sizing',
      ].includes(item.id),
    );
    const featuredApi = snap.apiProbes.filter((item) =>
      ['api-webcodecs', 'api-html-in-canvas', 'api-compression-stream', 'api-builtin-ai'].includes(
        item.id,
      ),
    );

    for (const item of [...featuredCss, ...featuredApi]) {
      const row = document.createElement('div');
      row.className = 'ph-xray-row';

      const left = document.createElement('span');
      left.style.display = 'inline-flex';
      left.style.alignItems = 'center';
      left.style.gap = '0.45rem';
      left.style.minWidth = '0';

      const dot = document.createElement('span');
      dot.className = 'ph-xray-dot';
      dot.dataset.state = item.supported ? 'ok' : item.partial ? 'partial' : 'off';

      const label = document.createElement('span');
      label.textContent = item.label;
      label.style.overflow = 'hidden';
      label.style.textOverflow = 'ellipsis';
      label.style.whiteSpace = 'nowrap';

      left.append(dot, label);

      const status = document.createElement('span');
      status.style.color = item.supported
        ? 'var(--ok)'
        : item.partial
          ? 'var(--warn)'
          : 'var(--ink-soft)';
      status.textContent = item.supported ? 'PASS' : item.partial ? 'PART' : 'FALLBACK';

      row.append(left, status);
      this.listEl.appendChild(row);
    }

    if (!renderer) {
      const total = snap.cssSupports.length + snap.apiProbes.length;
      const passed = [...snap.cssSupports, ...snap.apiProbes].filter((p) => p.supported).length;
      this.footerNote.textContent = `${passed}/${total} probes live · ${formatBytes(snap.downloadedResourceBytes)} local`;
    }
  }

  updateRuntime(payload: XrayRuntimePayload): void {
    this.runtime = {
      renderer: payload.renderer ?? this.runtime.renderer,
      audio: payload.audio ?? this.runtime.audio,
      storage: payload.storage ?? this.runtime.storage,
    };
    if (this.isOpenState || !this.snapshot) {
      this.renderSnapshot();
    } else {
      // Keep core upload/FPS counters fresh even while closed
      if (this.runtime.renderer) {
        this.metricEls.backend.textContent = this.runtime.renderer.backend;
        this.metricEls.frame.textContent = `${Math.round(this.runtime.renderer.fps)} fps · ${this.runtime.renderer.frameTimeMs.toFixed(1)} ms`;
      }
      const upBytes = getUploadedBytes();
      this.metricEls.upload.textContent = `${formatBytes(upBytes)} uploaded`;
    }
  }

  isOpen(): boolean {
    return this.isOpenState;
  }

  open(): void {
    if (this.usesNativePopover) {
      try {
        if (!this.element.matches(':popover-open')) {
          this.element.showPopover();
        }
        return;
      } catch {
        // Fallback below
      }
    }
    this.isOpenState = true;
    this.element.setAttribute('data-open', 'true');
    this.onOpenChange?.(true);
    void this.refreshProbes();
  }

  close(): void {
    if (this.usesNativePopover) {
      try {
        if (this.element.matches(':popover-open')) {
          this.element.hidePopover();
        }
        return;
      } catch {
        // Fallback below
      }
    }
    this.isOpenState = false;
    this.element.setAttribute('data-open', 'false');
    this.onOpenChange?.(false);
  }

  toggle(): void {
    if (this.isOpenState) {
      this.close();
    } else {
      this.open();
    }
  }

  destroy(): void {
    document.removeEventListener('keydown', this.onDocKeydown);
    this.element.remove();
  }
}
