/**
 * Writes a song from a style and a seed: the chords (a chart drawn from a
 * library of common progressions), a tune made of short motifs that come
 * back (so a song can be hummed), and the band's parts: walking bass,
 * piano comping, drums, solos. Every choice comes from the seeded random
 * source, so one style and seed is always the same song, and the next seed
 * is a new one. Nothing is copied: progressions are the common building
 * blocks of the styles, tunes are made here.
 *
 * Styles:
 * - `swing`: a medium-up small band, muted trumpet head, piano solo
 * - `ballad`: a slow, sad jazz ballad on clarinet, sax or trumpet, brushes
 * - `jazz`: late-night minor jazz, vibraphone and piano solos
 * - `tango`: a minor tango (the Nordic kind), accordion and violin
 * - `waltz`: a slow minor waltz (city estrada), accordion or violin
 * - `drift`: score, no drums: pads, a far piano, bells (exploring)
 * - `tension`: score, a low pulse, clusters and bells (danger)
 */

import { between, chance, makeRand, pick, type Rand } from "./Dsp";
import type { InstrumentId } from "./Instruments";
import type { Score, ScoreNote, ScorePart } from "./Renderer";
import {
  type Chord,
  type ChordSpan,
  LANDING,
  nearest,
  parseChart,
  scaleNotes,
  TONES,
  tonesBetween,
  voice,
} from "./Theory";

export type MusicStyle = "swing" | "ballad" | "jazz" | "tango" | "waltz" | "drift" | "tension";

export const MUSIC_STYLES: readonly MusicStyle[] = ["swing", "ballad", "jazz", "tango", "waltz", "drift", "tension"];

export interface SongSpec {
  style: MusicStyle;
  seed: number;
  title?: string;
  /** Tonic pitch class 0 (C) .. 11; default from the seed. */
  key?: number;
  bpm?: number;
}

const NAMES = ["C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B"];

export function keyName(key: number, minor: boolean): string {
  return `${NAMES[((key % 12) + 12) % 12]}${minor ? " minor" : ""}`;
}

/** What the composer picked, for the track list. */
export interface ComposedSong {
  score: Score;
  style: MusicStyle;
  key: string;
  bpm: number;
  /** The instrument that plays the tune. */
  lead: InstrumentId;
}

export function compose(spec: SongSpec): ComposedSong {
  const r = makeRand(spec.seed * 7919 + spec.style.length * 104729);
  switch (spec.style) {
    case "swing":
      return swing(r, spec);
    case "ballad":
      return ballad(r, spec);
    case "jazz":
      return jazz(r, spec);
    case "tango":
      return tango(r, spec);
    case "waltz":
      return waltz(r, spec);
    case "drift":
      return drift(r, spec);
    case "tension":
      return tension(r, spec);
  }
}

// ---------------------------------------------------------------- the frame

interface Bar {
  start: number;
  chords: ChordSpan[];
  section: string;
}

class Song {
  readonly bars: Bar[] = [];
  private readonly parts = new Map<string, ScorePart>();
  beats = 0;

  constructor(
    readonly r: Rand,
    readonly key: number,
    readonly bpm: number,
    readonly beatsPerBar: number,
    /** Where a swung offbeat eighth falls in the beat (0.5 straight). */
    readonly swing: number,
  ) {}

  addBars(chart: ChordSpan[][], section: string): number {
    const first = this.bars.length;
    for (const chords of chart) {
      this.bars.push({ start: this.beats, chords, section });
      this.beats += this.beatsPerBar;
    }
    return first;
  }

  barAt(beat: number): Bar {
    const i = Math.max(0, Math.min(this.bars.length - 1, Math.floor(beat / this.beatsPerBar)));
    return this.bars[i];
  }

  /** The chord sounding at the beat, and the beat its span started on. */
  chordAt(beat: number): { chord: Chord; start: number; end: number } {
    const bar = this.barAt(beat);
    let t = bar.start;
    for (const span of bar.chords) {
      if (beat < t + span.beats - 1e-6) return { chord: span.chord, start: t, end: t + span.beats };
      t += span.beats;
    }
    const last = bar.chords[bar.chords.length - 1];
    return { chord: last.chord, start: t - last.beats, end: t };
  }

  part(name: string, instrument: InstrumentId, gain: number, pan: number, room: number): ScorePart {
    let p = this.parts.get(name);
    if (!p) {
      p = { name, instrument, notes: [], gain, pan, room };
      this.parts.set(name, p);
    }
    return p;
  }

  /** Adds a note, a little off the grid and the velocity a little uneven. */
  note(p: ScorePart, beat: number, beats: number, pitch: number, vel: number, loose = 0.012): void {
    const jitter = (this.r() * 2 - 1) * loose;
    const n: ScoreNote = {
      beat: Math.max(0, beat + jitter),
      beats: Math.max(0.05, beats),
      pitch: Math.round(pitch),
      vel: Math.max(0.05, Math.min(1, vel * (0.92 + 0.16 * this.r()))),
    };
    p.notes.push(n);
  }

  /** The beat (from a phrase start) of a slot on a grid of `perBeat` slots a beat. */
  slotBeat(slot: number, perBeat: number): number {
    const beat = Math.floor(slot / perBeat);
    const within = slot - beat * perBeat;
    if (perBeat === 2 && within === 1) return beat + this.swing;
    return beat + within / perBeat;
  }

  score(title: string, room: { size: number; damp: number }, ritardando?: { from: number; factor: number }): Score {
    return {
      title,
      bpm: this.bpm,
      beats: this.beats,
      ritardando,
      room,
      parts: [...this.parts.values()].filter((p) => p.notes.length > 0),
    };
  }
}

// ---------------------------------------------------------------- the tune

interface Cell {
  /** Length in slots. */
  len: number;
  /** [slot, length] of each note inside the cell. */
  notes: [number, number][];
  weight: number;
}

interface PhraseNote {
  slot: number;
  len: number;
  /** Scale steps from the note before. */
  step: number;
}

interface Phrase {
  notes: PhraseNote[];
}

/** One-beat and two-beat swing cells on an eighth grid. */
const SWING_CELLS: Cell[] = [
  { len: 2, notes: [[0, 2]], weight: 2.5 },
  {
    len: 2,
    notes: [
      [0, 1],
      [1, 1],
    ],
    weight: 5,
  },
  { len: 2, notes: [[1, 1]], weight: 1.4 },
  { len: 2, notes: [], weight: 0.4 },
  {
    len: 4,
    notes: [
      [0, 3],
      [3, 1],
    ],
    weight: 1.5,
  },
  { len: 4, notes: [[1, 3]], weight: 1.3 },
  {
    len: 4,
    notes: [
      [0, 1],
      [1, 2],
      [3, 1],
    ],
    weight: 2,
  },
];

/** Slow cells: more long notes. */
const BALLAD_CELLS: Cell[] = [
  { len: 2, notes: [[0, 2]], weight: 3 },
  {
    len: 2,
    notes: [
      [0, 1],
      [1, 1],
    ],
    weight: 2.5,
  },
  { len: 4, notes: [[0, 4]], weight: 1.5 },
  {
    len: 4,
    notes: [
      [0, 3],
      [3, 1],
    ],
    weight: 2,
  },
  { len: 4, notes: [[1, 3]], weight: 1.2 },
  { len: 2, notes: [], weight: 0.5 },
];

/** Tango and waltz cells on a sixteenth grid (straight). */
const TANGO_CELLS: Cell[] = [
  { len: 4, notes: [[0, 4]], weight: 2.5 },
  {
    len: 4,
    notes: [
      [0, 3],
      [3, 1],
    ],
    weight: 3,
  },
  {
    len: 4,
    notes: [
      [0, 2],
      [2, 2],
    ],
    weight: 2,
  },
  {
    len: 4,
    notes: [
      [0, 2],
      [2, 1],
      [3, 1],
    ],
    weight: 1,
  },
  { len: 8, notes: [[0, 8]], weight: 1 },
  {
    len: 8,
    notes: [
      [0, 6],
      [6, 2],
    ],
    weight: 1.5,
  },
];

/** Score cells: sparse. */
const SPARSE_CELLS: Cell[] = [
  { len: 2, notes: [[0, 2]], weight: 2 },
  { len: 4, notes: [[0, 4]], weight: 2.5 },
  { len: 2, notes: [], weight: 2.5 },
  { len: 4, notes: [], weight: 1 },
  {
    len: 4,
    notes: [
      [0, 3],
      [3, 1],
    ],
    weight: 1,
  },
  { len: 6, notes: [[0, 6]], weight: 1.5 },
];

interface PhraseShape {
  cells: Cell[];
  perBeat: number;
  beats: number;
  /** The held note that ends the phrase, beats. */
  endMin: number;
  endMax: number;
  /** Silence after it, beats. */
  restAfter: number;
  /** Start late (on a pickup) sometimes. */
  lateStart: number;
}

function step(r: Rand, rising: boolean): number {
  const up = rising ? 1.5 : 0.8;
  const down = rising ? 0.8 : 1.5;
  return pick(r, [1, -1, 2, -2, 3, -3, 4, -4, 0], [3 * up, 3 * down, 2 * up, 2 * down, up, down, 0.4, 0.4, 0.5]);
}

function makePhrase(r: Rand, s: PhraseShape): Phrase {
  const total = s.beats * s.perBeat;
  const endLen = Math.round(between(r, s.endMin, s.endMax) * s.perBeat);
  const rest = Math.round(s.restAfter * s.perBeat);
  const bodyEnd = Math.max(s.perBeat, total - endLen - rest);
  const notes: PhraseNote[] = [];
  let slot = chance(r, s.lateStart)
    ? pick(
        r,
        [1, s.perBeat, s.perBeat + 1].filter((x) => x < bodyEnd - 1),
      )
    : 0;
  while (slot < bodyEnd) {
    const fits = s.cells.filter((c) => slot + c.len <= bodyEnd);
    if (fits.length === 0) break;
    const cell = pick(
      r,
      fits,
      fits.map((c) => c.weight),
    );
    for (const [at, len] of cell.notes) notes.push({ slot: slot + at, len, step: 0 });
    slot += cell.len;
  }
  notes.push({ slot, len: Math.min(endLen, total - slot), step: 0 });
  const half = notes.length / 2;
  notes.forEach((n, i) => {
    n.step = i === 0 ? 0 : step(r, i < half);
  });
  return { notes };
}

/** A short closing phrase: a few notes, then a long one. */
function makeCadence(r: Rand, s: PhraseShape): Phrase {
  return makePhrase(r, { ...s, endMin: Math.max(s.endMin, s.beats * 0.45), endMax: s.beats * 0.6 });
}

interface Voice {
  low: number;
  high: number;
  /** Where phrases start, MIDI. */
  anchor: number;
  vel: number;
  /** How much of each note is held, 0..1. */
  legato: number;
  /** Walk the key's scale (semitones above the tonic) instead of each chord's. */
  keyScale?: number[];
  /** Chance of a half-step lead-in to a strong note. */
  chromatic: number;
}

/** Plays the phrase from `start` (beats) on the song's chords; returns the last note. */
function playPhrase(song: Song, p: ScorePart, phrase: Phrase, start: number, v: Voice, perBeat: number): number {
  let prev = v.anchor;
  const last = phrase.notes.length - 1;
  phrase.notes.forEach((n, i) => {
    const beat = start + song.slotBeat(n.slot, perBeat);
    const end = start + song.slotBeat(n.slot + n.len, perBeat);
    const { chord } = song.chordAt(beat + 0.01);
    const scale = v.keyScale
      ? tonesBetween({ root: 0, quality: "maj" }, song.key, v.keyScale, v.low, v.high)
      : scaleNotes(chord, song.key, v.low, v.high);
    let pitch: number;
    if (i === 0) {
      pitch = nearest(tonesBetween(chord, song.key, LANDING[chord.quality].slice(0, 2), v.low, v.high), v.anchor);
    } else {
      const at = scale.indexOf(nearest(scale, prev));
      let target = at + n.step;
      if (target < 0 || target >= scale.length) target = at - n.step;
      pitch = scale[Math.max(0, Math.min(scale.length - 1, target))];
    }
    const strong = n.slot % perBeat === 0 && Math.floor(n.slot / perBeat) % 2 === 0;
    if (strong || n.len >= perBeat * 1.5 || i === last) {
      const landing = tonesBetween(chord, song.key, LANDING[chord.quality].slice(0, i === last ? 2 : 3), v.low, v.high);
      // Land on a chord tone, but keep the tune's direction
      const ahead = landing.filter((x) => (n.step > 0 ? x > prev : n.step < 0 ? x < prev : true));
      pitch = nearest(i > 0 && ahead.length > 0 ? ahead : landing, pitch);
    }
    // A half-step lead-in before a held note
    if (i > 0 && n.len >= perBeat && chance(song.r, v.chromatic)) {
      const lead = beat - 1 / perBeat / 2;
      song.note(p, lead, 1 / perBeat / 2, pitch - 1, v.vel * 0.7);
    }
    const arch = 0.9 + 0.15 * Math.sin((Math.PI * i) / Math.max(1, last));
    const accent = strong || n.len >= perBeat ? 1.05 : 0.92;
    const length = i === last ? end - beat : (end - beat) * v.legato;
    song.note(p, beat, length, pitch, v.vel * arch * accent);
    prev = pitch;
  });
  return prev;
}

/** An improvised line: runs of eighths over the changes, rests between. */
function playSolo(song: Song, p: ScorePart, fromBar: number, bars: number, v: Voice): void {
  const r = song.r;
  let prev = v.anchor;
  let dir = 1;
  let rest = 0;
  for (let b = fromBar; b < fromBar + bars; b++) {
    const bar = song.bars[b];
    for (let slot = 0; slot < song.beatsPerBar * 2; slot++) {
      if (rest > 0) {
        rest--;
        continue;
      }
      if (chance(r, 0.07)) {
        rest = 1 + Math.floor(r() * 5);
        continue;
      }
      const beat = bar.start + song.slotBeat(slot, 2);
      const { chord } = song.chordAt(beat + 0.01);
      const scale = scaleNotes(chord, song.key, v.low, v.high);
      if (chance(r, 0.18)) dir = -dir;
      let i = scale.indexOf(nearest(scale, prev)) + dir * (chance(r, 0.25) ? 2 : 1);
      if (i <= 0 || i >= scale.length - 1) {
        dir = -dir;
        i = Math.max(0, Math.min(scale.length - 1, i));
      }
      let pitch = scale[i];
      if (slot % 2 === 0) pitch = nearest(tonesBetween(chord, song.key, TONES[chord.quality], v.low, v.high), pitch);
      const long = chance(r, 0.12);
      const len = long ? 2 : 1;
      const end = bar.start + song.slotBeat(slot + len, 2);
      song.note(p, beat, (end - beat) * (long ? 0.95 : 0.85), pitch, v.vel * (slot % 2 === 0 ? 1 : 0.82));
      prev = pitch;
      if (long) slot++;
    }
    // Breathe between phrases
    if (chance(r, 0.35)) rest = 2 + Math.floor(r() * 4);
  }
}

// ---------------------------------------------------------------- the band

/** A walking bass line: roots on the chord, steps between, a lead-in to the next chord. */
function walk(song: Song, p: ScorePart, fromBar: number, bars: number, vel = 0.8): void {
  const r = song.r;
  const low = 28;
  const high = 50;
  let prev = 38;
  for (let b = fromBar; b < fromBar + bars; b++) {
    const bar = song.bars[b];
    for (let k = 0; k < song.beatsPerBar; k++) {
      const beat = bar.start + k;
      const here = song.chordAt(beat + 0.01);
      const next = song.chordAt(beat + 1.01);
      const roots = tonesBetween(here.chord, song.key, [0], low, high);
      let pitch: number;
      if (Math.abs(here.start - beat) < 1e-6) {
        pitch = nearest(roots, prev <= 33 ? prev + 5 : prev >= 46 ? prev - 5 : prev);
      } else if (next.start > here.start && Math.abs(next.start - (beat + 1)) < 1e-6) {
        const nextRoot = nearest(tonesBetween(next.chord, song.key, [0], low + 1, high - 1), prev);
        pitch = pick(r, [nextRoot - 1, nextRoot + 1, nextRoot + 7 > high ? nextRoot - 5 : nextRoot + 7], [3, 3, 1.5]);
      } else {
        const towards = nearest(tonesBetween(next.chord, song.key, [0], low, high), prev);
        const tones = tonesBetween(here.chord, song.key, TONES[here.chord.quality], low, high);
        const scale = scaleNotes(here.chord, song.key, low, high);
        const choices = (chance(r, 0.6) ? tones : scale).filter((n) => n !== prev && Math.abs(n - prev) <= 7);
        const leaning = choices.filter((n) => (towards >= prev ? n > prev : n < prev));
        pitch = pick(r, leaning.length > 0 ? leaning : choices.length > 0 ? choices : [prev]);
      }
      song.note(p, beat, 0.9, pitch, vel * (k === 0 ? 1.05 : 0.95), 0.008);
      // Now and then a ghosted skip into the next beat
      if (k === song.beatsPerBar - 2 && chance(r, 0.08)) song.note(p, beat + 0.67, 0.25, pitch, vel * 0.55, 0.004);
      prev = pitch;
    }
  }
}

/** Roots on each chord, the fifth halfway through long ones (a two-feel). */
function twoFeel(song: Song, p: ScorePart, fromBar: number, bars: number, vel = 0.8): void {
  let prev = 38;
  for (let b = fromBar; b < fromBar + bars; b++) {
    const bar = song.bars[b];
    let t = bar.start;
    for (const span of bar.chords) {
      const root = nearest(tonesBetween(span.chord, song.key, [0], 31, 47), prev);
      if (span.beats >= 4) {
        song.note(p, t, 1.9, root, vel);
        const fifth = nearest(tonesBetween(span.chord, song.key, [7], 28, 50), root);
        song.note(p, t + 2, 1.9, fifth, vel * 0.9);
      } else song.note(p, t, span.beats * 0.95, root, vel);
      prev = root;
      t += span.beats;
    }
  }
}

/** Piano comping on rootless voicings: short swung stabs and anticipations. */
function comp(song: Song, p: ScorePart, fromBar: number, bars: number, vel = 0.5): void {
  const r = song.r;
  let previous: number[] | null = null;
  const patterns: [number, number][][] = [
    [[0, 2]],
    [
      [0, 1],
      [3, 2],
    ],
    [
      [2, 1],
      [6, 1],
    ],
    [[3, 3]],
    [
      [0, 1],
      [7, 1],
    ],
    [
      [1, 1],
      [4, 2],
    ],
    [
      [0, 1],
      [5, 1],
    ],
  ];
  for (let b = fromBar; b < fromBar + bars; b++) {
    const bar = song.bars[b];
    let hits = pick(r, patterns);
    // A change in mid-bar needs a hit on it
    if (bar.chords.length > 1 && !hits.some(([s]) => s >= 4 && s <= 5)) hits = [...hits.filter(([s]) => s < 4), [4, 2]];
    for (const [slot, len] of hits) {
      const beat = bar.start + song.slotBeat(slot, 2);
      // An offbeat right before a new chord plays the new chord
      const { chord } = song.chordAt(slot % 2 === 1 ? beat + 0.5 : beat + 0.01);
      const notes = voice(chord, song.key, previous, 50);
      previous = notes;
      const end = bar.start + song.slotBeat(slot + len, 2);
      for (const n of notes) song.note(p, beat, (end - beat) * 0.8, n, vel * (slot % 2 ? 1.08 : 1), 0.006);
    }
  }
}

/** Long held chords, rolled, for ballads and the score. */
function holdChords(
  song: Song,
  p: ScorePart,
  fromBar: number,
  bars: number,
  vel: number,
  low: number,
  rootless: boolean,
  roll = 0.04,
): void {
  let previous: number[] | null = null;
  for (let b = fromBar; b < fromBar + bars; b++) {
    const bar = song.bars[b];
    let t = bar.start;
    for (const span of bar.chords) {
      const notes = voice(span.chord, song.key, previous, low, rootless);
      previous = notes;
      notes.forEach((n, i) => {
        song.note(p, t + i * roll, span.beats - i * roll - 0.05, n, vel, 0.01);
      });
      t += span.beats;
    }
  }
}

function swingDrums(song: Song, fromBar: number, bars: number, brushes: boolean, level = 1): void {
  const r = song.r;
  const ride = song.part("ride", "ride", 0.55, 0.35, 0.2);
  const hat = song.part("hat", "hat", 0.5, 0.25, 0.1);
  const kick = song.part("kick", "kick", 0.5, 0, 0.05);
  const snare = song.part("snare", "brush", 0.6, -0.15, 0.25);
  for (let b = fromBar; b < fromBar + bars; b++) {
    const bar = song.bars[b];
    const s = bar.start;
    for (let k = 0; k < 4; k++) {
      const back = k % 2 === 1;
      song.note(ride, s + k, 0.3, 0, (back ? 0.8 : 0.62) * level, 0.006);
      if (back) {
        song.note(ride, s + k + song.swing, 0.2, 0, 0.42 * level, 0.006);
        song.note(hat, s + k, 0.1, 0, 0.55 * level, 0.006);
      }
      song.note(kick, s + k, 0.2, 0, 0.18 * level, 0.006);
    }
    if (brushes) {
      // Brushes on two and four
      song.note(snare, s + 1, 0.2, 0, 0.35 * level);
      song.note(snare, s + 3, 0.2, 0, 0.35 * level);
    }
    if (chance(r, 0.4)) song.note(snare, s + Math.floor(r() * 4) + song.swing, 0.1, 0, 0.25 * level);
    const lastOfEight = (b + 1) % 8 === 0;
    if (lastOfEight && chance(r, 0.7)) {
      for (let i = 0; i < 3; i++) song.note(snare, s + 3 + i / 3, 0.1, 0, (0.35 + 0.15 * i) * level, 0.004);
      song.note(kick, s + 3 + song.swing, 0.2, 0, 0.45 * level);
    }
  }
}

function sweepDrums(song: Song, fromBar: number, bars: number): void {
  const sweep = song.part("sweep", "sweep", 0.7, -0.2, 0.3);
  const snare = song.part("snare", "brush", 0.5, -0.15, 0.3);
  const hat = song.part("hat", "hat", 0.35, 0.25, 0.1);
  for (let b = fromBar; b < fromBar + bars; b++) {
    const s = song.bars[b].start;
    for (let k = 0; k < song.beatsPerBar; k += 2) song.note(sweep, s + k, 2, 0, 0.8, 0.02);
    song.note(snare, s + 1, 0.2, 0, 0.3);
    song.note(snare, s + 3, 0.2, 0, 0.3);
    song.note(hat, s + 1, 0.1, 0, 0.4);
    song.note(hat, s + 3, 0.1, 0, 0.4);
  }
}

/** A final chord held over a slowing beat. */
function finalChord(song: Song, p: ScorePart, bar: number, vel: number, rootless: boolean, low = 50): void {
  const b = song.bars[bar];
  const notes = voice(b.chords[0].chord, song.key, null, low, rootless);
  notes.forEach((n, i) => {
    song.note(p, b.start + i * 0.06, song.beatsPerBar * 1.5, n, vel, 0);
  });
}

// ---------------------------------------------------------------- styles

const SWING_A = [
  "I6 | vi7 | ii7 | V7 | I6 | IV7",
  "Imaj7 | VI7 | ii7 | V7 | iii7 VI7 | ii7 V7",
  "I6 | I7 | IV6 | #iv°7 | I6 | VI7",
  "ii7 | V7 | I6 | vi7 | ii7 | V7",
  "I6 | iii7 VI7 | ii7 | V7 | I6 | bVII7",
  "I6 vi7 | ii7 V7 | I6 vi7 | ii7 V7 | IV6 | iv6",
];
const SWING_B = [
  "III7 | III7 | VI7 | VI7 | II7 | II7 | V7 | V7",
  "IVmaj7 | IVmaj7 | iii7 | VI7 | ii7 | II7 | ii7 | V7",
  "I7 | I7 | IV6 | IV6 | II7 | II7 | ii7 | V7",
  "iv7 | bVII7 | Imaj7 | vi7 | ii7 | V7 | ii7 | V7",
];
const TURN = "I6 vi7 | ii7 V7";
const CLOSE = "ii7 V7 | I6";

function swing(r: Rand, spec: SongSpec): ComposedSong {
  const key = spec.key ?? pick(r, [5, 10, 3, 0, 7, 8]);
  const bpm = spec.bpm ?? Math.round(between(r, 138, 178));
  const song = new Song(r, key, bpm, 4, 0.5 + 0.17 * Math.min(1, Math.max(0, (200 - bpm) / 100)));
  const aBody = pick(r, SWING_A);
  const a = parseChart(`${aBody} | ${TURN}`);
  const aClose = parseChart(`${aBody} | ${CLOSE}`);
  const b = parseChart(pick(r, SWING_B));
  const lead: InstrumentId = pick(r, ["trumpet", "clarinet", "sax"], [3, 2, 1.2]);
  const range = lead === "sax" ? { low: 50, high: 72, anchor: 62 } : { low: 60, high: 81, anchor: 70 };
  const melody = song.part("lead", lead, 1, -0.25, 0.3);
  const piano = song.part("piano", "piano", 0.85, 0.25, 0.25);
  const bassPart = song.part("bass", "bass", 1.05, 0, 0.1);
  const v: Voice = { ...range, vel: 0.85, legato: 0.88, chromatic: 0.2 };
  const shape: PhraseShape = {
    cells: SWING_CELLS,
    perBeat: 2,
    beats: 8,
    endMin: 1,
    endMax: 2.5,
    restAfter: 0.5,
    lateStart: 0.35,
  };
  const aTune = [makePhrase(r, shape), makePhrase(r, shape), makeCadence(r, shape)];
  const bTune = [makePhrase(r, shape), makePhrase(r, shape), makeCadence(r, shape)];
  const playA = (at: number, voiceA: Voice) => {
    const s = song.bars[at].start;
    playPhrase(song, melody, aTune[0], s, voiceA, 2);
    playPhrase(song, melody, aTune[0], s + 8, voiceA, 2);
    playPhrase(song, melody, aTune[1], s + 16, voiceA, 2);
    playPhrase(song, melody, aTune[2], s + 24, voiceA, 2);
  };
  const playB = (at: number) => {
    const s = song.bars[at].start;
    const up = { ...v, anchor: v.anchor + 4 };
    playPhrase(song, melody, bTune[0], s, up, 2);
    playPhrase(song, melody, bTune[0], s + 8, up, 2);
    playPhrase(song, melody, bTune[1], s + 16, up, 2);
    playPhrase(song, melody, bTune[2], s + 24, v, 2);
  };

  const intro = song.addBars(a.slice(4), "intro");
  const head = [song.addBars(a, "A"), song.addBars(a, "A"), song.addBars(b, "B"), song.addBars(aClose, "A")];
  const solo = [song.addBars(a, "A"), song.addBars(a, "A"), song.addBars(b, "B"), song.addBars(aClose, "A")];
  const out = [song.addBars(b, "B"), song.addBars(aClose.slice(0, 6), "A")];
  const tag = song.addBars(parseChart("ii7 V7 | iii7 VI7 | ii7 V7 | I6"), "tag");
  const total = song.bars.length;

  playA(head[0], v);
  playA(head[1], v);
  playB(head[2]);
  playA(head[3], v);
  // A piano solo, the horn sits out
  const soloPart = song.part("solo", "piano", 0.9, 0.2, 0.25);
  playSolo(song, soloPart, solo[0], 32, { low: 62, high: 86, anchor: 72, vel: 0.75, legato: 0.85, chromatic: 0 });
  playB(out[0]);
  const s = song.bars[out[1]].start;
  playPhrase(song, melody, aTune[0], s, v, 2);
  playPhrase(song, melody, aTune[0], s + 8, v, 2);
  playPhrase(song, melody, aTune[1], s + 16, v, 2);
  playPhrase(song, melody, aTune[2], song.bars[tag].start + 4, v, 2);

  comp(song, piano, intro, solo[0] - intro, 0.5);
  comp(song, piano, solo[0], 32, 0.32);
  comp(song, piano, out[0], tag + 3 - out[0], 0.5);
  walk(song, bassPart, intro, total - 1);
  swingDrums(song, intro, total - 1, chance(r, 0.5));
  finalChord(song, piano, total - 1, 0.55, true);
  song.note(
    bassPart,
    song.bars[total - 1].start,
    6,
    nearest(tonesBetween(song.bars[total - 1].chords[0].chord, key, [0], 28, 40), 33),
    0.85,
  );
  song.note(song.part("ride", "ride", 0.55, 0.35, 0.2), song.bars[total - 1].start, 1, 0, 0.9);
  const title = spec.title ?? `Swing ${spec.seed}`;
  return {
    score: song.score(title, { size: 0.45, damp: 0.5 }, { from: song.bars[tag + 2].start, factor: 0.7 }),
    style: "swing",
    key: keyName(key, false),
    bpm,
    lead,
  };
}

const BALLAD_A = [
  "Imaj7 vi7 | ii7 V7 | iii7 VI7 | ii7 V7 | Imaj7 I7 | IVmaj7 iv6",
  "Imaj7 | iv6 bVII7 | iii7 VI7 | ii7 V7 | vi7 II7 | ii7 V7",
  "ii7 V7 | Imaj7 | ii7 V7 | Imaj7 VI7 | ii7 V7 | iii7 VI7",
  "Imaj7 | vi7 | IVmaj7 | iv6 | iii7 | VI7",
];
const BALLAD_B = [
  "vi7 | II7 | ii7 | V7 | iii7 | VI7 | ii7 | V7",
  "iv7 bVII7 | Imaj7 | iv7 bVII7 | iii7 VI7 | ii7 | II7 | ii7 | V7",
  "IVmaj7 | iv6 | iii7 | VI7 | ii7 | V7 | iii7 VI7 | ii7 V7",
];

function ballad(r: Rand, spec: SongSpec): ComposedSong {
  const key = spec.key ?? pick(r, [3, 8, 5, 1, 10]);
  const bpm = spec.bpm ?? Math.round(between(r, 58, 74));
  const song = new Song(r, key, bpm, 4, 0.66);
  const body = pick(r, BALLAD_A);
  const a = parseChart(`${body} | iii7 VI7 | ii7 V7`);
  const aClose = parseChart(`${body} | ii7 V7 | Imaj7`);
  const b = parseChart(pick(r, BALLAD_B));
  const lead: InstrumentId = pick(r, ["clarinet", "sax", "trumpet", "vibes"], [3, 2.5, 1.5, 1]);
  const range = lead === "sax" ? { low: 48, high: 70, anchor: 60 } : { low: 58, high: 80, anchor: 68 };
  const melody = song.part("lead", lead, 1, -0.2, 0.45);
  const piano = song.part("piano", "piano", 0.8, 0.25, 0.4);
  const fills = song.part("fills", "piano", 0.6, 0.3, 0.45);
  const bassPart = song.part("bass", "bass", 1, 0, 0.15);
  const v: Voice = { ...range, vel: 0.8, legato: 0.97, chromatic: 0.15 };
  const shape: PhraseShape = {
    cells: BALLAD_CELLS,
    perBeat: 2,
    beats: 8,
    endMin: 2,
    endMax: 3.5,
    restAfter: 1,
    lateStart: 0.5,
  };
  const aTune = [makePhrase(r, shape), makePhrase(r, shape), makeCadence(r, shape)];
  const bTune = [makePhrase(r, shape), makePhrase(r, shape), makeCadence(r, shape)];
  const playA = (at: number, part: ScorePart, vv: Voice) => {
    const s = song.bars[at].start;
    playPhrase(song, part, aTune[0], s, vv, 2);
    playPhrase(song, part, aTune[0], s + 8, vv, 2);
    playPhrase(song, part, aTune[1], s + 16, vv, 2);
    playPhrase(song, part, aTune[2], s + 24, vv, 2);
  };
  const playB = (at: number, part: ScorePart, vv: Voice) => {
    const s = song.bars[at].start;
    const up = { ...vv, anchor: vv.anchor + 3 };
    playPhrase(song, part, bTune[0], s, up, 2);
    playPhrase(song, part, bTune[0], s + 8, up, 2);
    playPhrase(song, part, bTune[1], s + 16, up, 2);
    playPhrase(song, part, bTune[2], s + 24, vv, 2);
  };

  const intro = song.addBars(parseChart("ii7 V7 | ii7 V7"), "intro");
  const a1 = song.addBars(a, "A");
  const a2 = song.addBars(a, "A");
  const b1 = song.addBars(b, "B");
  const a3 = song.addBars(a, "A");
  const b2 = song.addBars(b, "B");
  const a4 = song.addBars(aClose, "A");
  const total = song.bars.length;

  playA(a1, melody, v);
  playA(a2, melody, v);
  playB(b1, melody, v);
  playA(a3, melody, v);
  // The piano takes the bridge the second time, the horn comes back for the last A
  const pianoLead = song.part("piano lead", "piano", 0.85, 0.15, 0.45);
  const pv: Voice = { low: 64, high: 86, anchor: 74, vel: 0.7, legato: 1, chromatic: 0.1 };
  playB(b2, pianoLead, pv);
  playA(a4, melody, v);

  holdChords(song, piano, intro, total - intro - 1, 0.38, 50, true, 0.05);
  // Little rolled answers in the gaps
  for (let i = a1; i < total - 1; i += 2) {
    if (!chance(r, 0.4)) continue;
    const s = song.bars[i + 1]?.start;
    if (s === undefined) continue;
    const { chord } = song.chordAt(s + 2.01);
    const tones = tonesBetween(chord, key, TONES[chord.quality], 70, 88);
    for (let k = 0; k < 4; k++)
      song.note(fills, s + 2 + k * song.swing * 0.5, 1.2, tones[k % tones.length] ?? 76, 0.35);
  }
  twoFeel(song, bassPart, intro, a3 - intro, 0.75);
  walk(song, bassPart, a3, total - a3 - 1, 0.7);
  sweepDrums(song, a1, total - a1 - 1);
  finalChord(song, piano, total - 1, 0.45, true);
  song.note(
    bassPart,
    song.bars[total - 1].start,
    6,
    nearest(tonesBetween(song.bars[total - 1].chords[0].chord, key, [0], 28, 40), 34),
    0.8,
  );
  const title = spec.title ?? `Ballad ${spec.seed}`;
  return {
    score: song.score(title, { size: 0.6, damp: 0.45 }, { from: song.bars[total - 3].start, factor: 0.65 }),
    style: "ballad",
    key: keyName(key, false),
    bpm,
    lead,
  };
}

const MINOR_CHARTS = [
  // A minor blues
  "i7 | iv7 | i7 | i7 | iv7 | iv7 | i7 | i7 | bVI7 | V7b9 | i7 | V7b9",
  "i7 | i7 | i7 | i7 | iv7 | iv7 | i7 | i7 | iiø7 | V7b9 | i7 bVI7 | iiø7 V7b9",
  // Sixteen bars, minor
  "i7 | i7 | iv7 | iv7 | iiø7 | V7b9 | i7 | i7 | bVI7 | bVI7 | iiø7 | V7b9 | i7 | iv7 | iiø7 V7b9 | i7",
];

function jazz(r: Rand, spec: SongSpec): ComposedSong {
  const key = spec.key ?? pick(r, [0, 5, 2, 7, 9]);
  const bpm = spec.bpm ?? Math.round(between(r, 104, 138));
  const song = new Song(r, key, bpm, 4, 0.62);
  const chart = parseChart(pick(r, MINOR_CHARTS));
  const lead: InstrumentId = pick(r, ["vibes", "sax", "trumpet"], [3, 1.5, 1]);
  const melody = song.part("lead", lead, lead === "vibes" ? 1.25 : 1, -0.25, 0.35);
  const piano = song.part("piano", "piano", 0.75, 0.25, 0.3);
  const bassPart = song.part("bass", "bass", 1.1, 0, 0.1);
  const range =
    lead === "sax"
      ? { low: 50, high: 72, anchor: 60 }
      : lead === "vibes"
        ? { low: 60, high: 84, anchor: 70 }
        : { low: 60, high: 80, anchor: 68 };
  const v: Voice = { ...range, vel: 0.85, legato: 0.9, chromatic: 0.25 };
  const shape: PhraseShape = {
    cells: SWING_CELLS,
    perBeat: 2,
    beats: 8,
    endMin: 2,
    endMax: 3.5,
    restAfter: 1.5,
    lateStart: 0.4,
  };
  const call = makePhrase(r, shape);
  const answer = makeCadence(r, { ...shape, beats: 16, endMax: 6 });
  const other = makePhrase(r, shape);
  const playHead = (at: number) => {
    const s = song.bars[at].start;
    const n = chart.length;
    // Call, call again (over the next chords), then the answer
    playPhrase(song, melody, call, s, v, 2);
    playPhrase(song, melody, call, s + 16, v, 2);
    if (n === 16) {
      playPhrase(song, melody, other, s + 32, v, 2);
      playPhrase(song, melody, call, s + 48, v, 2);
    } else playPhrase(song, melody, answer, s + 32, v, 2);
  };

  const intro = song.addBars(parseChart("i7 | i7 | iiø7 | V7b9"), "intro");
  const heads = [song.addBars(chart, "head"), song.addBars(chart, "head")];
  const solos = [song.addBars(chart, "solo"), song.addBars(chart, "solo"), song.addBars(chart, "solo")];
  const last = song.addBars(chart, "head");
  const tag = song.addBars(parseChart("iiø7 V7b9 | i7 | i7"), "tag");
  const total = song.bars.length;

  playHead(heads[0]);
  playHead(heads[1]);
  const soloVoice: Voice = { ...v, vel: 0.75 };
  playSolo(song, melody, solos[0], chart.length * 2, soloVoice);
  const pianoSolo = song.part("piano solo", "piano", 0.85, 0.2, 0.3);
  playSolo(song, pianoSolo, solos[2], chart.length, {
    low: 62,
    high: 86,
    anchor: 72,
    vel: 0.7,
    legato: 0.85,
    chromatic: 0,
  });
  playHead(last);
  song.note(
    melody,
    song.bars[tag + 1].start,
    8,
    nearest(tonesBetween(chart[0][0].chord, key, [0, 7], v.low, v.high), v.anchor),
    0.8,
  );

  comp(song, piano, intro, solos[2] - intro, 0.42);
  comp(song, piano, solos[2], chart.length, 0.28);
  comp(song, piano, last, total - last - 2, 0.42);
  walk(song, bassPart, intro, total - intro - 2, 0.85);
  swingDrums(song, intro, total - intro - 2, true, 0.85);
  // Cool jazz: a rim click on four now and then
  const rim = song.part("rim", "rim", 0.35, -0.2, 0.2);
  for (let i = heads[0]; i < total - 2; i++) if (chance(r, 0.5)) song.note(rim, song.bars[i].start + 3, 0.1, 0, 0.5);
  finalChord(song, piano, total - 2, 0.4, true);
  song.note(
    bassPart,
    song.bars[total - 2].start,
    6,
    nearest(tonesBetween(chart[0][0].chord, key, [0], 28, 40), 33),
    0.85,
  );
  const title = spec.title ?? `Jazz ${spec.seed}`;
  return {
    score: song.score(title, { size: 0.55, damp: 0.55 }, { from: song.bars[tag].start, factor: 0.7 }),
    style: "jazz",
    key: keyName(key, true),
    bpm,
    lead,
  };
}

const TANGO_A = [
  "i | i | V7 | V7 | V7 | V7 | i | i | iv | iv | i | i | V7 | V7 | i | i",
  "i | i | iv | V7 | V7 | V7 | i | i7 | iv | iv | i | bVI7 | V7 | V7 | i | V7",
  "i | V7 | V7 | i | i | iv | V7 | i | bVI | bVI | iv | i | iiø7 | V7 | i | i",
];
const TANGO_B = [
  "bIII | bIII | bVII7 | bVII7 | bVII7 | bVII7 | bIII | bIII | iv | iv | i | i | V7 | V7 | i | V7",
  "iv | iv | bVII7 | bVII7 | bIII | bIII | bVI | V7 | iv | iv | i | i | iiø7 | V7 | i | V7",
];

/** The tango's bass: habanera on each half bar (dotted eighth, sixteenth, eighth). */
function tangoBass(song: Song, p: ScorePart, fromBar: number, bars: number): void {
  let prev = 38;
  for (let b = fromBar; b < fromBar + bars; b++) {
    const bar = song.bars[b];
    for (const half of [0, 2]) {
      const { chord } = song.chordAt(bar.start + half + 0.01);
      const root = nearest(tonesBetween(chord, song.key, [0], 31, 45), prev);
      const fifth = nearest(tonesBetween(chord, song.key, [7], 28, 50), root - 3);
      const tone = half === 0 ? root : fifth;
      song.note(p, bar.start + half, 0.7, tone, 0.9, 0.004);
      song.note(p, bar.start + half + 0.75, 0.22, tone, 0.6, 0.004);
      song.note(p, bar.start + half + 1, 0.45, tone, 0.75, 0.004);
      prev = root;
    }
  }
}

/** Short chords on every beat, accents on one and three. */
function marcato(song: Song, p: ScorePart, fromBar: number, bars: number, vel: number): void {
  let previous: number[] | null = null;
  for (let b = fromBar; b < fromBar + bars; b++) {
    const bar = song.bars[b];
    for (let k = 0; k < song.beatsPerBar; k++) {
      const { chord } = song.chordAt(bar.start + k + 0.01);
      const notes = voice(chord, song.key, previous, 55, false);
      previous = notes;
      for (const n of notes) song.note(p, bar.start + k, 0.3, n, vel * (k % 2 === 0 ? 1 : 0.7), 0.004);
    }
  }
}

function tango(r: Rand, spec: SongSpec): ComposedSong {
  const key = spec.key ?? pick(r, [9, 4, 2, 7, 0]);
  const bpm = spec.bpm ?? Math.round(between(r, 104, 122));
  const song = new Song(r, key, bpm, 4, 0.5);
  const a = parseChart(pick(r, TANGO_A));
  const b = parseChart(pick(r, TANGO_B));
  const accordion = song.part("accordion", "accordion", 1, -0.25, 0.3);
  const violin = song.part("violin", "violin", 0.9, 0.3, 0.4);
  const piano = song.part("piano", "piano", 0.95, 0.15, 0.25);
  const bassPart = song.part("bass", "bass", 1.05, 0, 0.1);
  const minorKey = [0, 2, 3, 5, 7, 8, 11];
  const v: Voice = { low: 57, high: 81, anchor: 69, vel: 0.85, legato: 0.92, chromatic: 0.25, keyScale: minorKey };
  const shape: PhraseShape = {
    cells: TANGO_CELLS,
    perBeat: 4,
    beats: 16,
    endMin: 3,
    endMax: 5,
    restAfter: 1,
    lateStart: 0.5,
  };
  const aTune = [makePhrase(r, shape), makePhrase(r, shape), makeCadence(r, shape)];
  const bTune = [makePhrase(r, shape), makeCadence(r, shape)];
  const playA = (at: number, part: ScorePart, vv: Voice) => {
    const s = song.bars[at].start;
    playPhrase(song, part, aTune[0], s, vv, 4);
    playPhrase(song, part, aTune[1], s + 16, vv, 4);
    playPhrase(song, part, aTune[0], s + 32, vv, 4);
    playPhrase(song, part, aTune[2], s + 48, vv, 4);
  };
  const playB = (at: number, part: ScorePart, vv: Voice) => {
    const s = song.bars[at].start;
    playPhrase(song, part, bTune[0], s, vv, 4);
    playPhrase(song, part, bTune[1], s + 16, vv, 4);
    playPhrase(song, part, bTune[0], s + 32, vv, 4);
    playPhrase(song, part, bTune[1], s + 48, vv, 4);
  };

  const intro = song.addBars(parseChart("i | i | V7 | V7"), "intro");
  const a1 = song.addBars(a, "A");
  const b1 = song.addBars(b, "B");
  const a2 = song.addBars(a, "A");
  const b2 = song.addBars(b, "B");
  const end = song.addBars(parseChart("V7 | i"), "end");
  const total = song.bars.length;

  playA(a1, accordion, v);
  playB(b1, violin, { ...v, low: 62, high: 86, anchor: 74, vel: 0.8 });
  // The second time: violin with the accordion an octave down, a long answer
  playA(a2, violin, { ...v, low: 62, high: 86, anchor: 74, vel: 0.75 });
  playA(a2, accordion, { ...v, low: 50, high: 74, anchor: 62, vel: 0.6 });
  playB(b2, accordion, v);

  marcato(song, piano, intro, total - intro - 1, 0.42);
  tangoBass(song, bassPart, intro, total - intro - 1);
  // The tango's ending: "chan-chan", dominant then tonic, short
  const e = song.bars[end + 1].start;
  const tonic = voice(song.bars[end + 1].chords[0].chord, key, null, 55, false);
  for (const n of tonic) song.note(piano, e, 0.4, n, 0.8, 0);
  song.note(bassPart, e, 0.4, nearest(tonesBetween(song.bars[end + 1].chords[0].chord, key, [0], 28, 40), 33), 1, 0);
  song.note(
    accordion,
    e,
    0.45,
    nearest(tonesBetween(song.bars[end + 1].chords[0].chord, key, [0], 57, 76), 69),
    0.9,
    0,
  );
  const title = spec.title ?? `Tango ${spec.seed}`;
  return {
    score: song.score(title, { size: 0.4, damp: 0.5 }),
    style: "tango",
    key: keyName(key, true),
    bpm,
    lead: "accordion",
  };
}

const WALTZ_CHARTS = [
  "i | i | iv | iv | V7 | V7 | i | i | i | i7 | iv | iv | i | V7 | i | i",
  "i | iv | V7 | i | bVI | iv | V7 | V7 | i | iv | bVII7 | bIII | bVI | V7 | i | i",
];

function waltz(r: Rand, spec: SongSpec): ComposedSong {
  const key = spec.key ?? pick(r, [2, 9, 4, 7]);
  const bpm = spec.bpm ?? Math.round(between(r, 120, 150));
  const song = new Song(r, key, bpm, 3, 0.5);
  const chart = parseChart(pick(r, WALTZ_CHARTS), 3);
  const lead: InstrumentId = pick(r, ["accordion", "violin", "clarinet"]);
  const melody = song.part("lead", lead, 1, -0.2, 0.4);
  const second = song.part("second", lead === "violin" ? "accordion" : "violin", 0.8, 0.3, 0.45);
  const piano = song.part("piano", "piano", 0.6, 0.15, 0.3);
  const bassPart = song.part("bass", "bass", 1, 0, 0.1);
  const minorKey = [0, 2, 3, 5, 7, 8, 11];
  const v: Voice = { low: 57, high: 81, anchor: 69, vel: 0.8, legato: 0.95, chromatic: 0.15, keyScale: minorKey };
  const shape: PhraseShape = {
    cells: BALLAD_CELLS,
    perBeat: 2,
    beats: 12,
    endMin: 3,
    endMax: 5,
    restAfter: 1,
    lateStart: 0.4,
  };
  const tune = [makePhrase(r, shape), makePhrase(r, shape), makeCadence(r, shape)];
  const play = (at: number, part: ScorePart, vv: Voice) => {
    const s = song.bars[at].start;
    playPhrase(song, part, tune[0], s, vv, 2);
    playPhrase(song, part, tune[1], s + 12, vv, 2);
    playPhrase(song, part, tune[0], s + 24, vv, 2);
    playPhrase(song, part, tune[2], s + 36, vv, 2);
  };
  const intro = song.addBars(parseChart("i | i | V7 | V7", 3), "intro");
  const parts = Array.from({ length: 6 }, () => song.addBars(chart, "A"));
  const end = song.addBars(parseChart("i", 3), "end");
  play(parts[0], melody, v);
  play(parts[1], melody, v);
  play(parts[2], second, { ...v, low: 62, high: 86, anchor: 74 });
  // A quieter pass: the piano alone takes the tune
  const pianoTune = song.part("piano tune", "piano", 0.9, -0.1, 0.4);
  play(parts[3], pianoTune, { ...v, low: 64, high: 86, anchor: 74, vel: 0.65 });
  play(parts[4], second, { ...v, low: 62, high: 86, anchor: 74 });
  play(parts[5], melody, v);
  play(parts[5], second, { ...v, low: 50, high: 74, anchor: 62, vel: 0.5 });
  // Oom-pah-pah
  let prev = 38;
  let previous: number[] | null = null;
  for (let b = intro; b < end; b++) {
    const bar = song.bars[b];
    const { chord } = song.chordAt(bar.start + 0.01);
    const root = nearest(tonesBetween(chord, key, b % 2 === 0 ? [0] : [7], 31, 47), prev);
    song.note(bassPart, bar.start, 0.9, root, 0.85, 0.006);
    prev = root;
    const notes = voice(chord, key, previous, 55, false);
    previous = notes;
    for (const k of [1, 2]) for (const n of notes) song.note(piano, bar.start + k, 0.4, n, 0.4, 0.006);
  }
  finalChord(song, piano, end, 0.45, false, 55);
  song.note(bassPart, song.bars[end].start, 4, nearest(tonesBetween(chart[0][0].chord, key, [0], 28, 40), 33), 0.8);
  song.note(melody, song.bars[end].start, 4, nearest(tonesBetween(chart[0][0].chord, key, [0], 60, 76), 69), 0.7);
  const title = spec.title ?? `Waltz ${spec.seed}`;
  return {
    score: song.score(title, { size: 0.55, damp: 0.5 }, { from: song.bars[end - 2].start, factor: 0.7 }),
    style: "waltz",
    key: keyName(key, true),
    bpm,
    lead,
  };
}

const DRIFT_LOOPS = [
  "i | i | bVImaj7 | bVImaj7 | iv7 | iv7 | v7 | v7",
  "i7 | bIIImaj7 | iv7 | bVImaj7 | i7 | iv7 | bVII | bVII",
  "i | bVI | iv | v | i | bVI | bIII | bVII",
  "i | iv7 | i | bVImaj7 | iv7 | v7 | bVImaj7 | v7",
];

function drift(r: Rand, spec: SongSpec): ComposedSong {
  const key = spec.key ?? pick(r, [2, 9, 4, 0, 7]);
  const bpm = spec.bpm ?? Math.round(between(r, 56, 70));
  const song = new Song(r, key, bpm, 4, 0.5);
  const loop = parseChart(pick(r, DRIFT_LOOPS));
  const pad = song.part("strings", "strings", 0.45, 0, 0.7);
  const low = song.part("low", "strings", 0.6, 0, 0.6);
  const piano = song.part("piano", "piano", 1.3, -0.2, 0.75);
  const bell = song.part("bell", chance(r, 0.6) ? "bell" : "vibes", 1.1, 0.35, 0.8);
  const aeolian = [0, 2, 3, 5, 7, 8, 10];
  const v: Voice = { low: 62, high: 86, anchor: 72, vel: 0.6, legato: 1, chromatic: 0, keyScale: aeolian };
  const shape: PhraseShape = {
    cells: SPARSE_CELLS,
    perBeat: 2,
    beats: 16,
    endMin: 4,
    endMax: 7,
    restAfter: 2,
    lateStart: 0.6,
  };
  const motif = makePhrase(r, shape);
  const answer = makePhrase(r, shape);

  const start = song.addBars(loop.slice(0, 4), "intro");
  const passes = [
    song.addBars(loop, "loop"),
    song.addBars(loop, "loop"),
    song.addBars(loop, "loop"),
    song.addBars(loop, "loop"),
  ];
  const end = song.addBars(parseChart("i | i"), "end");
  const total = song.bars.length;

  holdChords(song, pad, start, total - start, 0.55, 55, false, 0);
  // A low drone on the chord roots, an octave down
  for (let b = start; b < total; b++) {
    const bar = song.bars[b];
    const root = nearest(tonesBetween(bar.chords[0].chord, key, [0], 36, 48), 40);
    song.note(low, bar.start, 4, root, 0.5, 0);
  }
  passes.forEach((at, i) => {
    const s = song.bars[at].start;
    if (i >= 1) playPhrase(song, piano, motif, s, v, 2);
    if (i >= 1) playPhrase(song, piano, answer, s + 16, v, 2);
    if (i === 2 || i === 3) {
      // Bells echo the piano's notes, later and higher
      for (const n of piano.notes.filter((x) => x.beat >= s && x.beat < s + 32 && chance(r, 0.35))) {
        song.note(bell, n.beat + 1.5, 2, n.pitch + 12, 0.45);
      }
    }
  });
  const last = song.bars[end].start;
  song.note(piano, last, 8, nearest(tonesBetween(loop[0][0].chord, key, [0], 60, 72), 64), 0.5);
  const title = spec.title ?? `Drift ${spec.seed}`;
  return {
    score: song.score(title, { size: 0.9, damp: 0.35 }),
    style: "drift",
    key: keyName(key, true),
    bpm,
    lead: "piano",
  };
}

const TENSION_LOOPS = ["i | i | bII | i | iv | bII | V7b9 | V7b9", "i | bVI | i | bII | i | iv | iiø7 | V7b9"];

function tension(r: Rand, spec: SongSpec): ComposedSong {
  const key = spec.key ?? pick(r, [4, 9, 2, 5]);
  const bpm = spec.bpm ?? Math.round(between(r, 84, 100));
  const song = new Song(r, key, bpm, 4, 0.5);
  const loop = parseChart(pick(r, TENSION_LOOPS));
  const pulse = song.part("pulse", "bass", 1, 0, 0.15);
  const pad = song.part("strings", "strings", 0.75, 0, 0.6);
  const high = song.part("high", "violin", 0.45, 0.3, 0.7);
  const piano = song.part("piano", "piano", 0.8, -0.25, 0.55);
  const bell = song.part("bell", "bell", 0.9, 0.35, 0.8);
  const kick = song.part("kick", "kick", 0.4, 0, 0.2);
  const rim = song.part("rim", "rim", 0.3, -0.3, 0.4);
  const intro = song.addBars(loop.slice(0, 2), "intro");
  const passes = Array.from({ length: 7 }, () => song.addBars(loop, "loop"));
  const total = song.bars.length;
  holdChords(song, pad, intro, total - intro, 0.5, 52, false, 0);
  for (let b = intro; b < total; b++) {
    const bar = song.bars[b];
    const { chord } = song.chordAt(bar.start + 0.01);
    const root = nearest(tonesBetween(chord, key, [0], 28, 40), 33);
    // Eighth-note pulse, a heartbeat on the kick
    for (let k = 0; k < 8; k++) song.note(pulse, bar.start + k / 2, 0.35, root, k % 2 === 0 ? 0.7 : 0.45, 0.004);
    if (b >= passes[0]) {
      song.note(kick, bar.start, 0.3, 0, 0.6, 0);
      song.note(kick, bar.start + 0.4, 0.3, 0, 0.35, 0);
    }
    if (b >= passes[1])
      for (let k = 0; k < 4; k++) if (chance(r, 0.5)) song.note(rim, bar.start + k + 0.5, 0.1, 0, 0.4);
    // A cluster now and then, a half step rubbing
    if (b >= passes[0] && chance(r, 0.3)) {
      const t = tonesBetween(chord, key, TONES[chord.quality], 48, 64);
      const n = t[Math.floor(r() * t.length)] ?? 55;
      for (const x of [n, n + 1, n + 6])
        song.note(piano, bar.start + 2 + song.slotBeat(Math.floor(r() * 4), 2), 1.5, x, 0.5);
    }
  }
  passes.forEach((at, i) => {
    // The high strings and bells come in on the third pass, and rest on the fifth
    if (i < 2 || i === 4) return;
    for (let k = 0; k < 8; k += 2) {
      const s = song.bars[at + k].start;
      const { chord } = song.chordAt(s + 0.01);
      const n = nearest(tonesBetween(chord, key, [0, 7], 74, 90), 81);
      song.note(high, s, 7.5, n, 0.6);
      song.note(high, s + 4, 3.5, n + 1, 0.5);
    }
    for (let k = 0; k < 8; k++) {
      if (!chance(r, 0.4)) continue;
      const s = song.bars[at + k].start + 3;
      song.note(bell, s, 2, nearest(tonesBetween(song.chordAt(s).chord, key, [0, 3, 7], 72, 92), 80), 0.4);
    }
  });
  const title = spec.title ?? `Tension ${spec.seed}`;
  return {
    score: song.score(title, { size: 0.75, damp: 0.4 }),
    style: "tension",
    key: keyName(key, true),
    bpm,
    lead: "violin",
  };
}
