/**
 * The music generator: chords parse, voicings move smoothly, a style and
 * seed is always the same song, every style writes a song of a sensible
 * length, the renderer makes finite, normalised samples.
 */

import { describe, expect, it } from "vitest";
import { compose, MUSIC_STYLES } from "../Composer";
import { beatClock, renderScore } from "../Renderer";
import { parseChart, parseNumeral, voice } from "../Theory";

describe("theory", () => {
  it("reads Roman numerals", () => {
    expect(parseNumeral("ii7")).toEqual({ root: 2, quality: "m7" });
    expect(parseNumeral("V7b9")).toEqual({ root: 7, quality: "7b9" });
    expect(parseNumeral("bVImaj7")).toEqual({ root: 8, quality: "maj7" });
    expect(parseNumeral("#iv°7")).toEqual({ root: 6, quality: "dim7" });
    expect(parseNumeral("iiø7")).toEqual({ root: 2, quality: "m7b5" });
    expect(parseNumeral("i")).toEqual({ root: 0, quality: "m" });
  });

  it("splits a bar's beats between its chords", () => {
    const chart = parseChart("I6 | ii7 V7");
    expect(chart).toHaveLength(2);
    expect(chart[1].map((c) => c.beats)).toEqual([2, 2]);
  });

  it("voices chords near the last one, in range", () => {
    const a = voice(parseNumeral("ii7"), 0, null, 50);
    const b = voice(parseNumeral("V7"), 0, a, 50);
    expect(a[0]).toBeGreaterThanOrEqual(50);
    expect(Math.abs(b[0] - a[0])).toBeLessThanOrEqual(7);
  });
});

describe("composer", () => {
  it("writes the same song for the same style and seed", () => {
    expect(compose({ style: "swing", seed: 9 })).toEqual(compose({ style: "swing", seed: 9 }));
    expect(compose({ style: "swing", seed: 9 })).not.toEqual(compose({ style: "swing", seed: 10 }));
  });

  it.each(MUSIC_STYLES)("writes a %s song of one to four minutes", (style) => {
    for (const seed of [1, 2, 3]) {
      const song = compose({ style, seed });
      const seconds = beatClock(song.score)(song.score.beats);
      expect(seconds).toBeGreaterThan(60);
      expect(seconds).toBeLessThan(240);
      for (const p of song.score.parts) {
        for (const n of p.notes) {
          expect(Number.isFinite(n.beat) && n.beat >= 0).toBe(true);
          expect(n.pitch).toBeGreaterThanOrEqual(0);
          expect(n.pitch).toBeLessThanOrEqual(108);
        }
      }
    }
  });
});

describe("renderer", () => {
  it("makes finite samples, never over full scale", () => {
    const song = compose({ style: "jazz", seed: 3 });
    // Only the first bars, to keep the test quick
    const score = {
      ...song.score,
      beats: 16,
      ritardando: undefined,
      parts: song.score.parts.map((p) => ({ ...p, notes: p.notes.filter((n) => n.beat < 16) })),
    };
    const out = renderScore(score, { rate: 16000, medium: "radio" });
    let peak = 0;
    for (const x of out.left) {
      expect(Number.isFinite(x)).toBe(true);
      peak = Math.max(peak, Math.abs(x));
    }
    expect(peak).toBeGreaterThan(0.3);
    expect(peak).toBeLessThanOrEqual(0.9);
  });
});
