/**
 * A map's plan as a small pixel picture, drawn from its block map at compile
 * time: what a minimap shows for maps that have no hand-made sheet (indoor
 * areas, special maps).
 *
 * Seen from straight above, each pixel takes the top of the highest box over
 * its middle, coloured by that top's texture (its average colour, the same
 * `albedo` the bounce light uses), toned toward a sepia ramp so it reads as
 * one print, darkened where a higher neighbour casts a short shadow to the
 * south-east, and outlined in ink where it stands above a neighbour. Water
 * keeps its own colour. Pixels with nothing on them stay clear.
 *
 * The drawn area is the worldspawn's `_area` ("x0 y0 x1 y1", an indoor
 * area's board) when the map has one, else the boxes' extent. North (+y) is
 * up. The result says where the picture sits in the world, so a game can put
 * the player on it.
 */

import type { BlockMap, Box, Rgb } from "./MapSpec";
import { expandShapes } from "./Shapes";

export interface PlanImage {
  width: number;
  height: number;
  /** RGBA, rows from the north edge down. */
  pixels: Uint8Array;
  /** World bounds of the picture (Quake axes): x0 is the left edge, y1 the top. */
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  unitsPerPixel: number;
}

export interface PlanOptions {
  /** World units per pixel at least (default 12: a 48-unit cell is 4 pixels). */
  unitsPerPixel?: number;
  /** Largest side in pixels; big maps get coarser pixels (default 1024). */
  maxSize?: number;
  /** Average texture colours, 0..1; textures left out are mid grey. */
  albedo?: Record<string, Rgb>;
  /** Sepia ramp, dark to light, as 0..255 RGB (default: ink to newsprint). */
  ramp?: Rgb[];
  /** How much of a texture's own colour shows through the ramp, 0..1 (default 0.35). */
  tint?: number;
}

const DEFAULT_RAMP: Rgb[] = [
  [27, 19, 12],
  [58, 42, 29],
  [91, 68, 49],
  [138, 108, 76],
  [184, 156, 114],
  [217, 196, 154],
  [234, 219, 184],
];
const INK: Rgb = [27, 19, 12];

/** A box the plan shows: drawn, solid or detail, not a decal or a light blocker or the sky. */
function shows(box: Box, sky: string | undefined): boolean {
  if (box.decal || box.shadowOnly) return false;
  return !(sky && box.textures.top === sky);
}

function rampColour(ramp: Rgb[], level: number): Rgb {
  const t = Math.max(0, Math.min(1, level)) * (ramp.length - 1);
  const i = Math.min(ramp.length - 2, Math.floor(t));
  const f = t - i;
  const a = ramp[i];
  const b = ramp[i + 1];
  return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f];
}

export function drawPlan(map: BlockMap, options: PlanOptions = {}): PlanImage {
  const boxes = [...map.boxes, ...expandShapes(map.shapes)].filter((box) => shows(box, map.sky));
  const area = (map.worldspawn?._area ?? "").trim().split(/\s+/).map(Number);
  let [x0, y0, x1, y1] = area.length === 4 && area.every(Number.isFinite) ? area : [0, 0, 0, 0];
  if (x1 <= x0 || y1 <= y0) {
    x0 = Math.min(...boxes.map((b) => b.mins[0]));
    y0 = Math.min(...boxes.map((b) => b.mins[1]));
    x1 = Math.max(...boxes.map((b) => b.maxs[0]));
    y1 = Math.max(...boxes.map((b) => b.maxs[1]));
  }
  if (!boxes.length || !(x1 > x0 && y1 > y0)) {
    return { width: 1, height: 1, pixels: new Uint8Array(4), x0: 0, y0: 0, x1: 1, y1: 1, unitsPerPixel: 1 };
  }
  const maxSize = options.maxSize ?? 1024;
  const upp = Math.max(options.unitsPerPixel ?? 12, Math.ceil(Math.max(x1 - x0, y1 - y0) / maxSize));
  const width = Math.ceil((x1 - x0) / upp);
  const height = Math.ceil((y1 - y0) / upp);
  const n = width * height;
  const top = new Float32Array(n).fill(Number.NEGATIVE_INFINITY);
  const owner = new Int32Array(n).fill(-1);

  // Painter's order: low tops first, so the highest box over a pixel wins
  const order = boxes.map((_, i) => i).sort((a, b) => boxes[a].maxs[2] - boxes[b].maxs[2]);
  /** Pixel range covering a span; a span thinner than a pixel still marks the pixel its middle falls in. */
  const span = (lo: number, hi: number, origin: number, count: number, flip: boolean): [number, number] => {
    const a = flip ? (origin - hi) / upp : (lo - origin) / upp;
    const b = flip ? (origin - lo) / upp : (hi - origin) / upp;
    let i0 = Math.floor(a + 0.5);
    let i1 = Math.floor(b + 0.5) - 1;
    if (i1 < i0) i0 = i1 = Math.floor((a + b) / 2);
    return [Math.max(0, i0), Math.min(count - 1, i1)];
  };
  for (const index of order) {
    const box = boxes[index];
    const [c0, c1] = span(box.mins[0], box.maxs[0], x0, width, false);
    const [r0, r1] = span(box.mins[1], box.maxs[1], y1, height, true);
    for (let r = r0; r <= r1; r++)
      for (let c = c0; c <= c1; c++) {
        const o = r * width + c;
        top[o] = box.maxs[2];
        owner[o] = index;
      }
  }

  const ramp = options.ramp ?? DEFAULT_RAMP;
  const tint = options.tint ?? 0.35;
  const albedo = options.albedo ?? {};
  const pixels = new Uint8Array(n * 4);
  const at = (c: number, r: number) =>
    c < 0 || r < 0 || c >= width || r >= height ? Number.NEGATIVE_INFINITY : top[r * width + c];
  for (let r = 0; r < height; r++)
    for (let c = 0; c < width; c++) {
      const o = r * width + c;
      if (owner[o] < 0) continue;
      const box = boxes[owner[o]];
      const h = top[o];
      const [ar, ag, ab] = albedo[box.textures.top] ?? [0.5, 0.5, 0.5];
      let colour: Rgb;
      if (box.liquid) colour = [ar * 255, ag * 255, ab * 255];
      else {
        const level = Math.min(1, Math.sqrt(0.3 * ar + 0.59 * ag + 0.11 * ab) * 1.1);
        const toned = rampColour(ramp, level);
        colour = [
          toned[0] + (ar * 255 - toned[0]) * tint,
          toned[1] + (ag * 255 - toned[1]) * tint,
          toned[2] + (ab * 255 - toned[2]) * tint,
        ];
      }
      // A higher neighbour to the north-west casts a short shadow here
      const shadow = Math.max(at(c - 1, r - 1), at(c, r - 1), at(c - 1, r)) - h;
      if (shadow > 8) colour = colour.map((v) => v * 0.68) as Rgb;
      // Ink outline on the high side of a step
      const drop = h - Math.min(at(c + 1, r), at(c - 1, r), at(c, r + 1), at(c, r - 1));
      if (drop > 24) colour = colour.map((v, k) => v * 0.35 + INK[k] * 0.65) as Rgb;
      // Whole steps of 4, so it posterises like the rest of the pixel art
      pixels[o * 4] = Math.round(colour[0] / 4) * 4;
      pixels[o * 4 + 1] = Math.round(colour[1] / 4) * 4;
      pixels[o * 4 + 2] = Math.round(colour[2] / 4) * 4;
      pixels[o * 4 + 3] = 255;
    }
  return { width, height, pixels, x0, y0: y1 - height * upp, x1: x0 + width * upp, y1, unitsPerPixel: upp };
}
