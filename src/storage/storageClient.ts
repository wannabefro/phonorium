import type { DioramaPatch, StorageStats } from '../types/phonorium.ts';
import { validatePatch } from './patchCodec.ts';

export interface FoleyRecord {
  pcm: Float32Array;
  sampleRate: number;
}

export interface ImportedPatchResult {
  patch: DioramaPatch;
  foley?: FoleyRecord;
}

interface PendingRpc {
  resolve: (value: unknown) => void;
  reject: (reason: unknown) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface StoredFoleyRow {
  id: string;
  sampleRate: number;
  pcmBuffer: ArrayBuffer;
}

interface PhonoriumFileEnvelope {
  format: 'phonorium-patch';
  version: 1;
  patch: DioramaPatch;
  foley?: {
    sampleRate: number;
    encoding: 'f32-base64';
    data: string;
  };
}

const IDB_NAME = 'phonorium-db';
const IDB_VERSION = 1;
const STORE_PATCHES = 'patches';
const STORE_FOLEY = 'foley';
const RPC_TIMEOUT_MS = 8000;

let worker: Worker | null = null;
let workerFailed = false;
let rpcIdCounter = 1;
const pendingRpcs = new Map<number, PendingRpc>();

let idbPromise: Promise<IDBDatabase> | null = null;
let idbFailed = false;
let persistenceRequested = false;

const memPatches = new Map<string, DioramaPatch>();
const memFoley = new Map<string, FoleyRecord>();

function clonePatch(patch: DioramaPatch): DioramaPatch {
  return {
    ...patch,
    tape: { ...patch.tape },
    tokens: patch.tokens.map((t) => ({ ...t })),
  };
}

function getWorker(): Worker | null {
  if (workerFailed) return null;
  if (typeof Worker !== 'function' || typeof navigator === 'undefined' || !navigator.storage?.getDirectory) {
    workerFailed = true;
    return null;
  }
  if (!worker) {
    try {
      worker = new Worker(new URL('./opfsWorker.ts', import.meta.url), { type: 'module' });
      worker.onmessage = (event: MessageEvent<{ id: number; ok: boolean; result?: unknown; error?: string }>) => {
        const msg = event.data;
        if (!msg || typeof msg.id !== 'number') return;
        const entry = pendingRpcs.get(msg.id);
        if (!entry) return;
        clearTimeout(entry.timer);
        pendingRpcs.delete(msg.id);
        if (msg.ok) {
          entry.resolve(msg.result);
        } else {
          entry.reject(new Error(msg.error ?? 'OPFS worker error.'));
        }
      };
      worker.onerror = () => {
        workerFailed = true;
        for (const [id, entry] of pendingRpcs.entries()) {
          clearTimeout(entry.timer);
          entry.reject(new Error('OPFS worker crashed or failed to load.'));
          pendingRpcs.delete(id);
        }
        worker?.terminate();
        worker = null;
      };
    } catch {
      workerFailed = true;
      return null;
    }
  }
  return worker;
}

function callWorker<T>(message: Record<string, unknown>, transfer: Transferable[] = []): Promise<T> {
  const w = getWorker();
  if (!w) return Promise.reject(new Error('OPFS worker unavailable.'));
  const id = rpcIdCounter++;

  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingRpcs.delete(id);
      reject(new Error('OPFS worker RPC timed out.'));
    }, RPC_TIMEOUT_MS);

    pendingRpcs.set(id, {
      resolve: resolve as (v: unknown) => void,
      reject,
      timer,
    });

    try {
      w.postMessage({ ...message, id }, transfer);
    } catch (err) {
      clearTimeout(timer);
      pendingRpcs.delete(id);
      reject(err);
    }
  });
}

function openIdb(): Promise<IDBDatabase> | null {
  if (idbFailed || typeof indexedDB === 'undefined') {
    idbFailed = true;
    return null;
  }
  if (!idbPromise) {
    idbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(IDB_NAME, IDB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_PATCHES)) {
          db.createObjectStore(STORE_PATCHES, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(STORE_FOLEY)) {
          db.createObjectStore(STORE_FOLEY, { keyPath: 'id' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => {
        idbFailed = true;
        idbPromise = null;
        reject(req.error ?? new Error('IndexedDB open failed.'));
      };
    });
  }
  return idbPromise;
}

function idbRequest<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed.'));
  });
}

async function estimateBrowserStorage(): Promise<{ usageBytes: number; quotaBytes: number; persisted: boolean }> {
  let usageBytes = 0;
  let quotaBytes = 0;
  let persisted = false;
  if (typeof navigator !== 'undefined' && navigator.storage) {
    try {
      const est = await navigator.storage.estimate?.();
      if (est) {
        usageBytes = est.usage ?? 0;
        quotaBytes = est.quota ?? 0;
      }
      persisted = (await navigator.storage.persisted?.()) ?? false;
    } catch {
      // Ignore estimation errors.
    }
  }
  return { usageBytes, quotaBytes, persisted };
}

export async function requestPersistence(): Promise<boolean> {
  persistenceRequested = true;
  if (typeof navigator === 'undefined' || !navigator.storage?.persist) {
    return false;
  }
  try {
    return await navigator.storage.persist();
  } catch {
    return false;
  }
}

export async function listPatches(): Promise<DioramaPatch[]> {
  try {
    const patches = await callWorker<DioramaPatch[]>({ type: 'list' });
    return patches.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  } catch {
    workerFailed = true;
  }

  const dbPromise = openIdb();
  if (dbPromise) {
    try {
      const db = await dbPromise;
      const tx = db.transaction(STORE_PATCHES, 'readonly');
      const all = await idbRequest<DioramaPatch[]>(tx.objectStore(STORE_PATCHES).getAll());
      return all.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    } catch {
      idbFailed = true;
    }
  }

  return Array.from(memPatches.values())
    .map(clonePatch)
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
}

export async function getPatch(id: string): Promise<DioramaPatch | null> {
  try {
    return await callWorker<DioramaPatch | null>({ type: 'get', patchId: id });
  } catch {
    workerFailed = true;
  }

  const dbPromise = openIdb();
  if (dbPromise) {
    try {
      const db = await dbPromise;
      const tx = db.transaction(STORE_PATCHES, 'readonly');
      const row = await idbRequest<DioramaPatch | undefined>(tx.objectStore(STORE_PATCHES).get(id));
      return row ?? null;
    } catch {
      idbFailed = true;
    }
  }

  const mem = memPatches.get(id);
  return mem ? clonePatch(mem) : null;
}

export async function savePatch(patch: DioramaPatch): Promise<StorageStats> {
  if (!persistenceRequested) {
    void requestPersistence();
  }

  const toSave = clonePatch({ ...patch, updatedAt: Date.now() });

  try {
    return await callWorker<StorageStats>({ type: 'save', patch: toSave });
  } catch {
    workerFailed = true;
  }

  const dbPromise = openIdb();
  if (dbPromise) {
    try {
      const db = await dbPromise;
      const tx = db.transaction(STORE_PATCHES, 'readwrite');
      await idbRequest(tx.objectStore(STORE_PATCHES).put(toSave));
      const countTx = db.transaction(STORE_PATCHES, 'readonly');
      const savedCount = await idbRequest<number>(countTx.objectStore(STORE_PATCHES).count());
      const est = await estimateBrowserStorage();
      return { backend: 'indexeddb', savedCount, ...est };
    } catch {
      idbFailed = true;
    }
  }

  memPatches.set(toSave.id, toSave);
  return {
    backend: 'memory',
    persisted: false,
    usageBytes: JSON.stringify(Array.from(memPatches.values())).length,
    quotaBytes: 0,
    savedCount: memPatches.size,
  };
}

export async function deletePatch(id: string): Promise<void> {
  try {
    await callWorker<null>({ type: 'delete', patchId: id });
    return;
  } catch {
    workerFailed = true;
  }

  const dbPromise = openIdb();
  if (dbPromise) {
    try {
      const db = await dbPromise;
      const tx = db.transaction([STORE_PATCHES, STORE_FOLEY], 'readwrite');
      await Promise.all([
        idbRequest(tx.objectStore(STORE_PATCHES).delete(id)),
        idbRequest(tx.objectStore(STORE_FOLEY).delete(id)),
      ]);
      return;
    } catch {
      idbFailed = true;
    }
  }

  memPatches.delete(id);
  memFoley.delete(id);
}

export async function saveFoley(id: string, pcm: Float32Array, sampleRate: number): Promise<void> {
  const copy = new Float32Array(pcm.length);
  copy.set(pcm);

  try {
    await callWorker<null>(
      { type: 'saveFoley', patchId: id, pcmBuffer: copy.buffer, sampleRate },
      [copy.buffer],
    );
    return;
  } catch {
    workerFailed = true;
  }

  const dbCopy = new Float32Array(pcm.length);
  dbCopy.set(pcm);
  const dbPromise = openIdb();
  if (dbPromise) {
    try {
      const db = await dbPromise;
      const tx = db.transaction(STORE_FOLEY, 'readwrite');
      const row: StoredFoleyRow = { id, sampleRate, pcmBuffer: dbCopy.buffer };
      await idbRequest(tx.objectStore(STORE_FOLEY).put(row));
      return;
    } catch {
      idbFailed = true;
    }
  }

  memFoley.set(id, { pcm: dbCopy, sampleRate });
}

export async function loadFoley(id: string): Promise<FoleyRecord | null> {
  try {
    const res = await callWorker<{ pcmBuffer: ArrayBuffer; sampleRate: number } | null>({
      type: 'loadFoley',
      patchId: id,
    });
    if (!res) return null;
    return { pcm: new Float32Array(res.pcmBuffer), sampleRate: res.sampleRate };
  } catch {
    workerFailed = true;
  }

  const dbPromise = openIdb();
  if (dbPromise) {
    try {
      const db = await dbPromise;
      const tx = db.transaction(STORE_FOLEY, 'readonly');
      const row = await idbRequest<StoredFoleyRow | undefined>(tx.objectStore(STORE_FOLEY).get(id));
      if (!row) return null;
      return { pcm: new Float32Array(row.pcmBuffer), sampleRate: row.sampleRate };
    } catch {
      idbFailed = true;
    }
  }

  const mem = memFoley.get(id);
  return mem ? { pcm: mem.pcm.slice(), sampleRate: mem.sampleRate } : null;
}

export async function getStats(): Promise<StorageStats> {
  try {
    return await callWorker<StorageStats>({ type: 'stats' });
  } catch {
    workerFailed = true;
  }

  const dbPromise = openIdb();
  if (dbPromise) {
    try {
      const db = await dbPromise;
      const tx = db.transaction(STORE_PATCHES, 'readonly');
      const savedCount = await idbRequest<number>(tx.objectStore(STORE_PATCHES).count());
      const est = await estimateBrowserStorage();
      return { backend: 'indexeddb', savedCount, ...est };
    } catch {
      idbFailed = true;
    }
  }

  let memBytes = JSON.stringify(Array.from(memPatches.values())).length;
  for (const row of memFoley.values()) {
    memBytes += row.pcm.byteLength;
  }
  return {
    backend: 'memory',
    persisted: false,
    usageBytes: memBytes,
    quotaBytes: 0,
    savedCount: memPatches.size,
  };
}

function float32ToBase64(pcm: Float32Array): string {
  const bytes = new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  const CHUNK_SIZE = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += CHUNK_SIZE) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK_SIZE));
  }
  return btoa(binary);
}

function base64ToFloat32(b64: string): Float32Array | null {
  try {
    const binary = atob(b64);
    if (binary.length === 0 || binary.length % 4 !== 0) return null;
    const buffer = new ArrayBuffer(binary.length);
    const bytes = new Uint8Array(buffer);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new Float32Array(buffer);
  } catch {
    return null;
  }
}

function slugify(title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return slug || 'phonorium-diorama';
}

export function exportPatchFile(
  patch: DioramaPatch,
  foleyPcm?: Float32Array | null,
  foleySampleRate = 48000,
): void {
  const envelope: PhonoriumFileEnvelope = {
    format: 'phonorium-patch',
    version: 1,
    patch: clonePatch(patch),
  };

  if (foleyPcm && foleyPcm.length > 0) {
    envelope.patch.hasFoleyBuffer = true;
    envelope.foley = {
      sampleRate: foleySampleRate,
      encoding: 'f32-base64',
      data: float32ToBase64(foleyPcm),
    };
  }

  const blob = new Blob([JSON.stringify(envelope, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `${slugify(patch.title)}.phonorium`;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

export async function importPatchFile(file: File): Promise<ImportedPatchResult> {
  const rawText = await file.text();
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new Error('Selected file is not valid .phonorium JSON.');
  }

  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Invalid .phonorium file structure.');
  }

  const obj = parsed as Record<string, unknown>;
  const candidate = obj.format === 'phonorium-patch' ? obj.patch : parsed;
  const patch = validatePatch(candidate);
  if (!patch) {
    throw new Error('File does not contain a valid Phonorium v1 diorama patch.');
  }

  let foley: FoleyRecord | undefined;
  if (obj.format === 'phonorium-patch' && obj.foley && typeof obj.foley === 'object') {
    const f = obj.foley as Record<string, unknown>;
    if (f.encoding === 'f32-base64' && typeof f.data === 'string') {
      const pcm = base64ToFloat32(f.data);
      const sampleRate =
        typeof f.sampleRate === 'number' && Number.isFinite(f.sampleRate) && f.sampleRate >= 8000
          ? f.sampleRate
          : 48000;
      if (pcm && pcm.length > 0 && pcm.length <= sampleRate * 4) {
        foley = { pcm, sampleRate };
        patch.hasFoleyBuffer = true;
      }
    }
  }

  return { patch, foley };
}
