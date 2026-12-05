/**
 * The music theory the composer needs: chords written as Roman numerals
 * against a key ("ii7", "V7", "bVI7", "#iv°7"), their tones, the scale a
 * melody may use over each, and piano voicings that move as little as
 * possible from one chord to the next.
 */

export type Quality = "maj" | "maj7" | "6" | "7" | "9" | "7b9" | "m" | "m7" | "m6" | "mmaj7" | "m7b5" | "dim7";

export interface Chord {
  /** Root as semitones above the key's tonic, 0..11. */
  root: number;
  quality: Quality;
}

/** A chord and how many beats it lasts. */
export interface ChordSpan {
  chord: Chord;
  beats: number;
}

const DEGREE: Record<string, number> = { i: 0, ii: 2, iii: 4, iv: 5, v: 7, vi: 9, vii: 11 };

/**
 * A chord from a Roman numeral: optional b or #, the numeral (upper case
 * major, lower case minor), then a suffix: "", "6", "7", "9", "maj7",
 * "7b9", "°7" or "dim7", "ø7" or "m7b5", "maj7" on a lower-case numeral
 * for minor-major.
 */
export function parseNumeral(text: string): Chord {
  const m = /^([b#]?)([ivIV]+)(.*)$/.exec(text.trim());
  if (!m) throw new Error(`Not a chord numeral: ${text}`);
  const shift = m[1] === "b" ? -1 : m[1] === "#" ? 1 : 0;
  const numeral = m[2];
  const degree = DEGREE[numeral.toLowerCase()];
  if (degree === undefined) throw new Error(`Not a chord numeral: ${text}`);
  const minor = numeral === numeral.toLowerCase();
  const suffix = m[3];
  let quality: Quality;
  if (suffix === "°7" || suffix === "dim7") quality = "dim7";
  else if (suffix === "ø7" || suffix === "m7b5") quality = "m7b5";
  else if (minor) {
    quality = suffix === "7" ? "m7" : suffix === "6" ? "m6" : suffix === "maj7" ? "mmaj7" : "m";
  } else {
    quality =
      suffix === "7"
        ? "7"
        : suffix === "9"
          ? "9"
          : suffix === "7b9"
            ? "7b9"
            : suffix === "6"
              ? "6"
              : suffix === "maj7"
                ? "maj7"
                : "maj";
  }
  return { root: (((degree + shift) % 12) + 12) % 12, quality };
}

/**
 * A chart from text: bars split by "|", chords in a bar by spaces sharing
 * the bar's beats evenly ("ii7 V7" is two beats each in 4/4).
 */
export function parseChart(text: string, beatsPerBar = 4): ChordSpan[][] {
  return text
    .split("|")
    .map((bar) => bar.trim())
    .filter((bar) => bar.length > 0)
    .map((bar) => {
      const names = bar.split(/\s+/);
      return names.map((name) => ({ chord: parseNumeral(name), beats: beatsPerBar / names.length }));
    });
}

/** Chord tones as semitones above the root. */
export const TONES: Record<Quality, number[]> = {
  maj: [0, 4, 7],
  maj7: [0, 4, 7, 11],
  "6": [0, 4, 7, 9],
  "7": [0, 4, 7, 10],
  "9": [0, 4, 7, 10, 14],
  "7b9": [0, 4, 7, 10, 13],
  m: [0, 3, 7],
  m7: [0, 3, 7, 10],
  m6: [0, 3, 7, 9],
  mmaj7: [0, 3, 7, 11],
  m7b5: [0, 3, 6, 10],
  dim7: [0, 3, 6, 9],
};

/** The scale a line may walk over the chord, semitones above the root. */
export const SCALES: Record<Quality, number[]> = {
  maj: [0, 2, 4, 5, 7, 9, 11],
  maj7: [0, 2, 4, 5, 7, 9, 11],
  "6": [0, 2, 4, 5, 7, 9, 11],
  "7": [0, 2, 4, 5, 7, 9, 10],
  "9": [0, 2, 4, 5, 7, 9, 10],
  "7b9": [0, 1, 4, 5, 7, 8, 10],
  m: [0, 2, 3, 5, 7, 8, 10],
  m7: [0, 2, 3, 5, 7, 9, 10],
  m6: [0, 2, 3, 5, 7, 9, 11],
  mmaj7: [0, 2, 3, 5, 7, 9, 11],
  m7b5: [0, 1, 3, 5, 6, 8, 10],
  dim7: [0, 2, 3, 5, 6, 8, 9, 11],
};

/** Notes a melody likes to land on (colour tones), semitones above the root. */
export const LANDING: Record<Quality, number[]> = {
  maj: [4, 7, 0, 9],
  maj7: [4, 11, 7, 14],
  "6": [4, 9, 7, 14],
  "7": [4, 10, 14, 9],
  "9": [4, 10, 14, 9],
  "7b9": [4, 10, 13, 7],
  m: [3, 7, 0],
  m7: [3, 10, 7, 14],
  m6: [3, 9, 7, 14],
  mmaj7: [3, 11, 7, 14],
  m7b5: [3, 6, 10, 0],
  dim7: [0, 3, 6, 9],
};

/** Rootless piano voicings (two shapes each), semitones above the root. */
const ROOTLESS: Record<Quality, number[][]> = {
  maj: [
    [4, 7, 12, 14],
    [7, 12, 16],
  ],
  maj7: [
    [4, 7, 11, 14],
    [11, 14, 16, 19],
  ],
  "6": [
    [4, 7, 9, 14],
    [9, 14, 16, 19],
  ],
  "7": [
    [4, 9, 10, 14],
    [10, 14, 16, 21],
  ],
  "9": [
    [4, 9, 10, 14],
    [10, 14, 16, 21],
  ],
  "7b9": [
    [4, 9, 10, 13],
    [10, 13, 16, 21],
  ],
  m: [
    [3, 7, 12, 14],
    [7, 12, 15],
  ],
  m7: [
    [3, 7, 10, 14],
    [10, 14, 15, 19],
  ],
  m6: [
    [3, 7, 9, 14],
    [9, 14, 15, 19],
  ],
  mmaj7: [
    [3, 7, 11, 14],
    [11, 14, 15, 19],
  ],
  m7b5: [
    [3, 6, 10, 12],
    [10, 12, 15, 18],
  ],
  dim7: [
    [0, 3, 6, 9],
    [3, 6, 9, 12],
  ],
};

/** Plain close voicings with the root (for tango, waltz, the score). */
const ROOTED: Record<Quality, number[]> = {
  maj: [0, 4, 7],
  maj7: [0, 4, 7, 11],
  "6": [0, 4, 7, 9],
  "7": [0, 4, 7, 10],
  "9": [0, 4, 10, 14],
  "7b9": [0, 4, 10, 13],
  m: [0, 3, 7],
  m7: [0, 3, 7, 10],
  m6: [0, 3, 7, 9],
  mmaj7: [0, 3, 7, 11],
  m7b5: [0, 3, 6, 10],
  dim7: [0, 3, 6, 9],
};

function centre(notes: number[]): number {
  return notes.reduce((a, b) => a + b, 0) / notes.length;
}

/**
 * The voicing of the chord (MIDI notes) nearest to the previous one, with
 * its lowest note between `low` and `low + 12`.
 */
export function voice(
  chord: Chord,
  /** The key's tonic as a pitch class, 0 (C) .. 11. */
  key: number,
  previous: number[] | null,
  low = 50,
  rootless = true,
): number[] {
  const shapes = rootless ? ROOTLESS[chord.quality] : [ROOTED[chord.quality]];
  const root = (key + chord.root) % 12;
  let best: number[] = [];
  let bestCost = Number.POSITIVE_INFINITY;
  for (const shape of shapes) {
    for (let octave = -2; octave <= 8; octave++) {
      const notes = shape.map((s) => root + s + octave * 12);
      const bottom = notes[0];
      if (bottom < low || bottom >= low + 12) continue;
      let cost = 0;
      if (previous && previous.length > 0) {
        cost = Math.abs(centre(notes) - centre(previous));
        for (const n of notes) cost += 0.3 * Math.min(...previous.map((p) => Math.abs(p - n)));
      } else cost = Math.abs(centre(notes) - (low + 8));
      if (cost < bestCost) {
        bestCost = cost;
        best = notes;
      }
    }
  }
  return best;
}

/** The MIDI notes of the scale over the chord between low and high. */
export function scaleNotes(chord: Chord, key: number, low: number, high: number): number[] {
  const root = key + chord.root;
  const set = new Set(SCALES[chord.quality].map((s) => (s + root) % 12));
  const out: number[] = [];
  for (let n = low; n <= high; n++) if (set.has(((n % 12) + 12) % 12)) out.push(n);
  return out;
}

/** The MIDI notes of the given intervals over the chord's root between low and high. */
export function tonesBetween(chord: Chord, key: number, intervals: number[], low: number, high: number): number[] {
  const root = key + chord.root;
  const set = new Set(intervals.map((s) => (((s + root) % 12) + 12) % 12));
  const out: number[] = [];
  for (let n = low; n <= high; n++) if (set.has(((n % 12) + 12) % 12)) out.push(n);
  return out;
}

/** The one of `notes` nearest `target` (ties go down). */
export function nearest(notes: number[], target: number): number {
  let best = notes[0];
  for (const n of notes) if (Math.abs(n - target) < Math.abs(best - target)) best = n;
  return best;
}
