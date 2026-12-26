import type { CassetteTheme, DioramaPatch, MaterialCatalogEntry } from '../types/phonorium';
export {
  DEFAULT_ENVIRONMENT_ID,
  ENVIRONMENT_IDS,
  ENVIRONMENTS,
  getEnvironmentSpec,
  isValidEnvironmentId,
} from './environments.ts';

export const MATERIAL_CATALOG: MaterialCatalogEntry[] = [
  {
    id: 'glass',
    label: 'Glass Marble',
    shortLabel: 'Glass',
    ratioLabel: '1 : 2.32 : 4.25 : 6.63',
    basePitchHz: 659.25,
    swatchHex: '#7da6b8',
    accentHex: '#cde3ec',
    description: 'Crystalline inharmonic ring with quick elastic rebound.',
    hotkey: '1',
  },
  {
    id: 'porcelain',
    label: 'Porcelain Bead',
    shortLabel: 'Porcelain',
    ratioLabel: '1 : 2.76 : 5.40 : 8.93',
    basePitchHz: 523.25,
    swatchHex: '#e7e1d5',
    accentHex: '#b8a993',
    description: 'Crisp kiln-fired ceramic strike tuned to singing bowls.',
    hotkey: '2',
  },
  {
    id: 'wood',
    label: 'Hollow Wood',
    shortLabel: 'Wood',
    ratioLabel: '1 : 3.98 : 9.20',
    basePitchHz: 293.66,
    swatchHex: '#b88454',
    accentHex: '#7f5532',
    description: 'Warm hinoki and cedar marimba body with soft mallet knock.',
    hotkey: '3',
  },
  {
    id: 'brass',
    label: 'Brass Chime',
    shortLabel: 'Brass',
    ratioLabel: '1 : 2.00 : 2.76 : 4.07',
    basePitchHz: 440.0,
    swatchHex: '#b8924a',
    accentHex: '#e3c782',
    description: 'Long metallic bloom; drag across hanging chimes to bow.',
    hotkey: '4',
  },
  {
    id: 'raindrop',
    label: 'Rain Droplet',
    shortLabel: 'Rain',
    ratioLabel: 'Minnaert chirp',
    basePitchHz: 783.99,
    swatchHex: '#6c91a6',
    accentHex: '#b4d0df',
    description: 'Acoustic bubble resonance that excites water-basin ripples.',
    hotkey: '5',
  },
];

export const CASSETTE_SWATCHES: CassetteTheme[] = [
  { id: 'brass', name: 'Oxidized Brass', shellHex: '#b8924a', labelHex: '#f6efe0' },
  { id: 'celadon', name: 'Celadon Sage', shellHex: '#6f8a7a', labelHex: '#f4f2ea' },
  { id: 'vermilion', name: 'Hanko Vermilion', shellHex: '#b8563c', labelHex: '#faf2e8' },
  { id: 'cobalt', name: 'Cobalt Glaze', shellHex: '#35557a', labelHex: '#f1f3f5' },
  { id: 'sumi', name: 'Sumi Graphite', shellHex: '#2f2c27', labelHex: '#efe9dc' },
  { id: 'hinoki', name: 'Warm Hinoki', shellHex: '#c8a679', labelHex: '#faf6ee' },
];

export const PRESETS: DioramaPatch[] = [
  {
    version: 1,
    id: 'rain-on-brass',
    title: 'Rain on Brass',
    subtitle: 'Study 01 · Hinoki atelier & suspended chimes',
    notes: '00:00 Light drizzle into basin\n00:04 Bowed E4 brass overtone\n00:09 Slow tape wow drift',
    shellColor: '#b8924a',
    activeMaterial: 'glass',
    environment: 'hinoki-atelier',
    tape: {
      wow: 0.24,
      flutter: 0.14,
      saturation: 0.22,
      feedback: 0.42,
      mix: 0.45,
      speed: 1.0,
      playing: true,
      looping: true,
      ambientRain: true,
    },
    tokens: [
      { id: 'p1-t1', material: 'brass', x: -0.9, z: -0.5, pitchHz: 440, velocity: 0.68, createdAt: 1735200001000 },
      { id: 'p1-t2', material: 'glass', x: 0.85, z: 0.4, pitchHz: 659.25, velocity: 0.56, createdAt: 1735200002000 },
      { id: 'p1-t3', material: 'raindrop', x: 1.55, z: 0.15, pitchHz: 880, velocity: 0.5, createdAt: 1735200003000 },
      { id: 'p1-t4', material: 'porcelain', x: -2.1, z: 0.85, pitchHz: 523.25, velocity: 0.62, createdAt: 1735200004000 },
    ],
    updatedAt: 1735200004000,
  },
  {
    version: 1,
    id: 'kyoto-porcelain',
    title: 'Kyoto Porcelain Bowl',
    subtitle: 'Study 02 · Moss courtyard ceramic ring',
    notes: '00:00 Glazed bowl rim pulse\n00:05 Hirajoshi wet basalt rebound\n00:11 Lantern-lit rain tail',
    shellColor: '#6f8a7a',
    activeMaterial: 'porcelain',
    environment: 'kyoto-garden',
    tape: {
      wow: 0.12,
      flutter: 0.08,
      saturation: 0.14,
      feedback: 0.52,
      mix: 0.38,
      speed: 0.92,
      playing: true,
      looping: true,
      ambientRain: true,
    },
    tokens: [
      { id: 'p2-t1', material: 'porcelain', x: -2.3, z: 0.9, pitchHz: 329.63, velocity: 0.72, createdAt: 1735200011000 },
      { id: 'p2-t2', material: 'porcelain', x: -1.7, z: 0.3, pitchHz: 440, velocity: 0.58, createdAt: 1735200012000 },
      { id: 'p2-t3', material: 'glass', x: 0.25, z: -0.6, pitchHz: 587.33, velocity: 0.44, createdAt: 1735200013000 },
    ],
    updatedAt: 1735200013000,
  },
  {
    version: 1,
    id: 'cedar-rain-box',
    title: 'Moss & Hollow Cedar',
    subtitle: 'Study 03 · Wood knock & warm tape drift',
    notes: '00:00 Cedar resonance box tap\n00:03 Half-speed cassette loop\n00:08 Saturated oxide feedback',
    shellColor: '#b8563c',
    activeMaterial: 'wood',
    environment: 'hinoki-atelier',
    tape: {
      wow: 0.48,
      flutter: 0.28,
      saturation: 0.54,
      feedback: 0.58,
      mix: 0.62,
      speed: 0.78,
      playing: true,
      looping: true,
      ambientRain: true,
    },
    tokens: [
      { id: 'p3-t1', material: 'wood', x: -2.0, z: -0.95, pitchHz: 261.63, velocity: 0.8, createdAt: 1735200021000 },
      { id: 'p3-t2', material: 'wood', x: -1.1, z: 0.25, pitchHz: 329.63, velocity: 0.66, createdAt: 1735200022000 },
      { id: 'p3-t3', material: 'wood', x: 0.4, z: 0.75, pitchHz: 392.0, velocity: 0.6, createdAt: 1735200023000 },
      { id: 'p3-t4', material: 'raindrop', x: 1.3, z: -0.1, pitchHz: 783.99, velocity: 0.42, createdAt: 1735200024000 },
    ],
    updatedAt: 1735200024000,
  },
  {
    version: 1,
    id: 'glass-pendulum',
    title: 'Glass Pendulum Study',
    subtitle: 'Study 04 · Conservatory Lydian bell arpeggio',
    notes: '00:00 High glass bead scatter on walnut\n00:04 Escapement tick & prism shimmer\n00:10 Wide HRTF headphone orbit',
    shellColor: '#35557a',
    activeMaterial: 'glass',
    environment: 'clockmaker-conservatory',
    tape: {
      wow: 0.18,
      flutter: 0.22,
      saturation: 0.18,
      feedback: 0.64,
      mix: 0.55,
      speed: 1.12,
      playing: true,
      looping: true,
      ambientRain: false,
    },
    tokens: [
      { id: 'p4-t1', material: 'glass', x: -0.5, z: 0.1, pitchHz: 587.33, velocity: 0.7, createdAt: 1735200031000 },
      { id: 'p4-t2', material: 'glass', x: 0.6, z: -0.7, pitchHz: 739.99, velocity: 0.64, createdAt: 1735200032000 },
      { id: 'p4-t3', material: 'glass', x: 1.1, z: 0.65, pitchHz: 987.77, velocity: 0.52, createdAt: 1735200033000 },
      { id: 'p4-t4', material: 'brass', x: -1.4, z: -1.1, pitchHz: 493.88, velocity: 0.55, createdAt: 1735200034000 },
    ],
    updatedAt: 1735200034000,
  },
  {
    version: 1,
    id: 'cistern-oculus',
    title: 'Oculus in the Cistern',
    subtitle: 'Study 05 · Vaulted concrete & deep fifths',
    notes: '00:00 Single brass chime beneath the oculus\n00:06 3.1s cistern tail blooms in fifths\n00:14 Half-speed subterranean oxide echo',
    shellColor: '#2f2c27',
    activeMaterial: 'brass',
    environment: 'echo-cistern',
    tape: {
      wow: 0.28,
      flutter: 0.1,
      saturation: 0.26,
      feedback: 0.72,
      mix: 0.68,
      speed: 0.84,
      playing: true,
      looping: true,
      ambientRain: true,
    },
    tokens: [
      { id: 'p5-t1', material: 'brass', x: -1.2, z: -0.4, pitchHz: 261.63, velocity: 0.78, createdAt: 1735200041000 },
      { id: 'p5-t2', material: 'porcelain', x: 0.35, z: 0.65, pitchHz: 392.0, velocity: 0.64, createdAt: 1735200042000 },
      { id: 'p5-t3', material: 'raindrop', x: 1.45, z: -0.25, pitchHz: 587.33, velocity: 0.52, createdAt: 1735200043000 },
      { id: 'p5-t4', material: 'glass', x: -0.1, z: -0.95, pitchHz: 783.99, velocity: 0.48, createdAt: 1735200044000 },
    ],
    updatedAt: 1735200044000,
  },
  {
    version: 1,
    id: 'basalt-tidepool',
    title: 'Sea-Glass Tidepool',
    subtitle: 'Study 06 · Coastal basalt & golden-hour swell',
    notes: '00:00 Salt-spray raindrop into rockpool\n00:05 Coastal ninths across sea-glass beads\n00:12 Gentle tide wash under slow tape',
    shellColor: '#c8a679',
    activeMaterial: 'raindrop',
    environment: 'tidal-cove',
    tape: {
      wow: 0.34,
      flutter: 0.16,
      saturation: 0.2,
      feedback: 0.56,
      mix: 0.52,
      speed: 0.9,
      playing: true,
      looping: true,
      ambientRain: true,
    },
    tokens: [
      { id: 'p6-t1', material: 'raindrop', x: 1.25, z: 0.3, pitchHz: 523.25, velocity: 0.66, createdAt: 1735200051000 },
      { id: 'p6-t2', material: 'glass', x: -0.45, z: 0.55, pitchHz: 698.46, velocity: 0.58, createdAt: 1735200052000 },
      { id: 'p6-t3', material: 'porcelain', x: -1.85, z: -0.25, pitchHz: 349.23, velocity: 0.7, createdAt: 1735200053000 },
      { id: 'p6-t4', material: 'wood', x: 0.15, z: -0.85, pitchHz: 392.0, velocity: 0.54, createdAt: 1735200054000 },
    ],
    updatedAt: 1735200054000,
  },
];

export const PENTATONIC_SCALE_HZ = [
  261.63, // C4
  293.66, // D4
  329.63, // E4
  392.0,  // G4
  440.0,  // A4
  523.25, // C5
  587.33, // D5
  659.25, // E5
  783.99, // G5
  880.0,  // A5
  1046.5, // C6
];

export function clonePreset(preset: DioramaPatch): DioramaPatch {
  return {
    ...preset,
    tape: { ...preset.tape },
    tokens: preset.tokens.map((t) => ({ ...t })),
  };
}

export function getPresetById(id: string | null | undefined): DioramaPatch {
  if (!id) return clonePreset(PRESETS[0]);
  const found = PRESETS.find((p) => p.id === id);
  return clonePreset(found ?? PRESETS[0]);
}
