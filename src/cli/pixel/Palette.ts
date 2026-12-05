/**
 * Palettes as named colour ramps. A ramp runs dark to light (usually 4-6
 * steps), and generators paint with ramp names and steps ("cloth", 2) rather
 * than raw colours. Swapping one palette for another with the same ramp names
 * recolours everything drawn with it, which is how a palette swap works.
 *
 * Ramps are generated the way pixel artists build them by hand: lightness
 * climbs in even steps, saturation peaks in the middle, and the hue shifts
 * towards blue/purple in the shadows and towards yellow in the highlights,
 * so shading reads as light, not as "the same colour, darker".
 *
 * Colour matching works in OKLab, where distances follow perceived difference.
 */

import type { Rgb } from "../../engine/core/Color";

export type { Rgb };

export interface Palette {
  name: string;
  ramps: Record<string, Rgb[]>;
}

/** Hue (degrees), saturation and lightness (0..1) to 0..255 RGB. */
export function hsl(h: number, s: number, l: number): Rgb {
  const hue = ((h % 360) + 360) % 360;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = l - c / 2;
  const [r, g, b] =
    hue < 60
      ? [c, x, 0]
      : hue < 120
        ? [x, c, 0]
        : hue < 180
          ? [0, c, x]
          : hue < 240
            ? [0, x, c]
            : hue < 300
              ? [x, 0, c]
              : [c, 0, x];
  return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)];
}

export interface RampSpec {
  /** Mid-tone hue, degrees. */
  hue: number;
  /** Peak saturation, 0..1. */
  saturation: number;
  /** Lightness of the darkest and lightest steps, 0..1. */
  dark?: number;
  light?: number;
  /** Steps, dark to light. */
  steps?: number;
  /** Degrees the hue turns across the ramp (shadows cool, lights warm). */
  shift?: number;
}

/** The hue a shadow drifts to (blue-violet) and a highlight drifts to (yellow). */
const COOL = 250;
const WARM = 60;

function towards(hue: number, target: number, amount: number): number {
  let delta = ((((target - hue) % 360) + 540) % 360) - 180;
  delta = Math.max(-Math.abs(amount), Math.min(Math.abs(amount), delta));
  return hue + delta;
}

/** A hue-shifted ramp, dark to light. */
export function ramp(spec: RampSpec): Rgb[] {
  const steps = spec.steps ?? 5;
  const dark = spec.dark ?? 0.14;
  const light = spec.light ?? 0.82;
  const shift = spec.shift ?? 24;
  const out: Rgb[] = [];
  for (let i = 0; i < steps; i++) {
    const t = steps === 1 ? 0.5 : i / (steps - 1);
    const l = dark + (light - dark) * t;
    // Saturation is strongest in the mid tones
    const s = spec.saturation * (0.62 + 0.38 * Math.sin(Math.PI * (0.15 + 0.7 * t)));
    const hue = t < 0.5 ? towards(spec.hue, COOL, shift * (1 - 2 * t)) : towards(spec.hue, WARM, shift * (2 * t - 1));
    out.push(hsl(hue, s, l));
  }
  return out;
}

/** Every colour of a palette, ramp by ramp. */
export function colorsOf(palette: Palette): Rgb[] {
  return Object.values(palette.ramps).flat();
}

/** A ramp, or a neutral grey ramp when the palette has no ramp of that name. */
export function rampOf(palette: Palette, name: string): Rgb[] {
  return palette.ramps[name] ?? palette.ramps.grey ?? ramp({ hue: 0, saturation: 0 });
}

/** Step `step` of a ramp, clamped to its ends. */
export function shade(palette: Palette, name: string, step: number): Rgb {
  const r = rampOf(palette, name);
  return r[Math.max(0, Math.min(r.length - 1, Math.round(step)))];
}

// ---------------------------------------------------------------------------
// OKLab matching
// ---------------------------------------------------------------------------

function linear(c: number): number {
  const v = c / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}

export function toOklab([r, g, b]: Rgb): [number, number, number] {
  const lr = linear(r);
  const lg = linear(g);
  const lb = linear(b);
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

/** Finds the nearest palette colour to any colour, with a cache. */
export class Matcher {
  private readonly labs: [number, number, number][];
  private readonly cache = new Map<number, number>();

  constructor(readonly colors: Rgb[]) {
    this.labs = colors.map(toOklab);
  }

  /** Index of the nearest colour. */
  index(rgb: Rgb): number {
    const key = (rgb[0] << 16) | (rgb[1] << 8) | rgb[2];
    const hit = this.cache.get(key);
    if (hit !== undefined) return hit;
    const [L, A, B] = toOklab(rgb);
    let best = 0;
    let bestDistance = Infinity;
    for (let i = 0; i < this.labs.length; i++) {
      const [l, a, b] = this.labs[i];
      // Lightness counts a little more: pixel art reads by value first
      const d = 1.4 * (L - l) ** 2 + (A - a) ** 2 + (B - b) ** 2;
      if (d < bestDistance) {
        bestDistance = d;
        best = i;
      }
    }
    this.cache.set(key, best);
    return best;
  }

  nearest(rgb: Rgb): Rgb {
    return this.colors[this.index(rgb)];
  }
}

/** 4x4 Bayer matrix, values 0..15. */
export const BAYER4 = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];

// ---------------------------------------------------------------------------
// Built-in palettes
// ---------------------------------------------------------------------------

/** The village palette: warm earth, cool shadows, 5-step ramps (17 ramps, 85 colours). */
export function villagePalette(): Palette {
  return {
    name: "village",
    ramps: {
      outline: [
        [20, 14, 24],
        [34, 26, 30],
      ],
      grey: ramp({ hue: 230, saturation: 0.08, dark: 0.12, light: 0.86 }),
      skin: ramp({ hue: 24, saturation: 0.55, dark: 0.3, light: 0.84, shift: 14 }),
      skin_dark: ramp({ hue: 20, saturation: 0.45, dark: 0.18, light: 0.6, shift: 14 }),
      hair_brown: ramp({ hue: 26, saturation: 0.45, dark: 0.1, light: 0.5 }),
      hair_blond: ramp({ hue: 42, saturation: 0.65, dark: 0.3, light: 0.78 }),
      hair_black: ramp({ hue: 250, saturation: 0.15, dark: 0.07, light: 0.35 }),
      hair_red: ramp({ hue: 14, saturation: 0.65, dark: 0.18, light: 0.6 }),
      cloth_red: ramp({ hue: 356, saturation: 0.55, dark: 0.16, light: 0.66 }),
      cloth_blue: ramp({ hue: 214, saturation: 0.5, dark: 0.14, light: 0.68 }),
      cloth_green: ramp({ hue: 110, saturation: 0.35, dark: 0.13, light: 0.62 }),
      cloth_purple: ramp({ hue: 280, saturation: 0.35, dark: 0.13, light: 0.66 }),
      cloth_cream: ramp({ hue: 44, saturation: 0.4, dark: 0.36, light: 0.9 }),
      leather: ramp({ hue: 28, saturation: 0.4, dark: 0.12, light: 0.5 }),
      gold: ramp({ hue: 44, saturation: 0.8, dark: 0.26, light: 0.78, shift: 16 }),
      grass: ramp({ hue: 96, saturation: 0.42, dark: 0.12, light: 0.6, shift: 30 }),
      leaf: ramp({ hue: 120, saturation: 0.38, dark: 0.08, light: 0.5, shift: 30 }),
      dirt: ramp({ hue: 30, saturation: 0.35, dark: 0.16, light: 0.62 }),
      stone: ramp({ hue: 220, saturation: 0.1, dark: 0.18, light: 0.78 }),
      wood: ramp({ hue: 26, saturation: 0.42, dark: 0.12, light: 0.56 }),
      roof_red: ramp({ hue: 6, saturation: 0.5, dark: 0.16, light: 0.58 }),
      roof_blue: ramp({ hue: 222, saturation: 0.38, dark: 0.14, light: 0.56 }),
      water: ramp({ hue: 196, saturation: 0.5, dark: 0.18, light: 0.74 }),
      light: ramp({ hue: 40, saturation: 0.95, dark: 0.45, light: 0.92, shift: 10 }),
    },
  };
}

/** The same ramp names, shifted to a cold night or winter mood. */
export function wintryPalette(): Palette {
  const base = villagePalette();
  const ramps: Record<string, Rgb[]> = {};
  for (const [name, colors] of Object.entries(base.ramps)) {
    ramps[name] = colors.map(([r, g, b]) => {
      const grey = (r + g + b) / 3;
      // Desaturate towards blue-grey, keep the light ramp warm (lamps)
      const k = name === "light" ? 0 : 0.7;
      return [
        Math.round(r * (1 - k) + grey * 0.78 * k),
        Math.round(g * (1 - k) + grey * 0.96 * k),
        Math.round(Math.min(255, b * (1 - k) + grey * 1.35 * k)),
      ];
    });
  }
  ramps.grass = ramp({ hue: 190, saturation: 0.12, dark: 0.3, light: 0.92 });
  ramps.leaf = ramp({ hue: 170, saturation: 0.16, dark: 0.12, light: 0.5 });
  return { name: "wintry", ramps };
}

/**
 * A generated palette: ramp hues spaced by the golden angle from a seed, so
 * every seed is a different but coherent set. Keeps the village palette's
 * ramp names, so any generator can use it.
 */
export function seededPalette(seed: number): Palette {
  const base = villagePalette();
  const golden = 137.508;
  let hue = (seed * 57.3) % 360;
  const ramps: Record<string, Rgb[]> = { outline: base.ramps.outline, grey: base.ramps.grey };
  for (const name of Object.keys(base.ramps)) {
    if (ramps[name]) continue;
    hue = (hue + golden) % 360;
    const keepHue = name.startsWith("skin") || name === "light";
    ramps[name] = keepHue
      ? base.ramps[name]
      : ramp({
          hue,
          saturation: name.startsWith("hair_black") || name === "stone" ? 0.12 : 0.48,
          dark: 0.12,
          light: 0.72,
        });
  }
  return { name: `seed${seed}`, ramps };
}

export const PALETTES: Record<string, () => Palette> = {
  village: villagePalette,
  wintry: wintryPalette,
};

/** A palette by name: a built-in one, or `seed<N>` for a generated one. */
export function paletteByName(name: string): Palette {
  const seed = /^seed(\d+)$/.exec(name);
  if (seed) return seededPalette(Number(seed[1]));
  const make = PALETTES[name];
  if (!make) throw new Error(`Unknown palette ${name} (have ${Object.keys(PALETTES).join(", ")}, seed<N>)`);
  return make();
}
