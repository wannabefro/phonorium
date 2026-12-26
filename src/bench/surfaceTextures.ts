import * as THREE from 'three/webgpu';
import type { EnvironmentId } from '../types/phonorium';

export interface PbrTexturePair {
  /** sRGB base color / albedo map. */
  albedo: THREE.CanvasTexture;
  /** Linear packed data map: R = roughness, G = bump height, B = wetness / clearcoat mask. */
  data: THREE.CanvasTexture;
}

export type BackdropTextureKind =
  | 'linen'
  | 'moss'
  | 'stone'
  | 'concrete-col'
  | 'walnut-desk'
  | 'basalt-col'
  | 'basin-bed'
  | 'tide-albedo';

type Rgb = [number, number, number];

const causticCache: { tex: THREE.CanvasTexture | null } = { tex: null };
const patinaCache: { tex: THREE.CanvasTexture | null } = { tex: null };
const clothCache: { tex: THREE.CanvasTexture | null } = { tex: null };
const brushedCache = new Map<string, THREE.CanvasTexture>();
const plinthCache = new Map<EnvironmentId, PbrTexturePair>();
const porcelainCache = new Map<EnvironmentId, PbrTexturePair>();
const cedarCache = new Map<EnvironmentId, PbrTexturePair>();
const backdropCache = new Map<BackdropTextureKind, THREE.CanvasTexture>();

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function hexToRgb(hex: string): Rgb {
  const raw = hex.replace('#', '');
  const n = parseInt(raw, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function mixRgb(a: Rgb, b: Rgb, t: number): Rgb {
  const k = clamp01(t);
  return [
    a[0] + (b[0] - a[0]) * k,
    a[1] + (b[1] - a[1]) * k,
    a[2] + (b[2] - a[2]) * k,
  ];
}

function scaleRgb(a: Rgb, s: number): Rgb {
  return [a[0] * s, a[1] * s, a[2] * s];
}

function toByte(v: number): number {
  const r = Math.round(v);
  return r < 0 ? 0 : r > 255 ? 255 : r;
}

function hash2i(ix: number, iy: number, seed: number): number {
  let h = (Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(seed, 1442695041)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

/** Smoothly tiled periodic 2D value noise over domain [0, 1) x [0, 1) with integer period `periodX` x `periodY`. */
function valueNoise2DPeriodic(
  u: number,
  v: number,
  periodX: number,
  periodY: number,
  seed: number,
): number {
  const px = ((u % 1) + 1) % 1;
  const py = ((v % 1) + 1) % 1;
  const x = px * periodX;
  const y = py * periodY;
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);

  const x0 = ((ix % periodX) + periodX) % periodX;
  const x1 = (x0 + 1) % periodX;
  const y0 = ((iy % periodY) + periodY) % periodY;
  const y1 = (y0 + 1) % periodY;

  const n00 = hash2i(x0, y0, seed);
  const n10 = hash2i(x1, y0, seed);
  const n01 = hash2i(x0, y1, seed);
  const n11 = hash2i(x1, y1, seed);

  const nx0 = n00 + (n10 - n00) * sx;
  const nx1 = n01 + (n11 - n01) * sx;
  return nx0 + (nx1 - nx0) * sy;
}

/** Periodic 2D fBm returning values centered around [0, 1]. */
function fbm2D(
  u: number,
  v: number,
  basePeriod: number,
  octaves: number,
  seed: number,
  persistence = 0.5,
  basePeriodY = basePeriod,
): number {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let px = basePeriod;
  let py = basePeriodY;
  for (let o = 0; o < octaves; o++) {
    sum += valueNoise2DPeriodic(u, v, px, py, seed + o * 97) * amp;
    norm += amp;
    amp *= persistence;
    px *= 2;
    py *= 2;
  }
  return norm > 0 ? sum / norm : 0.5;
}

interface WorleyGrid {
  cells: number;
  fx: Float32Array;
  fy: Float32Array;
}

function makeWorleyGrid(cells: number, seed: number, jitter = 0.9): WorleyGrid {
  const total = cells * cells;
  const fx = new Float32Array(total);
  const fy = new Float32Array(total);
  const pad = (1 - jitter) * 0.5;
  for (let cy = 0; cy < cells; cy++) {
    for (let cx = 0; cx < cells; cx++) {
      const idx = cy * cells + cx;
      fx[idx] = pad + hash2i(cx, cy, seed) * jitter;
      fy[idx] = pad + hash2i(cx, cy, seed + 531) * jitter;
    }
  }
  return { cells, fx, fy };
}

/** Fast toroidal 2D Worley returning normalized { f1, f2 } distances in cell-space units. */
function worley2D(
  u: number,
  v: number,
  grid: WorleyGrid,
): { f1: number; f2: number } {
  const cells = grid.cells;
  const x = (((u % 1) + 1) % 1) * cells;
  const y = (((v % 1) + 1) % 1) * cells;
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fracX = x - ix;
  const fracY = y - iy;

  let d1 = 9;
  let d2 = 9;
  for (let oy = -1; oy <= 1; oy++) {
    const cy = (iy + oy + cells) % cells;
    const row = cy * cells;
    for (let ox = -1; ox <= 1; ox++) {
      const cx = (ix + ox + cells) % cells;
      const idx = row + cx;
      const dx = ox + grid.fx[idx] - fracX;
      const dy = oy + grid.fy[idx] - fracY;
      const d = dx * dx + dy * dy;
      if (d < d1) {
        d2 = d1;
        d1 = d;
      } else if (d < d2) {
        d2 = d;
      }
    }
  }
  return { f1: Math.sqrt(d1), f2: Math.sqrt(d2) };
}

function finalizeTexture(canvas: HTMLCanvasElement, isSrgb: boolean): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 4;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.colorSpace = isSrgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function createCanvasPair(size: number): {
  albedoCanvas: HTMLCanvasElement;
  albedoCtx: CanvasRenderingContext2D;
  albedoImg: ImageData;
  dataCanvas: HTMLCanvasElement;
  dataCtx: CanvasRenderingContext2D;
  dataImg: ImageData;
} {
  const albedoCanvas = document.createElement('canvas');
  albedoCanvas.width = size;
  albedoCanvas.height = size;
  const albedoCtx = albedoCanvas.getContext('2d')!;
  const albedoImg = albedoCtx.createImageData(size, size);

  const dataCanvas = document.createElement('canvas');
  dataCanvas.width = size;
  dataCanvas.height = size;
  const dataCtx = dataCanvas.getContext('2d')!;
  const dataImg = dataCtx.createImageData(size, size);

  return { albedoCanvas, albedoCtx, albedoImg, dataCanvas, dataCtx, dataImg };
}

function createSingleCanvas(size: number): {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  img: ImageData;
} {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(size, size);
  return { canvas, ctx, img };
}

/** 256×256 seamless toroidal Voronoi caustic ridge texture (bright filaments along cell boundaries). */
export function getCausticTexture(): THREE.CanvasTexture {
  if (causticCache.tex) return causticCache.tex;
  const size = 256;
  const { canvas, ctx, img } = createSingleCanvas(size);
  const data = img.data;
  const gA = makeWorleyGrid(6, 701, 0.92);
  const gB = makeWorleyGrid(9, 719, 0.88);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const wa = worley2D(u, v, gA);
      const wb = worley2D(u, v, gB);
      // Cell-border ridge highlights mimic crisp refracted water caustic ribbons
      const ridgeA = 1 - smoothstep(0.0, 0.24, wa.f2 - wa.f1);
      const ridgeB = 1 - smoothstep(0.0, 0.28, wb.f2 - wb.f1);
      const cellGlow = Math.pow(clamp01(wa.f1 * 1.15), 2.1) * 0.55;
      const val = clamp01(Math.max(ridgeA * 0.85, ridgeB * 0.55) * 0.72 + cellGlow * 0.55);
      const byte = toByte(val * 255);
      const idx = (y * size + x) * 4;
      data[idx] = byte;
      data[idx + 1] = byte;
      data[idx + 2] = byte;
      data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  causticCache.tex = finalizeTexture(canvas, false);
  return causticCache.tex;
}

/** 256×256 seamless brushed-metal lathe micro-groove texture for `bumpMap()`. */
export function getBrushedMetalTexture(seed = 13, horizontal = false): THREE.CanvasTexture {
  const key = `${seed}-${horizontal ? 'h' : 'v'}`;
  const cached = brushedCache.get(key);
  if (cached) return cached;

  const size = 256;
  const { canvas, ctx, img } = createSingleCanvas(size);
  const data = img.data;

  let s = seed >>> 0;
  const rand = () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0xffffffff;
  };

  const lineBase = new Float32Array(size);
  for (let i = 0; i < size; i++) {
    lineBase[i] = 0.25 + rand() * 0.5 + 0.15 * Math.sin((i / size) * Math.PI * 18);
  }

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const a = horizontal ? y : x;
      const b = horizontal ? x : y;
      const fine = Math.sin((b / size) * Math.PI * 6 + lineBase[a] * 6.283) * 0.08;
      const grain = (rand() - 0.5) * 0.08;
      const v = toByte((lineBase[a] + fine + grain) * 255);
      const idx = (y * size + x) * 4;
      data[idx] = v;
      data[idx + 1] = v;
      data[idx + 2] = v;
      data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  const tex = finalizeTexture(canvas, false);
  tex.repeat.set(horizontal ? 2 : 3, horizontal ? 3 : 1);
  brushedCache.set(key, tex);
  return tex;
}

/** 128×128 seamless woven silk / emerald baize bump texture. */
export function getWovenClothTexture(): THREE.CanvasTexture {
  if (clothCache.tex) return clothCache.tex;
  const size = 128;
  const { canvas, ctx, img } = createSingleCanvas(size);
  const d = img.data;

  let s = 419;
  const rand = () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0xffffffff;
  };

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const warp = Math.sin((x / size) * Math.PI * 32) * 0.5 + 0.5;
      const weft = Math.sin((y / size) * Math.PI * 32) * 0.5 + 0.5;
      const basket = (x + y) % 4 < 2 ? warp * 0.65 + weft * 0.35 : weft * 0.65 + warp * 0.35;
      const fuzz = (rand() - 0.5) * 0.16;
      const v = toByte((basket * 0.8 + 0.1 + fuzz) * 255);
      const idx = (y * size + x) * 4;
      d[idx] = v;
      d[idx + 1] = v;
      d[idx + 2] = v;
      d[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  const tex = finalizeTexture(canvas, false);
  tex.repeat.set(8, 8);
  clothCache.tex = tex;
  return tex;
}

/** 128×128 seamless periodic fBm wear/patina mask replacing 3D noise on metals. */
export function getPatinaTexture(): THREE.CanvasTexture {
  if (patinaCache.tex) return patinaCache.tex;
  const size = 128;
  const { canvas, ctx, img } = createSingleCanvas(size);
  const d = img.data;

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const wear = fbm2D(u, v, 4, 2, 811, 0.5);
      const byte = toByte(clamp01(wear) * 255);
      const idx = (y * size + x) * 4;
      d[idx] = byte;
      d[idx + 1] = byte;
      d[idx + 2] = byte;
      d[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  patinaCache.tex = finalizeTexture(canvas, false);
  return patinaCache.tex;
}

/** 512×512 seamless PBR albedo + packed data map (R=roughness, G=bump height, B=wetness/clearcoat mask). */
export function getPlinthTextures(envId: EnvironmentId): PbrTexturePair {
  const cached = plinthCache.get(envId);
  if (cached) return cached;

  const size = 512;
  const { albedoCanvas, albedoCtx, albedoImg, dataCanvas, dataCtx, dataImg } = createCanvasPair(size);
  const aData = albedoImg.data;
  const dData = dataImg.data;
  const TWO_PI = Math.PI * 2;

  switch (envId) {
    case 'hinoki-atelier': {
      const cDark = hexToRgb('#c19663');
      const cLight = hexToRgb('#e5cea8');
      const cPore = hexToRgb('#aa7e4d');
      for (let y = 0; y < size; y++) {
        const v = y / size;
        for (let x = 0; x < size; x++) {
          const u = x / size;
          const warp = fbm2D(u, v, 2, 3, 101, 0.5) - 0.5;
          const ringCoord = v * TWO_PI * 4.0 + warp * 5.6;
          const rings = Math.sin(ringCoord) * 0.5 + 0.5;
          const fineRings = Math.sin(ringCoord * 3.0) * 0.5 + 0.5;
          const rays = valueNoise2DPeriodic(u, v, 4, 24, 113);
          const pores = valueNoise2DPeriodic(u, v, 16, 64, 127);
          const height = clamp01(rings * 0.42 + fineRings * 0.24 + rays * 0.22 + pores * 0.12);

          const toneT = clamp01(rings * 0.62 + fineRings * 0.26 + rays * 0.12);
          const base = mixRgb(cDark, cLight, toneT);
          const col = mixRgb(base, cPore, smoothstep(0.65, 0.94, pores) * 0.22);
          const rough = lerp(0.36, 0.62, clamp01(fineRings * 0.55 + pores * 0.45));

          const idx = (y * size + x) * 4;
          aData[idx] = toByte(col[0]);
          aData[idx + 1] = toByte(col[1]);
          aData[idx + 2] = toByte(col[2]);
          aData[idx + 3] = 255;
          dData[idx] = toByte(rough * 255);
          dData[idx + 1] = toByte(height * 255);
          dData[idx + 2] = 72;
          dData[idx + 3] = 255;
        }
      }
      break;
    }

    case 'kyoto-garden': {
      const cDark = hexToRgb('#262b27');
      const cLight = hexToRgb('#474e45');
      const gMineral = makeWorleyGrid(10, 223, 0.9);
      for (let y = 0; y < size; y++) {
        const v = y / size;
        for (let x = 0; x < size; x++) {
          const u = x / size;
          const grain = fbm2D(u, v, 6, 3, 211, 0.52);
          const mineral = clamp01(worley2D(u, v, gMineral).f1 * 1.15);
          const microPore = valueNoise2DPeriodic(u, v, 32, 32, 227);
          const puddleNoise = fbm2D(u, v, 2, 2, 239, 0.5);
          const wetness = smoothstep(0.42, 0.64, puddleNoise);

          const stone = mixRgb(cDark, cLight, clamp01(grain * 0.65 + mineral * 0.35));
          const col = mixRgb(stone, scaleRgb(stone, 0.58), wetness);
          const rough = lerp(0.66, 0.16, wetness);
          const height = clamp01(mineral * 0.45 + grain * 0.35 + microPore * 0.2);

          const idx = (y * size + x) * 4;
          aData[idx] = toByte(col[0]);
          aData[idx + 1] = toByte(col[1]);
          aData[idx + 2] = toByte(col[2]);
          aData[idx + 3] = 255;
          dData[idx] = toByte(rough * 255);
          dData[idx + 1] = toByte(height * 255);
          dData[idx + 2] = toByte(wetness * 255);
          dData[idx + 3] = 255;
        }
      }
      break;
    }

    case 'echo-cistern': {
      const cDark = hexToRgb('#5d6266');
      const cLight = hexToRgb('#888c8e');
      const cSeam = hexToRgb('#3b3f42');
      const cPit = hexToRgb('#3d4145');
      const gVoids = makeWorleyGrid(28, 331, 0.96);
      for (let y = 0; y < size; y++) {
        const v = y / size;
        const plankWave = Math.abs(Math.sin(v * Math.PI * 6));
        const plankSeam = smoothstep(0.0, 0.036, plankWave);
        const plankIdx = Math.floor(v * 6);
        const plankTone = hash2i(plankIdx, 3, 307);
        for (let x = 0; x < size; x++) {
          const u = x / size;
          const concreteFbm = fbm2D(u, v, 4, 3, 317, 0.5);
          const shutterGrain = fbm2D(u, v, 2, 2, 311, 0.5, 24);
          const airVoids = worley2D(u, v, gVoids).f1;
          const voidCluster = smoothstep(0.52, 0.82, fbm2D(u, v, 5, 2, 353, 0.5));
          const pitMask = (1 - smoothstep(0.015, 0.075, airVoids)) * voidCluster;
          const dampPatch = smoothstep(0.48, 0.76, fbm2D(u, v, 2, 2, 347, 0.5));

          const baseGray = mixRgb(
            cDark,
            cLight,
            clamp01(concreteFbm * 0.52 + shutterGrain * 0.24 + plankTone * 0.24),
          );
          const seamed = mixRgb(cSeam, baseGray, plankSeam);
          const pitted = mixRgb(seamed, cPit, pitMask * 0.28);
          const col = mixRgb(pitted, scaleRgb(pitted, 0.76), dampPatch * 0.65);
          const rough = lerp(0.76, 0.42, dampPatch * 0.8);
          const height = clamp01(
            0.28 + plankSeam * 0.46 + concreteFbm * 0.2 + shutterGrain * 0.08 - pitMask * 0.14,
          );

          const idx = (y * size + x) * 4;
          aData[idx] = toByte(col[0]);
          aData[idx + 1] = toByte(col[1]);
          aData[idx + 2] = toByte(col[2]);
          aData[idx + 3] = 255;
          dData[idx] = toByte(rough * 255);
          dData[idx + 1] = toByte(height * 255);
          dData[idx + 2] = toByte(dampPatch * 160);
          dData[idx + 3] = 255;
        }
      }
      break;
    }

    case 'clockmaker-conservatory': {
      const cDark = hexToRgb('#221108');
      const cLight = hexToRgb('#5c3318');
      const cPore = hexToRgb('#1a0d06');
      const gBurl = makeWorleyGrid(9, 421, 0.9);
      for (let y = 0; y < size; y++) {
        const v = y / size;
        for (let x = 0; x < size; x++) {
          const u = x / size;
          const swirl = fbm2D(u, v, 3, 3, 409, 0.56) - 0.5;
          const wu = u + swirl * 0.2;
          const wv = v + swirl * 0.16;
          const eyeNoise = clamp01(worley2D(wu, wv, gBurl).f1 * 1.15);
          const rings = Math.sin(v * TWO_PI * 7.0 + swirl * 12.0 + eyeNoise * 5.2) * 0.5 + 0.5;
          const pores = valueNoise2DPeriodic(u, v, 32, 64, 439);
          const burlMix = clamp01(rings * 0.55 + eyeNoise * 0.45);

          const base = mixRgb(cDark, cLight, burlMix);
          const col = mixRgb(base, cPore, smoothstep(0.62, 0.92, pores) * 0.24);
          const rough = lerp(0.16, 0.34, clamp01(pores * 0.6 + burlMix * 0.25));
          const height = clamp01(rings * 0.4 + pores * 0.35 + eyeNoise * 0.15);

          const idx = (y * size + x) * 4;
          aData[idx] = toByte(col[0]);
          aData[idx + 1] = toByte(col[1]);
          aData[idx + 2] = toByte(col[2]);
          aData[idx + 3] = 255;
          dData[idx] = toByte(rough * 255);
          dData[idx + 1] = toByte(height * 255);
          dData[idx + 2] = 220;
          dData[idx + 3] = 255;
        }
      }
      break;
    }

    case 'tidal-cove': {
      const cDark = hexToRgb('#151b21');
      const cLight = hexToRgb('#2f3b45');
      const cVein = hexToRgb('#5d6f7a');
      const cSalt = hexToRgb('#b6c2c9');
      const gGrain = makeWorleyGrid(12, 523, 0.94);
      for (let y = 0; y < size; y++) {
        const v = y / size;
        for (let x = 0; x < size; x++) {
          const u = x / size;
          // Domain-warped organic basalt fractures (zero concentric Worley rings, zero chunky flecks)
          const warpX = fbm2D(u, v, 2, 2, 503, 0.5) - 0.5;
          const warpY = fbm2D(u + 0.31, v + 0.17, 2, 2, 509, 0.5) - 0.5;
          const wu = u + warpX * 0.22;
          const wv = v + warpY * 0.18;

          const basaltFbm = fbm2D(wu, wv, 4, 3, 521, 0.54);
          const fineGrain = clamp01(worley2D(wu, wv, gGrain).f1 * 1.15);
          const crackA = Math.abs(fbm2D(wu, wv, 4, 3, 541, 0.52) - 0.5) * 2;
          const veinsA = 1 - smoothstep(0.0, 0.055, crackA);
          const crackB = Math.abs(fbm2D(wu * 1.7 + 0.19, wv * 1.7 + 0.41, 6, 2, 547, 0.5) - 0.5) * 2;
          const veinsB = 1 - smoothstep(0.0, 0.038, crackB);
          const veins = clamp01(veinsA * 0.85 + veinsB * 0.45);
          const sprayMask = smoothstep(0.52, 0.8, fbm2D(u, v, 3, 2, 563, 0.5));
          const flecks = (hash2i(x, y, 557) > 0.986 ? 1 : 0) * sprayMask;
          const wetness = smoothstep(0.28, 0.72, fbm2D(u, v, 2, 2, 563, 0.5));

          const stoneRaw = mixRgb(cDark, cLight, clamp01(basaltFbm * 0.78 + fineGrain * 0.22));
          const stone = mixRgb(stoneRaw, scaleRgb(stoneRaw, 0.78), wetness * 0.65);
          const veined = mixRgb(stone, cVein, veins * 0.38);
          const col = mixRgb(veined, cSalt, flecks * 0.26);
          const rough = lerp(0.48, 0.12, clamp01(wetness + flecks * 0.35));
          const height = clamp01(0.25 + basaltFbm * 0.5 + fineGrain * 0.2 - veins * 0.26);

          const idx = (y * size + x) * 4;
          aData[idx] = toByte(col[0]);
          aData[idx + 1] = toByte(col[1]);
          aData[idx + 2] = toByte(col[2]);
          aData[idx + 3] = 255;
          dData[idx] = toByte(rough * 255);
          dData[idx + 1] = toByte(height * 255);
          dData[idx + 2] = toByte(wetness * 255);
          dData[idx + 3] = 255;
        }
      }
      break;
    }
  }

  albedoCtx.putImageData(albedoImg, 0, 0);
  dataCtx.putImageData(dataImg, 0, 0);
  const pair: PbrTexturePair = {
    albedo: finalizeTexture(albedoCanvas, true),
    data: finalizeTexture(dataCanvas, false),
  };
  plinthCache.set(envId, pair);
  return pair;
}

/** 256×256 seamless glazed stoneware crackle & iron-fleck porcelain textures. */
export function getPorcelainTextures(envId: EnvironmentId): PbrTexturePair {
  const cached = porcelainCache.get(envId);
  if (cached) return cached;

  const size = 256;
  const { albedoCanvas, albedoCtx, albedoImg, dataCanvas, dataCtx, dataImg } = createCanvasPair(size);
  const aData = albedoImg.data;
  const dData = dataImg.data;

  const primaryHex =
    envId === 'kyoto-garden'
      ? '#dce3db'
      : envId === 'tidal-cove'
        ? '#e2e6e6'
        : envId === 'echo-cistern'
          ? '#dedad2'
          : '#efe8da';
  const warmHex = envId === 'kyoto-garden' ? '#bccab9' : '#d6c7ae';
  const cPrimary = hexToRgb(primaryHex);
  const cWarm = hexToRgb(warmHex);
  const cCrackle = hexToRgb('#807363');
  const cIron = hexToRgb('#42362a');
  const gCells = makeWorleyGrid(9, 607, 0.85);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const w = worley2D(u, v, gCells);
      const crackle = 1 - smoothstep(0.0, 0.065, w.f2 - w.f1);
      const fleck = smoothstep(0.81, 0.93, valueNoise2DPeriodic(u, v, 32, 32, 613));
      const blush = fbm2D(u, v, 3, 2, 619, 0.5);

      const glazed = mixRgb(cPrimary, cWarm, blush * 0.48);
      const crackled = mixRgb(glazed, cCrackle, crackle * 0.25);
      const col = mixRgb(crackled, cIron, fleck * 0.46);
      const rough = lerp(0.14, 0.28, clamp01(crackle * 0.6 + blush * 0.3));
      const height = clamp01(0.5 + w.f1 * 0.2 - crackle * 0.32);

      const idx = (y * size + x) * 4;
      aData[idx] = toByte(col[0]);
      aData[idx + 1] = toByte(col[1]);
      aData[idx + 2] = toByte(col[2]);
      aData[idx + 3] = 255;
      dData[idx] = toByte(rough * 255);
      dData[idx + 1] = toByte(height * 255);
      dData[idx + 2] = 240;
      dData[idx + 3] = 255;
    }
  }

  albedoCtx.putImageData(albedoImg, 0, 0);
  dataCtx.putImageData(dataImg, 0, 0);
  const pair: PbrTexturePair = {
    albedo: finalizeTexture(albedoCanvas, true),
    data: finalizeTexture(dataCanvas, false),
  };
  porcelainCache.set(envId, pair);
  return pair;
}

/** 256×256 seamless cedar / walnut resonator box textures. */
export function getCedarTextures(envId: EnvironmentId): PbrTexturePair {
  const cached = cedarCache.get(envId);
  if (cached) return cached;

  const size = 256;
  const { albedoCanvas, albedoCtx, albedoImg, dataCanvas, dataCtx, dataImg } = createCanvasPair(size);
  const aData = albedoImg.data;
  const dData = dataImg.data;

  const isConservatory = envId === 'clockmaker-conservatory';
  const darkHex = isConservatory ? '#402414' : envId === 'kyoto-garden' ? '#5e3c27' : '#744729';
  const lightHex = isConservatory ? '#754627' : envId === 'kyoto-garden' ? '#8c5d3c' : '#b3794c';
  const cDark = hexToRgb(darkHex);
  const cLight = hexToRgb(lightHex);
  const roughMin = isConservatory ? 0.28 : 0.44;

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const warp = fbm2D(u, v, 3, 2, 653, 0.5) - 0.5;
      const rings = Math.sin(v * Math.PI * 10 + warp * 8.4) * 0.5 + 0.5;
      const fibers = valueNoise2DPeriodic(u, v, 16, 48, 661);
      const g = clamp01(rings * 0.68 + fibers * 0.32);

      const col = mixRgb(cDark, cLight, g);
      const rough = lerp(roughMin, 0.72, fibers);
      const height = clamp01(rings * 0.45 + fibers * 0.55);

      const idx = (y * size + x) * 4;
      aData[idx] = toByte(col[0]);
      aData[idx + 1] = toByte(col[1]);
      aData[idx + 2] = toByte(col[2]);
      aData[idx + 3] = 255;
      dData[idx] = toByte(rough * 255);
      dData[idx + 1] = toByte(height * 255);
      dData[idx + 2] = isConservatory ? 170 : 65;
      dData[idx + 3] = 255;
    }
  }

  albedoCtx.putImageData(albedoImg, 0, 0);
  dataCtx.putImageData(dataImg, 0, 0);
  const pair: PbrTexturePair = {
    albedo: finalizeTexture(albedoCanvas, true),
    data: finalizeTexture(dataCanvas, false),
  };
  cedarCache.set(envId, pair);
  return pair;
}

/** 256×256 seamless sRGB albedo textures for macro backdrops and basin bed. */
export function getBackdropTexture(kind: BackdropTextureKind): THREE.CanvasTexture {
  const cached = backdropCache.get(kind);
  if (cached) return cached;

  const size = 256;
  const { canvas, ctx, img } = createSingleCanvas(size);
  const d = img.data;

  switch (kind) {
    case 'linen': {
      const cA = hexToRgb('#cfc6b4');
      const cB = hexToRgb('#dcd4c4');
      for (let y = 0; y < size; y++) {
        const v = y / size;
        for (let x = 0; x < size; x++) {
          const u = x / size;
          const weave = (Math.sin((x / size) * Math.PI * 64) * Math.sin((y / size) * Math.PI * 64)) * 0.16;
          const n = clamp01(fbm2D(u, v, 8, 2, 709, 0.5) + weave);
          const col = mixRgb(cA, cB, n);
          const idx = (y * size + x) * 4;
          d[idx] = toByte(col[0]);
          d[idx + 1] = toByte(col[1]);
          d[idx + 2] = toByte(col[2]);
          d[idx + 3] = 255;
        }
      }
      break;
    }
    case 'moss': {
      const cA = hexToRgb('#2d4a26');
      const cB = hexToRgb('#5b7c3e');
      for (let y = 0; y < size; y++) {
        const v = y / size;
        for (let x = 0; x < size; x++) {
          const u = x / size;
          const n = fbm2D(u, v, 8, 3, 733, 0.55);
          const col = mixRgb(cA, cB, n);
          const idx = (y * size + x) * 4;
          d[idx] = toByte(col[0]);
          d[idx + 1] = toByte(col[1]);
          d[idx + 2] = toByte(col[2]);
          d[idx + 3] = 255;
        }
      }
      break;
    }
    case 'stone': {
      const cA = hexToRgb('#5c615b');
      const cB = hexToRgb('#7b8078');
      for (let y = 0; y < size; y++) {
        const v = y / size;
        for (let x = 0; x < size; x++) {
          const u = x / size;
          const n = fbm2D(u, v, 6, 3, 743, 0.5);
          const col = mixRgb(cA, cB, n);
          const idx = (y * size + x) * 4;
          d[idx] = toByte(col[0]);
          d[idx + 1] = toByte(col[1]);
          d[idx + 2] = toByte(col[2]);
          d[idx + 3] = 255;
        }
      }
      break;
    }
    case 'concrete-col': {
      const cA = hexToRgb('#4d5359');
      const cB = hexToRgb('#70767b');
      for (let y = 0; y < size; y++) {
        const v = y / size;
        for (let x = 0; x < size; x++) {
          const u = x / size;
          const n = fbm2D(u, v, 4, 2, 757, 0.5);
          const col = mixRgb(cA, cB, n);
          const idx = (y * size + x) * 4;
          d[idx] = toByte(col[0]);
          d[idx + 1] = toByte(col[1]);
          d[idx + 2] = toByte(col[2]);
          d[idx + 3] = 255;
        }
      }
      break;
    }
    case 'walnut-desk': {
      const cA = hexToRgb('#2d1b10');
      const cB = hexToRgb('#59361e');
      for (let y = 0; y < size; y++) {
        const v = y / size;
        for (let x = 0; x < size; x++) {
          const u = x / size;
          const warp = fbm2D(u, v, 3, 2, 769, 0.5) - 0.5;
          const grain = Math.sin(v * Math.PI * 8 + warp * 5.2) * 0.5 + 0.5;
          const n = clamp01(grain * 0.6 + fbm2D(u, v, 4, 2, 773, 0.5) * 0.4);
          const col = mixRgb(cA, cB, n);
          const idx = (y * size + x) * 4;
          d[idx] = toByte(col[0]);
          d[idx + 1] = toByte(col[1]);
          d[idx + 2] = toByte(col[2]);
          d[idx + 3] = 255;
        }
      }
      break;
    }
    case 'basalt-col': {
      const cA = hexToRgb('#1c2329');
      const cB = hexToRgb('#36414a');
      for (let y = 0; y < size; y++) {
        const v = y / size;
        for (let x = 0; x < size; x++) {
          const u = x / size;
          const n = fbm2D(u, v, 5, 3, 787, 0.52);
          const col = mixRgb(cA, cB, n);
          const idx = (y * size + x) * 4;
          d[idx] = toByte(col[0]);
          d[idx + 1] = toByte(col[1]);
          d[idx + 2] = toByte(col[2]);
          d[idx + 3] = 255;
        }
      }
      break;
    }
    case 'basin-bed': {
      // Neutral light-mid grayscale mineral mottle meant to be multiplied by each world's basinBed tint
      for (let y = 0; y < size; y++) {
        const v = y / size;
        for (let x = 0; x < size; x++) {
          const u = x / size;
          const n = fbm2D(u, v, 4, 2, 821, 0.5);
          const tone = lerp(0.76, 1.24, n);
          const byte = toByte(clamp01(tone * 0.78) * 255);
          const idx = (y * size + x) * 4;
          d[idx] = byte;
          d[idx + 1] = byte;
          d[idx + 2] = byte;
          d[idx + 3] = 255;
        }
      }
      break;
    }
    case 'tide-albedo': {
      const cA = hexToRgb('#153340');
      const cB = hexToRgb('#2f6470');
      for (let y = 0; y < size; y++) {
        const v = y / size;
        for (let x = 0; x < size; x++) {
          const u = x / size;
          const n = fbm2D(u, v, 4, 2, 829, 0.5);
          const col = mixRgb(cA, cB, n);
          const idx = (y * size + x) * 4;
          d[idx] = toByte(col[0]);
          d[idx + 1] = toByte(col[1]);
          d[idx + 2] = toByte(col[2]);
          d[idx + 3] = 255;
        }
      }
      break;
    }
  }

  ctx.putImageData(img, 0, 0);
  const tex = finalizeTexture(canvas, true);
  backdropCache.set(kind, tex);
  return tex;
}
