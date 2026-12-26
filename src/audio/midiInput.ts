import type { AcousticMaterial, CollisionEvent } from '../types/phonorium.ts';

export interface MidiMessageLike {
  data: Uint8Array | number[] | null;
}

export function isWebMidiSupported(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    typeof (navigator as Navigator & { requestMIDIAccess?: unknown }).requestMIDIAccess ===
      'function'
  );
}

/**
 * Convert a MIDI note-on tuple into a Phonorium CollisionEvent.
 * Returns null for non note-on messages or zero-velocity note-off events.
 */
export function midiNoteToEvent(
  data: Uint8Array | number[],
  material: AcousticMaterial = 'porcelain',
): CollisionEvent | null {
  if (data.length < 3) return null;
  const status = data[0];
  const note = data[1];
  const rawVelocity = data[2];
  if ((status & 0xf0) !== 0x90 || rawVelocity === 0) {
    return null;
  }
  const pitchHz = 440 * Math.pow(2, (note - 69) / 12);
  const velocity = Math.max(0.05, Math.min(1, rawVelocity / 127));
  const x = Math.max(-2.2, Math.min(2.2, ((note - 60) / 24) * 1.8));
  const z = ((note % 7) - 3) * 0.22;
  return {
    material,
    pitchHz,
    velocity,
    x,
    y: 0.25 + velocity * 0.6,
    z,
  };
}

interface MidiInputPort {
  name?: string | null;
  onmidimessage: ((event: MidiMessageLike) => void) | null;
}

interface MidiAccessLike {
  inputs: Iterable<MidiInputPort> | Map<string, MidiInputPort>;
  onstatechange: (() => void) | null;
}

/**
 * Progressive Web MIDI input controller (gracefully no-ops where unavailable, e.g. Safari).
 */
export class MidiInputManager {
  private access: MidiAccessLike | null = null;
  private boundInputs = new Set<MidiInputPort>();
  private deviceNames: string[] = [];
  private onTrigger: ((event: CollisionEvent) => void) | null = null;
  private onDevicesChange: ((devices: string[]) => void) | null = null;
  private getMaterial: (() => AcousticMaterial) | null = null;

  getDevices(): string[] {
    return [...this.deviceNames];
  }

  async connect(
    onTrigger: (event: CollisionEvent) => void,
    options?: {
      onDevicesChange?: (devices: string[]) => void;
      getMaterial?: () => AcousticMaterial;
    },
  ): Promise<string[]> {
    this.onTrigger = onTrigger;
    this.onDevicesChange = options?.onDevicesChange ?? null;
    this.getMaterial = options?.getMaterial ?? null;

    if (!isWebMidiSupported()) {
      this.deviceNames = [];
      return [];
    }

    try {
      const requestMIDI = (
        navigator as Navigator & {
          requestMIDIAccess: (opts?: { sysex?: boolean }) => Promise<MidiAccessLike>;
        }
      ).requestMIDIAccess;
      this.access = await requestMIDI.call(navigator, { sysex: false });
      this.bindInputs();
      this.access.onstatechange = () => {
        this.bindInputs();
      };
      return this.getDevices();
    } catch {
      this.deviceNames = [];
      this.access = null;
      return [];
    }
  }

  private bindInputs(): void {
    if (!this.access) return;
    // Detach previous listeners so statechange refreshes cleanly
    for (const prev of this.boundInputs) {
      prev.onmidimessage = null;
    }
    this.boundInputs.clear();

    const names: string[] = [];
    const inputsIterable =
      this.access.inputs instanceof Map ? this.access.inputs.values() : this.access.inputs;

    for (const input of inputsIterable) {
      if (input.name) names.push(input.name);
      else names.push('MIDI Controller');
      input.onmidimessage = (msg: MidiMessageLike) => {
        if (!msg.data || !this.onTrigger) return;
        const material = this.getMaterial ? this.getMaterial() : 'porcelain';
        const ev = midiNoteToEvent(msg.data, material);
        if (ev) {
          this.onTrigger(ev);
        }
      };
      this.boundInputs.add(input);
    }

    this.deviceNames = names;
    if (this.onDevicesChange) {
      this.onDevicesChange(this.getDevices());
    }
  }

  dispose(): void {
    for (const input of this.boundInputs) {
      input.onmidimessage = null;
    }
    this.boundInputs.clear();
    if (this.access) {
      this.access.onstatechange = null;
      this.access = null;
    }
    this.onTrigger = null;
    this.onDevicesChange = null;
    this.getMaterial = null;
    this.deviceNames = [];
  }
}
