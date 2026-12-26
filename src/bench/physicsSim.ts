import type {
  AcousticMaterial,
  BowEvent,
  CollisionEvent,
  DroppedTokenSpec,
  TapeParams,
} from '../types/phonorium';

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
  bowlGlow: number;
  prismGlow: number;
  cedarGlow: number;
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

export function pitchFromPosition(x: number, z: number, material: AcousticMaterial): number {
  const norm = clamp((x + TABLE_HALF_W) / (TABLE_HALF_W * 2), 0, 0.9999);
  const idx = Math.floor(norm * PENTATONIC.length);
  const zFactor = z < -0.6 ? 1.12246 : 1.0;
  const base = PENTATONIC[idx] ?? MATERIAL_PHYSICS[material].basePitchHz;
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
  private rng: () => number;

  constructor(seed = 0x50484f4e) {
    this.rng = createRng(seed);
    this.chimes = CHIME_X.map((x, index) => ({
      index,
      x,
      z: CHIME_Z,
      pitchHz: CHIME_PITCHES[index],
      angle: 0,
      angularVelocity: 0,
      glow: 0,
      lastTriggerTime: -10,
    }));
  }

  getTime(): number {
    return this.simTime;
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
      pitchHz: spec.pitchHz ?? pitchFromPosition(x, z, spec.material),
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
      this.tokens.splice(rainIdx >= 0 ? rainIdx : 0, 1);
    }
    return body;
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
        pitchHz: 523.25,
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
        pitchHz: 880.0,
        velocity: 0.72,
        x: GLASS_PRISM.cx,
        y: 0.35,
        z: GLASS_PRISM.cz,
      };
      this.pendingCollisions.push(ev);
      return ev;
    }

    if (isInsideCedarBox(x, z)) {
      this.cedarGlow = 1.0;
      const ev: CollisionEvent = {
        material: 'wood',
        pitchHz: 261.63,
        velocity: 0.76,
        x,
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
        pitchHz: pitchFromPosition(x, z, 'raindrop'),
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

    if (clampedDt <= 0) {
      return this.snapshot(collisions, bowEvents);
    }

    const substeps = clampedDt > 0.024 ? 2 : 1;
    const dt = clampedDt / substeps;

    for (let s = 0; s < substeps; s++) {
      this.simTime += dt;
      this.stepAmbient(dt);
      this.stepChimes(dt);
      this.stepTokens(dt, collisions);
      this.stepTokenCollisions(collisions);

      // Decay zone luminescence
      const decay = Math.exp(-dt * 2.4);
      this.bowlGlow = this.bowlGlow * decay < 0.004 ? 0 : this.bowlGlow * decay;
      this.prismGlow = this.prismGlow * decay < 0.004 ? 0 : this.prismGlow * decay;
      this.cedarGlow = this.cedarGlow * decay < 0.004 ? 0 : this.cedarGlow * decay;
    }

    // Prune expired ripples and absorbed raindrops
    this.ripples = this.ripples.filter((r) => this.simTime - r.startTime < RIPPLE_LIFETIME_SEC);
    this.tokens = this.tokens.filter((t) => t.alive);

    return this.snapshot(collisions, bowEvents);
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
          t.vy = impactVy * t.restitution;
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

        // Rolling friction (extra viscous drag in water)
        const f = Math.pow(inWater ? Math.min(t.friction, 0.94) : t.friction, frictionScale);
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

        const e = 0.5 * (a.restitution + b.restitution);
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

  private snapshot(collisions: CollisionEvent[], bowEvents: BowEvent[]): StepOutput {
    return {
      tokens: this.tokens,
      chimes: this.chimes,
      ripples: this.ripples,
      collisions,
      bowEvents,
      bowlGlow: this.bowlGlow,
      prismGlow: this.prismGlow,
      cedarGlow: this.cedarGlow,
    };
  }
}
