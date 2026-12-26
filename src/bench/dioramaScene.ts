import * as THREE from 'three/webgpu';
import {
  abs,
  clamp,
  color,
  cos,
  exp,
  float,
  Fn,
  max,
  mix,
  normalize,
  positionLocal,
  sin,
  sqrt,
  uniform,
  vec3,
} from 'three/tsl';
import type {
  AcousticMaterial,
  BowEvent,
  CollisionEvent,
  DioramaPatch,
  DroppedTokenSpec,
  PeerCursor,
  RendererTelemetry,
  TapeParams,
} from '../types/phonorium';
import {
  CASSETTE_DECK,
  CEDAR_BOX,
  CHIME_X,
  CHIME_Z,
  GLASS_PRISM,
  PORCELAIN_BOWL,
  TABLE_HALF_D,
  TABLE_HALF_W,
  TabletopPhysics,
  WATER_BASIN,
  type TokenBody,
} from './physicsSim';
import {
  computeQuadTransformMatrix,
  type JCardProjection,
  type ScreenPoint,
} from './htmlInCanvas';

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
  onPointerMove?: (x: number, z: number, active: boolean) => void;
  onTelemetry?: (t: RendererTelemetry) => void;
  onFirstInteraction?: () => void;
}

export interface DioramaStageController {
  loadPatch(patch: DioramaPatch): void;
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
  mesh: THREE.Mesh;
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

const MAX_RIPPLE_UNIFORMS = 8;

const THEME_PALETTES = {
  light: {
    bg: new THREE.Color('#eae3d6'),
    fog: new THREE.Color('#eae3d6'),
    floor: new THREE.Color('#dfd7c7'),
    keyColor: new THREE.Color('#fff2de'),
    keyIntensity: 2.35,
    hemiSky: new THREE.Color('#dfe8f0'),
    hemiGround: new THREE.Color('#bfa786'),
    hemiIntensity: 1.05,
    rimColor: new THREE.Color('#ecc284'),
    rimIntensity: 0.72,
    envFillIntensity: 0.45,
  },
  dark: {
    bg: new THREE.Color('#1b1916'),
    fog: new THREE.Color('#1b1916'),
    floor: new THREE.Color('#151311'),
    keyColor: new THREE.Color('#ffdfb0'),
    keyIntensity: 2.15,
    hemiSky: new THREE.Color('#6f7b8e'),
    hemiGround: new THREE.Color('#3b2d21'),
    hemiIntensity: 0.62,
    rimColor: new THREE.Color('#d9a458'),
    rimIntensity: 1.05,
    envFillIntensity: 0.25,
  },
} as const;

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

function buildHinokiWoodMaterial(): THREE.MeshStandardNodeMaterial {
  const mat = new THREE.MeshStandardNodeMaterial();
  const p = positionLocal;

  // Multi-harmonic Japanese cypress (hinoki) ring grain with subtle organic knot warping
  const knotWarp = sin(p.x.mul(1.15).add(p.z.mul(0.85))).mul(0.32)
    .add(cos(p.x.mul(0.48).sub(p.z.mul(1.35))).mul(0.22));
  const fineGrain = sin(p.z.mul(16.5).add(knotWarp.mul(6.8)).add(p.y.mul(8.0))).mul(0.5).add(0.5);
  const broadBands = sin(p.z.mul(3.4).add(knotWarp.mul(3.1))).mul(0.5).add(0.5);
  const poreStreak = sin(p.x.mul(22.0).add(p.z.mul(38.0))).mul(0.08).add(0.92);

  const woodMix = clamp(broadBands.mul(0.62).add(fineGrain.mul(0.38)).mul(poreStreak), 0, 1);
  mat.colorNode = mix(color('#c69f70'), color('#e2caa4'), woodMix);
  mat.roughnessNode = mix(float(0.64), float(0.82), fineGrain);
  mat.metalness = 0.02;
  return mat;
}

function buildCedarWoodMaterial(glowUniform: FloatUniform): THREE.MeshStandardNodeMaterial {
  const mat = new THREE.MeshStandardNodeMaterial();
  const p = positionLocal;
  const warp = sin(p.x.mul(2.8).add(p.z.mul(1.7))).mul(0.26);
  const rings = sin(p.z.mul(12.0).add(warp.mul(5.2))).mul(0.5).add(0.5);
  const fiber = cos(p.x.mul(19.0).add(p.y.mul(9.0))).mul(0.5).add(0.5);
  const g = clamp(rings.mul(0.7).add(fiber.mul(0.3)), 0, 1);

  mat.colorNode = mix(color('#7f5233'), color('#ae774b'), g);
  mat.roughnessNode = mix(float(0.58), float(0.78), fiber);
  mat.emissiveNode = color('#b56b32').mul(glowUniform).mul(0.22);
  mat.metalness = 0.04;
  return mat;
}

function buildWaterMaterial(
  uTime: FloatUniform,
  ripples: Vec4Uniform[],
): THREE.MeshPhysicalNodeMaterial {
  const mat = new THREE.MeshPhysicalNodeMaterial({
    transparent: true,
    opacity: 0.84,
    metalness: 0.06,
    roughness: 0.14,
    clearcoat: 0.92,
    clearcoatRoughness: 0.08,
    ior: 1.333,
  });

  // Water geometry is pre-rotated into XZ plane so positionLocal.xz matches basin-local (x, z)
  const evalHeight = Fn(() => {
    const px = positionLocal.x;
    const pz = positionLocal.z;
    const baseShimmer = sin(px.mul(2.4).add(uTime.mul(0.65)))
      .mul(cos(pz.mul(2.9).sub(uTime.mul(0.5))))
      .mul(0.004);

    // Unrolled 8 ripple slots for 100% WGSL + GLSL uniform compatibility (no dynamic array indexing)
    return ripples.reduce((acc, r) => {
      const dt = max(uTime.sub(r.z), float(0.0));
      const dx = px.sub(r.x);
      const dz = pz.sub(r.y);
      const dist = sqrt(dx.mul(dx).add(dz.mul(dz)).add(0.0004));
      const waveFront = dt.mul(1.75);
      const diff = dist.sub(waveFront);
      const envelope = exp(abs(diff).mul(-2.85))
        .mul(exp(dt.mul(-0.98)))
        .mul(r.w);
      return acc.add(sin(diff.mul(15.5)).mul(envelope).mul(0.055));
    }, baseShimmer);
  });

  const evalGradX = Fn(() => {
    const px = positionLocal.x;
    const pz = positionLocal.z;
    const baseGx = cos(px.mul(2.4).add(uTime.mul(0.65)))
      .mul(cos(pz.mul(2.9).sub(uTime.mul(0.5))))
      .mul(0.0096);

    return ripples.reduce((acc, r) => {
      const dt = max(uTime.sub(r.z), float(0.0));
      const dx = px.sub(r.x);
      const dz = pz.sub(r.y);
      const dist = sqrt(dx.mul(dx).add(dz.mul(dz)).add(0.0004));
      const waveFront = dt.mul(1.75);
      const diff = dist.sub(waveFront);
      const envelope = exp(abs(diff).mul(-2.85))
        .mul(exp(dt.mul(-0.98)))
        .mul(r.w);
      const dWave = cos(diff.mul(15.5)).mul(15.5).mul(envelope).mul(0.055);
      return acc.add(dWave.mul(dx.div(dist)));
    }, baseGx);
  });

  const evalGradZ = Fn(() => {
    const px = positionLocal.x;
    const pz = positionLocal.z;
    const baseGz = sin(px.mul(2.4).add(uTime.mul(0.65)))
      .mul(sin(pz.mul(2.9).sub(uTime.mul(0.5))))
      .mul(-0.0116);

    return ripples.reduce((acc, r) => {
      const dt = max(uTime.sub(r.z), float(0.0));
      const dx = px.sub(r.x);
      const dz = pz.sub(r.y);
      const dist = sqrt(dx.mul(dx).add(dz.mul(dz)).add(0.0004));
      const waveFront = dt.mul(1.75);
      const diff = dist.sub(waveFront);
      const envelope = exp(abs(diff).mul(-2.85))
        .mul(exp(dt.mul(-0.98)))
        .mul(r.w);
      const dWave = cos(diff.mul(15.5)).mul(15.5).mul(envelope).mul(0.055);
      return acc.add(dWave.mul(dz.div(dist)));
    }, baseGz);
  });

  const hNode = evalHeight();
  mat.positionNode = positionLocal.add(vec3(0, hNode, 0));
  mat.normalNode = normalize(vec3(evalGradX().mul(-1.0), float(1.0), evalGradZ().mul(-1.0)));

  // Soft celadon shallow-water depth + subtle crest luminance
  const normR = sqrt(
    positionLocal.x.div(WATER_BASIN.rx).mul(positionLocal.x.div(WATER_BASIN.rx))
      .add(positionLocal.z.div(WATER_BASIN.rz).mul(positionLocal.z.div(WATER_BASIN.rz))),
  );
  const edgeTint = clamp(normR, 0, 1);
  const baseCol = mix(color('#4e7785'), color('#84a6b0'), edgeTint);
  const crestFactor = clamp(hNode.mul(14.0).add(0.18), 0, 1);
  mat.colorNode = mix(baseCol, color('#e2eeed'), crestFactor.mul(0.65));

  return mat;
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

function buildCassetteReel(radius: number, toothMat: THREE.Material, tapeMat: THREE.Material): THREE.Group {
  const group = new THREE.Group();
  const tape = new THREE.Mesh(
    new THREE.CylinderGeometry(radius * 1.15, radius * 1.15, 0.04, 28),
    tapeMat,
  );
  group.add(tape);

  const hub = new THREE.Mesh(
    new THREE.CylinderGeometry(radius * 0.62, radius * 0.62, 0.06, 20),
    toothMat,
  );
  group.add(hub);

  const hole = new THREE.Mesh(
    new THREE.CylinderGeometry(radius * 0.25, radius * 0.25, 0.072, 16),
    new THREE.MeshStandardNodeMaterial({ color: '#1a1714', roughness: 0.9 }),
  );
  group.add(hole);

  // 6 crisp drive splines
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    const spline = new THREE.Mesh(
      new THREE.BoxGeometry(0.025, 0.075, radius * 0.28),
      new THREE.MeshStandardNodeMaterial({ color: '#2b2520', roughness: 0.7 }),
    );
    spline.position.set(Math.cos(a) * radius * 0.36, 0, Math.sin(a) * radius * 0.36);
    spline.rotation.y = -a + Math.PI / 2;
    group.add(spline);
  }
  return group;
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

  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.02;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.onDeviceLost = () => {
    // Graceful silent guard if GPU context resets
  };

  // Detect active backend and GPU adapter metadata honestly
  const backendObj = renderer.backend as unknown as {
    isWebGPUBackend?: boolean;
    constructor?: { name?: string };
  };
  const isWebGpuActive =
    !forcedFallback &&
    (Boolean(backendObj?.isWebGPUBackend) ||
      backendObj?.constructor?.name === 'WebGPUBackend');

  let adapterName = isWebGpuActive ? 'WebGPU Adapter' : 'WebGL 2 Software/Hardware';
  let adapterVendor = 'Unknown';
  let adapterArch = 'Unknown';

  if (typeof navigator !== 'undefined' && 'gpu' in navigator && navigator.gpu) {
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
  }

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
  };

  // Scene setup
  const initialTheme: 'light' | 'dark' =
    typeof document !== 'undefined' && document.documentElement.dataset.theme === 'dark'
      ? 'dark'
      : 'light';

  let currentTheme: 'light' | 'dark' = initialTheme;
  const activeBg = THEME_PALETTES[currentTheme].bg.clone();
  const activeFog = THEME_PALETTES[currentTheme].fog.clone();

  const scene = new THREE.Scene();
  scene.background = activeBg;
  scene.fog = new THREE.Fog(activeFog.getHex(), 18, 36);

  const camera = new THREE.PerspectiveCamera(mode === 'hero' ? 34 : 36, 16 / 9, 0.2, 60);

  // Studio Lighting — warm gallery tungsten key + north skylight fill + brass rim
  const keyLight = new THREE.DirectionalLight(
    THEME_PALETTES[currentTheme].keyColor.clone(),
    THEME_PALETTES[currentTheme].keyIntensity,
  );
  keyLight.position.set(6.5, 11.2, 5.8);
  keyLight.castShadow = true;
  keyLight.shadow.mapSize.set(2048, 2048);
  keyLight.shadow.camera.near = 2;
  keyLight.shadow.camera.far = 28;
  keyLight.shadow.camera.left = -6.8;
  keyLight.shadow.camera.right = 6.8;
  keyLight.shadow.camera.top = 5.5;
  keyLight.shadow.camera.bottom = -5.5;
  keyLight.shadow.bias = -0.0005;
  scene.add(keyLight);

  const hemiLight = new THREE.HemisphereLight(
    THEME_PALETTES[currentTheme].hemiSky.clone(),
    THEME_PALETTES[currentTheme].hemiGround.clone(),
    THEME_PALETTES[currentTheme].hemiIntensity,
  );
  scene.add(hemiLight);

  const rimLight = new THREE.DirectionalLight(
    THEME_PALETTES[currentTheme].rimColor.clone(),
    THEME_PALETTES[currentTheme].rimIntensity,
  );
  rimLight.position.set(-7.5, 4.8, -5.2);
  scene.add(rimLight);

  const envFill = new THREE.PointLight('#f5d8a8', THEME_PALETTES[currentTheme].envFillIntensity, 16, 1.5);
  envFill.position.set(2.4, 2.2, 3.0);
  scene.add(envFill);

  // Subtle matte studio shadow floor beneath the diorama plinth
  const floorMat = new THREE.MeshStandardNodeMaterial({
    color: THEME_PALETTES[currentTheme].floor.clone(),
    roughness: 0.96,
    metalness: 0.0,
  });
  const studioFloor = new THREE.Mesh(new THREE.PlaneGeometry(52, 52), floorMat);
  studioFloor.rotation.x = -Math.PI / 2;
  studioFloor.position.y = -0.82;
  studioFloor.receiveShadow = true;
  scene.add(studioFloor);

  // Root tilt group for physical gamepad / tilt-mode leaning
  const dioramaRoot = new THREE.Group();
  scene.add(dioramaRoot);

  // Shared materials
  const brassMat = new THREE.MeshStandardNodeMaterial({
    color: '#c29a50',
    metalness: 0.86,
    roughness: 0.28,
  });
  const darkBrassMat = new THREE.MeshStandardNodeMaterial({
    color: '#826430',
    metalness: 0.82,
    roughness: 0.36,
  });
  const walnutMat = new THREE.MeshStandardNodeMaterial({
    color: '#463426',
    roughness: 0.72,
    metalness: 0.04,
  });
  const clayMat = new THREE.MeshStandardNodeMaterial({
    color: '#4e443b',
    roughness: 0.88,
    metalness: 0.02,
  });

  // 1. Hinoki Wood Beveled Resonance Plinth (TSL procedural grain)
  const hinokiShape = createRoundedRectShape(TABLE_HALF_W * 2 + 0.16, TABLE_HALF_D * 2 + 0.16, 0.28);
  const plinthGeo = new THREE.ExtrudeGeometry(hinokiShape, {
    depth: 0.38,
    bevelEnabled: true,
    bevelThickness: 0.04,
    bevelSize: 0.04,
    bevelSegments: 3,
    curveSegments: 14,
  });
  // Rotate extrusion so top surface rests at y = 0 and bottom at y = -0.46
  plinthGeo.rotateX(Math.PI / 2);
  plinthGeo.translate(0, -0.04, 0);

  const hinokiMat = buildHinokiWoodMaterial();
  const plinthMesh = new THREE.Mesh(plinthGeo, hinokiMat);
  plinthMesh.receiveShadow = true;
  plinthMesh.castShadow = true;
  dioramaRoot.add(plinthMesh);

  // Thin brushed brass perimeter inlay band matching the rounded plinth profile
  const trimShape = createRoundedRectShape(TABLE_HALF_W * 2 + 0.18, TABLE_HALF_D * 2 + 0.18, 0.28);
  const trimGeo = new THREE.ExtrudeGeometry(trimShape, {
    depth: 0.045,
    bevelEnabled: false,
    curveSegments: 14,
  });
  trimGeo.rotateX(Math.PI / 2);
  const trimBand = new THREE.Mesh(trimGeo, darkBrassMat);
  trimBand.position.y = -0.395;
  trimBand.castShadow = true;
  trimBand.receiveShadow = true;
  dioramaRoot.add(trimBand);

  // Lower walnut sub-plinth
  const subPlinth = new THREE.Mesh(
    new THREE.BoxGeometry(TABLE_HALF_W * 2 - 0.18, 0.16, TABLE_HALF_D * 2 - 0.18),
    walnutMat,
  );
  subPlinth.position.y = -0.52;
  subPlinth.castShadow = true;
  subPlinth.receiveShadow = true;
  dioramaRoot.add(subPlinth);

  // 4 Turned Brass Isolation Feet (LatheGeometry)
  const footProfile = [
    new THREE.Vector2(0, 0),
    new THREE.Vector2(0.24, 0),
    new THREE.Vector2(0.22, 0.06),
    new THREE.Vector2(0.15, 0.11),
    new THREE.Vector2(0.26, 0.22),
    new THREE.Vector2(0, 0.22),
  ];
  const footGeo = new THREE.LatheGeometry(footProfile, 24);
  const footOffsets: Array<[number, number]> = [
    [-TABLE_HALF_W + 0.65, -TABLE_HALF_D + 0.55],
    [TABLE_HALF_W - 0.65, -TABLE_HALF_D + 0.55],
    [-TABLE_HALF_W + 0.65, TABLE_HALF_D - 0.55],
    [TABLE_HALF_W - 0.65, TABLE_HALF_D - 0.55],
  ];
  for (const [fx, fz] of footOffsets) {
    const foot = new THREE.Mesh(footGeo, brassMat);
    foot.position.set(fx, -0.82, fz);
    foot.castShadow = true;
    foot.receiveShadow = true;
    dioramaRoot.add(foot);
  }

  // Minimalist corner brass lip rail accents (subtle architectural containment cues)
  const railH = 0.06;
  const railThickness = 0.05;
  const railBack = new THREE.Mesh(
    new THREE.BoxGeometry(TABLE_HALF_W * 2 + 0.04, railH, railThickness),
    darkBrassMat,
  );
  railBack.position.set(0, railH / 2, -TABLE_HALF_D - 0.01);
  railBack.castShadow = true;
  dioramaRoot.add(railBack);
  const railFront = railBack.clone();
  railFront.position.z = TABLE_HALF_D + 0.01;
  dioramaRoot.add(railFront);
  const railLeft = new THREE.Mesh(
    new THREE.BoxGeometry(railThickness, railH, TABLE_HALF_D * 2 + 0.04),
    darkBrassMat,
  );
  railLeft.position.set(-TABLE_HALF_W - 0.01, railH / 2, 0);
  railLeft.castShadow = true;
  dioramaRoot.add(railLeft);
  const railRight = railLeft.clone();
  railRight.position.x = TABLE_HALF_W + 0.01;
  dioramaRoot.add(railRight);

  // Invisible raycast plane right at tabletop height (y = 0)
  const hitPlane = new THREE.Mesh(
    new THREE.PlaneGeometry(TABLE_HALF_W * 2, TABLE_HALF_D * 2),
    new THREE.MeshBasicNodeMaterial({ visible: false }),
  );
  hitPlane.rotation.x = -Math.PI / 2;
  dioramaRoot.add(hitPlane);

  // 2. GPU/TSL Shallow-Water Acoustic Ripple Basin (center-right)
  const basinGroup = new THREE.Group();
  basinGroup.position.set(WATER_BASIN.cx, 0, WATER_BASIN.cz);
  dioramaRoot.add(basinGroup);

  // Recessed glazed ceramic bed underneath translucent water
  const basinBedGeo = new THREE.CircleGeometry(1, 56);
  basinBedGeo.rotateX(-Math.PI / 2);
  basinBedGeo.scale(WATER_BASIN.rx * 0.99, 1, WATER_BASIN.rz * 0.99);
  const basinBedMat = new THREE.MeshStandardNodeMaterial({
    color: '#3a5259',
    roughness: 0.42,
    metalness: 0.08,
  });
  const basinBed = new THREE.Mesh(basinBedGeo, basinBedMat);
  basinBed.position.y = 0.005;
  basinBed.receiveShadow = true;
  basinGroup.add(basinBed);

  // Glazed stoneware rim ellipse
  const rimPts = 72;
  const rimCurvePts: THREE.Vector3[] = [];
  for (let i = 0; i < rimPts; i++) {
    const a = (i / rimPts) * Math.PI * 2;
    rimCurvePts.push(new THREE.Vector3(Math.cos(a) * WATER_BASIN.rx, 0.045, Math.sin(a) * WATER_BASIN.rz));
  }
  const rimCurve = new THREE.CatmullRomCurve3(rimCurvePts, true);
  const rimGeo = new THREE.TubeGeometry(rimCurve, 84, 0.075, 14, true);
  const rimMat = new THREE.MeshPhysicalNodeMaterial({
    color: '#d8d0c2',
    roughness: 0.34,
    metalness: 0.02,
    clearcoat: 0.55,
    clearcoatRoughness: 0.22,
  });
  const rimMesh = new THREE.Mesh(rimGeo, rimMat);
  rimMesh.castShadow = true;
  rimMesh.receiveShadow = true;
  basinGroup.add(rimMesh);

  // Elliptical subdivided water sheet (pre-rotated into XZ so TSL positionLocal.xz matches!)
  const waterTimeUniform = uniform(0);
  const rippleUniforms: Vec4Uniform[] = Array.from({ length: MAX_RIPPLE_UNIFORMS }, () =>
    uniform(new THREE.Vector4(0, 0, -20, 0)),
  );
  const waterGeo = new THREE.PlaneGeometry(WATER_BASIN.rx * 2, WATER_BASIN.rz * 2, 72, 60);
  waterGeo.rotateX(-Math.PI / 2);
  // Clamp vertices cleanly into ellipse boundary so water sits strictly inside ceramic rim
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

  const waterMat = buildWaterMaterial(waterTimeUniform, rippleUniforms);
  const waterMesh = new THREE.Mesh(waterGeo, waterMat);
  waterMesh.position.y = 0.055;
  waterMesh.receiveShadow = true;
  basinGroup.add(waterMesh);

  // 3. Minimalist Brushed-Brass Gantry Arch & 5 Tuned Chime Pendulums
  const gantryGroup = new THREE.Group();
  gantryGroup.position.set(0, 0, CHIME_Z);
  dioramaRoot.add(gantryGroup);

  const gantryHalfW = 1.92;
  const gantryHeight = 1.94;
  for (const side of [-1, 1]) {
    const collar = new THREE.Mesh(
      new THREE.CylinderGeometry(0.14, 0.17, 0.08, 20),
      darkBrassMat,
    );
    collar.position.set(side * gantryHalfW, 0.04, 0);
    collar.castShadow = true;
    collar.receiveShadow = true;
    gantryGroup.add(collar);

    const post = new THREE.Mesh(
      new THREE.CylinderGeometry(0.045, 0.052, gantryHeight, 16),
      brassMat,
    );
    post.position.set(side * gantryHalfW, gantryHeight / 2, 0);
    post.castShadow = true;
    gantryGroup.add(post);

    const finial = new THREE.Mesh(new THREE.SphereGeometry(0.072, 16, 12), brassMat);
    finial.position.set(side * gantryHalfW, gantryHeight + 0.03, 0);
    finial.castShadow = true;
    gantryGroup.add(finial);
  }

  const crossbar = new THREE.Mesh(
    new THREE.CylinderGeometry(0.038, 0.038, gantryHalfW * 2 + 0.16, 16),
    brassMat,
  );
  crossbar.rotation.z = Math.PI / 2;
  crossbar.position.y = gantryHeight;
  crossbar.castShadow = true;
  gantryGroup.add(crossbar);

  const chimePivots: Array<{
    pivot: THREE.Group;
    glowUniform: FloatUniform;
  }> = [];
  const wireMat = new THREE.MeshStandardNodeMaterial({
    color: '#2e2a25',
    metalness: 0.7,
    roughness: 0.45,
  });

  CHIME_X.forEach((cx, idx) => {
    const pivot = new THREE.Group();
    pivot.position.set(cx, gantryHeight, 0);
    gantryGroup.add(pivot);

    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.056, 0.012, 10, 18), darkBrassMat);
    ring.rotation.y = Math.PI / 2;
    pivot.add(ring);

    const wireLen = 0.24 + idx * 0.04;
    const wire = new THREE.Mesh(
      new THREE.CylinderGeometry(0.006, 0.006, wireLen, 8),
      wireMat,
    );
    wire.position.y = -wireLen / 2;
    pivot.add(wire);

    const tubeLen = 1.24 - idx * 0.095;
    const glowU = uniform(0);
    const tubeMat = new THREE.MeshStandardNodeMaterial({
      color: '#cfa85e',
      metalness: 0.9,
      roughness: 0.22,
    });
    tubeMat.emissiveNode = color('#f0b64a').mul(glowU).mul(0.55);

    const tube = new THREE.Mesh(
      new THREE.CylinderGeometry(0.068, 0.068, tubeLen, 22),
      tubeMat,
    );
    tube.position.y = -wireLen - tubeLen / 2;
    tube.castShadow = true;
    pivot.add(tube);

    const cap = new THREE.Mesh(
      new THREE.SphereGeometry(0.068, 16, 10),
      darkBrassMat,
    );
    cap.scale.y = 0.45;
    cap.position.y = -wireLen - tubeLen;
    pivot.add(cap);

    chimePivots.push({ pivot, glowUniform: glowU });
  });

  // 4. Glazed Kiln Porcelain Singing Bowl (front-left)
  const bowlGlowU = uniform(0);
  const bowlProfile = [
    new THREE.Vector2(0, 0),
    new THREE.Vector2(0.42, 0),
    new THREE.Vector2(0.48, 0.05),
    new THREE.Vector2(0.68, 0.22),
    new THREE.Vector2(0.8, 0.48),
    new THREE.Vector2(0.82, 0.54),
    new THREE.Vector2(0.75, 0.55),
    new THREE.Vector2(0.66, 0.3),
    new THREE.Vector2(0.46, 0.1),
    new THREE.Vector2(0, 0.06),
  ];
  const bowlGeo = new THREE.LatheGeometry(bowlProfile, 44);
  const bowlMat = new THREE.MeshPhysicalNodeMaterial({
    color: '#eae3d6',
    roughness: 0.22,
    metalness: 0.03,
    clearcoat: 0.72,
    clearcoatRoughness: 0.16,
  });
  bowlMat.emissiveNode = color('#f0d8a8').mul(bowlGlowU).mul(0.32);

  const bowlGroup = new THREE.Group();
  bowlGroup.position.set(PORCELAIN_BOWL.cx, 0, PORCELAIN_BOWL.cz);
  dioramaRoot.add(bowlGroup);

  const bowlCoaster = new THREE.Mesh(
    new THREE.CylinderGeometry(0.56, 0.58, 0.03, 32),
    walnutMat,
  );
  bowlCoaster.position.y = 0.015;
  bowlCoaster.receiveShadow = true;
  bowlGroup.add(bowlCoaster);

  const bowlMesh = new THREE.Mesh(bowlGeo, bowlMat);
  bowlMesh.position.y = 0.02;
  bowlMesh.castShadow = true;
  bowlMesh.receiveShadow = true;
  bowlGroup.add(bowlMesh);

  // Dark raw clay lip ring on singing bowl
  const bowlLip = new THREE.Mesh(
    new THREE.TorusGeometry(0.785, 0.024, 12, 48),
    clayMat,
  );
  bowlLip.rotation.x = Math.PI / 2;
  bowlLip.position.y = 0.56;
  bowlGroup.add(bowlLip);

  // 5. Frosted Glass Prism (center)
  const prismGlowU = uniform(0);
  const prismGroup = new THREE.Group();
  prismGroup.position.set(GLASS_PRISM.cx, 0, GLASS_PRISM.cz);
  dioramaRoot.add(prismGroup);

  const prismBase = new THREE.Mesh(
    new THREE.CylinderGeometry(GLASS_PRISM.r * 1.02, GLASS_PRISM.r * 1.08, 0.06, 6),
    darkBrassMat,
  );
  prismBase.position.y = 0.03;
  prismBase.castShadow = true;
  prismBase.receiveShadow = true;
  prismGroup.add(prismBase);

  const prismMat = new THREE.MeshPhysicalNodeMaterial({
    color: '#cce0e8',
    roughness: 0.14,
    metalness: 0.05,
    transparent: true,
    opacity: 0.8,
    clearcoat: 1.0,
    clearcoatRoughness: 0.06,
    ior: 1.52,
  });
  prismMat.emissiveNode = color('#a6d8eb').mul(prismGlowU).mul(0.55);

  const prismBody = new THREE.Mesh(
    new THREE.CylinderGeometry(GLASS_PRISM.r * 0.72, GLASS_PRISM.r * 0.88, 0.76, 3),
    prismMat,
  );
  prismBody.position.y = 0.44;
  prismBody.rotation.y = 0.48;
  prismBody.castShadow = true;
  prismGroup.add(prismBody);

  const prismCap = new THREE.Mesh(
    new THREE.OctahedronGeometry(GLASS_PRISM.r * 0.44, 0),
    prismMat,
  );
  prismCap.position.y = 0.96;
  prismCap.rotation.set(0.3, 0.55, 0.2);
  prismCap.castShadow = true;
  prismGroup.add(prismCap);

  // 6. Hollow Cedar Acoustic Chamber (back-left)
  const cedarGlowU = uniform(0);
  const cedarGroup = new THREE.Group();
  cedarGroup.position.set(CEDAR_BOX.cx, 0, CEDAR_BOX.cz);
  dioramaRoot.add(cedarGroup);

  const cedarMat = buildCedarWoodMaterial(cedarGlowU);
  const cedarBody = new THREE.Mesh(
    new THREE.BoxGeometry(CEDAR_BOX.hw * 2, CEDAR_BOX.height, CEDAR_BOX.hd * 2),
    cedarMat,
  );
  cedarBody.position.y = CEDAR_BOX.height / 2;
  cedarBody.castShadow = true;
  cedarBody.receiveShadow = true;
  cedarGroup.add(cedarBody);

  // Dark sound-hole slot across front face
  const soundSlot = new THREE.Mesh(
    new THREE.BoxGeometry(CEDAR_BOX.hw * 1.18, 0.075, 0.04),
    new THREE.MeshStandardNodeMaterial({ color: '#1d1612', roughness: 0.95 }),
  );
  soundSlot.position.set(0, CEDAR_BOX.height * 0.5, CEDAR_BOX.hd - 0.01);
  cedarGroup.add(soundSlot);

  // Tiny brass resonance bridge bar on top of cedar box
  const bridgeBar = new THREE.Mesh(
    new THREE.BoxGeometry(CEDAR_BOX.hw * 1.28, 0.032, 0.065),
    brassMat,
  );
  bridgeBar.position.set(0, CEDAR_BOX.height + 0.016, -0.22);
  bridgeBar.castShadow = true;
  cedarGroup.add(bridgeBar);

  // 7. Miniature Micro-Cassette Deck (front-right corner)
  const deckGroup = new THREE.Group();
  deckGroup.position.set(CASSETTE_DECK.cx, 0, CASSETTE_DECK.cz);
  deckGroup.rotation.y = -0.24;
  dioramaRoot.add(deckGroup);

  const deckChassis = new THREE.Mesh(
    new THREE.BoxGeometry(1.86, 0.22, 1.24),
    new THREE.MeshStandardNodeMaterial({ color: '#38342e', metalness: 0.45, roughness: 0.52 }),
  );
  deckChassis.position.y = 0.11;
  deckChassis.castShadow = true;
  deckChassis.receiveShadow = true;
  deckGroup.add(deckChassis);

  // Customizable cassette shell
  let shellColorHex = initialPatch.shellColor || '#b8924a';
  const shellMat = new THREE.MeshStandardNodeMaterial({
    color: shellColorHex,
    roughness: 0.38,
    metalness: 0.18,
  });
  const shellMesh = new THREE.Mesh(new THREE.BoxGeometry(1.56, 0.14, 0.98), shellMat);
  shellMesh.position.set(0, 0.27, -0.04);
  shellMesh.castShadow = true;
  shellMesh.receiveShadow = true;
  deckGroup.add(shellMesh);

  // Dark tape window recess
  const windowBed = new THREE.Mesh(
    new THREE.BoxGeometry(1.06, 0.03, 0.42),
    new THREE.MeshStandardNodeMaterial({ color: '#1b1815', roughness: 0.72 }),
  );
  windowBed.position.set(0, 0.335, -0.22);
  deckGroup.add(windowBed);

  // Twin spinning slotted cassette reels
  const reelToothMat = new THREE.MeshStandardNodeMaterial({ color: '#efe9dc', roughness: 0.36 });
  const tapeOxideMat = new THREE.MeshStandardNodeMaterial({ color: '#3b2419', roughness: 0.62 });
  const reelLeft = buildCassetteReel(0.165, reelToothMat, tapeOxideMat);
  reelLeft.position.set(-0.27, 0.355, -0.22);
  deckGroup.add(reelLeft);
  const reelRight = buildCassetteReel(0.165, reelToothMat, tapeOxideMat);
  reelRight.position.set(0.27, 0.355, -0.22);
  deckGroup.add(reelRight);

  // Subtle translucent acrylic cover glass
  const windowGlass = new THREE.Mesh(
    new THREE.BoxGeometry(1.08, 0.015, 0.44),
    new THREE.MeshPhysicalNodeMaterial({
      color: '#f2f0ea',
      transparent: true,
      opacity: 0.22,
      roughness: 0.08,
      clearcoat: 1.0,
    }),
  );
  windowGlass.position.set(0, 0.388, -0.22);
  deckGroup.add(windowGlass);

  // Miniature speaker grille slats
  for (let i = 0; i < 4; i++) {
    const slat = new THREE.Mesh(
      new THREE.BoxGeometry(0.14, 0.02, 0.028),
      new THREE.MeshStandardNodeMaterial({ color: '#1d1a16', roughness: 0.9 }),
    );
    slat.position.set(0.76, 0.225, -0.32 + i * 0.1);
    deckGroup.add(slat);
  }

  // Record / Play LED indicator
  const ledGlowU = uniform(0.8);
  const ledColorU = uniform(new THREE.Color('#c9983a'));
  const ledMat = new THREE.MeshStandardNodeMaterial({
    color: '#2b2520',
    roughness: 0.25,
  });
  ledMat.emissiveNode = ledColorU.mul(ledGlowU).mul(1.8);
  const ledMesh = new THREE.Mesh(new THREE.SphereGeometry(0.042, 14, 10), ledMat);
  ledMesh.position.set(-0.74, 0.24, 0.46);
  deckGroup.add(ledMesh);

  // Angled J-card label mesh (front apron below tape window) — aligned with HtmlInCanvasController quad projection
  const jcardW = 1.48;
  const jcardH = 0.56;
  const jcardTextureBundle = makeFallbackJCardTexture(
    initialPatch.title,
    initialPatch.subtitle,
    shellColorHex,
  );
  const jcardGeo = new THREE.PlaneGeometry(jcardW, jcardH);
  const jcardMat = new THREE.MeshStandardNodeMaterial({
    map: jcardTextureBundle.texture,
    roughness: 0.85,
    metalness: 0.02,
  });
  const jcardMesh = new THREE.Mesh(jcardGeo, jcardMat);
  jcardMesh.position.set(0.0, 0.34, 0.35);
  jcardMesh.rotation.x = -0.38;
  deckGroup.add(jcardMesh);

  // Dynamic token geometries & materials (pooled cleanly)
  const tokenGeos: Record<AcousticMaterial, THREE.BufferGeometry> = {
    glass: new THREE.SphereGeometry(0.18, 22, 16),
    porcelain: new THREE.SphereGeometry(0.2, 22, 16),
    wood: new THREE.BoxGeometry(0.32, 0.26, 0.32),
    brass: new THREE.SphereGeometry(0.19, 22, 16),
    raindrop: new THREE.SphereGeometry(0.105, 16, 12),
    foley: new THREE.CylinderGeometry(0.21, 0.21, 0.09, 24),
  };
  tokenGeos.porcelain.scale(1.0, 0.86, 1.0);
  tokenGeos.raindrop.scale(0.82, 1.38, 0.82);

  const tokenMats: Record<AcousticMaterial, THREE.Material> = {
    glass: new THREE.MeshPhysicalNodeMaterial({
      color: '#7da6b8',
      roughness: 0.08,
      metalness: 0.04,
      transparent: true,
      opacity: 0.82,
      clearcoat: 1.0,
      ior: 1.5,
    }),
    porcelain: new THREE.MeshPhysicalNodeMaterial({
      color: '#ede7dc',
      roughness: 0.24,
      metalness: 0.02,
      clearcoat: 0.65,
      clearcoatRoughness: 0.18,
    }),
    wood: new THREE.MeshStandardNodeMaterial({
      color: '#b88454',
      roughness: 0.72,
      metalness: 0.02,
    }),
    brass: new THREE.MeshStandardNodeMaterial({
      color: '#c9a152',
      roughness: 0.26,
      metalness: 0.88,
    }),
    raindrop: new THREE.MeshPhysicalNodeMaterial({
      color: '#a3c8d8',
      roughness: 0.06,
      metalness: 0.0,
      transparent: true,
      opacity: 0.72,
      clearcoat: 1.0,
    }),
    foley: new THREE.MeshStandardNodeMaterial({
      color: '#d48d3b',
      roughness: 0.34,
      metalness: 0.42,
      emissive: new THREE.Color('#c97a26'),
      emissiveIntensity: 0.45,
    }),
  };

  const tokenGroup = new THREE.Group();
  dioramaRoot.add(tokenGroup);
  const tokenVisuals = new Map<string, TokenVisual>();

  // Remote peer wooden stylus pins
  const peerGroup = new THREE.Group();
  dioramaRoot.add(peerGroup);
  const peerVisuals = new Map<string, PeerVisual>();
  const pinShaftGeo = new THREE.ConeGeometry(0.065, 0.48, 12);
  pinShaftGeo.rotateX(Math.PI);
  const pinKnobGeo = new THREE.SphereGeometry(0.095, 14, 10);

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

  // Spherical damped camera orbit state
  const defaultCamera =
    mode === 'hero'
      ? { az: 0.42, el: 0.56, dist: 12.2, tx: -0.75, ty: 0.18, tz: 0.25 }
      : { az: 0.36, el: 0.62, dist: 11.4, tx: 0.0, ty: 0.12, tz: 0.12 };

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
      physics.spawnToken({ ...t, initialHeight: 0.22 + (t.material === 'raindrop' ? 0.9 : 0.15) });
    }
  }
  applyPatch(initialPatch);

  function syncTokenVisuals(tokens: readonly TokenBody[], frameId: number): void {
    for (const t of tokens) {
      let tv = tokenVisuals.get(t.id);
      if (!tv) {
        const mesh = new THREE.Mesh(tokenGeos[t.material], tokenMats[t.material]);
        mesh.castShadow = t.material !== 'raindrop';
        mesh.receiveShadow = true;
        tokenGroup.add(mesh);
        tv = { mesh, material: t.material, lastUpdated: frameId };
        tokenVisuals.set(t.id, tv);
      }
      tv.mesh.position.set(t.x, t.y, t.z);
      tv.mesh.rotation.set(t.rotX, 0, t.rotZ);
      tv.lastUpdated = frameId;
    }

    for (const [id, tv] of tokenVisuals) {
      if (tv.lastUpdated !== frameId) {
        tokenGroup.remove(tv.mesh);
        tokenVisuals.delete(id);
      }
    }
  }

  // Projection helpers for Chrome 157 HTML-in-Canvas J-card alignment
  const tmpCorner = new THREE.Vector3();
  function computeJCardQuad(
    cssW: number,
    cssH: number,
  ): [ScreenPoint, ScreenPoint, ScreenPoint, ScreenPoint] | null {
    if (cssW <= 0 || cssH <= 0) return null;
    scene.updateMatrixWorld(true);
    camera.updateMatrixWorld(true);

    const hw = jcardW / 2;
    const hh = jcardH / 2;
    const localCorners: Array<[number, number, number]> = [
      [-hw, hh, 0.004], // TL
      [hw, hh, 0.004],  // TR
      [hw, -hh, 0.004], // BR
      [-hw, -hh, 0.004],// BL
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

  // Pointer & touch interactions (drop tokens, bow brass chimes, orbit & zoom)
  const raycaster = new THREE.Raycaster();
  const pointerNdc = new THREE.Vector2();
  let isPointerDown = false;
  let isOrbitDragging = false;
  let lastPointerX = 0;
  let lastPointerY = 0;
  let lastHitX: number | null = null;
  let lastHitZ: number | null = null;
  let draggedDistance = 0;

  function notifyFirstInteraction(): void {
    if (!interacted) {
      interacted = true;
      options.onFirstInteraction?.();
    }
  }

  function raycastTabletop(clientX: number, clientY: number): { x: number; z: number } | null {
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    pointerNdc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    pointerNdc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(pointerNdc, camera);
    const hits = raycaster.intersectObject(hitPlane, false);
    if (hits.length === 0) return null;
    const pt = hits[0].point;
    return { x: pt.x, z: pt.z };
  }

  const onPointerDown = (e: PointerEvent) => {
    notifyFirstInteraction();
    isPointerDown = true;
    lastPointerX = e.clientX;
    lastPointerY = e.clientY;
    draggedDistance = 0;
    isOrbitDragging = orbitMode || e.button === 2 || e.altKey || e.shiftKey;
    if (!isOrbitDragging) {
      const hit = raycastTabletop(e.clientX, e.clientY);
      lastHitX = hit?.x ?? null;
      lastHitZ = hit?.z ?? null;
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
      draggedDistance += Math.hypot(dx, dy);
      return;
    }

    const hit = raycastTabletop(e.clientX, e.clientY);
    if (hit) {
      options.onPointerMove?.(hit.x, hit.z, true);
      if (isPointerDown) {
        draggedDistance += Math.hypot(dx, dy);
        // Dragging horizontally across the brass chimes continuously bows them!
        if (Math.abs(hit.z - CHIME_Z) < 0.72) {
          const speedX = lastHitX !== null ? (hit.x - lastHitX) * 14 : dx * 0.08;
          const speed = Math.min(1.0, Math.max(0.18, Math.abs(speedX)));
          const signed = speedX >= 0 ? speed : -speed;
          physics.bowAt(hit.x, hit.z, signed);
        }
        lastHitX = hit.x;
        lastHitZ = hit.z;
      }
    } else {
      options.onPointerMove?.(0, 0, false);
    }
  };

  const onPointerUp = (e: PointerEvent) => {
    if (!isPointerDown) return;
    const wasOrbit = isOrbitDragging;
    isPointerDown = false;
    isOrbitDragging = false;

    if (!wasOrbit && draggedDistance < 10) {
      const hit = raycastTabletop(e.clientX, e.clientY);
      if (hit) {
        const zoneEv = physics.triggerZoneAt(hit.x, hit.z, activeMaterial);
        if (!zoneEv || activeMaterial === 'raindrop') {
          physics.spawnToken({ material: activeMaterial, x: hit.x, z: hit.z });
        }
      }
    }
    lastHitX = null;
    lastHitZ = null;
  };

  const onContextMenu = (e: MouseEvent) => e.preventDefault();

  const onWheel = (e: WheelEvent) => {
    if (mode === 'hero' && !orbitMode && !e.ctrlKey && !e.metaKey) {
      // Allow smooth editorial page scrolling on landing hero
      return;
    }
    e.preventDefault();
    targetDist = Math.min(16.5, Math.max(5.6, targetDist + e.deltaY * 0.008));
  };

  canvas.addEventListener('pointerdown', onPointerDown);
  window.addEventListener('pointermove', onPointerMove);
  window.addEventListener('pointerup', onPointerUp);
  canvas.addEventListener('contextmenu', onContextMenu);
  canvas.addEventListener('wheel', onWheel, { passive: false });

  // Resize observer keeps crisp DPR sizing
  function syncSize(): void {
    const parent = canvas.parentElement;
    const width = Math.max(1, parent?.clientWidth || canvas.clientWidth || window.innerWidth);
    const height = Math.max(1, parent?.clientHeight || canvas.clientHeight || window.innerHeight);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    renderer.setSize(width, height, false);
  }
  syncSize();
  const resizeObserver = new ResizeObserver(() => syncSize());
  resizeObserver.observe(canvas.parentElement ?? canvas);

  // Main render loop
  let disposed = false;
  let lastNow = performance.now();
  let frameCounter = 0;
  let fpsAccum = 0;
  let fpsFrames = 0;
  let telemetryTimer = 0;
  let reelAngle = 0;

  const renderFrame = (now: number) => {
    if (disposed) return;
    const rawDt = Math.max(0, (now - lastNow) * 0.001);
    lastNow = now;
    const dt = Math.min(rawDt, 0.05);
    frameCounter++;

    // Smooth theme palette transitions
    const pal = THEME_PALETTES[currentTheme];
    const tLerp = Math.min(1, dt * 6);
    activeBg.lerp(pal.bg, tLerp);
    activeFog.lerp(pal.fog, tLerp);
    (scene.background as THREE.Color).copy(activeBg);
    (scene.fog as THREE.Fog).color.copy(activeFog);
    floorMat.color.lerp(pal.floor, tLerp);
    keyLight.color.lerp(pal.keyColor, tLerp);
    keyLight.intensity += (pal.keyIntensity - keyLight.intensity) * tLerp;
    hemiLight.color.lerp(pal.hemiSky, tLerp);
    hemiLight.groundColor.lerp(pal.hemiGround, tLerp);
    hemiLight.intensity += (pal.hemiIntensity - hemiLight.intensity) * tLerp;
    rimLight.color.lerp(pal.rimColor, tLerp);
    rimLight.intensity += (pal.rimIntensity - rimLight.intensity) * tLerp;
    envFill.intensity += (pal.envFillIntensity - envFill.intensity) * tLerp;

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

    for (const ev of step.collisions) options.onCollision(ev);
    for (const ev of step.bowEvents) options.onBow(ev);

    // Sync GPU/TSL ripple uniforms
    for (let i = 0; i < MAX_RIPPLE_UNIFORMS; i++) {
      const r = step.ripples[i];
      if (r) {
        rippleUniforms[i].value.set(
          r.x - WATER_BASIN.cx,
          r.z - WATER_BASIN.cz,
          r.startTime,
          r.strength,
        );
      } else {
        rippleUniforms[i].value.set(0, 0, -20, 0);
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

    bowlGlowU.value = step.bowlGlow;
    prismGlowU.value = step.prismGlow;
    cedarGlowU.value = step.cedarGlow;

    // Sync cassette twin reels with wow & flutter wobble
    if (tapeState.playing) {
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

    // Sync dynamic tokens & peer stylus pins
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

    // Update rolling telemetry every ~400ms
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
      options.onTelemetry?.({ ...telemetry });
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
      const zoneEv = physics.triggerZoneAt(x, z, m);
      if (!zoneEv || m === 'raindrop') {
        physics.spawnToken({ material: m, x, z });
      }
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
      const rect = canvas.getBoundingClientRect();
      return computeJCardQuad(rect.width, rect.height);
    },
    getJCardMVP(cssW, cssH) {
      return getJCardMVP(cssW, cssH);
    },
    getJCardTransform() {
      const rect = canvas.getBoundingClientRect();
      return getJCardMVP(rect.width, rect.height)?.matrix ?? null;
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

      // Top corner studio stamp
      targetCtx.fillStyle = currentTheme === 'dark' ? 'rgba(246,240,228,0.68)' : 'rgba(38,32,26,0.68)';
      targetCtx.font = `600 ${Math.round(width * 0.022)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
      targetCtx.fillText('PHONORIUM · ZERO-SERVER STUDIO', pad, pad + 18);
    },
    dispose() {
      disposed = true;
      renderer.setAnimationLoop(null);
      resizeObserver.disconnect();
      canvas.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      canvas.removeEventListener('contextmenu', onContextMenu);
      canvas.removeEventListener('wheel', onWheel);
      jcardTextureBundle.texture.dispose();
      plinthGeo.dispose();
      bowlGeo.dispose();
      footGeo.dispose();
      waterGeo.dispose();
      rimGeo.dispose();
      jcardGeo.dispose();
      pinShaftGeo.dispose();
      pinKnobGeo.dispose();
      Object.values(tokenGeos).forEach((g) => g.dispose());
      Object.values(tokenMats).forEach((m) => m.dispose());
      void renderer.dispose();
    },
  };
}
