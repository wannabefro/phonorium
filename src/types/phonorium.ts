export type AcousticMaterial =
  | 'porcelain'
  | 'glass'
  | 'wood'
  | 'brass'
  | 'raindrop'
  | 'foley';

export const MATERIAL_ID_MAP: Record<AcousticMaterial, number> = {
  porcelain: 0,
  glass: 1,
  wood: 2,
  brass: 3,
  raindrop: 4,
  foley: 5,
};

export interface MaterialCatalogEntry {
  id: AcousticMaterial;
  label: string;
  shortLabel: string;
  ratioLabel: string;
  basePitchHz: number;
  swatchHex: string;
  accentHex: string;
  description: string;
  hotkey: string;
}

export interface CassetteTheme {
  id: string;
  name: string;
  shellHex: string;
  labelHex: string;
}

export interface TapeParams {
  wow: number;
  flutter: number;
  saturation: number;
  feedback: number;
  mix: number;
  speed: number;
  playing: boolean;
  looping: boolean;
  ambientRain: boolean;
}

export interface DroppedTokenSpec {
  id: string;
  material: AcousticMaterial;
  x: number;
  z: number;
  pitchHz: number;
  velocity: number;
  foleyId?: string;
  peerId?: string;
  createdAt: number;
}

export type EnvironmentId =
  | 'hinoki-atelier'
  | 'kyoto-garden'
  | 'echo-cistern'
  | 'clockmaker-conservatory'
  | 'tidal-cove';

export type RenderQuality = 'cinema' | 'balanced';

export type BrushZone = 'table' | 'water' | 'bowl' | 'prism' | 'kalimba' | 'tape-scrub';

export interface SurfaceBrushEvent {
  zone: BrushZone;
  environment: EnvironmentId;
  speed: number;
  x: number;
  z: number;
  pitchHz?: number;
}

export interface EnvironmentSpec {
  id: EnvironmentId;
  name: string;
  shortName: string;
  tagline: string;
  locationNote: string;
  surfaceLabel: string;
  acousticsLabel: string;
  reverbDecaySec: number;
  reverbWet: number;
  roomLowpassHz: number;
  ambientBed:
    | 'atelier-air'
    | 'rain-courtyard'
    | 'cistern-drone'
    | 'clockwork-room'
    | 'tidal-wash';
  scaleHz: readonly [number, number, number, number, number];
  restitutionScale: number;
  rollingFriction: number;
  swatchHex: string;
  accentHex: string;
  defaultRain: boolean;
}

export interface DioramaPatch {
  version: 1;
  id: string;
  title: string;
  subtitle: string;
  notes: string;
  shellColor: string;
  activeMaterial: AcousticMaterial;
  environment?: EnvironmentId;
  tape: TapeParams;
  tokens: DroppedTokenSpec[];
  updatedAt: number;
  hasFoleyBuffer?: boolean;
  foleyTranscript?: string;
}

export interface CollisionEvent {
  material: AcousticMaterial;
  pitchHz: number;
  velocity: number;
  x: number;
  y: number;
  z: number;
  foleyId?: string;
}

export interface BowEvent {
  energy: number;
  pitchHz: number;
  x: number;
  z: number;
}

export interface PeerCursor {
  peerId: string;
  name: string;
  color: string;
  x: number;
  z: number;
  material: AcousticMaterial;
  active: boolean;
  updatedAt: number;
}

export interface RendererTelemetry {
  backend: 'WebGPU' | 'WebGL 2 (Fallback)';
  adapterName: string;
  adapterVendor: string;
  adapterArch: string;
  fps: number;
  frameTimeMs: number;
  drawCalls: number;
  rippleCount: number;
  htmlInCanvasMode: 'gpu-texture' | 'canvas-2d' | 'popover-fallback';
  environment?: EnvironmentId;
  quality?: RenderQuality;
}

export interface AudioTelemetry {
  state: AudioContextState | 'uninitialized';
  sampleRate: number;
  quantumFrames: number;
  wasmLoaded: boolean;
  wasmBytes: number;
  activeVoices: number;
  rmsLeft: number;
  rmsRight: number;
  foleySeconds: number;
  midiDevices: string[];
  crossOriginIsolated: boolean;
}

export type ExportAspect = '9:16' | '1:1';

export interface ExportProgress {
  stage: 'probing' | 'warming' | 'recording' | 'muxing' | 'done' | 'fallback' | 'error';
  progress: number;
  message: string;
  codecInfo?: string;
}

export interface ExportResult {
  blob: Blob;
  url: string;
  mimeType: string;
  extension: 'mp4' | 'webm';
  durationSec: number;
  encoderUsed: string;
  byteSize: number;
  encodeMs: number;
}

export interface StorageStats {
  backend: 'opfs-sync' | 'opfs-async' | 'indexeddb' | 'memory';
  persisted: boolean;
  usageBytes: number;
  quotaBytes: number;
  savedCount: number;
}

export interface CapabilityProbeItem {
  id: string;
  label: string;
  tier: 1 | 2 | 3;
  tierLabel: 'Tier 1 · Baseline 2026' | 'Tier 2 · Progressive' | 'Tier 3 · Bleeding Edge';
  supported: boolean;
  partial?: boolean;
  detail: string;
  replaces: string;
  fallback: string;
}

export interface TelemetrySnapshot {
  timestamp: number;
  renderer?: RendererTelemetry;
  audio?: AudioTelemetry;
  storage?: StorageStats;
  uploadedBytes: number;
  downloadedResourceBytes: number;
  resourceCount: number;
  crossOriginIsolated: boolean;
  webCodecsVideoAvc: boolean;
  webCodecsVideoVp9: boolean;
  webCodecsAudioAac: boolean;
  webCodecsAudioOpus: boolean;
  mediaRecorderAvailable: boolean;
  htmlInCanvasSupported: boolean;
  chromeBuiltInAi: { available: boolean; api: string | null };
  webMidiSupported: boolean;
  gamepadSupported: boolean;
  compressionStreamSupported: boolean;
  opfsSupported: boolean;
  cssSupports: CapabilityProbeItem[];
  apiProbes: CapabilityProbeItem[];
}
