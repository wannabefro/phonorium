// Phonorium AudioWorklet processor wrapping the zero-dependency Rust WASM DSP kernel
// with a lightweight JS modal fallback and zero-allocation audio capture tap.

const MAX_FOLEY_SAMPLES = 96000;
const CAPTURE_CHUNK_SAMPLES = 2048; // 16 render quanta of 128 frames
const TELEMETRY_INTERVAL_QUANTA = 8;

const FALLBACK_MODES = [
  // porcelain
  { ratios: [1.0, 2.756, 5.404, 8.933], decays: [1.1, 0.55, 0.28, 0.14], gains: [0.5, 0.3, 0.2, 0.12] },
  // glass
  { ratios: [1.0, 2.32, 4.25, 6.63, 9.18], decays: [2.2, 1.4, 0.9, 0.55, 0.34], gains: [0.44, 0.32, 0.22, 0.15, 0.1] },
  // wood
  { ratios: [1.0, 3.98, 9.2], decays: [0.42, 0.16, 0.06], gains: [0.68, 0.3, 0.12] },
  // brass
  { ratios: [1.0, 2.0, 2.76, 4.07, 5.43], decays: [3.2, 2.4, 1.7, 1.2, 0.8], gains: [0.42, 0.28, 0.24, 0.16, 0.11] },
];

class FallbackSynth {
  constructor(sr) {
    this.sr = sr;
    this.voices = [];
    for (let i = 0; i < 16; i += 1) {
      this.voices.push({
        active: false,
        material: 0,
        pitch: 440,
        vel: 0,
        gainL: 0.707,
        gainR: 0.707,
        t: 0,
        phases: new Float32Array(5),
        amps: new Float32Array(5),
        decays: new Float32Array(5),
        inc: new Float32Array(5),
        count: 0,
        foleyPos: 0,
        foleyRate: 1,
      });
    }
    this.foley = null;
    this.bowEnergy = 0;
    this.bowTarget = 0;
    this.bowPitch = 392;
    this.bowPhase = 0;
    this.bowGainL = 0.707;
    this.bowGainR = 0.707;
    this.tapeLen = Math.min(192000, Math.floor(sr * 2.0));
    this.tapeL = new Float32Array(this.tapeLen);
    this.tapeR = new Float32Array(this.tapeLen);
    this.tapeWrite = 0;
    this.tape = {
      wow: 0.25,
      flutter: 0.18,
      saturation: 0.22,
      feedback: 0.42,
      mix: 0.32,
      speed: 1.0,
      playing: true,
    };
    this.lfoWow = 0;
    this.lfoFlutter = 0;
    this.meterL = 0;
    this.meterR = 0;
    this.activeVoices = 0;
  }

  reset(sr) {
    this.sr = sr;
    for (let i = 0; i < this.voices.length; i += 1) {
      this.voices[i].active = false;
    }
    this.bowEnergy = 0;
    this.bowTarget = 0;
    this.tapeL.fill(0);
    this.tapeR.fill(0);
    this.tapeWrite = 0;
    this.meterL = 0;
    this.meterR = 0;
    this.activeVoices = 0;
  }

  setFoley(pcm) {
    if (!pcm || !pcm.length) {
      this.foley = null;
      return;
    }
    const len = Math.min(pcm.length, MAX_FOLEY_SAMPLES);
    this.foley = new Float32Array(len);
    for (let i = 0; i < len; i += 1) {
      this.foley[i] = pcm[i];
    }
  }

  setTape(tape) {
    if (!tape) return;
    this.tape.wow = Number(tape.wow ?? 0.25);
    this.tape.flutter = Number(tape.flutter ?? 0.18);
    this.tape.saturation = Number(tape.saturation ?? 0.22);
    this.tape.feedback = Math.min(0.92, Math.max(0, Number(tape.feedback ?? 0.42)));
    this.tape.mix = Math.min(1, Math.max(0, Number(tape.mix ?? 0.32)));
    this.tape.speed = Math.min(1.5, Math.max(0.5, Number(tape.speed ?? 1)));
    this.tape.playing = Boolean(tape.playing ?? true);
  }

  trigger(materialId, pitchHz, velocity, pan) {
    const mat = materialId | 0;
    const pitch = Math.max(40, Math.min(6000, Number(pitchHz) || 440));
    const vel = Math.max(0.02, Math.min(1, Number(velocity) || 0.7));
    const p = Math.max(-1, Math.min(1, Number(pan) || 0));
    const angle = (p + 1) * Math.PI * 0.25;
    let slot = this.voices.find((v) => !v.active);
    if (!slot) {
      slot = this.voices[0];
    }
    slot.active = true;
    slot.material = mat;
    slot.pitch = pitch;
    slot.vel = vel;
    slot.gainL = Math.cos(angle);
    slot.gainR = Math.sin(angle);
    slot.t = 0;

    if (mat >= 0 && mat <= 3) {
      const def = FALLBACK_MODES[mat];
      slot.count = def.ratios.length;
      for (let m = 0; m < slot.count; m += 1) {
        const f = pitch * def.ratios[m];
        if (f >= this.sr * 0.44) {
          slot.amps[m] = 0;
          slot.inc[m] = 0;
          slot.decays[m] = 0;
        } else {
          slot.phases[m] = 0;
          slot.amps[m] = def.gains[m] * vel * 0.52;
          slot.inc[m] = (Math.PI * 2 * f) / this.sr;
          slot.decays[m] = Math.exp(-6.907755 / (def.decays[m] * this.sr));
        }
      }
    } else if (mat === 4) {
      slot.count = 1;
      slot.phases[0] = 0;
      slot.amps[0] = vel * 0.48;
      slot.decays[0] = Math.exp(-6.907755 / (0.08 * this.sr));
    } else if (mat === 5 && this.foley && this.foley.length > 1) {
      slot.foleyPos = 0;
      slot.foleyRate = Math.max(0.35, Math.min(3, pitch / 261.6256));
    } else {
      slot.active = false;
    }
  }

  bow(energy, pitchHz, pan) {
    const e = Math.max(0, Math.min(1, Number(energy) || 0));
    if (e > 0.002) {
      this.bowTarget = Math.max(this.bowTarget * 0.8 + e * 0.2, e);
      this.bowPitch = Math.max(80, Math.min(2200, Number(pitchHz) || 392));
      const p = Math.max(-1, Math.min(1, Number(pan) || 0));
      const angle = (p + 1) * Math.PI * 0.25;
      this.bowGainL = Math.cos(angle);
      this.bowGainR = Math.sin(angle);
    }
  }

  process(outL, outR) {
    const n = outL.length;
    let sumL = 0;
    let sumR = 0;
    const baseDelayL = Math.min(this.tapeLen - 512, Math.max(256, Math.floor((this.sr * 0.48) / this.tape.speed)));
    const baseDelayR = Math.min(this.tapeLen - 512, Math.max(256, Math.floor((this.sr * 0.62) / this.tape.speed)));

    for (let i = 0; i < n; i += 1) {
      let dl = 0;
      let dr = 0;
      for (let vIdx = 0; vIdx < this.voices.length; vIdx += 1) {
        const v = this.voices[vIdx];
        if (!v.active) continue;
        let s = 0;
        if (v.material <= 3) {
          let e = 0;
          for (let m = 0; m < v.count; m += 1) {
            const a = v.amps[m];
            if (a > 0.00015) {
              s += Math.sin(v.phases[m]) * a;
              v.phases[m] += v.inc[m];
              v.amps[m] = a * v.decays[m];
              e += a;
            }
          }
          if (e < 0.0002) v.active = false;
        } else if (v.material === 4) {
          const t = v.t / this.sr;
          const freq = v.pitch * (1 + 0.65 * (1 - Math.exp(-t / 0.025)));
          v.phases[0] += (Math.PI * 2 * Math.min(freq, this.sr * 0.4)) / this.sr;
          s = Math.sin(v.phases[0]) * v.amps[0];
          v.amps[0] *= v.decays[0];
          if (v.amps[0] < 0.0003) v.active = false;
        } else if (v.material === 5 && this.foley) {
          const pos = v.foleyPos;
          const i0 = pos | 0;
          if (i0 >= this.foley.length - 1) {
            v.active = false;
          } else {
            const frac = pos - i0;
            const raw = this.foley[i0] + (this.foley[i0 + 1] - this.foley[i0]) * frac;
            const len = this.foley.length;
            const fade = Math.min(len * 0.12, this.sr * 0.025);
            let win = 1;
            if (pos < fade) win = 0.5 * (1 - Math.cos((Math.PI * pos) / fade));
            else if (pos > len - fade) win = 0.5 * (1 - Math.cos((Math.PI * (len - pos)) / fade));
            s = raw * win * v.vel * 0.85;
            v.foleyPos += v.foleyRate;
          }
        }
        v.t += 1;
        dl += s * v.gainL;
        dr += s * v.gainR;
      }

      if (this.bowEnergy > 0.001 || this.bowTarget > 0.001) {
        this.bowEnergy += (this.bowTarget - this.bowEnergy) * 0.002;
        this.bowTarget *= 0.9997;
        this.bowPhase += (Math.PI * 2 * this.bowPitch) / this.sr;
        if (this.bowPhase > Math.PI * 2) this.bowPhase -= Math.PI * 2;
        const bs = (Math.sin(this.bowPhase) + 0.25 * Math.sin(this.bowPhase * 2.76)) * this.bowEnergy * 0.24;
        dl += bs * this.bowGainL;
        dr += bs * this.bowGainR;
      }

      this.lfoWow += (Math.PI * 2 * 0.55) / this.sr;
      this.lfoFlutter += (Math.PI * 2 * 6.4) / this.sr;
      const mod = Math.sin(this.lfoWow) * this.tape.wow * 120 + Math.sin(this.lfoFlutter) * this.tape.flutter * 24;
      const rL = (this.tapeWrite - baseDelayL - Math.round(mod) + this.tapeLen * 2) % this.tapeLen;
      const rR = (this.tapeWrite - baseDelayR - Math.round(mod * 0.85) + this.tapeLen * 2) % this.tapeLen;
      const wL = this.tapeL[rL];
      const wR = this.tapeR[rR];

      if (this.tape.playing) {
        this.tapeL[this.tapeWrite] = Math.tanh((dl + wL * this.tape.feedback * 0.8 + wR * this.tape.feedback * 0.2) * (1 + this.tape.saturation * 1.4));
        this.tapeR[this.tapeWrite] = Math.tanh((dr + wR * this.tape.feedback * 0.8 + wL * this.tape.feedback * 0.2) * (1 + this.tape.saturation * 1.4));
        this.tapeWrite = (this.tapeWrite + 1) % this.tapeLen;
      }

      const mix = this.tape.playing ? this.tape.mix : 0;
      const oL = Math.tanh((dl * 0.72 + wL * mix) * 1.05);
      const oR = Math.tanh((dr * 0.72 + wR * mix) * 1.05);
      outL[i] = oL;
      if (outR) outR[i] = oR;
      sumL += oL * oL;
      sumR += oR * oR;
    }

    this.meterL = this.meterL * 0.45 + Math.sqrt(sumL / n) * 0.55;
    this.meterR = this.meterR * 0.45 + Math.sqrt(sumR / n) * 0.55;
    let act = 0;
    for (let i = 0; i < this.voices.length; i += 1) {
      if (this.voices[i].active) act += 1;
    }
    if (this.bowEnergy > 0.01) act += 1;
    this.activeVoices = act;
  }
}

class PhonoriumDspProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.wasm = null;
    this.wasmLoaded = false;
    this.wasmMemory = null;
    this.wasmMemBuffer = null;
    this.wasmOutPtr = 0;
    this.wasmOutView = null;

    this.fallback = new FallbackSynth(sampleRate);
    this.pendingTape = null;
    this.pendingFoley = null;

    this.quantaCount = 0;
    this.capturing = false;
    this.capL = new Float32Array(CAPTURE_CHUNK_SAMPLES);
    this.capR = new Float32Array(CAPTURE_CHUNK_SAMPLES);
    this.capFill = 0;

    this.port.onmessage = (event) => {
      const msg = event.data;
      if (!msg || !msg.type) return;
      switch (msg.type) {
        case 'init-wasm':
          this._initWasm(msg.bytes);
          break;
        case 'trigger':
          this._trigger(msg.materialId, msg.pitchHz, msg.velocity, msg.pan);
          break;
        case 'bow':
          this._bow(msg.energy, msg.pitchHz, msg.pan);
          break;
        case 'tape':
          this._setTape(msg.tape);
          break;
        case 'foley':
          this._loadFoley(msg.pcm);
          break;
        case 'capture':
          this._setCapture(Boolean(msg.active));
          break;
        case 'reset':
          this._reset();
          break;
        default:
          break;
      }
    };
  }

  async _initWasm(bytes) {
    try {
      const buffer = bytes instanceof ArrayBuffer ? bytes : bytes.buffer;
      const result = await WebAssembly.instantiate(buffer, {});
      const exports = result.instance.exports;
      this.wasm = exports;
      this.wasmMemory = exports.memory;
      this.wasmOutPtr = exports.dsp_get_output_ptr();
      this.wasmMemBuffer = this.wasmMemory.buffer;
      this.wasmOutView = new Float32Array(this.wasmMemBuffer, this.wasmOutPtr, 512);
      exports.dsp_init(sampleRate);
      this.wasmLoaded = true;

      if (this.pendingTape) {
        this._applyWasmTape(this.pendingTape);
      }
      if (this.pendingFoley) {
        this._applyWasmFoley(this.pendingFoley);
      }

      this.port.postMessage({ type: 'wasm-ready', loaded: true });
    } catch (err) {
      this.wasmLoaded = false;
      this.port.postMessage({
        type: 'wasm-ready',
        loaded: false,
        error: err ? String(err.message || err) : 'WASM instantiation failed',
      });
    }
  }

  _ensureOutView() {
    if (this.wasmMemory.buffer !== this.wasmMemBuffer) {
      this.wasmMemBuffer = this.wasmMemory.buffer;
      this.wasmOutView = new Float32Array(this.wasmMemBuffer, this.wasmOutPtr, 512);
    }
    return this.wasmOutView;
  }

  _trigger(materialId, pitchHz, velocity, pan) {
    if (this.wasmLoaded) {
      this.wasm.dsp_trigger(materialId | 0, pitchHz, velocity, pan);
    } else {
      this.fallback.trigger(materialId, pitchHz, velocity, pan);
    }
  }

  _bow(energy, pitchHz, pan) {
    if (this.wasmLoaded) {
      this.wasm.dsp_bow(energy, pitchHz, pan);
    } else {
      this.fallback.bow(energy, pitchHz, pan);
    }
  }

  _applyWasmTape(tape) {
    this.wasm.dsp_set_tape(
      Number(tape.wow ?? 0.25),
      Number(tape.flutter ?? 0.18),
      Number(tape.saturation ?? 0.22),
      Number(tape.feedback ?? 0.42),
      Number(tape.mix ?? 0.32),
      Number(tape.speed ?? 1.0),
      tape.playing ? 1 : 0,
    );
  }

  _setTape(tape) {
    if (!tape) return;
    this.pendingTape = tape;
    if (this.wasmLoaded) {
      this._applyWasmTape(tape);
    } else {
      this.fallback.setTape(tape);
    }
  }

  _applyWasmFoley(pcm) {
    const len = Math.min(pcm.length, MAX_FOLEY_SAMPLES);
    const ptr = this.wasm.dsp_get_foley_ptr();
    const view = new Float32Array(this.wasmMemory.buffer, ptr, len);
    for (let i = 0; i < len; i += 1) {
      view[i] = pcm[i];
    }
    this.wasm.dsp_commit_foley(len);
  }

  _loadFoley(raw) {
    if (!raw) {
      this.pendingFoley = null;
      if (this.wasmLoaded) this.wasm.dsp_commit_foley(0);
      this.fallback.setFoley(null);
      return;
    }
    const pcm = raw instanceof Float32Array ? raw : new Float32Array(raw);
    const len = Math.min(pcm.length, MAX_FOLEY_SAMPLES);
    const copy = pcm.length === len ? pcm : pcm.subarray(0, len);
    this.pendingFoley = copy;
    if (this.wasmLoaded) {
      this._applyWasmFoley(copy);
    }
    this.fallback.setFoley(copy);
  }

  _setCapture(active) {
    if (active) {
      this.capFill = 0;
      this.capturing = true;
    } else if (this.capturing) {
      this.capturing = false;
      this._flushCapture();
      this.port.postMessage({ type: 'capture-flushed' });
    } else {
      this.port.postMessage({ type: 'capture-flushed' });
    }
  }

  _flushCapture() {
    if (this.capFill <= 0) return;
    const left = this.capL.slice(0, this.capFill);
    const right = this.capR.slice(0, this.capFill);
    this.capFill = 0;
    this.port.postMessage(
      { type: 'capture-chunk', left, right },
      [left.buffer, right.buffer],
    );
  }

  _reset() {
    if (this.wasmLoaded) {
      this.wasm.dsp_init(sampleRate);
      if (this.pendingTape) this._applyWasmTape(this.pendingTape);
      if (this.pendingFoley) this._applyWasmFoley(this.pendingFoley);
    }
    this.fallback.reset(sampleRate);
  }

  process(_inputs, outputs) {
    const output = outputs[0];
    if (!output || output.length === 0) return true;
    const outL = output[0];
    const outR = output.length > 1 ? output[1] : null;
    const frames = outL.length;

    let meterL = 0;
    let meterR = 0;
    let activeVoices = 0;

    if (this.wasmLoaded) {
      const n = frames <= 256 ? frames : 256;
      this.wasm.dsp_process(n);
      const view = this._ensureOutView();
      for (let i = 0; i < n; i += 1) {
        const l = view[i * 2];
        const r = view[i * 2 + 1];
        outL[i] = l;
        if (outR) outR[i] = r;
      }
      meterL = this.wasm.dsp_get_meter_l();
      meterR = this.wasm.dsp_get_meter_r();
      activeVoices = this.wasm.dsp_get_active_voices();
    } else {
      this.fallback.process(outL, outR);
      meterL = this.fallback.meterL;
      meterR = this.fallback.meterR;
      activeVoices = this.fallback.activeVoices;
    }

    if (this.capturing) {
      for (let i = 0; i < frames; i += 1) {
        this.capL[this.capFill] = outL[i];
        this.capR[this.capFill] = outR ? outR[i] : outL[i];
        this.capFill += 1;
        if (this.capFill >= CAPTURE_CHUNK_SAMPLES) {
          this._flushCapture();
        }
      }
    }

    this.quantaCount += 1;
    if (this.quantaCount >= TELEMETRY_INTERVAL_QUANTA) {
      this.quantaCount = 0;
      this.port.postMessage({
        type: 'telemetry',
        meterL,
        meterR,
        activeVoices,
        wasmLoaded: this.wasmLoaded,
        quantumFrames: frames,
      });
    }

    return true;
  }
}

registerProcessor('phonorium-dsp-processor', PhonoriumDspProcessor);
