/**
 * The generated band: every instrument is a few lines of synthesis that add
 * one note into a mono buffer. No samples. Pitched instruments are
 * additive (piano, upright bass, vibraphone, celesta bell) or a filtered
 * oscillator with formants, vibrato and breath (the winds, accordion,
 * violin and string section); drums are shaped noise and metal.
 *
 * They are meant to be heard through the tape and radio chain
 * (`Renderer.ts`), which hides what a plain synth would give away.
 */

import { Biquad, midiToHz, OnePole, Pulse, type Rand, Saw, sine } from "./Dsp";

export type InstrumentId =
  | "piano"
  | "bass"
  | "vibes"
  | "bell"
  | "trumpet"
  | "clarinet"
  | "sax"
  | "accordion"
  | "violin"
  | "strings"
  | "ride"
  | "hat"
  | "brush"
  | "sweep"
  | "kick"
  | "rim";

export interface NoteIn {
  /** MIDI note (ignored by the drums). */
  pitch: number;
  /** How long the note is held, seconds. */
  seconds: number;
  /** 0..1 */
  vel: number;
}

/** Adds one note into `out` from sample `at`. */
export function renderNote(id: InstrumentId, out: Float32Array, at: number, n: NoteIn, rate: number, r: Rand): void {
  switch (id) {
    case "piano":
      piano(out, at, n, rate, r);
      return;
    case "bass":
      bass(out, at, n, rate, r);
      return;
    case "vibes":
      mallet(out, at, n, rate, VIBES);
      return;
    case "bell":
      mallet(out, at, n, rate, BELL);
      return;
    case "ride":
      ride(out, at, n, rate, r);
      return;
    case "hat":
      noiseHit(out, at, n, rate, r, 7000, 0.6, 0.03, 0.003, 0.35, true);
      return;
    case "brush":
      noiseHit(out, at, n, rate, r, 3200, 0.7, 0.07, 0.004, 0.3, false);
      return;
    case "rim":
      noiseHit(out, at, n, rate, r, 1900, 4, 0.025, 0.0005, 0.5, false);
      return;
    case "sweep":
      sweep(out, at, n, rate, r);
      return;
    case "kick":
      kick(out, at, n, rate);
      return;
    default:
      wind(out, at, n, rate, r, WINDS[id]);
  }
}

function span(out: Float32Array, at: number, seconds: number, rate: number): number {
  return Math.max(0, Math.min(out.length - at, Math.ceil(seconds * rate)));
}

function piano(out: Float32Array, at: number, n: NoteIn, rate: number, r: Rand): void {
  const f0 = midiToHz(n.pitch);
  const v = n.vel;
  // Low strings ring longer
  const slow = Math.min(6, Math.max(0.7, 3.2 * Math.sqrt(220 / f0)));
  const fast = slow * 0.18;
  const release = 0.08;
  const length = span(out, at, Math.min(n.seconds + release * 6, slow * 2.5), rate);
  const top = Math.min(rate * 0.45, 5200);
  const b = 0.00012 * Math.max(1, f0 / 260);
  const freqs: number[] = [];
  const amps: number[] = [];
  const decays: number[] = [];
  const decaysFast: number[] = [];
  for (let k = 1; k <= 10; k++) {
    const f = k * f0 * Math.sqrt(1 + b * k * k);
    if (f > top) break;
    freqs.push(f / rate);
    // Harder strikes are brighter
    amps.push(v * k ** -(1.6 - 0.6 * v) * (k === 1 ? 1 : 0.9));
    const s = slow / (1 + 0.45 * (k - 1));
    decays.push(Math.exp(-1 / (s * rate)));
    decaysFast.push(Math.exp(-1 / ((fast / (1 + 0.3 * (k - 1))) * rate)));
  }
  const count = freqs.length;
  const phase = new Float64Array(count * 2);
  for (let i = 0; i < phase.length; i++) phase[i] = r();
  const env = new Float64Array(count).fill(1);
  const envFast = new Float64Array(count).fill(1);
  const detune = 1.0006 + 0.0004 * r();
  const held = Math.floor(n.seconds * rate);
  const rel = Math.exp(-1 / (release * rate));
  const attack = 0.002 * rate;
  const hammer = Biquad.lowpass(rate, 1800 + 2500 * v);
  let damper = 1;
  for (let i = 0; i < length; i++) {
    let s = 0;
    for (let k = 0; k < count; k++) {
      const e = amps[k] * (0.45 * env[k] + 0.55 * envFast[k]);
      env[k] *= decays[k];
      envFast[k] *= decaysFast[k];
      const p = k * 2;
      s += e * (sine(phase[p]) + sine(phase[p + 1]));
      phase[p] += freqs[k];
      phase[p + 1] += freqs[k] * detune;
    }
    if (i < 0.012 * rate) s += hammer.process((r() * 2 - 1) * v * 0.6 * (1 - i / (0.012 * rate)));
    if (i > held) damper *= rel;
    const a = i < attack ? i / attack : 1;
    out[at + i] += s * 0.09 * a * damper;
  }
}

function bass(out: Float32Array, at: number, n: NoteIn, rate: number, r: Rand): void {
  const f0 = midiToHz(n.pitch);
  const v = n.vel;
  const amps = [1, 0.75, 0.4, 0.25, 0.14, 0.08, 0.05];
  const release = 0.05;
  const length = span(out, at, n.seconds + release * 6, rate);
  const held = Math.floor(n.seconds * rate);
  const rel = Math.exp(-1 / (release * rate));
  const phases = amps.map(() => r());
  const decays = amps.map((_, k) => Math.exp(-1 / ((1.1 / (1 + 0.7 * k)) * rate)));
  const env = amps.map(() => 1);
  const thump = Biquad.lowpass(rate, 380);
  const attack = 0.004 * rate;
  let damper = 1;
  for (let i = 0; i < length; i++) {
    const t = i / rate;
    // A plucked string starts a little sharp
    const bend = 1 + 0.012 * Math.exp(-t / 0.025);
    let s = 0;
    for (let k = 0; k < amps.length; k++) {
      const f = f0 * (k + 1) * bend;
      if (f > rate * 0.45) break;
      s += amps[k] * env[k] * sine(phases[k]);
      env[k] *= decays[k];
      phases[k] += f / rate;
    }
    if (i < 0.03 * rate) s += thump.process((r() * 2 - 1) * 1.2 * (1 - i / (0.03 * rate)));
    if (i > held) damper *= rel;
    const a = i < attack ? i / attack : 1;
    out[at + i] += s * 0.13 * v * a * damper;
  }
}

interface MalletPatch {
  ratios: number[];
  amps: number[];
  /** Seconds, at middle C; higher notes die sooner. */
  decays: number[];
  /** Motor tremolo depth 0..1 and rate. */
  tremolo: number;
  tremoloHz: number;
  gain: number;
}

const VIBES: MalletPatch = {
  ratios: [1, 3.98, 9.9],
  amps: [1, 0.25, 0.05],
  decays: [3.2, 0.7, 0.2],
  tremolo: 0.35,
  tremoloHz: 5.3,
  gain: 0.16,
};

const BELL: MalletPatch = {
  ratios: [1, 2.76, 5.4, 8.93],
  amps: [1, 0.45, 0.18, 0.06],
  decays: [2.6, 1.0, 0.35, 0.15],
  tremolo: 0,
  tremoloHz: 0,
  gain: 0.12,
};

function mallet(out: Float32Array, at: number, n: NoteIn, rate: number, p: MalletPatch): void {
  const f0 = midiToHz(n.pitch);
  const scale = Math.min(1.6, Math.max(0.4, Math.sqrt(262 / f0)));
  const length = span(out, at, Math.min(n.seconds + 0.6, p.decays[0] * scale * 3), rate);
  const held = Math.floor(n.seconds * rate);
  const rel = Math.exp(-1 / (0.15 * rate));
  const decays = p.decays.map((d) => Math.exp(-1 / (d * scale * rate)));
  const env = p.amps.slice();
  const phases = p.ratios.map(() => 0);
  const attack = 0.0015 * rate;
  let damper = 1;
  for (let i = 0; i < length; i++) {
    let s = 0;
    for (let k = 0; k < p.ratios.length; k++) {
      const f = f0 * p.ratios[k];
      if (f > rate * 0.45) continue;
      s += env[k] * sine(phases[k]);
      env[k] *= decays[k];
      phases[k] += f / rate;
    }
    // The motor turns all the time, so the tremolo follows the song's clock
    const trem = p.tremolo > 0 ? 1 - p.tremolo * (0.5 + 0.5 * sine(((at + i) / rate) * p.tremoloHz)) : 1;
    if (i > held) damper *= rel;
    const a = i < attack ? i / attack : 1;
    out[at + i] += s * p.gain * n.vel * trem * a * damper;
  }
}

interface WindPatch {
  /** Sawtooth voices (each detuned), and pulse voices. */
  saws: number;
  pulses: number;
  pulseWidth: number;
  detuneCents: number;
  /** Formant band-passes [hz, q, gain], plus the plain low-passed tone. */
  formants: [number, number, number][];
  dry: number;
  lowpass: number;
  attack: number;
  release: number;
  vibratoHz: number;
  vibratoCents: number;
  vibratoDelay: number;
  /** The note starts this many cents flat and slides up. */
  scoopCents: number;
  scoopSeconds: number;
  breath: number;
  gain: number;
}

const WINDS: Record<string, WindPatch> = {
  // A trumpet in a Harmon mute: buzzy and nasal
  trumpet: {
    saws: 1,
    pulses: 0,
    pulseWidth: 0.5,
    detuneCents: 0,
    formants: [
      [1450, 3, 1.4],
      [2400, 4, 0.6],
    ],
    dry: 0.12,
    lowpass: 4200,
    attack: 0.022,
    release: 0.06,
    vibratoHz: 5.6,
    vibratoCents: 11,
    vibratoDelay: 0.28,
    scoopCents: -45,
    scoopSeconds: 0.07,
    breath: 0.025,
    gain: 0.3,
  },
  clarinet: {
    saws: 0,
    pulses: 1,
    pulseWidth: 0.5,
    detuneCents: 0,
    formants: [
      [1150, 1.6, 0.8],
      [2600, 4, 0.25],
    ],
    dry: 0.7,
    lowpass: 2300,
    attack: 0.04,
    release: 0.08,
    vibratoHz: 5.2,
    vibratoCents: 9,
    vibratoDelay: 0.3,
    scoopCents: -20,
    scoopSeconds: 0.05,
    breath: 0.04,
    gain: 0.3,
  },
  sax: {
    saws: 1,
    pulses: 1,
    pulseWidth: 0.42,
    detuneCents: 3,
    formants: [
      [560, 2, 1],
      [1500, 3, 0.55],
      [2650, 4, 0.2],
    ],
    dry: 0.3,
    lowpass: 3000,
    attack: 0.035,
    release: 0.09,
    vibratoHz: 5.0,
    vibratoCents: 16,
    vibratoDelay: 0.22,
    scoopCents: -40,
    scoopSeconds: 0.08,
    breath: 0.07,
    gain: 0.26,
  },
  // Two reeds a little apart (the musette's beating) and a third in tune
  accordion: {
    saws: 0,
    pulses: 3,
    pulseWidth: 0.36,
    detuneCents: 12,
    formants: [
      [950, 1.8, 0.8],
      [2100, 3, 0.45],
    ],
    dry: 0.45,
    lowpass: 3400,
    attack: 0.03,
    release: 0.07,
    vibratoHz: 0,
    vibratoCents: 0,
    vibratoDelay: 0,
    scoopCents: 0,
    scoopSeconds: 0.01,
    breath: 0.012,
    gain: 0.16,
  },
  violin: {
    saws: 2,
    pulses: 0,
    pulseWidth: 0.5,
    detuneCents: 5,
    formants: [
      [480, 2, 0.7],
      [1100, 2.5, 0.6],
      [2800, 3, 0.45],
    ],
    dry: 0.25,
    lowpass: 4500,
    attack: 0.09,
    release: 0.16,
    vibratoHz: 5.8,
    vibratoCents: 18,
    vibratoDelay: 0.12,
    scoopCents: -25,
    scoopSeconds: 0.08,
    breath: 0.015,
    gain: 0.22,
  },
  strings: {
    saws: 3,
    pulses: 0,
    pulseWidth: 0.5,
    detuneCents: 9,
    formants: [
      [500, 1.5, 0.6],
      [1250, 2, 0.4],
    ],
    dry: 0.55,
    lowpass: 2600,
    attack: 0.8,
    release: 1.0,
    vibratoHz: 5.2,
    vibratoCents: 7,
    vibratoDelay: 0.4,
    scoopCents: 0,
    scoopSeconds: 0.01,
    breath: 0,
    gain: 0.12,
  },
};

function wind(out: Float32Array, at: number, n: NoteIn, rate: number, r: Rand, p: WindPatch): void {
  const f0 = midiToHz(n.pitch);
  const v = n.vel;
  const length = span(out, at, n.seconds + p.release * 5, rate);
  const held = Math.floor(n.seconds * rate);
  const saws = Array.from({ length: p.saws }, () => new Saw(r()));
  const pulses = Array.from({ length: p.pulses }, () => new Pulse(r()));
  const voices = p.saws + p.pulses;
  const spread = (k: number) => (voices > 1 ? (k / (voices - 1) - 0.5) * 2 * p.detuneCents : 0);
  const tone = Biquad.lowpass(rate, p.lowpass * (0.65 + 0.45 * v));
  const bands = p.formants.map(([hz, q]) => Biquad.bandpass(rate, hz, q));
  const breath = Biquad.bandpass(rate, p.formants[0]?.[0] ?? 1000, 1.2);
  const smooth = new OnePole(rate, 30);
  const vibPhase = r();
  const rel = Math.exp(-1 / (p.release * rate));
  let release = 1;
  for (let i = 0; i < length; i++) {
    const t = i / rate;
    const vibOn = p.vibratoCents > 0 ? Math.min(1, Math.max(0, (t - p.vibratoDelay) / 0.25)) : 0;
    const cents =
      p.vibratoCents * vibOn * sine(vibPhase + t * p.vibratoHz) + p.scoopCents * Math.exp(-t / p.scoopSeconds);
    const f = f0 * 2 ** (cents / 1200);
    let x = 0;
    let k = 0;
    for (const s of saws) x += s.next(f * 2 ** (spread(k++) / 1200), rate);
    for (const s of pulses) x += s.next(f * 2 ** (spread(k++) / 1200), rate, p.pulseWidth);
    x /= voices;
    const low = tone.process(x);
    let y = p.dry * low;
    for (let b = 0; b < bands.length; b++) y += p.formants[b][2] * bands[b].process(low);
    // Swell in, settle a little, die away after the note
    const attack = 1 - Math.exp(-t / (p.attack / 3));
    if (i > held) release *= rel;
    const env = smooth.process(attack * (0.88 + 0.12 * Math.exp(-t / 0.3)) * release);
    y += p.breath * breath.process(r() * 2 - 1) * env * 4;
    out[at + i] += y * env * p.gain * 1.4 * (0.55 + 0.45 * v);
  }
}

function ride(out: Float32Array, at: number, n: NoteIn, rate: number, r: Rand): void {
  const length = span(out, at, 1.1, rate);
  const hp = Biquad.highpass(rate, 4200, 0.8);
  const metal = [3070, 4290, 5210, 6830].map((f) => (f * (0.98 + 0.04 * r())) / rate);
  const phases = metal.map(() => r());
  const wash = Math.exp(-1 / (0.55 * rate));
  const ping = Math.exp(-1 / (0.22 * rate));
  let ew = 1;
  let ep = 1;
  for (let i = 0; i < length; i++) {
    let m = 0;
    for (let k = 0; k < metal.length; k++) {
      m += sine(phases[k]) > 0 ? 1 : -1;
      phases[k] += metal[k];
    }
    const noise = hp.process((r() * 2 - 1) * 0.7 + m * 0.18);
    const pingTone = sine(phases[0] * 0.98) * 0.35;
    const a = i < 0.001 * rate ? i / (0.001 * rate) : 1;
    out[at + i] += (noise * ew + pingTone * ep) * 0.13 * n.vel * a;
    ew *= wash;
    ep *= ping;
  }
}

function noiseHit(
  out: Float32Array,
  at: number,
  n: NoteIn,
  rate: number,
  r: Rand,
  hz: number,
  q: number,
  decay: number,
  attackSeconds: number,
  gain: number,
  high: boolean,
): void {
  const length = span(out, at, decay * 6, rate);
  const band = Biquad.bandpass(rate, hz, q);
  const hp = high ? Biquad.highpass(rate, hz * 0.7) : null;
  const d = Math.exp(-1 / (decay * rate));
  const attack = Math.max(1, attackSeconds * rate);
  let e = 1;
  for (let i = 0; i < length; i++) {
    let x = band.process(r() * 2 - 1);
    if (hp) x = hp.process(x);
    const a = i < attack ? i / attack : 1;
    out[at + i] += x * e * a * gain * n.vel;
    if (i >= attack) e *= d;
  }
}

/** A brush swept round the snare head for the note's length. */
function sweep(out: Float32Array, at: number, n: NoteIn, rate: number, r: Rand): void {
  const length = span(out, at, n.seconds, rate);
  const band = Biquad.bandpass(rate, 2600, 0.6);
  const lp = Biquad.lowpass(rate, 5000);
  for (let i = 0; i < length; i++) {
    const t = i / Math.max(1, length);
    const env = Math.sin(Math.PI * t) ** 1.5;
    out[at + i] += lp.process(band.process(r() * 2 - 1)) * env * 0.12 * n.vel;
  }
}

function kick(out: Float32Array, at: number, n: NoteIn, rate: number): void {
  const length = span(out, at, 0.5, rate);
  let phase = 0;
  for (let i = 0; i < length; i++) {
    const t = i / rate;
    const f = 48 + 45 * Math.exp(-t / 0.03);
    const e = Math.exp(-t / 0.13);
    out[at + i] += sine(phase) * e * 0.4 * n.vel;
    phase += f / rate;
  }
}
