import * as THREE from 'three/webgpu';
import {
  abs,
  bumpMap,
  clamp,
  color,
  cos,
  cross,
  dFdx,
  dFdy,
  dot,
  exp,
  faceDirection,
  float,
  Fn,
  max,
  mix,
  normalView,
  normalize,
  positionLocal,
  positionView,
  pow,
  sign,
  sin,
  smoothstep,
  sqrt,
  texture,
  transformNormalToView,
  uniform,
  uv,
  vec2,
  vec3,
} from 'three/tsl';
import type { AcousticMaterial, EnvironmentId, RenderQuality } from '../types/phonorium';
import {
  getBackdropTexture,
  getBrushedMetalTexture,
  getCausticTexture,
  getCedarTextures,
  getPatinaTexture,
  getPlinthTextures,
  getPorcelainTextures,
  getWovenClothTexture,
} from './surfaceTextures';

const makeFloatUniform = (v = 0) => uniform(v);
const makeVec4Uniform = () => uniform(new THREE.Vector4(0, 0, 0, 0));
type FloatUniformNode = ReturnType<typeof makeFloatUniform>;
type Vec4UniformNode = ReturnType<typeof makeVec4Uniform>;

export interface StageMaterialSet {
  plinth: THREE.MeshPhysicalNodeMaterial;
  trim: THREE.MeshStandardNodeMaterial;
  subPlinth: THREE.MeshStandardNodeMaterial;
  rail: THREE.MeshStandardNodeMaterial;
  metalPrimary: THREE.MeshStandardNodeMaterial;
  metalDark: THREE.MeshStandardNodeMaterial;
  ceramicRim: THREE.MeshPhysicalNodeMaterial;
  basinBed: THREE.MeshStandardNodeMaterial;
  bowl: THREE.MeshPhysicalNodeMaterial;
  bowlLip: THREE.MeshStandardNodeMaterial;
  coaster: THREE.MeshPhysicalNodeMaterial;
  prism: THREE.MeshPhysicalNodeMaterial;
  cedarBox: THREE.MeshPhysicalNodeMaterial;
  chimeTube: (glowU: FloatUniformNode) => THREE.MeshStandardNodeMaterial;
  /**
   * Ripple uniforms are CPU-precomputed per frame as:
   * `vec4(localX, localZ, waveFront, decayedAmp)` where inactive slots carry `w = 0`.
   */
  water: (
    uTime: FloatUniformNode,
    ripples: Vec4UniformNode[],
    rx: number,
    rz: number,
  ) => THREE.MeshPhysicalNodeMaterial;
  dispose(): void;
}

interface EnvWaterTint {
  shallow: string;
  deep: string;
  attenuation: string;
  caustic: string;
  crest: string;
  causticStrength: number;
  attenuationDist: number;
}

const ENV_WATER_TINTS: Record<EnvironmentId, EnvWaterTint> = {
  'hinoki-atelier': {
    shallow: '#7cb1ba',
    deep: '#2b5866',
    attenuation: '#3b7380',
    caustic: '#fff0cf',
    crest: '#eef6f5',
    causticStrength: 0.36,
    attenuationDist: 0.65,
  },
  'kyoto-garden': {
    shallow: '#6b9487',
    deep: '#1e3a34',
    attenuation: '#2f5a50',
    caustic: '#d8eddd',
    crest: '#e1eeea',
    causticStrength: 0.32,
    attenuationDist: 0.55,
  },
  'echo-cistern': {
    shallow: '#557d8c',
    deep: '#13242c',
    attenuation: '#1d3844',
    caustic: '#d1ecfa',
    crest: '#ddebf2',
    causticStrength: 0.42,
    attenuationDist: 0.58,
  },
  'clockmaker-conservatory': {
    shallow: '#5c948c',
    deep: '#1b3d3b',
    attenuation: '#265c58',
    caustic: '#fae8b9',
    crest: '#ebf5f2',
    causticStrength: 0.34,
    attenuationDist: 0.62,
  },
  'tidal-cove': {
    shallow: '#4d9299',
    deep: '#122f3c',
    attenuation: '#1d5463',
    caustic: '#ffe6bd',
    crest: '#f5f2eb',
    causticStrength: 0.44,
    attenuationDist: 0.48,
  },
};

function track<T extends { dispose(): void }>(bucket: Array<{ dispose(): void }>, item: T): T {
  bucket.push(item);
  return item;
}

/**
 * Screen-space Mikkelsen bump mapping driven by seamless planar-sampled height maps.
 * Avoids UV tangent seams across beveled ExtrudeGeometry faces on both WebGPU and WebGL 2.
 */
function proceduralBump(heightNode: Parameters<typeof float>[0], bumpScale: number) {
  return Fn(() => {
    const h = float(heightNode);
    const dHx = dFdx(h).mul(float(bumpScale));
    const dHy = dFdy(h).mul(float(bumpScale));
    const vSigmaX = dFdx(positionView);
    const vSigmaY = dFdy(positionView);
    const vN = normalView;
    const r1 = cross(vSigmaY, vN);
    const r2 = cross(vN, vSigmaX);
    const fDet = dot(vSigmaX, r1).mul(faceDirection);
    const vGrad = sign(fDet).mul(r1.mul(dHx).add(r2.mul(dHy)));
    const perturbed = vN.mul(abs(fDet)).sub(vGrad);
    return normalize(perturbed.add(vN.mul(float(0.0001))));
  })();
}

/** Smooth radial ambient-occlusion contact shadow decal texture for grounding props & tokens. */
export function createContactShadowTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const half = size * 0.5;

  ctx.clearRect(0, 0, size, size);
  const grad = ctx.createRadialGradient(half, half, 0, half, half, half);
  grad.addColorStop(0.0, 'rgba(15, 11, 7, 0.58)');
  grad.addColorStop(0.28, 'rgba(15, 11, 7, 0.42)');
  grad.addColorStop(0.56, 'rgba(15, 11, 7, 0.20)');
  grad.addColorStop(0.80, 'rgba(15, 11, 7, 0.06)');
  grad.addColorStop(1.0, 'rgba(15, 11, 7, 0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function buildMetalMaterial(
  baseHex: string,
  patinaHex: string,
  patinaStrength: number,
  metalness: number,
  roughMin: number,
  roughMax: number,
  brushedTex: THREE.CanvasTexture,
  bumpScale: number,
): THREE.MeshStandardNodeMaterial {
  const mat = new THREE.MeshStandardNodeMaterial({
    metalness,
    envMapIntensity: 1.15,
  });
  const p = positionLocal;
  const patinaUv = vec2(p.x.add(p.y.mul(0.7)), p.z.add(p.y.mul(0.5))).mul(0.45);
  const wear = texture(getPatinaTexture(), patinaUv).r;
  const patinaMask = smoothstep(0.42, 0.82, wear).mul(float(patinaStrength));

  mat.colorNode = mix(color(baseHex), color(patinaHex), patinaMask);
  mat.roughnessNode = mix(
    float(roughMin),
    float(roughMax),
    clamp(wear.mul(0.7).add(patinaMask.mul(0.55)), 0, 1),
  );
  mat.normalNode = bumpMap(texture(brushedTex, uv()), float(bumpScale));
  return mat;
}

function buildPlinthMaterial(envId: EnvironmentId): THREE.MeshPhysicalNodeMaterial {
  const p = positionLocal;
  const plinthTex = getPlinthTextures(envId);
  const plinthUv = vec2(p.x.add(p.y.mul(0.35)), p.z.add(p.y.mul(0.45))).mul(0.24);
  const albedoSample = texture(plinthTex.albedo, plinthUv);
  const dataSample = texture(plinthTex.data, plinthUv);

  switch (envId) {
    case 'hinoki-atelier': {
      const mat = new THREE.MeshPhysicalNodeMaterial({
        metalness: 0.02,
        clearcoat: 0.28,
        clearcoatRoughness: 0.34,
        sheen: 0.2,
        sheenColor: new THREE.Color('#f4dfbc'),
        sheenRoughness: 0.65,
        envMapIntensity: 0.85,
      });
      mat.colorNode = albedoSample.rgb;
      mat.roughnessNode = dataSample.r;
      mat.normalNode = proceduralBump(dataSample.g, 0.0045);
      return mat;
    }

    case 'kyoto-garden': {
      const mat = new THREE.MeshPhysicalNodeMaterial({
        metalness: 0.05,
        clearcoatRoughness: 0.09,
        envMapIntensity: 1.05,
      });
      // Slight subtle dampness/moss hugging outer rim (pure analytical ops, zero noise)
      const edgeMoss = smoothstep(0.84, 1.02, max(abs(p.x).div(4.25), abs(p.z).div(2.7)));
      mat.colorNode = mix(albedoSample.rgb, color('#3b4e34'), edgeMoss.mul(0.35));
      mat.roughnessNode = dataSample.r;
      mat.clearcoatNode = mix(float(0.18), float(0.72), dataSample.b);
      mat.normalNode = proceduralBump(dataSample.g, 0.011);
      return mat;
    }

    case 'echo-cistern': {
      const mat = new THREE.MeshPhysicalNodeMaterial({
        metalness: 0.03,
        clearcoat: 0.24,
        clearcoatRoughness: 0.36,
        envMapIntensity: 0.92,
      });
      mat.colorNode = albedoSample.rgb;
      mat.roughnessNode = dataSample.r;
      mat.normalNode = proceduralBump(dataSample.g, 0.012);
      return mat;
    }

    case 'clockmaker-conservatory': {
      const mat = new THREE.MeshPhysicalNodeMaterial({
        metalness: 0.02,
        clearcoat: 0.82,
        clearcoatRoughness: 0.08,
        envMapIntensity: 1.05,
      });
      mat.colorNode = albedoSample.rgb;
      mat.roughnessNode = dataSample.r;
      mat.normalNode = proceduralBump(dataSample.g, 0.0038);
      return mat;
    }

    case 'tidal-cove': {
      const mat = new THREE.MeshPhysicalNodeMaterial({
        metalness: 0.06,
        clearcoat: 0.86,
        clearcoatRoughness: 0.12,
        envMapIntensity: 1.15,
      });
      mat.colorNode = albedoSample.rgb;
      mat.roughnessNode = dataSample.r;
      mat.normalNode = proceduralBump(dataSample.g, 0.012);
      return mat;
    }
  }
}

function buildCedarBoxMaterial(
  envId: EnvironmentId,
  cedarGlow: FloatUniformNode,
): THREE.MeshPhysicalNodeMaterial {
  const isConservatory = envId === 'clockmaker-conservatory';
  const mat = new THREE.MeshPhysicalNodeMaterial({
    metalness: 0.03,
    clearcoat: isConservatory ? 0.65 : 0.25,
    clearcoatRoughness: isConservatory ? 0.14 : 0.34,
    envMapIntensity: 0.95,
  });
  const p = positionLocal;
  const cedarTex = getCedarTextures(envId);
  const cedarUv = vec2(p.x.add(p.y.mul(0.5)), p.z.add(p.y.mul(0.4))).mul(0.85);
  const albedoSample = texture(cedarTex.albedo, cedarUv);
  const dataSample = texture(cedarTex.data, cedarUv);

  mat.colorNode = albedoSample.rgb;
  mat.roughnessNode = dataSample.r;
  mat.normalNode = proceduralBump(dataSample.g, 0.005);
  mat.emissiveNode = color('#c47434').mul(cedarGlow).mul(0.24);
  return mat;
}

function buildPorcelainBowlMaterial(
  envId: EnvironmentId,
  bowlGlow: FloatUniformNode,
): THREE.MeshPhysicalNodeMaterial {
  const mat = new THREE.MeshPhysicalNodeMaterial({
    metalness: 0.02,
    clearcoat: 0.95,
    clearcoatRoughness: 0.08,
    envMapIntensity: 1.1,
  });
  const pTex = getPorcelainTextures(envId);
  const pUv = uv().mul(vec2(3.0, 2.0));
  const albedoSample = texture(pTex.albedo, pUv);
  const dataSample = texture(pTex.data, pUv);

  mat.colorNode = albedoSample.rgb;
  mat.roughnessNode = dataSample.r;
  mat.normalNode = proceduralBump(dataSample.g, 0.0028);
  mat.emissiveNode = color('#f2d7a2').mul(bowlGlow).mul(0.34);
  return mat;
}

function buildCrystalPrismMaterial(
  envId: EnvironmentId,
  quality: RenderQuality,
  prismGlow: FloatUniformNode,
): THREE.MeshPhysicalNodeMaterial {
  const isCinema = quality === 'cinema';
  const tintHex = isCinema
    ? envId === 'tidal-cove'
      ? '#cfe8eb'
      : envId === 'clockmaker-conservatory'
        ? '#e4eef0'
        : '#d7ebf2'
    : envId === 'tidal-cove'
      ? '#78b0c6'
      : '#8cc2d4';

  const mat = new THREE.MeshPhysicalNodeMaterial({
    color: tintHex,
    roughness: isCinema ? 0.04 : 0.03,
    metalness: isCinema ? 0.02 : 0.06,
    ior: 1.52,
    clearcoat: 1.0,
    clearcoatRoughness: isCinema ? 0.03 : 0.02,
    iridescence: isCinema ? 0.18 : 0.26,
    iridescenceIOR: 1.35,
    envMapIntensity: isCinema ? 1.3 : 1.85,
    ...(isCinema
      ? {
          transmission: 0.9,
          thickness: 0.6,
          dispersion: 0.2,
          attenuationColor: new THREE.Color('#b4dbe6'),
          attenuationDistance: 1.8,
          transparent: false,
        }
      : {
          transparent: true,
          depthWrite: false,
        }),
  });
  if (!isCinema) {
    const viewDot = abs(dot(normalize(positionView.negate()), normalView));
    const fresnel = pow(clamp(float(1.0).sub(viewDot), 0.0, 1.0), float(2.4));
    mat.opacityNode = mix(float(0.16), float(0.68), fresnel);
  }
  mat.emissiveNode = color('#9bd7ee').mul(prismGlow).mul(0.55);
  return mat;
}

export function createEnvironmentMaterials(
  envId: EnvironmentId,
  quality: RenderQuality,
  glowUniforms: { bowlGlow: FloatUniformNode; prismGlow: FloatUniformNode; cedarGlow: FloatUniformNode },
): StageMaterialSet {
  const resources: Array<{ dispose(): void }> = [];

  // Module-cached textures — intentionally NOT added to `resources` so switching worlds stays instant
  const brushedMetalTex = getBrushedMetalTexture(17, false);
  const brushedHorizTex = getBrushedMetalTexture(53, true);
  const clothTex = getWovenClothTexture();
  const bedTex = getBackdropTexture('basin-bed');
  const causticTex = getCausticTexture();

  const plinth = track(resources, buildPlinthMaterial(envId));

  let trim: THREE.MeshStandardNodeMaterial;
  let subPlinth: THREE.MeshStandardNodeMaterial;
  let rail: THREE.MeshStandardNodeMaterial;
  let metalPrimary: THREE.MeshStandardNodeMaterial;
  let metalDark: THREE.MeshStandardNodeMaterial;
  let ceramicRim: THREE.MeshPhysicalNodeMaterial;
  let basinBed: THREE.MeshStandardNodeMaterial;
  let bowlLip: THREE.MeshStandardNodeMaterial;
  let coaster: THREE.MeshPhysicalNodeMaterial;

  switch (envId) {
    case 'hinoki-atelier':
      metalPrimary = track(resources, buildMetalMaterial('#cfa85c', '#9e7738', 0.24, 0.94, 0.16, 0.3, brushedMetalTex, 0.012));
      metalDark = track(resources, buildMetalMaterial('#7a5e2f', '#4e3b1d', 0.35, 0.88, 0.24, 0.42, brushedHorizTex, 0.015));
      trim = track(resources, buildMetalMaterial('#a88446', '#6b5126', 0.3, 0.9, 0.22, 0.36, brushedHorizTex, 0.014));
      rail = metalDark;
      subPlinth = track(resources, new THREE.MeshStandardNodeMaterial({ color: '#423023', roughness: 0.68, metalness: 0.04 }));
      ceramicRim = track(resources, new THREE.MeshPhysicalNodeMaterial({ color: '#dcd4c4', roughness: 0.26, clearcoat: 0.72, clearcoatRoughness: 0.14 }));
      basinBed = track(resources, new THREE.MeshStandardNodeMaterial({ color: '#39525a', roughness: 0.42, metalness: 0.06 }));
      bowlLip = track(resources, new THREE.MeshStandardNodeMaterial({ color: '#4d4136', roughness: 0.84, metalness: 0.02 }));
      coaster = track(resources, new THREE.MeshPhysicalNodeMaterial({ color: '#5b4230', roughness: 0.62, clearcoat: 0.2, sheen: 0.25, sheenColor: new THREE.Color('#9c7858') }));
      break;

    case 'kyoto-garden':
      metalPrimary = track(resources, buildMetalMaterial('#8a7148', '#48705f', 0.58, 0.88, 0.22, 0.46, brushedMetalTex, 0.016));
      metalDark = track(resources, buildMetalMaterial('#4a4236', '#335748', 0.65, 0.82, 0.3, 0.54, brushedHorizTex, 0.018));
      trim = metalDark;
      rail = metalDark;
      subPlinth = track(resources, new THREE.MeshStandardNodeMaterial({ color: '#282d29', roughness: 0.82, metalness: 0.04 }));
      ceramicRim = track(resources, new THREE.MeshPhysicalNodeMaterial({ color: '#5d665b', roughness: 0.42, clearcoat: 0.52, clearcoatRoughness: 0.22 }));
      basinBed = track(resources, new THREE.MeshStandardNodeMaterial({ color: '#263834', roughness: 0.52, metalness: 0.05 }));
      bowlLip = track(resources, new THREE.MeshStandardNodeMaterial({ color: '#3b3730', roughness: 0.9, metalness: 0.02 }));
      coaster = track(resources, new THREE.MeshPhysicalNodeMaterial({ color: '#4a5a42', roughness: 0.88, sheen: 0.82, sheenColor: new THREE.Color('#7f966e'), sheenRoughness: 0.78 }));
      coaster.normalNode = bumpMap(texture(clothTex, uv()), float(0.02));
      break;

    case 'echo-cistern':
      metalPrimary = track(resources, buildMetalMaterial('#9e6844', '#5c3c28', 0.48, 0.86, 0.26, 0.52, brushedMetalTex, 0.018));
      metalDark = track(resources, buildMetalMaterial('#443f3d', '#6e4028', 0.52, 0.8, 0.34, 0.58, brushedHorizTex, 0.02));
      trim = track(resources, buildMetalMaterial('#5e5854', '#7a492d', 0.4, 0.82, 0.3, 0.5, brushedHorizTex, 0.016));
      rail = metalDark;
      subPlinth = track(resources, new THREE.MeshStandardNodeMaterial({ color: '#303437', roughness: 0.78, metalness: 0.06 }));
      ceramicRim = track(resources, new THREE.MeshPhysicalNodeMaterial({ color: '#8f9396', roughness: 0.36, clearcoat: 0.45, clearcoatRoughness: 0.28 }));
      basinBed = track(resources, new THREE.MeshStandardNodeMaterial({ color: '#1d2d34', roughness: 0.48, metalness: 0.08 }));
      bowlLip = track(resources, new THREE.MeshStandardNodeMaterial({ color: '#3b3938', roughness: 0.86, metalness: 0.06 }));
      coaster = track(resources, new THREE.MeshPhysicalNodeMaterial({ color: '#4c4f52', roughness: 0.72, clearcoat: 0.16 }));
      break;

    case 'clockmaker-conservatory':
      metalPrimary = track(resources, buildMetalMaterial('#dcb566', '#a88136', 0.16, 0.96, 0.12, 0.22, brushedMetalTex, 0.008));
      metalDark = track(resources, buildMetalMaterial('#7a5926', '#4a3515', 0.28, 0.92, 0.18, 0.32, brushedHorizTex, 0.01));
      trim = metalPrimary;
      rail = metalDark;
      subPlinth = track(resources, new THREE.MeshStandardNodeMaterial({ color: '#2b1910', roughness: 0.48, metalness: 0.04 }));
      ceramicRim = track(resources, new THREE.MeshPhysicalNodeMaterial({ color: '#e6dcc8', roughness: 0.2, clearcoat: 0.88, clearcoatRoughness: 0.1 }));
      basinBed = track(resources, new THREE.MeshStandardNodeMaterial({ color: '#1d443b', roughness: 0.34, metalness: 0.1 }));
      bowlLip = track(resources, new THREE.MeshStandardNodeMaterial({ color: '#8c6930', roughness: 0.3, metalness: 0.85 }));
      // Emerald baize / velvet cushion coaster
      coaster = track(resources, new THREE.MeshPhysicalNodeMaterial({ color: '#1b5a42', roughness: 0.9, sheen: 0.85, sheenColor: new THREE.Color('#4aa37e'), sheenRoughness: 0.72 }));
      coaster.normalNode = bumpMap(texture(clothTex, uv()), float(0.022));
      break;

    case 'tidal-cove':
      metalPrimary = track(resources, buildMetalMaterial('#a88758', '#4f7a73', 0.52, 0.88, 0.2, 0.42, brushedMetalTex, 0.015));
      metalDark = track(resources, buildMetalMaterial('#4a4942', '#355956', 0.6, 0.84, 0.26, 0.52, brushedHorizTex, 0.018));
      trim = metalDark;
      rail = metalDark;
      subPlinth = track(resources, new THREE.MeshStandardNodeMaterial({ color: '#1a2026', roughness: 0.58, metalness: 0.06 }));
      ceramicRim = track(resources, new THREE.MeshPhysicalNodeMaterial({ color: '#46525b', roughness: 0.24, clearcoat: 0.86, clearcoatRoughness: 0.12 }));
      basinBed = track(resources, new THREE.MeshStandardNodeMaterial({ color: '#162d36', roughness: 0.36, metalness: 0.1 }));
      bowlLip = track(resources, new THREE.MeshStandardNodeMaterial({ color: '#2b3238', roughness: 0.68, metalness: 0.04 }));
      coaster = track(resources, new THREE.MeshPhysicalNodeMaterial({ color: '#5c5548', roughness: 0.78, clearcoat: 0.18, sheen: 0.35, sheenColor: new THREE.Color('#968b76') }));
      break;
  }

  // Cheap mipmapped mineral mottle tint on submerged basin bed (zero per-fragment 3D noise)
  const bedSample = texture(bedTex, uv().mul(2.5)).r;
  basinBed.colorNode = color(basinBed.color).mul(mix(float(0.75), float(1.32), bedSample));

  const bowl = track(resources, buildPorcelainBowlMaterial(envId, glowUniforms.bowlGlow));
  const prism = track(resources, buildCrystalPrismMaterial(envId, quality, glowUniforms.prismGlow));
  const cedarBox = track(resources, buildCedarBoxMaterial(envId, glowUniforms.cedarGlow));

  const chimeBase =
    envId === 'clockmaker-conservatory'
      ? '#e2ba68'
      : envId === 'kyoto-garden'
        ? '#9d8252'
        : envId === 'echo-cistern'
          ? '#b07248'
          : envId === 'tidal-cove'
            ? '#b5925d'
            : '#d6ae60';
  const chimePatina =
    envId === 'kyoto-garden'
      ? '#497360'
      : envId === 'tidal-cove'
        ? '#4c7b73'
        : envId === 'echo-cistern'
          ? '#5e3c28'
          : '#9b7433';
  const chimeMetalness = envId === 'clockmaker-conservatory' ? 0.96 : 0.94;
  const chimePatinaAmt = envId === 'kyoto-garden' || envId === 'tidal-cove' ? 0.36 : 0.16;

  const chimeTube = (glowU: FloatUniformNode): THREE.MeshStandardNodeMaterial => {
    const mat = track(
      resources,
      buildMetalMaterial(
        chimeBase,
        chimePatina,
        chimePatinaAmt,
        chimeMetalness,
        envId === 'clockmaker-conservatory' ? 0.12 : 0.16,
        envId === 'clockmaker-conservatory' ? 0.22 : 0.28,
        brushedMetalTex,
        0.01,
      ),
    );
    mat.emissiveNode = color('#f5bd52').mul(glowU).mul(0.62);
    return mat;
  };

  const waterTint = ENV_WATER_TINTS[envId];
  const water = (
    uTime: FloatUniformNode,
    ripples: Vec4UniformNode[],
    rx: number,
    rz: number,
  ): THREE.MeshPhysicalNodeMaterial => {
    const isCinema = quality === 'cinema';
    const mat = track(
      resources,
      new THREE.MeshPhysicalNodeMaterial({
        metalness: 0.04,
        roughness: isCinema ? 0.05 : 0.045,
        clearcoat: 1.0,
        clearcoatRoughness: 0.03,
        ior: 1.333,
        envMapIntensity: isCinema ? 1.25 : 1.4,
        ...(isCinema
          ? {
              transmission: 0.78,
              thickness: 0.42,
              attenuationColor: new THREE.Color(waterTint.attenuation),
              attenuationDistance: waterTint.attenuationDist,
              transparent: false,
            }
          : {
              transparent: true,
              opacity: 0.72,
            }),
      }),
    );

    // Pre-rotated XZ plane: `positionLocal.xz` maps directly to basin-local (x, z).
    // Ripples are CPU-precomputed as vec4(localX, localZ, waveFront, decayedAmp).
    const evalHeightOnly = Fn(() => {
      const px = positionLocal.x;
      const pz = positionLocal.z;
      const base = sin(px.mul(2.4).add(uTime.mul(0.68)))
        .mul(cos(pz.mul(2.9).sub(uTime.mul(0.52))))
        .mul(0.0045);

      return ripples.reduce((acc, r) => {
        const dx = px.sub(r.x);
        const dz = pz.sub(r.y);
        const dist = sqrt(max(dx.mul(dx).add(dz.mul(dz)), float(0.0004)));
        const diff = dist.sub(r.z);
        const amp = exp(abs(diff).mul(-2.85)).mul(r.w);
        return acc.add(sin(diff.mul(15.5)).mul(amp));
      }, base);
    });

    // Combined analytical ripple gradient evaluation (single unrolled pass in fragment stage)
    const evalField = Fn(() => {
      const px = positionLocal.x;
      const pz = positionLocal.z;
      const sx = sin(px.mul(2.4).add(uTime.mul(0.68)));
      const cx = cos(px.mul(2.4).add(uTime.mul(0.68)));
      const sz = sin(pz.mul(2.9).sub(uTime.mul(0.52)));
      const cz = cos(pz.mul(2.9).sub(uTime.mul(0.52)));

      const hAcc = sx.mul(cz).mul(0.0045).toVar();
      const gxAcc = cx.mul(cz).mul(0.0108).toVar();
      const gzAcc = sx.mul(sz).mul(-0.013).toVar();

      for (let i = 0; i < ripples.length; i++) {
        const r = ripples[i];
        const dx = px.sub(r.x);
        const dz = pz.sub(r.y);
        const dist = sqrt(max(dx.mul(dx).add(dz.mul(dz)), float(0.0004)));
        const diff = dist.sub(r.z);
        const amp = exp(abs(diff).mul(-2.85)).mul(r.w);
        const dWave = cos(diff.mul(15.5)).mul(15.5).mul(amp).div(dist);
        hAcc.addAssign(sin(diff.mul(15.5)).mul(amp));
        gxAcc.addAssign(dWave.mul(dx));
        gzAcc.addAssign(dWave.mul(dz));
      }

      return vec3(hAcc, gxAcc, gzAcc);
    });

    const vHeight = evalHeightOnly();
    const field = evalField();
    mat.positionNode = positionLocal.add(vec3(0, vHeight, 0));
    mat.normalNode = transformNormalToView(
      normalize(vec3(field.y.negate(), float(1.0), field.z.negate())),
    );

    // Beer-Lambert depth absorption from shallow ceramic rim to deeper center
    const nx = positionLocal.x.div(float(Math.max(rx, 0.01)));
    const nz = positionLocal.z.div(float(Math.max(rz, 0.01)));
    const edgeR = clamp(sqrt(max(nx.mul(nx).add(nz.mul(nz)), float(0.0001))), 0.0, 1.0);
    const depth = float(1.0).sub(smoothstep(0.18, 0.96, edgeR));
    const absorbedCol = mix(color(waterTint.shallow), color(waterTint.deep), pow(depth, float(0.85)));

    // Dual counter-scrolling mipmapped Voronoi caustic texture warped gently by active wave gradient
    const cUv1 = vec2(
      positionLocal.x.mul(0.36).add(uTime.mul(0.032)).add(field.y.mul(0.06)),
      positionLocal.z.mul(0.36).sub(uTime.mul(0.024)).add(field.z.mul(0.06)),
    );
    const cUv2 = vec2(
      positionLocal.x.mul(0.46).sub(uTime.mul(0.026)).sub(field.z.mul(0.05)),
      positionLocal.z.mul(0.46).add(uTime.mul(0.03)).add(field.y.mul(0.05)),
    );
    const w1 = texture(causticTex, cUv1).r;
    const w2 = texture(causticTex, cUv2).r;
    const causticRaw = clamp(w1.mul(w2).mul(2.4), 0.0, 1.0);
    const causticRibbon = pow(max(causticRaw, float(0.0001)), float(2.4)).mul(
      float(0.35).add(depth.mul(0.65)),
    );

    const crest = clamp(field.x.mul(16.0), 0.0, 1.0);
    const withCaustic = mix(
      absorbedCol,
      color(waterTint.caustic),
      causticRibbon.mul(float(waterTint.causticStrength * (isCinema ? 1.0 : 0.82))),
    );
    mat.colorNode = mix(withCaustic, color(waterTint.crest), crest.mul(float(isCinema ? 0.36 : 0.16)));
    mat.emissiveNode = color(waterTint.caustic).mul(causticRibbon).mul(float(isCinema ? 0.14 : 0.13));

    return mat;
  };

  return {
    plinth,
    trim,
    subPlinth,
    rail,
    metalPrimary,
    metalDark,
    ceramicRim,
    basinBed,
    bowl,
    bowlLip,
    coaster,
    prism,
    cedarBox,
    chimeTube,
    water,
    dispose: () => {
      for (const r of resources) {
        r.dispose();
      }
      resources.length = 0;
    },
  };
}

export function createLifelikeTokenMaterials(
  quality: RenderQuality,
): Record<AcousticMaterial, THREE.Material> {
  const isCinema = quality === 'cinema';
  const brushed = getBrushedMetalTexture(91, false);
  const porcelainTex = getPorcelainTextures('hinoki-atelier');
  const woodTex = getCedarTextures('hinoki-atelier');

  const glass = new THREE.MeshPhysicalNodeMaterial({
    color: isCinema ? '#9ec5d6' : '#6da5bc',
    roughness: isCinema ? 0.04 : 0.03,
    metalness: 0.02,
    ior: 1.52,
    clearcoat: 1.0,
    clearcoatRoughness: 0.03,
    iridescence: 0.18,
    iridescenceIOR: 1.35,
    envMapIntensity: isCinema ? 1.3 : 1.8,
    ...(isCinema
      ? {
          transmission: 0.9,
          thickness: 0.36,
          dispersion: 0.2,
          attenuationColor: new THREE.Color('#7eb3c9'),
          attenuationDistance: 0.9,
          transparent: false,
        }
      : {
          transparent: true,
          depthWrite: false,
        }),
  });
  if (!isCinema) {
    const viewDot = abs(dot(normalize(positionView.negate()), normalView));
    const fresnel = pow(clamp(float(1.0).sub(viewDot), 0.0, 1.0), float(2.4));
    glass.opacityNode = mix(float(0.2), float(0.72), fresnel);
  }

  const porcelain = new THREE.MeshPhysicalNodeMaterial({
    metalness: 0.02,
    clearcoat: 0.92,
    clearcoatRoughness: 0.11,
    envMapIntensity: 1.08,
  });
  porcelain.colorNode = texture(porcelainTex.albedo, uv()).rgb;
  porcelain.roughnessNode = texture(porcelainTex.data, uv()).r;

  const wood = new THREE.MeshPhysicalNodeMaterial({
    metalness: 0.02,
    clearcoat: 0.28,
    clearcoatRoughness: 0.32,
    envMapIntensity: 0.9,
  });
  wood.colorNode = texture(woodTex.albedo, uv()).rgb;
  wood.roughnessNode = texture(woodTex.data, uv()).r;
  wood.normalNode = proceduralBump(texture(woodTex.data, uv()).g, 0.004);

  const brass = buildMetalMaterial('#dcb564', '#9e7834', 0.2, 0.95, 0.14, 0.26, brushed, 0.01);

  // Sparkling clear Fresnel droplets without triggering redundant full-scene transmission sorting
  const raindrop = new THREE.MeshPhysicalNodeMaterial({
    color: '#c9e6f0',
    roughness: 0.02,
    metalness: 0.0,
    ior: 1.333,
    clearcoat: 1.0,
    clearcoatRoughness: 0.02,
    envMapIntensity: 1.4,
    transparent: true,
    opacity: 0.72,
  });

  // Stamped amber sealing-wax / resin foley disc with subtle rim sheen
  const foley = new THREE.MeshPhysicalNodeMaterial({
    color: '#c97828',
    roughness: 0.22,
    metalness: 0.24,
    clearcoat: 0.88,
    clearcoatRoughness: 0.12,
    emissive: new THREE.Color('#b86016'),
    emissiveIntensity: 0.28,
    envMapIntensity: 1.05,
  });
  const fRing = smoothstep(
    0.68,
    0.86,
    sqrt(max(positionLocal.x.mul(positionLocal.x).add(positionLocal.z.mul(positionLocal.z)), float(0.0001))).div(0.21),
  );
  foley.colorNode = mix(color('#d88732'), color('#a85e1d'), fRing.mul(0.55));

  return { glass, porcelain, wood, brass, raindrop, foley };
}
