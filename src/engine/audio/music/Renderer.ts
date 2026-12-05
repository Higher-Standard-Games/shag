/**
 * Plays a `Score` into stereo sample buffers: each part's notes through its
 * instrument, a shared room, then the medium the song is heard on. The
 * medium is what makes generated notes sound like an old record:
 *
 * - `record`: a worn 78 or LP on a jukebox: wow, a little hiss and
 *   crackle, rolled-off highs, narrow stereo
 * - `tape`: a reel tape (the score): slow wow and flutter, hiss, warmer
 * - `radio`: an AM broadcast on a valve set: mono, narrow band, static,
 *   the signal fading in and out a little
 * - `clean`: none of it (for checking the notes)
 *
 * Pure TypeScript (no Web Audio), so it runs in Node for the files and in a
 * browser worker for the game. The same score, seed and medium give the
 * same samples.
 */

import { Biquad, makeRand, OnePole, type Rand, Room, Wander } from "./Dsp";
import { type InstrumentId, renderNote } from "./Instruments";

export interface ScoreNote {
  /** When it starts, beats from the start of the song. */
  beat: number;
  /** How long it is held, beats. */
  beats: number;
  /** MIDI note (drums: any). */
  pitch: number;
  /** 0..1 */
  vel: number;
}

export interface ScorePart {
  name: string;
  instrument: InstrumentId;
  notes: ScoreNote[];
  /** Loudness. */
  gain: number;
  /** -1 left .. 1 right. */
  pan: number;
  /** How much goes to the room, 0..1. */
  room: number;
}

export interface Score {
  title: string;
  bpm: number;
  /** The song's length in beats (the last notes may ring past it). */
  beats: number;
  /** Slow down from this beat to the end, to `factor` of the tempo. */
  ritardando?: { from: number; factor: number };
  /** The room: size 0..1 and how dull its walls are 0..1. */
  room: { size: number; damp: number };
  parts: ScorePart[];
}

/** The weighted RMS every song is brought to (unless its peaks stop it first). */
const LOUDNESS = 0.1;

export type Medium = "clean" | "record" | "tape" | "radio";

export interface RenderOptions {
  /** Samples a second (default 32000: the media chain keeps nothing above 9 kHz). */
  rate?: number;
  medium?: Medium;
  /** How worn the record or tape is, 0..2 (default 1). */
  wear?: number;
  seed?: number;
}

export interface RenderedSong {
  rate: number;
  left: Float32Array;
  right: Float32Array;
  seconds: number;
}

interface MediumPreset {
  highpass: number;
  lowpass: number;
  /** Wow (slow) and flutter (fast) as seconds of delay swing. */
  wow: number;
  flutter: number;
  hiss: number;
  crackle: number;
  drive: number;
  /** Stereo width 0 (mono) .. 1. */
  width: number;
  /** Mid boost in dB at 1.2 kHz (the old speaker's honk). */
  honk: number;
  /** The radio signal's slow fading, 0..1. */
  fading: number;
  static: number;
}

const MEDIA: Record<Medium, MediumPreset> = {
  clean: {
    highpass: 25,
    lowpass: 14000,
    wow: 0,
    flutter: 0,
    hiss: 0,
    crackle: 0,
    drive: 1,
    width: 1,
    honk: 0,
    fading: 0,
    static: 0,
  },
  record: {
    highpass: 70,
    lowpass: 6800,
    wow: 0.0011,
    flutter: 0.00006,
    hiss: 0.006,
    crackle: 0.5,
    drive: 1.4,
    width: 0.45,
    honk: 2.5,
    fading: 0,
    static: 0,
  },
  tape: {
    highpass: 40,
    lowpass: 9000,
    wow: 0.0016,
    flutter: 0.00009,
    hiss: 0.005,
    crackle: 0,
    drive: 1.25,
    width: 0.85,
    honk: 1,
    fading: 0,
    static: 0,
  },
  radio: {
    highpass: 260,
    lowpass: 3300,
    wow: 0.0005,
    flutter: 0.00004,
    hiss: 0.012,
    crackle: 0.15,
    drive: 2.2,
    width: 0,
    honk: 4,
    fading: 0.35,
    static: 0.02,
  },
};

/** Seconds from the start for a beat, following the tempo and the ritardando. */
export function beatClock(score: Score): (beat: number) => number {
  const spb = 60 / score.bpm;
  const rit = score.ritardando;
  if (!rit) return (beat) => beat * spb;
  const from = rit.from;
  const to = Math.max(from + 1, score.beats);
  const steps = 64;
  // Seconds at each 1/steps beat after `from`
  const table: number[] = [0];
  const count = Math.ceil((to - from + 8) * steps);
  for (let i = 1; i <= count; i++) {
    const b = from + (i - 0.5) / steps;
    const k = Math.min(1, (b - from) / (to - from));
    const tempo = 1 - (1 - rit.factor) * k;
    table.push(table[i - 1] + spb / tempo / steps);
  }
  return (beat) => {
    if (beat <= from) return beat * spb;
    const x = (beat - from) * steps;
    const i = Math.min(table.length - 2, Math.floor(x));
    const f = x - i;
    return from * spb + table[i] + (table[i + 1] - table[i]) * f;
  };
}

/** Renders the whole song. */
export function renderScore(score: Score, options: RenderOptions = {}): RenderedSong {
  const rate = options.rate ?? 32000;
  const medium = MEDIA[options.medium ?? "record"];
  const wear = options.wear ?? 1;
  const r = makeRand(options.seed ?? 1);
  const clock = beatClock(score);
  const tail = 4;
  const seconds = clock(score.beats) + tail;
  const length = Math.ceil(seconds * rate);
  const left = new Float32Array(length);
  const right = new Float32Array(length);
  const send = new Float32Array(length);
  const part = new Float32Array(length);

  for (const p of score.parts) {
    part.fill(0);
    for (const n of p.notes) {
      const start = clock(n.beat);
      const end = clock(n.beat + n.beats);
      const at = Math.round(start * rate);
      if (at < 0 || at >= length) continue;
      renderNote(p.instrument, part, at, { pitch: n.pitch, seconds: Math.max(0.02, end - start), vel: n.vel }, rate, r);
    }
    const angle = ((p.pan + 1) / 2) * (Math.PI / 2);
    const gl = Math.cos(angle) * p.gain * Math.SQRT2;
    const gr = Math.sin(angle) * p.gain * Math.SQRT2;
    for (let i = 0; i < length; i++) {
      const x = part[i];
      if (x === 0) continue;
      left[i] += x * gl;
      right[i] += x * gr;
      send[i] += x * p.gain * p.room;
    }
  }

  const room = new Room(rate, score.room.size, score.room.damp);
  const wet: [number, number] = [0, 0];
  for (let i = 0; i < length; i++) {
    room.process(send[i], wet);
    left[i] += wet[0];
    right[i] += wet[1];
  }

  applyMedium(left, right, rate, medium, wear, r);
  return { rate, left, right, seconds };
}

function applyMedium(
  left: Float32Array,
  right: Float32Array,
  rate: number,
  m: MediumPreset,
  wear: number,
  r: Rand,
): void {
  const length = left.length;
  // Wow and flutter: read the signal through a delay that swings
  if (m.wow > 0 || m.flutter > 0) {
    const wander = new Wander(r, rate, 0.35);
    const wowHz = 0.45 + 0.2 * r();
    const flutterHz = 5.5 + 2 * r();
    const base = 0.006;
    const srcL = left.slice();
    const srcR = right.slice();
    for (let i = 0; i < length; i++) {
      const t = i / rate;
      const d =
        base +
        wear * (m.wow * (0.6 * Math.sin(2 * Math.PI * wowHz * t) + 0.4 * wander.next())) +
        wear * m.flutter * Math.sin(2 * Math.PI * flutterHz * t);
      const x = i - d * rate;
      const j = Math.floor(x);
      const f = x - j;
      if (j < 0 || j + 1 >= length) {
        left[i] = 0;
        right[i] = 0;
        continue;
      }
      left[i] = srcL[j] + (srcL[j + 1] - srcL[j]) * f;
      right[i] = srcR[j] + (srcR[j + 1] - srcR[j]) * f;
    }
  }

  // Loudness before the drive, so the saturation bites the same on every song
  let peak = 1e-6;
  for (let i = 0; i < length; i++) peak = Math.max(peak, Math.abs(left[i]), Math.abs(right[i]));
  const pre = 0.8 / peak;

  const chain = () => ({
    hp: Biquad.highpass(rate, m.highpass),
    hp2: Biquad.highpass(rate, m.highpass),
    lp: Biquad.lowpass(rate, m.lowpass),
    lp2: Biquad.lowpass(rate, m.lowpass),
    honk: Biquad.peak(rate, 1200, 0.8, m.honk),
  });
  const cl = chain();
  const cr = chain();
  const hissTone = Biquad.lowpass(rate, Math.min(m.lowpass, 6000));
  const crackleTone = Biquad.highpass(rate, 1500);
  const staticTone = Biquad.bandpass(rate, 1800, 0.7);
  const fade = new Wander(r, rate, 0.15);
  const flicker = new OnePole(rate, 8);
  const drive = m.drive;
  const norm = Math.tanh(drive);
  for (let i = 0; i < length; i++) {
    let l = left[i] * pre;
    let rr = right[i] * pre;
    // Narrow the stereo
    const mid = (l + rr) / 2;
    const side = ((l - rr) / 2) * m.width;
    l = mid + side;
    rr = mid - side;
    // The old speaker and the valves
    l = Math.tanh(l * drive) / norm;
    rr = Math.tanh(rr * drive) / norm;
    if (m.fading > 0) {
      const g = 1 - m.fading * (0.5 + 0.5 * fade.next()) * 0.6;
      const f = flicker.process(g);
      l *= f;
      rr *= f;
    }
    // Hiss, crackle, static (on the medium, so filtered with it)
    let noise = hissTone.process((r() * 2 - 1) * m.hiss * wear);
    // About three pops a second on a worn record
    if (m.crackle > 0 && r() < (m.crackle * wear * 6) / rate) noise += (r() * 2 - 1) * (0.1 + 0.25 * r());
    noise = noise * 0.7 + crackleTone.process(noise) * 0.3;
    if (m.static > 0) noise += staticTone.process((r() * 2 - 1) * (r() < 0.02 ? 3 : 1)) * m.static * wear;
    l += noise;
    rr += noise;
    left[i] = cl.honk.process(cl.lp2.process(cl.lp.process(cl.hp2.process(cl.hp.process(l)))));
    right[i] = cr.honk.process(cr.lp2.process(cr.lp.process(cr.hp2.process(cr.hp.process(rr)))));
  }

  // Final level: about the same loudness for every song, peaks under full scale
  // (loudness measured with the bass taken out, roughly as ears weigh it)
  peak = 1e-6;
  let power = 0;
  const weigh = Biquad.highpass(rate, 150);
  const presence = Biquad.peak(rate, 2500, 0.7, 4);
  for (let i = 0; i < length; i++) {
    peak = Math.max(peak, Math.abs(left[i]), Math.abs(right[i]));
    const x = presence.process(weigh.process((left[i] + right[i]) / 2));
    power += x * x;
  }
  const rms = Math.sqrt(power / length) + 1e-9;
  const gain = Math.min(0.89 / peak, LOUDNESS / rms);
  const fadeIn = Math.floor(0.02 * rate);
  const fadeOut = Math.floor(1.5 * rate);
  for (let i = 0; i < length; i++) {
    let g = gain;
    if (i < fadeIn) g *= i / fadeIn;
    if (i > length - fadeOut) g *= (length - i) / fadeOut;
    left[i] *= g;
    right[i] *= g;
  }
}
