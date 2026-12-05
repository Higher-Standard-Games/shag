/**
 * Colour helpers on 0..255 RGB triples, shared by the media generators, the
 * map tools and the game: parse `#rrggbb`, scale and mix with clamping.
 */

/** A colour as 0..255 red, green, blue. */
export type Rgb = [number, number, number];
/** The same, for constant tables. */
export type ReadonlyRgb = readonly [number, number, number];

/** `#rrggbb` (the `#` is optional) as 0..255 RGB. */
export function hexRgb(value: string): Rgb {
  const n = Number.parseInt(value.replace("#", ""), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** Round and clamp one channel to 0..255. */
export function clampByte(v: number): number {
  return Math.max(0, Math.min(255, Math.round(v)));
}

/** Scale a colour's value (grime darkens, sun-bleach lightens), clamped to 0..255. */
export function shadeRgb(c: ReadonlyRgb, k: number): Rgb {
  return [clampByte(c[0] * k), clampByte(c[1] * k), clampByte(c[2] * k)];
}

/** `a` towards `b` by `t`, rounded and clamped to 0..255. */
export function mixRgb(a: ReadonlyRgb, b: ReadonlyRgb, t: number): Rgb {
  return [
    clampByte(a[0] + (b[0] - a[0]) * t),
    clampByte(a[1] + (b[1] - a[1]) * t),
    clampByte(a[2] + (b[2] - a[2]) * t),
  ];
}
