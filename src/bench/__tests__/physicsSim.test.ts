import { describe, expect, it } from 'vitest';
import {
  CHIME_Z,
  TABLE_HALF_D,
  TABLE_HALF_W,
  TabletopPhysics,
  WATER_BASIN,
} from '../physicsSim';

describe('TabletopPhysics', () => {
  it('spawns tokens clamped within tabletop bounds', () => {
    const sim = new TabletopPhysics(12345);
    sim.setAmbientRain(false);

    const t = sim.spawnToken({
      material: 'glass',
      x: 99,
      z: -99,
      vx: 0,
      vz: 0,
      initialHeight: 0.4,
    });

    expect(t.x).toBeLessThanOrEqual(TABLE_HALF_W - t.radius);
    expect(t.x).toBeGreaterThanOrEqual(-TABLE_HALF_W + t.radius);
    expect(t.z).toBeLessThanOrEqual(TABLE_HALF_D - t.radius);
    expect(t.z).toBeGreaterThanOrEqual(-TABLE_HALF_D + t.radius);
  });

  it('accelerates a rolling marble along the tabletop tilt vector', () => {
    const sim = new TabletopPhysics(42);
    sim.setAmbientRain(false);

    const t = sim.spawnToken({
      material: 'glass',
      x: 0,
      z: 0.9,
      vx: 0,
      vz: 0,
      initialHeight: 0,
    });
    const startX = t.x;
    const startZ = t.z;

    sim.setTilt(0.75, -0.35);
    for (let i = 0; i < 60; i++) {
      sim.step(1 / 60);
    }

    expect(t.x).toBeGreaterThan(startX + 0.35);
    expect(t.z).toBeLessThan(startZ - 0.15);
  });

  it('reflects velocity on tabletop wall bounce and emits a collision event', () => {
    const sim = new TabletopPhysics(77);
    sim.setAmbientRain(false);

    const t = sim.spawnToken({
      material: 'glass',
      x: TABLE_HALF_W - 0.3,
      z: 0.6,
      vx: 5.5,
      vz: 0,
      initialHeight: 0,
    });

    let sawWallCollision = false;
    for (let i = 0; i < 12; i++) {
      const out = sim.step(1 / 60);
      if (out.collisions.some((c) => c.material === 'glass')) {
        sawWallCollision = true;
      }
    }

    expect(t.vx).toBeLessThan(0);
    expect(t.x).toBeLessThanOrEqual(TABLE_HALF_W - t.radius + 1e-6);
    expect(sawWallCollision).toBe(true);
  });

  it('absorbs a raindrop in the water basin and emits a ripple impulse', () => {
    const sim = new TabletopPhysics(99);
    sim.setAmbientRain(false);

    const drop = sim.spawnToken({
      material: 'raindrop',
      x: WATER_BASIN.cx,
      z: WATER_BASIN.cz,
      vx: 0,
      vz: 0,
      initialHeight: 0.65,
    });

    let emittedRippleCount = 0;
    let sawRainCollision = false;
    for (let i = 0; i < 60; i++) {
      const out = sim.step(1 / 60);
      if (out.ripples.length > emittedRippleCount) {
        emittedRippleCount = out.ripples.length;
      }
      if (out.collisions.some((c) => c.material === 'raindrop')) {
        sawRainCollision = true;
      }
    }

    expect(drop.alive).toBe(false);
    expect(sim.getTokens().length).toBe(0);
    expect(emittedRippleCount).toBeGreaterThanOrEqual(1);
    expect(sawRainCollision).toBe(true);
    expect(sim.getRipples()[0]?.strength).toBeGreaterThan(0.5);
  });

  it('excites chime swing energy via strike and bowing, then decays via damping', () => {
    const sim = new TabletopPhysics(2026);
    sim.setAmbientRain(false);

    const evs = sim.bowAt(0.0, CHIME_Z, 0.9);
    expect(evs.length).toBeGreaterThanOrEqual(1);

    const firstOut = sim.step(1 / 60);
    expect(firstOut.bowEvents.length).toBeGreaterThanOrEqual(1);

    const centerChime = sim.getChimes()[2];
    const peakEnergy = Math.abs(centerChime.angularVelocity) + Math.abs(centerChime.angle) * 4;
    expect(peakEnergy).toBeGreaterThan(0.2);

    // Run 3.5 seconds of free damped decay
    for (let i = 0; i < 210; i++) {
      sim.step(1 / 60);
    }

    const lateEnergy = Math.abs(centerChime.angularVelocity) + Math.abs(centerChime.angle) * 4;
    expect(lateEnergy).toBeLessThan(peakEnergy * 0.25);

    // Direct chime zone strike also excites energy
    const strike = sim.triggerZoneAt(-0.7, CHIME_Z, 'brass');
    expect(strike?.material).toBe('brass');
    expect(Math.abs(sim.getChimes()[1].angularVelocity)).toBeGreaterThan(1.0);
  });

  it('emits ambient raindrops into the water basin over simulated seconds', () => {
    const sim = new TabletopPhysics(555);
    sim.setAmbientRain(true);

    let maxRipplesSeen = 0;
    let rainCollisions = 0;
    for (let i = 0; i < 360; i++) {
      const out = sim.step(1 / 60);
      maxRipplesSeen = Math.max(maxRipplesSeen, out.ripples.length);
      rainCollisions += out.collisions.filter((c) => c.material === 'raindrop').length;
    }

    expect(maxRipplesSeen).toBeGreaterThanOrEqual(1);
    expect(rainCollisions).toBeGreaterThanOrEqual(1);
  });
});
