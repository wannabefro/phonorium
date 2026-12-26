#![no_std]

use core::cell::UnsafeCell;
use core::f32::consts::PI;
use core::panic::PanicInfo;

const TAU: f32 = PI * 2.0;
const INV_TAU: f32 = 1.0 / TAU;
const LOG2_E: f32 = 1.4426950408889634;
const LN_2: f32 = 0.6931471805599453;

const MAX_VOICES: usize = 16;
const MAX_MODES: usize = 5;
const MAX_FOLEY_LEN: usize = 96_000; // 2.0s @ 48 kHz
const TAPE_MAX_LEN: usize = 192_000; // 4.0s @ 48 kHz per channel
const MAX_OUTPUT_FRAMES: usize = 256;

const MAT_PORCELAIN: u32 = 0;
const MAT_GLASS: u32 = 1;
const MAT_WOOD: u32 = 2;
const MAT_BRASS: u32 = 3;
const MAT_RAINDROP: u32 = 4;
const MAT_FOLEY: u32 = 5;

const FOLEY_REF_PITCH_HZ: f32 = 261.6256; // C4

#[panic_handler]
fn panic(_info: &PanicInfo) -> ! {
    loop {}
}

// ---------------------------------------------------------------------------
// Zero-dependency f32 math helpers (no libm / no std / no imports)
// ---------------------------------------------------------------------------

#[inline]
fn clamp_f32(x: f32, lo: f32, hi: f32) -> f32 {
    if x < lo {
        lo
    } else if x > hi {
        hi
    } else {
        x
    }
}

#[inline]
fn abs_f32(x: f32) -> f32 {
    f32::from_bits(x.to_bits() & 0x7fff_ffff)
}

#[inline]
fn floor_f32(x: f32) -> f32 {
    let i = x as i32;
    let f = i as f32;
    if f > x {
        f - 1.0
    } else {
        f
    }
}

#[inline]
fn sanitize_f32(x: f32) -> f32 {
    if x.is_finite() && abs_f32(x) >= 1.0e-20 {
        x
    } else {
        0.0
    }
}

/// Minimax-style sine approximation accurate to < ~2e-6 on all inputs.
#[inline]
fn sin_f32(x: f32) -> f32 {
    if !x.is_finite() {
        return 0.0;
    }
    let mut k = x * INV_TAU;
    k -= floor_f32(k + 0.5);
    let mut u = k * TAU; // [-PI, PI]
    if u > PI * 0.5 {
        u = PI - u;
    } else if u < -PI * 0.5 {
        u = -PI - u;
    }
    // u in [-PI/2, PI/2]
    let u2 = u * u;
    u * (1.0
        + u2 * (-0.16666667
            + u2 * (0.008333334 + u2 * (-0.0001984127 + u2 * 0.0000027557319))))
}

#[inline]
fn cos_f32(x: f32) -> f32 {
    sin_f32(x + PI * 0.5)
}

/// Fast exp approximation using base-2 splitting and degree-5 polynomial.
#[inline]
fn exp_f32(x: f32) -> f32 {
    if !x.is_finite() {
        return 0.0;
    }
    let xc = clamp_f32(x, -86.0, 86.0);
    let t = xc * LOG2_E;
    let k = floor_f32(t + 0.5);
    let ki = k as i32;
    if ki <= -126 {
        return 0.0;
    }
    if ki >= 127 {
        return 3.402_823_5e38;
    }
    let f = (t - k) * LN_2; // [-ln2/2, ln2/2]
    let p = 1.0
        + f * (1.0
            + f * (0.5 + f * (0.16666667 + f * (0.041666668 + f * 0.008333334))));
    let pow2 = f32::from_bits(((ki + 127) as u32) << 23);
    p * pow2
}

#[inline]
fn tanh_f32(x: f32) -> f32 {
    if !x.is_finite() {
        return 0.0;
    }
    if x >= 5.0 {
        return 1.0;
    }
    if x <= -5.0 {
        return -1.0;
    }
    let e = exp_f32(2.0 * x);
    (e - 1.0) / (e + 1.0)
}

#[inline]
fn sqrt_f32(x: f32) -> f32 {
    if x <= 0.0 || !x.is_finite() {
        return 0.0;
    }
    let mut y = f32::from_bits(0x5f37_59df - (x.to_bits() >> 1));
    y = y * (1.5 - 0.5 * x * y * y);
    y = y * (1.5 - 0.5 * x * y * y);
    y = y * (1.5 - 0.5 * x * y * y);
    x * y
}

#[inline]
fn fast_pan_gains(pan: f32) -> (f32, f32) {
    let p = clamp_f32(pan, -1.0, 1.0);
    let angle = (p + 1.0) * 0.25 * PI;
    (cos_f32(angle), sin_f32(angle))
}

// ---------------------------------------------------------------------------
// Resonator & Voice Structures
// ---------------------------------------------------------------------------

#[derive(Copy, Clone)]
struct ModalBand {
    re: f32,
    im: f32,
    c: f32,
    s: f32,
    decay: f32,
    gain: f32,
}

impl ModalBand {
    const fn new() -> Self {
        Self {
            re: 0.0,
            im: 0.0,
            c: 0.0,
            s: 0.0,
            decay: 0.0,
            gain: 0.0,
        }
    }

    #[inline]
    fn configure(&mut self, sr: f32, freq_hz: f32, t60_sec: f32, gain: f32) {
        let nyquist_cap = sr * 0.44;
        if freq_hz >= nyquist_cap || freq_hz < 12.0 || gain <= 0.0 {
            self.re = 0.0;
            self.im = 0.0;
            self.c = 1.0;
            self.s = 0.0;
            self.decay = 0.0;
            self.gain = 0.0;
            return;
        }
        // Softly taper upper partials near Nyquist so glass/porcelain never alias harshly.
        let fade_start = sr * 0.34;
        let taper = if freq_hz > fade_start {
            clamp_f32((nyquist_cap - freq_hz) / (nyquist_cap - fade_start), 0.0, 1.0)
        } else {
            1.0
        };
        let w = TAU * freq_hz / sr;
        self.c = cos_f32(w);
        self.s = sin_f32(w);
        // exp(-6.907755 / (t60 * sr)) reaches -60 dB at t60_sec
        let tau = if t60_sec < 0.008 { 0.008 } else { t60_sec };
        self.decay = exp_f32(-6.907_755_4 / (tau * sr));
        self.gain = gain * taper;
    }

    #[inline]
    fn set_freq(&mut self, sr: f32, freq_hz: f32) {
        let f = clamp_f32(freq_hz, 20.0, sr * 0.43);
        let w = TAU * f / sr;
        self.c = cos_f32(w);
        self.s = sin_f32(w);
    }

    #[inline]
    fn tick(&mut self, excite: f32) -> f32 {
        let n_re = self.decay * (self.c * self.re - self.s * self.im) + excite;
        let n_im = self.decay * (self.s * self.re + self.c * self.im);
        self.re = sanitize_f32(n_re);
        self.im = sanitize_f32(n_im);
        self.im * self.gain
    }

    #[inline]
    fn energy(&self) -> f32 {
        (self.re * self.re + self.im * self.im) * self.gain
    }
}

#[derive(Copy, Clone)]
struct Voice {
    active: bool,
    material: u32,
    age: u32,
    samples_elapsed: u32,
    base_pitch: f32,
    velocity: f32,
    gain_l: f32,
    gain_r: f32,
    mode_count: usize,
    modes: [ModalBand; MAX_MODES],
    // Transient / attack shaper
    exciter_env: f32,
    exciter_decay: f32,
    noise_lp: f32,
    noise_lp_coeff: f32,
    bloom_env: f32,
    bloom_rate: f32,
    // Raindrop Minnaert bubble state
    bubble_phase: f32,
    bubble_env: f32,
    bubble_decay: f32,
    bubble_chirp: f32,
    bubble_chirp_tau: f32,
    // Foley playback state
    foley_pos: f32,
    foley_rate: f32,
    // Tracked amplitude for smart voice stealing
    env_est: f32,
}

impl Voice {
    const fn new() -> Self {
        Self {
            active: false,
            material: 0,
            age: 0,
            samples_elapsed: 0,
            base_pitch: 0.0,
            velocity: 0.0,
            gain_l: 0.0,
            gain_r: 0.0,
            mode_count: 0,
            modes: [ModalBand::new(); MAX_MODES],
            exciter_env: 0.0,
            exciter_decay: 0.0,
            noise_lp: 0.0,
            noise_lp_coeff: 0.0,
            bloom_env: 0.0,
            bloom_rate: 0.0,
            bubble_phase: 0.0,
            bubble_env: 0.0,
            bubble_decay: 0.0,
            bubble_chirp: 0.0,
            bubble_chirp_tau: 0.0,
            foley_pos: 0.0,
            foley_rate: 0.0,
            env_est: 0.0,
        }
    }
}

// ---------------------------------------------------------------------------
// Bowing Voice (continuous singing-brass friction exciter)
// ---------------------------------------------------------------------------

struct BowVoice {
    modes: [ModalBand; MAX_MODES],
    pitch_hz: f32,
    target_energy: f32,
    env: f32,
    gain_l: f32,
    gain_r: f32,
    slip_phase: f32,
    noise_lp: f32,
    active: bool,
}

impl BowVoice {
    const fn new() -> Self {
        Self {
            modes: [ModalBand::new(); MAX_MODES],
            pitch_hz: 0.0,
            target_energy: 0.0,
            env: 0.0,
            gain_l: 0.0,
            gain_r: 0.0,
            slip_phase: 0.0,
            noise_lp: 0.0,
            active: false,
        }
    }

    fn init_modes(&mut self, sr: f32, pitch_hz: f32) {
        const RATIOS: [f32; 5] = [1.0, 2.0, 2.76, 4.07, 5.43];
        const DECAYS: [f32; 5] = [2.8, 2.1, 1.5, 1.05, 0.72];
        const GAINS: [f32; 5] = [0.42, 0.28, 0.22, 0.14, 0.09];
        let clamped_p = clamp_f32(pitch_hz, 80.0, 2200.0);
        self.pitch_hz = clamped_p;
        self.gain_l = 0.7071;
        self.gain_r = 0.7071;
        for i in 0..5 {
            self.modes[i].configure(sr, clamped_p * RATIOS[i], DECAYS[i], GAINS[i]);
        }
    }

    fn update_pitch(&mut self, sr: f32, pitch_hz: f32) {
        const RATIOS: [f32; 5] = [1.0, 2.0, 2.76, 4.07, 5.43];
        let clamped_p = clamp_f32(pitch_hz, 80.0, 2200.0);
        self.pitch_hz = self.pitch_hz * 0.96 + clamped_p * 0.04;
        for i in 0..5 {
            self.modes[i].set_freq(sr, self.pitch_hz * RATIOS[i]);
        }
    }
}

// ---------------------------------------------------------------------------
// Stereo Micro-Cassette Tape Loop (4s circular buffer @ 48 kHz)
// ---------------------------------------------------------------------------

struct TapeLoop {
    buf_l: [f32; TAPE_MAX_LEN],
    buf_r: [f32; TAPE_MAX_LEN],
    write_pos: usize,
    cur_delay_l: f32,
    cur_delay_r: f32,
    wow_phase: f32,
    flutter_phase: f32,
    lp_l: f32,
    lp_r: f32,
    dc_in_l: f32,
    dc_out_l: f32,
    dc_in_r: f32,
    dc_out_r: f32,
    wow: f32,
    flutter: f32,
    sat: f32,
    feedback: f32,
    mix: f32,
    speed: f32,
    playing: bool,
    play_fade: f32,
}

impl TapeLoop {
    const fn new() -> Self {
        Self {
            buf_l: [0.0; TAPE_MAX_LEN],
            buf_r: [0.0; TAPE_MAX_LEN],
            write_pos: 0,
            cur_delay_l: 0.0,
            cur_delay_r: 0.0,
            wow_phase: 0.0,
            flutter_phase: 0.0,
            lp_l: 0.0,
            lp_r: 0.0,
            dc_in_l: 0.0,
            dc_out_l: 0.0,
            dc_in_r: 0.0,
            dc_out_r: 0.0,
            wow: 0.0,
            flutter: 0.0,
            sat: 0.0,
            feedback: 0.0,
            mix: 0.0,
            speed: 0.0,
            playing: false,
            play_fade: 0.0,
        }
    }

    fn clear(&mut self, sr: f32) {
        let mut i = 0;
        while i < TAPE_MAX_LEN {
            self.buf_l[i] = 0.0;
            self.buf_r[i] = 0.0;
            i += 1;
        }
        self.write_pos = 0;
        self.cur_delay_l = clamp_f32(sr * 0.48, 64.0, (TAPE_MAX_LEN - 8) as f32);
        self.cur_delay_r = clamp_f32(sr * 0.62, 64.0, (TAPE_MAX_LEN - 8) as f32);
        self.wow_phase = 0.0;
        self.flutter_phase = 0.0;
        self.lp_l = 0.0;
        self.lp_r = 0.0;
        self.dc_in_l = 0.0;
        self.dc_out_l = 0.0;
        self.dc_in_r = 0.0;
        self.dc_out_r = 0.0;
    }

    #[inline]
    fn read_hermite(buf: &[f32; TAPE_MAX_LEN], read_pos: f32) -> f32 {
        let len_f = TAPE_MAX_LEN as f32;
        let mut p = read_pos;
        while p < 0.0 {
            p += len_f;
        }
        while p >= len_f {
            p -= len_f;
        }
        let idx = floor_f32(p) as usize;
        let frac = p - floor_f32(p);
        let i0 = (idx + TAPE_MAX_LEN - 1) % TAPE_MAX_LEN;
        let i1 = idx % TAPE_MAX_LEN;
        let i2 = (idx + 1) % TAPE_MAX_LEN;
        let i3 = (idx + 2) % TAPE_MAX_LEN;

        let y0 = buf[i0];
        let y1 = buf[i1];
        let y2 = buf[i2];
        let y3 = buf[i3];

        let c0 = y1;
        let c1 = 0.5 * (y2 - y0);
        let c2 = y0 - 2.5 * y1 + 2.0 * y2 - 0.5 * y3;
        let c3 = 0.5 * (y3 - y0) + 1.5 * (y1 - y2);
        ((c3 * frac + c2) * frac + c1) * frac + c0
    }

    #[inline]
    fn process(&mut self, sr: f32, dry_l: f32, dry_r: f32) -> (f32, f32) {
        let play_target = if self.playing { 1.0 } else { 0.0 };
        self.play_fade += (play_target - self.play_fade) * 0.004;

        let speed = clamp_f32(self.speed, 0.5, 1.5);
        // Musical micro-cassette loop head spacing (~480 ms L / 620 ms R at 1.0x)
        let target_l = clamp_f32(sr * 0.48 / speed, sr * 0.08, (TAPE_MAX_LEN - 2048) as f32);
        let target_r = clamp_f32(sr * 0.62 / speed, sr * 0.10, (TAPE_MAX_LEN - 2048) as f32);
        self.cur_delay_l += (target_l - self.cur_delay_l) * 0.0005;
        self.cur_delay_r += (target_r - self.cur_delay_r) * 0.0005;

        // Dual LFO: wow (~0.55 Hz) + flutter (~6.4 Hz)
        self.wow_phase += TAU * 0.55 / sr;
        if self.wow_phase >= TAU {
            self.wow_phase -= TAU;
        }
        self.flutter_phase += TAU * 6.4 / sr;
        if self.flutter_phase >= TAU {
            self.flutter_phase -= TAU;
        }

        let wow_depth = self.wow * sr * 0.0055;
        let flutter_depth = self.flutter * sr * 0.0012;

        let mod_l =
            sin_f32(self.wow_phase) * wow_depth + sin_f32(self.flutter_phase) * flutter_depth;
        let mod_r = sin_f32(self.wow_phase + 0.55) * wow_depth
            + sin_f32(self.flutter_phase + 1.8) * flutter_depth;

        let wp_f = self.write_pos as f32;
        let max_d = (TAPE_MAX_LEN - 16) as f32;
        let dl = clamp_f32(self.cur_delay_l + mod_l, 8.0, max_d);
        let dr = clamp_f32(self.cur_delay_r + mod_r, 8.0, max_d);

        let wet_raw_l = Self::read_hermite(&self.buf_l, wp_f - dl);
        let wet_raw_r = Self::read_hermite(&self.buf_r, wp_f - dr);

        // 1-pole tape warmth lowpass (darker as saturation increases)
        let cutoff_hz = 5200.0 - self.sat * 2800.0;
        let lp_alpha = clamp_f32(TAU * cutoff_hz / sr, 0.04, 0.72);
        self.lp_l = sanitize_f32(self.lp_l + (wet_raw_l - self.lp_l) * lp_alpha);
        self.lp_r = sanitize_f32(self.lp_r + (wet_raw_r - self.lp_r) * lp_alpha);

        // DC blocker inside feedback loop
        let hp_l = self.lp_l - self.dc_in_l + 0.995 * self.dc_out_l;
        self.dc_in_l = self.lp_l;
        self.dc_out_l = sanitize_f32(hp_l);

        let hp_r = self.lp_r - self.dc_in_r + 0.995 * self.dc_out_r;
        self.dc_in_r = self.lp_r;
        self.dc_out_r = sanitize_f32(hp_r);

        // Soft magnetic tape saturation with makeup compensation
        let drive = 1.0 + self.sat * 2.8;
        let norm = 1.0 / tanh_f32(drive);
        let sat_l = tanh_f32(self.dc_out_l * drive) * norm;
        let sat_r = tanh_f32(self.dc_out_r * drive) * norm;

        if self.playing {
            let fb = clamp_f32(self.feedback, 0.0, 0.92);
            // Subtle stereo cross-feed gives miniature cassette echo natural width
            let fb_l = sat_l * 0.80 + sat_r * 0.20;
            let fb_r = sat_r * 0.80 + sat_l * 0.20;
            self.buf_l[self.write_pos] = sanitize_f32(tanh_f32((dry_l + fb_l * fb) * 0.92));
            self.buf_r[self.write_pos] = sanitize_f32(tanh_f32((dry_r + fb_r * fb) * 0.92));
            self.write_pos += 1;
            if self.write_pos >= TAPE_MAX_LEN {
                self.write_pos = 0;
            }
        }

        let mix = clamp_f32(self.mix, 0.0, 1.0) * self.play_fade;
        let out_l = dry_l * (1.0 - mix * 0.35) + sat_l * mix;
        let out_r = dry_r * (1.0 - mix * 0.35) + sat_r * mix;
        (out_l, out_r)
    }
}

// ---------------------------------------------------------------------------
// Complete DSP Engine
// ---------------------------------------------------------------------------

struct DspEngine {
    sample_rate: f32,
    rng_state: u32,
    voice_counter: u32,
    voices: [Voice; MAX_VOICES],
    bow: BowVoice,
    tape: TapeLoop,
    foley_buf: [f32; MAX_FOLEY_LEN],
    foley_len: usize,
    out_buf: [f32; MAX_OUTPUT_FRAMES * 2],
    meter_l: f32,
    meter_r: f32,
    active_voices: u32,
    initialized: bool,
}

impl DspEngine {
    const fn new() -> Self {
        Self {
            sample_rate: 0.0,
            rng_state: 0,
            voice_counter: 0,
            voices: [Voice::new(); MAX_VOICES],
            bow: BowVoice::new(),
            tape: TapeLoop::new(),
            foley_buf: [0.0; MAX_FOLEY_LEN],
            foley_len: 0,
            out_buf: [0.0; MAX_OUTPUT_FRAMES * 2],
            meter_l: 0.0,
            meter_r: 0.0,
            active_voices: 0,
            initialized: false,
        }
    }

    #[inline]
    fn next_noise(&mut self) -> f32 {
        let mut x = self.rng_state;
        if x == 0 {
            x = 0x6d2b_79f5;
        }
        x ^= x << 13;
        x ^= x >> 17;
        x ^= x << 5;
        self.rng_state = x;
        // Convert to [-1.0, 1.0]
        ((x >> 8) as f32) * (2.0 / 16_777_215.0) - 1.0
    }

    fn init(&mut self, sr: f32) {
        let valid_sr = clamp_f32(if sr.is_finite() { sr } else { 48_000.0 }, 8_000.0, 96_000.0);
        self.sample_rate = valid_sr;
        self.rng_state = 0x9e37_79b9;
        self.voice_counter = 0;
        let mut i = 0;
        while i < MAX_VOICES {
            self.voices[i] = Voice::new();
            i += 1;
        }
        self.bow = BowVoice::new();
        self.bow.init_modes(valid_sr, 392.0);
        self.tape.clear(valid_sr);
        self.tape.wow = 0.25;
        self.tape.flutter = 0.18;
        self.tape.sat = 0.22;
        self.tape.feedback = 0.42;
        self.tape.mix = 0.32;
        self.tape.speed = 1.0;
        self.tape.playing = true;
        self.tape.play_fade = 1.0;
        self.meter_l = 0.0;
        self.meter_r = 0.0;
        self.active_voices = 0;
        self.initialized = true;
    }

    fn ensure_init(&mut self) {
        if !self.initialized {
            self.init(48_000.0);
        }
    }

    fn allocate_voice(&mut self) -> usize {
        // 1. Prefer inactive slot
        let mut i = 0;
        while i < MAX_VOICES {
            if !self.voices[i].active {
                return i;
            }
            i += 1;
        }
        // 2. Otherwise steal quietest voice (tie-break by oldest)
        let mut best_idx = 0;
        let mut best_score = 1.0e9_f32;
        i = 0;
        while i < MAX_VOICES {
            let v = &self.voices[i];
            let age_bias = (self.voice_counter.wrapping_sub(v.age) as f32) * 0.00001;
            let score = v.env_est - age_bias;
            if score < best_score {
                best_score = score;
                best_idx = i;
            }
            i += 1;
        }
        best_idx
    }

    fn trigger(&mut self, mat: u32, pitch_hz: f32, vel: f32, pan: f32) {
        self.ensure_init();
        let sr = self.sample_rate;
        let pitch = clamp_f32(if pitch_hz.is_finite() { pitch_hz } else { 440.0 }, 40.0, 6000.0);
        let velocity = clamp_f32(if vel.is_finite() { vel } else { 0.7 }, 0.02, 1.0);
        let (gl, gr) = fast_pan_gains(pan);

        let idx = self.allocate_voice();
        self.voice_counter = self.voice_counter.wrapping_add(1);
        let age = self.voice_counter;

        let v = &mut self.voices[idx];
        *v = Voice::new();
        v.active = true;
        v.material = mat;
        v.age = age;
        v.base_pitch = pitch;
        v.velocity = velocity;
        v.gain_l = gl;
        v.gain_r = gr;
        v.env_est = velocity;

        // Slight velocity-sensitive brightness
        let bright = 0.65 + 0.55 * velocity;

        match mat {
            MAT_PORCELAIN => {
                // 4 damped ceramic modal resonators + crisp ceramic impulse
                const RATIOS: [f32; 4] = [1.0, 2.756, 5.404, 8.933];
                const DECAYS: [f32; 4] = [1.15, 0.58, 0.30, 0.14];
                const GAINS: [f32; 4] = [0.54, 0.34, 0.22, 0.14];
                v.mode_count = 4;
                let mut m = 0;
                while m < 4 {
                    let g = GAINS[m] * if m == 0 { 1.0 } else { bright };
                    v.modes[m].configure(sr, pitch * RATIOS[m], DECAYS[m], g);
                    // Pre-excite modal resonators gently with impulse seed
                    v.modes[m].re = velocity * (0.42 - 0.06 * (m as f32));
                    m += 1;
                }
                v.exciter_env = velocity * 0.62;
                v.exciter_decay = exp_f32(-6.907_755_4 / (0.0028 * sr));
                v.noise_lp_coeff = 0.58;
            }
            MAT_GLASS => {
                // 5 shimmering crystal modes + bright delicate ring
                const RATIOS: [f32; 5] = [1.0, 2.32, 4.25, 6.63, 9.18];
                const DECAYS: [f32; 5] = [2.45, 1.55, 0.96, 0.60, 0.36];
                const GAINS: [f32; 5] = [0.46, 0.36, 0.24, 0.17, 0.12];
                v.mode_count = 5;
                let mut m = 0;
                while m < 5 {
                    let g = GAINS[m] * if m == 0 { 1.0 } else { bright };
                    v.modes[m].configure(sr, pitch * RATIOS[m], DECAYS[m], g);
                    v.modes[m].re = velocity * (0.34 - 0.04 * (m as f32));
                    m += 1;
                }
                v.exciter_env = velocity * 0.42;
                v.exciter_decay = exp_f32(-6.907_755_4 / (0.0022 * sr));
                v.noise_lp_coeff = 0.72;
            }
            MAT_WOOD => {
                // 3 warm cedar / marimba modes + rounded mallet knock
                const RATIOS: [f32; 3] = [1.0, 3.98, 9.2];
                const DECAYS: [f32; 3] = [0.44, 0.17, 0.068];
                const GAINS: [f32; 3] = [0.72, 0.32, 0.12];
                v.mode_count = 3;
                let mut m = 0;
                while m < 3 {
                    let g = GAINS[m] * if m == 0 { 1.0 } else { bright * 0.9 };
                    v.modes[m].configure(sr, pitch * RATIOS[m], DECAYS[m], g);
                    v.modes[m].re = velocity * (0.58 - 0.14 * (m as f32));
                    m += 1;
                }
                v.exciter_env = velocity * 0.78;
                v.exciter_decay = exp_f32(-6.907_755_4 / (0.0046 * sr));
                v.noise_lp_coeff = 0.19;
            }
            MAT_BRASS => {
                // 5 warm chime modes + lush metallic bloom
                const RATIOS: [f32; 5] = [1.0, 2.0, 2.76, 4.07, 5.43];
                const DECAYS: [f32; 5] = [3.5, 2.75, 1.95, 1.30, 0.86];
                const GAINS: [f32; 5] = [0.46, 0.30, 0.26, 0.18, 0.13];
                v.mode_count = 5;
                let mut m = 0;
                while m < 5 {
                    let g = GAINS[m] * if m == 0 { 1.0 } else { bright };
                    v.modes[m].configure(sr, pitch * RATIOS[m], DECAYS[m], g);
                    v.modes[m].re = velocity * (0.30 - 0.03 * (m as f32));
                    m += 1;
                }
                v.exciter_env = velocity * 0.45;
                v.exciter_decay = exp_f32(-6.907_755_4 / (0.0055 * sr));
                v.noise_lp_coeff = 0.38;
                v.bloom_env = 0.18;
                v.bloom_rate = 1.0 - exp_f32(-1.0 / (0.008 * sr));
            }
            MAT_RAINDROP => {
                // Minnaert rising-pitch bubble chirp + subtle filtered water splash
                v.mode_count = 0;
                v.bubble_phase = 0.0;
                v.bubble_env = velocity * 0.72;
                v.bubble_decay = exp_f32(-6.907_755_4 / ((0.065 + 0.045 * (1.0 - velocity)) * sr));
                v.bubble_chirp = 0.55 + 0.28 * velocity;
                v.bubble_chirp_tau = 0.022 + 0.015 * (1.0 - velocity);
                v.exciter_env = velocity * 0.28;
                v.exciter_decay = exp_f32(-6.907_755_4 / (0.036 * sr));
                v.noise_lp_coeff = 0.46;
            }
            MAT_FOLEY => {
                if self.foley_len == 0 {
                    v.active = false;
                    v.env_est = 0.0;
                } else {
                    v.foley_pos = 0.0;
                    v.foley_rate = clamp_f32(pitch / FOLEY_REF_PITCH_HZ, 0.35, 3.0);
                    v.env_est = velocity;
                }
            }
            _ => {
                v.active = false;
            }
        }
    }

    fn bow(&mut self, energy: f32, pitch_hz: f32, pan: f32) {
        self.ensure_init();
        let e = clamp_f32(if energy.is_finite() { energy } else { 0.0 }, 0.0, 1.0);
        if e > 0.002 {
            if !self.bow.active {
                self.bow.init_modes(self.sample_rate, pitch_hz);
            } else {
                self.bow.update_pitch(self.sample_rate, pitch_hz);
            }
            self.bow.active = true;
            self.bow.target_energy = if e > self.bow.target_energy {
                e
            } else {
                self.bow.target_energy * 0.8 + e * 0.2
            };
            let (gl, gr) = fast_pan_gains(pan);
            self.bow.gain_l = self.bow.gain_l * 0.85 + gl * 0.15;
            self.bow.gain_r = self.bow.gain_r * 0.85 + gr * 0.15;
        }
    }

    fn set_tape(
        &mut self,
        wow: f32,
        flutter: f32,
        sat: f32,
        fb: f32,
        mix: f32,
        speed: f32,
        playing: u32,
    ) {
        self.ensure_init();
        self.tape.wow = clamp_f32(wow, 0.0, 1.0);
        self.tape.flutter = clamp_f32(flutter, 0.0, 1.0);
        self.tape.sat = clamp_f32(sat, 0.0, 1.0);
        self.tape.feedback = clamp_f32(fb, 0.0, 0.92);
        self.tape.mix = clamp_f32(mix, 0.0, 1.0);
        self.tape.speed = clamp_f32(speed, 0.5, 1.5);
        self.tape.playing = playing != 0;
    }

    fn commit_foley(&mut self, len: u32) {
        let clamped = if (len as usize) > MAX_FOLEY_LEN {
            MAX_FOLEY_LEN
        } else {
            len as usize
        };
        self.foley_len = clamped;
    }

    fn process(&mut self, frames: u32) {
        self.ensure_init();
        let sr = self.sample_rate;
        let count = if (frames as usize) > MAX_OUTPUT_FRAMES {
            MAX_OUTPUT_FRAMES
        } else {
            frames as usize
        };

        let mut sum_sq_l = 0.0_f32;
        let mut sum_sq_r = 0.0_f32;
        let foley_len = self.foley_len;

        let mut i = 0;
        while i < count {
            let mut dry_l = 0.0_f32;
            let mut dry_r = 0.0_f32;
            let white = self.next_noise();

            // 1. Polyphonic modal + raindrop + foley voices
            let mut vi = 0;
            while vi < MAX_VOICES {
                let v = &mut self.voices[vi];
                if !v.active {
                    vi += 1;
                    continue;
                }

                let mut sample = 0.0_f32;

                match v.material {
                    MAT_PORCELAIN | MAT_GLASS | MAT_WOOD | MAT_BRASS => {
                        // Filtered impulse exciter burst
                        let mut exc = 0.0_f32;
                        if v.exciter_env > 0.0005 {
                            v.noise_lp += (white - v.noise_lp) * v.noise_lp_coeff;
                            let shaped_noise = if v.material == MAT_WOOD {
                                v.noise_lp
                            } else {
                                white - v.noise_lp * 0.65
                            };
                            exc = shaped_noise * v.exciter_env * 0.14;
                            v.exciter_env *= v.exciter_decay;
                        }

                        if v.material == MAT_BRASS {
                            v.bloom_env += (1.0 - v.bloom_env) * v.bloom_rate;
                        }

                        let mut mode_sum = 0.0_f32;
                        let mut energy_sum = 0.0_f32;
                        let mc = v.mode_count;
                        let mut m = 0;
                        while m < mc {
                            let ms = v.modes[m].tick(exc);
                            mode_sum += ms;
                            energy_sum += v.modes[m].energy();
                            m += 1;
                        }
                        if v.material == MAT_WOOD {
                            // Soft warm body click adds tactile cedar attack
                            sample = (mode_sum + exc * 1.45) * 0.68;
                        } else if v.material == MAT_BRASS {
                            sample = (mode_sum * v.bloom_env + exc * 0.45) * 0.56;
                        } else {
                            sample = (mode_sum + exc * 0.72) * 0.58;
                        }

                        v.env_est = v.env_est * 0.995 + abs_f32(sample) * 0.005;
                        v.samples_elapsed = v.samples_elapsed.wrapping_add(1);
                        if v.samples_elapsed > 256
                            && energy_sum < 1.0e-7
                            && v.exciter_env < 0.0005
                        {
                            v.active = false;
                            v.env_est = 0.0;
                        }
                    }
                    MAT_RAINDROP => {
                        let t = (v.samples_elapsed as f32) / sr;
                        let freq = v.base_pitch
                            * (1.0 + v.bubble_chirp * (1.0 - exp_f32(-t / v.bubble_chirp_tau)));
                        let clamped_f = clamp_f32(freq, 80.0, sr * 0.42);
                        v.bubble_phase += TAU * clamped_f / sr;
                        if v.bubble_phase >= TAU {
                            v.bubble_phase -= TAU;
                        }
                        // Soft bubble onset ramp (~1.2 ms)
                        let onset = if t < 0.0012 { t / 0.0012 } else { 1.0 };
                        let bubble = (sin_f32(v.bubble_phase)
                            + 0.16 * sin_f32(v.bubble_phase * 2.02))
                            * v.bubble_env
                            * onset;
                        v.bubble_env *= v.bubble_decay;

                        let mut splash = 0.0_f32;
                        if v.exciter_env > 0.0005 {
                            v.noise_lp += (white - v.noise_lp) * v.noise_lp_coeff;
                            splash = (white - v.noise_lp) * v.exciter_env * 0.16;
                            v.exciter_env *= v.exciter_decay;
                        }

                        sample = (bubble + splash) * 0.65;
                        v.env_est = v.bubble_env + v.exciter_env;
                        v.samples_elapsed = v.samples_elapsed.wrapping_add(1);
                        if v.bubble_env < 0.0004 && v.exciter_env < 0.0005 {
                            v.active = false;
                            v.env_est = 0.0;
                        }
                    }
                    MAT_FOLEY => {
                        if foley_len == 0 || v.foley_pos >= (foley_len - 1) as f32 {
                            v.active = false;
                            v.env_est = 0.0;
                        } else {
                            let p = v.foley_pos;
                            let i0 = p as usize;
                            let frac = p - (i0 as f32);
                            let s0 = self.foley_buf[i0];
                            let s1 = self.foley_buf[i0 + 1];
                            let raw = s0 + (s1 - s0) * frac;

                            // Smooth Hann window taper (short-edge Hann for long foley so attacks survive,
                            // symmetric Hann on very short buffers).
                            let len_f = foley_len as f32;
                            let fade_in = clamp_f32(len_f * 0.08, 4.0, sr * 0.02);
                            let fade_out = clamp_f32(len_f * 0.15, 8.0, sr * 0.06);
                            let mut win = 1.0_f32;
                            if p < fade_in {
                                win = 0.5 * (1.0 - cos_f32(PI * p / fade_in));
                            } else if p > len_f - fade_out {
                                let rem = clamp_f32((len_f - p) / fade_out, 0.0, 1.0);
                                win = 0.5 * (1.0 - cos_f32(PI * rem));
                            }

                            sample = raw * win * v.velocity * 0.9;
                            v.env_est = v.env_est * 0.995 + abs_f32(sample) * 0.005;
                            v.foley_pos += v.foley_rate;
                        }
                    }
                    _ => {
                        v.active = false;
                    }
                }

                dry_l += sample * v.gain_l;
                dry_r += sample * v.gain_r;
                vi += 1;
            }

            // 2. Friction singing-brass bowed exciter
            if self.bow.active {
                self.bow.env += (self.bow.target_energy - self.bow.env) * 0.0018;
                // Automatically release target gently when pointer drag stops
                self.bow.target_energy *= 0.99975;

                self.bow.slip_phase += TAU * self.bow.pitch_hz / sr;
                if self.bow.slip_phase >= TAU {
                    self.bow.slip_phase -= TAU;
                }
                self.bow.noise_lp += (white - self.bow.noise_lp) * 0.28;
                // Stick-slip bow harmonic drive mixed with subtle rosin friction noise
                let bow_drive = (sin_f32(self.bow.slip_phase)
                    + 0.32 * sin_f32(self.bow.slip_phase * 2.76)
                    + 0.26 * self.bow.noise_lp)
                    * self.bow.env
                    * 0.0095;

                let mut b_sum = 0.0_f32;
                let mut b_energy = 0.0_f32;
                let mut m = 0;
                while m < 5 {
                    b_sum += self.bow.modes[m].tick(bow_drive);
                    b_energy += self.bow.modes[m].energy();
                    m += 1;
                }
                let bow_sig = tanh_f32(b_sum * 0.85) * 0.58;
                dry_l += bow_sig * self.bow.gain_l;
                dry_r += bow_sig * self.bow.gain_r;

                if self.bow.env < 0.002 && self.bow.target_energy < 0.002 && b_energy < 1.0e-7 {
                    self.bow.active = false;
                    self.bow.env = 0.0;
                    self.bow.target_energy = 0.0;
                }
            }

            // 3. Soft stereo tape loop processor
            let (wet_l, wet_r) = self.tape.process(sr, dry_l * 0.72, dry_r * 0.72);

            // Gentle master soft clip keeps multi-voice chimes airy without harsh digital clipping
            let out_l = sanitize_f32(tanh_f32(wet_l * 1.12));
            let out_r = sanitize_f32(tanh_f32(wet_r * 1.12));

            self.out_buf[i * 2] = out_l;
            self.out_buf[i * 2 + 1] = out_r;
            sum_sq_l += out_l * out_l;
            sum_sq_r += out_r * out_r;
            i += 1;
        }

        if count > 0 {
            let inv = 1.0 / (count as f32);
            let rms_l = sqrt_f32(sum_sq_l * inv);
            let rms_r = sqrt_f32(sum_sq_r * inv);
            self.meter_l = self.meter_l * 0.45 + rms_l * 0.55;
            self.meter_r = self.meter_r * 0.45 + rms_r * 0.55;
        }

        let mut active = 0_u32;
        let mut vi = 0;
        while vi < MAX_VOICES {
            if self.voices[vi].active {
                active += 1;
            }
            vi += 1;
        }
        if self.bow.active && self.bow.env > 0.01 {
            active += 1;
        }
        self.active_voices = active;
    }
}

// ---------------------------------------------------------------------------
// Rust 1.100-safe static wrapper (no direct references to `static mut`)
// ---------------------------------------------------------------------------

struct GlobalDsp(UnsafeCell<DspEngine>);
unsafe impl Sync for GlobalDsp {}

static DSP: GlobalDsp = GlobalDsp(UnsafeCell::new(DspEngine::new()));

#[inline]
unsafe fn get_engine() -> &'static mut DspEngine {
    &mut *DSP.0.get()
}

// ---------------------------------------------------------------------------
// Exported C-ABI WebAssembly interface
// ---------------------------------------------------------------------------

#[no_mangle]
pub extern "C" fn dsp_init(sr: f32) {
    unsafe { get_engine().init(sr) };
}

#[no_mangle]
pub extern "C" fn dsp_trigger(mat: u32, pitch: f32, vel: f32, pan: f32) {
    unsafe { get_engine().trigger(mat, pitch, vel, pan) };
}

#[no_mangle]
pub extern "C" fn dsp_bow(energy: f32, pitch: f32, pan: f32) {
    unsafe { get_engine().bow(energy, pitch, pan) };
}

#[no_mangle]
pub extern "C" fn dsp_set_tape(
    wow: f32,
    flutter: f32,
    sat: f32,
    fb: f32,
    mix: f32,
    speed: f32,
    playing: u32,
) {
    unsafe { get_engine().set_tape(wow, flutter, sat, fb, mix, speed, playing) };
}

#[no_mangle]
pub extern "C" fn dsp_get_foley_ptr() -> *mut f32 {
    unsafe { get_engine().foley_buf.as_mut_ptr() }
}

#[no_mangle]
pub extern "C" fn dsp_commit_foley(len: u32) {
    unsafe { get_engine().commit_foley(len) };
}

#[no_mangle]
pub extern "C" fn dsp_get_output_ptr() -> *const f32 {
    unsafe { get_engine().out_buf.as_ptr() }
}

#[no_mangle]
pub extern "C" fn dsp_process(frames: u32) {
    unsafe { get_engine().process(frames) };
}

#[no_mangle]
pub extern "C" fn dsp_get_meter_l() -> f32 {
    unsafe { get_engine().meter_l }
}

#[no_mangle]
pub extern "C" fn dsp_get_meter_r() -> f32 {
    unsafe { get_engine().meter_r }
}

#[no_mangle]
pub extern "C" fn dsp_get_active_voices() -> u32 {
    unsafe { get_engine().active_voices }
}
