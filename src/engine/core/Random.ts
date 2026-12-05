/**
 * Small deterministic random helpers shared by the game, its tools and the
 * engine candidates: the same seed or place always gives the same number, so
 * generated media, maps and crowds come out the same on every run.
 */

/** Mulberry32: a seeded generator of numbers in [0, 1). */
export function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The classic sine hash of one number, in [0, 1): cheap noise for shaders' CPU twins and flicker. */
export function hash01(x: number): number {
  const s = Math.sin(x * 12.9898) * 43758.5453;
  return s - Math.floor(s);
}

/** A number in [0, 1) fixed by a place on a grid (coordinates are rounded first). */
export function placeHash01(x: number, y: number): number {
  return ((Math.imul(Math.round(x), 73856093) ^ Math.imul(Math.round(y), 19349663)) >>> 0) / 4294967296;
}
