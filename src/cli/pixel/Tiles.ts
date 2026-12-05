/**
 * Tile generator: 16 x 16 pixel terrain and material tiles painted from
 * palette ramps and seeded noise, and transition sets between two terrains.
 *
 * Transitions use the corner (dual-grid) Wang layout: each tile's four
 * corners are either the lower or the upper terrain, so 16 tiles cover every
 * case and a map only has to store one terrain per grid corner. Index =
 * TL*8 + TR*4 + BL*2 + BR (1 = upper). Inside a tile the border follows a
 * blend of the corners plus noise, so edges wobble like hand-drawn ones; the
 * upper terrain gets a dark rim on its lower edge and a light lip on top
 * (light from the upper left).
 */

import { seededRandom } from "../../engine/core/Random";
import { type Palette, type Rgb, rampOf } from "./Palette";
import { PixelImage } from "./PixelImage";

export const TILE = 16;

/** Smooth value noise on a wrapping grid, so tiles repeat seamlessly. */
export function noise2(seed: number, cells: number): (x: number, y: number) => number {
  const rand = seededRandom(seed);
  const grid = Array.from({ length: cells * cells }, () => rand());
  const at = (i: number, j: number) => grid[(((j % cells) + cells) % cells) * cells + (((i % cells) + cells) % cells)];
  const smooth = (t: number) => t * t * (3 - 2 * t);
  return (x: number, y: number) => {
    const fx = (x / TILE) * cells;
    const fy = (y / TILE) * cells;
    const i = Math.floor(fx);
    const j = Math.floor(fy);
    const u = smooth(fx - i);
    const v = smooth(fy - j);
    const a = at(i, j) * (1 - u) + at(i + 1, j) * u;
    const b = at(i, j + 1) * (1 - u) + at(i + 1, j + 1) * u;
    return a * (1 - v) + b * v;
  };
}

type Painter = (img: PixelImage, palette: Palette, seed: number) => void;

function step(ramp: Rgb[], i: number): Rgb {
  return ramp[Math.max(0, Math.min(ramp.length - 1, i))];
}

/** Grass: two noise layers of tone, scattered blades and the odd flower. */
const grass: Painter = (img, palette, seed) => {
  const ramp = rampOf(palette, "grass");
  const n = noise2(seed, 4);
  const fine = noise2(seed + 1, 8);
  const rand = seededRandom(seed + 2);
  for (let y = 0; y < TILE; y++)
    for (let x = 0; x < TILE; x++) img.set(x, y, step(ramp, 1 + Math.round(n(x, y) * 1.4 + fine(x, y) * 0.8)));
  for (let i = 0; i < 9; i++) {
    const x = Math.floor(rand() * TILE);
    const y = Math.floor(rand() * TILE);
    img.set(x, y, step(ramp, 4));
    img.set(x, y + 1, step(ramp, 1));
  }
  if (rand() < 0.5) img.set(Math.floor(rand() * TILE), Math.floor(rand() * TILE), step(rampOf(palette, "gold"), 4));
};

/** Dirt path: speckled earth with pebbles. */
const dirt: Painter = (img, palette, seed) => {
  const ramp = rampOf(palette, "dirt");
  const n = noise2(seed, 4);
  const rand = seededRandom(seed + 3);
  for (let y = 0; y < TILE; y++)
    for (let x = 0; x < TILE; x++)
      img.set(x, y, step(ramp, 2 + Math.round(n(x, y) * 1.2 - 0.3 + (rand() < 0.08 ? -1 : 0))));
  for (let i = 0; i < 4; i++) {
    const x = Math.floor(rand() * (TILE - 1));
    const y = Math.floor(rand() * (TILE - 1));
    img.set(x, y, step(rampOf(palette, "stone"), 3));
    img.set(x + 1, y + 1, step(ramp, 1));
  }
};

/** Sand: pale, fine ripples. */
const sand: Painter = (img, palette, seed) => {
  const ramp = rampOf(palette, "cloth_cream");
  const rand = seededRandom(seed);
  for (let y = 0; y < TILE; y++)
    for (let x = 0; x < TILE; x++) {
      const ripple = Math.sin((x * 0.6 + y * 1.4 + seed) * 0.9) > 0.75 ? -1 : 0;
      img.set(x, y, step(ramp, 2 + ripple + (rand() < 0.06 ? 1 : 0)));
    }
};

/** Water: deep base, wave dashes on a wrapping diagonal. */
const water: Painter = (img, palette, seed) => {
  const ramp = rampOf(palette, "water");
  const n = noise2(seed, 4);
  for (let y = 0; y < TILE; y++)
    for (let x = 0; x < TILE; x++) {
      // Short wave dashes on alternate rows, only where the noise is high
      const wave = y % 8 === (x < 8 ? 2 : 6) && (x + Math.floor(n(x, y) * 5)) % 7 < 3 && n(x, y) > 0.45;
      img.set(x, y, step(ramp, wave ? 3 : 1 + Math.round(n(x, y) * 0.8)));
    }
};

/** Cobbles: rounded stones in offset rows, lit on the upper left, dark mortar. */
const cobble: Painter = (img, palette, seed) => {
  const ramp = rampOf(palette, "stone");
  const rand = seededRandom(seed);
  img.rect(0, 0, TILE, TILE, step(ramp, 0));
  for (let row = 0; row < 4; row++) {
    const offset = row % 2 ? 2 : 0;
    for (let col = -1; col < 4; col++) {
      const x0 = col * 4 + offset;
      const y0 = row * 4;
      const tone = 2 + (rand() < 0.3 ? -1 : 0) + (rand() < 0.2 ? 1 : 0);
      for (let y = 0; y < 3; y++)
        for (let x = 0; x < 3; x++) {
          const corner = (x === 0 || x === 2) && (y === 0 || y === 2) && rand() < 0.6;
          if (corner) continue;
          const lit = x === 0 || y === 0 ? 1 : x === 2 || y === 2 ? -1 : 0;
          img.set((((x0 + x) % TILE) + TILE) % TILE, y0 + y, step(ramp, tone + lit));
        }
    }
  }
};

/** Planks: vertical boards with grain, knots and nail heads. */
const planks: Painter = (img, palette, seed) => {
  const ramp = rampOf(palette, "wood");
  const rand = seededRandom(seed);
  for (let board = 0; board < 4; board++) {
    const tone = 2 + (rand() < 0.3 ? 1 : 0) - (rand() < 0.2 ? 1 : 0);
    const end = Math.floor(rand() * TILE);
    for (let y = 0; y < TILE; y++)
      for (let x = 0; x < 4; x++) {
        const px = board * 4 + x;
        let t = tone + (x === 0 ? 1 : 0) + ((y * 7 + board * 3) % 11 === 0 ? -1 : 0);
        if (x === 3 || y === end) t = 0;
        img.set(px, y, step(ramp, t));
      }
    img.set(board * 4 + 1, (end + 2) % TILE, step(rampOf(palette, "grey"), 3));
  }
};

/** Roof shingles: overlapping rows with a dark lower lip. */
function roof(rampName: string): Painter {
  return (img, palette, seed) => {
    const ramp = rampOf(palette, rampName);
    const rand = seededRandom(seed);
    for (let row = 0; row < 4; row++) {
      const offset = row % 2 ? 2 : 0;
      for (let y = 0; y < 4; y++)
        for (let x = 0; x < TILE; x++) {
          const edge = (x + offset) % 4 === 0;
          const t = y === 3 ? 0 : y === 0 ? 3 : edge ? 1 : 2;
          img.set(x, row * 4 + y, step(ramp, t + (rand() < 0.04 ? 1 : 0)));
        }
    }
  };
}

/** Stone wall: bricks in running bond with lit tops. */
const wall: Painter = (img, palette, seed) => {
  const ramp = rampOf(palette, "stone");
  const rand = seededRandom(seed);
  img.rect(0, 0, TILE, TILE, step(ramp, 0));
  for (let row = 0; row < 4; row++) {
    const offset = row % 2 ? 4 : 0;
    for (let col = -1; col < 3; col++) {
      const tone = 2 + (rand() < 0.3 ? -1 : 0) + (rand() < 0.15 ? 1 : 0);
      for (let y = 0; y < 3; y++)
        for (let x = 0; x < 7; x++) {
          const px = (((col * 8 + offset + x) % TILE) + TILE) % TILE;
          img.set(px, row * 4 + y, step(ramp, tone + (y === 0 ? 1 : y === 2 ? -1 : 0)));
        }
    }
  }
};

export const MATERIALS: Record<string, Painter> = {
  grass,
  dirt,
  sand,
  water,
  cobble,
  planks,
  roof_red: roof("roof_red"),
  roof_blue: roof("roof_blue"),
  wall,
};

/** One plain tile of a material. */
export function materialTile(name: string, palette: Palette, seed: number): PixelImage {
  const painter = MATERIALS[name];
  if (!painter) throw new Error(`Unknown material ${name}`);
  const img = new PixelImage(TILE, TILE);
  painter(img, palette, seed);
  return img;
}

export interface TransitionSpec {
  /** Material underneath (corners = 0). */
  lower: string;
  /** Material on top (corners = 1). */
  upper: string;
  /** Rim colour along the upper terrain's edge, as ramp name and step. */
  rim?: [string, number];
  /** Light lip along the upper terrain's top edge. */
  lip?: [string, number];
}

export const TRANSITIONS: TransitionSpec[] = [
  { lower: "dirt", upper: "grass", rim: ["grass", 0], lip: ["grass", 4] },
  { lower: "water", upper: "grass", rim: ["water", 4], lip: ["grass", 4] },
  { lower: "water", upper: "sand", rim: ["water", 4], lip: ["cloth_cream", 4] },
  { lower: "dirt", upper: "cobble", rim: ["stone", 0], lip: ["stone", 4] },
  { lower: "sand", upper: "grass", rim: ["grass", 0], lip: ["grass", 4] },
];

/** The 16-tile corner set for one transition, 4 x 4 in index order. */
export function transitionSet(spec: TransitionSpec, palette: Palette, seed: number): PixelImage[] {
  const lower = materialTile(spec.lower, palette, seed);
  const upper = materialTile(spec.upper, palette, seed + 17);
  const wobble = noise2(seed + 5, 4);
  const tiles: PixelImage[] = [];
  for (let index = 0; index < 16; index++) {
    const tl = (index >> 3) & 1;
    const tr = (index >> 2) & 1;
    const bl = (index >> 1) & 1;
    const br = index & 1;
    // Upper amount at a pixel: bilinear between corners, sharpened, plus noise
    const amount = (x: number, y: number) => {
      const u = (x + 0.5) / TILE;
      const v = (y + 0.5) / TILE;
      const top = tl * (1 - u) + tr * u;
      const bottom = bl * (1 - u) + br * u;
      return top * (1 - v) + bottom * v + (wobble(x, y) - 0.5) * 0.35;
    };
    const isUpper = (x: number, y: number) => {
      // Outside the tile, continue the corner field (edges match neighbours)
      const cx = Math.max(0, Math.min(TILE - 1, x));
      const cy = Math.max(0, Math.min(TILE - 1, y));
      return amount(cx, cy) >= 0.5;
    };
    const tile = new PixelImage(TILE, TILE);
    for (let y = 0; y < TILE; y++)
      for (let x = 0; x < TILE; x++) {
        if (isUpper(x, y)) {
          const below = !isUpper(x, y + 1);
          const above = !isUpper(x, y - 1);
          const side = !isUpper(x - 1, y) || !isUpper(x + 1, y);
          let color = upper.get(x, y);
          if (spec.rim && (below || side)) color = rampOf(palette, spec.rim[0])[spec.rim[1]] ?? color;
          if (spec.lip && above && !below) color = rampOf(palette, spec.lip[0])[spec.lip[1]] ?? color;
          tile.set(x, y, color);
        } else {
          // A shadow pixel just below the upper edge
          const shadow = isUpper(x, y - 1);
          const c = lower.get(x, y);
          tile.set(x, y, shadow ? (c.map((v) => Math.round(v * 0.72)) as Rgb) : c);
        }
      }
    tiles.push(tile);
  }
  return tiles;
}

/**
 * A demo field: random corner values smoothed into blobs, drawn with a
 * transition set, to show the tiles joining up.
 */
export function demoField(set: PixelImage[], columns: number, rows: number, seed: number): PixelImage {
  const field = noise2(seed, 4);
  const corner = (i: number, j: number) => (field((i / columns) * TILE, (j / rows) * TILE) > 0.5 ? 1 : 0);
  const out = new PixelImage(columns * TILE, rows * TILE);
  for (let j = 0; j < rows; j++)
    for (let i = 0; i < columns; i++) {
      const index = corner(i, j) * 8 + corner(i + 1, j) * 4 + corner(i, j + 1) * 2 + corner(i + 1, j + 1);
      out.blit(set[index], i * TILE, j * TILE);
    }
  return out;
}
