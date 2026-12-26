import type { DioramaPatch, StorageStats } from '../types/phonorium.ts';

interface SyncAccessHandleLike {
  getSize(): number;
  read(buffer: ArrayBufferView, options?: { at?: number }): number;
  write(buffer: ArrayBufferView, options?: { at?: number }): number;
  truncate(newSize: number): void;
  flush(): void;
  close(): void;
}

interface SyncCapableFileHandle {
  createSyncAccessHandle?: () => Promise<SyncAccessHandleLike>;
}

interface ManifestEntry {
  id: string;
  title: string;
  subtitle: string;
  shellColor: string;
  updatedAt: number;
  hasFoleyBuffer?: boolean;
  foleySampleRate?: number;
}

interface StorageManifest {
  version: 1;
  entries: Record<string, ManifestEntry>;
}

type OpfsRpcRequest =
  | { id: number; type: 'list' }
  | { id: number; type: 'get'; patchId: string }
  | { id: number; type: 'save'; patch: DioramaPatch }
  | { id: number; type: 'delete'; patchId: string }
  | { id: number; type: 'saveFoley'; patchId: string; pcmBuffer: ArrayBuffer; sampleRate: number }
  | { id: number; type: 'loadFoley'; patchId: string }
  | { id: number; type: 'stats' };

type OpfsRpcResponse =
  | { id: number; ok: true; result: unknown }
  | { id: number; ok: false; error: string };

const ROOT_DIR = 'phonorium';
const PATCHES_DIR = 'patches';
const FOLEY_DIR = 'foley';
const MANIFEST_FILE = 'manifest.json';

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

let detectedBackend: 'opfs-sync' | 'opfs-async' = 'opfs-sync';
let rootDirPromise: Promise<{
  root: FileSystemDirectoryHandle;
  patches: FileSystemDirectoryHandle;
  foley: FileSystemDirectoryHandle;
}> | null = null;

function sanitizeId(rawId: string): string {
  const cleaned = rawId.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80);
  if (!cleaned || cleaned === '.' || cleaned === '..') {
    throw new Error('Invalid patch identifier.');
  }
  return cleaned;
}

async function getDirs() {
  if (!rootDirPromise) {
    rootDirPromise = (async () => {
      if (!self.navigator?.storage?.getDirectory) {
        throw new Error('OPFS getDirectory is unavailable in this worker.');
      }
      const opfsRoot = await self.navigator.storage.getDirectory();
      const root = await opfsRoot.getDirectoryHandle(ROOT_DIR, { create: true });
      const patches = await root.getDirectoryHandle(PATCHES_DIR, { create: true });
      const foley = await root.getDirectoryHandle(FOLEY_DIR, { create: true });
      return { root, patches, foley };
    })();
  }
  try {
    return await rootDirPromise;
  } catch (err) {
    rootDirPromise = null;
    throw err;
  }
}

async function readBytesFromHandle(fileHandle: FileSystemFileHandle): Promise<Uint8Array<ArrayBuffer>> {
  const syncHandle = fileHandle as SyncCapableFileHandle;
  if (typeof syncHandle.createSyncAccessHandle === 'function') {
    const handle = await syncHandle.createSyncAccessHandle();
    detectedBackend = 'opfs-sync';
    try {
      const size = handle.getSize();
      const buffer = new ArrayBuffer(size);
      const view = new Uint8Array(buffer);
      if (size > 0) {
        handle.read(view, { at: 0 });
      }
      return view;
    } finally {
      handle.close();
    }
  }

  detectedBackend = 'opfs-async';
  const file = await fileHandle.getFile();
  const buffer = await file.arrayBuffer();
  return new Uint8Array(buffer);
}

async function writeBytesToHandle(
  fileHandle: FileSystemFileHandle,
  bytes: Uint8Array<ArrayBuffer>,
): Promise<void> {
  const syncHandle = fileHandle as SyncCapableFileHandle;
  if (typeof syncHandle.createSyncAccessHandle === 'function') {
    const handle = await syncHandle.createSyncAccessHandle();
    detectedBackend = 'opfs-sync';
    try {
      handle.truncate(0);
      if (bytes.byteLength > 0) {
        handle.write(bytes, { at: 0 });
      }
      handle.flush();
      return;
    } finally {
      handle.close();
    }
  }

  detectedBackend = 'opfs-async';
  const writable = await fileHandle.createWritable();
  try {
    await writable.truncate(0);
    await writable.write(bytes);
  } finally {
    await writable.close();
  }
}

async function readManifest(): Promise<StorageManifest> {
  const { root } = await getDirs();
  try {
    const handle = await root.getFileHandle(MANIFEST_FILE, { create: false });
    const bytes = await readBytesFromHandle(handle);
    if (bytes.byteLength === 0) return { version: 1, entries: {} };
    const parsed = JSON.parse(textDecoder.decode(bytes)) as Partial<StorageManifest>;
    if (parsed && parsed.version === 1 && parsed.entries && typeof parsed.entries === 'object') {
      return { version: 1, entries: parsed.entries };
    }
  } catch {
    // Missing or unreadable manifest falls back to empty manifest.
  }
  return { version: 1, entries: {} };
}

async function writeManifest(manifest: StorageManifest): Promise<void> {
  const { root } = await getDirs();
  const handle = await root.getFileHandle(MANIFEST_FILE, { create: true });
  const bytes = textEncoder.encode(JSON.stringify(manifest)) as Uint8Array<ArrayBuffer>;
  await writeBytesToHandle(handle, bytes);
}

async function readPatchById(patchId: string): Promise<DioramaPatch | null> {
  const safeId = sanitizeId(patchId);
  const { patches } = await getDirs();
  try {
    const handle = await patches.getFileHandle(`${safeId}.json`, { create: false });
    const bytes = await readBytesFromHandle(handle);
    if (bytes.byteLength === 0) return null;
    return JSON.parse(textDecoder.decode(bytes)) as DioramaPatch;
  } catch {
    return null;
  }
}

async function listPatches(): Promise<DioramaPatch[]> {
  const { patches } = await getDirs();
  const results: DioramaPatch[] = [];
  const entries = (patches as FileSystemDirectoryHandle & {
    values?: () => AsyncIterableIterator<FileSystemHandle>;
  }).values?.();

  if (entries) {
    for await (const entry of entries) {
      if (entry.kind !== 'file' || !entry.name.endsWith('.json')) continue;
      try {
        const bytes = await readBytesFromHandle(entry as FileSystemFileHandle);
        if (bytes.byteLength === 0) continue;
        const patch = JSON.parse(textDecoder.decode(bytes)) as DioramaPatch;
        if (patch && patch.version === 1 && typeof patch.id === 'string') {
          results.push(patch);
        }
      } catch {
        // Skip corrupt file without blocking other saved dioramas.
      }
    }
  } else {
    const manifest = await readManifest();
    for (const key of Object.keys(manifest.entries)) {
      const patch = await readPatchById(key);
      if (patch) results.push(patch);
    }
  }

  results.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  return results;
}

async function savePatch(patch: DioramaPatch): Promise<StorageStats> {
  const safeId = sanitizeId(patch.id);
  const { patches } = await getDirs();
  const fileHandle = await patches.getFileHandle(`${safeId}.json`, { create: true });
  const encoded = textEncoder.encode(JSON.stringify(patch)) as Uint8Array<ArrayBuffer>;
  await writeBytesToHandle(fileHandle, encoded);

  const manifest = await readManifest();
  const existing = manifest.entries[safeId];
  manifest.entries[safeId] = {
    id: patch.id,
    title: patch.title,
    subtitle: patch.subtitle,
    shellColor: patch.shellColor,
    updatedAt: patch.updatedAt,
    hasFoleyBuffer: Boolean(patch.hasFoleyBuffer || existing?.hasFoleyBuffer),
    foleySampleRate: existing?.foleySampleRate,
  };
  await writeManifest(manifest);

  return computeStats(Object.keys(manifest.entries).length);
}

async function deletePatch(patchId: string): Promise<void> {
  const safeId = sanitizeId(patchId);
  const { patches, foley } = await getDirs();
  try {
    await patches.removeEntry(`${safeId}.json`);
  } catch {
    // Entry may already be removed.
  }
  try {
    await foley.removeEntry(`${safeId}.f32`);
  } catch {
    // Foley file may not exist.
  }

  const manifest = await readManifest();
  if (safeId in manifest.entries) {
    delete manifest.entries[safeId];
    await writeManifest(manifest);
  }
}

async function saveFoley(patchId: string, pcmBuffer: ArrayBuffer, sampleRate: number): Promise<void> {
  const safeId = sanitizeId(patchId);
  const { foley } = await getDirs();
  const fileHandle = await foley.getFileHandle(`${safeId}.f32`, { create: true });
  const bytes = new Uint8Array(pcmBuffer);
  await writeBytesToHandle(fileHandle, bytes);

  const manifest = await readManifest();
  const existing = manifest.entries[safeId];
  if (existing) {
    existing.hasFoleyBuffer = true;
    existing.foleySampleRate = sampleRate;
  } else {
    manifest.entries[safeId] = {
      id: patchId,
      title: 'Foley Buffer',
      subtitle: '',
      shellColor: '#b8924a',
      updatedAt: Date.now(),
      hasFoleyBuffer: true,
      foleySampleRate: sampleRate,
    };
  }
  await writeManifest(manifest);
}

async function loadFoley(
  patchId: string,
): Promise<{ pcmBuffer: ArrayBuffer; sampleRate: number } | null> {
  const safeId = sanitizeId(patchId);
  const { foley } = await getDirs();
  try {
    const fileHandle = await foley.getFileHandle(`${safeId}.f32`, { create: false });
    const bytes = await readBytesFromHandle(fileHandle);
    if (bytes.byteLength === 0 || bytes.byteLength % 4 !== 0) return null;
    const manifest = await readManifest();
    const sampleRate = manifest.entries[safeId]?.foleySampleRate ?? 48000;
    return { pcmBuffer: bytes.buffer, sampleRate };
  } catch {
    return null;
  }
}

async function computeDirectoryBytes(dir: FileSystemDirectoryHandle): Promise<{ bytes: number; count: number }> {
  let bytes = 0;
  let count = 0;
  const iter = (dir as FileSystemDirectoryHandle & {
    values?: () => AsyncIterableIterator<FileSystemHandle>;
  }).values?.();
  if (!iter) return { bytes, count };
  for await (const entry of iter) {
    if (entry.kind === 'file') {
      try {
        const f = await (entry as FileSystemFileHandle).getFile();
        bytes += f.size;
        count += 1;
      } catch {
        // Ignore unreadable entry.
      }
    }
  }
  return { bytes, count };
}

async function computeStats(knownCount?: number): Promise<StorageStats> {
  const { patches, foley } = await getDirs();
  const patchSizes = await computeDirectoryBytes(patches);
  const foleySizes = await computeDirectoryBytes(foley);

  let usageBytes = patchSizes.bytes + foleySizes.bytes;
  let quotaBytes = 0;
  let persisted = false;

  try {
    if (self.navigator?.storage?.estimate) {
      const est = await self.navigator.storage.estimate();
      if (typeof est.usage === 'number' && est.usage > usageBytes) {
        usageBytes = est.usage;
      }
      if (typeof est.quota === 'number') {
        quotaBytes = est.quota;
      }
    }
    if (self.navigator?.storage?.persisted) {
      persisted = await self.navigator.storage.persisted();
    }
  } catch {
    // Fallback to direct file size tally.
  }

  return {
    backend: detectedBackend,
    persisted,
    usageBytes,
    quotaBytes,
    savedCount: knownCount ?? patchSizes.count,
  };
}

const workerScope = self as unknown as DedicatedWorkerGlobalScope;

workerScope.onmessage = async (event: MessageEvent<OpfsRpcRequest>) => {
  const msg = event.data;
  if (!msg || typeof msg.id !== 'number') return;

  try {
    let result: unknown;
    let transfer: Transferable[] = [];

    switch (msg.type) {
      case 'list':
        result = await listPatches();
        break;
      case 'get':
        result = await readPatchById(msg.patchId);
        break;
      case 'save':
        result = await savePatch(msg.patch);
        break;
      case 'delete':
        await deletePatch(msg.patchId);
        result = null;
        break;
      case 'saveFoley':
        await saveFoley(msg.patchId, msg.pcmBuffer, msg.sampleRate);
        result = null;
        break;
      case 'loadFoley': {
        const foley = await loadFoley(msg.patchId);
        result = foley;
        if (foley) {
          transfer = [foley.pcmBuffer];
        }
        break;
      }
      case 'stats':
        result = await computeStats();
        break;
      default:
        throw new Error('Unknown OPFS RPC message type.');
    }

    const response: OpfsRpcResponse = { id: msg.id, ok: true, result };
    workerScope.postMessage(response, transfer);
  } catch (err) {
    const response: OpfsRpcResponse = {
      id: msg.id,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
    workerScope.postMessage(response);
  }
};
