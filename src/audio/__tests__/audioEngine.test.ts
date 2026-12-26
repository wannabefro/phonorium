import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MATERIAL_ID_MAP } from '../../types/phonorium.ts';
import { synthesizeDemoFoley } from '../foleyRecorder.ts';
import { MidiInputManager, midiNoteToEvent } from '../midiInput.ts';

interface DspExports {
  memory: WebAssembly.Memory;
  dsp_init(sr: number): void;
  dsp_trigger(mat: number, pitch: number, vel: number, pan: number): void;
  dsp_bow(energy: number, pitch: number, pan: number): void;
  dsp_set_tape(
    wow: number,
    flutter: number,
    sat: number,
    fb: number,
    mix: number,
    speed: number,
    playing: number,
  ): void;
  dsp_get_foley_ptr(): number;
  dsp_commit_foley(len: number): void;
  dsp_get_output_ptr(): number;
  dsp_process(frames: number): void;
  dsp_get_meter_l(): number;
  dsp_get_meter_r(): number;
  dsp_get_active_voices(): number;
}

const WASM_PATH = resolve(process.cwd(), 'public/audio/phonorium_dsp.wasm');
const SAMPLE_RATE = 48_000;
const BLOCK = 128;

async function instantiateDsp(): Promise<{ exports: DspExports; byteLength: number }> {
  const bytes = readFileSync(WASM_PATH);
  const compiled = await WebAssembly.compile(bytes);
  expect(WebAssembly.Module.imports(compiled)).toHaveLength(0);
  const instance = await WebAssembly.instantiate(compiled, {});
  return {
    exports: instance.exports as unknown as DspExports,
    byteLength: bytes.byteLength,
  };
}

function processBlocks(dsp: DspExports, blocks: number): { rmsL: number; rmsR: number; finite: boolean } {
  const outPtr = dsp.dsp_get_output_ptr();
  let sumL = 0;
  let sumR = 0;
  let samples = 0;
  let finite = true;
  for (let b = 0; b < blocks; b += 1) {
    dsp.dsp_process(BLOCK);
    const view = new Float32Array(dsp.memory.buffer, outPtr, BLOCK * 2);
    for (let i = 0; i < BLOCK; i += 1) {
      const l = view[i * 2];
      const r = view[i * 2 + 1];
      if (!Number.isFinite(l) || !Number.isFinite(r)) {
        finite = false;
      }
      sumL += l * l;
      sumR += r * r;
      samples += 1;
    }
  }
  return {
    rmsL: Math.sqrt(sumL / samples),
    rmsR: Math.sqrt(sumR / samples),
    finite,
  };
}

describe('phonorium_dsp.wasm', () => {
  it('stays under 80 KB with zero imports and all required exports', async () => {
    const { exports: dsp, byteLength } = await instantiateDsp();
    expect(byteLength).toBeGreaterThan(1024);
    expect(byteLength).toBeLessThan(80 * 1024);

    const requiredExports: Array<keyof DspExports> = [
      'memory',
      'dsp_init',
      'dsp_trigger',
      'dsp_bow',
      'dsp_set_tape',
      'dsp_get_foley_ptr',
      'dsp_commit_foley',
      'dsp_get_output_ptr',
      'dsp_process',
      'dsp_get_meter_l',
      'dsp_get_meter_r',
      'dsp_get_active_voices',
    ];
    for (const key of requiredExports) {
      expect(dsp[key]).toBeDefined();
    }
  });

  it('produces non-zero finite stereo output for materials 0..4', async () => {
    const materials: Array<{ id: number; name: string; pitch: number }> = [
      { id: MATERIAL_ID_MAP.porcelain, name: 'porcelain', pitch: 587.33 },
      { id: MATERIAL_ID_MAP.glass, name: 'glass', pitch: 880.0 },
      { id: MATERIAL_ID_MAP.wood, name: 'wood', pitch: 293.66 },
      { id: MATERIAL_ID_MAP.brass, name: 'brass', pitch: 440.0 },
      { id: MATERIAL_ID_MAP.raindrop, name: 'raindrop', pitch: 740.0 },
    ];

    for (const mat of materials) {
      const { exports: dsp } = await instantiateDsp();
      dsp.dsp_init(SAMPLE_RATE);
      dsp.dsp_trigger(mat.id, mat.pitch, 0.85, 0.15);
      const res = processBlocks(dsp, 16);
      expect(res.finite, `${mat.name} output must be finite`).toBe(true);
      expect(res.rmsL, `${mat.name} left RMS`).toBeGreaterThan(0.005);
      expect(res.rmsR, `${mat.name} right RMS`).toBeGreaterThan(0.005);
      expect(dsp.dsp_get_meter_l()).toBeGreaterThan(0);
      expect(dsp.dsp_get_meter_r()).toBeGreaterThan(0);
      expect(dsp.dsp_get_active_voices()).toBeGreaterThanOrEqual(1);
    }
  });

  it('generates sustained singing-brass resonance via dsp_bow', async () => {
    const { exports: dsp } = await instantiateDsp();
    dsp.dsp_init(SAMPLE_RATE);
    for (let i = 0; i < 40; i += 1) {
      dsp.dsp_bow(0.9, 523.25, -0.25);
      dsp.dsp_process(BLOCK);
    }
    const res = processBlocks(dsp, 20);
    expect(res.finite).toBe(true);
    expect(res.rmsL).toBeGreaterThan(0.01);
    expect(res.rmsR).toBeGreaterThan(0.005);
    expect(dsp.dsp_get_active_voices()).toBeGreaterThanOrEqual(1);
  });

  it('retains tape-loop echo tail energy when feedback is enabled', async () => {
    const { exports: dry } = await instantiateDsp();
    dry.dsp_init(SAMPLE_RATE);
    dry.dsp_set_tape(0.15, 0.1, 0.2, 0.0, 0.0, 1.0, 1);
    dry.dsp_trigger(MATERIAL_ID_MAP.raindrop, 660, 0.9, 0.0);
    // Advance ~0.48s so dry raindrop bubble decays completely
    processBlocks(dry, 180);
    const dryTail = processBlocks(dry, 60);

    const { exports: wet } = await instantiateDsp();
    wet.dsp_init(SAMPLE_RATE);
    wet.dsp_set_tape(0.15, 0.1, 0.2, 0.82, 0.85, 1.0, 1);
    wet.dsp_trigger(MATERIAL_ID_MAP.raindrop, 660, 0.9, 0.0);
    // Advance ~0.48s to reach the first micro-cassette loop repeat window
    processBlocks(wet, 180);
    const wetTail = processBlocks(wet, 60);

    expect(wetTail.finite).toBe(true);
    expect(wetTail.rmsL).toBeGreaterThan(dryTail.rmsL * 5 + 0.005);
    expect(wetTail.rmsR).toBeGreaterThan(dryTail.rmsR * 5 + 0.003);
  });

  it('plays back committed foley PCM on material 5 (foley)', async () => {
    const { exports: dsp } = await instantiateDsp();
    dsp.dsp_init(SAMPLE_RATE);

    const foley = synthesizeDemoFoley('mug-tap', SAMPLE_RATE);
    const ptr = dsp.dsp_get_foley_ptr();
    const view = new Float32Array(dsp.memory.buffer, ptr, foley.pcm.length);
    view.set(foley.pcm);
    dsp.dsp_commit_foley(foley.pcm.length);

    dsp.dsp_trigger(MATERIAL_ID_MAP.foley, 261.6256, 0.9, 0.1);
    const res = processBlocks(dsp, 24);
    expect(res.finite).toBe(true);
    expect(res.rmsL).toBeGreaterThan(0.01);
    expect(res.rmsR).toBeGreaterThan(0.01);
  });
});

describe('foleyRecorder & midiInput helpers', () => {
  it('synthesizes normalized demo foley presets with 32 peak bars', () => {
    for (const kind of ['mug-tap', 'paper-crinkle', 'whistle'] as const) {
      const sample = synthesizeDemoFoley(kind, 48_000);
      expect(sample.pcm.length).toBeGreaterThan(1000);
      expect(sample.pcm.length).toBeLessThanOrEqual(96_000);
      expect(sample.peaks).toHaveLength(32);
      let peak = 0;
      for (let i = 0; i < sample.pcm.length; i += 1) {
        const a = Math.abs(sample.pcm[i]);
        if (a > peak) peak = a;
      }
      expect(peak).toBeCloseTo(0.9, 2);
    }
  });

  it('maps MIDI note-on messages and safely no-ops without Web MIDI', async () => {
    const ev = midiNoteToEvent([0x90, 69, 100], 'brass');
    expect(ev).not.toBeNull();
    expect(ev?.pitchHz).toBeCloseTo(440, 2);
    expect(ev?.velocity).toBeCloseTo(100 / 127, 3);
    expect(ev?.material).toBe('brass');
    expect(midiNoteToEvent([0x90, 60, 0])).toBeNull();
    expect(midiNoteToEvent([0x80, 60, 64])).toBeNull();

    const midi = new MidiInputManager();
    const devices = await midi.connect(() => {});
    expect(Array.isArray(devices)).toBe(true);
    midi.dispose();
  });
});

describe('roomAcoustics & environment reverb impulses', () => {
  it('generates finite, non-zero stereo IRs for all 5 environments with echo-cistern decaying longer than hinoki-atelier', async () => {
    const { ENVIRONMENTS, getEnvironmentSpec } = await import('../../data/environments.ts');
    const { generateRoomImpulseSamples } = await import('../roomAcoustics.ts');

    const measureTailRms = (samples: Float32Array, startSec: number, endSec: number, sr: number) => {
      const start = Math.min(samples.length - 1, Math.floor(startSec * sr));
      const end = Math.min(samples.length, Math.floor(endSec * sr));
      if (end <= start) return 0;
      let sum = 0;
      for (let i = start; i < end; i += 1) {
        sum += samples[i] * samples[i];
      }
      return Math.sqrt(sum / (end - start));
    };

    const irByEnv = new Map<string, ReturnType<typeof generateRoomImpulseSamples>>();

    for (const env of ENVIRONMENTS) {
      const ir = generateRoomImpulseSamples(env, SAMPLE_RATE);
      irByEnv.set(env.id, ir);

      expect(ir.left.length).toBeGreaterThan(1000);
      expect(ir.right.length).toBe(ir.left.length);
      expect(ir.durationSec).toBeGreaterThan(0.4);

      let sumL = 0;
      let sumR = 0;
      let diffEnergy = 0;
      let allFinite = true;
      for (let i = 0; i < ir.left.length; i += 1) {
        const l = ir.left[i];
        const r = ir.right[i];
        if (!Number.isFinite(l) || !Number.isFinite(r)) {
          allFinite = false;
        }
        sumL += l * l;
        sumR += r * r;
        const d = l - r;
        diffEnergy += d * d;
      }
      expect(allFinite, `${env.id} IR samples must be finite`).toBe(true);

      const rmsL = Math.sqrt(sumL / ir.left.length);
      const rmsR = Math.sqrt(sumR / ir.right.length);
      expect(rmsL, `${env.id} left IR RMS`).toBeGreaterThan(0.005);
      expect(rmsR, `${env.id} right IR RMS`).toBeGreaterThan(0.005);
      expect(diffEnergy, `${env.id} stereo decorrelation`).toBeGreaterThan(0.01);
    }

    const atelier = irByEnv.get(getEnvironmentSpec('hinoki-atelier').id)!;
    const cistern = irByEnv.get(getEnvironmentSpec('echo-cistern').id)!;
    expect(cistern.durationSec).toBeGreaterThan(atelier.durationSec * 2);

    const atelierLateRms = measureTailRms(atelier.left, 0.45, 0.7, SAMPLE_RATE);
    const cisternLateRms = measureTailRms(cistern.left, 0.45, 1.5, SAMPLE_RATE);
    expect(cisternLateRms).toBeGreaterThan(atelierLateRms * 3);
  });

  it('keeps AudioEngine environment switching and brushSurface safe before unlock()', async () => {
    const { AudioEngine } = await import('../audioEngine.ts');
    const engine = new AudioEngine();
    expect(engine.getEnvironment()).toBe('hinoki-atelier');
    engine.setEnvironment('echo-cistern');
    expect(engine.getEnvironment()).toBe('echo-cistern');

    const zones = ['table', 'water', 'bowl', 'prism', 'kalimba', 'tape-scrub'] as const;
    for (const zone of zones) {
      expect(() =>
        engine.brushSurface({
          zone,
          environment: 'echo-cistern',
          speed: 0.65,
          x: 0.4,
          z: -0.2,
          pitchHz: 523.25,
        }),
      ).not.toThrow();
    }
    engine.dispose();
  });
});
