/**
 * Procedural watercolour: seamless textures painted the way a wash behaves
 * on paper, for a painted world under pencil ink instead of pixel art.
 *
 * The model, kept simple on purpose:
 *
 * - **Paper** is a height field (fine grain plus long fibres). Its colour is a
 *   warm white, and its valleys are where pigment settles.
 * - **Pigment is subtractive.** Each wash adds optical density per channel,
 *   `-ln(colour) * amount` (Beer-Lambert), and the result is the paper's colour
 *   times `exp(-density)`. Overlapping washes darken and mix like glazes, a
 *   light wash over a dark one changes it little, as on paper.
 * - **A wash** is a coverage mask (0..1) painted with:
 *   - uneven density from low-frequency noise (pigment never lies flat);
 *   - a **wet edge**: as a wash dries, pigment flows to its rim, so density
 *     rises just inside the mask's border (mask minus its blur);
 *   - **granulation**: some pigment settles into the paper's valleys;
 *   - **blooms** (backruns): water creeping back into a drying wash pushes
 *     pigment into a cauliflower ring, from thresholded warped noise.
 * - **Lifting** takes pigment away (highlights, ripples on water).
 *
 * Everything wraps (noise on a periodic lattice, blurs and distances wrap), so
 * every texture tiles. The same seed paints the same texture. Generic: no
 * game names; the recipes for the game's materials live with its media.
 */

import { PNG } from "pngjs";
import { seededRandom } from "../../engine/core/Random";

export type Rgb = [number, number, number];

/** A square scalar field that wraps at its edges. */
export class Field {
  readonly data: Float32Array;
  constructor(
    readonly size: number,
    data?: Float32Array,
  ) {
    this.data = data ?? new Float32Array(size * size);
  }
  at(x: number, y: number): number {
    const n = this.size;
    return this.data[(((y % n) + n) % n) * n + (((x % n) + n) % n)];
  }
  /** Bilinear, wrapping. */
  sample(x: number, y: number): number {
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    const fx = x - x0;
    const fy = y - y0;
    const a = this.at(x0, y0) + (this.at(x0 + 1, y0) - this.at(x0, y0)) * fx;
    const b = this.at(x0, y0 + 1) + (this.at(x0 + 1, y0 + 1) - this.at(x0, y0 + 1)) * fx;
    return a + (b - a) * fy;
  }
  map(fn: (value: number, x: number, y: number) => number): Field {
    const out = new Field(this.size);
    const n = this.size;
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) out.data[y * n + x] = fn(this.data[y * n + x], x, y);
    return out;
  }
  static from(size: number, fn: (x: number, y: number) => number): Field {
    const out = new Field(size);
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) out.data[y * size + x] = fn(x, y);
    return out;
  }
  /** Wrapping box blur, three passes (close to a Gaussian). */
  blur(radius: number): Field {
    let field: Field = this;
    const r = Math.max(1, Math.round(radius));
    for (let pass = 0; pass < 3; pass++) field = field.boxBlur(r);
    return field;
  }
  private boxBlur(r: number): Field {
    const n = this.size;
    const tmp = new Float32Array(n * n);
    const out = new Field(n);
    const w = 2 * r + 1;
    for (let y = 0; y < n; y++) {
      let sum = 0;
      for (let i = -r; i <= r; i++) sum += this.at(i, y);
      for (let x = 0; x < n; x++) {
        tmp[y * n + x] = sum / w;
        sum += this.at(x + r + 1, y) - this.at(x - r, y);
      }
    }
    const t = new Field(n, tmp);
    for (let x = 0; x < n; x++) {
      let sum = 0;
      for (let i = -r; i <= r; i++) sum += t.at(x, i);
      for (let y = 0; y < n; y++) {
        out.data[y * n + x] = sum / w;
        sum += t.at(x, y + r + 1) - t.at(x, y - r);
      }
    }
    return out;
  }
}

/** Seamless value noise: `cells` lattice cells across the texture, smooth between. */
export function valueNoise(size: number, cells: number, seed: number, stretch: [number, number] = [1, 1]): Field {
  const cx = Math.max(1, Math.round(cells * stretch[0]));
  const cy = Math.max(1, Math.round(cells * stretch[1]));
  const rand = seededRandom(seed);
  const lattice = new Float32Array(cx * cy);
  for (let i = 0; i < lattice.length; i++) lattice[i] = rand();
  const at = (i: number, j: number) => lattice[(((j % cy) + cy) % cy) * cx + (((i % cx) + cx) % cx)];
  const smooth = (t: number) => t * t * (3 - 2 * t);
  return Field.from(size, (x, y) => {
    const u = (x / size) * cx;
    const v = (y / size) * cy;
    const i = Math.floor(u);
    const j = Math.floor(v);
    const fx = smooth(u - i);
    const fy = smooth(v - j);
    const a = at(i, j) + (at(i + 1, j) - at(i, j)) * fx;
    const b = at(i, j + 1) + (at(i + 1, j + 1) - at(i, j + 1)) * fx;
    return a + (b - a) * fy;
  });
}

/** Seamless fractal noise, 0..1. */
export function fbm(
  size: number,
  cells: number,
  octaves: number,
  seed: number,
  stretch: [number, number] = [1, 1],
): Field {
  const out = new Field(size);
  let amplitude = 1;
  let total = 0;
  for (let o = 0; o < octaves; o++) {
    const layer = valueNoise(size, cells * 2 ** o, seed * 31 + o * 7919, stretch);
    for (let i = 0; i < out.data.length; i++) out.data[i] += layer.data[i] * amplitude;
    total += amplitude;
    amplitude *= 0.5;
  }
  for (let i = 0; i < out.data.length; i++) out.data[i] /= total;
  return out;
}

/** Push a field's coordinates around by two noise fields (wobbly, organic shapes). */
export function warp(field: Field, amount: number, seed: number, cells = 4): Field {
  const dx = fbm(field.size, cells, 3, seed);
  const dy = fbm(field.size, cells, 3, seed + 1);
  return Field.from(field.size, (x, y) =>
    field.sample(x + (dx.at(x, y) - 0.5) * 2 * amount, y + (dy.at(x, y) - 0.5) * 2 * amount),
  );
}

export const smoothstep = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** Seamless jittered Voronoi: per pixel the nearest cell's index and the gap to the second nearest. */
export function voronoi(
  size: number,
  cellsX: number,
  cellsY: number,
  jitter: number,
  seed: number,
  rowOffset = 0,
): { cell: Int32Array; border: Field; count: number } {
  const rand = seededRandom(seed);
  const points: [number, number][] = [];
  for (let j = 0; j < cellsY; j++) {
    for (let i = 0; i < cellsX; i++) {
      const shift = j % 2 ? rowOffset : 0;
      points.push([
        ((i + 0.5 + shift + (rand() - 0.5) * jitter) / cellsX) * size,
        ((j + 0.5 + (rand() - 0.5) * jitter) / cellsY) * size,
      ]);
    }
  }
  const cell = new Int32Array(size * size);
  const border = new Field(size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let d1 = Number.POSITIVE_INFINITY;
      let d2 = Number.POSITIVE_INFINITY;
      let best = 0;
      for (let k = 0; k < points.length; k++) {
        let dx = Math.abs(x - points[k][0]);
        let dy = Math.abs(y - points[k][1]);
        dx = Math.min(dx, size - dx);
        dy = Math.min(dy, size - dy);
        const d = Math.hypot(dx, dy);
        if (d < d1) {
          d2 = d1;
          d1 = d;
          best = k;
        } else if (d < d2) d2 = d;
      }
      cell[y * size + x] = best;
      border.data[y * size + x] = d2 - d1;
    }
  }
  return { cell, border, count: points.length };
}

export interface WashOptions {
  /** Overall pigment load (1 = the colour as given where the wash is full). */
  amount?: number;
  /** Unevenness of the load, 0..1. */
  variation?: number;
  /** Extra load at the drying rim, 0..2. */
  edge?: number;
  /** Width of the rim, pixels. */
  edgeWidth?: number;
  /** Pigment settling into the paper's valleys, 0..1. */
  granulation?: number;
  /** Backruns: cauliflower rings, 0..1. */
  bloom?: number;
  seed?: number;
}

/** Paper plus the pigment laid on it. */
export class Painting {
  /** Optical density per channel. */
  private readonly density: Float32Array;
  readonly paper: Field;
  private washes = 0;

  constructor(
    readonly size: number,
    readonly seed: number,
    readonly paperColor: Rgb = [0.97, 0.94, 0.88],
  ) {
    this.density = new Float32Array(size * size * 3);
    // Fine grain and long fibres
    const grain = fbm(size, size / 8, 2, seed + 101);
    const fibres = fbm(size, size / 32, 2, seed + 103, [0.25, 4]);
    this.paper = Field.from(size, (x, y) => 0.65 * grain.at(x, y) + 0.35 * fibres.at(x, y));
  }

  /** Lay a wash of `color` over the mask. */
  wash(mask: Field, color: Rgb, options: WashOptions = {}): void {
    const n = this.size;
    const seed = options.seed ?? this.seed * 977 + ++this.washes * 131;
    const amount = options.amount ?? 1;
    const variation = options.variation ?? 0.35;
    const edge = options.edge ?? 0.8;
    const granulation = options.granulation ?? 0.35;
    const bloom = options.bloom ?? 0;
    const unevenness = fbm(n, 3, 4, seed);
    const rim = edge > 0 ? mask.blur(options.edgeWidth ?? Math.max(2, n / 64)) : null;
    let blooms: Field | null = null;
    if (bloom > 0) {
      const b = warp(fbm(n, 5, 3, seed + 5), n / 24, seed + 6);
      // Rings where the warped noise crosses a level: thin bands, dark on one side
      blooms = b.map((v) => Math.exp(-(((v - 0.55) / 0.025) ** 2)));
    }
    const absorb = color.map((c) => -Math.log(Math.min(0.999, Math.max(0.02, c))));
    for (let i = 0; i < n * n; i++) {
      const m = mask.data[i];
      if (m <= 0.001) continue;
      let load = amount * m * (1 - variation + 2 * variation * unevenness.data[i]);
      if (rim) load *= 1 + edge * Math.max(0, m - rim.data[i]) * 3;
      // Valleys of the paper (low height) take more pigment
      load *= 1 + granulation * (0.5 - this.paper.data[i]) * 2;
      if (blooms) load *= 1 + bloom * blooms.data[i] - bloom * 0.25 * smoothstep(0.5, 0.7, unevenness.data[i]);
      load = Math.max(0, load);
      this.density[i * 3] += load * absorb[0];
      this.density[i * 3 + 1] += load * absorb[1];
      this.density[i * 3 + 2] += load * absorb[2];
    }
  }

  /** Take pigment away (a wet brush lifting it): `strength` 0..1 of what is there. */
  lift(mask: Field, strength: number): void {
    for (let i = 0; i < this.size * this.size; i++) {
      const k = 1 - Math.min(1, Math.max(0, mask.data[i] * strength));
      this.density[i * 3] *= k;
      this.density[i * 3 + 1] *= k;
      this.density[i * 3 + 2] *= k;
    }
  }

  /** The finished painting as 0..1 RGB, the paper's grain showing through. */
  rgb(): Float32Array {
    const n = this.size;
    const out = new Float32Array(n * n * 3);
    for (let i = 0; i < n * n; i++) {
      const shade = 0.955 + 0.06 * this.paper.data[i];
      for (let c = 0; c < 3; c++) out[i * 3 + c] = this.paperColor[c] * shade * Math.exp(-this.density[i * 3 + c]);
    }
    return out;
  }

  toPng(): Uint8Array {
    const n = this.size;
    const rgb = this.rgb();
    const png = new PNG({ width: n, height: n });
    for (let i = 0; i < n * n; i++) {
      for (let c = 0; c < 3; c++) png.data[i * 4 + c] = Math.round(Math.min(1, Math.max(0, rgb[i * 3 + c])) * 255);
      png.data[i * 4 + 3] = 255;
    }
    return new Uint8Array(PNG.sync.write(png));
  }
}

/** A hex colour as 0..1 RGB. */
export function hex(value: string): Rgb {
  const n = Number.parseInt(value.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

/** A mask of soft-edged dabs (brush touches) scattered over the texture. */
export function dabs(
  size: number,
  count: number,
  seed: number,
  shape: { length: number; width: number; angle: number; angleJitter: number },
): Field {
  const rand = seededRandom(seed);
  const out = new Field(size);
  for (let k = 0; k < count; k++) {
    const cx = rand() * size;
    const cy = rand() * size;
    const angle = shape.angle + (rand() - 0.5) * 2 * shape.angleJitter;
    const length = shape.length * (0.6 + 0.8 * rand());
    const width = shape.width * (0.6 + 0.8 * rand());
    const ca = Math.cos(angle);
    const sa = Math.sin(angle);
    const reach = Math.ceil(length + width);
    for (let j = -reach; j <= reach; j++) {
      for (let i = -reach; i <= reach; i++) {
        const u = (i * ca + j * sa) / length;
        const v = (-i * sa + j * ca) / width;
        // Tapered at both ends
        const d = u * u + v * v * (1 + 0.6 * u * u);
        if (d >= 1) continue;
        const x = (((Math.floor(cx) + i) % size) + size) % size;
        const y = (((Math.floor(cy) + j) % size) + size) % size;
        const index = y * size + x;
        out.data[index] = Math.max(out.data[index], smoothstep(1, 0.6, d));
      }
    }
  }
  return out;
}
