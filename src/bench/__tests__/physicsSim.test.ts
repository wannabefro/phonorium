import { describe, expect, it } from 'vitest';
import { getEnvironmentSpec } from '../../data/environments';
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

  it('updates chime tuning and surface friction when switching environments', () => {
    const sim = new TabletopPhysics(101);
    sim.setAmbientRain(false);
    expect(sim.getEnvironment()).toBe('hinoki-atelier');

    sim.setEnvironment('echo-cistern');
    expect(sim.getEnvironment()).toBe('echo-cistern');
    const cisternScale = getEnvironmentSpec('echo-cistern').scaleHz;
    expect(sim.getChimes().map((c) => c.pitchHz)).toEqual([...cisternScale]);

    const tCistern = sim.spawnToken({
      material: 'glass',
      x: -0.5,
      z: 1.5,
      vx: 3.0,
      vz: 0,
      initialHeight: 0,
    });
    for (let i = 0; i < 45; i++) sim.step(1 / 60);
    const cisternSpeed = Math.abs(tCistern.vx);

    sim.clearTokens();
    sim.setEnvironment('clockmaker-conservatory');
    const conservScale = getEnvironmentSpec('clockmaker-conservatory').scaleHz;
    expect(sim.getChimes().map((c) => c.pitchHz)).toEqual([...conservScale]);

    const tBaize = sim.spawnToken({
      material: 'glass',
      x: -0.5,
      z: 1.5,
      vx: 3.0,
      vz: 0,
      initialHeight: 0,
    });
    for (let i = 0; i < 45; i++) sim.step(1 / 60);
    expect(Math.abs(tBaize.vx)).toBeLessThan(cisternSpeed);
  });

  it('triggers immediate sound and motion on handTouchAt across all targets', () => {
    const sim = new TabletopPhysics(202);
    sim.setAmbientRain(false);

    // Chime direct hit
    sim.handTouchAt(CHIME_X[3], CHIME_Z, 'glass', 'chime', 3);
    let out = sim.step(1 / 60);
    expect(out.collisions.some((c) => c.material === 'brass' && c.pitchHz === sim.getChimes()[3].pitchHz)).toBe(true);
    expect(sim.getChimes()[3].glow).toBeGreaterThan(0.8);

    // Bowl hit
    sim.handTouchAt(PORCELAIN_BOWL.cx, PORCELAIN_BOWL.cz, 'glass', 'bowl');
    out = sim.step(1 / 60);
    expect(out.bowlGlow).toBeGreaterThan(0.8);
    expect(out.collisions.some((c) => c.material === 'porcelain')).toBe(true);

    // Prism hit
    sim.handTouchAt(GLASS_PRISM.cx, GLASS_PRISM.cz, 'wood', 'prism');
    out = sim.step(1 / 60);
    expect(out.prismGlow).toBeGreaterThan(0.8);
    expect(out.collisions.some((c) => c.material === 'glass')).toBe(true);

    // Cedar kalimba hit
    const tine2X = CEDAR_BOX.cx + KALIMBA_TINE_OFFSETS[2];
    sim.handTouchAt(tine2X, CEDAR_BOX.cz, 'brass', 'cedar');
    out = sim.step(1 / 60);
    expect(out.cedarGlow).toBeGreaterThan(0.8);
    expect(out.kalimbaGlows[2]).toBeGreaterThan(0.8);
    expect(out.collisions.some((c) => c.material === 'wood')).toBe(true);

    // Water hit
    sim.handTouchAt(WATER_BASIN.cx, WATER_BASIN.cz, 'glass', 'water');
    out = sim.step(1 / 60);
    expect(out.ripples.length).toBeGreaterThanOrEqual(1);
    expect(out.collisions.some((c) => c.material === 'raindrop')).toBe(true);

    // Deck scrub hit
    sim.handTouchAt(CASSETTE_DECK.cx, CASSETTE_DECK.cz, 'glass', 'deck');
    out = sim.step(1 / 60);
    expect(out.brushEvents.some((e) => e.zone === 'tape-scrub')).toBe(true);

    // Open table spawns token immediately with impact sound
    sim.handTouchAt(0.0, 1.85, 'brass', 'table');
    out = sim.step(1 / 60);
    expect(out.tokens.length).toBe(1);
    expect(out.collisions.some((c) => c.material === 'brass')).toBe(true);

    // Token flick imparts impulse
    const tok = out.tokens[0];
    const startVx = tok.vx;
    const startVz = tok.vz;
    sim.handTouchAt(tok.x - 0.1, tok.z, 'glass', 'token', undefined, tok.id);
    out = sim.step(1 / 60);
    expect(Math.hypot(tok.vx - startVx, tok.vz - startVz)).toBeGreaterThan(1.0);
  });

  it('strums chimes, pushes marbles, plucks kalimba tines, wakes water, and brushes grain via handDragSegment', () => {
    const sim = new TabletopPhysics(303);
    sim.setAmbientRain(false);

    // 1. Fast swept drag across all 5 chimes
    sim.handDragSegment(-2.0, CHIME_Z, 2.0, CHIME_Z, 1 / 60);
    let out = sim.step(1 / 60);
    const brassHits = out.collisions.filter((c) => c.material === 'brass');
    expect(brassHits.length).toBe(5);
    expect(out.bowEvents.length).toBe(5);

    // 2. Fingertip marble pushing
    const marble = sim.spawnToken({
      material: 'glass',
      x: 0.0,
      z: 1.7,
      vx: 0,
      vz: 0,
      initialHeight: 0,
    });
    sim.handDragSegment(-0.8, 1.7, 0.2, 1.7, 1 / 60);
    out = sim.step(1 / 60);
    expect(marble.x).toBeGreaterThan(0.35);
    expect(marble.vx).toBeGreaterThan(0.5);
    expect(out.collisions.some((c) => c.material === 'glass')).toBe(true);

    // 3. Kalimba tine strum across cedar box
    sim.handDragSegment(CEDAR_BOX.cx - 0.85, CEDAR_BOX.cz, CEDAR_BOX.cx + 0.85, CEDAR_BOX.cz, 1 / 60);
    out = sim.step(1 / 60);
    expect(out.brushEvents.filter((e) => e.zone === 'kalimba').length).toBe(5);
    expect(out.kalimbaGlows.every((g) => g > 0.7)).toBe(true);

    // 4. Water wake ripples & brush
    const ripplesBefore = sim.getRipples().length;
    sim.handDragSegment(WATER_BASIN.cx - 0.6, WATER_BASIN.cz, WATER_BASIN.cx + 0.4, WATER_BASIN.cz, 1 / 60);
    out = sim.step(1 / 60);
    expect(out.ripples.length).toBeGreaterThan(ripplesBefore);
    expect(out.brushEvents.some((e) => e.zone === 'water')).toBe(true);

    // 5. Bowl rim rub
    sim.handDragSegment(PORCELAIN_BOWL.cx - 0.3, PORCELAIN_BOWL.cz, PORCELAIN_BOWL.cx + 0.3, PORCELAIN_BOWL.cz, 0.08);
    out = sim.step(0.05);
    expect(out.bowlGlow).toBeGreaterThan(0.4);
    expect(out.brushEvents.some((e) => e.zone === 'bowl')).toBe(true);

    // 6. Prism shimmer rub
    sim.handDragSegment(GLASS_PRISM.cx - 0.2, GLASS_PRISM.cz, GLASS_PRISM.cx + 0.2, GLASS_PRISM.cz, 0.08);
    out = sim.step(0.05);
    expect(out.prismGlow).toBeGreaterThan(0.4);
    expect(out.brushEvents.some((e) => e.zone === 'prism')).toBe(true);

    // 7. Open tabletop grain brush
    for (let i = 0; i < 6; i++) sim.step(1 / 60);
    sim.handDragSegment(-0.5, 2.25, 0.2, 2.25, 1 / 60);
    out = sim.step(1 / 60);
    expect(out.brushEvents.some((e) => e.zone === 'table')).toBe(true);
  });
});
