/**
 * The r_watercolor_* tuning cvars: one for every setting of
 * WatercolorPostProcess and of the flat tones (WashTonesPlugin), registered
 * by PostProcessingManager. Colours are "r g b" strings (0-1).
 */

import type { CvarOptions } from "../core/Cvar";
import { DEFAULT_WASH_TONES, type WashTonesSettings } from "./WashTonesPlugin";
import { DEFAULT_WATERCOLOR, type WatercolorSettings } from "./WatercolorPostProcess";
import { DEFAULT_PAINT, type PaintParams } from "./WatercolorTexturePainter";

type Rgb = [number, number, number];

interface Tunable {
  name: string;
  default: number | string;
  min?: number;
  max?: number;
  description: string;
}

/** A cvar for one number or colour of the painting pass. */
interface PaintCvar extends Tunable {
  key: keyof WatercolorSettings;
}

/** A cvar for one number of the flat tones; `index` picks an element of an array setting. */
interface ToneCvar extends Tunable {
  key: keyof WashTonesSettings;
  index?: number;
}

const rgb = (c: readonly number[]) => c.map((n) => String(n)).join(" ");
const w = DEFAULT_WATERCOLOR;
const t = DEFAULT_WASH_TONES;

export const WATERCOLOR_PAINT_CVARS: readonly PaintCvar[] = [
  {
    name: "r_watercolor_strength",
    key: "strength",
    default: w.strength,
    min: 0.1,
    max: 3,
    description: "How much pigment the paint carries",
  },
  {
    name: "r_watercolor_darkest",
    key: "darkest",
    default: w.darkest,
    min: 0.05,
    max: 6,
    description: "Pigment density the darkest wash rolls off toward",
  },
  {
    name: "r_watercolor_pigment",
    key: "pigment",
    default: w.pigment,
    min: 0,
    max: 1,
    description: "0 the scene's colours, 1 a single pigment (r_watercolor_pigment_color)",
  },
  {
    name: "r_watercolor_pigment_color",
    key: "pigmentColor",
    default: rgb(w.pigmentColor),
    description: 'The single pigment on paper, "r g b" (0-1)',
  },
  {
    name: "r_watercolor_paper_color",
    key: "paperColor",
    default: rgb(w.paperColor),
    description: 'Paper colour, "r g b" (0-1)',
  },
  {
    name: "r_watercolor_wobble",
    key: "wobble",
    default: w.wobble,
    min: 0,
    max: 10,
    description: "Hand tremor, pixels",
  },
  {
    name: "r_watercolor_wobble_scale",
    key: "wobbleScale",
    default: w.wobbleScale,
    min: 1,
    max: 300,
    description: "Size of the tremor's features, pixels",
  },
  {
    name: "r_watercolor_distance_fade",
    key: "distanceFade",
    default: w.distanceFade,
    min: 0,
    max: 1,
    description: "Distance thins the paint toward bare paper",
  },
  {
    name: "r_watercolor_sky_wash",
    key: "skyWash",
    default: w.skyWash,
    min: 0,
    max: 1,
    description: "How much of the sky's colour is painted",
  },
  {
    name: "r_watercolor_blur",
    key: "blur",
    default: w.blur,
    min: 0,
    max: 12,
    description: "Radius of the wash blur behind edges and bleeding, pixels",
  },
  {
    name: "r_watercolor_edge_darken",
    key: "edgeDarken",
    default: w.edgeDarken,
    min: 0,
    max: 4,
    description: "Pigment pooled along the dense side of wash edges",
  },
  {
    name: "r_watercolor_gaps",
    key: "gaps",
    default: w.gaps,
    min: 0,
    max: 2,
    description: "Paper showing between touching washes",
  },
  {
    name: "r_watercolor_bleed",
    key: "bleed",
    default: w.bleed,
    min: 0,
    max: 1,
    description: "Colour bleeding across depth edges",
  },
  {
    name: "r_watercolor_wet_edge",
    key: "wetEdge",
    default: w.wetEdge,
    min: 0,
    max: 2,
    description: "Thin, crisp line where a wash dried",
  },
  {
    name: "r_watercolor_grain",
    key: "grain",
    default: w.grain,
    min: 0,
    max: 1,
    description: "Pigment settling into the paper's grain",
  },
  {
    name: "r_watercolor_relief",
    key: "relief",
    default: w.relief,
    min: 0,
    max: 0.5,
    description: "Paper relief shading",
  },
  {
    name: "r_watercolor_paper_zoom",
    key: "paperZoom",
    default: w.paperZoom,
    min: 0.25,
    max: 8,
    description: "Paper texels per screen pixel",
  },
  {
    name: "r_watercolor_outline",
    key: "outline",
    default: w.outline,
    min: 0,
    max: 1,
    description: "Strength of the ink outline",
  },
  {
    name: "r_watercolor_outline_width",
    key: "outlineWidth",
    default: w.outlineWidth,
    min: 0.25,
    max: 6,
    description: "Ink outline width, pixels",
  },
  {
    name: "r_watercolor_outline_wobble",
    key: "outlineWobble",
    default: w.outlineWobble,
    min: 0,
    max: 12,
    description: "Ink outline wobble, pixels",
  },
  {
    name: "r_watercolor_outline_threshold",
    key: "outlineThreshold",
    default: w.outlineThreshold,
    min: 0.005,
    max: 2,
    description: "Relative depth jump that draws an outline (lower = more lines)",
  },
  {
    name: "r_watercolor_ink_color",
    key: "inkColor",
    default: rgb(w.inkColor),
    description: 'Ink density per channel, "r g b"',
  },
  {
    name: "r_watercolor_dabs",
    key: "dabs",
    default: w.dabs,
    min: 0,
    max: 1,
    description: "Brush dabs (experimental: they slide a little over moving objects)",
  },
  {
    name: "r_watercolor_dab_length",
    key: "dabLength",
    default: w.dabLength,
    min: 2,
    max: 120,
    description: "Brush dab length, pixels",
  },
  {
    name: "r_watercolor_dab_width",
    key: "dabWidth",
    default: w.dabWidth,
    min: 1,
    max: 60,
    description: "Brush dab width, pixels",
  },
];

export const WATERCOLOR_TONE_CVARS: readonly ToneCvar[] = [
  {
    name: "r_watercolor_tone_deep",
    key: "tones",
    index: 0,
    default: t.tones[0],
    min: 0,
    max: 2,
    description: "Light given to the deepest tone (1 shows the albedo as it is)",
  },
  {
    name: "r_watercolor_tone_shade",
    key: "tones",
    index: 1,
    default: t.tones[1],
    min: 0,
    max: 2,
    description: "Light given to the shade tone",
  },
  {
    name: "r_watercolor_tone_lit",
    key: "tones",
    index: 2,
    default: t.tones[2],
    min: 0,
    max: 2,
    description: "Light given to the lit tone",
  },
  {
    name: "r_watercolor_tone_cut_deep",
    key: "cuts",
    index: 0,
    default: t.cuts[0],
    min: 0,
    max: 2,
    description: "Where deep turns to shade, share of full light",
  },
  {
    name: "r_watercolor_tone_cut_lit",
    key: "cuts",
    index: 1,
    default: t.cuts[1],
    min: 0,
    max: 2,
    description: "Where shade turns to lit, share of full light",
  },
  {
    name: "r_watercolor_tone_full",
    key: "fullLight",
    default: t.fullLight,
    min: 0.05,
    max: 8,
    description: "The light a fully lit surface gets",
  },
  {
    name: "r_watercolor_tone_softness",
    key: "softness",
    default: t.softness,
    min: 0,
    max: 0.5,
    description: "Softness of the borders between tones",
  },
  {
    name: "r_watercolor_tone_uneven",
    key: "uneven",
    default: t.uneven,
    min: 0,
    max: 2,
    description: "How far world noise moves the tone borders",
  },
  {
    name: "r_watercolor_tone_blotch",
    key: "blotch",
    default: t.blotch,
    min: 1,
    max: 2048,
    description: "Size of the tone borders' noise blotches, world units",
  },
];

/** A cvar for one number of the texture-space painter (r_watercolor_mode 1). */
interface TextureCvar extends Tunable {
  key: keyof PaintParams | "scale";
}

const p = DEFAULT_PAINT;

/** Paint texels per lightmap texel. */
export const DEFAULT_PAINT_SCALE = 2;

export const WATERCOLOR_TEXTURE_CVARS: readonly TextureCvar[] = [
  {
    name: "r_watercolor_paint_scale",
    key: "scale",
    default: DEFAULT_PAINT_SCALE,
    min: 1,
    max: 4,
    description: "Texture mode: paint texels per lightmap texel (1-4)",
  },
  {
    name: "r_watercolor_paint_spacing",
    key: "spacing",
    default: 6,
    min: 2,
    max: 40,
    description: "Texture mode: brush dab spacing, paint texels",
  },
  {
    name: "r_watercolor_paint_dab_length",
    key: "dabLength",
    default: p.dabLength,
    min: 0.5,
    max: 8,
    description: "Texture mode: dab length, multiples of the spacing",
  },
  {
    name: "r_watercolor_paint_dab_width",
    key: "dabWidth",
    default: p.dabWidth,
    min: 0.5,
    max: 4,
    description: "Texture mode: dab width, multiples of the spacing",
  },
  {
    name: "r_watercolor_paint_flow",
    key: "flowScale",
    default: 96,
    min: 1,
    max: 2048,
    description: "Texture mode: size of the dabs' world-fixed direction field, world units",
  },
  {
    name: "r_watercolor_paint_steps",
    key: "steps",
    default: p.steps,
    min: 0,
    max: 120,
    description: "Texture mode: wet-paper simulation steps (0 none)",
  },
  {
    name: "r_watercolor_paint_pool",
    key: "edgeEvaporate",
    default: p.edgeEvaporate,
    min: 0,
    max: 0.3,
    description: "Texture mode: how fast wash edges dry, which pools pigment there",
  },
  {
    name: "r_watercolor_paint_seep",
    key: "seep",
    default: p.seep,
    min: 0,
    max: 1,
    description: "Texture mode: how readily water seeps into dry paper",
  },
  {
    name: "r_watercolor_paint_grain",
    key: "grain",
    default: 0.2,
    min: 0,
    max: 1,
    description: "Texture mode: granulation",
  },
  {
    name: "r_watercolor_paint_seed",
    key: "seed",
    default: p.seed,
    min: 0,
    max: 100000,
    description: "Texture mode: seed of the brushwork",
  },
];

/** The texture-space painter's settings and paint scale as the cvars read now. */
export function readTextureSettings(read: { number(name: string): number }): {
  scale: number;
  paint: Partial<PaintParams>;
} {
  const paint: Record<string, number> = {};
  let scale = DEFAULT_PAINT_SCALE;
  for (const c of WATERCOLOR_TEXTURE_CVARS) {
    if (c.key === "scale") scale = Math.round(read.number(c.name));
    else paint[c.key] = read.number(c.name);
  }
  return { scale, paint: paint as Partial<PaintParams> };
}

/** Cvar options for a tunable: floats with a range, colours as strings. */
export function cvarOptions(c: Tunable, onChange: () => void): CvarOptions {
  return typeof c.default === "string"
    ? { type: "string", description: `Watercolour: ${c.description}`, onChange }
    : { type: "float", min: c.min, max: c.max, description: `Watercolour: ${c.description}`, onChange };
}

/** Parse "r g b" (0-1); the fallback for anything else. */
export function parseRgb(value: string, fallback: readonly number[]): Rgb {
  const parts = value.trim().split(/\s+/).map(Number);
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return [fallback[0], fallback[1], fallback[2]];
  return parts.map((n) => Math.max(0, Math.min(1, n))) as Rgb;
}

/** The painting pass's settings as the cvars read now. */
export function readPaintSettings(read: {
  number(name: string): number;
  string(name: string): string;
}): Partial<WatercolorSettings> {
  const out: Record<string, number | Rgb> = {};
  for (const c of WATERCOLOR_PAINT_CVARS) {
    out[c.key] =
      typeof c.default === "string"
        ? parseRgb(read.string(c.name), DEFAULT_WATERCOLOR[c.key] as Rgb)
        : read.number(c.name);
  }
  return out as Partial<WatercolorSettings>;
}

/** The flat tones' settings as the cvars read now. */
export function readToneSettings(read: { number(name: string): number }): WashTonesSettings {
  const s = structuredClone(DEFAULT_WASH_TONES);
  for (const c of WATERCOLOR_TONE_CVARS) {
    const v = read.number(c.name);
    if (c.index === undefined) (s[c.key] as number) = v;
    else (s[c.key] as number[])[c.index] = v;
  }
  return s;
}
