import { mountNavBar } from '../components/navBar';
import { PRESETS } from '../data/presets';
import { encodePatchToHash } from '../storage/patchCodec';
import { getStats } from '../storage/storageClient';
import type { CapabilityProbeItem, TelemetrySnapshot } from '../types/phonorium';
import { initTheme } from '../utils/theme';
import {
  collectCssSupports,
  collectTelemetry,
  formatBytes,
  getUploadedBytes,
  installUploadAuditor,
  probeWebCodecs,
} from '../xray/telemetry';
import { XrayDrawer } from '../xray/xrayDrawer';

initTheme();
installUploadAuditor();

const drawer = new XrayDrawer({
  onOpenChange: (open) => nav.setXrayOpen(open),
});

const nav = mountNavBar('xray', {
  onToggleXray: () => drawer.toggle(),
});

window.addEventListener('keydown', (e) => {
  const tag = (e.target as HTMLElement | null)?.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
  if (e.key === 'x' || e.key === 'X') {
    drawer.toggle();
  }
});

const uploadVal = document.getElementById('xr-upload-val') as HTMLElement;
const localVal = document.getElementById('xr-local-val') as HTMLElement;
const scoreVal = document.getElementById('xr-score-val') as HTMLElement;
const scoreSub = document.getElementById('xr-score-sub') as HTMLElement;
const coiVal = document.getElementById('xr-coi-val') as HTMLElement;
const gpuVal = document.getElementById('xr-gpu-val') as HTMLElement;
const gpuSub = document.getElementById('xr-gpu-sub') as HTMLElement;
const tiersContainer = document.getElementById('xr-tiers-container') as HTMLElement;
const reprobeBtn = document.getElementById('xr-reprobe-btn') as HTMLButtonElement;

const compressBtn = document.getElementById('bench-compress-btn') as HTMLButtonElement;
const compressOut = document.getElementById('bench-compress-out') as HTMLElement;
const codecsBtn = document.getElementById('bench-codecs-btn') as HTMLButtonElement;
const codecsOut = document.getElementById('bench-codecs-out') as HTMLElement;
const opfsBtn = document.getElementById('bench-opfs-btn') as HTMLButtonElement;
const opfsOut = document.getElementById('bench-opfs-out') as HTMLElement;
const cssBtn = document.getElementById('bench-css-btn') as HTMLButtonElement;
const cssOut = document.getElementById('bench-css-out') as HTMLElement;

const TIER_DESCRIPTIONS: Record<1 | 2 | 3, { title: string; note: string }> = {
  1: {
    title: 'Tier 1 · Baseline 2026',
    note: 'Core interoperable capabilities that replace bundled JS libraries and backend services.',
  },
  2: {
    title: 'Tier 2 · Progressive Enhancement',
    note: 'Modern hardware, layout, and styling upgrades with clean non-breaking fallbacks.',
  },
  3: {
    title: 'Tier 3 · Bleeding Edge',
    note: 'Experimental late-2026 browser APIs revealed strictly when supported at runtime.',
  },
};

function renderTierTable(tier: 1 | 2 | 3, items: CapabilityProbeItem[]): HTMLElement {
  const group = document.createElement('div');
  group.className = 'xr-tier-group';

  const passCount = items.filter((i) => i.supported).length;
  const header = document.createElement('div');
  header.className = 'xr-tier-header';

  const titleWrap = document.createElement('div');
  const title = document.createElement('h3');
  title.className = 'xr-tier-title';
  title.textContent = TIER_DESCRIPTIONS[tier].title;
  const desc = document.createElement('p');
  desc.style.fontSize = '0.86rem';
  desc.style.color = 'var(--ink-muted)';
  desc.style.marginTop = '0.2rem';
  desc.textContent = TIER_DESCRIPTIONS[tier].note;
  titleWrap.append(title, desc);

  const score = document.createElement('span');
  score.className = 'ph-mono xr-tier-score';
  score.textContent = `${passCount} / ${items.length} active`;
  header.append(titleWrap, score);

  const scroll = document.createElement('div');
  scroll.className = 'xr-table-scroll';

  const table = document.createElement('table');
  table.className = 'xr-table';

  const thead = document.createElement('thead');
  const headRow = document.createElement('tr');
  for (const label of ['Capability', 'Status', 'Runtime Detail', 'Replaces', 'Fallback']) {
    const th = document.createElement('th');
    th.scope = 'col';
    th.textContent = label;
    headRow.appendChild(th);
  }
  thead.appendChild(headRow);

  const tbody = document.createElement('tbody');
  for (const item of items) {
    const tr = document.createElement('tr');

    const nameTd = document.createElement('td');
    nameTd.className = 'xr-cap-name';
    nameTd.textContent = item.label;

    const statusTd = document.createElement('td');
    const badge = document.createElement('span');
    badge.className = item.supported
      ? 'xr-status xr-status-pass'
      : item.partial
        ? 'xr-status xr-status-partial'
        : 'xr-status xr-status-fallback';
    const dot = document.createElement('span');
    dot.className = 'ph-xray-dot';
    dot.dataset.state = item.supported ? 'ok' : item.partial ? 'partial' : 'off';
    const text = document.createElement('span');
    text.textContent = item.supported ? 'Pass' : item.partial ? 'Partial' : 'Fallback';
    badge.append(dot, text);
    statusTd.appendChild(badge);

    const detailTd = document.createElement('td');
    detailTd.className = 'ph-mono';
    detailTd.style.fontSize = '0.76rem';
    detailTd.textContent = item.detail;

    const replacesTd = document.createElement('td');
    replacesTd.textContent = item.replaces;

    const fallbackTd = document.createElement('td');
    fallbackTd.textContent = item.fallback;

    tr.append(nameTd, statusTd, detailTd, replacesTd, fallbackTd);
    tbody.appendChild(tr);
  }

  table.append(thead, tbody);
  scroll.appendChild(table);
  group.append(header, scroll);
  return group;
}

function renderSnapshot(snap: TelemetrySnapshot): void {
  const uploaded = getUploadedBytes();
  uploadVal.textContent = `${formatBytes(uploaded)}`;
  uploadVal.style.color = uploaded === 0 ? 'var(--ok)' : 'var(--warn)';
  localVal.textContent = `${formatBytes(snap.downloadedResourceBytes)} local · ${snap.resourceCount} entries`;

  const all = [...snap.apiProbes, ...snap.cssSupports];
  const passed = all.filter((i) => i.supported).length;
  const partial = all.filter((i) => !i.supported && i.partial).length;
  scoreVal.textContent = `${passed} / ${all.length}`;
  scoreSub.textContent = partial > 0 ? `+ ${partial} partial · ${snap.apiProbes.length} APIs, ${snap.cssSupports.length} CSS` : `${snap.apiProbes.length} APIs · ${snap.cssSupports.length} CSS rules`;

  coiVal.textContent = snap.crossOriginIsolated ? 'Isolated' : 'Standard';
  coiVal.style.color = snap.crossOriginIsolated ? 'var(--ok)' : 'var(--warn)';

  const gpuProbe = snap.apiProbes.find((p) => p.id === 'api-webgpu');
  gpuVal.textContent = gpuProbe?.supported ? 'WebGPU Active' : 'WebGL 2 Fallback';
  gpuSub.textContent = gpuProbe?.detail ?? '—';

  tiersContainer.replaceChildren();
  for (const tier of [1, 2, 3] as const) {
    const items = all.filter((item) => item.tier === tier);
    tiersContainer.appendChild(renderTierTable(tier, items));
  }
}

async function runAllProbes(): Promise<void> {
  reprobeBtn.disabled = true;
  reprobeBtn.textContent = 'Probing…';
  try {
    const storage = await getStats().catch(() => undefined);
    const snap = await collectTelemetry({ storage });
    renderSnapshot(snap);
    if (storage) drawer.updateRuntime({ storage });
  } finally {
    reprobeBtn.disabled = false;
    reprobeBtn.textContent = 'Re-run All Probes';
  }
}

reprobeBtn.addEventListener('click', () => {
  void runAllProbes();
});

compressBtn.addEventListener('click', async () => {
  const patch = PRESETS[0];
  const rawJson = JSON.stringify(patch);
  const rawBytes = new TextEncoder().encode(rawJson).byteLength;

  const t0 = performance.now();
  const encoded = await encodePatchToHash(patch);
  const elapsedMs = performance.now() - t0;

  const mode = encoded.startsWith('v1.') ? 'deflate-raw (CompressionStream)' : 'u1 uncompressed fallback';
  const ratio = ((encoded.length / rawBytes) * 100).toFixed(1);
  compressOut.textContent = [
    `Patch: ${patch.id}`,
    `Encoder: ${mode}`,
    `Raw JSON: ${rawBytes} B`,
    `Encoded #patch=: ${encoded.length} chars (${ratio}% of raw)`,
    `Latency: ${elapsedMs.toFixed(2)} ms`,
    `Preview: #patch=${encoded.slice(0, 64)}…`,
  ].join('\n');
});

codecsBtn.addEventListener('click', async () => {
  codecsOut.textContent = 'Probing VideoEncoder & AudioEncoder…';
  const res = await probeWebCodecs();
  codecsOut.textContent = [
    `WebCodecs API: ${res.available ? 'Present' : 'Absent (MediaRecorder fallback)'}`,
    `Video H.264 (avc1.42001f): ${res.videoAvc ? 'SUPPORTED' : 'NO'} · ${res.videoAvcHardware}`,
    `Video VP9 (vp09.00.10.08): ${res.videoVp9 ? 'SUPPORTED' : 'NO'} · ${res.videoVp9Hardware}`,
    `Audio AAC (mp4a.40.2): ${res.audioAac ? 'SUPPORTED' : 'NO'}`,
    `Audio Opus (opus): ${res.audioOpus ? 'SUPPORTED' : 'NO'}`,
    `Mux Target: ${(res.videoAvc && res.audioAac) ? 'MP4 (H.264 + AAC)' : (res.videoVp9 && res.audioOpus) ? 'WebM (VP9 + Opus)' : 'MediaRecorder WebM fallback'}`,
  ].join('\n');
});

opfsBtn.addEventListener('click', async () => {
  opfsOut.textContent = 'Testing local storage backend…';
  const t0 = performance.now();
  const stats = await getStats();
  let opfsRwStatus = 'Skipped (OPFS unavailable)';

  if (typeof navigator !== 'undefined' && navigator.storage?.getDirectory) {
    try {
      const root = await navigator.storage.getDirectory();
      const dir = await root.getDirectoryHandle('phonorium-xray', { create: true });
      const file = await dir.getFileHandle('probe.txt', { create: true });
      const sentinel = `ok:${new Date().toISOString()}`;
      if (typeof file.createWritable === 'function') {
        const writable = await file.createWritable();
        await writable.write(sentinel);
        await writable.close();
        const readBack = await (await file.getFile()).text();
        opfsRwStatus = readBack === sentinel ? `Verified read/write (${readBack})` : 'Mismatch';
      } else {
        opfsRwStatus = 'Directory handle OK (worker SyncAccessHandle used)';
      }
      await dir.removeEntry('probe.txt').catch(() => undefined);
    } catch (err) {
      opfsRwStatus = `Error: ${err instanceof Error ? err.message : String(err)}`;
    }
  }

  const elapsedMs = performance.now() - t0;
  opfsOut.textContent = [
    `Active Backend: ${stats.backend}`,
    `Persisted: ${stats.persisted ? 'YES (durable)' : 'NO (best-effort)'}`,
    `Saved Cassettes: ${stats.savedCount}`,
    `Quota Usage: ${formatBytes(stats.usageBytes)} / ${formatBytes(stats.quotaBytes)}`,
    `Probe File: ${opfsRwStatus}`,
    `Elapsed: ${elapsedMs.toFixed(2)} ms`,
  ].join('\n');
  drawer.updateRuntime({ storage: stats });
});

function renderCssTable(): void {
  const rules = collectCssSupports();
  cssOut.replaceChildren();
  for (const rule of rules) {
    const row = document.createElement('div');
    row.className = 'xr-css-row';
    const left = document.createElement('span');
    left.textContent = rule.label;
    const right = document.createElement('span');
    right.style.color = rule.supported ? 'var(--ok)' : rule.partial ? 'var(--warn)' : 'var(--ink-soft)';
    right.textContent = rule.supported ? 'SUPPORTED' : rule.partial ? 'PARTIAL' : 'FALLBACK';
    row.append(left, right);
    cssOut.appendChild(row);
  }
}

cssBtn.addEventListener('click', () => {
  renderCssTable();
});

renderCssTable();
void runAllProbes();
