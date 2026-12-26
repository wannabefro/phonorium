import type { EnvironmentId, EnvironmentSpec } from '../types/phonorium.ts';

export const DEFAULT_ENVIRONMENT_ID: EnvironmentId = 'hinoki-atelier';

export const ENVIRONMENTS: readonly EnvironmentSpec[] = [
  {
    id: 'hinoki-atelier',
    name: 'Hinoki Foley Atelier',
    shortName: 'Atelier',
    tagline: 'Sunlit Japanese cypress workbench with intimate studio acoustics.',
    locationNote: 'Tokyo Loft · Afternoon Shoji Light',
    surfaceLabel: 'Warm Hinoki Cypress',
    acousticsLabel: '0.65 s · Dry Studio Room',
    reverbDecaySec: 0.65,
    reverbWet: 0.22,
    roomLowpassHz: 7800,
    ambientBed: 'atelier-air',
    scaleHz: [392.0, 440.0, 523.25, 587.33, 659.25],
    restitutionScale: 1.0,
    rollingFriction: 1.0,
    swatchHex: '#c8a679',
    accentHex: '#b8924a',
    defaultRain: true,
  },
  {
    id: 'kyoto-garden',
    name: 'Kyoto Moss & Rain Garden',
    shortName: 'Kyoto Garden',
    tagline: 'Wet Kurama basalt slab framed by moss mounds and stone lantern glow.',
    locationNote: 'Higashiyama Courtyard · Soft Drizzle',
    surfaceLabel: 'Wet Kurama Basalt',
    acousticsLabel: '1.35 s · Rain Courtyard',
    reverbDecaySec: 1.35,
    reverbWet: 0.34,
    roomLowpassHz: 6200,
    ambientBed: 'rain-courtyard',
    scaleHz: [329.63, 349.23, 440.0, 493.88, 587.33],
    restitutionScale: 0.92,
    rollingFriction: 1.15,
    swatchHex: '#556358',
    accentHex: '#7b9470',
    defaultRain: true,
  },
  {
    id: 'echo-cistern',
    name: 'Brutalist Echo Cistern',
    shortName: 'Echo Cistern',
    tagline: 'Subterranean board-formed concrete pier beneath a circular oculus.',
    locationNote: 'Underground Reservoir · Vaulted Reverb',
    surfaceLabel: 'Board-Formed Concrete',
    acousticsLabel: '3.10 s · Vaulted Cistern',
    reverbDecaySec: 3.1,
    reverbWet: 0.56,
    roomLowpassHz: 4600,
    ambientBed: 'cistern-drone',
    scaleHz: [261.63, 392.0, 440.0, 587.33, 783.99],
    restitutionScale: 1.04,
    rollingFriction: 0.95,
    swatchHex: '#6d7174',
    accentHex: '#c68b45',
    defaultRain: true,
  },
  {
    id: 'clockmaker-conservatory',
    name: "Clockmaker's Brass Conservatory",
    shortName: 'Conservatory',
    tagline: 'French-polished walnut desk, emerald baize & interlocking brass gears.',
    locationNote: 'Geneva Glasshouse · Quiet Evening',
    surfaceLabel: 'Burled Walnut & Baize',
    acousticsLabel: '1.10 s · Glasshouse Salon',
    reverbDecaySec: 1.1,
    reverbWet: 0.28,
    roomLowpassHz: 8600,
    ambientBed: 'clockwork-room',
    scaleHz: [392.0, 493.88, 554.37, 587.33, 739.99],
    restitutionScale: 0.96,
    rollingFriction: 1.25,
    swatchHex: '#5a3b26',
    accentHex: '#2e7a5b',
    defaultRain: false,
  },
  {
    id: 'tidal-cove',
    name: 'Tidal Basalt & Sea-Glass Cove',
    shortName: 'Tidal Cove',
    tagline: 'Salt-slicked volcanic basalt slab above a breathing coastal rockpool.',
    locationNote: 'North Atlantic Headland · Golden Hour',
    surfaceLabel: 'Wet Volcanic Basalt',
    acousticsLabel: '1.95 s · Coastal Alcove',
    reverbDecaySec: 1.95,
    reverbWet: 0.42,
    roomLowpassHz: 5400,
    ambientBed: 'tidal-wash',
    scaleHz: [349.23, 392.0, 523.25, 587.33, 698.46],
    restitutionScale: 0.88,
    rollingFriction: 1.08,
    swatchHex: '#3d4c56',
    accentHex: '#d49b62',
    defaultRain: true,
  },
] as const;

export const ENVIRONMENT_IDS: readonly EnvironmentId[] = ENVIRONMENTS.map((env) => env.id);

const ENVIRONMENT_MAP: ReadonlyMap<EnvironmentId, EnvironmentSpec> = new Map(
  ENVIRONMENTS.map((env) => [env.id, env]),
);

const ENVIRONMENT_ID_SET: ReadonlySet<string> = new Set(ENVIRONMENT_IDS);

export function isValidEnvironmentId(id: unknown): id is EnvironmentId {
  return typeof id === 'string' && ENVIRONMENT_ID_SET.has(id);
}

export function getEnvironmentSpec(id?: string | null): EnvironmentSpec {
  if (isValidEnvironmentId(id)) {
    const found = ENVIRONMENT_MAP.get(id);
    if (found) return found;
  }
  return ENVIRONMENTS[0];
}
