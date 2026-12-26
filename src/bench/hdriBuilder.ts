import * as THREE from 'three/webgpu';
import { clamp, color, float, mix, normalize, positionLocal, pow, smoothstep, vec3 } from 'three/tsl';
import type { EnvironmentId } from '../types/phonorium';

type DomeTheme = 'light' | 'dark';

interface DomePalette {
  zenith: string;
  horizon: string;
  nadir: string;
  warmBias: string;
  warmStrength: number;
  floorBounce: string;
  floorIntensity: number;
  negativeFill: string;
}

const DOME_PALETTES: Record<EnvironmentId, Record<DomeTheme, DomePalette>> = {
  'hinoki-atelier': {
    light: {
      zenith: '#c7d8e8',
      horizon: '#efe5d4',
      nadir: '#7a6144',
      warmBias: '#ffdfb0',
      warmStrength: 0.42,
      floorBounce: '#cfa87a',
      floorIntensity: 0.95,
      negativeFill: '#1a1714',
    },
    dark: {
      zenith: '#202836',
      horizon: '#3e3328',
      nadir: '#261b12',
      warmBias: '#ffbe70',
      warmStrength: 0.55,
      floorBounce: '#5b4229',
      floorIntensity: 0.52,
      negativeFill: '#0b0a09',
    },
  },
  'kyoto-garden': {
    light: {
      zenith: '#9bb3bd',
      horizon: '#ced4cc',
      nadir: '#2d3a2c',
      warmBias: '#d9dfc9',
      warmStrength: 0.25,
      floorBounce: '#3b4e38',
      floorIntensity: 0.65,
      negativeFill: '#0f1411',
    },
    dark: {
      zenith: '#142029',
      horizon: '#263331',
      nadir: '#131b13',
      warmBias: '#e8a256',
      warmStrength: 0.28,
      floorBounce: '#202e20',
      floorIntensity: 0.35,
      negativeFill: '#060908',
    },
  },
  'echo-cistern': {
    light: {
      zenith: '#7d8a96',
      horizon: '#474f57',
      nadir: '#182126',
      warmBias: '#d9c9b4',
      warmStrength: 0.2,
      floorBounce: '#2e4147',
      floorIntensity: 0.55,
      negativeFill: '#090b0d',
    },
    dark: {
      zenith: '#202c38',
      horizon: '#14191e',
      nadir: '#0b1014',
      warmBias: '#e6a058',
      warmStrength: 0.25,
      floorBounce: '#18262d',
      floorIntensity: 0.3,
      negativeFill: '#040507',
    },
  },
  'clockmaker-conservatory': {
    light: {
      zenith: '#b8cbe0',
      horizon: '#e8dcc8',
      nadir: '#3b2819',
      warmBias: '#ffd59a',
      warmStrength: 0.48,
      floorBounce: '#6b472b',
      floorIntensity: 0.78,
      negativeFill: '#120d0a',
    },
    dark: {
      zenith: '#162436',
      horizon: '#2d2620',
      nadir: '#1f140d',
      warmBias: '#ffbf6e',
      warmStrength: 0.55,
      floorBounce: '#3b2618',
      floorIntensity: 0.48,
      negativeFill: '#070504',
    },
  },
  'tidal-cove': {
    light: {
      zenith: '#4e79a3',
      horizon: '#f4c79a',
      nadir: '#1a2d36',
      warmBias: '#ffb873',
      warmStrength: 0.62,
      floorBounce: '#2c4a59',
      floorIntensity: 0.72,
      negativeFill: '#0b1217',
    },
    dark: {
      zenith: '#102036',
      horizon: '#593d33',
      nadir: '#0b161c',
      warmBias: '#f09d5e',
      warmStrength: 0.55,
      floorBounce: '#192f3b',
      floorIntensity: 0.42,
      negativeFill: '#05090d',
    },
  },
};

function trackResource<T extends { dispose(): void }>(bucket: Array<{ dispose(): void }>, item: T): T {
  bucket.push(item);
  return item;
}

function addEmissiveCard(
  scene: THREE.Scene,
  bucket: Array<{ dispose(): void }>,
  opts: {
    width: number;
    height: number;
    position: [number, number, number];
    hex: string;
    intensity: number;
    lookAt?: [number, number, number];
    circle?: boolean;
  },
): THREE.Mesh {
  const geo = trackResource(
    bucket,
    opts.circle
      ? new THREE.CircleGeometry(opts.width * 0.5, 32)
      : new THREE.PlaneGeometry(opts.width, opts.height),
  );
  const mat = trackResource(
    bucket,
    new THREE.MeshBasicNodeMaterial({
      side: THREE.DoubleSide,
    }),
  );
  mat.colorNode = color(opts.hex).mul(float(opts.intensity));

  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.set(opts.position[0], opts.position[1], opts.position[2]);
  mesh.lookAt(
    opts.lookAt ? opts.lookAt[0] : 0,
    opts.lookAt ? opts.lookAt[1] : 0,
    opts.lookAt ? opts.lookAt[2] : 0,
  );
  scene.add(mesh);
  return mesh;
}

function addShojiWindowBank(
  scene: THREE.Scene,
  bucket: Array<{ dispose(): void }>,
  position: [number, number, number],
  paneHex: string,
  paneIntensity: number,
  mullionHex: string,
): void {
  const bank = new THREE.Group();
  bank.position.set(position[0], position[1], position[2]);
  bank.lookAt(0, 0, 0);

  const backingGeo = trackResource(bucket, new THREE.PlaneGeometry(13.5, 9.2));
  const backingMat = trackResource(
    bucket,
    new THREE.MeshBasicNodeMaterial({ side: THREE.DoubleSide }),
  );
  backingMat.colorNode = color(mullionHex).mul(float(0.18));
  const backing = new THREE.Mesh(backingGeo, backingMat);
  backing.position.z = -0.15;
  bank.add(backing);

  const paneGeo = trackResource(bucket, new THREE.PlaneGeometry(2.65, 2.35));
  const paneMat = trackResource(
    bucket,
    new THREE.MeshBasicNodeMaterial({ side: THREE.DoubleSide }),
  );
  paneMat.colorNode = color(paneHex).mul(float(paneIntensity));

  const cols = 4;
  const rows = 3;
  const stepX = 3.1;
  const stepY = 2.8;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const pane = new THREE.Mesh(paneGeo, paneMat);
      pane.position.set((c - (cols - 1) * 0.5) * stepX, (r - (rows - 1) * 0.5) * stepY, 0);
      bank.add(pane);
    }
  }

  scene.add(bank);
}

function addRingLight(
  scene: THREE.Scene,
  bucket: Array<{ dispose(): void }>,
  innerR: number,
  outerR: number,
  position: [number, number, number],
  hex: string,
  intensity: number,
): void {
  const geo = trackResource(bucket, new THREE.RingGeometry(innerR, outerR, 40));
  const mat = trackResource(
    bucket,
    new THREE.MeshBasicNodeMaterial({ side: THREE.DoubleSide }),
  );
  mat.colorNode = color(hex).mul(float(intensity));
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.set(position[0], position[1], position[2]);
  mesh.lookAt(0, 0, 0);
  scene.add(mesh);
}

function buildDomeScene(envId: EnvironmentId, theme: DomeTheme): {
  scene: THREE.Scene;
  dispose: () => void;
} {
  const scene = new THREE.Scene();
  const bucket: Array<{ dispose(): void }> = [];
  const pal = DOME_PALETTES[envId][theme];
  const isDark = theme === 'dark';

  // Horizon-to-zenith gradient dome with directional warm key-side glow
  const domeGeo = trackResource(bucket, new THREE.SphereGeometry(28, 32, 20));
  const domeMat = trackResource(
    bucket,
    new THREE.MeshBasicNodeMaterial({ side: THREE.BackSide }),
  );
  const dir = normalize(positionLocal);
  const upT = clamp(dir.y, 0.0, 1.0);
  const downT = clamp(dir.y.negate(), 0.0, 1.0);
  const skyGrad = mix(color(pal.horizon), color(pal.zenith), pow(upT, float(0.62)));
  const fullGrad = mix(skyGrad, color(pal.nadir), pow(downT, float(0.7)));
  const keyDir = normalize(vec3(0.62, 0.56, 0.55));
  const sunGlow = smoothstep(0.35, 0.98, dir.dot(keyDir));
  domeMat.colorNode = fullGrad.add(color(pal.warmBias).mul(sunGlow).mul(float(pal.warmStrength)));

  const domeMesh = new THREE.Mesh(domeGeo, domeMat);
  scene.add(domeMesh);

  // Tabletop / ground bounce card so metallic undersides pick up warm/cool fill
  addEmissiveCard(scene, bucket, {
    width: 24,
    height: 18,
    position: [0, -8.5, 0],
    hex: pal.floorBounce,
    intensity: pal.floorIntensity,
  });

  // Negative-fill studio flag opposite key light for crisp brass/porcelain specular contrast
  addEmissiveCard(scene, bucket, {
    width: 16,
    height: 11,
    position: [-16.5, 2.0, 9.5],
    hex: pal.negativeFill,
    intensity: isDark ? 0.08 : 0.14,
  });

  switch (envId) {
    case 'hinoki-atelier': {
      // North-facing gridded shoji window reflection panes
      addShojiWindowBank(
        scene,
        bucket,
        [15.0, 7.2, 8.8],
        isDark ? '#8ba2bd' : '#fff5e4',
        isDark ? 3.8 : 6.4,
        '#2b2016',
      );
      // Warm gallery overhead tungsten softbox
      addEmissiveCard(scene, bucket, {
        width: 11.5,
        height: 6.2,
        position: [3.2, 14.5, 4.0],
        hex: '#ffe8c2',
        intensity: isDark ? 5.6 : 7.8,
      });
      // Crisp studio rim edge-strip for turned brass highlights
      addEmissiveCard(scene, bucket, {
        width: 2.8,
        height: 14.0,
        position: [-13.5, 6.8, -11.5],
        hex: '#ffd796',
        intensity: isDark ? 9.5 : 8.2,
      });
      // Secondary gooseneck tungsten hotspot
      addEmissiveCard(scene, bucket, {
        width: 3.4,
        height: 3.4,
        circle: true,
        position: [-11.5, 5.2, -4.5],
        hex: '#ffd08a',
        intensity: isDark ? 11.0 : 6.5,
      });
      break;
    }

    case 'kyoto-garden': {
      // Overcast rain-courtyard zenith sky aperture
      addEmissiveCard(scene, bucket, {
        width: 15.0,
        height: 11.0,
        position: [0.5, 16.0, 1.5],
        hex: isDark ? '#4d6f82' : '#d8e7ec',
        intensity: isDark ? 2.4 : 5.4,
      });
      // Dark cedar roof eaves framing the courtyard sky aperture for deep wet basalt contrast
      addEmissiveCard(scene, bucket, {
        width: 20.0,
        height: 5.2,
        position: [0, 9.2, -13.5],
        hex: '#12110e',
        intensity: 0.1,
      });
      // Bright silver rain-sky slit strip catching water ripples & porcelain curve
      addEmissiveCard(scene, bucket, {
        width: 14.0,
        height: 2.4,
        position: [12.0, 8.8, 7.5],
        hex: '#ebf4f5',
        intensity: isDark ? 5.2 : 9.4,
      });
      // Warm stone toro lantern candle panel low on the left
      addEmissiveCard(scene, bucket, {
        width: 2.6,
        height: 3.0,
        position: [-13.5, 1.8, -6.5],
        hex: '#ffab4c',
        intensity: isDark ? 13.5 : 9.2,
      });
      // Soft bamboo-filtered cool fill card
      addEmissiveCard(scene, bucket, {
        width: 8.5,
        height: 5.5,
        position: [10.0, 3.0, -10.5],
        hex: '#8fb29a',
        intensity: isDark ? 1.8 : 3.2,
      });
      break;
    }

    case 'echo-cistern': {
      // Blinding circular brutalist oculus skylight directly overhead
      addEmissiveCard(scene, bucket, {
        width: 6.4,
        height: 6.4,
        circle: true,
        position: [0.6, 17.5, -0.4],
        hex: isDark ? '#b8d1e8' : '#f4f8ff',
        intensity: isDark ? 10.5 : 15.5,
      });
      // Subtle concrete oculus bevel ring
      addRingLight(
        scene,
        bucket,
        3.25,
        5.8,
        [0.6, 17.0, -0.4],
        isDark ? '#324250' : '#707e8a',
        isDark ? 1.2 : 2.1,
      );
      // Narrow brutalist sodium-amber safety beacon strips on opposite walls
      addEmissiveCard(scene, bucket, {
        width: 1.5,
        height: 7.5,
        position: [-14.0, 1.8, -8.5],
        hex: '#ff9c38',
        intensity: isDark ? 10.5 : 8.0,
      });
      addEmissiveCard(scene, bucket, {
        width: 1.4,
        height: 6.5,
        position: [14.5, 2.2, -7.2],
        hex: '#ffa74a',
        intensity: isDark ? 9.0 : 6.8,
      });
      // Cool subterranean water reflection ring below
      addRingLight(
        scene,
        bucket,
        6.5,
        11.0,
        [0, -7.8, 0],
        '#4c7482',
        isDark ? 0.9 : 1.4,
      );
      break;
    }

    case 'clockmaker-conservatory': {
      // Arched Geneva glasshouse skylight mullions
      addShojiWindowBank(
        scene,
        bucket,
        [10.5, 11.5, 6.0],
        isDark ? '#587599' : '#fff1d9',
        isDark ? 3.2 : 6.2,
        '#1f1812',
      );
      // Blazing warm incandescent filament desk lamp hotspot
      addEmissiveCard(scene, bucket, {
        width: 3.6,
        height: 3.6,
        circle: true,
        position: [-11.5, 4.6, -5.0],
        hex: '#ffd994',
        intensity: isDark ? 14.5 : 11.0,
      });
      // Emerald banker's-lamp glass bounce card for unmistakable horological green glints
      addEmissiveCard(scene, bucket, {
        width: 7.0,
        height: 3.8,
        position: [-12.2, 6.6, -4.4],
        hex: '#28a875',
        intensity: isDark ? 5.2 : 4.2,
      });
      // Crisp overhead specular bar for mirror-lathed brass gears & chimes
      addEmissiveCard(scene, bucket, {
        width: 13.0,
        height: 2.2,
        position: [-2.0, 14.0, 9.5],
        hex: '#ffebd0',
        intensity: isDark ? 7.2 : 8.6,
      });
      // Deep mahogany wall flag enhancing brass contrast
      addEmissiveCard(scene, bucket, {
        width: 18.0,
        height: 10.0,
        position: [14.0, 1.5, -10.0],
        hex: '#21130b',
        intensity: 0.16,
      });
      break;
    }

    case 'tidal-cove': {
      // Blazing low golden-hour North Atlantic sun disc
      addEmissiveCard(scene, bucket, {
        width: 4.4,
        height: 4.4,
        circle: true,
        position: [-14.2, 4.8, -11.0],
        hex: '#ffd094',
        intensity: isDark ? 13.0 : 16.0,
      });
      // Shimmering apricot coastal horizon strip
      addEmissiveCard(scene, bucket, {
        width: 22.0,
        height: 3.2,
        position: [-8.5, 1.8, -15.5],
        hex: '#ffbc7a',
        intensity: isDark ? 4.8 : 6.8,
      });
      // Cool cobalt zenith coastal skylight card
      addEmissiveCard(scene, bucket, {
        width: 16.0,
        height: 12.0,
        position: [6.5, 15.0, 8.0],
        hex: isDark ? '#3a628a' : '#8cb8de',
        intensity: isDark ? 2.6 : 5.2,
      });
      // Crisp specular sea-glint bounce strip on wet basalt side
      addEmissiveCard(scene, bucket, {
        width: 12.0,
        height: 2.0,
        position: [12.5, -2.5, 9.0],
        hex: '#cbe1eb',
        intensity: isDark ? 2.2 : 4.2,
      });
      break;
    }
  }

  return {
    scene,
    dispose: () => {
      for (const item of bucket) {
        item.dispose();
      }
      bucket.length = 0;
    },
  };
}

export class EnvironmentHdriCache {
  private readonly renderer: THREE.WebGPURenderer;
  private readonly pmrem: THREE.PMREMGenerator;
  private readonly cache = new Map<string, ReturnType<THREE.PMREMGenerator['fromScene']>>();

  constructor(renderer: THREE.WebGPURenderer) {
    this.renderer = renderer;
    this.pmrem = new THREE.PMREMGenerator(this.renderer);
  }

  getEnvironmentMap(envId: EnvironmentId, theme: DomeTheme): THREE.Texture {
    const key = `${envId}:${theme}`;
    const existing = this.cache.get(key);
    if (existing) return existing.texture;

    const { scene, dispose } = buildDomeScene(envId, theme);
    const target = this.pmrem.fromScene(scene, 0.025, 0.1, 100, { size: 256 });
    dispose();
    this.cache.set(key, target);
    return target.texture;
  }

  dispose(): void {
    for (const target of this.cache.values()) {
      target.dispose();
    }
    this.cache.clear();
    this.pmrem.dispose();
  }
}
