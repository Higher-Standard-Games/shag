/**
 * Day and night bakes: each light source baked on its own, so a game can mix
 * them by time of day (mixed live by `src/engine/lighting/LightmapMixer.ts`).
 *
 * The sets share the main bake's lightmap pages, face rectangles and light
 * grid, and use the IBSP byte encoding (or, with `even`, even steps), so set `s` of page `p` lines up with page
 * `p` of the BSP. They go into a sidecar next to the BSP
 * (`maps/<name>.daycycle`):
 *
 *     "DCYC"  u32 header length  header (JSON)  padding to 4  data
 *
 * The header lists the sets, each with its kind, hour, sun vector and the
 * byte ranges (in data) of its pages (RGB, page after page) and light grid
 * (8 bytes a point, as the BSP's light grid lump). A deluxe bake (FBSP with
 * deluxe pages) adds each set's direction pages (`directions`, RGB, the
 * direction its light comes from as `d * 0.5 + 0.5`, Q3 axes), and each
 * set's light is then stored divided by N·L with that direction, as the
 * BSP's deluxe lightmaps are.
 */

import type { Vec3 } from "./MapSpec";

export type DayCycleSetKind = "sky" | "lamps" | "sun" | "moon";

export interface DayCycleSet {
  name: string;
  kind: DayCycleSetKind;
  /** Hour the set was baked for (sun), 0 for the moon, otherwise unused. */
  hour: number;
  /** Direction towards the sun (or moon) it was baked with, Q3 axes. */
  toSun: Vec3;
  pages: Uint8Array[];
  /** Deluxe bakes: the direction page of each page. */
  directions?: Uint8Array[];
  grid: Uint8Array;
}

export interface DayCycleBakes {
  pageSize: number;
  pageCount: number;
  /** Moon strength, 1 = the sun's. */
  moon: number;
  /** The pages hold light over `EVEN_LIGHT_RANGE` in even steps, not the IBSP byte curve (`DayCycle.even`). */
  even?: boolean;
  /** The light grid's first point, spacing and point counts, Q3 axes (x fastest, then y, then z). */
  grid: { origin: Vec3; size: Vec3; count: Vec3 };
  sets: DayCycleSet[];
}

/** The light a full byte of an `even` page stands for: as far as the curve reaches (the lightmap level of IBSP maps). */
export const EVEN_LIGHT_RANGE = 3;

/**
 * The sun's direction at `hour`: it rises at 6 at right angles to the noon
 * sun's compass direction, peaks at `noon` (a unit vector towards the sun)
 * at 12 and sets at 18 opposite where it rose. Hour 0 gives the moon: the
 * noon sun mirrored to the other side of the sky.
 */
export function sunVectorAt(noon: Vec3, hour: number): Vec3 {
  const flat = Math.hypot(noon[0], noon[1]);
  // Compass direction of the noon sun, and sunrise a quarter turn from it
  const south: Vec3 = flat > 1e-6 ? [noon[0] / flat, noon[1] / flat, 0] : [0, -1, 0];
  if (hour <= 0 || hour >= 24) return [-noon[0], -noon[1], noon[2]];
  const east: Vec3 = [-south[1], south[0], 0];
  const angle = (Math.PI * (hour - 6)) / 12;
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return [east[0] * c + noon[0] * s, east[1] * c + noon[1] * s, east[2] * c + noon[2] * s];
}

/** The sidecar bytes for a set of bakes. */
export function encodeDayCycle(bakes: DayCycleBakes): Uint8Array {
  const chunks: Uint8Array[] = [];
  let length = 0;
  const range = (bytes: Uint8Array): [number, number] => {
    const start = length;
    chunks.push(bytes);
    length += bytes.length;
    return [start, bytes.length];
  };
  const joined = (list: readonly Uint8Array[]) => {
    const all = new Uint8Array(list.reduce((n, page) => n + page.length, 0));
    let offset = 0;
    for (const page of list) {
      all.set(page, offset);
      offset += page.length;
    }
    return all;
  };
  const sets = bakes.sets.map((set) => ({
    name: set.name,
    kind: set.kind,
    hour: set.hour,
    toSun: set.toSun,
    lightmaps: range(joined(set.pages)),
    ...(set.directions ? { directions: range(joined(set.directions)) } : {}),
    grid: range(set.grid),
  }));
  const header = new TextEncoder().encode(
    JSON.stringify({
      version: 1,
      pageSize: bakes.pageSize,
      pageCount: bakes.pageCount,
      moon: bakes.moon,
      ...(bakes.even ? { even: true } : {}),
      grid: bakes.grid,
      sets,
    }),
  );
  const start = Math.ceil((8 + header.length) / 4) * 4;
  const out = new Uint8Array(start + length);
  out.set(new TextEncoder().encode("DCYC"), 0);
  new DataView(out.buffer).setUint32(4, header.length, true);
  out.set(header, 8);
  let offset = start;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}
