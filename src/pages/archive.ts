import { mountNavBar } from '../components/navBar';
import { getEnvironmentSpec } from '../data/environments';
import { PRESETS } from '../data/presets';
import { encodePatchToHash } from '../storage/patchCodec';
import {
  deletePatch,
  exportPatchFile,
  getStats,
  importPatchFile,
  listPatches,
  loadFoley,
  requestPersistence,
  saveFoley,
  savePatch,
} from '../storage/storageClient';
import type { DioramaPatch, StorageStats } from '../types/phonorium';
import { initTheme } from '../utils/theme';
import { formatBytes, installUploadAuditor } from '../xray/telemetry';
import { XrayDrawer } from '../xray/xrayDrawer';

initTheme();
installUploadAuditor();

const drawer = new XrayDrawer({
  onOpenChange: (open) => nav.setXrayOpen(open),
});

const nav = mountNavBar('archive', {
  onToggleXray: () => drawer.toggle(),
});

window.addEventListener('keydown', (e) => {
  const tag = (e.target as HTMLElement | null)?.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
  if (e.key === 'x' || e.key === 'X') {
    drawer.toggle();
  }
});

const savedGrid = document.getElementById('ar-saved-grid') as HTMLElement;
const curatedGrid = document.getElementById('ar-curated-grid') as HTMLElement;
const savedCountEl = document.getElementById('ar-saved-count') as HTMLElement;
const curatedCountEl = document.getElementById('ar-curated-count');
const storageBadge = document.getElementById('ar-storage-badge') as HTMLElement;
const storageDetail = document.getElementById('ar-storage-detail') as HTMLElement;
const persistBtn = document.getElementById('ar-persist-btn') as HTMLButtonElement;
const importBtn = document.getElementById('ar-import-btn') as HTMLButtonElement;
const importInput = document.getElementById('ar-import-input') as HTMLInputElement;
const toastEl = document.getElementById('ar-toast') as HTMLElement;

let toastTimer: ReturnType<typeof setTimeout> | null = null;
function showToast(message: string, durationMs = 3400): void {
  toastEl.textContent = message;
  toastEl.hidden = false;
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toastEl.hidden = true;
  }, durationMs);
}

function isLightHex(hex: string): boolean {
  const cleaned = hex.replace('#', '');
  if (!/^[0-9a-fA-F]{6}$/.test(cleaned)) return false;
  const r = parseInt(cleaned.slice(0, 2), 16) / 255;
  const g = parseInt(cleaned.slice(2, 4), 16) / 255;
  const b = parseInt(cleaned.slice(4, 6), 16) / 255;
  const lin = (c: number) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  const lum = 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  return lum > 0.45;
}

function safeViewTransitionIdent(prefix: string, rawId: string): string {
  const cleaned = rawId
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 42);
  return `${prefix}-${cleaned || 'item'}`;
}

function formatDateShort(ts: number): string {
  if (!ts || !Number.isFinite(ts)) return 'Studio Edition';
  try {
    return new Intl.DateTimeFormat(undefined, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(ts));
  } catch {
    return new Date(ts).toISOString().slice(0, 10);
  }
}

function renderStorageStats(stats: StorageStats): void {
  const backendLabel =
    stats.backend === 'opfs-sync'
      ? 'OPFS Sync'
      : stats.backend === 'opfs-async'
        ? 'OPFS Async'
        : stats.backend === 'indexeddb'
          ? 'IndexedDB Fallback'
          : 'Memory Fallback';
  const persistLabel = stats.persisted ? 'Persisted' : 'Best-Effort';

  storageBadge.textContent = `${backendLabel} · ${persistLabel}`;
  storageBadge.className = stats.persisted ? 'ph-chip ph-chip-ok' : 'ph-chip ph-chip-warn';

  const quotaPart =
    stats.quotaBytes > 0
      ? `${formatBytes(stats.usageBytes)} / ${formatBytes(stats.quotaBytes)}`
      : `${formatBytes(stats.usageBytes)} used`;
  storageDetail.textContent = `${stats.savedCount} cassette${stats.savedCount === 1 ? '' : 's'} · ${quotaPart} · 0 KB uploaded`;

  persistBtn.disabled = stats.persisted;
  persistBtn.textContent = stats.persisted ? 'Durable Storage Active' : 'Request Durable Storage';

  drawer.updateRuntime({ storage: stats });
}

function buildCassetteCard(
  patch: DioramaPatch,
  kind: 'local' | 'preset',
  uniqueVtName: string,
): HTMLElement {
  const card = document.createElement('article');
  card.className = 'ar-card';
  card.style.setProperty('--shell', patch.shellColor || '#b8924a');
  card.style.setProperty('view-transition-name', uniqueVtName);

  const shell = document.createElement('div');
  shell.className = 'ar-shell';
  shell.dataset.ink = isLightHex(patch.shellColor || '#b8924a') ? 'dark' : 'light';

  const label = document.createElement('div');
  label.className = 'ar-shell-label';

  const row = document.createElement('div');
  row.className = 'ar-shell-row';

  const title = document.createElement('h3');
  title.className = 'ar-shell-title';
  title.textContent = patch.title;

  const badge = document.createElement('span');
  badge.className = 'ar-shell-badge';
  badge.textContent = kind === 'local' ? 'LOCAL' : 'STUDIO';
  row.append(title, badge);

  const sub = document.createElement('div');
  sub.className = 'ar-shell-sub';
  sub.textContent = patch.subtitle || `${patch.tokens.length} acoustic tokens`;

  label.append(row, sub);

  const windowEl = document.createElement('div');
  windowEl.className = 'ar-shell-window';
  windowEl.setAttribute('aria-hidden', 'true');

  const spoolL = document.createElement('span');
  spoolL.className = 'ar-spool';
  const tapeBand = document.createElement('span');
  tapeBand.className = 'ar-tape-window-band';
  const spoolR = document.createElement('span');
  spoolR.className = 'ar-spool';
  windowEl.append(spoolL, tapeBand, spoolR);

  const envSpec = getEnvironmentSpec(patch.environment);

  const foot = document.createElement('div');
  foot.className = 'ar-shell-foot';
  const speedSpan = document.createElement('span');
  speedSpan.textContent = `${patch.tape.speed.toFixed(2)}× · ${patch.activeMaterial.toUpperCase()}`;
  const foleySpan = document.createElement('span');
  foleySpan.textContent = patch.hasFoleyBuffer ? 'FOLEY REC' : `${patch.tokens.length} TOK`;
  foot.append(speedSpan, foleySpan);

  shell.append(label, windowEl, foot);

  const meta = document.createElement('div');
  meta.className = 'ar-card-meta';
  meta.style.alignItems = 'center';

  const leftMeta = document.createElement('span');
  leftMeta.style.display = 'inline-flex';
  leftMeta.style.alignItems = 'center';
  leftMeta.style.gap = '0.45rem';
  leftMeta.style.flexWrap = 'wrap';

  const envBadge = document.createElement('span');
  envBadge.className = 'ph-chip';
  envBadge.title = `${envSpec.name} · ${envSpec.acousticsLabel}`;
  envBadge.style.fontSize = '0.6rem';
  envBadge.style.padding = '0.14rem 0.44rem';
  const envDot = document.createElement('span');
  envDot.setAttribute('aria-hidden', 'true');
  envDot.style.width = '6px';
  envDot.style.height = '6px';
  envDot.style.borderRadius = '50%';
  envDot.style.background = envSpec.swatchHex;
  envDot.style.boxShadow = 'inset 0 0 0 1px rgba(0, 0, 0, 0.2)';
  envDot.style.flexShrink = '0';
  const envLabel = document.createElement('span');
  envLabel.textContent = envSpec.shortName;
  envBadge.append(envDot, envLabel);

  const dateEl = document.createElement('span');
  dateEl.textContent = kind === 'local' ? formatDateShort(patch.updatedAt) : 'Curated Preset';
  leftMeta.append(envBadge, dateEl);

  const idEl = document.createElement('span');
  idEl.textContent = `ID: ${patch.id}`;
  meta.append(leftMeta, idEl);

  const actions = document.createElement('div');
  actions.className = 'ar-card-actions';

  const openLink = document.createElement('a');
  openLink.className = 'ph-btn ph-btn-sm ph-btn-primary';
  openLink.href =
    kind === 'local'
      ? `/bench/?id=${encodeURIComponent(patch.id)}`
      : `/bench/?preset=${encodeURIComponent(patch.id)}`;
  openLink.textContent = 'Open on Bench';
  actions.appendChild(openLink);

  const copyBtn = document.createElement('button');
  copyBtn.type = 'button';
  copyBtn.className = 'ph-btn ph-btn-sm';
  copyBtn.textContent = 'Copy #patch=';
  copyBtn.addEventListener('click', async () => {
    try {
      const encoded = await encodePatchToHash(patch);
      const url = `${window.location.origin}/bench/#patch=${encoded}`;
      await navigator.clipboard.writeText(url);
      showToast(`Copied compressed link (${encoded.length} chars) for "${patch.title}".`);
    } catch {
      const encoded = await encodePatchToHash(patch);
      showToast(`Link ready: /bench/#patch=${encoded.slice(0, 48)}…`);
    }
  });
  actions.appendChild(copyBtn);

  const exportBtn = document.createElement('button');
  exportBtn.type = 'button';
  exportBtn.className = 'ph-btn ph-btn-sm';
  exportBtn.textContent = 'Export';
  exportBtn.addEventListener('click', async () => {
    if (kind === 'local' && patch.hasFoleyBuffer) {
      const foley = await loadFoley(patch.id);
      exportPatchFile(patch, foley?.pcm, foley?.sampleRate);
    } else {
      exportPatchFile(patch);
    }
    showToast(`Exported "${patch.title}.phonorium".`);
  });
  actions.appendChild(exportBtn);

  if (kind === 'local') {
    const deleteBtn = document.createElement('button');
    deleteBtn.type = 'button';
    deleteBtn.className = 'ph-btn ph-btn-sm ar-btn-danger';
    deleteBtn.textContent = 'Delete';
    deleteBtn.addEventListener('click', async () => {
      await deletePatch(patch.id);
      showToast(`Removed "${patch.title}" from local storage.`);
      await refreshArchive();
    });
    actions.appendChild(deleteBtn);
  }

  card.append(shell, meta, actions);
  return card;
}

function renderCurated(): void {
  if (curatedCountEl) {
    curatedCountEl.textContent = `${PRESETS.length} built-in`;
  }
  curatedGrid.replaceChildren();
  const usedNames = new Set<string>();
  for (let i = 0; i < PRESETS.length; i++) {
    const preset = PRESETS[i];
    let vtName = safeViewTransitionIdent('preset', preset.id);
    if (usedNames.has(vtName)) vtName = `${vtName}-${i}`;
    usedNames.add(vtName);
    curatedGrid.appendChild(buildCassetteCard(preset, 'preset', vtName));
  }
}

async function refreshArchive(): Promise<void> {
  const [saved, stats] = await Promise.all([listPatches(), getStats()]);
  renderStorageStats(stats);

  savedCountEl.textContent = `${saved.length} saved`;
  savedGrid.replaceChildren();

  if (saved.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'ar-empty';

    const textWrap = document.createElement('div');
    const title = document.createElement('div');
    title.className = 'ar-empty-title';
    title.textContent = 'No local cassettes saved yet';
    const copy = document.createElement('p');
    copy.className = 'ar-empty-copy';
    copy.textContent =
      'Open any studio edition below or launch a blank bench and save it to your browser OPFS vault.';
    textWrap.append(title, copy);

    const cta = document.createElement('a');
    cta.href = '/bench/?preset=rain-on-brass';
    cta.className = 'ph-btn ph-btn-primary';
    cta.textContent = 'Open Rain on Brass →';

    empty.append(textWrap, cta);
    savedGrid.appendChild(empty);
    return;
  }

  const usedNames = new Set<string>();
  for (let i = 0; i < saved.length; i++) {
    const patch = saved[i];
    let vtName = safeViewTransitionIdent('local', patch.id);
    if (usedNames.has(vtName)) vtName = `${vtName}-${i}`;
    usedNames.add(vtName);
    savedGrid.appendChild(buildCassetteCard(patch, 'local', vtName));
  }
}

persistBtn.addEventListener('click', async () => {
  const granted = await requestPersistence();
  showToast(
    granted
      ? 'Browser granted durable persistent storage.'
      : 'Browser kept best-effort eviction policy (grant denied or unsupported).',
  );
  const stats = await getStats();
  renderStorageStats(stats);
});

importBtn.addEventListener('click', () => {
  importInput.value = '';
  importInput.click();
});

importInput.addEventListener('change', async () => {
  const file = importInput.files?.[0];
  if (!file) return;
  try {
    const imported = await importPatchFile(file);
    await savePatch(imported.patch);
    if (imported.foley) {
      await saveFoley(imported.patch.id, imported.foley.pcm, imported.foley.sampleRate);
    }
    showToast(`Imported "${imported.patch.title}" into local storage.`);
    await refreshArchive();
  } catch (err) {
    showToast(err instanceof Error ? err.message : 'Failed to import .phonorium file.');
  }
});

renderCurated();
void refreshArchive();
