import { isValidEnvironmentId } from '../data/environments.ts';
import type { AcousticMaterial, DioramaPatch, DroppedTokenSpec, TapeParams } from '../types/phonorium.ts';

const VALID_MATERIALS = new Set<AcousticMaterial>([
  'porcelain',
  'glass',
  'wood',
  'brass',
  'raindrop',
  'foley',
]);

const MAX_HASH_TOKENS = 48;
const MAX_ENCODED_CHARS = 65_536;
const MAX_DECOMPRESSED_BYTES = 262_144;
const COMPRESSED_PREFIX = 'v1.';
const UNCOMPRESSED_PREFIX = 'u1.';

function round(value: number, decimals: number): number {
  if (!Number.isFinite(value)) return 0;
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

function sanitizeString(value: unknown, maxLen: number, fallback = ''): string {
  if (typeof value !== 'string') return fallback;
  return value.slice(0, maxLen);
}

function sanitizeHexColor(value: unknown, fallback = '#b8924a'): string {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim();
  return /^#[0-9a-fA-F]{6}$/.test(trimmed) ? trimmed.toLowerCase() : fallback;
}

function compactPatch(patch: DioramaPatch): DioramaPatch {
  const tokens: DroppedTokenSpec[] = patch.tokens.slice(-MAX_HASH_TOKENS).map((t) => {
    const token: DroppedTokenSpec = {
      id: sanitizeString(t.id, 64, 'tok'),
      material: VALID_MATERIALS.has(t.material) ? t.material : 'glass',
      x: round(clamp(t.x, -6, 6), 3),
      z: round(clamp(t.z, -4, 4), 3),
      pitchHz: round(clamp(t.pitchHz, 55, 4186), 2),
      velocity: round(clamp(t.velocity, 0, 1), 3),
      createdAt: Math.round(Number.isFinite(t.createdAt) ? t.createdAt : Date.now()),
    };
    if (typeof t.foleyId === 'string' && t.foleyId.length > 0) {
      token.foleyId = t.foleyId.slice(0, 64);
    }
    if (typeof t.peerId === 'string' && t.peerId.length > 0) {
      token.peerId = t.peerId.slice(0, 64);
    }
    return token;
  });

  const tape: TapeParams = {
    wow: round(clamp(patch.tape.wow, 0, 1), 3),
    flutter: round(clamp(patch.tape.flutter, 0, 1), 3),
    saturation: round(clamp(patch.tape.saturation, 0, 1), 3),
    feedback: round(clamp(patch.tape.feedback, 0, 0.98), 3),
    mix: round(clamp(patch.tape.mix, 0, 1), 3),
    speed: round(clamp(patch.tape.speed, 0.25, 2.0), 3),
    playing: Boolean(patch.tape.playing),
    looping: Boolean(patch.tape.looping),
    ambientRain: Boolean(patch.tape.ambientRain),
  };

  const out: DioramaPatch = {
    version: 1,
    id: sanitizeString(patch.id, 64, 'untitled'),
    title: sanitizeString(patch.title, 80, 'Untitled Study'),
    subtitle: sanitizeString(patch.subtitle, 120, ''),
    notes: sanitizeString(patch.notes, 2000, ''),
    shellColor: sanitizeHexColor(patch.shellColor),
    activeMaterial: VALID_MATERIALS.has(patch.activeMaterial) ? patch.activeMaterial : 'glass',
    tape,
    tokens,
    updatedAt: Math.round(Number.isFinite(patch.updatedAt) ? patch.updatedAt : Date.now()),
  };

  if (isValidEnvironmentId(patch.environment)) {
    out.environment = patch.environment;
  }
  if (patch.hasFoleyBuffer) {
    out.hasFoleyBuffer = true;
  }
  if (typeof patch.foleyTranscript === 'string' && patch.foleyTranscript.length > 0) {
    out.foleyTranscript = patch.foleyTranscript.slice(0, 240);
  }
  return out;
}

export function validatePatch(raw: unknown): DioramaPatch | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (obj.version !== 1) return null;
  if (typeof obj.id !== 'string' || obj.id.trim().length === 0) return null;
  if (typeof obj.title !== 'string') return null;
  if (!obj.tape || typeof obj.tape !== 'object') return null;
  if (!Array.isArray(obj.tokens)) return null;

  const tapeRaw = obj.tape as Record<string, unknown>;
  const numericTapeKeys = ['wow', 'flutter', 'saturation', 'feedback', 'mix', 'speed'] as const;
  for (const key of numericTapeKeys) {
    if (typeof tapeRaw[key] !== 'number' || !Number.isFinite(tapeRaw[key])) {
      return null;
    }
  }

  const tokens: DroppedTokenSpec[] = [];
  for (const item of obj.tokens.slice(-MAX_HASH_TOKENS)) {
    if (!item || typeof item !== 'object') continue;
    const t = item as Record<string, unknown>;
    if (typeof t.id !== 'string' || typeof t.material !== 'string') continue;
    if (!VALID_MATERIALS.has(t.material as AcousticMaterial)) continue;
    if (
      typeof t.x !== 'number' ||
      typeof t.z !== 'number' ||
      typeof t.pitchHz !== 'number' ||
      typeof t.velocity !== 'number'
    ) {
      continue;
    }
    const spec: DroppedTokenSpec = {
      id: sanitizeString(t.id, 64, 'tok'),
      material: t.material as AcousticMaterial,
      x: clamp(t.x, -6, 6),
      z: clamp(t.z, -4, 4),
      pitchHz: clamp(t.pitchHz, 55, 4186),
      velocity: clamp(t.velocity, 0, 1),
      createdAt:
        typeof t.createdAt === 'number' && Number.isFinite(t.createdAt)
          ? Math.round(t.createdAt)
          : Date.now(),
    };
    if (typeof t.foleyId === 'string' && t.foleyId.length > 0) {
      spec.foleyId = t.foleyId.slice(0, 64);
    }
    if (typeof t.peerId === 'string' && t.peerId.length > 0) {
      spec.peerId = t.peerId.slice(0, 64);
    }
    tokens.push(spec);
  }

  const patch: DioramaPatch = {
    version: 1,
    id: sanitizeString(obj.id.trim(), 64),
    title: sanitizeString(obj.title, 80, 'Untitled Study'),
    subtitle: sanitizeString(obj.subtitle, 120, ''),
    notes: sanitizeString(obj.notes, 2000, ''),
    shellColor: sanitizeHexColor(obj.shellColor),
    activeMaterial:
      typeof obj.activeMaterial === 'string' && VALID_MATERIALS.has(obj.activeMaterial as AcousticMaterial)
        ? (obj.activeMaterial as AcousticMaterial)
        : 'glass',
    tape: {
      wow: clamp(tapeRaw.wow as number, 0, 1),
      flutter: clamp(tapeRaw.flutter as number, 0, 1),
      saturation: clamp(tapeRaw.saturation as number, 0, 1),
      feedback: clamp(tapeRaw.feedback as number, 0, 0.98),
      mix: clamp(tapeRaw.mix as number, 0, 1),
      speed: clamp(tapeRaw.speed as number, 0.25, 2.0),
      playing: typeof tapeRaw.playing === 'boolean' ? tapeRaw.playing : true,
      looping: typeof tapeRaw.looping === 'boolean' ? tapeRaw.looping : true,
      ambientRain: typeof tapeRaw.ambientRain === 'boolean' ? tapeRaw.ambientRain : false,
    },
    tokens,
    updatedAt:
      typeof obj.updatedAt === 'number' && Number.isFinite(obj.updatedAt)
        ? Math.round(obj.updatedAt)
        : Date.now(),
  };

  if (isValidEnvironmentId(obj.environment)) {
    patch.environment = obj.environment;
  }
  if (obj.hasFoleyBuffer === true) {
    patch.hasFoleyBuffer = true;
  }
  if (typeof obj.foleyTranscript === 'string' && obj.foleyTranscript.length > 0) {
    patch.foleyTranscript = obj.foleyTranscript.slice(0, 240);
  }
  return patch;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  const CHUNK_SIZE = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += CHUNK_SIZE) {
    const chunk = bytes.subarray(i, i + CHUNK_SIZE);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlToBytes(b64url: string): Uint8Array<ArrayBuffer> | null {
  if (!b64url || !/^[A-Za-z0-9\-_]+$/.test(b64url)) return null;
  const padded = b64url.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (padded.length % 4)) % 4;
  const base64 = padded + '='.repeat(padLen);
  try {
    const binary = atob(base64);
    const buffer = new ArrayBuffer(binary.length);
    const bytes = new Uint8Array(buffer);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

function concatChunks(chunks: Uint8Array[], totalLength: number): Uint8Array<ArrayBuffer> {
  const buffer = new ArrayBuffer(totalLength);
  const out = new Uint8Array(buffer);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

async function pipeThroughTransform(
  input: Uint8Array<ArrayBuffer>,
  transform: GenericTransformStream,
  maxBytes: number,
): Promise<Uint8Array<ArrayBuffer>> {
  const writer = transform.writable.getWriter();
  const reader = transform.readable.getReader();

  const writePromise = (async () => {
    try {
      await writer.write(input);
      await writer.close();
    } catch {
      // Reader side will surface stream corruption or size limit error.
    }
  })();

  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel('Payload exceeds size limit');
        throw new Error('Decompressed payload exceeds safety limit.');
      }
      chunks.push(value);
    }
  } finally {
    await writePromise;
  }

  return concatChunks(chunks, total);
}

function extractEncodedPayload(hashOrEncoded: string): string {
  let value = hashOrEncoded.trim();
  if (value.startsWith('#')) value = value.slice(1);
  if (value.startsWith('patch=')) value = value.slice('patch='.length);
  return value.trim();
}

export async function encodePatchToHash(patch: DioramaPatch): Promise<string> {
  const compacted = compactPatch(patch);
  const json = JSON.stringify(compacted);
  const encoder = new TextEncoder();
  const utf8 = encoder.encode(json) as Uint8Array<ArrayBuffer>;

  if (typeof CompressionStream === 'function') {
    try {
      const compressed = await pipeThroughTransform(
        utf8,
        new CompressionStream('deflate-raw'),
        MAX_DECOMPRESSED_BYTES,
      );
      return COMPRESSED_PREFIX + bytesToBase64Url(compressed);
    } catch {
      // Fall through to uncompressed encoding if deflate-raw fails in this runtime.
    }
  }

  return UNCOMPRESSED_PREFIX + bytesToBase64Url(utf8);
}

export async function decodePatchFromHash(hashOrEncoded: string): Promise<DioramaPatch | null> {
  if (typeof hashOrEncoded !== 'string') return null;
  const payload = extractEncodedPayload(hashOrEncoded);
  if (payload.length === 0 || payload.length > MAX_ENCODED_CHARS) return null;

  let utf8: Uint8Array<ArrayBuffer> | null = null;

  if (payload.startsWith(COMPRESSED_PREFIX)) {
    if (typeof DecompressionStream !== 'function') return null;
    const rawBytes = base64UrlToBytes(payload.slice(COMPRESSED_PREFIX.length));
    if (!rawBytes || rawBytes.byteLength === 0) return null;
    try {
      utf8 = await pipeThroughTransform(
        rawBytes,
        new DecompressionStream('deflate-raw'),
        MAX_DECOMPRESSED_BYTES,
      );
    } catch {
      return null;
    }
  } else if (payload.startsWith(UNCOMPRESSED_PREFIX)) {
    utf8 = base64UrlToBytes(payload.slice(UNCOMPRESSED_PREFIX.length));
    if (!utf8 || utf8.byteLength === 0 || utf8.byteLength > MAX_DECOMPRESSED_BYTES) return null;
  } else {
    return null;
  }

  try {
    const json = new TextDecoder('utf-8', { fatal: true }).decode(utf8);
    const parsed: unknown = JSON.parse(json);
    return validatePatch(parsed);
  } catch {
    return null;
  }
}
