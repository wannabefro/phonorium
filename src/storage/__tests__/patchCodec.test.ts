import { describe, expect, it } from 'vitest';
import { PRESETS } from '../../data/presets.ts';
import type { DioramaPatch } from '../../types/phonorium.ts';
import { decodePatchFromHash, encodePatchToHash } from '../patchCodec.ts';

describe('patchCodec', () => {
  it('encodes all curated presets with deflate-raw v1. prefix and round-trips cleanly', async () => {
    for (const preset of PRESETS) {
      const encoded = await encodePatchToHash(preset);
      expect(encoded.startsWith('v1.')).toBe(true);
      expect(encoded).toMatch(/^v1\.[A-Za-z0-9\-_]+$/);

      const rawJsonLength = JSON.stringify(preset).length;
      expect(encoded.length).toBeLessThan(rawJsonLength);

      const decoded = await decodePatchFromHash(encoded);
      expect(decoded).not.toBeNull();
      expect(decoded).toEqual(preset);

      const fromHash = await decodePatchFromHash(`#patch=${encoded}`);
      expect(fromHash).toEqual(preset);

      const fromQuery = await decodePatchFromHash(`patch=${encoded}`);
      expect(fromQuery).toEqual(preset);
    }
  });

  it('caps large token lists and keeps share links compact', async () => {
    const base = PRESETS[0];
    const largePatch: DioramaPatch = {
      ...base,
      id: 'many-tokens',
      tokens: Array.from({ length: 120 }, (_, i) => ({
        id: `tok-${i}`,
        material: 'glass',
        x: (i % 10) * 0.25 - 1.0,
        z: Math.floor(i / 10) * 0.1 - 0.5,
        pitchHz: 440 + (i % 7) * 55.125,
        velocity: 0.65,
        createdAt: 1735200000000 + i * 100,
      })),
    };

    const encoded = await encodePatchToHash(largePatch);
    expect(encoded.startsWith('v1.')).toBe(true);
    expect(encoded.length).toBeLessThan(2600);

    const decoded = await decodePatchFromHash(encoded);
    expect(decoded).not.toBeNull();
    expect(decoded?.tokens.length).toBe(48);
    expect(decoded?.tokens[0]?.id).toBe('tok-72');
    expect(decoded?.tokens[47]?.id).toBe('tok-119');
  });

  it('supports u1. uncompressed Base64url fallback payloads', async () => {
    const sample = PRESETS[1];
    const b64 = Buffer.from(JSON.stringify(sample), 'utf-8')
      .toString('base64')
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
    const decoded = await decodePatchFromHash(`u1.${b64}`);
    expect(decoded).toEqual(sample);
  });

  it('returns null safely for empty, unknown, or corrupt hashes', async () => {
    expect(await decodePatchFromHash('')).toBeNull();
    expect(await decodePatchFromHash('#patch=')).toBeNull();
    expect(await decodePatchFromHash('v2.abc')).toBeNull();
    expect(await decodePatchFromHash('v1.!!!not-base64!!!')).toBeNull();
    expect(await decodePatchFromHash('v1.AAAA')).toBeNull();
    expect(await decodePatchFromHash('u1.AAAA')).toBeNull();

    const invalidObj = Buffer.from(JSON.stringify({ version: 99, foo: 'bar' }), 'utf-8')
      .toString('base64')
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
    expect(await decodePatchFromHash(`u1.${invalidObj}`)).toBeNull();
  });

  it('falls back to u1. encoding when CompressionStream is unavailable', async () => {
    const original = globalThis.CompressionStream;
    try {
      // Simulate a constrained runtime lacking CompressionStream.
      (globalThis as Record<string, unknown>).CompressionStream = undefined;
      const encoded = await encodePatchToHash(PRESETS[2]);
      expect(encoded.startsWith('u1.')).toBe(true);
      const decoded = await decodePatchFromHash(encoded);
      expect(decoded).toEqual(PRESETS[2]);
    } finally {
      globalThis.CompressionStream = original;
    }
  });

  it('preserves valid environment IDs and handles omitted or unknown values safely', async () => {
    const cisternPatch: DioramaPatch = {
      ...PRESETS[0],
      id: 'env-roundtrip',
      environment: 'echo-cistern',
    };
    const encoded = await encodePatchToHash(cisternPatch);
    const decoded = await decodePatchFromHash(encoded);
    expect(decoded?.environment).toBe('echo-cistern');

    const { environment: _omitted, ...legacyPatch } = cisternPatch;
    const legacyEncoded = await encodePatchToHash(legacyPatch);
    const legacyDecoded = await decodePatchFromHash(legacyEncoded);
    expect(legacyDecoded).not.toBeNull();
    expect(legacyDecoded?.environment).toBeUndefined();

    const invalidEnv = { ...legacyPatch, environment: 'nonexistent-hall' } as unknown as DioramaPatch;
    const invalidEncoded = await encodePatchToHash(invalidEnv);
    const invalidDecoded = await decodePatchFromHash(invalidEncoded);
    expect(invalidDecoded).not.toBeNull();
    expect(invalidDecoded?.environment).toBeUndefined();
  });
});
