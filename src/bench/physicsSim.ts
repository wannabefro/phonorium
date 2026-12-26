import type {
  AcousticMaterial,
  BowEvent,
  CollisionEvent,
  DroppedTokenSpec,
  EnvironmentId,
  SurfaceBrushEvent,
  TapeParams,
} from '../types/phonorium';
import { DEFAULT_ENVIRONMENT_ID, getEnvironmentSpec } from '../data/environments';

export type HandHitTarget =
  | 'chime'
  | 'bowl'
  | 'prism'
  | 'cedar'
  | 'water'
  | 'token'
  | 'deck'
  | 'table';

export const TABLE_HALF_W = 4.2;
export const TABLE_HALF_D = 2.65;
export const MAX_RIPPLES = 8;
export const MAX_TOKENS = 28;
export const RIPPLE_LIFETIME_SEC = 4.2;

export const WATER_BASIN = {
  cx: 1.38,
  cz: 0.04,
  rx: 1.46,
  rz: 1.18,
  surfaceY: -0.02,
} as const;

export const PORCELAIN_BOWL = {
  cx: -2.28,
  cz: 0.88,
  r: 0.82,
  innerY: 0.06,
} as const;

export const CEDAR_BOX = {
  cx: -2.35,
  cz: -1.18,
  hw: 0.96,
  hd: 0.64,
  height: 0.24,
} as const;

export const KALIMBA_TINE_OFFSETS = [-0.56, -0.28, 0, 0.28, 0.56] as const;

export const GLASS_PRISM = {
  cx: -0.62,
  cz: -0.22,
  r: 0.46,
} as const;

export const CASSETTE_DECK = {
  cx: 2.68,
  cz: 1.88,
  hw: 0.94,
  hd: 0.62,
  height: 0.42,
} as const;

export const CHIME_Z = -1.75;
export const CHIME_X = [-1.4, -0.7, 0.0, 0.7, 1.4] as const;
export const CHIME_PITCHES = [392.0, 440.0, 523.25, 587.33, 659.25] as const;

export interface RippleImpulse {
  x: number;
  z: number;
  startTime: number;
  strength: number;
}

export interface ChimeState {
  index: number;
  x: number;
  z: number;
  pitchHz: number;
  angle: number;
  angularVelocity: number;
  glow: number;
  lastTriggerTime: number;
}

export interface TokenBody {
  id: string;
  material: AcousticMaterial;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  radius: number;
  mass: number;
  restitution: number;
  friction: number;
  pitchHz: number;
  foleyId?: string;
  peerId?: string;
  rotX: number;
  rotZ: number;
  createdAt: number;
  alive: boolean;
  lastImpactTime: number;
  wakeCooldown: number;
}

export interface StepOutput {
  tokens: TokenBody[];
  chimes: ChimeState[];
  ripples: RippleImpulse[];
  collisions: CollisionEvent[];
  bowEvents: BowEvent[];
  brushEvents: SurfaceBrushEvent[];
  bowlGlow: number;
  prismGlow: number;
  cedarGlow: number;
  kalimbaGlows: readonly [number, number, number, number, number];
}

export interface MaterialPhysicsSpec {
  radius: number;
  mass: number;
  restitution: number;
  friction: number;
  basePitchHz: number;
  dropHeight: number;
}

export const MATERIAL_PHYSICS: Record<AcousticMaterial, MaterialPhysicsSpec> = {
  glass: {
    radius: 0.18,
    mass: 1.0,
    restitution: 0.82,
    friction: 0.992,
    basePitchHz: 659.25,
    dropHeight: 0.85,
  },
  porcelain: {
    radius: 0.2,
    mass: 1.3,
    restitution: 0.64,
    friction: 0.985,
    basePitchHz: 523.25,
    dropHeight: 0.8,
  },
  wood: {
    radius: 0.21,
    mass: 0.92,
    restitution: 0.48,
    friction: 0.972,
    basePitchHz: 293.66,
    dropHeight: 0.72,
  },
  brass: {
    radius: 0.19,
    mass: 2.15,
    restitution: 0.42,
    friction: 0.988,
    basePitchHz: 440.0,
    dropHeight: 0.78,
  },
  raindrop: {
    radius: 0.11,
    mass: 0.4,
    restitution: 0.24,
    friction: 0.955,
    basePitchHz: 783.99,
    dropHeight: 1.55,
  },
  foley: {
    radius: 0.21,
    mass: 1.15,
    restitution: 0.56,
    friction: 0.982,
    basePitchHz: 440.0,
    dropHeight: 0.82,
  },
};

const PENTATONIC = [261.63, 293.66, 329.63, 392.0, 440.0, 523.25, 587.33, 659.25, 783.99, 880.0];
const GRAVITY = 12.8;
const TILT_ACCEL = 9.2;

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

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

export function isInsideWaterBasin(x: number, z: number, pad = 0): boolean {
  const rx = WATER_BASIN.rx + pad;
  const rz = WATER_BASIN.rz + pad;
  const dx = (x - WATER_BASIN.cx) / rx;
  const dz = (z - WATER_BASIN.cz) / rz;
  return dx * dx + dz * dz <= 1.0;
}

export function isInsideCedarBox(x: number, z: number, pad = 0): boolean {
  return (
    Math.abs(x - CEDAR_BOX.cx) <= CEDAR_BOX.hw + pad &&
    Math.abs(z - CEDAR_BOX.cz) <= CEDAR_BOX.hd + pad
  );
}

export function isInsideCassetteDeck(x: number, z: number, pad = 0): boolean {
  return (
    Math.abs(x - CASSETTE_DECK.cx) <= CASSETTE_DECK.hw + pad &&
    Math.abs(z - CASSETTE_DECK.cz) <= CASSETTE_DECK.hd + pad
  );
}

export function isInsidePorcelainBowl(x: number, z: number, pad = 0): boolean {
  const dx = x - PORCELAIN_BOWL.cx;
  const dz = z - PORCELAIN_BOWL.cz;
  const r = PORCELAIN_BOWL.r + pad;
  return dx * dx + dz * dz <= r * r;
}

export function isInsideGlassPrism(x: number, z: number, pad = 0): boolean {
  const dx = x - GLASS_PRISM.cx;
  const dz = z - GLASS_PRISM.cz;
  const r = GLASS_PRISM.r + pad;
  return dx * dx + dz * dz <= r * r;
}

function distToSegmentSq(
  px: number,
  pz: number,
  ax: number,
  az: number,
  bx: number,
  bz: number,
): { distSq: number; t: number; cx: number; cz: number } {
  const abx = bx - ax;
  const abz = bz - az;
  const lenSq = abx * abx + abz * abz;
  const t = lenSq > 1e-10 ? clamp(((px - ax) * abx + (pz - az) * abz) / lenSq, 0, 1) : 0;
  const cx = ax + abx * t;
  const cz = az + abz * t;
  const dx = px - cx;
  const dz = pz - cz;
  return { distSq: dx * dx + dz * dz, t, cx, cz };
}

export function pitchFromPosition(
  x: number,
  z: number,
  material: AcousticMaterial,
  scaleHz?: readonly [number, number, number, number, number],
): number {
  const norm = clamp((x + TABLE_HALF_W) / (TABLE_HALF_W * 2), 0, 0.9999);
  const scale = scaleHz
    ? [
        scaleHz[0] * 0.5,
        scaleHz[1] * 0.5,
        scaleHz[2] * 0.5,
        scaleHz[3] * 0.5,
        scaleHz[4] * 0.5,
        scaleHz[0],
        scaleHz[1],
        scaleHz[2],
        scaleHz[3],
        scaleHz[4],
      ]
    : PENTATONIC;
  const idx = Math.floor(norm * scale.length);
  const zFactor = z < -0.6 ? 1.12246 : 1.0;
  const base = scale[idx] ?? MATERIAL_PHYSICS[material].basePitchHz;
  if (material === 'wood') return base * 0.66;
  if (material === 'raindrop') return base * 1.5;
  if (material === 'glass') return base * 1.25 * (zFactor > 1 ? 1.0 : 1.0);
  return base;
}

export class TabletopPhysics {
  private tokens: TokenBody[] = [];
  private chimes: ChimeState[] = [];
  private ripples: RippleImpulse[] = [];
  private pendingCollisions: CollisionEvent[] = [];
  private pendingBowEvents: BowEvent[] = [];
  private pendingBrushEvents: SurfaceBrushEvent[] = [];
  private environmentId: EnvironmentId = DEFAULT_ENVIRONMENT_ID;
  private scaleHz: [number, number, number, number, number] = [
    ...getEnvironmentSpec(DEFAULT_ENVIRONMENT_ID).scaleHz,
  ] as [number, number, number, number, number];
  private restitutionScale = 1.0;
  private rollingFriction = 1.0;
  private tiltX = 0;
  private tiltZ = 0;
  private ambientRain = true;
  private tapePlaying = true;
  private simTime = 0;
  private ambientTimer = 0.85;
  private tokenCounter = 0;
  private bowlGlow = 0;
  private prismGlow = 0;
  private cedarGlow = 0;
  private kalimbaGlows: [number, number, number, number, number] = [0, 0, 0, 0, 0];
  private kalimbaLastTrigger: [number, number, number, number, number] = [-10, -10, -10, -10, -10];
  private lastTableBrushTime = -10;
  private lastWaterRippleX = 999;
  private lastWaterRippleZ = 999;
  private lastWaterRippleTime = -10;
  private lastWaterBrushTime = -10;
  private lastBowlBrushTime = -10;
  private lastPrismBrushTime = -10;
  private lastDeckBrushTime = -10;
  private fingerTokenCooldown = new Map<string, number>();
  private rng: () => number;

  constructor(seed = 0x50484f4e) {
    this.rng = createRng(seed);
    this.chimes = CHIME_X.map((x, index) => ({
      index,
      x,
      z: CHIME_Z,
      pitchHz: this.scaleHz[index] ?? CHIME_PITCHES[index],
      angle: 0,
      angularVelocity: 0,
      glow: 0,
      lastTriggerTime: -10,
    }));
  }

  getTime(): number {
    return this.simTime;
  }

  getEnvironment(): EnvironmentId {
    return this.environmentId;
  }

  setEnvironment(envId: EnvironmentId): void {
    const spec = getEnvironmentSpec(envId);
    this.environmentId = spec.id;
    this.scaleHz = [...spec.scaleHz] as [number, number, number, number, number];
    this.restitutionScale = spec.restitutionScale;
    this.rollingFriction = spec.rollingFriction;
    for (const chime of this.chimes) {
      chime.pitchHz = this.scaleHz[chime.index] ?? CHIME_PITCHES[chime.index];
    }
  }

  getTokens(): readonly TokenBody[] {
    return this.tokens;
  }

  getChimes(): readonly ChimeState[] {
    return this.chimes;
  }

  getRipples(): readonly RippleImpulse[] {
    return this.ripples;
  }

  setTilt(x: number, z: number): void {
    this.tiltX = clamp(Number.isFinite(x) ? x : 0, -1, 1);
    this.tiltZ = clamp(Number.isFinite(z) ? z : 0, -1, 1);
  }

  setAmbientRain(enabled: boolean): void {
    this.ambientRain = Boolean(enabled);
  }

  setTape(tape: Pick<TapeParams, 'playing' | 'ambientRain'>): void {
    this.tapePlaying = Boolean(tape.playing);
    this.ambientRain = Boolean(tape.ambientRain);
  }

  clearTokens(): void {
    this.tokens = [];
    this.fingerTokenCooldown.clear();
  }

  addRipple(x: number, z: number, strength = 0.85): void {
    const rx = clamp(x, WATER_BASIN.cx - WATER_BASIN.rx, WATER_BASIN.cx + WATER_BASIN.rx);
    const rz = clamp(z, WATER_BASIN.cz - WATER_BASIN.rz, WATER_BASIN.cz + WATER_BASIN.rz);
    this.ripples.unshift({
      x: rx,
      z: rz,
      startTime: this.simTime,
      strength: clamp(strength, 0.15, 1.5),
    });
    if (this.ripples.length > MAX_RIPPLES) {
      this.ripples.length = MAX_RIPPLES;
    }
  }

  spawnToken(
    spec: Omit<Partial<DroppedTokenSpec>, 'material' | 'x' | 'z'> & {
      material: AcousticMaterial;
      x: number;
      z: number;
      vx?: number;
      vz?: number;
      initialHeight?: number;
    },
  ): TokenBody {
    const props = MATERIAL_PHYSICS[spec.material];
    const r = props.radius;
    let x = clamp(spec.x, -TABLE_HALF_W + r, TABLE_HALF_W - r);
    let z = clamp(spec.z, -TABLE_HALF_D + r, TABLE_HALF_D - r);

    // Push spawns cleanly off the cassette deck obstacle
    if (isInsideCassetteDeck(x, z, r * 0.8)) {
      const dx = x - CASSETTE_DECK.cx;
      const dz = z - CASSETTE_DECK.cz;
      if (Math.abs(dz / CASSETTE_DECK.hd) > Math.abs(dx / CASSETTE_DECK.hw)) {
        z = CASSETTE_DECK.cz - (CASSETTE_DECK.hd + r + 0.08);
      } else {
        x = CASSETTE_DECK.cx - (CASSETTE_DECK.hw + r + 0.08);
      }
      x = clamp(x, -TABLE_HALF_W + r, TABLE_HALF_W - r);
      z = clamp(z, -TABLE_HALF_D + r, TABLE_HALF_D - r);
    }

    const baseY = this.getSurfaceY(x, z);
    const height = spec.initialHeight ?? props.dropHeight;
    const vx = spec.vx ?? (this.rng() - 0.5) * (spec.material === 'raindrop' ? 0.08 : 0.48);
    const vz = spec.vz ?? (this.rng() - 0.5) * (spec.material === 'raindrop' ? 0.08 : 0.48);
    const id = spec.id ?? `tok-${++this.tokenCounter}`;

    const body: TokenBody = {
      id,
      material: spec.material,
      x,
      y: baseY + r + Math.max(0, height),
      z,
      vx,
      vy: 0,
      vz,
      radius: r,
      mass: props.mass,
      restitution: props.restitution,
      friction: props.friction,
      pitchHz: spec.pitchHz ?? pitchFromPosition(x, z, spec.material, this.scaleHz),
      foleyId: spec.foleyId,
      peerId: spec.peerId,
      rotX: this.rng() * Math.PI * 2,
      rotZ: this.rng() * Math.PI * 2,
      createdAt: spec.createdAt ?? Math.round(this.simTime * 1000),
      alive: true,
      lastImpactTime: -10,
      wakeCooldown: 0,
    };

    this.tokens.push(body);
    if (this.tokens.length > MAX_TOKENS) {
      // Drop oldest raindrop first, otherwise oldest token
      const rainIdx = this.tokens.findIndex((t) => t.material === 'raindrop');
      const removed = this.tokens.splice(rainIdx >= 0 ? rainIdx : 0, 1);
      if (removed[0]) this.fingerTokenCooldown.delete(removed[0].id);
    }
    return body;
  }

  private closestChimeIndex(x: number): number {
    let bestIdx = 0;
    let bestDist = Infinity;
    for (const chime of this.chimes) {
      const d = Math.abs(x - chime.x);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = chime.index;
      }
    }
    return bestIdx;
  }

  private closestKalimbaTineIndex(x: number): number {
    let bestIdx = 0;
    let bestDist = Infinity;
    for (let i = 0; i < KALIMBA_TINE_OFFSETS.length; i++) {
      const tx = CEDAR_BOX.cx + KALIMBA_TINE_OFFSETS[i];
      const d = Math.abs(x - tx);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    }
    return bestIdx;
  }

  handTouchAt(
    x: number,
    z: number,
    activeMaterial: AcousticMaterial,
    hitTarget?: HandHitTarget,
    targetIndex?: number,
    tokenId?: string,
  ): void {
    if (!Number.isFinite(x) || !Number.isFinite(z)) return;

    let resolved: HandHitTarget = hitTarget ?? 'table';
    let resolvedIndex = targetIndex;

    if (!hitTarget) {
      if (Math.abs(z - CHIME_Z) < 0.55) {
        const idx = this.closestChimeIndex(x);
        if (Math.abs(x - this.chimes[idx].x) < 0.55) {
          resolved = 'chime';
          resolvedIndex = idx;
        }
      }
      if (resolved === 'table') {
        if (isInsideCassetteDeck(x, z)) resolved = 'deck';
        else if (isInsidePorcelainBowl(x, z)) resolved = 'bowl';
        else if (isInsideGlassPrism(x, z)) resolved = 'prism';
        else if (isInsideCedarBox(x, z)) resolved = 'cedar';
        else if (isInsideWaterBasin(x, z)) resolved = 'water';
      }
    }

    switch (resolved) {
      case 'chime': {
        const idx = clamp(
          resolvedIndex !== undefined ? Math.round(resolvedIndex) : this.closestChimeIndex(x),
          0,
          this.chimes.length - 1,
        );
        const chime = this.chimes[idx];
        chime.angularVelocity = clamp(chime.angularVelocity + 3.8, -5.5, 5.5);
        chime.glow = 1.0;
        chime.lastTriggerTime = this.simTime;
        this.pendingCollisions.push({
          material: 'brass',
          pitchHz: chime.pitchHz,
          velocity: 0.84,
          x: chime.x,
          y: 1.0,
          z: chime.z,
        });
        return;
      }

      case 'bowl': {
        this.bowlGlow = 1.0;
        this.lastBowlBrushTime = this.simTime;
        this.pendingCollisions.push({
          material: 'porcelain',
          pitchHz: this.scaleHz[2],
          velocity: 0.78,
          x: PORCELAIN_BOWL.cx,
          y: 0.28,
          z: PORCELAIN_BOWL.cz,
        });
        return;
      }

      case 'prism': {
        this.prismGlow = 1.0;
        this.lastPrismBrushTime = this.simTime;
        this.pendingCollisions.push({
          material: 'glass',
          pitchHz: this.scaleHz[4] * 2,
          velocity: 0.76,
          x: GLASS_PRISM.cx,
          y: 0.42,
          z: GLASS_PRISM.cz,
        });
        return;
      }

      case 'cedar': {
        const idx = this.closestKalimbaTineIndex(x);
        const tineX = CEDAR_BOX.cx + KALIMBA_TINE_OFFSETS[idx];
        this.cedarGlow = 1.0;
        this.kalimbaGlows[idx] = 1.0;
        this.kalimbaLastTrigger[idx] = this.simTime;
        this.pendingCollisions.push({
          material: 'wood',
          pitchHz: this.scaleHz[idx],
          velocity: 0.82,
          x: tineX,
          y: CEDAR_BOX.height + 0.04,
          z: clamp(z, CEDAR_BOX.cz - CEDAR_BOX.hd, CEDAR_BOX.cz + CEDAR_BOX.hd),
        });
        return;
      }

      case 'water': {
        this.addRipple(x, z, 1.05);
        this.lastWaterRippleX = x;
        this.lastWaterRippleZ = z;
        this.lastWaterRippleTime = this.simTime;
        this.pendingCollisions.push({
          material: 'raindrop',
          pitchHz: pitchFromPosition(x, z, 'raindrop', this.scaleHz),
          velocity: 0.72,
          x,
          y: WATER_BASIN.surfaceY,
          z,
        });
        if (activeMaterial === 'raindrop') {
          this.spawnToken({
            material: 'raindrop',
            x,
            z,
            initialHeight: 0.72,
          });
        }
        return;
      }

      case 'token': {
        let tok = tokenId ? this.tokens.find((t) => t.alive && t.id === tokenId) : undefined;
        if (!tok) {
          let bestDistSq = 0.55 * 0.55;
          for (const candidate of this.tokens) {
            if (!candidate.alive) continue;
            const dx = candidate.x - x;
            const dz = candidate.z - z;
            const dSq = dx * dx + dz * dz;
            if (dSq < bestDistSq) {
              bestDistSq = dSq;
              tok = candidate;
            }
          }
        }
        if (tok) {
          let dx = tok.x - x;
          let dz = tok.z - z;
          const dist = Math.hypot(dx, dz);
          if (dist < 0.02) {
            dx = 0.65;
            dz = -0.76;
          } else {
            dx /= dist;
            dz /= dist;
          }
          const kick = 3.2 / Math.sqrt(Math.max(0.25, tok.mass));
          tok.vx += dx * kick;
          tok.vz += dz * kick;
          tok.vy = Math.max(tok.vy, 1.65);
          tok.lastImpactTime = this.simTime;
          this.fingerTokenCooldown.set(tok.id, this.simTime);
          this.pendingCollisions.push({
            material: tok.material,
            pitchHz: tok.pitchHz,
            velocity: 0.74,
            x: tok.x,
            y: tok.y,
            z: tok.z,
            foleyId: tok.foleyId,
          });
        }
        return;
      }

      case 'deck': {
        this.lastDeckBrushTime = this.simTime;
        this.pendingBrushEvents.push({
          zone: 'tape-scrub',
          environment: this.environmentId,
          speed: 0.65,
          x,
          z,
        });
        return;
      }

      case 'table': {
        const tok = this.spawnToken({
          material: activeMaterial,
          x,
          z,
          initialHeight: activeMaterial === 'raindrop' ? 0.55 : 0.14,
        });
        tok.lastImpactTime = this.simTime;
        this.pendingCollisions.push({
          material: tok.material,
          pitchHz: tok.pitchHz,
          velocity: 0.68,
          x: tok.x,
          y: tok.y,
          z: tok.z,
          foleyId: tok.foleyId,
        });
        return;
      }
    }
  }

  handDragSegment(prevX: number, prevZ: number, nextX: number, nextZ: number, dt: number): void {
    if (
      !Number.isFinite(prevX) ||
      !Number.isFinite(prevZ) ||
      !Number.isFinite(nextX) ||
      !Number.isFinite(nextZ)
    ) {
      return;
    }

    const dx = nextX - prevX;
    const dz = nextZ - prevZ;
    const segLen = Math.hypot(dx, dz);
    const safeDt = clamp(Number.isFinite(dt) && dt > 0 ? dt : 1 / 60, 0.004, 0.1);
    const handVx = clamp(dx / safeDt, -7.5, 7.5);
    const handVz = clamp(dz / safeDt, -7.5, 7.5);
    const rawSpeed = segLen / safeDt;
    const normSpeed = clamp(rawSpeed / 5.5, 0.08, 1.0);

    // 1. Swept Chime Strumming (exact 2D segment-to-circle distance against all 5 chimes)
    const chimeRadius = 0.42;
    const chimeRadiusSq = chimeRadius * chimeRadius;
    const swingDir = Math.abs(dz) > Math.abs(dx) * 0.35 ? (dz >= 0 ? 1 : -1) : dx >= 0 ? 1 : -1;

    for (const chime of this.chimes) {
      const { distSq } = distToSegmentSq(chime.x, chime.z, prevX, prevZ, nextX, nextZ);
      if (distSq <= chimeRadiusSq) {
        const prevDistSq = (chime.x - prevX) ** 2 + (chime.z - prevZ) ** 2;
        const freshCrossing = prevDistSq > chimeRadiusSq;
        const proximity = clamp(1 - Math.sqrt(distSq) / (chimeRadius * 1.15), 0.25, 1.0);

        chime.angularVelocity = clamp(
          chime.angularVelocity + swingDir * normSpeed * proximity * 3.9,
          -5.5,
          5.5,
        );
        chime.glow = Math.max(chime.glow, 0.55 + 0.45 * normSpeed * proximity);

        if (freshCrossing || this.simTime - chime.lastTriggerTime >= 0.095) {
          chime.lastTriggerTime = this.simTime;
          if (freshCrossing) {
            this.pendingCollisions.push({
              material: 'brass',
              pitchHz: chime.pitchHz,
              velocity: clamp(0.45 + normSpeed * 0.45, 0.35, 0.96),
              x: chime.x,
              y: 1.0,
              z: chime.z,
            });
          }
          this.pendingBowEvents.push({
            energy: clamp(0.28 + normSpeed * 0.65 * proximity, 0.18, 1.0),
            pitchHz: chime.pitchHz,
            x: chime.x,
            z: chime.z,
          });
        }
      }
    }

    // 2. Physical Fingertip Marble Pushing (radius = 0.36)
    const fingerRadius = 0.36;
    for (const t of this.tokens) {
      if (!t.alive || t.y > 1.1) continue;
      const { distSq, cx, cz } = distToSegmentSq(t.x, t.z, prevX, prevZ, nextX, nextZ);
      const minDist = fingerRadius + t.radius;
      if (distSq < minDist * minDist) {
        let nx = t.x - cx;
        let nz = t.z - cz;
        const dist = Math.sqrt(distSq);
        if (dist > 1e-4) {
          nx /= dist;
          nz /= dist;
        } else if (segLen > 1e-4) {
          nx = dx / segLen;
          nz = dz / segLen;
        } else {
          nx = 1;
          nz = 0;
        }

        // Push token cleanly out of fingertip collider path
        t.x = clamp(cx + nx * minDist, -TABLE_HALF_W + t.radius, TABLE_HALF_W - t.radius);
        t.z = clamp(cz + nz * minDist, -TABLE_HALF_D + t.radius, TABLE_HALF_D - t.radius);

        // Velocity transfer scaled gently by token mass
        const massScale = 1 / Math.sqrt(Math.max(0.3, t.mass));
        const pushSpeed = clamp(1.35 + rawSpeed * 0.62, 1.2, 6.2) * massScale;
        t.vx = clamp(t.vx * 0.35 + handVx * 0.45 * massScale + nx * pushSpeed * 0.55, -8, 8);
        t.vz = clamp(t.vz * 0.35 + handVz * 0.45 * massScale + nz * pushSpeed * 0.55, -8, 8);

        const lastTouch = this.fingerTokenCooldown.get(t.id) ?? -10;
        if (segLen > 0.004 && this.simTime - lastTouch >= 0.09) {
          this.fingerTokenCooldown.set(t.id, this.simTime);
          this.pendingCollisions.push({
            material: t.material,
            pitchHz: t.pitchHz,
            velocity: clamp(0.28 + normSpeed * 0.55, 0.25, 0.9),
            x: t.x,
            y: t.y,
            z: t.z,
            foleyId: t.foleyId,
          });
        }
      }
    }

    // 3. Kalimba Tine Strum across CEDAR_BOX
    const tineZMin = CEDAR_BOX.cz - CEDAR_BOX.hd - 0.14;
    const tineZMax = CEDAR_BOX.cz + CEDAR_BOX.hd + 0.14;
    if (segLen > 1e-4) {
      for (let i = 0; i < KALIMBA_TINE_OFFSETS.length; i++) {
        const tineX = CEDAR_BOX.cx + KALIMBA_TINE_OFFSETS[i];
        const sidePrev = prevX - tineX;
        const sideNext = nextX - tineX;
        const crossedX =
          (sidePrev < 0 && sideNext >= 0) ||
          (sidePrev > 0 && sideNext <= 0) ||
          (sidePrev === 0 && sideNext !== 0);
        if (!crossedX) continue;

        const frac = Math.abs(dx) > 1e-6 ? clamp((tineX - prevX) / dx, 0, 1) : 0;
        const crossZ = prevZ + dz * frac;
        if (crossZ >= tineZMin && crossZ <= tineZMax) {
          if (this.simTime - this.kalimbaLastTrigger[i] >= 0.055 || crossedX) {
            this.cedarGlow = 1.0;
            this.kalimbaGlows[i] = 1.0;
            this.kalimbaLastTrigger[i] = this.simTime;
            const cz = clamp(crossZ, CEDAR_BOX.cz - CEDAR_BOX.hd, CEDAR_BOX.cz + CEDAR_BOX.hd);
            this.pendingCollisions.push({
              material: 'wood',
              pitchHz: this.scaleHz[i],
              velocity: clamp(0.45 + normSpeed * 0.45, 0.4, 0.95),
              x: tineX,
              y: CEDAR_BOX.height + 0.04,
              z: cz,
            });
            this.pendingBrushEvents.push({
              zone: 'kalimba',
              environment: this.environmentId,
              speed: normSpeed,
              x: tineX,
              z: cz,
              pitchHz: this.scaleHz[i],
            });
          }
        }
      }
    }

    // 4. Water Basin Finger Wake
    const inWater = isInsideWaterBasin(nextX, nextZ);
    const inBowl = isInsidePorcelainBowl(nextX, nextZ, 0.14);
    const inPrism = isInsideGlassPrism(nextX, nextZ, 0.18);
    const inCedar = isInsideCedarBox(nextX, nextZ, 0.06);
    const inDeck = isInsideCassetteDeck(nextX, nextZ, 0.08);

    if (inWater) {
      const distFromLast = Math.hypot(nextX - this.lastWaterRippleX, nextZ - this.lastWaterRippleZ);
      if (distFromLast >= 0.22 || this.simTime - this.lastWaterRippleTime >= 0.055) {
        this.addRipple(nextX, nextZ, clamp(0.45 + normSpeed * 0.65, 0.4, 1.15));
        this.lastWaterRippleX = nextX;
        this.lastWaterRippleZ = nextZ;
        this.lastWaterRippleTime = this.simTime;
      }
      if (segLen > 0.004 && this.simTime - this.lastWaterBrushTime >= 0.055) {
        this.lastWaterBrushTime = this.simTime;
        this.pendingBrushEvents.push({
          zone: 'water',
          environment: this.environmentId,
          speed: normSpeed,
          x: nextX,
          z: nextZ,
          pitchHz: pitchFromPosition(nextX, nextZ, 'raindrop', this.scaleHz),
        });
      }
    } else if (inBowl) {
      // 5. Singing Bowl Rim Rub
      this.bowlGlow = Math.max(this.bowlGlow, clamp(0.55 + normSpeed * 0.45, 0.55, 1.0));
      if (segLen > 0.004 && this.simTime - this.lastBowlBrushTime >= 0.065) {
        this.lastBowlBrushTime = this.simTime;
        this.pendingBrushEvents.push({
          zone: 'bowl',
          environment: this.environmentId,
          speed: normSpeed,
          x: nextX,
          z: nextZ,
          pitchHz: this.scaleHz[2],
        });
      }
    } else if (inPrism) {
      // 6. Prism Shimmer Rub
      this.prismGlow = Math.max(this.prismGlow, clamp(0.55 + normSpeed * 0.45, 0.55, 1.0));
      if (segLen > 0.004 && this.simTime - this.lastPrismBrushTime >= 0.065) {
        this.lastPrismBrushTime = this.simTime;
        this.pendingBrushEvents.push({
          zone: 'prism',
          environment: this.environmentId,
          speed: normSpeed,
          x: nextX,
          z: nextZ,
          pitchHz: this.scaleHz[4] * 2,
        });
      }
    } else if (inDeck) {
      if (segLen > 0.004 && this.simTime - this.lastDeckBrushTime >= 0.07) {
        this.lastDeckBrushTime = this.simTime;
        this.pendingBrushEvents.push({
          zone: 'tape-scrub',
          environment: this.environmentId,
          speed: normSpeed,
          x: nextX,
          z: nextZ,
        });
      }
    } else if (!inCedar && segLen > 0.008) {
      // 7. Open Tabletop Grain Brush
      if (this.simTime - this.lastTableBrushTime >= 0.06) {
        this.lastTableBrushTime = this.simTime;
        this.pendingBrushEvents.push({
          zone: 'table',
          environment: this.environmentId,
          speed: normSpeed,
          x: nextX,
          z: nextZ,
        });
      }
    }
  }

  bowAt(x: number, z: number, speed = 1.0): BowEvent[] {
    if (Math.abs(z - CHIME_Z) > 0.72) return [];
    const energy = clamp(Math.abs(speed), 0.12, 1.0);
    const emitted: BowEvent[] = [];

    for (const chime of this.chimes) {
      const dist = Math.abs(x - chime.x);
      if (dist < 0.62) {
        const proximity = 1 - dist / 0.62;
        const dir = speed >= 0 ? 1 : -1;
        chime.angularVelocity = clamp(
          chime.angularVelocity + dir * energy * proximity * 3.8,
          -5.5,
          5.5,
        );
        chime.glow = Math.max(chime.glow, 0.45 + 0.55 * energy * proximity);

        if (this.simTime - chime.lastTriggerTime >= 0.085) {
          chime.lastTriggerTime = this.simTime;
          const ev: BowEvent = {
            energy: clamp(energy * proximity, 0.12, 1.0),
            pitchHz: chime.pitchHz,
            x: chime.x,
            z: chime.z,
          };
          this.pendingBowEvents.push(ev);
          emitted.push(ev);
        }
      }
    }
    return emitted;
  }

  triggerZoneAt(x: number, z: number, material: AcousticMaterial): CollisionEvent | null {
    // Check hanging chimes first if near gantry
    if (Math.abs(z - CHIME_Z) < 0.55) {
      let closest: ChimeState | null = null;
      let bestDist = 0.55;
      for (const chime of this.chimes) {
        const d = Math.abs(x - chime.x);
        if (d < bestDist) {
          bestDist = d;
          closest = chime;
        }
      }
      if (closest) {
        closest.angularVelocity = clamp(closest.angularVelocity + 3.4, -5.5, 5.5);
        closest.glow = 1.0;
        closest.lastTriggerTime = this.simTime;
        const ev: CollisionEvent = {
          material: 'brass',
          pitchHz: closest.pitchHz,
          velocity: 0.78,
          x: closest.x,
          y: 1.0,
          z: closest.z,
        };
        this.pendingCollisions.push(ev);
        return ev;
      }
    }

    if (isInsidePorcelainBowl(x, z)) {
      this.bowlGlow = 1.0;
      const ev: CollisionEvent = {
        material: 'porcelain',
        pitchHz: this.scaleHz[2],
        velocity: 0.74,
        x: PORCELAIN_BOWL.cx,
        y: 0.25,
        z: PORCELAIN_BOWL.cz,
      };
      this.pendingCollisions.push(ev);
      return ev;
    }

    if (isInsideGlassPrism(x, z)) {
      this.prismGlow = 1.0;
      const ev: CollisionEvent = {
        material: 'glass',
        pitchHz: this.scaleHz[4] * 2,
        velocity: 0.72,
        x: GLASS_PRISM.cx,
        y: 0.35,
        z: GLASS_PRISM.cz,
      };
      this.pendingCollisions.push(ev);
      return ev;
    }

    if (isInsideCedarBox(x, z)) {
      const idx = this.closestKalimbaTineIndex(x);
      this.cedarGlow = 1.0;
      this.kalimbaGlows[idx] = 1.0;
      const ev: CollisionEvent = {
        material: 'wood',
        pitchHz: this.scaleHz[idx],
        velocity: 0.76,
        x: CEDAR_BOX.cx + KALIMBA_TINE_OFFSETS[idx],
        y: CEDAR_BOX.height,
        z,
      };
      this.pendingCollisions.push(ev);
      return ev;
    }

    if (isInsideWaterBasin(x, z) && material === 'raindrop') {
      this.addRipple(x, z, 1.0);
      const ev: CollisionEvent = {
        material: 'raindrop',
        pitchHz: pitchFromPosition(x, z, 'raindrop', this.scaleHz),
        velocity: 0.65,
        x,
        y: WATER_BASIN.surfaceY,
        z,
      };
      this.pendingCollisions.push(ev);
      return ev;
    }

    return null;
  }

  private getSurfaceY(x: number, z: number): number {
    if (isInsideWaterBasin(x, z)) return WATER_BASIN.surfaceY;
    if (isInsideCedarBox(x, z)) return CEDAR_BOX.height;
    if (isInsidePorcelainBowl(x, z, -0.14)) return PORCELAIN_BOWL.innerY;
    return 0;
  }

  private scheduleNextAmbient(): void {
    // 1.8 - 3.2s breathing cadence
    this.ambientTimer = 1.8 + this.rng() * 1.4;
  }

  step(rawDt: number): StepOutput {
    const clampedDt = clamp(Number.isFinite(rawDt) ? rawDt : 0, 0, 0.05);
    const collisions: CollisionEvent[] = this.pendingCollisions.splice(0);
    const bowEvents: BowEvent[] = this.pendingBowEvents.splice(0);
    const brushEvents: SurfaceBrushEvent[] = this.pendingBrushEvents.splice(0);

    if (clampedDt <= 0) {
      return this.snapshot(collisions, bowEvents, brushEvents);
    }

    const substeps = clampedDt > 0.024 ? 2 : 1;
    const dt = clampedDt / substeps;

    for (let s = 0; s < substeps; s++) {
      this.simTime += dt;
      this.stepAmbient(dt);
      this.stepChimes(dt);
      this.stepTokens(dt, collisions);
      this.stepTokenCollisions(collisions);

      // Decay zone luminescence & kalimba tine excitation
      const decay = Math.exp(-dt * 2.4);
      this.bowlGlow = this.bowlGlow * decay < 0.004 ? 0 : this.bowlGlow * decay;
      this.prismGlow = this.prismGlow * decay < 0.004 ? 0 : this.prismGlow * decay;
      this.cedarGlow = this.cedarGlow * decay < 0.004 ? 0 : this.cedarGlow * decay;
      const kDecay = Math.exp(-dt * 3.8);
      for (let i = 0; i < this.kalimbaGlows.length; i++) {
        const next = this.kalimbaGlows[i] * kDecay;
        this.kalimbaGlows[i] = next < 0.004 ? 0 : next;
      }
    }

    // Prune expired ripples and absorbed raindrops
    this.ripples = this.ripples.filter((r) => this.simTime - r.startTime < RIPPLE_LIFETIME_SEC);
    this.tokens = this.tokens.filter((t) => {
      if (!t.alive) {
        this.fingerTokenCooldown.delete(t.id);
        return false;
      }
      return true;
    });

    return this.snapshot(collisions, bowEvents, brushEvents);
  }

  private stepAmbient(dt: number): void {
    if (!this.ambientRain) return;
    this.ambientTimer -= dt;
    if (this.ambientTimer <= 0) {
      this.scheduleNextAmbient();
      // Drop a soft ambient raindrop into the water basin
      const angle = this.rng() * Math.PI * 2;
      const dist = Math.sqrt(this.rng()) * 0.72;
      const rx = WATER_BASIN.cx + Math.cos(angle) * WATER_BASIN.rx * dist;
      const rz = WATER_BASIN.cz + Math.sin(angle) * WATER_BASIN.rz * dist;
      this.spawnToken({
        material: 'raindrop',
        x: rx,
        z: rz,
        vx: (this.rng() - 0.5) * 0.06,
        vz: (this.rng() - 0.5) * 0.06,
        initialHeight: 1.55,
      });

      // Occasional soft gallery breeze brushing a brass chime
      if (this.rng() < 0.5 && this.tapePlaying) {
        const idx = Math.floor(this.rng() * this.chimes.length);
        const chime = this.chimes[idx];
        chime.angularVelocity = clamp(chime.angularVelocity + (this.rng() - 0.5) * 1.4, -4, 4);
        chime.glow = Math.max(chime.glow, 0.42);
      }
    }
  }

  private stepChimes(dt: number): void {
    const springK = 22.0;
    const dampingRate = 1.65;
    const damp = Math.exp(-dt * dampingRate);
    const glowDecay = Math.exp(-dt * 2.2);

    for (const chime of this.chimes) {
      const accel = -springK * chime.angle;
      chime.angularVelocity += accel * dt;
      chime.angularVelocity *= damp;
      chime.angle += chime.angularVelocity * dt;
      chime.angle = clamp(chime.angle, -0.65, 0.65);
      if (Math.abs(chime.angle) < 0.0005 && Math.abs(chime.angularVelocity) < 0.0005) {
        chime.angle = 0;
        chime.angularVelocity = 0;
      }
      chime.glow = chime.glow * glowDecay < 0.004 ? 0 : chime.glow * glowDecay;
    }
  }

  private stepTokens(dt: number, collisions: CollisionEvent[]): void {
    const frictionScale = dt * 60;

    for (const t of this.tokens) {
      if (!t.alive) continue;
      if (t.wakeCooldown > 0) t.wakeCooldown = Math.max(0, t.wakeCooldown - dt);

      const inertia = 1 / Math.pow(t.mass, 0.25);
      t.vx += this.tiltX * TILT_ACCEL * inertia * dt;
      t.vz += this.tiltZ * TILT_ACCEL * inertia * dt;
      t.vy -= GRAVITY * dt;

      t.x += t.vx * dt;
      t.y += t.vy * dt;
      t.z += t.vz * dt;

      // Roll visual rotation proportionally to horizontal velocity
      const invR = 1 / Math.max(0.08, t.radius);
      t.rotZ -= t.vx * dt * invR;
      t.rotX += t.vz * dt * invR;

      // Tabletop boundary walls
      const maxX = TABLE_HALF_W - t.radius;
      const maxZ = TABLE_HALF_D - t.radius;
      if (t.x < -maxX) {
        t.x = -maxX;
        const speed = Math.abs(t.vx);
        t.vx = speed * t.restitution;
        this.emitCollision(collisions, t, speed * 0.28);
      } else if (t.x > maxX) {
        t.x = maxX;
        const speed = Math.abs(t.vx);
        t.vx = -speed * t.restitution;
        this.emitCollision(collisions, t, speed * 0.28);
      }

      if (t.z < -maxZ) {
        t.z = -maxZ;
        const speed = Math.abs(t.vz);
        t.vz = speed * t.restitution;
        this.emitCollision(collisions, t, speed * 0.28);
      } else if (t.z > maxZ) {
        t.z = maxZ;
        const speed = Math.abs(t.vz);
        t.vz = -speed * t.restitution;
        this.emitCollision(collisions, t, speed * 0.28);
      }

      // Deflect off cassette deck obstacle
      if (isInsideCassetteDeck(t.x, t.z, t.radius) && t.y < CASSETTE_DECK.height + t.radius) {
        const dx = t.x - CASSETTE_DECK.cx;
        const dz = t.z - CASSETTE_DECK.cz;
        const penX = CASSETTE_DECK.hw + t.radius - Math.abs(dx);
        const penZ = CASSETTE_DECK.hd + t.radius - Math.abs(dz);
        if (penX < penZ) {
          t.x = CASSETTE_DECK.cx + Math.sign(dx || -1) * (CASSETTE_DECK.hw + t.radius);
          const speed = Math.abs(t.vx);
          t.vx = Math.sign(dx || -1) * speed * t.restitution;
          this.emitCollision(collisions, t, speed * 0.22);
        } else {
          t.z = CASSETTE_DECK.cz + Math.sign(dz || -1) * (CASSETTE_DECK.hd + t.radius);
          const speed = Math.abs(t.vz);
          t.vz = Math.sign(dz || -1) * speed * t.restitution;
          this.emitCollision(collisions, t, speed * 0.22);
        }
      }

      // Deflect off glass prism core
      {
        const dx = t.x - GLASS_PRISM.cx;
        const dz = t.z - GLASS_PRISM.cz;
        const distSq = dx * dx + dz * dz;
        const minDist = GLASS_PRISM.r + t.radius;
        if (distSq < minDist * minDist && t.y < 1.1) {
          const dist = Math.sqrt(distSq) || 0.0001;
          const nx = dx / dist;
          const nz = dz / dist;
          t.x = GLASS_PRISM.cx + nx * minDist;
          t.z = GLASS_PRISM.cz + nz * minDist;
          const vn = t.vx * nx + t.vz * nz;
          if (vn < 0) {
            const impact = Math.abs(vn);
            t.vx -= (1 + Math.max(t.restitution, 0.85)) * vn * nx;
            t.vz -= (1 + Math.max(t.restitution, 0.85)) * vn * nz;
            this.prismGlow = Math.max(this.prismGlow, clamp(0.35 + impact * 0.28, 0.35, 1.0));
            this.emitCollision(collisions, t, impact * 0.35, 'glass', 880.0);
          }
        }
      }

      // Deflect gently against cedar box vertical sides when rolling below its deck height
      if (isInsideCedarBox(t.x, t.z, t.radius) && t.y - t.radius < CEDAR_BOX.height - 0.06) {
        const dx = t.x - CEDAR_BOX.cx;
        const dz = t.z - CEDAR_BOX.cz;
        const penX = CEDAR_BOX.hw + t.radius - Math.abs(dx);
        const penZ = CEDAR_BOX.hd + t.radius - Math.abs(dz);
        if (penX < penZ) {
          t.x = CEDAR_BOX.cx + Math.sign(dx || 1) * (CEDAR_BOX.hw + t.radius);
          const speed = Math.abs(t.vx);
          t.vx = Math.sign(dx || 1) * speed * t.restitution;
          this.cedarGlow = Math.max(this.cedarGlow, clamp(0.3 + speed * 0.22, 0.3, 0.9));
          this.emitCollision(collisions, t, speed * 0.3, 'wood', 261.63);
        } else {
          t.z = CEDAR_BOX.cz + Math.sign(dz || 1) * (CEDAR_BOX.hd + t.radius);
          const speed = Math.abs(t.vz);
          t.vz = Math.sign(dz || 1) * speed * t.restitution;
          this.cedarGlow = Math.max(this.cedarGlow, clamp(0.3 + speed * 0.22, 0.3, 0.9));
          this.emitCollision(collisions, t, speed * 0.3, 'wood', 261.63);
        }
      }

      // Floor / zone surface contact
      const surfaceY = this.getSurfaceY(t.x, t.z);
      const inWater = isInsideWaterBasin(t.x, t.z);
      const floorY = surfaceY + t.radius;

      if (t.y <= floorY) {
        const impactVy = Math.abs(t.vy);
        t.y = floorY;

        if (t.material === 'raindrop' && inWater) {
          // Absorb raindrop into water basin & spawn strong ripple impulse
          const strength = clamp(0.55 + impactVy * 0.14, 0.55, 1.35);
          this.addRipple(t.x, t.z, strength);
          this.emitCollision(collisions, t, clamp(0.28 + impactVy * 0.12, 0.28, 0.95));
          t.alive = false;
          continue;
        }

        if (impactVy > 0.6) {
          t.vy = impactVy * clamp(t.restitution * this.restitutionScale, 0.08, 0.96);
          const velNorm = clamp(impactVy * 0.18, 0.12, 1.0);
          if (inWater) {
            this.addRipple(t.x, t.z, clamp(0.35 + impactVy * 0.12, 0.3, 1.15));
          } else if (isInsidePorcelainBowl(t.x, t.z)) {
            this.bowlGlow = Math.max(this.bowlGlow, clamp(0.4 + velNorm * 0.6, 0.4, 1.0));
          } else if (isInsideCedarBox(t.x, t.z)) {
            this.cedarGlow = Math.max(this.cedarGlow, clamp(0.35 + velNorm * 0.65, 0.35, 1.0));
          }
          this.emitCollision(collisions, t, velNorm);
        } else {
          t.vy = 0;
        }

        // Rolling friction (extra viscous drag in water, scaled by environment surface)
        const baseF = inWater ? Math.min(t.friction, 0.94) : t.friction;
        const effF = clamp(1 - (1 - baseF) * this.rollingFriction, 0.85, 0.999);
        const f = Math.pow(effF, frictionScale);
        t.vx *= f;
        t.vz *= f;
        if (Math.abs(this.tiltX) < 0.01 && Math.abs(t.vx) < 0.008) t.vx = 0;
        if (Math.abs(this.tiltZ) < 0.01 && Math.abs(t.vz) < 0.008) t.vz = 0;

        // Gentle rolling wakes in water basin
        if (inWater && t.wakeCooldown <= 0) {
          const speed = Math.hypot(t.vx, t.vz);
          if (speed > 0.55) {
            this.addRipple(t.x, t.z, clamp(0.2 + speed * 0.12, 0.2, 0.65));
            t.wakeCooldown = 0.26;
          }
        }
      } else {
        // Light air drag
        const air = Math.pow(0.998, frictionScale);
        t.vx *= air;
        t.vz *= air;
      }

      // Chime strikes when passing through gantry plane
      if (Math.abs(t.z - CHIME_Z) < 0.28 + t.radius && t.y < 1.35) {
        const speed = Math.hypot(t.vx, t.vz);
        if (speed > 0.25) {
          for (const chime of this.chimes) {
            if (Math.abs(t.x - chime.x) < 0.24 + t.radius) {
              if (this.simTime - chime.lastTriggerTime > 0.16) {
                chime.angularVelocity = clamp(
                  chime.angularVelocity + (t.vz >= 0 ? 1 : -1) * clamp(speed * 1.15, 0.8, 4.2),
                  -5.5,
                  5.5,
                );
                chime.glow = Math.max(chime.glow, 0.85);
                chime.lastTriggerTime = this.simTime;
                collisions.push({
                  material: 'brass',
                  pitchHz: chime.pitchHz,
                  velocity: clamp(speed * 0.35, 0.2, 0.95),
                  x: chime.x,
                  y: Math.max(0.45, t.y),
                  z: chime.z,
                });
              }
            }
          }
        }
      }
    }
  }

  private stepTokenCollisions(collisions: CollisionEvent[]): void {
    const n = this.tokens.length;
    for (let i = 0; i < n; i++) {
      const a = this.tokens[i];
      if (!a.alive) continue;
      for (let j = i + 1; j < n; j++) {
        const b = this.tokens[j];
        if (!b.alive) continue;

        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const dz = b.z - a.z;
        const minDist = a.radius + b.radius;
        const distSq = dx * dx + dy * dy + dz * dz;
        if (distSq >= minDist * minDist || distSq < 1e-8) continue;

        const dist = Math.sqrt(distSq);
        const nx = dx / dist;
        const nz = dz / dist;
        const overlap = minDist - dist;
        const totalMass = a.mass + b.mass;
        const aRatio = b.mass / totalMass;
        const bRatio = a.mass / totalMass;

        a.x -= nx * overlap * aRatio;
        a.z -= nz * overlap * aRatio;
        b.x += nx * overlap * bRatio;
        b.z += nz * overlap * bRatio;

        const rvx = b.vx - a.vx;
        const rvz = b.vz - a.vz;
        const relNormal = rvx * nx + rvz * nz;
        if (relNormal >= 0) continue;

        const e = clamp(0.5 * (a.restitution + b.restitution) * this.restitutionScale, 0.08, 0.96);
        const impulse = (-(1 + e) * relNormal) / (1 / a.mass + 1 / b.mass);
        a.vx -= (impulse / a.mass) * nx;
        a.vz -= (impulse / a.mass) * nz;
        b.vx += (impulse / b.mass) * nx;
        b.vz += (impulse / b.mass) * nz;

        const impact = Math.abs(relNormal);
        if (impact > 0.36) {
          const velNorm = clamp(impact * 0.25, 0.14, 1.0);
          this.emitCollision(collisions, a, velNorm);
          if (b.material !== a.material) {
            this.emitCollision(collisions, b, velNorm * 0.72);
          }
        }
      }
    }
  }

  private emitCollision(
    collisions: CollisionEvent[],
    t: TokenBody,
    velocity: number,
    overrideMaterial?: AcousticMaterial,
    overridePitch?: number,
  ): void {
    const v = clamp(velocity, 0, 1);
    if (v < 0.08) return;
    if (this.simTime - t.lastImpactTime < 0.09) return;
    t.lastImpactTime = this.simTime;
    collisions.push({
      material: overrideMaterial ?? t.material,
      pitchHz: overridePitch ?? t.pitchHz,
      velocity: v,
      x: t.x,
      y: t.y,
      z: t.z,
      foleyId: t.foleyId,
    });
  }

  private snapshot(
    collisions: CollisionEvent[],
    bowEvents: BowEvent[],
    brushEvents: SurfaceBrushEvent[],
  ): StepOutput {
    return {
      tokens: this.tokens,
      chimes: this.chimes,
      ripples: this.ripples,
      collisions,
      bowEvents,
      brushEvents,
      bowlGlow: this.bowlGlow,
      prismGlow: this.prismGlow,
      cedarGlow: this.cedarGlow,
      kalimbaGlows: [...this.kalimbaGlows] as [number, number, number, number, number],
    };
  }
}
