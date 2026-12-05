/**
 * Small sample-level building blocks for the generated music: a seeded
 * random source, a sine table, band-limited oscillators, biquad filters,
 * a stereo room reverb and a slowly wandering value. Pure TypeScript with
 * no Web Audio, so the same code renders in the browser and in Node (the
 * same seed gives the same song everywhere).
 */

export const TAU = Math.PI * 2;

/** A seeded random source (mulberry32), 0 <= r() < 1. */
export type Rand = () => number;

export function makeRand(seed: number): Rand {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A whole number from text, for seeds named by a word. */
export function hashText(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** One of the items, by weight (a weight per item, default all 1). */
export function pick<T>(r: Rand, items: readonly T[], weights?: readonly number[]): T {
  if (!weights) return items[Math.floor(r() * items.length) % items.length];
  let total = 0;
  for (const w of weights) total += w;
  let x = r() * total;
  for (let i = 0; i < items.length; i++) {
    x -= weights[i];
    if (x < 0) return items[i];
  }
  return items[items.length - 1];
}

/** True with the given chance. */
export function chance(r: Rand, p: number): boolean {
  return r() < p;
}

/** A number between a and b. */
export function between(r: Rand, a: number, b: number): number {
  return a + (b - a) * r();
}

export function midiToHz(midi: number): number {
  return 440 * 2 ** ((midi - 69) / 12);
}

const SINE_BITS = 12;
const SINE_SIZE = 1 << SINE_BITS;
const SINE = new Float32Array(SINE_SIZE + 1);
for (let i = 0; i <= SINE_SIZE; i++) SINE[i] = Math.sin((i / SINE_SIZE) * TAU);

/** sin(2 pi phase) from a table, for phase in cycles (any real number). */
export function sine(phase: number): number {
  const p = (phase - Math.floor(phase)) * SINE_SIZE;
  const i = p | 0;
  const f = p - i;
  return SINE[i] + (SINE[i + 1] - SINE[i]) * f;
}

/** The PolyBLEP correction that takes the alias out of a hard edge. */
function blep(t: number, dt: number): number {
  if (t < dt) {
    const x = t / dt;
    return x + x - x * x - 1;
  }
  if (t > 1 - dt) {
    const x = (t - 1) / dt;
    return x * x + x + x + 1;
  }
  return 0;
}

/** A band-limited sawtooth (falling), -1..1. Call `next(hz, rate)` per sample. */
export class Saw {
  phase: number;
  constructor(phase = 0) {
    this.phase = phase;
  }
  next(hz: number, rate: number): number {
    const dt = hz / rate;
    const t = this.phase;
    this.phase += dt;
    if (this.phase >= 1) this.phase -= 1;
    return 2 * t - 1 - blep(t, dt);
  }
}

/** A band-limited pulse, -1..1, `width` 0.5 is a square. */
export class Pulse {
  phase: number;
  constructor(phase = 0) {
    this.phase = phase;
  }
  next(hz: number, rate: number, width = 0.5): number {
    const dt = hz / rate;
    const t = this.phase;
    this.phase += dt;
    if (this.phase >= 1) this.phase -= 1;
    let v = t < width ? 1 : -1;
    v += blep(t, dt);
    let t2 = t - width;
    if (t2 < 0) t2 += 1;
    v -= blep(t2, dt);
    return v;
  }
}

/** A biquad filter (RBJ cookbook), transposed direct form II. */
export class Biquad {
  private b0 = 1;
  private b1 = 0;
  private b2 = 0;
  private a1 = 0;
  private a2 = 0;
  private z1 = 0;
  private z2 = 0;

  static lowpass(rate: number, hz: number, q = Math.SQRT1_2): Biquad {
    return new Biquad().set("lowpass", rate, hz, q);
  }
  static highpass(rate: number, hz: number, q = Math.SQRT1_2): Biquad {
    return new Biquad().set("highpass", rate, hz, q);
  }
  static bandpass(rate: number, hz: number, q = 1): Biquad {
    return new Biquad().set("bandpass", rate, hz, q);
  }
  static peak(rate: number, hz: number, q: number, db: number): Biquad {
    return new Biquad().set("peak", rate, hz, q, db);
  }

  set(kind: "lowpass" | "highpass" | "bandpass" | "peak", rate: number, hz: number, q: number, db = 0): this {
    const f = Math.min(hz, rate * 0.45);
    const w = (TAU * f) / rate;
    const cos = Math.cos(w);
    const alpha = Math.sin(w) / (2 * q);
    let b0: number;
    let b1: number;
    let b2: number;
    let a0: number;
    let a1: number;
    let a2: number;
    if (kind === "lowpass") {
      b0 = (1 - cos) / 2;
      b1 = 1 - cos;
      b2 = b0;
      a0 = 1 + alpha;
      a1 = -2 * cos;
      a2 = 1 - alpha;
    } else if (kind === "highpass") {
      b0 = (1 + cos) / 2;
      b1 = -(1 + cos);
      b2 = b0;
      a0 = 1 + alpha;
      a1 = -2 * cos;
      a2 = 1 - alpha;
    } else if (kind === "bandpass") {
      // Peak gain 1 at the centre
      b0 = alpha;
      b1 = 0;
      b2 = -alpha;
      a0 = 1 + alpha;
      a1 = -2 * cos;
      a2 = 1 - alpha;
    } else {
      const A = 10 ** (db / 40);
      b0 = 1 + alpha * A;
      b1 = -2 * cos;
      b2 = 1 - alpha * A;
      a0 = 1 + alpha / A;
      a1 = -2 * cos;
      a2 = 1 - alpha / A;
    }
    this.b0 = b0 / a0;
    this.b1 = b1 / a0;
    this.b2 = b2 / a0;
    this.a1 = a1 / a0;
    this.a2 = a2 / a0;
    return this;
  }

  process(x: number): number {
    const y = this.b0 * x + this.z1;
    this.z1 = this.b1 * x - this.a1 * y + this.z2;
    this.z2 = this.b2 * x - this.a2 * y;
    return y;
  }
}

/** A one-pole low-pass, cheap smoothing. */
export class OnePole {
  private y = 0;
  private readonly k: number;
  constructor(rate: number, hz: number) {
    this.k = 1 - Math.exp((-TAU * hz) / rate);
  }
  process(x: number): number {
    this.y += this.k * (x - this.y);
    return this.y;
  }
}

/** A value that wanders smoothly between -1 and 1 (random targets, eased). */
export class Wander {
  private from = 0;
  private to = 0;
  private t = 1;
  private readonly step: number;
  constructor(
    private readonly r: Rand,
    rate: number,
    hz: number,
  ) {
    this.step = hz / rate;
  }
  next(): number {
    this.t += this.step;
    if (this.t >= 1) {
      this.t -= 1;
      this.from = this.to;
      this.to = this.r() * 2 - 1;
    }
    const e = this.t * this.t * (3 - 2 * this.t);
    return this.from + (this.to - this.from) * e;
  }
}

class Comb {
  private readonly buffer: Float32Array;
  private i = 0;
  private store = 0;
  constructor(
    size: number,
    private readonly feedback: number,
    private readonly damp: number,
  ) {
    this.buffer = new Float32Array(Math.max(1, size));
  }
  process(x: number): number {
    const y = this.buffer[this.i];
    this.store = y * (1 - this.damp) + this.store * this.damp;
    this.buffer[this.i] = x + this.store * this.feedback;
    if (++this.i >= this.buffer.length) this.i = 0;
    return y;
  }
}

class Allpass {
  private readonly buffer: Float32Array;
  private i = 0;
  constructor(size: number) {
    this.buffer = new Float32Array(Math.max(1, size));
  }
  process(x: number): number {
    const b = this.buffer[this.i];
    const y = b - x;
    this.buffer[this.i] = x + b * 0.5;
    if (++this.i >= this.buffer.length) this.i = 0;
    return y;
  }
}

const COMBS = [1116, 1188, 1277, 1356, 1422, 1491];
const ALLPASSES = [556, 441, 341];
const SPREAD = 23;

/** A small Freeverb-style room: mono in, stereo out. `size` 0..1, `damp` 0..1. */
export class Room {
  private readonly left: Comb[];
  private readonly right: Comb[];
  private readonly leftAp: Allpass[];
  private readonly rightAp: Allpass[];
  constructor(rate: number, size: number, damp: number) {
    const s = rate / 44100;
    const feedback = 0.7 + 0.28 * size;
    this.left = COMBS.map((n) => new Comb(Math.round(n * s), feedback, damp));
    this.right = COMBS.map((n) => new Comb(Math.round((n + SPREAD) * s), feedback, damp));
    this.leftAp = ALLPASSES.map((n) => new Allpass(Math.round(n * s)));
    this.rightAp = ALLPASSES.map((n) => new Allpass(Math.round((n + SPREAD) * s)));
  }
  /** Adds the room's answer to x into out[0] (left) and out[1] (right). */
  process(x: number, out: [number, number]): void {
    const input = x * 0.08;
    let l = 0;
    let r = 0;
    for (const c of this.left) l += c.process(input);
    for (const c of this.right) r += c.process(input);
    for (const a of this.leftAp) l = a.process(l);
    for (const a of this.rightAp) r = a.process(r);
    out[0] = l;
    out[1] = r;
  }
}
