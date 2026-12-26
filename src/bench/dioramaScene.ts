import * as THREE from 'three/webgpu';
import { color, uniform } from 'three/tsl';
import type {
  AcousticMaterial,
  BowEvent,
  CollisionEvent,
  DioramaPatch,
  DroppedTokenSpec,
  EnvironmentId,
  PeerCursor,
  RendererTelemetry,
  RenderQuality,
  SurfaceBrushEvent,
  TapeParams,
} from '../types/phonorium';
import { getEnvironmentSpec } from '../data/environments';
import {
  CASSETTE_DECK,
  CEDAR_BOX,
  CHIME_X,
  CHIME_Z,
  GLASS_PRISM,
  KALIMBA_TINE_OFFSETS,
  PORCELAIN_BOWL,
  TABLE_HALF_D,
  TABLE_HALF_W,
  TabletopPhysics,
  WATER_BASIN,
  type HandHitTarget,
  type TokenBody,
} from './physicsSim';
import {
  computeQuadTransformMatrix,
  type JCardProjection,
  type ScreenPoint,
} from './htmlInCanvas';
import { EnvironmentHdriCache } from './hdriBuilder';
import {
  createContactShadowTexture,
  createEnvironmentMaterials,
  createLifelikeTokenMaterials,
  type StageMaterialSet,
} from './pbrMaterials';
import {
  buildEnvironmentBackdrop,
  type EnvironmentBackdropHandle,
} from './environmentSets';

export interface CompositeFrameMeta {
  title: string;
  subtitle?: string;
  shellColor?: string;
  elapsedSec?: number;
  durationSec?: number;
  waveformPeaks?: number[];
}

export interface DioramaStageOptions {
  canvas: HTMLCanvasElement;
  mode: 'hero' | 'bench';
  initialPatch: DioramaPatch;
  onCollision: (e: CollisionEvent) => void;
  onBow: (e: BowEvent) => void;
  onSurfaceBrush?: (e: SurfaceBrushEvent) => void;
  onPointerMove?: (x: number, z: number, active: boolean) => void;
  onTelemetry?: (t: RendererTelemetry) => void;
  onFirstInteraction?: () => void;
}

export interface DioramaStageController {
  loadPatch(patch: DioramaPatch): void;
  setEnvironment(envId: EnvironmentId): void;
  getEnvironment(): EnvironmentId;
  setQuality(quality: RenderQuality): void;
  getQuality(): RenderQuality;
  setAudioLevel(rms: number): void;
  setActiveMaterial(mat: AcousticMaterial): void;
  setShellColor(hex: string): void;
  setTape(tape: TapeParams): void;
  setRecording(active: boolean): void;
  setTheme(theme: 'light' | 'dark'): void;
  setTilt(x: number, z: number): void;
  setOrbitMode(enabled: boolean): void;
  setPeerCursors(cursors: PeerCursor[]): void;
  setHtmlInCanvasMode(mode: RendererTelemetry['htmlInCanvasMode']): void;
  spawnToken(spec: DroppedTokenSpec): void;
  triggerDropAt(x: number, z: number, mat?: AcousticMaterial): void;
  bowChimesBurst(): void;
  orbitBy(deltaAzimuth: number, deltaElevation: number): void;
  clearTokens(): void;
  resetCamera(): void;
  getJCardScreenQuad(): [ScreenPoint, ScreenPoint, ScreenPoint, ScreenPoint] | null;
  getJCardMVP(cssW: number, cssH: number): JCardProjection | null;
  getJCardTransform(): DOMMatrix | null;
  getCanvas(): HTMLCanvasElement;
  getTelemetry(): RendererTelemetry;
  captureCompositeFrame(
    targetCtx: CanvasRenderingContext2D,
    width: number,
    height: number,
    meta: CompositeFrameMeta,
  ): void;
  dispose(): void;
}

const createFloatUniform = (v = 0) => uniform(v);
const createVec4Uniform = () => uniform(new THREE.Vector4(0, 0, -20, 0));
type FloatUniform = ReturnType<typeof createFloatUniform>;
type Vec4Uniform = ReturnType<typeof createVec4Uniform>;

interface TokenVisual {
  group: THREE.Group;
  outerMesh: THREE.Mesh;
  shadowMesh: THREE.Mesh;
  shadowMat: THREE.MeshBasicNodeMaterial;
  extraMeshes: THREE.Mesh[];
  extraMats: THREE.Material[];
  material: AcousticMaterial;
  lastUpdated: number;
}

interface PeerVisual {
  group: THREE.Group;
  pinMat: THREE.MeshStandardNodeMaterial;
  targetX: number;
  targetZ: number;
  active: boolean;
}

interface RaycastHitInfo {
  x: number;
  y: number;
  z: number;
  target: HandHitTarget;
  chimeIndex?: number;
  tokenId?: string;
}

const MAX_RIPPLE_UNIFORMS = 8;

const MARBLE_SWIRL_COLORS = [
  '#29608c',
  '#2c8070',
  '#c48428',
  '#70406e',
  '#8c3c36',
  '#42667a',
] as const;

const RIVER_PEBBLE_COLORS = [
  '#485258',
  '#32393e',
  '#6a645a',
  '#525e57',
  '#7b7367',
  '#2a3033',
  '#848078',
] as const;

function createRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashString(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function tagSubtree(
  root: THREE.Object3D,
  target: HandHitTarget,
  extra?: { chimeIndex?: number; tokenId?: string },
): void {
  root.traverse((obj) => {
    obj.userData.hitTarget = target;
    if (extra?.chimeIndex !== undefined) obj.userData.chimeIndex = extra.chimeIndex;
    if (extra?.tokenId !== undefined) obj.userData.tokenId = extra.tokenId;
  });
}

function createRoundedRectShape(width: number, depth: number, radius: number): THREE.Shape {
  const hw = width / 2;
  const hd = depth / 2;
  const r = Math.min(radius, hw, hd);
  const shape = new THREE.Shape();
  shape.moveTo(-hw + r, -hd);
  shape.lineTo(hw - r, -hd);
  shape.quadraticCurveTo(hw, -hd, hw, -hd + r);
  shape.lineTo(hw, hd - r);
  shape.quadraticCurveTo(hw, hd, hw - r, hd);
  shape.lineTo(-hw + r, hd);
  shape.quadraticCurveTo(-hw, hd, -hw, hd - r);
  shape.lineTo(-hw, -hd + r);
  shape.quadraticCurveTo(-hw, -hd, -hw + r, -hd);
  return shape;
}

function createBeveledTriPrismGeometry(radius: number, height: number): THREE.ExtrudeGeometry {
  const shape = new THREE.Shape();
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2 - Math.PI / 2;
    const x = Math.cos(a) * radius;
    const y = Math.sin(a) * radius;
    if (i === 0) shape.moveTo(x, y);
    else shape.lineTo(x, y);
  }
  shape.closePath();

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: height,
    bevelEnabled: true,
    bevelThickness: 0.028,
    bevelSize: 0.024,
    bevelSegments: 3,
    curveSegments: 8,
  });
  geo.rotateX(-Math.PI / 2);
  geo.computeVertexNormals();
  return geo;
}

function createHollowChimeTubeGeometry(
  outerR: number,
  innerR: number,
  tubeLen: number,
): THREE.LatheGeometry {
  const half = tubeLen / 2;
  const lipR = (outerR + innerR) * 0.5;
  const boreDepth = Math.min(tubeLen * 0.42, 0.34);
  const profile = [
    new THREE.Vector2(0, half),
    new THREE.Vector2(outerR - 0.008, half),
    new THREE.Vector2(outerR, half - 0.009),
    new THREE.Vector2(outerR, -half + 0.012),
    new THREE.Vector2(outerR - 0.006, -half + 0.003),
    new THREE.Vector2(lipR, -half),
    new THREE.Vector2(innerR + 0.005, -half + 0.003),
    new THREE.Vector2(innerR, -half + 0.014),
    new THREE.Vector2(innerR, -half + boreDepth),
    new THREE.Vector2(0, -half + boreDepth),
  ];
  const geo = new THREE.LatheGeometry(profile, 28);
  geo.computeVertexNormals();
  return geo;
}

function createRoundedBevelBox(
  width: number,
  height: number,
  depth: number,
  cornerRadius: number,
  bevel: number,
): THREE.ExtrudeGeometry {
  const shape = createRoundedRectShape(
    Math.max(0.05, width - bevel * 2),
    Math.max(0.05, depth - bevel * 2),
    cornerRadius,
  );
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: Math.max(0.02, height - bevel * 2),
    bevelEnabled: true,
    bevelThickness: bevel,
    bevelSize: bevel,
    bevelSegments: 2,
    curveSegments: 10,
  });
  geo.rotateX(Math.PI / 2);
  geo.translate(0, height * 0.5 - bevel, 0);
  geo.computeVertexNormals();
  return geo;
}

function makeFallbackJCardTexture(title: string, subtitle: string, shellHex: string): {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  texture: THREE.CanvasTexture;
} {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 280;
  const ctx = canvas.getContext('2d')!;
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  drawJCardCanvas(ctx, canvas.width, canvas.height, title, subtitle, shellHex);
  texture.needsUpdate = true;
  return { canvas, ctx, texture };
}

function makeVuMeterTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 160;
  const ctx = canvas.getContext('2d')!;

  // Warm backlit incandescent cream dial face
  const bg = ctx.createRadialGradient(128, 128, 12, 128, 100, 155);
  bg.addColorStop(0, '#fff2cb');
  bg.addColorStop(0.65, '#f2d99b');
  bg.addColorStop(1, '#c8a665');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // Subtle upper bevel shadow
  ctx.fillStyle = 'rgba(42, 28, 12, 0.14)';
  ctx.fillRect(0, 0, canvas.width, 12);

  // Scale arc
  const cx = 128;
  const cy = 178;
  const r = 120;
  ctx.lineWidth = 4;
  ctx.strokeStyle = '#2a2117';
  ctx.beginPath();
  ctx.arc(cx, cy, r, Math.PI * 1.24, Math.PI * 1.62);
  ctx.stroke();

  // Red overload zone
  ctx.lineWidth = 8;
  ctx.strokeStyle = '#b93424';
  ctx.beginPath();
  ctx.arc(cx, cy, r, Math.PI * 1.62, Math.PI * 1.76);
  ctx.stroke();

  // Tick marks & dB labels
  const labels = [
    { a: 1.26, text: '-20', red: false },
    { a: 1.36, text: '-10', red: false },
    { a: 1.44, text: '-7', red: false },
    { a: 1.53, text: '-3', red: false },
    { a: 1.62, text: '0', red: false },
    { a: 1.73, text: '+3', red: true },
  ];
  ctx.font = '700 18px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.textAlign = 'center';
  for (const t of labels) {
    const rad = t.a * Math.PI;
    const x1 = cx + Math.cos(rad) * (r - 12);
    const y1 = cy + Math.sin(rad) * (r - 12);
    const x2 = cx + Math.cos(rad) * (r + 4);
    const y2 = cy + Math.sin(rad) * (r + 4);
    ctx.strokeStyle = t.red ? '#b93424' : '#261e16';
    ctx.lineWidth = 3.5;
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();

    ctx.fillStyle = t.red ? '#b93424' : '#261e16';
    ctx.fillText(t.text, cx + Math.cos(rad) * (r - 30), cy + Math.sin(rad) * (r - 30));
  }

  ctx.fillStyle = '#33281d';
  ctx.font = '700 28px Georgia, "Times New Roman", serif';
  ctx.fillText('VU', cx, 126);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

function isLightHex(hex: string): boolean {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return false;
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  return 0.299 * r + 0.587 * g + 0.114 * b > 0.58;
}

function drawJCardCanvas(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  title: string,
  subtitle: string,
  shellHex: string,
): void {
  // Paper label card
  ctx.fillStyle = '#f5efe2';
  ctx.fillRect(0, 0, w, h);

  // Colored top index band echoing shell hue
  ctx.fillStyle = shellHex;
  ctx.fillRect(0, 0, w, 54);

  // Top hairline & metadata
  ctx.fillStyle = isLightHex(shellHex) ? '#26221c' : '#faf5ea';
  ctx.font = '600 18px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillText('PHONORIUM · MICRO-CASSETTE', 26, 34);
  ctx.fillText('TYPE II', w - 102, 34);

  // Ruled ledger lines
  ctx.strokeStyle = 'rgba(42, 36, 28, 0.14)';
  ctx.lineWidth = 2;
  for (let y = 118; y < h - 32; y += 38) {
    ctx.beginPath();
    ctx.moveTo(26, y);
    ctx.lineTo(w - 26, y);
    ctx.stroke();
  }

  // Title & subtitle
  ctx.fillStyle = '#241f19';
  ctx.font = '600 34px Georgia, "Times New Roman", serif';
  ctx.fillText(title.slice(0, 24), 26, 108);

  ctx.fillStyle = '#5e5346';
  ctx.font = '400 20px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillText((subtitle || 'Side A · Zero-server field loop').slice(0, 36), 26, 150);

  // Technical footer stamp
  ctx.fillStyle = '#7a6c5a';
  ctx.font = '500 15px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillText('48 KHZ · MODAL WASM + TAPE LOOP', 26, h - 22);
}

function buildCassetteReel(
  radius: number,
  toothMat: THREE.Material,
  tapeMat: THREE.Material,
  holeMat: THREE.Material,
  splineMat: THREE.Material,
  geometries: THREE.BufferGeometry[],
): THREE.Group {
  const group = new THREE.Group();
  const tapeGeo = new THREE.CylinderGeometry(radius * 1.15, radius * 1.15, 0.042, 32);
  const hubGeo = new THREE.CylinderGeometry(radius * 0.62, radius * 0.62, 0.062, 22);
  const holeGeo = new THREE.CylinderGeometry(radius * 0.25, radius * 0.25, 0.074, 16);
  const splineGeo = new THREE.BoxGeometry(0.024, 0.076, radius * 0.28);
  geometries.push(tapeGeo, hubGeo, holeGeo, splineGeo);

  const tape = new THREE.Mesh(tapeGeo, tapeMat);
  group.add(tape);

  const hub = new THREE.Mesh(hubGeo, toothMat);
  group.add(hub);

  const hole = new THREE.Mesh(holeGeo, holeMat);
  group.add(hole);

  // 6 crisp drive splines
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    const spline = new THREE.Mesh(splineGeo, splineMat);
    spline.position.set(Math.cos(a) * radius * 0.36, 0, Math.sin(a) * radius * 0.36);
    spline.rotation.y = -a + Math.PI / 2;
    group.add(spline);
  }
  return group;
}

function addTapeRibbonSegment(
  parent: THREE.Group,
  x1: number,
  z1: number,
  x2: number,
  z2: number,
  y: number,
  height: number,
  mat: THREE.Material,
  geometries: THREE.BufferGeometry[],
): THREE.Mesh {
  const dx = x2 - x1;
  const dz = z2 - z1;
  const len = Math.hypot(dx, dz);
  const geo = new THREE.BoxGeometry(len, height, 0.008);
  geometries.push(geo);
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.set((x1 + x2) * 0.5, y, (z1 + z2) * 0.5);
  mesh.rotation.y = -Math.atan2(dz, dx);
  parent.add(mesh);
  return mesh;
}

function disposeTokenMaterialRecord(mats: Record<AcousticMaterial, THREE.Material>): void {
  const seenTextures = new Set<THREE.Texture>();
  for (const m of Object.values(mats)) {
    const owned = (m.userData?.__ownedTextures as THREE.Texture[] | undefined) ?? [];
    for (const tex of owned) {
      if (!seenTextures.has(tex)) {
        seenTextures.add(tex);
        tex.dispose();
      }
    }
    m.dispose();
  }
}

export async function createDioramaStage(
  options: DioramaStageOptions,
): Promise<DioramaStageController> {
  const { canvas, mode, initialPatch } = options;

  // Initialize WebGPURenderer with clean automatic WebGL 2 fallback
  let renderer: THREE.WebGPURenderer;
  let forcedFallback = false;
  try {
    renderer = new THREE.WebGPURenderer({
      canvas,
      antialias: true,
      powerPreference: 'high-performance',
    });
    await renderer.init();
  } catch {
    forcedFallback = true;
    renderer = new THREE.WebGPURenderer({
      canvas,
      antialias: true,
      forceWebGL: true,
    });
    await renderer.init();
  }

  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.AgXToneMapping;
  renderer.toneMappingExposure = 1.0;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.onDeviceLost = () => {
    // Graceful silent guard if GPU context resets
  };

  // Detect active backend and GPU adapter metadata honestly
  const backendObj = renderer.backend as unknown as {
    isWebGPUBackend?: boolean;
    gl?: WebGL2RenderingContext;
    constructor?: { name?: string };
  };
  const isWebGpuActive =
    !forcedFallback &&
    (Boolean(backendObj?.isWebGPUBackend) ||
      backendObj?.constructor?.name === 'WebGPUBackend');

  let adapterName = isWebGpuActive ? 'WebGPU Adapter' : 'WebGL 2 Software/Hardware';
  let adapterVendor = 'Unknown';
  let adapterArch = 'Unknown';

  if (isWebGpuActive && typeof navigator !== 'undefined' && 'gpu' in navigator && navigator.gpu) {
    try {
      const adapter = await navigator.gpu.requestAdapter();
      if (adapter) {
        const info = (adapter as unknown as {
          info?: { vendor?: string; architecture?: string; device?: string; description?: string };
        }).info;
        if (info) {
          adapterVendor = info.vendor || adapterVendor;
          adapterArch = info.architecture || adapterArch;
          adapterName =
            info.description ||
            [info.vendor, info.architecture, info.device].filter(Boolean).join(' ') ||
            adapterName;
        }
      }
    } catch {
      // Ignore adapter info failures on restricted privacy modes
    }
  } else if (!isWebGpuActive && backendObj?.gl) {
    try {
      const gl = backendObj.gl;
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      if (ext) {
        const unmaskedRenderer = gl.getParameter(ext.UNMASKED_RENDERER_WEBGL);
        const unmaskedVendor = gl.getParameter(ext.UNMASKED_VENDOR_WEBGL);
        if (typeof unmaskedRenderer === 'string' && unmaskedRenderer) {
          adapterName = unmaskedRenderer;
        }
        if (typeof unmaskedVendor === 'string' && unmaskedVendor) {
          adapterVendor = unmaskedVendor;
        }
      }
    } catch {
      // Ignore restricted GL debug info
    }
  }

  const adapterLower = `${adapterName} ${adapterVendor} ${adapterArch}`.toLowerCase();
  const isSoftwareRenderer =
    /swiftshader|llvmpipe|software|angle.*basic|microsoft basic|cpu/i.test(adapterLower);
  const isMobileDevice =
    typeof navigator !== 'undefined' &&
    (/android|iphone|ipad|ipod|mobile/i.test(navigator.userAgent) ||
      ((navigator.hardwareConcurrency || 8) <= 4 &&
        typeof window !== 'undefined' &&
        Boolean(window.matchMedia?.('(pointer: coarse)').matches)));

  // Initial environment, smart default quality & theme
  const initialTheme: 'light' | 'dark' =
    typeof document !== 'undefined' && document.documentElement.dataset.theme === 'dark'
      ? 'dark'
      : 'light';

  let currentTheme: 'light' | 'dark' = initialTheme;
  let currentEnv: EnvironmentId = getEnvironmentSpec(initialPatch.environment).id;
  let currentQuality: RenderQuality =
    isWebGpuActive && !isSoftwareRenderer && !isMobileDevice ? 'cinema' : 'balanced';

  const getTargetMaxDpr = (quality: RenderQuality): number => {
    const raw = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
    if (isSoftwareRenderer) return 1.0;
    if (quality === 'cinema' && isWebGpuActive) return Math.min(raw, 2.0);
    return Math.min(raw, isMobileDevice ? 1.25 : 1.5);
  };

  let currentDpr = getTargetMaxDpr(currentQuality);
  renderer.setPixelRatio(currentDpr);

  const telemetry: RendererTelemetry = {
    backend: isWebGpuActive ? 'WebGPU' : 'WebGL 2 (Fallback)',
    adapterName,
    adapterVendor,
    adapterArch,
    fps: 60,
    frameTimeMs: 16.7,
    drawCalls: 0,
    rippleCount: 0,
    htmlInCanvasMode: 'popover-fallback',
    environment: currentEnv,
    quality: currentQuality,
  };

  // Track owned geometries & persistent materials for clean disposal
  const ownedGeometries: THREE.BufferGeometry[] = [];
  const ownedMaterials: THREE.Material[] = [];
  const registerGeo = <T extends THREE.BufferGeometry>(g: T): T => {
    ownedGeometries.push(g);
    return g;
  };
  const registerMat = <T extends THREE.Material>(m: T): T => {
    ownedMaterials.push(m);
    return m;
  };

  // Shared HDRI IBL cache & contact shadow AO texture
  const hdriCache = new EnvironmentHdriCache(renderer);
  const contactShadowTex = createContactShadowTexture();

  // Scene setup
  const scene = new THREE.Scene();
  const activeBg = new THREE.Color('#e8e0d1');
  const activeFog = new THREE.Color('#e8e0d1');
  scene.background = activeBg;
  scene.fog = new THREE.Fog(activeFog.getHex(), 16, 38);

  const camera = new THREE.PerspectiveCamera(mode === 'hero' ? 34 : 36, 16 / 9, 0.2, 65);

  // Studio Lighting driven smoothly by active EnvironmentLightingProfile
  const keyLight = new THREE.DirectionalLight('#fff1d9', 2.5);
  keyLight.position.set(6.8, 11.2, 5.6);
  keyLight.castShadow = true;
  const getTargetShadowSize = (quality: RenderQuality): number =>
    quality === 'cinema' && isWebGpuActive && !isSoftwareRenderer ? 2048 : 1024;
  let currentShadowSize = getTargetShadowSize(currentQuality);
  keyLight.shadow.mapSize.set(currentShadowSize, currentShadowSize);
  keyLight.shadow.camera.near = 2;
  keyLight.shadow.camera.far = 30;
  keyLight.shadow.camera.left = -6.8;
  keyLight.shadow.camera.right = 6.8;
  keyLight.shadow.camera.top = 5.2;
  keyLight.shadow.camera.bottom = -5.2;
  keyLight.shadow.bias = -0.00045;
  keyLight.shadow.normalBias = 0.015;
  scene.add(keyLight);

  function syncShadowMapResolution(quality: RenderQuality): void {
    const nextSize = getTargetShadowSize(quality);
    if (nextSize === currentShadowSize) return;
    currentShadowSize = nextSize;
    keyLight.shadow.mapSize.set(nextSize, nextSize);
    if (keyLight.shadow.map) {
      keyLight.shadow.map.dispose();
      keyLight.shadow.map = null;
    }
    keyLight.shadow.needsUpdate = true;
  }

  const hemiLight = new THREE.HemisphereLight('#dae6f0', '#bfa480', 0.92);
  scene.add(hemiLight);

  const rimLight = new THREE.DirectionalLight('#ecc07f', 0.85);
  rimLight.position.set(-7.2, 5.0, -5.5);
  scene.add(rimLight);

  const envFill = new THREE.PointLight('#f5d8a8', 0.36, 18, 1.5);
  envFill.position.set(2.4, 2.3, 3.0);
  scene.add(envFill);

  // Matte studio floor beneath the plinth (y = -0.82 aligns with backdrop props)
  const floorMat = registerMat(
    new THREE.MeshStandardNodeMaterial({
      color: '#dcd3c2',
      roughness: 0.94,
      metalness: 0.0,
    }),
  );
  const studioFloor = new THREE.Mesh(registerGeo(new THREE.PlaneGeometry(64, 64)), floorMat);
  studioFloor.rotation.x = -Math.PI / 2;
  studioFloor.position.y = -0.82;
  studioFloor.receiveShadow = true;
  scene.add(studioFloor);

  // Root tilt group for physical gamepad / tilt-mode leaning
  const dioramaRoot = new THREE.Group();
  scene.add(dioramaRoot);

  // Contact AO decal builder
  const contactDecalGeo = registerGeo(new THREE.PlaneGeometry(2, 2));
  contactDecalGeo.rotateX(-Math.PI / 2);
  const makeContactDecal = (rx: number, rz: number, opacity: number, y = 0.003): THREE.Mesh => {
    const mat = registerMat(
      new THREE.MeshBasicNodeMaterial({
        map: contactShadowTex,
        transparent: true,
        opacity,
        depthWrite: false,
      }),
    );
    const mesh = new THREE.Mesh(contactDecalGeo, mat);
    mesh.scale.set(rx, 1, rz);
    mesh.position.y = y;
    mesh.renderOrder = 1;
    return mesh;
  };

  // Glow uniforms shared with pbrMaterials
  const bowlGlowU = uniform(0);
  const prismGlowU = uniform(0);
  const cedarGlowU = uniform(0);
  const waterTimeUniform = uniform(0);
  const rippleUniforms: Vec4Uniform[] = Array.from({ length: MAX_RIPPLE_UNIFORMS }, () =>
    uniform(new THREE.Vector4(0, 0, 0, 0)),
  );
  const kalimbaGlowUniforms: FloatUniform[] = KALIMBA_TINE_OFFSETS.map(() => uniform(0));

  // Build initial material set & environment backdrop
  let stageMats: StageMaterialSet = createEnvironmentMaterials(currentEnv, currentQuality, {
    bowlGlow: bowlGlowU,
    prismGlow: prismGlowU,
    cedarGlow: cedarGlowU,
  });
  let tokenMats: Record<AcousticMaterial, THREE.Material> =
    createLifelikeTokenMaterials(currentQuality);
  let activeWaterMat: THREE.MeshPhysicalNodeMaterial = stageMats.water(
    waterTimeUniform,
    rippleUniforms,
    WATER_BASIN.rx,
    WATER_BASIN.rz,
  );
  let environmentBackdrop: EnvironmentBackdropHandle = buildEnvironmentBackdrop(
    currentEnv,
    currentQuality,
  );
  scene.add(environmentBackdrop.group);

  // Static interactive meshes collected for crisp 3D multi-object raycasting
  const interactiveMeshes: THREE.Object3D[] = [];

  // Shared subtle accent materials (not swapped per env)
  const wireMat = registerMat(
    new THREE.MeshStandardNodeMaterial({
      color: '#2e2923',
      metalness: 0.68,
      roughness: 0.42,
    }),
  );
  const darkCavityMat = registerMat(
    new THREE.MeshStandardNodeMaterial({
      color: '#110d0a',
      roughness: 0.96,
      metalness: 0.02,
    }),
  );
  const suedeMat = registerMat(
    new THREE.MeshPhysicalNodeMaterial({
      color: '#c9b492',
      roughness: 0.92,
      metalness: 0.0,
      sheen: 0.72,
      sheenRoughness: 0.85,
      sheenColor: new THREE.Color('#ead9bd'),
    }),
  );
  const malletWoodMat = registerMat(
    new THREE.MeshPhysicalNodeMaterial({
      color: '#4e3522',
      roughness: 0.46,
      metalness: 0.03,
      clearcoat: 0.35,
      clearcoatRoughness: 0.32,
    }),
  );
  const deckBodyMat = registerMat(
    new THREE.MeshPhysicalNodeMaterial({
      color: '#2e2b28',
      metalness: 0.62,
      roughness: 0.38,
      clearcoat: 0.25,
      clearcoatRoughness: 0.4,
    }),
  );
  const deckFaceMat = registerMat(
    new THREE.MeshStandardNodeMaterial({
      color: '#433f3a',
      metalness: 0.82,
      roughness: 0.28,
    }),
  );
  const steelMat = registerMat(
    new THREE.MeshStandardNodeMaterial({
      color: '#d4dae0',
      metalness: 0.94,
      roughness: 0.18,
    }),
  );
  const rubberFootMat = registerMat(
    new THREE.MeshStandardNodeMaterial({
      color: '#1d1c1a',
      roughness: 0.88,
      metalness: 0.05,
    }),
  );
  const tapeOxideMat = registerMat(
    new THREE.MeshStandardNodeMaterial({
      color: '#2c1911',
      roughness: 0.42,
      metalness: 0.18,
    }),
  );
  const tapeRibbonMat = registerMat(
    new THREE.MeshStandardNodeMaterial({
      color: '#21130d',
      roughness: 0.36,
      metalness: 0.22,
      side: THREE.DoubleSide,
    }),
  );
  const reelToothMat = registerMat(
    new THREE.MeshStandardNodeMaterial({
      color: '#ede7da',
      roughness: 0.32,
      metalness: 0.05,
    }),
  );
  const reelSplineMat = registerMat(
    new THREE.MeshStandardNodeMaterial({ color: '#2b2520', roughness: 0.7 }),
  );
  const goldStitchMat = registerMat(
    new THREE.MeshStandardNodeMaterial({
      color: '#b8944c',
      roughness: 0.45,
      metalness: 0.55,
    }),
  );

  // 1. Beveled Acoustic Plinth (material swaps cleanly per environment)
  const hinokiShape = createRoundedRectShape(
    TABLE_HALF_W * 2 + 0.16,
    TABLE_HALF_D * 2 + 0.16,
    0.28,
  );
  const plinthGeo = registerGeo(
    new THREE.ExtrudeGeometry(hinokiShape, {
      depth: 0.38,
      bevelEnabled: true,
      bevelThickness: 0.04,
      bevelSize: 0.04,
      bevelSegments: 3,
      curveSegments: 14,
    }),
  );
  plinthGeo.rotateX(Math.PI / 2);
  plinthGeo.translate(0, -0.04, 0);

  const plinthMesh = new THREE.Mesh(plinthGeo, stageMats.plinth);
  plinthMesh.receiveShadow = true;
  plinthMesh.castShadow = true;
  dioramaRoot.add(plinthMesh);

  // Thin perimeter inlay band matching the rounded plinth profile
  const trimShape = createRoundedRectShape(
    TABLE_HALF_W * 2 + 0.18,
    TABLE_HALF_D * 2 + 0.18,
    0.28,
  );
  const trimGeo = registerGeo(
    new THREE.ExtrudeGeometry(trimShape, {
      depth: 0.045,
      bevelEnabled: false,
      curveSegments: 14,
    }),
  );
  trimGeo.rotateX(Math.PI / 2);
  const trimBand = new THREE.Mesh(trimGeo, stageMats.trim);
  trimBand.position.y = -0.395;
  trimBand.castShadow = false;
  trimBand.receiveShadow = true;
  dioramaRoot.add(trimBand);

  // Lower sub-plinth
  const subPlinth = new THREE.Mesh(
    registerGeo(new THREE.BoxGeometry(TABLE_HALF_W * 2 - 0.18, 0.16, TABLE_HALF_D * 2 - 0.18)),
    stageMats.subPlinth,
  );
  subPlinth.position.y = -0.52;
  subPlinth.castShadow = false;
  subPlinth.receiveShadow = true;
  dioramaRoot.add(subPlinth);

  // Broad shadow decal grounding the whole plinth on the studio floor
  const plinthFloorShadow = makeContactDecal(TABLE_HALF_W + 0.8, TABLE_HALF_D + 0.7, 0.34, -0.816);
  dioramaRoot.add(plinthFloorShadow);

  // 4 Turned Isolation Feet (LatheGeometry)
  const footProfile = [
    new THREE.Vector2(0, 0),
    new THREE.Vector2(0.24, 0),
    new THREE.Vector2(0.22, 0.06),
    new THREE.Vector2(0.15, 0.11),
    new THREE.Vector2(0.26, 0.22),
    new THREE.Vector2(0, 0.22),
  ];
  const footGeo = registerGeo(new THREE.LatheGeometry(footProfile, 26));
  const footMeshes: THREE.Mesh[] = [];
  const footOffsets: Array<[number, number]> = [
    [-TABLE_HALF_W + 0.65, -TABLE_HALF_D + 0.55],
    [TABLE_HALF_W - 0.65, -TABLE_HALF_D + 0.55],
    [-TABLE_HALF_W + 0.65, TABLE_HALF_D - 0.55],
    [TABLE_HALF_W - 0.65, TABLE_HALF_D - 0.55],
  ];
  for (const [fx, fz] of footOffsets) {
    const foot = new THREE.Mesh(footGeo, stageMats.metalPrimary);
    foot.position.set(fx, -0.82, fz);
    foot.castShadow = false;
    foot.receiveShadow = true;
    dioramaRoot.add(foot);
    footMeshes.push(foot);
  }

  // Minimalist perimeter lip rails
  const railH = 0.06;
  const railThickness = 0.05;
  const railLongGeo = registerGeo(new THREE.BoxGeometry(TABLE_HALF_W * 2 + 0.04, railH, railThickness));
  const railShortGeo = registerGeo(new THREE.BoxGeometry(railThickness, railH, TABLE_HALF_D * 2 + 0.04));
  const railBack = new THREE.Mesh(railLongGeo, stageMats.rail);
  railBack.position.set(0, railH / 2, -TABLE_HALF_D - 0.01);
  railBack.castShadow = false;
  dioramaRoot.add(railBack);
  const railFront = new THREE.Mesh(railLongGeo, stageMats.rail);
  railFront.position.set(0, railH / 2, TABLE_HALF_D + 0.01);
  railFront.castShadow = false;
  dioramaRoot.add(railFront);
  const railLeft = new THREE.Mesh(railShortGeo, stageMats.rail);
  railLeft.position.set(-TABLE_HALF_W - 0.01, railH / 2, 0);
  railLeft.castShadow = false;
  dioramaRoot.add(railLeft);
  const railRight = new THREE.Mesh(railShortGeo, stageMats.rail);
  railRight.position.set(TABLE_HALF_W + 0.01, railH / 2, 0);
  railRight.castShadow = false;
  dioramaRoot.add(railRight);

  // Invisible raycast plane right at tabletop height (y = 0)
  const hitPlane = new THREE.Mesh(
    registerGeo(new THREE.PlaneGeometry(TABLE_HALF_W * 2, TABLE_HALF_D * 2)),
    registerMat(new THREE.MeshBasicNodeMaterial({ visible: false })),
  );
  hitPlane.rotation.x = -Math.PI / 2;
  hitPlane.userData.hitTarget = 'table' satisfies HandHitTarget;
  dioramaRoot.add(hitPlane);

  // 2. GPU/TSL Refractive Caustic Shallow-Water Acoustic Ripple Basin (center-right)
  const basinGroup = new THREE.Group();
  basinGroup.position.set(WATER_BASIN.cx, 0, WATER_BASIN.cz);
  dioramaRoot.add(basinGroup);

  basinGroup.add(makeContactDecal(WATER_BASIN.rx + 0.16, WATER_BASIN.rz + 0.16, 0.36, 0.002));

  // Recessed glazed ceramic bed underneath translucent refractive water
  const basinBedGeo = registerGeo(new THREE.CircleGeometry(1, 56));
  basinBedGeo.rotateX(-Math.PI / 2);
  basinBedGeo.scale(WATER_BASIN.rx * 0.99, 1, WATER_BASIN.rz * 0.99);
  const basinBed = new THREE.Mesh(basinBedGeo, stageMats.basinBed);
  basinBed.position.y = 0.006;
  basinBed.receiveShadow = true;
  basinGroup.add(basinBed);

  // Submerged river pebbles scattered cleanly underneath the refractive caustic water (single InstancedMesh)
  const pebbleRng = createRng(0x72697665);
  const pebbleGeo = registerGeo(new THREE.SphereGeometry(1, 12, 8));
  const pebbleInstMat = registerMat(
    new THREE.MeshPhysicalNodeMaterial({
      color: '#ffffff',
      roughness: 0.28,
      metalness: 0.04,
      clearcoat: 0.85,
      clearcoatRoughness: 0.18,
    }),
  );
  const pebbleInst = new THREE.InstancedMesh(pebbleGeo, pebbleInstMat, 24);
  pebbleInst.castShadow = false;
  pebbleInst.receiveShadow = true;
  const pebbleDummy = new THREE.Object3D();
  const pebbleColor = new THREE.Color();
  for (let i = 0; i < 24; i++) {
    const angle = pebbleRng() * Math.PI * 2;
    const dist = Math.sqrt(pebbleRng()) * 0.82;
    const px = Math.cos(angle) * WATER_BASIN.rx * dist;
    const pz = Math.sin(angle) * WATER_BASIN.rz * dist;
    const sx = 0.075 + pebbleRng() * 0.095;
    const sz = 0.065 + pebbleRng() * 0.085;
    const sy = 0.02 + pebbleRng() * 0.018;
    pebbleDummy.scale.set(sx, sy, sz);
    pebbleDummy.position.set(px, 0.007 + sy * 0.35, pz);
    pebbleDummy.rotation.set(0, pebbleRng() * Math.PI, 0);
    pebbleDummy.updateMatrix();
    pebbleInst.setMatrixAt(i, pebbleDummy.matrix);
    pebbleColor.set(RIVER_PEBBLE_COLORS[i % RIVER_PEBBLE_COLORS.length]);
    pebbleInst.setColorAt(i, pebbleColor);
  }
  pebbleInst.instanceMatrix.needsUpdate = true;
  if (pebbleInst.instanceColor) pebbleInst.instanceColor.needsUpdate = true;
  basinGroup.add(pebbleInst);

  // Glazed stoneware rim ellipse
  const rimPts = 72;
  const rimCurvePts: THREE.Vector3[] = [];
  for (let i = 0; i < rimPts; i++) {
    const a = (i / rimPts) * Math.PI * 2;
    rimCurvePts.push(
      new THREE.Vector3(Math.cos(a) * WATER_BASIN.rx, 0.045, Math.sin(a) * WATER_BASIN.rz),
    );
  }
  const rimCurve = new THREE.CatmullRomCurve3(rimCurvePts, true);
  const rimGeo = registerGeo(new THREE.TubeGeometry(rimCurve, 84, 0.076, 16, true));
  const rimMesh = new THREE.Mesh(rimGeo, stageMats.ceramicRim);
  rimMesh.castShadow = true;
  rimMesh.receiveShadow = true;
  basinGroup.add(rimMesh);

  // Elliptical subdivided water sheet (pre-rotated into XZ so TSL positionLocal.xz matches!)
  const waterGeo = registerGeo(
    new THREE.PlaneGeometry(WATER_BASIN.rx * 2, WATER_BASIN.rz * 2, 48, 40),
  );
  waterGeo.rotateX(-Math.PI / 2);
  const wPos = waterGeo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < wPos.count; i++) {
    const vx = wPos.getX(i);
    const vz = wPos.getZ(i);
    const nx = vx / WATER_BASIN.rx;
    const nz = vz / WATER_BASIN.rz;
    const len = Math.hypot(nx, nz);
    if (len > 0.985) {
      wPos.setX(i, (vx / len) * 0.985);
      wPos.setZ(i, (vz / len) * 0.985);
    }
  }
  waterGeo.computeVertexNormals();

  const waterMesh = new THREE.Mesh(waterGeo, activeWaterMat);
  waterMesh.position.y = 0.056;
  waterMesh.receiveShadow = true;
  tagSubtree(waterMesh, 'water');
  basinGroup.add(waterMesh);
  interactiveMeshes.push(waterMesh);

  // 3. Precision Machined Gantry Arch & 5 Hollow-Bore Tuned Chime Pendulums
  const gantryGroup = new THREE.Group();
  gantryGroup.position.set(0, 0, CHIME_Z);
  dioramaRoot.add(gantryGroup);

  const gantryHalfW = 1.92;
  const gantryHeight = 1.94;
  const primaryMetalMeshes: THREE.Mesh[] = [];
  const darkMetalMeshes: THREE.Mesh[] = [];

  const flangeProfile = [
    new THREE.Vector2(0, 0),
    new THREE.Vector2(0.18, 0),
    new THREE.Vector2(0.18, 0.03),
    new THREE.Vector2(0.145, 0.045),
    new THREE.Vector2(0.135, 0.085),
    new THREE.Vector2(0.08, 0.115),
    new THREE.Vector2(0, 0.115),
  ];
  const flangeGeo = registerGeo(new THREE.LatheGeometry(flangeProfile, 24));
  const boltGeo = registerGeo(new THREE.CylinderGeometry(0.017, 0.017, 0.024, 6));
  const postGeo = registerGeo(new THREE.CylinderGeometry(0.044, 0.052, gantryHeight, 18));
  const jointCollarGeo = registerGeo(new THREE.CylinderGeometry(0.072, 0.072, 0.14, 18));
  const finialGeo = registerGeo(new THREE.SphereGeometry(0.072, 18, 12));

  for (const side of [-1, 1]) {
    const px = side * gantryHalfW;
    const postShadow = makeContactDecal(0.28, 0.28, 0.4, 0.003);
    postShadow.position.x = px;
    gantryGroup.add(postShadow);

    const collar = new THREE.Mesh(flangeGeo, stageMats.metalDark);
    collar.position.set(px, 0, 0);
    collar.castShadow = false;
    collar.receiveShadow = true;
    gantryGroup.add(collar);
    darkMetalMeshes.push(collar);

    // 4 hex corner mounting bolts per base collar
    for (let b = 0; b < 4; b++) {
      const ba = (b / 4) * Math.PI * 2 + Math.PI / 4;
      const bolt = new THREE.Mesh(boltGeo, stageMats.metalPrimary);
      bolt.position.set(px + Math.cos(ba) * 0.132, 0.036, Math.sin(ba) * 0.132);
      gantryGroup.add(bolt);
      primaryMetalMeshes.push(bolt);
    }

    const post = new THREE.Mesh(postGeo, stageMats.metalPrimary);
    post.position.set(px, gantryHeight / 2, 0);
    post.castShadow = true;
    gantryGroup.add(post);
    primaryMetalMeshes.push(post);

    const jointCollar = new THREE.Mesh(jointCollarGeo, stageMats.metalDark);
    jointCollar.position.set(px, gantryHeight, 0);
    jointCollar.castShadow = false;
    gantryGroup.add(jointCollar);
    darkMetalMeshes.push(jointCollar);

    const finial = new THREE.Mesh(finialGeo, stageMats.metalPrimary);
    finial.position.set(px, gantryHeight + 0.095, 0);
    finial.castShadow = false;
    gantryGroup.add(finial);
    primaryMetalMeshes.push(finial);
  }

  const crossbar = new THREE.Mesh(
    registerGeo(new THREE.CylinderGeometry(0.038, 0.038, gantryHalfW * 2 + 0.18, 18)),
    stageMats.metalPrimary,
  );
  crossbar.rotation.z = Math.PI / 2;
  crossbar.position.y = gantryHeight;
  crossbar.castShadow = true;
  gantryGroup.add(crossbar);
  primaryMetalMeshes.push(crossbar);

  const chimePivots: Array<{
    pivot: THREE.Group;
    tube: THREE.Mesh;
    ring: THREE.Mesh;
    ferruleTop: THREE.Mesh;
    ferruleBot: THREE.Mesh;
    glowUniform: FloatUniform;
  }> = [];
  let activeChimeMats: THREE.MeshStandardNodeMaterial[] = [];

  const ringGeo = registerGeo(new THREE.TorusGeometry(0.056, 0.012, 10, 20));
  const ferruleGeo = registerGeo(new THREE.CylinderGeometry(0.016, 0.016, 0.032, 10));
  const boreDiscGeo = registerGeo(new THREE.CircleGeometry(0.047, 18));
  boreDiscGeo.rotateX(Math.PI / 2);

  CHIME_X.forEach((cx, idx) => {
    const pivot = new THREE.Group();
    pivot.position.set(cx, gantryHeight, 0);
    gantryGroup.add(pivot);

    const ring = new THREE.Mesh(ringGeo, stageMats.metalDark);
    ring.rotation.y = Math.PI / 2;
    pivot.add(ring);
    darkMetalMeshes.push(ring);

    const wireLen = 0.24 + idx * 0.04;
    const wire = new THREE.Mesh(
      registerGeo(new THREE.CylinderGeometry(0.007, 0.007, wireLen, 8)),
      wireMat,
    );
    wire.position.y = -wireLen / 2;
    pivot.add(wire);

    const ferruleTop = new THREE.Mesh(ferruleGeo, stageMats.metalDark);
    ferruleTop.position.y = -0.055;
    pivot.add(ferruleTop);
    darkMetalMeshes.push(ferruleTop);

    const ferruleBot = new THREE.Mesh(ferruleGeo, stageMats.metalDark);
    ferruleBot.position.y = -wireLen + 0.012;
    pivot.add(ferruleBot);
    darkMetalMeshes.push(ferruleBot);

    const tubeLen = 1.24 - idx * 0.095;
    const glowU = uniform(0);
    const tubeMat = stageMats.chimeTube(glowU);
    activeChimeMats.push(tubeMat);

    // Watertight hollow-bore chime tube with rounded bottom rim & recessed interior bore wall
    const tube = new THREE.Mesh(
      registerGeo(createHollowChimeTubeGeometry(0.068, 0.048, tubeLen)),
      tubeMat,
    );
    tube.position.y = -wireLen - tubeLen / 2;
    tube.castShadow = true;
    pivot.add(tube);

    // Deep dark acoustic bore interior disc recessed slightly up inside tube bottom
    const innerBore = new THREE.Mesh(boreDiscGeo, darkCavityMat);
    innerBore.position.y = -wireLen - tubeLen + 0.06;
    pivot.add(innerBore);

    tagSubtree(pivot, 'chime', { chimeIndex: idx });
    interactiveMeshes.push(tube);

    chimePivots.push({ pivot, tube, ring, ferruleTop, ferruleBot, glowUniform: glowU });
  });

  // 4. Double-Walled Singing Bowl on Stitched Zabuton Cushion + Turned Striker Mallet
  const bowlGroup = new THREE.Group();
  bowlGroup.position.set(PORCELAIN_BOWL.cx, 0, PORCELAIN_BOWL.cz);
  dioramaRoot.add(bowlGroup);

  bowlGroup.add(makeContactDecal(0.92, 0.92, 0.44, 0.003));

  // Stitched silk/felt zabuton ring cushion
  const cushionGeo = registerGeo(new THREE.TorusGeometry(0.56, 0.055, 16, 48));
  cushionGeo.rotateX(Math.PI / 2);
  const bowlCoaster = new THREE.Mesh(cushionGeo, stageMats.coaster);
  bowlCoaster.scale.set(1.0, 0.65, 1.0);
  bowlCoaster.position.y = 0.036;
  bowlCoaster.castShadow = false;
  bowlCoaster.receiveShadow = true;
  bowlGroup.add(bowlCoaster);

  // Inner cushion pad
  const padGeo = registerGeo(new THREE.CylinderGeometry(0.52, 0.54, 0.042, 36));
  const cushionPad = new THREE.Mesh(padGeo, stageMats.coaster);
  cushionPad.position.y = 0.022;
  cushionPad.receiveShadow = true;
  bowlGroup.add(cushionPad);

  // Subtle gold stitching ring around zabuton perimeter
  const stitchRingGeo = registerGeo(new THREE.TorusGeometry(0.585, 0.008, 8, 56));
  stitchRingGeo.rotateX(Math.PI / 2);
  const stitchRing = new THREE.Mesh(stitchRingGeo, goldStitchMat);
  stitchRing.position.y = 0.054;
  bowlGroup.add(stitchRing);

  // Double-walled hollow singing bowl (outer wall, thick rolled lip, deep curved interior)
  const bowlProfile = [
    new THREE.Vector2(0, 0.01),
    new THREE.Vector2(0.38, 0.01),
    new THREE.Vector2(0.41, 0.0),
    new THREE.Vector2(0.46, 0.04),
    new THREE.Vector2(0.68, 0.22),
    new THREE.Vector2(0.8, 0.49),
    new THREE.Vector2(0.815, 0.54),
    new THREE.Vector2(0.775, 0.565),
    new THREE.Vector2(0.735, 0.54),
    new THREE.Vector2(0.65, 0.28),
    new THREE.Vector2(0.44, 0.11),
    new THREE.Vector2(0.0, 0.075),
  ];
  const bowlGeo = registerGeo(new THREE.LatheGeometry(bowlProfile, 48));
  const bowlMesh = new THREE.Mesh(bowlGeo, stageMats.bowl);
  bowlMesh.position.y = 0.032;
  bowlMesh.castShadow = true;
  bowlMesh.receiveShadow = true;
  bowlGroup.add(bowlMesh);

  // Dark raw clay lip ring on singing bowl rim
  const bowlLip = new THREE.Mesh(
    registerGeo(new THREE.TorusGeometry(0.775, 0.024, 14, 52)),
    stageMats.bowlLip,
  );
  bowlLip.rotation.x = Math.PI / 2;
  bowlLip.position.y = 0.575;
  bowlGroup.add(bowlLip);

  // Turned wood-and-suede striker mallet resting gently beside bowl
  const malletGroup = new THREE.Group();
  malletGroup.position.set(0.84, 0.048, 0.46);
  malletGroup.rotation.y = 0.58;
  bowlGroup.add(malletGroup);

  const malletShadow = makeContactDecal(0.36, 0.11, 0.34, -0.043);
  malletGroup.add(malletShadow);

  const handleProfile = [
    new THREE.Vector2(0, -0.34),
    new THREE.Vector2(0.042, -0.32),
    new THREE.Vector2(0.036, -0.18),
    new THREE.Vector2(0.032, 0.08),
    new THREE.Vector2(0.028, 0.18),
    new THREE.Vector2(0, 0.18),
  ];
  const handleGeo = registerGeo(new THREE.LatheGeometry(handleProfile, 20));
  handleGeo.rotateX(Math.PI / 2);
  const handleMesh = new THREE.Mesh(handleGeo, malletWoodMat);
  handleMesh.castShadow = false;
  handleMesh.receiveShadow = true;
  malletGroup.add(handleMesh);

  const suedeBarrel = new THREE.Mesh(
    registerGeo(new THREE.CylinderGeometry(0.052, 0.052, 0.22, 22)),
    suedeMat,
  );
  suedeBarrel.rotation.x = Math.PI / 2;
  suedeBarrel.position.z = 0.18;
  suedeBarrel.castShadow = false;
  suedeBarrel.receiveShadow = true;
  malletGroup.add(suedeBarrel);

  const suedeCap = new THREE.Mesh(
    registerGeo(new THREE.SphereGeometry(0.052, 18, 12)),
    suedeMat,
  );
  suedeCap.scale.z = 0.6;
  suedeCap.position.z = 0.29;
  malletGroup.add(suedeCap);

  tagSubtree(bowlGroup, 'bowl');
  interactiveMeshes.push(bowlMesh, bowlLip, bowlCoaster, handleMesh, suedeBarrel);

  // 5. Beveled Optical Glass Prism in 3-Prong Machined Jeweler's Mount
  const prismGroup = new THREE.Group();
  prismGroup.position.set(GLASS_PRISM.cx, 0, GLASS_PRISM.cz);
  dioramaRoot.add(prismGroup);

  prismGroup.add(makeContactDecal(0.62, 0.62, 0.42, 0.003));

  const prismBase = new THREE.Mesh(
    registerGeo(new THREE.CylinderGeometry(GLASS_PRISM.r * 0.96, GLASS_PRISM.r * 1.08, 0.068, 6)),
    stageMats.metalDark,
  );
  prismBase.position.y = 0.034;
  prismBase.castShadow = false;
  prismBase.receiveShadow = true;
  prismGroup.add(prismBase);
  darkMetalMeshes.push(prismBase);

  const prismCollar = new THREE.Mesh(
    registerGeo(new THREE.CylinderGeometry(GLASS_PRISM.r * 0.78, GLASS_PRISM.r * 0.86, 0.03, 18)),
    stageMats.metalPrimary,
  );
  prismCollar.position.y = 0.08;
  prismCollar.castShadow = false;
  prismGroup.add(prismCollar);
  primaryMetalMeshes.push(prismCollar);

  // 3-prong machined brass jeweler's mount
  const prongGeo = registerGeo(new THREE.CylinderGeometry(0.018, 0.028, 0.28, 10));
  const prongTipGeo = registerGeo(new THREE.SphereGeometry(0.025, 10, 8));
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2 + 0.48;
    const prongPivot = new THREE.Group();
    prongPivot.position.set(Math.cos(a) * GLASS_PRISM.r * 0.8, 0.075, Math.sin(a) * GLASS_PRISM.r * 0.8);
    prongPivot.rotation.y = -a;
    prongPivot.rotation.z = 0.14;
    prismGroup.add(prongPivot);

    const prong = new THREE.Mesh(prongGeo, stageMats.metalPrimary);
    prong.position.y = 0.13;
    prong.castShadow = false;
    prongPivot.add(prong);
    primaryMetalMeshes.push(prong);

    const tip = new THREE.Mesh(prongTipGeo, stageMats.metalPrimary);
    tip.position.set(-0.012, 0.27, 0);
    prongPivot.add(tip);
    primaryMetalMeshes.push(tip);
  }

  const prismBody = new THREE.Mesh(
    registerGeo(createBeveledTriPrismGeometry(GLASS_PRISM.r * 0.76, 0.74)),
    stageMats.prism,
  );
  prismBody.position.y = 0.095;
  prismBody.rotation.y = 0.48;
  prismBody.castShadow = true;
  prismGroup.add(prismBody);

  const prismCap = new THREE.Mesh(
    registerGeo(new THREE.OctahedronGeometry(GLASS_PRISM.r * 0.36, 0)),
    stageMats.prism,
  );
  prismCap.position.y = 0.98;
  prismCap.rotation.set(0.3, 0.55, 0.2);
  prismCap.castShadow = true;
  prismGroup.add(prismCap);

  tagSubtree(prismGroup, 'prism');
  interactiveMeshes.push(prismBase, prismBody, prismCap);

  // 6. Hollow Resonator Box with 5 Staggered Spring-Steel Kalimba Tines
  const cedarGroup = new THREE.Group();
  cedarGroup.position.set(CEDAR_BOX.cx, 0, CEDAR_BOX.cz);
  dioramaRoot.add(cedarGroup);

  cedarGroup.add(makeContactDecal(CEDAR_BOX.hw + 0.14, CEDAR_BOX.hd + 0.14, 0.42, 0.003));

  const cedarGeo = registerGeo(
    createRoundedBevelBox(CEDAR_BOX.hw * 2, CEDAR_BOX.height, CEDAR_BOX.hd * 2, 0.08, 0.018),
  );
  const cedarBody = new THREE.Mesh(cedarGeo, stageMats.cedarBox);
  cedarBody.position.y = CEDAR_BOX.height / 2;
  cedarBody.castShadow = true;
  cedarBody.receiveShadow = true;
  cedarGroup.add(cedarBody);

  // Dark sound-hole slot across front face
  const soundSlot = new THREE.Mesh(
    registerGeo(new THREE.BoxGeometry(CEDAR_BOX.hw * 1.18, 0.072, 0.04)),
    darkCavityMat,
  );
  soundSlot.position.set(0, CEDAR_BOX.height * 0.48, CEDAR_BOX.hd - 0.01);
  cedarGroup.add(soundSlot);

  // Top circular acoustic sound hole + inlaid brass rosette ring
  const soundHole = new THREE.Mesh(
    registerGeo(new THREE.CircleGeometry(0.22, 32)),
    darkCavityMat,
  );
  soundHole.rotation.x = -Math.PI / 2;
  soundHole.position.set(0, CEDAR_BOX.height + 0.002, 0.06);
  cedarGroup.add(soundHole);

  const rosette = new THREE.Mesh(
    registerGeo(new THREE.TorusGeometry(0.235, 0.013, 10, 40)),
    stageMats.metalPrimary,
  );
  rosette.rotation.x = Math.PI / 2;
  rosette.position.set(0, CEDAR_BOX.height + 0.004, 0.06);
  cedarGroup.add(rosette);
  primaryMetalMeshes.push(rosette);

  // Machined brass bridge bar + pressure bar + 5 slotted fasteners
  const bridgeBar = new THREE.Mesh(
    registerGeo(new THREE.BoxGeometry(CEDAR_BOX.hw * 1.46, 0.036, 0.062)),
    stageMats.metalPrimary,
  );
  bridgeBar.position.set(0, CEDAR_BOX.height + 0.018, -0.34);
  bridgeBar.castShadow = false;
  cedarGroup.add(bridgeBar);
  primaryMetalMeshes.push(bridgeBar);

  const backBar = new THREE.Mesh(
    registerGeo(new THREE.BoxGeometry(CEDAR_BOX.hw * 1.46, 0.046, 0.055)),
    stageMats.metalDark,
  );
  backBar.position.set(0, CEDAR_BOX.height + 0.023, -0.45);
  backBar.castShadow = false;
  cedarGroup.add(backBar);
  darkMetalMeshes.push(backBar);

  const screwGeo = registerGeo(new THREE.CylinderGeometry(0.016, 0.016, 0.018, 12));
  const tineLengths = [0.54, 0.66, 0.78, 0.68, 0.56];
  const kalimbaTines: THREE.Group[] = [];

  KALIMBA_TINE_OFFSETS.forEach((tx, idx) => {
    const screw = new THREE.Mesh(screwGeo, stageMats.metalPrimary);
    screw.position.set(tx, CEDAR_BOX.height + 0.048, -0.45);
    cedarGroup.add(screw);
    primaryMetalMeshes.push(screw);

    const tinePivot = new THREE.Group();
    tinePivot.position.set(tx, CEDAR_BOX.height + 0.04, -0.34);
    cedarGroup.add(tinePivot);

    const tineMat = registerMat(
      new THREE.MeshStandardNodeMaterial({
        color: '#d6dce3',
        metalness: 0.96,
        roughness: 0.16,
      }),
    );
    tineMat.emissiveNode = color('#f0c26c').mul(kalimbaGlowUniforms[idx]).mul(0.65);

    const len = tineLengths[idx];
    const blade = new THREE.Mesh(
      registerGeo(new THREE.BoxGeometry(0.092, 0.012, len)),
      tineMat,
    );
    blade.position.set(0, 0, len * 0.5 - 0.11);
    blade.castShadow = false;
    tinePivot.add(blade);

    // Rounded slightly upturned playing tip
    const tip = new THREE.Mesh(
      registerGeo(new THREE.CylinderGeometry(0.046, 0.046, 0.012, 16)),
      tineMat,
    );
    tip.position.set(0, 0.008, len - 0.11);
    tip.rotation.x = -0.18;
    tinePivot.add(tip);

    kalimbaTines.push(tinePivot);
    interactiveMeshes.push(blade, tip);
  });

  tagSubtree(cedarGroup, 'cedar');
  interactiveMeshes.push(cedarBody);

  // 7. Precision Field-Recorder Micro-Cassette Deck (Nagra / TP-7 inspired)
  // Positioned cleanly clear of the water basin rim and plinth rail; preserves exact J-card local transform!
  const deckGroup = new THREE.Group();
  deckGroup.position.set(CASSETTE_DECK.cx + 0.16, 0, CASSETTE_DECK.cz + 0.07);
  deckGroup.rotation.y = -0.14;
  dioramaRoot.add(deckGroup);

  deckGroup.add(makeContactDecal(1.22, 0.68, 0.48, 0.003));

  // Corner rubber isolation feet
  const deckFootGeo = registerGeo(new THREE.CylinderGeometry(0.06, 0.065, 0.028, 12));
  for (const [fx, fz] of [
    [-0.96, -0.4],
    [0.96, -0.4],
    [-0.96, 0.4],
    [0.96, 0.4],
  ]) {
    const df = new THREE.Mesh(deckFootGeo, rubberFootMat);
    df.position.set(fx, 0.014, fz);
    deckGroup.add(df);
  }

  // Chamfered machined metal body (wide left/right shoulders keep VU meter & controls clear of J-card)
  const deckChassis = new THREE.Mesh(
    registerGeo(createRoundedBevelBox(2.24, 0.21, 1.06, 0.075, 0.018)),
    deckBodyMat,
  );
  deckChassis.position.y = 0.115;
  deckChassis.castShadow = true;
  deckChassis.receiveShadow = true;
  deckGroup.add(deckChassis);

  // Brushed anodized top faceplate
  const faceplate = new THREE.Mesh(
    registerGeo(createRoundedBevelBox(2.16, 0.024, 0.98, 0.06, 0.006)),
    deckFaceMat,
  );
  faceplate.position.y = 0.222;
  faceplate.receiveShadow = true;
  deckGroup.add(faceplate);

  // Customizable cassette shell
  let shellColorHex = initialPatch.shellColor || '#b8924a';
  const shellMat = registerMat(
    new THREE.MeshPhysicalNodeMaterial({
      color: shellColorHex,
      roughness: 0.34,
      metalness: 0.22,
      clearcoat: 0.45,
      clearcoatRoughness: 0.25,
    }),
  );
  const shellMesh = new THREE.Mesh(
    registerGeo(createRoundedBevelBox(1.5, 0.12, 0.9, 0.04, 0.01)),
    shellMat,
  );
  shellMesh.position.set(0, 0.28, -0.05);
  shellMesh.castShadow = true;
  shellMesh.receiveShadow = true;
  deckGroup.add(shellMesh);

  // Recessed dark tape bay
  const windowBed = new THREE.Mesh(
    registerGeo(new THREE.BoxGeometry(1.16, 0.032, 0.48)),
    darkCavityMat,
  );
  windowBed.position.set(0, 0.334, -0.22);
  deckGroup.add(windowBed);

  // Twin spinning slotted cassette reels (kept 100% unobstructed)
  const reelLeft = buildCassetteReel(
    0.165,
    reelToothMat,
    tapeOxideMat,
    darkCavityMat,
    reelSplineMat,
    ownedGeometries,
  );
  reelLeft.position.set(-0.27, 0.355, -0.22);
  deckGroup.add(reelLeft);
  const reelRight = buildCassetteReel(
    0.165,
    reelToothMat,
    tapeOxideMat,
    darkCavityMat,
    reelSplineMat,
    ownedGeometries,
  );
  reelRight.position.set(0.27, 0.355, -0.22);
  deckGroup.add(reelRight);

  // Visible dark magnetic tape ribbon path: L spool -> guide pin L -> head block -> capstan/pinch roller -> guide pin R -> R spool
  const guidePinGeo = registerGeo(new THREE.CylinderGeometry(0.018, 0.018, 0.072, 14));
  const pinL = new THREE.Mesh(guidePinGeo, steelMat);
  pinL.position.set(-0.49, 0.365, -0.05);
  deckGroup.add(pinL);
  const pinR = new THREE.Mesh(guidePinGeo, steelMat);
  pinR.position.set(0.49, 0.365, -0.05);
  deckGroup.add(pinR);

  // Stainless magnetic tape head block
  const headBlock = new THREE.Mesh(
    registerGeo(new THREE.BoxGeometry(0.14, 0.068, 0.07)),
    steelMat,
  );
  headBlock.position.set(0.0, 0.362, -0.035);
  deckGroup.add(headBlock);

  // Capstan pin + neoprene pinch roller
  const capstan = new THREE.Mesh(
    registerGeo(new THREE.CylinderGeometry(0.012, 0.012, 0.078, 12)),
    steelMat,
  );
  capstan.position.set(0.22, 0.368, -0.042);
  deckGroup.add(capstan);
  const pinchRoller = new THREE.Mesh(
    registerGeo(new THREE.CylinderGeometry(0.032, 0.032, 0.056, 16)),
    rubberFootMat,
  );
  pinchRoller.position.set(0.22, 0.362, -0.088);
  deckGroup.add(pinchRoller);

  // Ribbon segments threading cleanly around the spools and guides
  addTapeRibbonSegment(deckGroup, -0.45, -0.22, -0.49, -0.05, 0.355, 0.036, tapeRibbonMat, ownedGeometries);
  addTapeRibbonSegment(deckGroup, -0.49, -0.05, -0.07, -0.025, 0.355, 0.036, tapeRibbonMat, ownedGeometries);
  addTapeRibbonSegment(deckGroup, -0.07, -0.025, 0.07, -0.025, 0.355, 0.036, tapeRibbonMat, ownedGeometries);
  addTapeRibbonSegment(deckGroup, 0.07, -0.025, 0.22, -0.056, 0.355, 0.036, tapeRibbonMat, ownedGeometries);
  addTapeRibbonSegment(deckGroup, 0.22, -0.056, 0.49, -0.05, 0.355, 0.036, tapeRibbonMat, ownedGeometries);
  addTapeRibbonSegment(deckGroup, 0.49, -0.05, 0.45, -0.22, 0.355, 0.036, tapeRibbonMat, ownedGeometries);

  // Flush hinged clear acrylic tape bay cover with machined stainless frame & rear hinge knuckles
  // (keeps water basin rim and twin spools 100% unobstructed from every camera angle)
  const hingeGeo = registerGeo(new THREE.CylinderGeometry(0.018, 0.018, 0.095, 14));
  hingeGeo.rotateZ(Math.PI / 2);
  for (const hx of [-0.38, 0.38]) {
    const knuckle = new THREE.Mesh(hingeGeo, steelMat);
    knuckle.position.set(hx, 0.365, -0.472);
    deckGroup.add(knuckle);
  }
  const coverFrameZ = -0.22;
  const coverFrameY = 0.398;
  const frameRailLong = registerGeo(new THREE.BoxGeometry(1.2, 0.014, 0.02));
  const frameRailShort = registerGeo(new THREE.BoxGeometry(0.02, 0.014, 0.5));
  const frameBack = new THREE.Mesh(frameRailLong, steelMat);
  frameBack.position.set(0, coverFrameY, coverFrameZ - 0.24);
  deckGroup.add(frameBack);
  const frameFront = new THREE.Mesh(frameRailLong, steelMat);
  frameFront.position.set(0, coverFrameY, coverFrameZ + 0.24);
  deckGroup.add(frameFront);
  const frameLeft = new THREE.Mesh(frameRailShort, steelMat);
  frameLeft.position.set(-0.59, coverFrameY, coverFrameZ);
  deckGroup.add(frameLeft);
  const frameRight = new THREE.Mesh(frameRailShort, steelMat);
  frameRight.position.set(0.59, coverFrameY, coverFrameZ);
  deckGroup.add(frameRight);

  const dustCoverMat = registerMat(
    new THREE.MeshPhysicalNodeMaterial({
      color: '#f2f0ea',
      transparent: true,
      opacity: 0.065,
      roughness: 0.04,
      clearcoat: 1.0,
      clearcoatRoughness: 0.03,
      depthWrite: false,
    }),
  );
  const dustGlass = new THREE.Mesh(
    registerGeo(new THREE.PlaneGeometry(1.16, 0.46)),
    dustCoverMat,
  );
  dustGlass.rotation.x = -Math.PI / 2;
  dustGlass.position.set(0, coverFrameY + 0.002, coverFrameZ);
  deckGroup.add(dustGlass);

  // Left Deck Shoulder: Elevated Illuminated Analog VU Meter pod (clearly visible outside J-card)
  const vuGroup = new THREE.Group();
  vuGroup.position.set(-0.95, 0.3, -0.16);
  vuGroup.rotation.x = -0.42;
  deckGroup.add(vuGroup);

  const vuPodBase = new THREE.Mesh(
    registerGeo(new THREE.BoxGeometry(0.28, 0.095, 0.22)),
    deckBodyMat,
  );
  vuPodBase.position.set(-0.95, 0.255, -0.18);
  vuPodBase.castShadow = false;
  deckGroup.add(vuPodBase);

  const vuBezel = new THREE.Mesh(
    registerGeo(new THREE.BoxGeometry(0.27, 0.052, 0.195)),
    deckBodyMat,
  );
  vuGroup.add(vuBezel);

  const vuTex = makeVuMeterTexture();
  const vuDialMat = registerMat(
    new THREE.MeshStandardNodeMaterial({
      map: vuTex,
      roughness: 0.36,
      metalness: 0.05,
      emissive: new THREE.Color('#ffd37d'),
      emissiveMap: vuTex,
      emissiveIntensity: 0.72,
    }),
  );
  const vuDial = new THREE.Mesh(registerGeo(new THREE.PlaneGeometry(0.23, 0.15)), vuDialMat);
  vuDial.rotation.x = -Math.PI / 2;
  vuDial.position.y = 0.027;
  vuGroup.add(vuDial);

  // Live VU meter needle pivot
  const vuNeedlePivot = new THREE.Group();
  vuNeedlePivot.position.set(0, 0.0295, 0.062);
  vuGroup.add(vuNeedlePivot);
  const vuNeedleMesh = new THREE.Mesh(
    registerGeo(new THREE.BoxGeometry(0.008, 0.004, 0.125)),
    registerMat(new THREE.MeshBasicNodeMaterial({ color: '#1f1812' })),
  );
  vuNeedleMesh.position.z = -0.06;
  vuNeedlePivot.add(vuNeedleMesh);

  // Record / Play LED indicator seated inside machined brass collar on left shoulder
  const ledBezel = new THREE.Mesh(
    registerGeo(new THREE.CylinderGeometry(0.048, 0.056, 0.022, 16)),
    stageMats.metalDark,
  );
  ledBezel.position.set(-0.95, 0.242, 0.19);
  deckGroup.add(ledBezel);
  darkMetalMeshes.push(ledBezel);

  const ledGlowU = uniform(0.8);
  const ledColorU = uniform(new THREE.Color('#c9983a'));
  const ledMat = registerMat(
    new THREE.MeshStandardNodeMaterial({
      color: '#2b2520',
      roughness: 0.2,
    }),
  );
  ledMat.emissiveNode = ledColorU.mul(ledGlowU).mul(2.1);
  const ledMesh = new THREE.Mesh(registerGeo(new THREE.SphereGeometry(0.038, 14, 10)), ledMat);
  ledMesh.position.set(-0.95, 0.258, 0.19);
  deckGroup.add(ledMesh);

  // Right Deck Shoulder: Knurled Machined Gain Knob
  const knobGroup = new THREE.Group();
  knobGroup.position.set(0.95, 0.268, -0.2);
  deckGroup.add(knobGroup);
  const knobCore = new THREE.Mesh(
    registerGeo(new THREE.CylinderGeometry(0.072, 0.076, 0.072, 24)),
    stageMats.metalPrimary,
  );
  knobCore.castShadow = false;
  knobGroup.add(knobCore);
  primaryMetalMeshes.push(knobCore);

  const knurlGeo = registerGeo(new THREE.BoxGeometry(0.011, 0.068, 0.018));
  for (let i = 0; i < 14; i++) {
    const a = (i / 14) * Math.PI * 2;
    const ridge = new THREE.Mesh(knurlGeo, stageMats.metalDark);
    ridge.position.set(Math.cos(a) * 0.072, 0, Math.sin(a) * 0.072);
    ridge.rotation.y = -a;
    knobGroup.add(ridge);
    darkMetalMeshes.push(ridge);
  }
  const knobTick = new THREE.Mesh(
    registerGeo(new THREE.BoxGeometry(0.01, 0.008, 0.044)),
    reelToothMat,
  );
  knobTick.position.set(0, 0.037, -0.025);
  knobGroup.add(knobTick);

  // Right Deck Shoulder: 3 Recessed Tactile Transport Keys (PLAY / STOP / REC)
  const keyColors = ['#d8d2c4', '#403c37', '#a8362a'];
  const keyGeo = registerGeo(new THREE.BoxGeometry(0.115, 0.034, 0.088));
  keyColors.forEach((hex, idx) => {
    const km = registerMat(
      new THREE.MeshStandardNodeMaterial({ color: hex, roughness: 0.36, metalness: 0.22 }),
    );
    const keyMesh = new THREE.Mesh(keyGeo, km);
    keyMesh.position.set(0.95, 0.244, 0.04 + idx * 0.13);
    keyMesh.castShadow = false;
    deckGroup.add(keyMesh);
  });

  // Angled J-card label mesh (front apron below tape window) — EXACT placement preserved for HtmlInCanvasController!
  const jcardW = 1.48;
  const jcardH = 0.56;
  const jcardTextureBundle = makeFallbackJCardTexture(
    initialPatch.title,
    initialPatch.subtitle,
    shellColorHex,
  );
  const jcardGeo = registerGeo(new THREE.PlaneGeometry(jcardW, jcardH));
  const jcardMat = registerMat(
    new THREE.MeshStandardNodeMaterial({
      map: jcardTextureBundle.texture,
      roughness: 0.85,
      metalness: 0.02,
    }),
  );
  const jcardMesh = new THREE.Mesh(jcardGeo, jcardMat);
  jcardMesh.position.set(0.0, 0.34, 0.35);
  jcardMesh.rotation.x = -0.38;
  deckGroup.add(jcardMesh);

  // Tag interactive cassette deck meshes (excluding jcardMesh so HTML-in-Canvas clicks stay pure!)
  tagSubtree(deckChassis, 'deck');
  tagSubtree(faceplate, 'deck');
  tagSubtree(shellMesh, 'deck');
  tagSubtree(reelLeft, 'deck');
  tagSubtree(reelRight, 'deck');
  tagSubtree(knobGroup, 'deck');
  interactiveMeshes.push(deckChassis, faceplate, shellMesh, reelLeft, reelRight, knobGroup);

  // 8. Tactile 3D Hand Contact Ring / Brass Stylus Halo (visible when pointer pressed in hand mode)
  const handHalo = new THREE.Group();
  handHalo.visible = false;
  const haloRingMat = registerMat(
    new THREE.MeshBasicNodeMaterial({
      color: '#e5b85c',
      transparent: true,
      opacity: 0.78,
      depthWrite: false,
    }),
  );
  const haloRing = new THREE.Mesh(
    registerGeo(new THREE.TorusGeometry(0.18, 0.014, 10, 32)),
    haloRingMat,
  );
  haloRing.rotation.x = Math.PI / 2;
  handHalo.add(haloRing);

  const haloGlowMat = registerMat(
    new THREE.MeshBasicNodeMaterial({
      color: '#f5ce7a',
      transparent: true,
      opacity: 0.22,
      depthWrite: false,
    }),
  );
  const haloGlow = new THREE.Mesh(registerGeo(new THREE.CircleGeometry(0.24, 28)), haloGlowMat);
  haloGlow.rotation.x = -Math.PI / 2;
  handHalo.add(haloGlow);
  handHalo.renderOrder = 10;
  dioramaRoot.add(handHalo);

  // 9. Dynamic Token Geometries, Cat's-Eye Swirl Cores, Foley Wax Seals & Contact AO Shadows
  const tokenGeos: Record<AcousticMaterial, THREE.BufferGeometry> = {
    glass: registerGeo(new THREE.SphereGeometry(0.18, 24, 18)),
    porcelain: registerGeo(new THREE.SphereGeometry(0.2, 24, 18)),
    wood: registerGeo(createRoundedBevelBox(0.34, 0.26, 0.34, 0.04, 0.02)),
    brass: registerGeo(new THREE.SphereGeometry(0.19, 24, 18)),
    raindrop: registerGeo(new THREE.SphereGeometry(0.105, 16, 12)),
    foley: registerGeo(new THREE.CylinderGeometry(0.21, 0.21, 0.088, 28)),
  };
  tokenGeos.porcelain.scale(1.0, 0.86, 1.0);
  tokenGeos.raindrop.scale(0.82, 1.38, 0.82);

  const catEyeGeo = registerGeo(new THREE.TorusKnotGeometry(0.068, 0.022, 36, 8, 2, 3));
  catEyeGeo.scale(1.0, 0.65, 1.0);
  const foleyRimGeo = registerGeo(new THREE.TorusGeometry(0.165, 0.018, 10, 28));
  foleyRimGeo.rotateX(Math.PI / 2);
  const foleyBossGeo = registerGeo(new THREE.CylinderGeometry(0.095, 0.11, 0.026, 20));
  const foleyStampMat = registerMat(
    new THREE.MeshPhysicalNodeMaterial({
      color: '#a85a1c',
      roughness: 0.28,
      metalness: 0.38,
      clearcoat: 0.72,
    }),
  );

  // Pooled cat's-eye marble swirl core materials & contact AO shadow material free-list (zero churn per drop)
  const catEyeCoreMats = MARBLE_SWIRL_COLORS.map((hueHex) =>
    registerMat(
      new THREE.MeshStandardNodeMaterial({
        color: hueHex,
        roughness: 0.26,
        metalness: 0.15,
        emissive: new THREE.Color(hueHex),
        emissiveIntensity: 0.22,
      }),
    ),
  );
  const shadowMatPool: THREE.MeshBasicNodeMaterial[] = [];

  const tokenGroup = new THREE.Group();
  dioramaRoot.add(tokenGroup);
  const tokenShadowGroup = new THREE.Group();
  dioramaRoot.add(tokenShadowGroup);
  const tokenVisuals = new Map<string, TokenVisual>();

  // Remote peer wooden stylus pins
  const peerGroup = new THREE.Group();
  dioramaRoot.add(peerGroup);
  const peerVisuals = new Map<string, PeerVisual>();
  const pinShaftGeo = registerGeo(new THREE.ConeGeometry(0.065, 0.48, 12));
  pinShaftGeo.rotateX(Math.PI);
  const pinKnobGeo = registerGeo(new THREE.SphereGeometry(0.095, 14, 10));

  function syncPeers(cursors: PeerCursor[]): void {
    const aliveIds = new Set<string>();
    for (const c of cursors) {
      aliveIds.add(c.peerId);
      let pv = peerVisuals.get(c.peerId);
      if (!pv) {
        const g = new THREE.Group();
        const pinMat = new THREE.MeshStandardNodeMaterial({
          color: c.color || '#b8563c',
          roughness: 0.42,
          metalness: 0.1,
        });
        const shaft = new THREE.Mesh(pinShaftGeo, pinMat);
        shaft.position.y = 0.24;
        shaft.castShadow = true;
        g.add(shaft);
        const knob = new THREE.Mesh(pinKnobGeo, pinMat);
        knob.position.y = 0.52;
        knob.castShadow = true;
        g.add(knob);
        peerGroup.add(g);
        pv = { group: g, pinMat, targetX: c.x, targetZ: c.z, active: c.active };
        peerVisuals.set(c.peerId, pv);
      }
      pv.pinMat.color.set(c.color || '#b8563c');
      pv.targetX = c.x;
      pv.targetZ = c.z;
      pv.active = c.active;
      pv.group.visible = c.active;
    }

    for (const [id, pv] of peerVisuals) {
      if (!aliveIds.has(id)) {
        peerGroup.remove(pv.group);
        pv.pinMat.dispose();
        peerVisuals.delete(id);
      }
    }
  }

  // Deterministic Tabletop Physics engine
  const physics = new TabletopPhysics();
  physics.setEnvironment(currentEnv);

  let activeMaterial: AcousticMaterial = initialPatch.activeMaterial || 'glass';
  let tapeState: TapeParams = { ...initialPatch.tape };
  let isRecording = false;
  let orbitMode = false;
  let currentTitle = initialPatch.title;
  let currentSubtitle = initialPatch.subtitle;
  let tiltTargetX = 0;
  let tiltTargetZ = 0;
  let tiltCurrentX = 0;
  let tiltCurrentZ = 0;
  let interacted = false;

  // Audio-reactive VU & atmosphere state
  let audioLevelRms = 0;
  let collisionEnergy = 0;
  let smoothedAudioEnergy = 0;
  let vuNeedleAngle = -0.66;

  // Cached lighting targets so steady-state frames skip hex parsing & light mutations
  const targetBgColor = new THREE.Color();
  const targetFogColor = new THREE.Color();
  const targetFloorColor = new THREE.Color();
  const targetKeyColor = new THREE.Color();
  const targetHemiSky = new THREE.Color();
  const targetHemiGround = new THREE.Color();
  const targetRimColor = new THREE.Color();
  const targetKeyPos = new THREE.Vector3();
  const targetRimPos = new THREE.Vector3();
  let targetFogNear = 16;
  let targetFogFar = 38;
  let targetKeyIntensity = 2.5;
  let targetHemiIntensity = 0.92;
  let targetRimIntensity = 0.85;
  let targetEnvIntensity = 0.95;
  let targetExposure = 1.0;
  let lightingLerpRemaining = 0;

  function syncLightingTargets(durationSec = 1.1): void {
    const prof = environmentBackdrop.lighting[currentTheme];
    targetBgColor.set(prof.bg);
    targetFogColor.set(prof.fog);
    targetFloorColor.set(prof.floor);
    targetKeyColor.set(prof.keyColor);
    targetHemiSky.set(prof.hemiSky);
    targetHemiGround.set(prof.hemiGround);
    targetRimColor.set(prof.rimColor);
    targetKeyPos.set(...prof.keyPos);
    targetRimPos.set(...prof.rimPos);
    targetFogNear = prof.fogNear;
    targetFogFar = prof.fogFar;
    targetKeyIntensity = prof.keyIntensity;
    targetHemiIntensity = prof.hemiIntensity;
    targetRimIntensity = prof.rimIntensity;
    targetEnvIntensity = prof.envIntensity;
    targetExposure = prof.exposure;
    lightingLerpRemaining = durationSec;
  }

  function applyLightingInstant(): void {
    syncLightingTargets(0);
    activeBg.copy(targetBgColor);
    activeFog.copy(targetFogColor);
    (scene.background as THREE.Color).copy(activeBg);
    const fog = scene.fog as THREE.Fog;
    fog.color.copy(activeFog);
    fog.near = targetFogNear;
    fog.far = targetFogFar;
    floorMat.color.copy(targetFloorColor);
    keyLight.color.copy(targetKeyColor);
    keyLight.intensity = targetKeyIntensity;
    keyLight.position.copy(targetKeyPos);
    hemiLight.color.copy(targetHemiSky);
    hemiLight.groundColor.copy(targetHemiGround);
    hemiLight.intensity = targetHemiIntensity;
    rimLight.color.copy(targetRimColor);
    rimLight.intensity = targetRimIntensity;
    rimLight.position.copy(targetRimPos);
    scene.environmentIntensity = targetEnvIntensity;
    renderer.toneMappingExposure = targetExposure;
    scene.environment = hdriCache.getEnvironmentMap(currentEnv, currentTheme);
  }
  applyLightingInstant();

  // Swaps HDRI IBL, PBR materials, token materials, shadow map resolution, DPR, and backdrop
  let lowFpsStreak = 0;
  let highFpsStreak = 0;
  let skipAdaptiveTicks = 4;

  function applyEnvironmentAndQuality(
    nextEnv: EnvironmentId,
    nextQuality: RenderQuality,
    forceRebuild = false,
  ): void {
    if (!forceRebuild && nextEnv === currentEnv && nextQuality === currentQuality) return;

    const qualityChanged = nextQuality !== currentQuality;
    const oldStageMats = stageMats;
    const oldTokenMats = tokenMats;
    const oldWaterMat = activeWaterMat;
    const oldChimeMats = activeChimeMats;
    const oldBackdrop = environmentBackdrop;

    currentEnv = nextEnv;
    currentQuality = nextQuality;
    telemetry.environment = currentEnv;
    telemetry.quality = currentQuality;

    if (qualityChanged) {
      syncShadowMapResolution(currentQuality);
      currentDpr = getTargetMaxDpr(currentQuality);
      renderer.setPixelRatio(currentDpr);
      lowFpsStreak = 0;
      highFpsStreak = 0;
      skipAdaptiveTicks = 4;
      syncSize();
    }

    // Build new materials & backdrop
    stageMats = createEnvironmentMaterials(currentEnv, currentQuality, {
      bowlGlow: bowlGlowU,
      prismGlow: prismGlowU,
      cedarGlow: cedarGlowU,
    });
    tokenMats = createLifelikeTokenMaterials(currentQuality);
    activeWaterMat = stageMats.water(
      waterTimeUniform,
      rippleUniforms,
      WATER_BASIN.rx,
      WATER_BASIN.rz,
    );
    activeChimeMats = chimePivots.map((cp) => stageMats.chimeTube(cp.glowUniform));

    // Rebind stage meshes
    plinthMesh.material = stageMats.plinth;
    trimBand.material = stageMats.trim;
    subPlinth.material = stageMats.subPlinth;
    railBack.material = stageMats.rail;
    railFront.material = stageMats.rail;
    railLeft.material = stageMats.rail;
    railRight.material = stageMats.rail;
    for (const fm of footMeshes) fm.material = stageMats.metalPrimary;
    for (const pm of primaryMetalMeshes) pm.material = stageMats.metalPrimary;
    for (const dm of darkMetalMeshes) dm.material = stageMats.metalDark;

    basinBed.material = stageMats.basinBed;
    rimMesh.material = stageMats.ceramicRim;
    waterMesh.material = activeWaterMat;

    chimePivots.forEach((cp, idx) => {
      cp.tube.material = activeChimeMats[idx];
    });

    bowlMesh.material = stageMats.bowl;
    bowlLip.material = stageMats.bowlLip;
    bowlCoaster.material = stageMats.coaster;
    cushionPad.material = stageMats.coaster;

    prismBody.material = stageMats.prism;
    prismCap.material = stageMats.prism;
    cedarBody.material = stageMats.cedarBox;

    // Update live token outer materials while preserving inner cat's-eye cores
    for (const tv of tokenVisuals.values()) {
      tv.outerMesh.material = tokenMats[tv.material];
    }

    // Swap surrounding architectural/natural backdrop
    environmentBackdrop = buildEnvironmentBackdrop(currentEnv, currentQuality);
    scene.add(environmentBackdrop.group);
    scene.remove(oldBackdrop.group);
    oldBackdrop.dispose();

    // Update physics tuning, lighting transition targets + HDRI IBL map
    physics.setEnvironment(currentEnv);
    syncLightingTargets(1.1);
    scene.environment = hdriCache.getEnvironmentMap(currentEnv, currentTheme);

    // Dispose retired materials cleanly
    oldWaterMat.dispose();
    oldChimeMats.forEach((m) => m.dispose());
    oldStageMats.dispose();
    disposeTokenMaterialRecord(oldTokenMats);
  }

  // Spherical damped camera orbit state
  const defaultCamera =
    mode === 'hero'
      ? { az: 0.42, el: 0.56, dist: 12.6, tx: -0.65, ty: 0.16, tz: 0.25 }
      : { az: 0.36, el: 0.62, dist: 11.8, tx: 0.0, ty: 0.12, tz: 0.12 };

  let targetAz = defaultCamera.az;
  let targetEl = defaultCamera.el;
  let targetDist = defaultCamera.dist;
  let camAz = defaultCamera.az;
  let camEl = defaultCamera.el;
  let camDist = defaultCamera.dist;
  const camTarget = new THREE.Vector3(defaultCamera.tx, defaultCamera.ty, defaultCamera.tz);

  function updateCameraTransform(): void {
    const cosEl = Math.cos(camEl);
    camera.position.set(
      camTarget.x + Math.sin(camAz) * cosEl * camDist,
      camTarget.y + Math.sin(camEl) * camDist,
      camTarget.z + Math.cos(camAz) * cosEl * camDist,
    );
    camera.lookAt(camTarget);
  }
  updateCameraTransform();

  function refreshJCardFallback(): void {
    drawJCardCanvas(
      jcardTextureBundle.ctx,
      jcardTextureBundle.canvas.width,
      jcardTextureBundle.canvas.height,
      currentTitle,
      currentSubtitle,
      shellColorHex,
    );
    jcardTextureBundle.texture.needsUpdate = true;
  }

  function applyPatch(patch: DioramaPatch): void {
    const targetEnv = getEnvironmentSpec(patch.environment).id;
    if (targetEnv !== currentEnv) {
      applyEnvironmentAndQuality(targetEnv, currentQuality);
      applyLightingInstant();
    }
    physics.clearTokens();
    physics.setTape(patch.tape);
    tapeState = { ...patch.tape };
    activeMaterial = patch.activeMaterial || 'glass';
    shellColorHex = patch.shellColor || '#b8924a';
    currentTitle = patch.title;
    currentSubtitle = patch.subtitle;
    shellMat.color.set(shellColorHex);
    refreshJCardFallback();

    for (const t of patch.tokens) {
      physics.spawnToken({
        ...t,
        initialHeight: 0.22 + (t.material === 'raindrop' ? 0.9 : 0.15),
      });
    }
  }
  applyPatch(initialPatch);

  function estimateSurfaceY(x: number, z: number): number {
    const wx = (x - WATER_BASIN.cx) / WATER_BASIN.rx;
    const wz = (z - WATER_BASIN.cz) / WATER_BASIN.rz;
    if (wx * wx + wz * wz <= 1.0) return 0.056;
    if (
      Math.abs(x - CEDAR_BOX.cx) <= CEDAR_BOX.hw &&
      Math.abs(z - CEDAR_BOX.cz) <= CEDAR_BOX.hd
    ) {
      return CEDAR_BOX.height;
    }
    const bx = x - PORCELAIN_BOWL.cx;
    const bz = z - PORCELAIN_BOWL.cz;
    if (bx * bx + bz * bz <= (PORCELAIN_BOWL.r - 0.14) ** 2) return PORCELAIN_BOWL.innerY + 0.032;
    return 0;
  }

  function createTokenVisual(t: TokenBody): TokenVisual {
    const group = new THREE.Group();
    const outerMesh = new THREE.Mesh(tokenGeos[t.material], tokenMats[t.material]);
    outerMesh.castShadow = t.material !== 'raindrop';
    outerMesh.receiveShadow = true;
    group.add(outerMesh);

    const extraMeshes: THREE.Mesh[] = [];
    const extraMats: THREE.Material[] = [];

    // Internal opaque cat's-eye swirl core visible cleanly through refractive glass marble (pooled material)
    if (t.material === 'glass') {
      const coreMat = catEyeCoreMats[hashString(t.id) % catEyeCoreMats.length];
      const coreMesh = new THREE.Mesh(catEyeGeo, coreMat);
      coreMesh.rotation.set(hashString(t.id) * 0.01, hashString(t.id) * 0.03, 0.4);
      group.add(coreMesh);
      extraMeshes.push(coreMesh);
    }

    // Stamped brass/amber wax seal rim & raised center boss on foley discs
    if (t.material === 'foley') {
      const rim = new THREE.Mesh(foleyRimGeo, foleyStampMat);
      rim.position.y = 0.044;
      group.add(rim);
      const boss = new THREE.Mesh(foleyBossGeo, foleyStampMat);
      boss.position.y = 0.048;
      group.add(boss);
      extraMeshes.push(rim, boss);
    }

    tagSubtree(group, 'token', { tokenId: t.id });
    tokenGroup.add(group);

    // Height-reactive radial contact AO shadow disc underneath token (pooled material free-list)
    let shadowMat = shadowMatPool.pop();
    if (!shadowMat) {
      shadowMat = new THREE.MeshBasicNodeMaterial({
        map: contactShadowTex,
        transparent: true,
        opacity: 0.44,
        depthWrite: false,
      });
    }
    shadowMat.opacity = t.material === 'raindrop' ? 0.16 : 0.44;
    const shadowMesh = new THREE.Mesh(contactDecalGeo, shadowMat);
    shadowMesh.renderOrder = 2;
    tokenShadowGroup.add(shadowMesh);

    return {
      group,
      outerMesh,
      shadowMesh,
      shadowMat,
      extraMeshes,
      extraMats,
      material: t.material,
      lastUpdated: 0,
    };
  }

  function syncTokenVisuals(tokens: readonly TokenBody[], frameId: number): void {
    for (const t of tokens) {
      let tv = tokenVisuals.get(t.id);
      if (!tv) {
        tv = createTokenVisual(t);
        tokenVisuals.set(t.id, tv);
      }
      tv.group.position.set(t.x, t.y, t.z);
      tv.group.rotation.set(t.rotX, 0, t.rotZ);

      const groundY = estimateSurfaceY(t.x, t.z);
      const bounceHeight = Math.max(0, t.y - groundY - t.radius);
      const baseShadowR = t.radius * 1.48;
      const spread = 1 + bounceHeight * 0.65;
      tv.shadowMesh.position.set(t.x, groundY + 0.004, t.z);
      tv.shadowMesh.scale.set(baseShadowR * spread, 1, baseShadowR * spread);
      const baseOp = t.material === 'raindrop' ? 0.16 : 0.46;
      tv.shadowMat.opacity = Math.max(0.06, baseOp - bounceHeight * 0.28);

      tv.lastUpdated = frameId;
    }

    for (const [id, tv] of tokenVisuals) {
      if (tv.lastUpdated !== frameId) {
        tokenGroup.remove(tv.group);
        tokenShadowGroup.remove(tv.shadowMesh);
        shadowMatPool.push(tv.shadowMat);
        for (const m of tv.extraMats) m.dispose();
        tokenVisuals.delete(id);
      }
    }
  }

  // Cached canvas bounding rect to eliminate per-frame / per-pointer layout thrashing
  let cachedRect = { left: 0, top: 0, width: 1, height: 1 };
  function updateCachedRect(): void {
    const r = canvas.getBoundingClientRect();
    cachedRect = {
      left: r.left,
      top: r.top,
      width: Math.max(1, r.width),
      height: Math.max(1, r.height),
    };
  }

  // Projection helpers for Chrome 157 HTML-in-Canvas J-card alignment
  const tmpCorner = new THREE.Vector3();
  function computeJCardQuad(
    cssW: number,
    cssH: number,
  ): [ScreenPoint, ScreenPoint, ScreenPoint, ScreenPoint] | null {
    if (cssW <= 0 || cssH <= 0) return null;
    jcardMesh.updateWorldMatrix(true, false);
    camera.updateMatrixWorld();

    const hw = jcardW / 2;
    const hh = jcardH / 2;
    const localCorners: Array<[number, number, number]> = [
      [-hw, hh, 0.004], // TL
      [hw, hh, 0.004], // TR
      [hw, -hh, 0.004], // BR
      [-hw, -hh, 0.004], // BL
    ];

    const out: ScreenPoint[] = [];
    for (const [lx, ly, lz] of localCorners) {
      tmpCorner.set(lx, ly, lz).applyMatrix4(jcardMesh.matrixWorld).project(camera);
      if (!Number.isFinite(tmpCorner.x) || !Number.isFinite(tmpCorner.y) || tmpCorner.z > 1) {
        return null;
      }
      out.push({
        x: (tmpCorner.x * 0.5 + 0.5) * cssW,
        y: (-tmpCorner.y * 0.5 + 0.5) * cssH,
      });
    }
    return out as [ScreenPoint, ScreenPoint, ScreenPoint, ScreenPoint];
  }

  function getJCardMVP(cssW: number, cssH: number): JCardProjection | null {
    const quad = computeJCardQuad(cssW, cssH);
    if (!quad) return null;
    const matrix = computeQuadTransformMatrix(220, 120, quad) ?? new DOMMatrix();
    const minX = Math.min(...quad.map((p) => p.x));
    const maxX = Math.max(...quad.map((p) => p.x));
    const minY = Math.min(...quad.map((p) => p.y));
    const maxY = Math.max(...quad.map((p) => p.y));
    const visible = maxX >= -20 && minX <= cssW + 20 && maxY >= -20 && minY <= cssH + 20;
    return { visible, matrix, quad };
  }

  // True 3D Multi-Object Raycasting & Tactile "Mouse as My Hand" Interaction
  const raycaster = new THREE.Raycaster();
  const pointerNdc = new THREE.Vector2();
  const raycastTargets: THREE.Object3D[] = [];
  let isPointerDown = false;
  let isOrbitDragging = false;
  let lastPointerX = 0;
  let lastPointerY = 0;
  let lastHitX: number | null = null;
  let lastHitZ: number | null = null;
  let lastDragNow = performance.now();
  let lastHoverTs = 0;
  let reelAngle = 0;

  function notifyFirstInteraction(): void {
    if (!interacted) {
      interacted = true;
      options.onFirstInteraction?.();
    }
  }

  function resolveHitMetadata(obj: THREE.Object3D): {
    target: HandHitTarget;
    chimeIndex?: number;
    tokenId?: string;
  } {
    let cur: THREE.Object3D | null = obj;
    while (cur) {
      const target = cur.userData?.hitTarget as HandHitTarget | undefined;
      if (target) {
        return {
          target,
          chimeIndex: cur.userData?.chimeIndex as number | undefined,
          tokenId: cur.userData?.tokenId as string | undefined,
        };
      }
      cur = cur.parent;
    }
    return { target: 'table' };
  }

  function raycastStage(
    clientX: number,
    clientY: number,
    planeOnly = false,
  ): RaycastHitInfo | null {
    if (cachedRect.width <= 0 || cachedRect.height <= 0) return null;
    pointerNdc.x = ((clientX - cachedRect.left) / cachedRect.width) * 2 - 1;
    pointerNdc.y = -((clientY - cachedRect.top) / cachedRect.height) * 2 + 1;
    raycaster.setFromCamera(pointerNdc, camera);

    if (!planeOnly) {
      raycastTargets.length = 0;
      for (let i = 0; i < interactiveMeshes.length; i++) {
        raycastTargets.push(interactiveMeshes[i]);
      }
      for (let i = 0; i < tokenGroup.children.length; i++) {
        raycastTargets.push(tokenGroup.children[i]);
      }
      const propHits = raycaster.intersectObjects(raycastTargets, true);
      if (propHits.length > 0) {
        const first = propHits[0];
        const meta = resolveHitMetadata(first.object);
        return {
          x: first.point.x,
          y: first.point.y,
          z: first.point.z,
          target: meta.target,
          chimeIndex: meta.chimeIndex,
          tokenId: meta.tokenId,
        };
      }
    }

    const planeHits = raycaster.intersectObject(hitPlane, false);
    if (planeHits.length === 0) return null;
    const pt = planeHits[0].point;
    return { x: pt.x, y: pt.y, z: pt.z, target: 'table' };
  }

  function updateHandHalo(hit: RaycastHitInfo | null, speedNorm = 0.2): void {
    if (!hit || !isPointerDown || isOrbitDragging) {
      handHalo.visible = false;
      return;
    }
    const baseSurfaceY = estimateSurfaceY(hit.x, hit.z);
    const haloY =
      hit.target === 'chime' || hit.target === 'prism' || hit.target === 'deck'
        ? Math.max(baseSurfaceY + 0.03, Math.min(hit.y + 0.02, 0.56))
        : baseSurfaceY + 0.022;
    handHalo.position.set(hit.x, haloY, hit.z);
    const s = 0.92 + speedNorm * 0.42;
    handHalo.scale.set(s, 1, s);
    haloRingMat.opacity = 0.62 + speedNorm * 0.28;
    haloGlowMat.opacity = 0.16 + speedNorm * 0.2;
    handHalo.visible = true;
  }

  const onPointerDown = (e: PointerEvent) => {
    notifyFirstInteraction();
    isPointerDown = true;
    lastPointerX = e.clientX;
    lastPointerY = e.clientY;
    lastDragNow = performance.now();
    isOrbitDragging = orbitMode || e.button === 1 || e.button === 2 || e.altKey || e.shiftKey;
    if (!isOrbitDragging) {
      const hit = raycastStage(e.clientX, e.clientY, false);
      if (hit) {
        lastHitX = hit.x;
        lastHitZ = hit.z;
        updateHandHalo(hit, 0.55);
        // Immediate sound & motion on touch (zero waiting for pointerup!)
        physics.handTouchAt(
          hit.x,
          hit.z,
          activeMaterial,
          hit.target,
          hit.chimeIndex,
          hit.tokenId,
        );
        if (hit.target === 'deck') {
          reelAngle -= 0.16;
          reelLeft.rotation.y = reelAngle;
          reelRight.rotation.y = reelAngle * 0.96;
        }
      } else {
        lastHitX = null;
        lastHitZ = null;
        handHalo.visible = false;
      }
    } else {
      handHalo.visible = false;
    }
  };

  const onPointerMove = (e: PointerEvent) => {
    const dx = e.clientX - lastPointerX;
    const dy = e.clientY - lastPointerY;
    lastPointerX = e.clientX;
    lastPointerY = e.clientY;

    if (isPointerDown && isOrbitDragging) {
      targetAz -= dx * 0.0065;
      targetEl = Math.min(1.22, Math.max(0.24, targetEl + dy * 0.0055));
      handHalo.visible = false;
      return;
    }

    const now = performance.now();
    if (!isPointerDown) {
      // Plain hover only broadcasts peer cursors: throttle ~30 Hz and hitPlane-only O(1)
      if (now - lastHoverTs < 32) return;
      lastHoverTs = now;
      const hoverHit = raycastStage(e.clientX, e.clientY, true);
      if (hoverHit) {
        options.onPointerMove?.(hoverHit.x, hoverHit.z, true);
      } else {
        options.onPointerMove?.(0, 0, false);
      }
      return;
    }

    const hit = raycastStage(e.clientX, e.clientY, false);
    if (hit) {
      options.onPointerMove?.(hit.x, hit.z, true);
      const dragDt = Math.max(0.004, Math.min(0.08, (now - lastDragNow) * 0.001));
      lastDragNow = now;
      const speedNorm = Math.min(1, Math.hypot(dx, dy) / 28);
      updateHandHalo(hit, speedNorm);

      if (hit.target === 'deck') {
        reelAngle += dx * 0.024;
        reelLeft.rotation.y = reelAngle;
        reelRight.rotation.y = reelAngle * 0.96;
      }

      const prevX = lastHitX ?? hit.x;
      const prevZ = lastHitZ ?? hit.z;
      physics.handDragSegment(prevX, prevZ, hit.x, hit.z, dragDt);
      lastHitX = hit.x;
      lastHitZ = hit.z;
    } else {
      options.onPointerMove?.(0, 0, false);
      handHalo.visible = false;
    }
  };

  const onPointerUp = () => {
    isPointerDown = false;
    isOrbitDragging = false;
    lastHitX = null;
    lastHitZ = null;
    handHalo.visible = false;
  };

  const onContextMenu = (e: MouseEvent) => e.preventDefault();

  const onWheel = (e: WheelEvent) => {
    if (mode === 'hero' && !orbitMode && !e.ctrlKey && !e.metaKey) {
      return;
    }
    e.preventDefault();
    targetDist = Math.min(16.5, Math.max(5.6, targetDist + e.deltaY * 0.008));
  };

  canvas.addEventListener('pointerdown', onPointerDown);
  window.addEventListener('pointermove', onPointerMove);
  window.addEventListener('pointerup', onPointerUp);
  window.addEventListener('pointercancel', onPointerUp);
  canvas.addEventListener('contextmenu', onContextMenu);
  canvas.addEventListener('wheel', onWheel, { passive: false });

  // Resize observer keeps crisp DPR sizing and cached rect fresh
  function syncSize(): void {
    const parent = canvas.parentElement;
    const width = Math.max(1, parent?.clientWidth || canvas.clientWidth || window.innerWidth);
    const height = Math.max(1, parent?.clientHeight || canvas.clientHeight || window.innerHeight);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    renderer.setSize(width, height, false);
    updateCachedRect();
  }
  syncSize();
  const resizeObserver = new ResizeObserver(() => syncSize());
  resizeObserver.observe(canvas.parentElement ?? canvas);
  window.addEventListener('resize', updateCachedRect, { passive: true });
  window.addEventListener('scroll', updateCachedRect, { passive: true, capture: true });

  // Visibility & offscreen pause guards so hidden tabs / scrolled-past heroes consume zero GPU/CPU
  let isTabVisible = typeof document === 'undefined' ? true : !document.hidden;
  let isCanvasInView = true;
  let wasPaused = false;
  const onVisibilityChange = () => {
    isTabVisible = !document.hidden;
  };
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibilityChange);
  }
  const intersectionObserver =
    typeof IntersectionObserver !== 'undefined'
      ? new IntersectionObserver(
          (entries) => {
            const entry = entries[0];
            if (entry) isCanvasInView = entry.isIntersecting;
          },
          { threshold: 0.01 },
        )
      : null;
  intersectionObserver?.observe(canvas);

  // Main render loop
  let disposed = false;
  let lastNow = performance.now();
  let frameCounter = 0;
  let fpsAccum = 0;
  let fpsFrames = 0;
  let telemetryTimer = 0;

  const renderFrame = (now: number) => {
    if (disposed) return;
    if (!isTabVisible || !isCanvasInView) {
      wasPaused = true;
      return;
    }
    if (wasPaused) {
      lastNow = now;
      wasPaused = false;
      skipAdaptiveTicks = 4;
      fpsAccum = 0;
      fpsFrames = 0;
      telemetryTimer = 0;
      return;
    }

    const rawDt = Math.max(0, (now - lastNow) * 0.001);
    lastNow = now;
    const dt = Math.min(rawDt, 0.05);
    frameCounter++;

    // Converging environment lighting transitions (zero per-frame work once settled)
    if (lightingLerpRemaining > 0) {
      lightingLerpRemaining = Math.max(0, lightingLerpRemaining - dt);
      const fog = scene.fog as THREE.Fog;
      if (lightingLerpRemaining <= 0) {
        activeBg.copy(targetBgColor);
        activeFog.copy(targetFogColor);
        (scene.background as THREE.Color).copy(activeBg);
        fog.color.copy(activeFog);
        fog.near = targetFogNear;
        fog.far = targetFogFar;
        floorMat.color.copy(targetFloorColor);
        keyLight.color.copy(targetKeyColor);
        keyLight.intensity = targetKeyIntensity;
        keyLight.position.copy(targetKeyPos);
        hemiLight.color.copy(targetHemiSky);
        hemiLight.groundColor.copy(targetHemiGround);
        hemiLight.intensity = targetHemiIntensity;
        rimLight.color.copy(targetRimColor);
        rimLight.intensity = targetRimIntensity;
        rimLight.position.copy(targetRimPos);
        scene.environmentIntensity = targetEnvIntensity;
        renderer.toneMappingExposure = targetExposure;
      } else {
        const tLerp = Math.min(1, dt * 5.5);
        activeBg.lerp(targetBgColor, tLerp);
        activeFog.lerp(targetFogColor, tLerp);
        (scene.background as THREE.Color).copy(activeBg);
        fog.color.copy(activeFog);
        fog.near += (targetFogNear - fog.near) * tLerp;
        fog.far += (targetFogFar - fog.far) * tLerp;
        floorMat.color.lerp(targetFloorColor, tLerp);
        keyLight.color.lerp(targetKeyColor, tLerp);
        keyLight.intensity += (targetKeyIntensity - keyLight.intensity) * tLerp;
        keyLight.position.lerp(targetKeyPos, tLerp);
        hemiLight.color.lerp(targetHemiSky, tLerp);
        hemiLight.groundColor.lerp(targetHemiGround, tLerp);
        hemiLight.intensity += (targetHemiIntensity - hemiLight.intensity) * tLerp;
        rimLight.color.lerp(targetRimColor, tLerp);
        rimLight.intensity += (targetRimIntensity - rimLight.intensity) * tLerp;
        rimLight.position.lerp(targetRimPos, tLerp);
        scene.environmentIntensity += (targetEnvIntensity - scene.environmentIntensity) * tLerp;
        renderer.toneMappingExposure += (targetExposure - renderer.toneMappingExposure) * tLerp;
      }
    }

    // Smooth tilt easing (both physics vector & subtle visual board tilt)
    tiltCurrentX += (tiltTargetX - tiltCurrentX) * Math.min(1, dt * 8);
    tiltCurrentZ += (tiltTargetZ - tiltCurrentZ) * Math.min(1, dt * 8);
    physics.setTilt(tiltCurrentX, tiltCurrentZ);
    dioramaRoot.rotation.z = -tiltCurrentX * 0.055;
    dioramaRoot.rotation.x = tiltCurrentZ * 0.045;

    // Step deterministic tabletop physics
    const step = physics.step(dt);
    const simTime = physics.getTime();
    waterTimeUniform.value = simTime;

    for (const ev of step.collisions) {
      collisionEnergy = Math.min(1, collisionEnergy + ev.velocity * 0.52);
      options.onCollision(ev);
    }
    for (const ev of step.bowEvents) {
      collisionEnergy = Math.min(1, collisionEnergy + ev.energy * 0.25);
      options.onBow(ev);
    }
    for (const ev of step.brushEvents) {
      collisionEnergy = Math.min(1, collisionEnergy + ev.speed * 0.14);
      options.onSurfaceBrush?.(ev);
    }

    // Smooth live audio energy for VU meter needle & environment animations
    collisionEnergy *= Math.exp(-dt * 7.5);
    const targetEnergy = Math.min(1, Math.max(audioLevelRms * 2.1, collisionEnergy));
    smoothedAudioEnergy += (targetEnergy - smoothedAudioEnergy) * Math.min(1, dt * 16);
    vuNeedleAngle += (-0.66 + smoothedAudioEnergy * 1.24 - vuNeedleAngle) * Math.min(1, dt * 18);
    vuNeedlePivot.rotation.y = -vuNeedleAngle;
    vuDialMat.emissiveIntensity = 0.5 + smoothedAudioEnergy * 0.28;

    // Update surrounding environment backdrop animations (dust motes, gears, bamboo spout, tide, shaft)
    environmentBackdrop.update(simTime, dt, smoothedAudioEnergy);

    // Pack CPU-precomputed GPU/TSL ripple uniforms: vec4(localX, localZ, waveFront, decayedAmp)
    for (let i = 0; i < MAX_RIPPLE_UNIFORMS; i++) {
      const r = step.ripples[i];
      if (r) {
        const age = Math.max(0, simTime - r.startTime);
        const decayedAmp = Math.exp(-age * 0.98) * r.strength * 0.055;
        if (decayedAmp > 0.0002) {
          rippleUniforms[i].value.set(
            r.x - WATER_BASIN.cx,
            r.z - WATER_BASIN.cz,
            age * 1.75,
            decayedAmp,
          );
        } else {
          rippleUniforms[i].value.set(0, 0, 0, 0);
        }
      } else {
        rippleUniforms[i].value.set(0, 0, 0, 0);
      }
    }

    // Sync hanging brass chime pendulums & warm emissive glow
    for (let i = 0; i < chimePivots.length; i++) {
      const ch = step.chimes[i];
      if (!ch) continue;
      chimePivots[i].pivot.rotation.x = ch.angle;
      chimePivots[i].pivot.rotation.z = Math.sin(simTime * 0.9 + i * 1.1) * 0.012;
      chimePivots[i].glowUniform.value = ch.glow;
    }

    // Sync vibrating kalimba tines
    for (let i = 0; i < kalimbaTines.length; i++) {
      const g = step.kalimbaGlows[i] ?? 0;
      kalimbaGlowUniforms[i].value = g;
      kalimbaTines[i].rotation.x =
        g > 0.005 ? Math.sin(simTime * (56 + i * 9.5)) * g * 0.13 : 0;
    }

    bowlGlowU.value = step.bowlGlow;
    prismGlowU.value = step.prismGlow;
    cedarGlowU.value = step.cedarGlow;

    // Sync cassette twin reels with wow & flutter wobble
    if (tapeState.playing && !(isPointerDown && !isOrbitDragging)) {
      const wowWobble = Math.sin(simTime * Math.PI * 2 * 0.55) * tapeState.wow * 0.45;
      const flutterWobble = Math.sin(simTime * Math.PI * 2 * 6.4) * tapeState.flutter * 0.22;
      const angularRate = 1.65 * tapeState.speed * (1 + wowWobble + flutterWobble);
      reelAngle -= angularRate * dt;
      reelLeft.rotation.y = reelAngle;
      reelRight.rotation.y = reelAngle * 0.96;
    }

    // Update record / play LED state
    if (isRecording) {
      ledColorU.value.set('#cf422d');
      ledGlowU.value = 0.65 + 0.35 * Math.sin(simTime * 10);
    } else if (tapeState.playing) {
      ledColorU.value.set('#c9983a');
      ledGlowU.value = 0.72;
    } else {
      ledColorU.value.set('#5a5042');
      ledGlowU.value = 0.1;
    }

    // Sync dynamic tokens, contact AO shadows & peer stylus pins
    syncTokenVisuals(step.tokens, frameCounter);
    for (const pv of peerVisuals.values()) {
      pv.group.position.x += (pv.targetX - pv.group.position.x) * Math.min(1, dt * 12);
      pv.group.position.z += (pv.targetZ - pv.group.position.z) * Math.min(1, dt * 12);
      pv.group.position.y = 0.22 + Math.sin(simTime * 2.6 + pv.targetX) * 0.035;
    }

    // Subtle slow breathing camera drift on landing hero when untouched
    if (mode === 'hero' && !isOrbitDragging) {
      camAz += (targetAz + Math.sin(simTime * 0.14) * 0.055 - camAz) * Math.min(1, dt * 4);
    } else {
      camAz += (targetAz - camAz) * Math.min(1, dt * 7);
    }
    camEl += (targetEl - camEl) * Math.min(1, dt * 7);
    camDist += (targetDist - camDist) * Math.min(1, dt * 7);
    updateCameraTransform();

    renderer.render(scene, camera);

    // Update rolling telemetry every ~400ms (+ hysteresis-guarded adaptive DPR)
    fpsAccum += rawDt;
    fpsFrames++;
    telemetryTimer += rawDt;
    if (telemetryTimer >= 0.4 && fpsFrames > 0) {
      const avgDt = fpsAccum / fpsFrames;
      telemetry.fps = Math.round(avgDt > 0 ? 1 / avgDt : 60);
      telemetry.frameTimeMs = Math.round(avgDt * 10000) / 10;
      const rInfo = (renderer.info as unknown as {
        render?: { drawCalls?: number; calls?: number };
      })?.render;
      telemetry.drawCalls = rInfo?.drawCalls ?? rInfo?.calls ?? 0;
      telemetry.rippleCount = step.ripples.length;
      telemetry.environment = currentEnv;
      telemetry.quality = currentQuality;
      options.onTelemetry?.({ ...telemetry });

      if (skipAdaptiveTicks > 0) {
        skipAdaptiveTicks--;
      } else {
        const maxDpr = getTargetMaxDpr(currentQuality);
        if (telemetry.fps < 26 && currentDpr > 0.75) {
          lowFpsStreak++;
          highFpsStreak = 0;
          if (lowFpsStreak >= 4) {
            currentDpr = Math.max(0.75, +(currentDpr - 0.25).toFixed(2));
            renderer.setPixelRatio(currentDpr);
            syncSize();
            lowFpsStreak = 0;
            skipAdaptiveTicks = 3;
          }
        } else if (telemetry.fps > 52 && currentDpr < maxDpr) {
          highFpsStreak++;
          lowFpsStreak = 0;
          if (highFpsStreak >= 8) {
            currentDpr = Math.min(maxDpr, +(currentDpr + 0.25).toFixed(2));
            renderer.setPixelRatio(currentDpr);
            syncSize();
            highFpsStreak = 0;
            skipAdaptiveTicks = 3;
          }
        } else {
          lowFpsStreak = 0;
          highFpsStreak = 0;
        }
      }

      fpsAccum = 0;
      fpsFrames = 0;
      telemetryTimer = 0;
    }
  };

  renderer.setAnimationLoop(renderFrame);

  return {
    loadPatch(patch) {
      applyPatch(patch);
    },
    setEnvironment(envId) {
      applyEnvironmentAndQuality(getEnvironmentSpec(envId).id, currentQuality);
    },
    getEnvironment() {
      return currentEnv;
    },
    setQuality(quality) {
      const next: RenderQuality = quality === 'balanced' ? 'balanced' : 'cinema';
      applyEnvironmentAndQuality(currentEnv, next);
    },
    getQuality() {
      return currentQuality;
    },
    setAudioLevel(rms) {
      audioLevelRms = Number.isFinite(rms) ? Math.max(0, Math.min(1, rms)) : 0;
    },
    setActiveMaterial(mat) {
      activeMaterial = mat;
    },
    setShellColor(hex) {
      shellColorHex = hex;
      shellMat.color.set(hex);
      refreshJCardFallback();
    },
    setTape(tape) {
      tapeState = { ...tape };
      physics.setTape(tape);
    },
    setRecording(active) {
      isRecording = Boolean(active);
    },
    setTheme(theme) {
      currentTheme = theme;
      syncLightingTargets(1.1);
      scene.environment = hdriCache.getEnvironmentMap(currentEnv, currentTheme);
    },
    setTilt(x, z) {
      tiltTargetX = Math.max(-1, Math.min(1, x));
      tiltTargetZ = Math.max(-1, Math.min(1, z));
    },
    setOrbitMode(enabled) {
      orbitMode = Boolean(enabled);
      canvas.style.cursor = orbitMode ? 'grab' : 'crosshair';
    },
    setPeerCursors(cursors) {
      syncPeers(cursors);
    },
    setHtmlInCanvasMode(nextMode) {
      telemetry.htmlInCanvasMode = nextMode;
    },
    spawnToken(spec) {
      physics.spawnToken(spec);
    },
    triggerDropAt(x, z, mat) {
      const m = mat ?? activeMaterial;
      physics.handTouchAt(x, z, m);
    },
    bowChimesBurst() {
      physics.bowAt(0, CHIME_Z, 0.9);
      physics.bowAt(-0.7, CHIME_Z, 0.72);
      physics.bowAt(0.7, CHIME_Z, 0.72);
    },
    orbitBy(deltaAzimuth, deltaElevation) {
      targetAz += deltaAzimuth;
      targetEl = Math.min(1.22, Math.max(0.24, targetEl + deltaElevation));
    },
    clearTokens() {
      physics.clearTokens();
    },
    resetCamera() {
      targetAz = defaultCamera.az;
      targetEl = defaultCamera.el;
      targetDist = defaultCamera.dist;
    },
    getJCardScreenQuad() {
      return computeJCardQuad(cachedRect.width, cachedRect.height);
    },
    getJCardMVP(cssW, cssH) {
      return getJCardMVP(cssW, cssH);
    },
    getJCardTransform() {
      return getJCardMVP(cachedRect.width, cachedRect.height)?.matrix ?? null;
    },
    getCanvas() {
      return canvas;
    },
    getTelemetry() {
      return { ...telemetry };
    },
    captureCompositeFrame(targetCtx, width, height, meta) {
      // Ensure latest frame is drawn synchronously before compositing into export buffer
      renderer.render(scene, camera);

      const srcW = canvas.width || 1280;
      const srcH = canvas.height || 720;
      const srcAspect = srcW / srcH;
      const dstAspect = width / height;

      let sx = 0;
      let sy = 0;
      let sw = srcW;
      let sh = srcH;
      if (srcAspect > dstAspect) {
        sw = srcH * dstAspect;
        sx = (srcW - sw) * 0.5;
      } else {
        sh = srcW / dstAspect;
        sy = (srcH - sh) * 0.5;
      }

      targetCtx.fillStyle = currentTheme === 'dark' ? '#1b1916' : '#eae3d6';
      targetCtx.fillRect(0, 0, width, height);
      targetCtx.drawImage(canvas, sx, sy, sw, sh, 0, 0, width, height);

      // Subtle paper vignette bottom gradient for legible editorial poster stamp
      const grad = targetCtx.createLinearGradient(0, height * 0.68, 0, height);
      grad.addColorStop(0, 'rgba(20, 17, 14, 0)');
      grad.addColorStop(1, 'rgba(20, 17, 14, 0.72)');
      targetCtx.fillStyle = grad;
      targetCtx.fillRect(0, height * 0.68, width, height * 0.32);

      // Cassette J-card color bar + crisp serif typography
      const pad = Math.round(width * 0.055);
      const accent = meta.shellColor || shellColorHex;
      targetCtx.fillStyle = accent;
      targetCtx.fillRect(pad, height - pad - 104, 48, 6);

      targetCtx.fillStyle = '#f6f0e4';
      targetCtx.font = `600 ${Math.round(width * 0.052)}px Georgia, "Times New Roman", serif`;
      targetCtx.fillText((meta.title || currentTitle).slice(0, 26), pad, height - pad - 54);

      targetCtx.fillStyle = 'rgba(246, 240, 228, 0.78)';
      targetCtx.font = `400 ${Math.round(width * 0.025)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
      const elapsed = meta.elapsedSec ?? 0;
      const mins = Math.floor(elapsed / 60).toString().padStart(2, '0');
      const secs = (elapsed % 60).toFixed(1).padStart(4, '0');
      targetCtx.fillText(
        `${meta.subtitle || currentSubtitle || 'Acoustic Field Loop'}  ·  ${mins}:${secs}`,
        pad,
        height - pad - 20,
      );

      // Mini waveform indicator bar at lower right
      const peaks = meta.waveformPeaks;
      if (peaks && peaks.length > 0) {
        const barCount = Math.min(20, peaks.length);
        const barW = 4;
        const gap = 4;
        const totalW = barCount * (barW + gap);
        const bx0 = width - pad - totalW;
        const byMid = height - pad - 26;
        targetCtx.fillStyle = accent;
        for (let i = 0; i < barCount; i++) {
          const amp = Math.max(0.12, Math.min(1, peaks[i]));
          const bh = Math.round(amp * 32);
          targetCtx.fillRect(bx0 + i * (barW + gap), byMid - bh / 2, barW, bh);
        }
      }

      // Top corner studio + active environment stamp
      const envLabel = getEnvironmentSpec(currentEnv).shortName.toUpperCase();
      targetCtx.fillStyle =
        currentTheme === 'dark' ? 'rgba(246,240,228,0.72)' : 'rgba(38,32,26,0.72)';
      targetCtx.font = `600 ${Math.round(width * 0.022)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
      targetCtx.fillText(`PHONORIUM · ${envLabel}`, pad, pad + 18);
    },
    dispose() {
      disposed = true;
      renderer.setAnimationLoop(null);
      resizeObserver.disconnect();
      intersectionObserver?.disconnect();
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
      window.removeEventListener('resize', updateCachedRect);
      window.removeEventListener('scroll', updateCachedRect, true);
      canvas.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);
      canvas.removeEventListener('contextmenu', onContextMenu);
      canvas.removeEventListener('wheel', onWheel);

      for (const tv of tokenVisuals.values()) {
        tv.shadowMat.dispose();
        for (const m of tv.extraMats) m.dispose();
      }
      tokenVisuals.clear();
      for (const sm of shadowMatPool) sm.dispose();
      shadowMatPool.length = 0;
      for (const pv of peerVisuals.values()) {
        pv.pinMat.dispose();
      }
      peerVisuals.clear();

      environmentBackdrop.dispose();
      activeWaterMat.dispose();
      activeChimeMats.forEach((m) => m.dispose());
      stageMats.dispose();
      disposeTokenMaterialRecord(tokenMats);
      hdriCache.dispose();
      contactShadowTex.dispose();
      vuTex.dispose();
      jcardTextureBundle.texture.dispose();

      for (const g of ownedGeometries) g.dispose();
      for (const m of ownedMaterials) m.dispose();
      void renderer.dispose();
    },
  };
}
