export interface GamepadSample {
  tiltX: number;
  tiltZ: number;
  orbitDeltaX: number;
  orbitDeltaY: number;
  dropPressed: boolean;
  bowPressed: boolean;
  togglePlayPressed: boolean;
  connected: boolean;
  name: string;
}

const DEADZONE = 0.14;

function applyDeadzone(value: number): number {
  const abs = Math.abs(value);
  if (abs < DEADZONE) return 0;
  const scaled = (abs - DEADZONE) / (1 - DEADZONE);
  return Math.sign(value) * scaled * scaled;
}

export class GamepadInput {
  private prevA = false;
  private prevB = false;
  private prevX = false;
  private connected = false;
  private activeName = '';

  isConnected(): boolean {
    return this.connected;
  }

  poll(dt = 1 / 60): GamepadSample {
    const empty: GamepadSample = {
      tiltX: 0,
      tiltZ: 0,
      orbitDeltaX: 0,
      orbitDeltaY: 0,
      dropPressed: false,
      bowPressed: false,
      togglePlayPressed: false,
      connected: false,
      name: '',
    };

    if (typeof navigator === 'undefined' || typeof navigator.getGamepads !== 'function') {
      this.connected = false;
      this.activeName = '';
      this.prevA = false;
      this.prevB = false;
      this.prevX = false;
      return empty;
    }

    let pads: (Gamepad | null)[];
    try {
      pads = Array.from(navigator.getGamepads());
    } catch {
      return empty;
    }

    const pad = pads.find((p): p is Gamepad => p !== null && p.connected);
    if (!pad) {
      this.connected = false;
      this.activeName = '';
      this.prevA = false;
      this.prevB = false;
      this.prevX = false;
      return empty;
    }

    this.connected = true;
    this.activeName = pad.id || 'Gamepad';

    const tiltX = applyDeadzone(pad.axes[0] ?? 0);
    const tiltZ = applyDeadzone(pad.axes[1] ?? 0);
    const orbitSpeed = 2.0 * Math.min(Math.max(dt, 0), 0.1);
    const orbitDeltaX = applyDeadzone(pad.axes[2] ?? 0) * orbitSpeed;
    const orbitDeltaY = applyDeadzone(pad.axes[3] ?? 0) * orbitSpeed;

    const btnA = Boolean(pad.buttons[0]?.pressed);
    const btnB = Boolean(pad.buttons[1]?.pressed);
    const btnX = Boolean(pad.buttons[2]?.pressed);

    const dropPressed = btnA && !this.prevA;
    const bowPressed = btnB && !this.prevB;
    const togglePlayPressed = btnX && !this.prevX;

    this.prevA = btnA;
    this.prevB = btnB;
    this.prevX = btnX;

    return {
      tiltX,
      tiltZ,
      orbitDeltaX,
      orbitDeltaY,
      dropPressed,
      bowPressed,
      togglePlayPressed,
      connected: true,
      name: this.activeName,
    };
  }
}
