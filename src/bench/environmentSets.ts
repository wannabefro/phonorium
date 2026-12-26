import * as THREE from 'three/webgpu';
import {
  abs,
  color,
  cos,
  float,
  mix,
  positionLocal,
  sin,
  smoothstep,
  texture,
  uniform,
  uv,
  vec2,
  vec3,
} from 'three/tsl';
import type { EnvironmentId, RenderQuality } from '../types/phonorium';
import { getBackdropTexture } from './surfaceTextures';

export interface EnvironmentLightingProfile {
  bg: string;
  fog: string;
  fogNear: number;
  fogFar: number;
  floor: string;
  keyColor: string;
  keyIntensity: number;
  keyPos: [number, number, number];
  hemiSky: string;
  hemiGround: string;
  hemiIntensity: number;
  rimColor: string;
  rimIntensity: number;
  rimPos: [number, number, number];
  envIntensity: number;
  exposure: number;
}

export interface EnvironmentBackdropHandle {
  group: THREE.Group;
  lighting: Record<'light' | 'dark', EnvironmentLightingProfile>;
  update(elapsedSec: number, dt: number, audioEnergy: number): void;
  dispose(): void;
}

const LIGHTING_PROFILES: Record<EnvironmentId, Record<'light' | 'dark', EnvironmentLightingProfile>> = {
  'hinoki-atelier': {
    light: {
      bg: '#e8e0d1',
      fog: '#e8e0d1',
      fogNear: 16,
      fogFar: 38,
      floor: '#dcd3c2',
      keyColor: '#fff1d9',
      keyIntensity: 2.5,
      keyPos: [6.8, 11.2, 5.6],
      hemiSky: '#dae6f0',
      hemiGround: '#bfa480',
      hemiIntensity: 0.92,
      rimColor: '#ecc07f',
      rimIntensity: 0.85,
      rimPos: [-7.2, 5.0, -5.5],
      envIntensity: 0.95,
      exposure: 1.0,
    },
    dark: {
      bg: '#1c1915',
      fog: '#1c1915',
      fogNear: 14,
      fogFar: 34,
      floor: '#15120f',
      keyColor: '#ffdfb2',
      keyIntensity: 2.1,
      keyPos: [6.4, 10.6, 5.4],
      hemiSky: '#687990',
      hemiGround: '#3d2d20',
      hemiIntensity: 0.56,
      rimColor: '#e0a552',
      rimIntensity: 1.12,
      rimPos: [-7.5, 4.8, -5.2],
      envIntensity: 0.72,
      exposure: 1.02,
    },
  },
  'kyoto-garden': {
    light: {
      bg: '#cbd3cd',
      fog: '#cbd3cd',
      fogNear: 15,
      fogFar: 36,
      floor: '#484f49',
      keyColor: '#e8f0ed',
      keyIntensity: 2.15,
      keyPos: [5.5, 11.8, 4.8],
      hemiSky: '#b7cdd4',
      hemiGround: '#43543d',
      hemiIntensity: 1.05,
      rimColor: '#e8bc84',
      rimIntensity: 0.68,
      rimPos: [-7.0, 4.6, -4.8],
      envIntensity: 1.0,
      exposure: 0.98,
    },
    dark: {
      bg: '#121817',
      fog: '#121817',
      fogNear: 13,
      fogFar: 32,
      floor: '#171c19',
      keyColor: '#c7d9e0',
      keyIntensity: 1.55,
      keyPos: [5.2, 11.2, 4.4],
      hemiSky: '#43606e',
      hemiGround: '#243022',
      hemiIntensity: 0.52,
      rimColor: '#f0a650',
      rimIntensity: 0.95,
      rimPos: [-7.2, 4.2, -4.5],
      envIntensity: 0.74,
      exposure: 1.04,
    },
  },
  'echo-cistern': {
    light: {
      bg: '#38414a',
      fog: '#38414a',
      fogNear: 14,
      fogFar: 34,
      floor: '#1b272e',
      keyColor: '#eef4fa',
      keyIntensity: 2.85,
      keyPos: [1.4, 13.5, 2.2],
      hemiSky: '#8ba1b2',
      hemiGround: '#2d373d',
      hemiIntensity: 0.78,
      rimColor: '#e69d4c',
      rimIntensity: 0.92,
      rimPos: [-8.0, 3.8, -5.8],
      envIntensity: 0.92,
      exposure: 1.02,
    },
    dark: {
      bg: '#10161c',
      fog: '#10161c',
      fogNear: 12,
      fogFar: 30,
      floor: '#0d151b',
      keyColor: '#d7e8f7',
      keyIntensity: 2.4,
      keyPos: [1.2, 13.0, 2.0],
      hemiSky: '#466178',
      hemiGround: '#1a2429',
      hemiIntensity: 0.45,
      rimColor: '#f09e43',
      rimIntensity: 1.15,
      rimPos: [-8.2, 3.6, -5.6],
      envIntensity: 0.78,
      exposure: 1.08,
    },
  },
  'clockmaker-conservatory': {
    light: {
      bg: '#dfd6c7',
      fog: '#dfd6c7',
      fogNear: 15,
      fogFar: 36,
      floor: '#4c3221',
      keyColor: '#ffefd3',
      keyIntensity: 2.45,
      keyPos: [6.4, 10.6, 5.2],
      hemiSky: '#c7d9ea',
      hemiGround: '#593d28',
      hemiIntensity: 0.88,
      rimColor: '#69c298',
      rimIntensity: 0.56,
      rimPos: [-6.8, 5.2, -5.2],
      envIntensity: 1.05,
      exposure: 0.98,
    },
    dark: {
      bg: '#181410',
      fog: '#181410',
      fogNear: 13,
      fogFar: 32,
      floor: '#1c120b',
      keyColor: '#ffdeb0',
      keyIntensity: 2.1,
      keyPos: [6.0, 10.2, 4.8],
      hemiSky: '#496582',
      hemiGround: '#332014',
      hemiIntensity: 0.48,
      rimColor: '#48ab7e',
      rimIntensity: 0.75,
      rimPos: [-7.0, 4.8, -4.8],
      envIntensity: 0.8,
      exposure: 1.04,
    },
  },
  'tidal-cove': {
    light: {
      bg: '#cfbba7',
      fog: '#cfbda9',
      fogNear: 15,
      fogFar: 36,
      floor: '#1c2f38',
      keyColor: '#ffd1a0',
      keyIntensity: 2.75,
      keyPos: [-7.6, 7.6, -5.4],
      hemiSky: '#8bb4d6',
      hemiGround: '#30434c',
      hemiIntensity: 0.92,
      rimColor: '#ffd59c',
      rimIntensity: 0.95,
      rimPos: [7.8, 4.4, 6.0],
      envIntensity: 1.05,
      exposure: 0.98,
    },
    dark: {
      bg: '#131d26',
      fog: '#182129',
      fogNear: 13,
      fogFar: 32,
      floor: '#0d1a22',
      keyColor: '#f5a967',
      keyIntensity: 2.2,
      keyPos: [-7.8, 6.8, -5.6],
      hemiSky: '#3b5c7a',
      hemiGround: '#1b2c36',
      hemiIntensity: 0.52,
      rimColor: '#f2b174',
      rimIntensity: 1.0,
      rimPos: [7.5, 4.0, 5.8],
      envIntensity: 0.78,
      exposure: 1.05,
    },
  },
};

function seededRand(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0xffffffff;
  };
}

function track<T extends { dispose(): void }>(bucket: Array<{ dispose(): void }>, item: T): T {
  bucket.push(item);
  return item;
}

/** Creates an InstancedMesh of tiny luminous floating motes (works uniformly on WebGPU & WebGL2, avoiding 1px WebGPU point size cap). */
function createAtmosphericMotes(
  group: THREE.Group,
  bucket: Array<{ dispose(): void }>,
  opts: {
    count: number;
    hex: string;
    opacity: number;
    radius: number;
    spreadX: number;
    spreadY: [number, number];
    spreadZ: number;
    seed: number;
  },
): (elapsedSec: number, audioEnergy: number) => void {
  const rand = seededRand(opts.seed);
  const geo = track(bucket, new THREE.SphereGeometry(opts.radius, 6, 4));
  const mat = track(
    bucket,
    new THREE.MeshBasicNodeMaterial({
      color: opts.hex,
      transparent: true,
      opacity: opts.opacity,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    }),
  );
  const inst = new THREE.InstancedMesh(geo, mat, opts.count);
  inst.frustumCulled = false;
  inst.castShadow = false;
  inst.receiveShadow = false;

  const basePositions = new Float32Array(opts.count * 3);
  const phases = new Float32Array(opts.count);
  const speeds = new Float32Array(opts.count);
  const scales = new Float32Array(opts.count);
  const dummy = new THREE.Object3D();

  for (let i = 0; i < opts.count; i++) {
    let x = (rand() - 0.5) * 2 * opts.spreadX;
    const y = opts.spreadY[0] + rand() * (opts.spreadY[1] - opts.spreadY[0]);
    let z = (rand() - 0.5) * 2 * opts.spreadZ;
    // Favor floating gently around flanks & high above the stage so close-up view stays clean
    if (y < 2.2 && Math.abs(x) < 4.5 && Math.abs(z) < 2.9) {
      x += x >= 0 ? 4.6 : -4.6;
    }
    basePositions[i * 3] = x;
    basePositions[i * 3 + 1] = y;
    basePositions[i * 3 + 2] = z;
    phases[i] = rand() * Math.PI * 2;
    speeds[i] = 0.25 + rand() * 0.55;
    scales[i] = 0.65 + rand() * 1.15;

    dummy.position.set(x, y, z);
    dummy.scale.setScalar(scales[i]);
    dummy.updateMatrix();
    inst.setMatrixAt(i, dummy.matrix);
  }
  inst.instanceMatrix.needsUpdate = true;
  group.add(inst);

  return (elapsedSec: number, audioEnergy: number) => {
    const energyLift = 1 + audioEnergy * 0.45;
    for (let i = 0; i < opts.count; i++) {
      const p = phases[i];
      const sp = speeds[i];
      const bx = basePositions[i * 3];
      const by = basePositions[i * 3 + 1];
      const bz = basePositions[i * 3 + 2];
      dummy.position.set(
        bx + Math.sin(elapsedSec * sp * 0.7 + p) * 0.32,
        by + Math.cos(elapsedSec * sp * 0.45 + p * 1.3) * 0.22 * energyLift,
        bz + Math.sin(elapsedSec * sp * 0.55 + p * 2.1) * 0.28,
      );
      const pulse = 0.78 + 0.28 * Math.sin(elapsedSec * 1.2 + p * 3.0);
      dummy.scale.setScalar(scales[i] * pulse);
      dummy.updateMatrix();
      inst.setMatrixAt(i, dummy.matrix);
    }
    inst.instanceMatrix.needsUpdate = true;
    mat.opacity = Math.min(opts.opacity * (0.9 + audioEnergy * 0.45), 0.72);
  };
}

/** Builds a toothed extruded brass clockwork gear with spoked inner cutouts. */
function buildGearGeometry(
  outerR: number,
  rootR: number,
  teeth: number,
  thickness: number,
): THREE.ExtrudeGeometry {
  const shape = new THREE.Shape();
  const step = (Math.PI * 2) / teeth;
  for (let i = 0; i < teeth; i++) {
    const a0 = i * step;
    const a1 = a0 + step * 0.22;
    const a2 = a0 + step * 0.36;
    const a3 = a0 + step * 0.64;
    const a4 = a0 + step * 0.78;
    if (i === 0) shape.moveTo(Math.cos(a0) * rootR, Math.sin(a0) * rootR);
    else shape.lineTo(Math.cos(a0) * rootR, Math.sin(a0) * rootR);
    shape.lineTo(Math.cos(a1) * rootR, Math.sin(a1) * rootR);
    shape.lineTo(Math.cos(a2) * outerR, Math.sin(a2) * outerR);
    shape.lineTo(Math.cos(a3) * outerR, Math.sin(a3) * outerR);
    shape.lineTo(Math.cos(a4) * rootR, Math.sin(a4) * rootR);
  }
  shape.closePath();

  // 4 spoke window cutouts
  const innerRim = rootR * 0.76;
  const hubR = rootR * 0.28;
  if (innerRim - hubR > 0.08) {
    for (let s = 0; s < 4; s++) {
      const sa0 = (s / 4) * Math.PI * 2 + 0.18;
      const sa1 = ((s + 1) / 4) * Math.PI * 2 - 0.18;
      const hole = new THREE.Path();
      hole.moveTo(Math.cos(sa0) * hubR, Math.sin(sa0) * hubR);
      hole.absarc(0, 0, hubR, sa0, sa1, false);
      hole.lineTo(Math.cos(sa1) * innerRim, Math.sin(sa1) * innerRim);
      hole.absarc(0, 0, innerRim, sa1, sa0, true);
      hole.closePath();
      shape.holes.push(hole);
    }
  }

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: thickness,
    bevelEnabled: true,
    bevelThickness: thickness * 0.15,
    bevelSize: 0.008,
    bevelSegments: 1,
    curveSegments: 6,
  });
  geo.rotateX(-Math.PI / 2);
  return geo;
}

/** Builds a delicate 5-lobed crimson Japanese maple leaf geometry. */
function buildMapleLeafGeometry(): THREE.ShapeGeometry {
  const s = new THREE.Shape();
  s.moveTo(0, 0);
  s.lineTo(-0.04, 0.06);
  s.lineTo(-0.14, 0.08);
  s.lineTo(-0.07, 0.13);
  s.lineTo(-0.16, 0.22);
  s.lineTo(-0.05, 0.18);
  s.lineTo(0, 0.3);
  s.lineTo(0.05, 0.18);
  s.lineTo(0.16, 0.22);
  s.lineTo(0.07, 0.13);
  s.lineTo(0.14, 0.08);
  s.lineTo(0.04, 0.06);
  s.closePath();
  const geo = new THREE.ShapeGeometry(s, 4);
  geo.rotateX(-Math.PI / 2);
  geo.scale(0.82, 1, 0.82);
  return geo;
}

/** Adds an angled architectural shadow-casting lattice/window gobo positioned cleanly off-camera along key light vector. */
function addShadowGobo(
  group: THREE.Group,
  bucket: Array<{ dispose(): void }>,
  pos: [number, number, number],
  lookTarget: [number, number, number],
  width: number,
  height: number,
  barsX: number,
  barsY: number,
  barThickness: number,
): void {
  const gobo = new THREE.Group();
  gobo.position.set(pos[0], pos[1], pos[2]);
  gobo.lookAt(lookTarget[0], lookTarget[1], lookTarget[2]);

  const goboMat = track(
    bucket,
    new THREE.MeshBasicNodeMaterial({
      color: '#221d17',
      colorWrite: false,
      depthWrite: false,
      side: THREE.DoubleSide,
    }),
  );

  // Invisible to camera pass while casting delicate architectural shadow stripes from keyLight
  const vGeo = track(bucket, new THREE.BoxGeometry(barThickness, height, 0.05));
  for (let i = 0; i < barsX; i++) {
    const t = barsX === 1 ? 0 : i / (barsX - 1) - 0.5;
    const bar = new THREE.Mesh(vGeo, goboMat);
    bar.position.x = t * width;
    bar.castShadow = true;
    gobo.add(bar);
  }
  const hGeo = track(bucket, new THREE.BoxGeometry(width, barThickness, 0.05));
  for (let j = 0; j < barsY; j++) {
    const t = barsY === 1 ? 0 : j / (barsY - 1) - 0.5;
    const bar = new THREE.Mesh(hGeo, goboMat);
    bar.position.y = t * height;
    bar.castShadow = true;
    gobo.add(bar);
  }
  group.add(gobo);
}

/** Floor level matching dioramaScene.ts brass isolation feet bottom. */
const FLOOR_Y = -0.82;

export function buildEnvironmentBackdrop(
  envId: EnvironmentId,
  quality: RenderQuality,
): EnvironmentBackdropHandle {
  const group = new THREE.Group();
  const bucket: Array<{ dispose(): void }> = [];
  const updaters: Array<(elapsedSec: number, dt: number, audioEnergy: number) => void> = [];
  const isCinema = quality === 'cinema';

  switch (envId) {
    case 'hinoki-atelier': {
      // Extended linen drafting table mat surrounding the plinth footprint
      const matGeo = track(bucket, new THREE.BoxGeometry(16.0, 0.03, 11.4));
      const matMat = track(bucket, new THREE.MeshStandardNodeMaterial({ roughness: 0.94, metalness: 0.0 }));
      matMat.colorNode = texture(getBackdropTexture('linen'), uv().mul(vec2(6.0, 4.5))).rgb;
      const draftingMat = new THREE.Mesh(matGeo, matMat);
      draftingMat.position.set(0, FLOOR_Y + 0.015, 0);
      draftingMat.receiveShadow = true;
      group.add(draftingMat);

      // Subtle brass drafting ruler resting along front-left outer edge
      const brassMat = track(bucket, new THREE.MeshStandardNodeMaterial({ color: '#c49d52', metalness: 0.92, roughness: 0.24 }));
      const ruler = new THREE.Mesh(track(bucket, new THREE.BoxGeometry(3.4, 0.025, 0.26)), brassMat);
      ruler.position.set(-2.6, FLOOR_Y + 0.042, 3.65);
      ruler.rotation.y = 0.07;
      ruler.castShadow = false;
      ruler.receiveShadow = true;
      group.add(ruler);

      // Japanese cedar pencil beside the ruler
      const pencilBody = new THREE.Mesh(
        track(bucket, new THREE.CylinderGeometry(0.038, 0.038, 2.2, 6)),
        track(bucket, new THREE.MeshStandardNodeMaterial({ color: '#5c4b3c', roughness: 0.78 })),
      );
      pencilBody.rotation.z = Math.PI / 2;
      pencilBody.rotation.y = -0.14;
      pencilBody.position.set(2.2, FLOOR_Y + 0.068, 3.72);
      pencilBody.castShadow = false;
      group.add(pencilBody);

      // Articulated brass gooseneck studio lamp at back-left
      const lamp = new THREE.Group();
      lamp.position.set(-5.75, FLOOR_Y, -2.15);
      lamp.rotation.y = 0.42;
      const darkMetal = track(bucket, new THREE.MeshStandardNodeMaterial({ color: '#2f2923', metalness: 0.75, roughness: 0.36 }));
      const base = new THREE.Mesh(track(bucket, new THREE.CylinderGeometry(0.62, 0.7, 0.16, 24)), darkMetal);
      base.position.y = 0.08;
      base.castShadow = true;
      base.receiveShadow = true;
      lamp.add(base);
      const collar = new THREE.Mesh(track(bucket, new THREE.CylinderGeometry(0.18, 0.26, 0.12, 18)), brassMat);
      collar.position.y = 0.2;
      lamp.add(collar);

      const neckCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(0, 0.22, 0),
        new THREE.Vector3(-0.22, 1.45, -0.12),
        new THREE.Vector3(0.18, 2.75, 0.05),
        new THREE.Vector3(1.1, 3.15, 0.18),
        new THREE.Vector3(1.48, 2.8, 0.24),
      ]);
      const neck = new THREE.Mesh(track(bucket, new THREE.TubeGeometry(neckCurve, 28, 0.045, 10, false)), brassMat);
      neck.castShadow = true;
      lamp.add(neck);

      const shadeProfile = [
        new THREE.Vector2(0.06, 0.0),
        new THREE.Vector2(0.24, -0.1),
        new THREE.Vector2(0.46, -0.36),
        new THREE.Vector2(0.56, -0.58),
      ];
      const shadeMat = track(bucket, new THREE.MeshStandardNodeMaterial({ color: '#c49d52', metalness: 0.9, roughness: 0.22, side: THREE.DoubleSide }));
      const shade = new THREE.Mesh(track(bucket, new THREE.LatheGeometry(shadeProfile, 24)), shadeMat);
      shade.position.set(1.48, 2.82, 0.24);
      shade.rotation.z = -0.38;
      shade.castShadow = true;
      lamp.add(shade);

      const bulbMat = track(bucket, new THREE.MeshBasicNodeMaterial());
      bulbMat.colorNode = color('#ffe3a8').mul(float(3.4));
      const bulb = new THREE.Mesh(track(bucket, new THREE.SphereGeometry(0.14, 14, 10)), bulbMat);
      bulb.position.set(1.36, 2.46, 0.24);
      lamp.add(bulb);

      const lampLight = new THREE.PointLight('#ffd99e', 6.5, 11.0, 1.7);
      lampLight.position.set(1.32, 2.35, 0.25);
      lamp.add(lampLight);
      group.add(lamp);

      // Ceramic matcha teacup on wooden coaster at back-right
      const cupGroup = new THREE.Group();
      cupGroup.position.set(5.45, FLOOR_Y + 0.03, -2.05);
      const cupCoaster = new THREE.Mesh(
        track(bucket, new THREE.CylinderGeometry(0.46, 0.48, 0.04, 24)),
        track(bucket, new THREE.MeshStandardNodeMaterial({ color: '#6b4d33', roughness: 0.72 })),
      );
      cupCoaster.position.y = 0.02;
      cupCoaster.castShadow = false;
      cupCoaster.receiveShadow = true;
      cupGroup.add(cupCoaster);
      const cupProfile = [
        new THREE.Vector2(0, 0),
        new THREE.Vector2(0.24, 0),
        new THREE.Vector2(0.26, 0.06),
        new THREE.Vector2(0.36, 0.34),
        new THREE.Vector2(0.38, 0.62),
        new THREE.Vector2(0.33, 0.62),
        new THREE.Vector2(0.3, 0.28),
        new THREE.Vector2(0, 0.14),
      ];
      const cupMesh = new THREE.Mesh(
        track(bucket, new THREE.LatheGeometry(cupProfile, 24)),
        track(bucket, new THREE.MeshPhysicalNodeMaterial({ color: '#e6dfd0', roughness: 0.26, clearcoat: 0.85, clearcoatRoughness: 0.14 })),
      );
      cupMesh.position.y = 0.04;
      cupMesh.castShadow = true;
      cupMesh.receiveShadow = true;
      cupGroup.add(cupMesh);
      const teaDisc = new THREE.Mesh(
        track(bucket, new THREE.CircleGeometry(0.31, 20)),
        track(bucket, new THREE.MeshPhysicalNodeMaterial({ color: '#4d6138', roughness: 0.12, clearcoat: 0.9 })),
      );
      teaDisc.rotation.x = -Math.PI / 2;
      teaDisc.position.y = 0.52;
      cupGroup.add(teaDisc);
      group.add(cupGroup);

      // Shoji lattice shadow-casting gobo along afternoon key light direction
      addShadowGobo(group, bucket, [5.6, 9.2, 4.6], [0, 0, 0], 9.2, 5.6, 6, 4, 0.2);

      // Sunlit dust motes
      const tickMotes = createAtmosphericMotes(group, bucket, {
        count: isCinema ? 64 : 32,
        hex: '#fff0d1',
        opacity: 0.42,
        radius: 0.02,
        spreadX: 7.4,
        spreadY: [0.2, 4.2],
        spreadZ: 4.8,
        seed: 101,
      });
      updaters.push((t, _dt, e) => {
        tickMotes(t, e);
        lampLight.intensity = 6.2 + Math.sin(t * 0.45) * 0.18 + e * 0.5;
      });
      break;
    }

    case 'kyoto-garden': {
      const rand = seededRand(207);

      // Wet dark river pebble surround (InstancedMesh strictly outside plinth)
      const pebbleCount = isCinema ? 110 : 72;
      const pebbleGeo = track(bucket, new THREE.SphereGeometry(0.24, 10, 8));
      const pebbleMat = track(
        bucket,
        new THREE.MeshPhysicalNodeMaterial({ roughness: 0.28, clearcoat: 0.78, clearcoatRoughness: 0.14 }),
      );
      pebbleMat.colorNode = texture(getBackdropTexture('stone'), uv().mul(1.5)).rgb.mul(0.58);
      const pebbles = new THREE.InstancedMesh(pebbleGeo, pebbleMat, pebbleCount);
      pebbles.receiveShadow = true;
      pebbles.castShadow = false;
      const dummy = new THREE.Object3D();
      let placed = 0;
      while (placed < pebbleCount) {
        const px = (rand() - 0.5) * 14.5;
        const pz = (rand() - 0.5) * 9.8;
        if (Math.abs(px) < 4.5 && Math.abs(pz) < 2.95) continue;
        const sx = 0.75 + rand() * 1.1;
        const sy = 0.34 + rand() * 0.28;
        const sz = 0.72 + rand() * 1.0;
        dummy.position.set(px, FLOOR_Y + 0.05 * sy, pz);
        dummy.rotation.set(0, rand() * Math.PI * 2, 0);
        dummy.scale.set(sx, sy, sz);
        dummy.updateMatrix();
        pebbles.setMatrixAt(placed, dummy.matrix);
        placed++;
      }
      pebbles.instanceMatrix.needsUpdate = true;
      group.add(pebbles);

      // Lush 3D velvet moss cushions hugging outer stone plinth corners & edges (strictly y < 0.14, outside playable bounds)
      const mossMat = track(
        bucket,
        new THREE.MeshPhysicalNodeMaterial({
          roughness: 0.94,
          sheen: 0.92,
          sheenColor: new THREE.Color('#80a865'),
          sheenRoughness: 0.85,
        }),
      );
      mossMat.colorNode = texture(getBackdropTexture('moss'), uv().mul(2.0)).rgb;
      const sharedMossGeo = track(bucket, new THREE.SphereGeometry(1, 12, 8));
      const mossSpots: Array<[number, number, number, number, number]> = [
        [-4.55, -2.8, 0.85, 0.42, 0.65],
        [-4.72, -2.1, 0.62, 0.32, 0.78],
        [-4.55, 2.75, 0.78, 0.36, 0.58],
        [4.58, -2.75, 0.92, 0.4, 0.72],
        [4.65, 2.68, 0.7, 0.3, 0.55],
        [0.45, -2.98, 0.82, 0.34, 0.48],
        [-1.8, -3.02, 0.74, 0.32, 0.52],
      ];
      for (const [mx, mz, rx, ry, rz] of mossSpots) {
        const mound = new THREE.Mesh(sharedMossGeo, mossMat);
        mound.scale.set(rx, ry, rz);
        // Clamp top cleanly below y = 0.08 relative to playable deck
        mound.position.set(mx, FLOOR_Y + ry * 0.65, mz);
        mound.castShadow = false;
        mound.receiveShadow = true;
        group.add(mound);
      }

      // Carved stone toro lantern at back-left with flickering warm candle core
      const stoneMat = track(bucket, new THREE.MeshStandardNodeMaterial({ roughness: 0.88, metalness: 0.02 }));
      stoneMat.colorNode = texture(getBackdropTexture('stone'), uv().mul(2.0)).rgb;
      const toro = new THREE.Group();
      toro.position.set(-5.85, FLOOR_Y, -2.15);
      const tBase = new THREE.Mesh(track(bucket, new THREE.CylinderGeometry(0.48, 0.62, 0.28, 6)), stoneMat);
      tBase.position.y = 0.14;
      tBase.castShadow = true;
      tBase.receiveShadow = true;
      toro.add(tBase);
      const tPost = new THREE.Mesh(track(bucket, new THREE.CylinderGeometry(0.24, 0.3, 0.92, 6)), stoneMat);
      tPost.position.y = 0.72;
      tPost.castShadow = true;
      toro.add(tPost);
      const tTray = new THREE.Mesh(track(bucket, new THREE.CylinderGeometry(0.56, 0.42, 0.18, 6)), stoneMat);
      tTray.position.y = 1.24;
      tTray.castShadow = true;
      toro.add(tTray);
      // 4 firebox corner pillars
      for (let k = 0; k < 4; k++) {
        const a = (k / 4) * Math.PI * 2 + Math.PI / 4;
        const p = new THREE.Mesh(track(bucket, new THREE.BoxGeometry(0.11, 0.48, 0.11)), stoneMat);
        p.position.set(Math.cos(a) * 0.3, 1.56, Math.sin(a) * 0.3);
        p.castShadow = true;
        toro.add(p);
      }
      const flameMat = track(bucket, new THREE.MeshBasicNodeMaterial());
      const flameIntensityU = uniform(5.5);
      flameMat.colorNode = color('#ffb24c').mul(flameIntensityU);
      const flame = new THREE.Mesh(track(bucket, new THREE.SphereGeometry(0.14, 12, 10)), flameMat);
      flame.scale.set(0.85, 1.35, 0.85);
      flame.position.y = 1.52;
      toro.add(flame);
      const tRoof = new THREE.Mesh(track(bucket, new THREE.ConeGeometry(0.86, 0.42, 6)), stoneMat);
      tRoof.position.y = 2.02;
      tRoof.castShadow = true;
      toro.add(tRoof);
      const tFinial = new THREE.Mesh(track(bucket, new THREE.SphereGeometry(0.11, 10, 8)), stoneMat);
      tFinial.position.y = 2.28;
      toro.add(tFinial);
      const toroLight = new THREE.PointLight('#ff9d3d', 6.8, 10.5, 1.75);
      toroLight.position.y = 1.58;
      toro.add(toroLight);
      group.add(toro);

      // Bamboo kakehi water spout + trickling animated water stream & splash ring at back-right
      const bambooMat = track(bucket, new THREE.MeshPhysicalNodeMaterial({ color: '#6b7a49', roughness: 0.48, clearcoat: 0.38 }));
      const cordMat = track(bucket, new THREE.MeshStandardNodeMaterial({ color: '#2b241c', roughness: 0.92 }));
      const spoutGroup = new THREE.Group();
      spoutGroup.position.set(5.55, FLOOR_Y, -1.85);
      spoutGroup.rotation.y = -0.35;
      const upright = new THREE.Mesh(track(bucket, new THREE.CylinderGeometry(0.08, 0.095, 1.85, 14)), bambooMat);
      upright.position.set(0.35, 0.92, 0);
      upright.castShadow = true;
      spoutGroup.add(upright);
      const spoutArm = new THREE.Mesh(track(bucket, new THREE.CylinderGeometry(0.068, 0.072, 1.45, 14)), bambooMat);
      spoutArm.rotation.z = Math.PI / 2 - 0.16;
      spoutArm.position.set(-0.22, 1.48, 0);
      spoutArm.castShadow = true;
      spoutGroup.add(spoutArm);
      const lash = new THREE.Mesh(track(bucket, new THREE.TorusGeometry(0.11, 0.025, 8, 14)), cordMat);
      lash.position.set(0.32, 1.56, 0);
      lash.rotation.y = Math.PI / 2;
      spoutGroup.add(lash);
      // Small carved catch stone basin
      const tsukubai = new THREE.Mesh(track(bucket, new THREE.CylinderGeometry(0.62, 0.56, 0.42, 16)), stoneMat);
      tsukubai.position.set(-0.88, 0.21, 0);
      tsukubai.castShadow = true;
      tsukubai.receiveShadow = true;
      spoutGroup.add(tsukubai);
      const catchWater = new THREE.Mesh(
        track(bucket, new THREE.CircleGeometry(0.5, 18)),
        track(bucket, new THREE.MeshPhysicalNodeMaterial({ color: '#2b4742', roughness: 0.06, clearcoat: 1.0 })),
      );
      catchWater.rotation.x = -Math.PI / 2;
      catchWater.position.set(-0.88, 0.426, 0);
      spoutGroup.add(catchWater);

      // Animated glistening trickling water stream
      const streamCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(-0.92, 1.37, 0),
        new THREE.Vector3(-0.98, 1.1, 0),
        new THREE.Vector3(-0.95, 0.72, 0),
        new THREE.Vector3(-0.9, 0.42, 0),
      ]);
      const streamMat = track(
        bucket,
        new THREE.MeshPhysicalNodeMaterial({
          color: '#d8edf0',
          transparent: true,
          opacity: 0.72,
          roughness: 0.05,
          clearcoat: 1.0,
        }),
      );
      const streamMesh = new THREE.Mesh(track(bucket, new THREE.TubeGeometry(streamCurve, 14, 0.022, 8, false)), streamMat);
      spoutGroup.add(streamMesh);
      const splashRingMat = track(
        bucket,
        new THREE.MeshBasicNodeMaterial({ color: '#e4f2f0', transparent: true, opacity: 0.55, depthWrite: false }),
      );
      const splashRing = new THREE.Mesh(track(bucket, new THREE.RingGeometry(0.08, 0.13, 24)), splashRingMat);
      splashRing.rotation.x = -Math.PI / 2;
      splashRing.position.set(-0.9, 0.432, 0);
      spoutGroup.add(splashRing);
      group.add(spoutGroup);

      // Fallen crimson Japanese maple leaves around outer pebbles
      const leafGeo = track(bucket, buildMapleLeafGeometry());
      const leafMat = track(bucket, new THREE.MeshStandardNodeMaterial({ color: '#9c2c1f', roughness: 0.58, side: THREE.DoubleSide }));
      const leafSpots: Array<[number, number, number]> = [
        [-4.9, 1.8, 0.4],
        [-5.2, 2.5, 2.1],
        [4.8, 1.6, 1.3],
        [5.1, 2.9, -0.8],
        [1.9, 3.3, 0.9],
        [-2.2, 3.4, -1.7],
        [4.7, -2.5, 2.4],
        [-3.8, -3.2, -0.5],
        [0.8, -3.35, 1.8],
      ];
      const leafInst = new THREE.InstancedMesh(leafGeo, leafMat, leafSpots.length);
      leafInst.castShadow = false;
      leafInst.receiveShadow = true;
      leafSpots.forEach(([lx, lz, rot], idx) => {
        dummy.position.set(lx, FLOOR_Y + 0.085, lz);
        dummy.rotation.set((rand() - 0.5) * 0.14, rot, 0);
        dummy.scale.setScalar(1);
        dummy.updateMatrix();
        leafInst.setMatrixAt(idx, dummy.matrix);
      });
      leafInst.instanceMatrix.needsUpdate = true;
      group.add(leafInst);

      // Courtyard canopy gobo casting delicate bamboo eave shadows
      addShadowGobo(group, bucket, [4.5, 9.7, 3.9], [0, 0, 0], 9.8, 6.2, 7, 3, 0.18);

      const tickMist = createAtmosphericMotes(group, bucket, {
        count: isCinema ? 64 : 32,
        hex: '#d8e8e6',
        opacity: 0.34,
        radius: 0.024,
        spreadX: 7.5,
        spreadY: [0.1, 3.8],
        spreadZ: 5.0,
        seed: 211,
      });
      updaters.push((t, _dt, e) => {
        tickMist(t, e);
        // Organic candle flicker inside toro lantern
        const flicker = Math.sin(t * 7.3) * 0.42 + Math.sin(t * 13.7 + 1.2) * 0.24 + Math.cos(t * 3.1) * 0.18;
        toroLight.intensity = 6.5 + flicker;
        flameIntensityU.value = 5.4 + flicker * 0.9;
        flame.scale.set(0.84 + flicker * 0.06, 1.32 + flicker * 0.12, 0.84 + flicker * 0.06);
        // Pulsing trickle stream & splash ripple
        const pulse = (t * 0.95) % 1;
        splashRing.scale.setScalar(0.55 + pulse * 2.5);
        splashRingMat.opacity = (1 - pulse) * 0.52;
        streamMesh.scale.x = 0.88 + Math.sin(t * 18.0) * 0.14;
      });
      break;
    }

    case 'echo-cistern': {
      // Dark reflective subterranean water surround
      const poolGeo = track(bucket, new THREE.PlaneGeometry(34, 26, 20, 16));
      poolGeo.rotateX(-Math.PI / 2);
      const poolMat = track(
        bucket,
        new THREE.MeshPhysicalNodeMaterial({
          color: '#122128',
          roughness: 0.09,
          metalness: 0.25,
          clearcoat: 1.0,
          clearcoatRoughness: 0.06,
          envMapIntensity: 1.25,
        }),
      );
      const poolMesh = new THREE.Mesh(poolGeo, poolMat);
      poolMesh.position.y = FLOOR_Y + 0.008;
      poolMesh.receiveShadow = true;
      group.add(poolMesh);

      // Monumental board-formed concrete columns framing background
      const colMat = track(bucket, new THREE.MeshStandardNodeMaterial({ roughness: 0.78, metalness: 0.05 }));
      const colTex = texture(getBackdropTexture('concrete-col'), uv().mul(vec2(2.0, 3.0))).rgb;
      const dampBase = smoothstep(0.0, 1.8, positionLocal.y.add(4.0));
      colMat.colorNode = mix(color('#2d3338'), colTex, dampBase);
      const colPositions: Array<[number, number]> = [
        [-6.9, -4.4],
        [-3.1, -6.2],
        [3.1, -6.2],
        [6.9, -4.4],
      ];
      const colGeo = track(bucket, new THREE.CylinderGeometry(0.68, 0.76, 8.8, 16));
      const collarGeo = track(bucket, new THREE.CylinderGeometry(0.86, 0.92, 0.36, 16));
      for (const [cx, cz] of colPositions) {
        const col = new THREE.Mesh(colGeo, colMat);
        col.position.set(cx, FLOOR_Y + 4.4, cz);
        col.castShadow = true;
        col.receiveShadow = true;
        group.add(col);
        const cBase = new THREE.Mesh(collarGeo, colMat);
        cBase.position.set(cx, FLOOR_Y + 0.18, cz);
        group.add(cBase);
      }

      // Concrete tie-beam spanning background columns
      const beam = new THREE.Mesh(track(bucket, new THREE.BoxGeometry(15.2, 0.75, 0.85)), colMat);
      beam.position.set(0, FLOOR_Y + 8.6, -5.8);
      group.add(beam);

      // Overhead circular oculus ring casting dramatic shaft onto plinth
      const oculusRing = new THREE.Mesh(
        track(bucket, new THREE.TorusGeometry(4.2, 1.15, 12, 36)),
        colMat,
      );
      oculusRing.rotation.x = Math.PI / 2;
      oculusRing.position.set(0.6, 8.8, -0.4);
      oculusRing.castShadow = true;
      group.add(oculusRing);

      // Additive volumetric light-shaft cone descending from oculus
      const shaftGeo = track(bucket, new THREE.CylinderGeometry(3.2, 5.2, 9.6, 28, 1, true));
      const shaftMat = track(
        bucket,
        new THREE.MeshBasicNodeMaterial({
          transparent: true,
          depthWrite: false,
          side: THREE.DoubleSide,
          blending: THREE.AdditiveBlending,
        }),
      );
      const shaftIntensityU = uniform(0.075);
      const fadeV = smoothstep(0.0, 0.38, uv().y).mul(smoothstep(1.0, 0.25, uv().y));
      shaftMat.colorNode = color('#cde3f2').mul(fadeV).mul(shaftIntensityU);
      shaftMat.opacityNode = fadeV.mul(float(0.42));
      const shaft = new THREE.Mesh(shaftGeo, shaftMat);
      shaft.position.set(0.3, 4.0, -0.2);
      group.add(shaft);

      // Two warm industrial amber indicator beacons on flanking plinth piers
      const beaconMat = track(bucket, new THREE.MeshBasicNodeMaterial());
      beaconMat.colorNode = color('#ffa040').mul(float(6.0));
      const cageMat = track(bucket, new THREE.MeshStandardNodeMaterial({ color: '#2b2826', metalness: 0.85, roughness: 0.42 }));
      const beaconLights: THREE.PointLight[] = [];
      for (const side of [-1, 1]) {
        const bg = new THREE.Group();
        bg.position.set(side * 5.65, FLOOR_Y, -1.5);
        const post = new THREE.Mesh(track(bucket, new THREE.CylinderGeometry(0.14, 0.18, 1.35, 10)), cageMat);
        post.position.y = 0.675;
        post.castShadow = true;
        bg.add(post);
        const bulb = new THREE.Mesh(track(bucket, new THREE.SphereGeometry(0.13, 12, 10)), beaconMat);
        bulb.position.y = 1.44;
        bg.add(bulb);
        const pt = new THREE.PointLight('#ff9a38', 5.2, 9.5, 1.8);
        pt.position.y = 1.48;
        bg.add(pt);
        beaconLights.push(pt);
        group.add(bg);
      }

      const tickMist = createAtmosphericMotes(group, bucket, {
        count: isCinema ? 64 : 32,
        hex: '#bdd6e6',
        opacity: 0.32,
        radius: 0.025,
        spreadX: 7.2,
        spreadY: [0.0, 5.2],
        spreadZ: 5.0,
        seed: 313,
      });
      updaters.push((t, _dt, e) => {
        tickMist(t, e);
        const breath = 0.92 + Math.sin(t * 0.85) * 0.12 + e * 0.38;
        shaftIntensityU.value = 0.068 * breath;
        for (let i = 0; i < beaconLights.length; i++) {
          beaconLights[i].intensity = 4.9 + Math.sin(t * 1.4 + i * 2.1) * 0.45;
        }
      });
      break;
    }

    case 'clockmaker-conservatory': {
      // Rich dark walnut luthiery desk surround + emerald leather blotter inlay pad
      const deskMat = track(bucket, new THREE.MeshPhysicalNodeMaterial({ roughness: 0.34, clearcoat: 0.36, clearcoatRoughness: 0.26 }));
      deskMat.colorNode = texture(getBackdropTexture('walnut-desk'), uv().mul(vec2(4.0, 3.0))).rgb;
      const desk = new THREE.Mesh(track(bucket, new THREE.BoxGeometry(17.5, 0.06, 12.0)), deskMat);
      desk.position.set(0, FLOOR_Y + 0.002, 0);
      desk.receiveShadow = true;
      group.add(desk);

      const baizeMat = track(
        bucket,
        new THREE.MeshPhysicalNodeMaterial({
          color: '#174d39',
          roughness: 0.92,
          sheen: 0.85,
          sheenColor: new THREE.Color('#47a17d'),
          sheenRoughness: 0.72,
        }),
      );
      const baize = new THREE.Mesh(track(bucket, new THREE.BoxGeometry(10.6, 0.025, 7.2)), baizeMat);
      baize.position.set(0, FLOOR_Y + 0.036, 0);
      baize.receiveShadow = true;
      group.add(baize);

      const brassMat = track(bucket, new THREE.MeshStandardNodeMaterial({ color: '#dfb663', metalness: 0.96, roughness: 0.16 }));
      const steelMat = track(bucket, new THREE.MeshStandardNodeMaterial({ color: '#cfd3d6', metalness: 0.94, roughness: 0.2 }));
      const rubyMat = track(bucket, new THREE.MeshPhysicalNodeMaterial({ color: '#a81c3a', roughness: 0.08, clearcoat: 1.0, ior: 1.76 }));

      // Tiny brass desk blotter corner studs (shared geometry)
      const studGeo = track(bucket, new THREE.CylinderGeometry(0.06, 0.06, 0.032, 10));
      for (const sx of [-5.1, 5.1]) {
        for (const sz of [-3.4, 3.4]) {
          const stud = new THREE.Mesh(studGeo, brassMat);
          stud.position.set(sx, FLOOR_Y + 0.052, sz);
          group.add(stud);
        }
      }

      // Animated interlocking brass clockwork gears at right flank
      const gearCluster = new THREE.Group();
      gearCluster.position.set(5.42, FLOOR_Y + 0.045, -0.3);

      const g1Geo = track(bucket, buildGearGeometry(0.76, 0.64, 16, 0.09));
      const g1 = new THREE.Mesh(g1Geo, brassMat);
      g1.castShadow = true;
      g1.receiveShadow = true;
      const j1 = new THREE.Mesh(track(bucket, new THREE.CylinderGeometry(0.11, 0.11, 0.14, 14)), rubyMat);
      j1.position.y = 0.06;
      g1.add(j1);
      gearCluster.add(g1);

      // Meshed ratio 16:12 -> distance ~= (0.70 + 0.53) = 1.23
      const g2Geo = track(bucket, buildGearGeometry(0.58, 0.48, 12, 0.09));
      const g2 = new THREE.Mesh(g2Geo, steelMat);
      g2.position.set(0.28, 0.0, -1.19);
      g2.castShadow = true;
      const j2 = new THREE.Mesh(track(bucket, new THREE.CylinderGeometry(0.085, 0.085, 0.14, 14)), rubyMat);
      j2.position.y = 0.06;
      g2.add(j2);
      gearCluster.add(g2);

      // Oscillating balance wheel + rim weights
      const balanceWheel = new THREE.Group();
      balanceWheel.position.set(0.24, 0.11, 1.18);
      const bRim = new THREE.Mesh(track(bucket, new THREE.TorusGeometry(0.46, 0.036, 10, 28)), brassMat);
      bRim.rotation.x = Math.PI / 2;
      bRim.castShadow = true;
      balanceWheel.add(bRim);
      for (let i = 0; i < 3; i++) {
        const spoke = new THREE.Mesh(track(bucket, new THREE.BoxGeometry(0.9, 0.025, 0.035)), brassMat);
        spoke.rotation.y = (i / 3) * Math.PI;
        balanceWheel.add(spoke);
      }
      const bHub = new THREE.Mesh(track(bucket, new THREE.CylinderGeometry(0.09, 0.09, 0.11, 12)), rubyMat);
      balanceWheel.add(bHub);
      gearCluster.add(balanceWheel);
      group.add(gearCluster);

      // Brass tuning fork resting at front-right corner
      const forkGroup = new THREE.Group();
      forkGroup.position.set(5.38, FLOOR_Y + 0.08, 2.2);
      forkGroup.rotation.y = 0.45;
      const forkStem = new THREE.Mesh(track(bucket, new THREE.CylinderGeometry(0.035, 0.04, 0.56, 10)), brassMat);
      forkStem.rotation.x = Math.PI / 2;
      forkStem.position.z = 0.48;
      forkGroup.add(forkStem);
      const forkArch = new THREE.Mesh(track(bucket, new THREE.TorusGeometry(0.16, 0.034, 8, 16, Math.PI)), brassMat);
      forkArch.rotation.x = Math.PI / 2;
      forkArch.position.z = 0.19;
      forkGroup.add(forkArch);
      for (const s of [-0.16, 0.16]) {
        const tine = new THREE.Mesh(track(bucket, new THREE.BoxGeometry(0.055, 0.05, 0.85)), brassMat);
        tine.position.set(s, 0, -0.24);
        tine.castShadow = false;
        forkGroup.add(tine);
      }
      group.add(forkGroup);

      // Emerald-glass banker's desk lamp at back-left with properly seated brass yoke & finials
      const banker = new THREE.Group();
      banker.position.set(-5.75, FLOOR_Y + 0.03, -1.95);
      banker.rotation.y = 0.52;
      const bBase = new THREE.Mesh(track(bucket, new THREE.BoxGeometry(1.1, 0.16, 0.72)), brassMat);
      bBase.position.y = 0.08;
      bBase.castShadow = true;
      banker.add(bBase);
      const bBaseStep = new THREE.Mesh(track(bucket, new THREE.BoxGeometry(0.84, 0.08, 0.52)), brassMat);
      bBaseStep.position.y = 0.2;
      bBaseStep.castShadow = true;
      banker.add(bBaseStep);
      const bPost = new THREE.Mesh(track(bucket, new THREE.CylinderGeometry(0.055, 0.072, 1.82, 14)), brassMat);
      bPost.position.set(-0.22, 1.11, 0);
      bPost.castShadow = true;
      banker.add(bPost);
      const bCollar = new THREE.Mesh(track(bucket, new THREE.SphereGeometry(0.085, 12, 10)), brassMat);
      bCollar.position.set(-0.22, 2.02, 0);
      banker.add(bCollar);
      const bArm = new THREE.Mesh(track(bucket, new THREE.CylinderGeometry(0.04, 0.04, 0.72, 12)), brassMat);
      bArm.rotation.z = Math.PI / 2;
      bArm.position.set(0.14, 2.02, 0);
      bArm.castShadow = true;
      banker.add(bArm);
      // Brass fork yoke holding the emerald shade from both ends
      const bYokeBar = new THREE.Mesh(track(bucket, new THREE.BoxGeometry(0.06, 0.06, 1.62)), brassMat);
      bYokeBar.position.set(0.5, 2.0, 0);
      bYokeBar.castShadow = true;
      banker.add(bYokeBar);
      for (const s of [-0.79, 0.79]) {
        const drop = new THREE.Mesh(track(bucket, new THREE.BoxGeometry(0.05, 0.44, 0.05)), brassMat);
        drop.position.set(0.5, 1.79, s);
        drop.castShadow = true;
        banker.add(drop);
        const finial = new THREE.Mesh(track(bucket, new THREE.CylinderGeometry(0.065, 0.065, 0.09, 12)), brassMat);
        finial.rotation.x = Math.PI / 2;
        finial.position.set(0.5, 1.59, s + (s > 0 ? 0.02 : -0.02));
        banker.add(finial);
      }
      // Curved emerald cased-glass shade arched cleanly downward over the bulb (length along Z)
      const shadeMat = track(
        bucket,
        new THREE.MeshPhysicalNodeMaterial({
          color: '#1b8559',
          roughness: 0.14,
          clearcoat: 1.0,
          clearcoatRoughness: 0.06,
          emissive: new THREE.Color('#0f5e3e'),
          emissiveIntensity: 0.65,
          side: THREE.DoubleSide,
        }),
      );
      const shadeGeo = track(bucket, new THREE.CylinderGeometry(0.38, 0.38, 1.5, 22, 1, true, 0, Math.PI));
      shadeGeo.rotateX(Math.PI / 2);
      shadeGeo.rotateZ(Math.PI / 2);
      const eShade = new THREE.Mesh(shadeGeo, shadeMat);
      eShade.position.set(0.5, 1.58, 0);
      eShade.castShadow = true;
      banker.add(eShade);
      // Warm frosted bulb tucked cleanly under the emerald hood
      const bBulbMat = track(bucket, new THREE.MeshBasicNodeMaterial());
      bBulbMat.colorNode = color('#ffe0a8').mul(float(2.4));
      const bBulb = new THREE.Mesh(track(bucket, new THREE.SphereGeometry(0.11, 12, 10)), bBulbMat);
      bBulb.position.set(0.5, 1.63, 0);
      banker.add(bBulb);
      // Softer, higher warm pool light so the emerald baize blotter has zero white glare hotspot
      const bLight = new THREE.PointLight('#ffd696', 3.4, 13.0, 1.6);
      bLight.position.set(0.68, 1.66, 0.0);
      banker.add(bLight);
      group.add(banker);

      // Mullioned conservatory glasshouse window gobo
      addShadowGobo(group, bucket, [5.2, 8.7, 4.3], [0, 0, 0], 9.6, 6.2, 5, 3, 0.18);

      const tickDust = createAtmosphericMotes(group, bucket, {
        count: isCinema ? 64 : 32,
        hex: '#ffe4a8',
        opacity: 0.4,
        radius: 0.019,
        spreadX: 7.4,
        spreadY: [0.2, 4.0],
        spreadZ: 4.8,
        seed: 419,
      });
      updaters.push((t, _dt, e) => {
        tickDust(t, e);
        const speed = 0.42 + e * 0.65;
        g1.rotation.y = t * speed;
        g2.rotation.y = -t * speed * (16 / 12) + 0.26;
        // Classic 2.5 Hz horological balance wheel oscillation
        balanceWheel.rotation.y = Math.sin(t * Math.PI * 2.4) * 1.15;
        bLight.intensity = 3.3 + Math.sin(t * 0.7) * 0.14;
      });
      break;
    }

    case 'tidal-cove': {
      const rand = seededRand(509);

      // Gently breathing coastal tidewater plane around the basalt plinth
      const tideGeo = track(bucket, new THREE.PlaneGeometry(36, 28, 24, 18));
      tideGeo.rotateX(-Math.PI / 2);
      const tideTimeU = uniform(0);
      const tideTex = getBackdropTexture('tide-albedo');
      const tideMat = track(
        bucket,
        new THREE.MeshPhysicalNodeMaterial({
          roughness: 0.08,
          metalness: 0.08,
          clearcoat: 1.0,
          clearcoatRoughness: 0.04,
          envMapIntensity: 1.25,
        }),
      );
      const swellH = sin(positionLocal.x.mul(0.55).add(tideTimeU.mul(0.9)))
        .mul(cos(positionLocal.z.mul(0.48).sub(tideTimeU.mul(0.7))))
        .mul(0.048);
      tideMat.positionNode = positionLocal.add(vec3(0, swellH, 0));
      const tUv1 = uv().mul(vec2(5.0, 4.0)).add(vec2(tideTimeU.mul(0.015), tideTimeU.mul(-0.011)));
      const tUv2 = uv().mul(vec2(6.5, 5.2)).add(vec2(tideTimeU.mul(-0.012), tideTimeU.mul(0.014)));
      const tideCol = mix(
        texture(tideTex, tUv1).rgb,
        texture(tideTex, tUv2).rgb,
        float(0.45),
      );
      // Animated sea-foam halo right outside the plinth perimeter
      const dxEdge = sin(positionLocal.x.mul(0.32).add(tideTimeU.mul(0.8))).mul(0.22);
      const distRim = smoothstep(4.3, 5.4, abs(positionLocal.x)).add(smoothstep(2.7, 3.8, abs(positionLocal.z)));
      const foam = float(1.0).sub(smoothstep(0.0, 0.58, distRim.add(dxEdge)));
      tideMat.colorNode = mix(tideCol, color('#d6dede'), foam.mul(0.28));
      const tideMesh = new THREE.Mesh(tideGeo, tideMat);
      tideMesh.position.y = FLOOR_Y + 0.015;
      tideMesh.receiveShadow = true;
      group.add(tideMesh);

      // Clustered wet hexagonal volcanic basalt columns framing back & outer flanks (single InstancedMesh)
      const colMat = track(
        bucket,
        new THREE.MeshPhysicalNodeMaterial({
          roughness: 0.24,
          clearcoat: 0.85,
          clearcoatRoughness: 0.14,
          metalness: 0.04,
        }),
      );
      colMat.colorNode = texture(getBackdropTexture('basalt-col'), uv().mul(vec2(1.5, 2.0))).rgb;

      const hexGeo = track(bucket, new THREE.CylinderGeometry(0.46, 0.5, 1, 6));
      const clusters: Array<[number, number, number]> = [
        [-6.2, -3.2, 2.2],
        [-5.45, -3.6, 1.55],
        [-6.8, -2.25, 1.35],
        [-5.55, -2.4, 0.92],
        [-6.4, 2.2, 0.72],
        [5.6, -3.3, 1.95],
        [6.35, -2.8, 2.55],
        [5.35, -2.4, 1.1],
        [6.7, -1.7, 1.25],
        [5.8, 2.55, 0.68],
        [-1.8, -4.6, 1.4],
        [-0.95, -4.9, 1.85],
        [1.4, -4.75, 1.5],
        [2.25, -4.5, 1.1],
      ];
      const dummy = new THREE.Object3D();
      const basaltInst = new THREE.InstancedMesh(hexGeo, colMat, clusters.length);
      basaltInst.castShadow = true;
      basaltInst.receiveShadow = true;
      clusters.forEach(([bx, bz, h], idx) => {
        dummy.scale.set(0.85 + rand() * 0.35, h, 0.85 + rand() * 0.35);
        dummy.position.set(bx, FLOOR_Y + h * 0.5 - 0.04, bz);
        dummy.rotation.set(0, Math.floor(rand() * 3) * (Math.PI / 6), 0);
        dummy.updateMatrix();
        basaltInst.setMatrixAt(idx, dummy.matrix);
      });
      basaltInst.instanceMatrix.needsUpdate = true;
      group.add(basaltInst);

      // Smooth wet sea pebbles (InstancedMesh)
      const seaPebbleGeo = track(bucket, new THREE.SphereGeometry(0.22, 10, 8));
      const seaPebbleMat = track(
        bucket,
        new THREE.MeshPhysicalNodeMaterial({ roughness: 0.18, clearcoat: 0.9, clearcoatRoughness: 0.1 }),
      );
      seaPebbleMat.colorNode = texture(getBackdropTexture('basalt-col'), uv()).rgb.mul(1.3);
      const seaPebbles = new THREE.InstancedMesh(seaPebbleGeo, seaPebbleMat, 48);
      seaPebbles.castShadow = false;
      seaPebbles.receiveShadow = true;
      let pIdx = 0;
      while (pIdx < 48) {
        const px = (rand() - 0.5) * 14.0;
        const pz = (rand() - 0.5) * 9.5;
        if (Math.abs(px) < 4.55 && Math.abs(pz) < 3.0) continue;
        const sy = 0.32 + rand() * 0.25;
        dummy.position.set(px, FLOOR_Y + 0.05 * sy, pz);
        dummy.rotation.set(0, rand() * Math.PI * 2, 0);
        dummy.scale.set(0.7 + rand() * 0.95, sy, 0.65 + rand() * 0.9);
        dummy.updateMatrix();
        seaPebbles.setMatrixAt(pIdx, dummy.matrix);
        pIdx++;
      }
      seaPebbles.instanceMatrix.needsUpdate = true;
      group.add(seaPebbles);

      // Weathered driftwood branch resting on front-left basalt shore
      const driftMat = track(bucket, new THREE.MeshStandardNodeMaterial({ color: '#7d7365', roughness: 0.88 }));
      const driftCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(-5.9, FLOOR_Y + 0.12, 3.05),
        new THREE.Vector3(-5.15, FLOOR_Y + 0.2, 3.35),
        new THREE.Vector3(-4.25, FLOOR_Y + 0.13, 3.62),
        new THREE.Vector3(-3.35, FLOOR_Y + 0.1, 3.78),
      ]);
      const driftMesh = new THREE.Mesh(track(bucket, new THREE.TubeGeometry(driftCurve, 18, 0.085, 8, false)), driftMat);
      driftMesh.castShadow = true;
      driftMesh.receiveShadow = true;
      group.add(driftMesh);

      // Subtle golden-hour coastal cliff edge shadow shaping
      addShadowGobo(group, bucket, [-6.2, 6.2, -4.4], [0, 0, 0], 8.2, 4.4, 3, 2, 0.3);

      const tickSpray = createAtmosphericMotes(group, bucket, {
        count: isCinema ? 64 : 32,
        hex: '#ffe6c7',
        opacity: 0.32,
        radius: 0.024,
        spreadX: 8.0,
        spreadY: [0.05, 4.2],
        spreadZ: 5.4,
        seed: 521,
      });
      updaters.push((t, _dt, e) => {
        tickSpray(t, e);
        tideTimeU.value = t;
        // Gently breathing coastal tide rise/fall + soft roll
        tideMesh.position.y = FLOOR_Y + 0.015 + Math.sin(t * 0.55) * 0.042;
        tideMesh.rotation.z = Math.sin(t * 0.42) * 0.004;
      });
      break;
    }
  }

  return {
    group,
    lighting: LIGHTING_PROFILES[envId],
    update: (elapsedSec: number, dt: number, audioEnergy: number) => {
      for (const fn of updaters) {
        fn(elapsedSec, dt, audioEnergy);
      }
    },
    dispose: () => {
      for (const item of bucket) {
        item.dispose();
      }
      bucket.length = 0;
    },
  };
}
