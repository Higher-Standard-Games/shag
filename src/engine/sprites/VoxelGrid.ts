/**
 * Voxel models for sprite stacks (StackedSprite.ts), built and baked off line:
 * a dense grid of palette colours sculpted from solids, then cut into
 * horizontal slices, shaded, trimmed and packed onto one atlas.
 *
 * Big objects (an airliner is hundreds of voxels long and across) cannot use
 * the plain slice grid that cars use: every slice would be as big as the
 * wingspan, and most of it empty. `bakeStack` therefore cuts each slice into
 * parts, one per band of rows that holds voxels (a wing slice gives the left
 * wing, the fuselage and the right wing), trims each part to its voxels and
 * packs the parts tightly. StackedSprite draws a sheet with `parts` quad by
 * quad, so empty space costs neither texture nor fill.
 *
 * Shading is baked from the grid's own shape and is view independent (the
 * stack turns to any heading): a voxel's colour is darkened by how far its
 * surface faces down, estimated from the occupancy round it, so round bodies
 * read round (a bright crown, darker flanks and belly).
 *
 * Axes as the cars' (TaxiStack, CityVehicles): x along the object (front at
 * `length` - 1), y across (0 = its left side, the slice's top row), z up
 * (slice index). Pure: no Babylon, no DOM.
 */

export type Rgb = readonly [number, number, number];

/** A paint for a solid: one palette colour for all of it, or one chosen per voxel (0 leaves it empty). */
export type Paint = number | ((x: number, y: number, z: number) => number);

export class VoxelGrid {
  /** Palette indices, x fastest, then y, then z; 0 is empty. */
  readonly data: Uint8Array;
  /** Index 0 is the empty voxel. */
  readonly palette: Rgb[] = [[0, 0, 0]];
  /** Palette indices that give light (a lamp's head, a lit window): baked onto the glow sheet too. */
  readonly glowing = new Set<number>();
  private readonly lookup = new Map<number, number>();

  constructor(
    readonly length: number,
    readonly width: number,
    readonly height: number,
  ) {
    this.data = new Uint8Array(length * width * height);
  }

  /** The palette index of a colour, added on first use (at most 255 colours). */
  color(c: Rgb): number {
    const key = (c[0] << 16) | (c[1] << 8) | c[2];
    const found = this.lookup.get(key);
    if (found !== undefined) return found;
    if (this.palette.length >= 256) throw new Error("VoxelGrid: more than 255 colours");
    this.palette.push([c[0], c[1], c[2]]);
    this.lookup.set(key, this.palette.length - 1);
    return this.palette.length - 1;
  }

  /** The palette index of a colour that glows (see `glowing`); kept apart from the same colour unlit. */
  glow(c: Rgb): number {
    // A colour one step off its unlit twin, so the two never share an index
    const key = ((c[0] << 16) | (c[1] << 8) | c[2]) + 0x1000000;
    const found = this.lookup.get(key);
    if (found !== undefined) return found;
    if (this.palette.length >= 256) throw new Error("VoxelGrid: more than 255 colours");
    this.palette.push([c[0], c[1], c[2]]);
    this.lookup.set(key, this.palette.length - 1);
    this.glowing.add(this.palette.length - 1);
    return this.palette.length - 1;
  }

  inside(x: number, y: number, z: number): boolean {
    return x >= 0 && y >= 0 && z >= 0 && x < this.length && y < this.width && z < this.height;
  }

  get(x: number, y: number, z: number): number {
    if (!this.inside(x, y, z)) return 0;
    return this.data[(z * this.width + y) * this.length + x];
  }

  set(x: number, y: number, z: number, index: number): void {
    x = Math.round(x);
    y = Math.round(y);
    z = Math.round(z);
    if (!this.inside(x, y, z)) return;
    this.data[(z * this.width + y) * this.length + x] = index;
  }

  /**
   * Fill the voxels inside `[x0, x1] x [y0, y1] x [z0, z1]` (inclusive, clipped
   * to the grid) for which `test` holds, with `paint`. The bounds only limit
   * the search: keep them tight, the test gives the shape.
   */
  solid(
    bounds: [number, number, number, number, number, number],
    test: (x: number, y: number, z: number) => boolean,
    paint: Paint,
  ): void {
    const x0 = Math.max(0, Math.floor(bounds[0]));
    const y0 = Math.max(0, Math.floor(bounds[1]));
    const z0 = Math.max(0, Math.floor(bounds[2]));
    const x1 = Math.min(this.length - 1, Math.ceil(bounds[3]));
    const y1 = Math.min(this.width - 1, Math.ceil(bounds[4]));
    const z1 = Math.min(this.height - 1, Math.ceil(bounds[5]));
    for (let z = z0; z <= z1; z++)
      for (let y = y0; y <= y1; y++)
        for (let x = x0; x <= x1; x++) {
          if (!test(x, y, z)) continue;
          const c = typeof paint === "number" ? paint : paint(x, y, z);
          if (c) this.data[(z * this.width + y) * this.length + x] = c;
        }
  }

  /** A box, inclusive corners. */
  box(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, paint: Paint): void {
    this.solid([x0, y0, z0, x1, y1, z1], () => true, paint);
  }

  /** Repaint voxels already filled, inside the bounds, where `test` holds (a livery over a body). */
  repaint(
    bounds: [number, number, number, number, number, number],
    test: (x: number, y: number, z: number) => boolean,
    paint: Paint,
  ): void {
    this.solid(bounds, (x, y, z) => this.get(x, y, z) !== 0 && test(x, y, z), paint);
  }

  /** Mirror the left half (y below the middle) onto the right, for symmetric bodies. */
  mirrorY(): void {
    const { length: L, width: W } = this;
    for (let z = 0; z < this.height; z++)
      for (let y = 0; y < Math.floor(W / 2); y++)
        for (let x = 0; x < L; x++) {
          const v = this.data[(z * W + y) * L + x];
          if (v) this.data[(z * W + (W - 1 - y)) * L + x] = v;
        }
  }
}

/** One trimmed piece of a slice on the atlas. */
export interface StackPart {
  /** Slice index (0 = bottom). */
  slice: number;
  /** Its top-left corner and size inside the slice, in art pixels. */
  sx: number;
  sy: number;
  w: number;
  h: number;
  /** Its top-left corner on the atlas. */
  ax: number;
  ay: number;
}

export interface BakedStack {
  /** The atlas, RGBA, row 0 at the top. */
  rgba: Uint8Array;
  width: number;
  height: number;
  /** The full slice size (the model's length and width) and the slice count. */
  sliceWidth: number;
  sliceHeight: number;
  count: number;
  parts: StackPart[];
  /** The glow sheet in the same layout: the glowing voxels at full colour, clear elsewhere; when any glow. */
  glow?: Uint8Array;
}

export interface BakeOptions {
  /** Rows of empty space that split a slice into two parts (6 when left out). */
  gap?: number;
  /** Atlas width to pack into, pixels (2048 when left out). */
  atlasWidth?: number;
  /** Brightness of a surface facing straight down against one facing up (0.55 when left out). */
  underside?: number;
  /** Brightness of a voxel side seen under the slice above, against a top (0.84 when left out). */
  side?: number;
}

/**
 * Shade, cut, trim and pack a grid's slices. A voxel shows its top when the
 * voxel above is empty, else only its side: sides are darker (`side`), and
 * every surface is darkened towards `underside` as its normal turns down.
 */
export function bakeStack(grid: VoxelGrid, options: BakeOptions = {}): BakedStack {
  const gap = options.gap ?? 6;
  const atlasWidth = options.atlasWidth ?? 2048;
  const under = options.underside ?? 0.55;
  const sideShade = options.side ?? 0.84;
  const { length: L, width: W, height: H } = grid;

  // Parts: per slice, bands of occupied rows split by `gap` empty rows, each trimmed in x
  const parts: StackPart[] = [];
  for (let z = 0; z < H; z++) {
    let start = -1;
    let last = -1;
    let minX = L;
    let maxX = -1;
    const flush = () => {
      if (start >= 0)
        parts.push({ slice: z, sx: minX, sy: start, w: maxX - minX + 1, h: last - start + 1, ax: 0, ay: 0 });
      start = -1;
      minX = L;
      maxX = -1;
    };
    for (let y = 0; y < W; y++) {
      let rowMin = -1;
      let rowMax = -1;
      const base = (z * W + y) * L;
      for (let x = 0; x < L; x++)
        if (grid.data[base + x]) {
          if (rowMin < 0) rowMin = x;
          rowMax = x;
        }
      if (rowMin < 0) continue;
      if (start >= 0 && y - last > gap) flush();
      if (start < 0) start = y;
      last = y;
      minX = Math.min(minX, rowMin);
      maxX = Math.max(maxX, rowMax);
    }
    flush();
  }

  // Shelf packing, tallest first, with a pixel of clear space round each part
  const order = parts.map((_, i) => i).sort((a, b) => parts[b].h - parts[a].h || parts[b].w - parts[a].w);
  let cx = 0;
  let cy = 0;
  let shelf = 0;
  let usedWidth = 0;
  for (const i of order) {
    const p = parts[i];
    if (p.w + 2 > atlasWidth) throw new Error(`bakeStack: a part ${p.w} wide does not fit a ${atlasWidth} atlas`);
    if (cx + p.w + 2 > atlasWidth) {
      cx = 0;
      cy += shelf;
      shelf = 0;
    }
    p.ax = cx + 1;
    p.ay = cy + 1;
    cx += p.w + 2;
    shelf = Math.max(shelf, p.h + 2);
    usedWidth = Math.max(usedWidth, cx);
  }
  const width = usedWidth;
  const height = cy + shelf;
  const rgba = new Uint8Array(width * height * 4);
  const glow = grid.glowing.size ? new Uint8Array(width * height * 4) : undefined;

  const occupied = (x: number, y: number, z: number) => (grid.get(x, y, z) ? 1 : 0);
  for (const p of parts) {
    const z = p.slice;
    for (let y = p.sy; y < p.sy + p.h; y++)
      for (let x = p.sx; x < p.sx + p.w; x++) {
        const c = grid.get(x, y, z);
        if (!c) continue;
        const covered = occupied(x, y, z + 1) === 1;
        const exposedSide =
          !occupied(x - 1, y, z) || !occupied(x + 1, y, z) || !occupied(x, y - 1, z) || !occupied(x, y + 1, z);
        // Hidden inside the body: never seen, keep it plain
        let k = 1;
        if (covered || exposedSide) {
          // The surface's up component, from the occupancy gradient over a 5-voxel cube
          let gz = 0;
          let gh = 0;
          for (let dz = -2; dz <= 2; dz++)
            for (let dy = -2; dy <= 2; dy++)
              for (let dx = -2; dx <= 2; dx++) {
                if (!occupied(x + dx, y + dy, z + dz)) continue;
                gz += dz;
                gh += Math.abs(dx) + Math.abs(dy);
              }
          // Occupied voxels above mean the surface faces down
          const up = -gz / Math.max(1, Math.abs(gz) + gh * 0.25);
          const facing = 0.5 + 0.5 * Math.max(-1, Math.min(1, up));
          k = under + (1 - under) * facing;
          if (covered) k *= sideShade;
          else k = Math.max(k, 0.92);
        }
        const rgb = grid.palette[c];
        const i = ((p.ay + y - p.sy) * width + p.ax + x - p.sx) * 4;
        rgba[i] = Math.min(255, Math.round(rgb[0] * k));
        rgba[i + 1] = Math.min(255, Math.round(rgb[1] * k));
        rgba[i + 2] = Math.min(255, Math.round(rgb[2] * k));
        rgba[i + 3] = 255;
        if (glow && grid.glowing.has(c)) {
          glow[i] = rgb[0];
          glow[i + 1] = rgb[1];
          glow[i + 2] = rgb[2];
          glow[i + 3] = 255;
        }
      }
  }
  return { rgba, width, height, sliceWidth: L, sliceHeight: W, count: H, parts, ...(glow ? { glow } : {}) };
}

/** The parts as a compact JSON-friendly table: [slice, sx, sy, w, h, ax, ay] per part. */
export function partsTable(parts: readonly StackPart[]): number[][] {
  return parts.map((p) => [p.slice, p.sx, p.sy, p.w, p.h, p.ax, p.ay]);
}

/** Read a table written by `partsTable`. */
export function partsFromTable(table: readonly (readonly number[])[]): StackPart[] {
  return table.map(([slice, sx, sy, w, h, ax, ay]) => ({ slice, sx, sy, w, h, ax, ay }));
}
