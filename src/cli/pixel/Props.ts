/**
 * Prop generator: trees, pines, bushes, lanterns, fences, crates and barrels
 * as outlined pixel sprites, each from a seed so every call can give a
 * different but matching one. Shading uses palette ramps with light from the
 * upper left; canopies are built from overlapping leaf clumps.
 */

import { seededRandom } from "../../engine/core/Random";
import { type Palette, type Rgb, rampOf } from "./Palette";
import { PixelImage } from "./PixelImage";

export interface PropSprite {
  kind: string;
  image: PixelImage;
}

function tone(ramp: Rgb[], light: number): Rgb {
  const i = Math.max(0, Math.min(ramp.length - 1, Math.round(light * (ramp.length - 1))));
  return ramp[i];
}

/** Light for a point on a sphere of radius r at (cx, cy), from the upper left. */
function sphere(x: number, y: number, cx: number, cy: number, r: number): number {
  const nx = (x + 0.5 - cx) / r;
  const ny = (y + 0.5 - cy) / r;
  const nz = Math.sqrt(Math.max(0, 1 - nx * nx - ny * ny));
  return Math.max(0, Math.min(1, 0.15 + 0.75 * (-0.55 * nx - 0.6 * ny + 0.58 * nz)));
}

function trunk(img: PixelImage, palette: Palette, x: number, top: number, bottom: number, width: number): void {
  const wood = rampOf(palette, "wood");
  for (let y = top; y <= bottom; y++)
    for (let i = 0; i < width; i++) img.set(x + i, y, tone(wood, i === 0 ? 0.55 : i === width - 1 ? 0.1 : 0.3));
  // Roots
  img.set(x - 1, bottom, tone(wood, 0.25));
  img.set(x + width, bottom, tone(wood, 0.1));
}

/** Leafy tree: a cluster of shaded clumps over a trunk. */
function tree(palette: Palette, seed: number): PixelImage {
  const rand = seededRandom(seed);
  const img = new PixelImage(32, 48);
  const leaf = rampOf(palette, rand() < 0.25 ? "grass" : "leaf");
  trunk(img, palette, 14, 26, 45, 4);
  const clumps: [number, number, number][] = [];
  const cx = 16;
  const cy = 18;
  clumps.push([cx, cy, 10 + rand() * 2]);
  for (let i = 0; i < 6; i++) {
    const a = rand() * Math.PI * 2;
    const d = 5 + rand() * 4;
    clumps.push([cx + Math.cos(a) * d, cy + Math.sin(a) * d * 0.8, 5 + rand() * 3]);
  }
  // Draw back to front by height so lower clumps overlap upper ones
  clumps.sort((a, b) => a[1] - b[1]);
  for (const [x, y, r] of clumps) {
    img.ellipse(x, y, r, r * 0.92, (px, py) => {
      // Mix the clump's own shading with the whole canopy's, so it reads as one mass
      const local = sphere(px, py, x, y, r);
      const global = sphere(px, py, cx, cy, 14);
      const dither = (px + py) % 2 === 0 ? 0.05 : -0.05;
      return tone(leaf, 0.45 * local + 0.55 * global + dither);
    });
  }
  // Highlights: a few bright leaf pixels on the lit side
  for (let i = 0; i < 10; i++) {
    const x = Math.round(cx - 6 + rand() * 9);
    const y = Math.round(cy - 9 + rand() * 8);
    if (img.alpha(x, y) > 0) img.set(x, y, leaf[leaf.length - 1]);
  }
  if (rand() < 0.3) {
    // Fruit
    for (let i = 0; i < 5; i++) {
      const x = Math.round(cx - 8 + rand() * 16);
      const y = Math.round(cy - 4 + rand() * 10);
      if (img.alpha(x, y) > 0) img.set(x, y, rampOf(palette, "cloth_red")[3]);
    }
  }
  return img;
}

/** Pine: stacked triangle tiers. */
function pine(palette: Palette, seed: number): PixelImage {
  const rand = seededRandom(seed);
  const img = new PixelImage(24, 48);
  const leaf = rampOf(palette, "leaf");
  trunk(img, palette, 11, 36, 45, 2);
  const tiers = 4 + Math.floor(rand() * 2);
  for (let t = 0; t < tiers; t++) {
    const top = 3 + t * 7;
    const height = 12;
    for (let y = 0; y < height; y++) {
      const half = 1 + (y / height) * (5 + t * 1.3);
      for (let x = Math.round(12 - half); x < Math.round(12 + half); x++) {
        const side = (x + 0.5 - 12) / half;
        const light = 0.65 - 0.45 * side - (y === height - 1 ? 0.35 : 0) + (t / tiers) * -0.1;
        img.set(x, top + y, tone(leaf, light));
      }
    }
  }
  if (rand() < 0.5)
    for (let i = 0; i < 8; i++) {
      // Snow or light dust on the tiers' tops
      const x = Math.round(6 + rand() * 12);
      for (let y = 0; y < 48; y++)
        if (img.alpha(x, y) > 0) {
          img.set(x, y, leaf[leaf.length - 1]);
          break;
        }
    }
  return img;
}

function bush(palette: Palette, seed: number): PixelImage {
  const rand = seededRandom(seed);
  const img = new PixelImage(20, 16);
  const leaf = rampOf(palette, "grass");
  for (let i = 0; i < 4; i++) {
    const x = 5 + rand() * 10;
    const y = 8 + rand() * 3;
    const r = 4 + rand() * 2;
    img.ellipse(x, y, r, r * 0.85, (px, py) =>
      tone(leaf, 0.5 * sphere(px, py, x, y, r) + 0.5 * sphere(px, py, 10, 8, 8)),
    );
  }
  if (rand() < 0.5)
    for (let i = 0; i < 4; i++) {
      const x = Math.round(4 + rand() * 12);
      const y = Math.round(4 + rand() * 8);
      if (img.alpha(x, y) > 0) img.set(x, y, rampOf(palette, rand() < 0.5 ? "cloth_purple" : "gold")[4]);
    }
  return img;
}

function lantern(palette: Palette, seed: number): PixelImage {
  const rand = seededRandom(seed);
  const img = new PixelImage(12, 32);
  const iron = rampOf(palette, "hair_black");
  const glow = rampOf(palette, "light");
  // Post
  for (let y = 9; y < 31; y++) {
    img.set(5, y, tone(iron, 0.6));
    img.set(6, y, tone(iron, 0.2));
  }
  img.rect(4, 30, 4, 1, tone(iron, 0.3));
  // Arm and cage
  const hanging = rand() < 0.5;
  const top = hanging ? 6 : 2;
  img.rect(3, top, 6, 1, tone(iron, 0.5));
  img.rect(3, top + 6, 6, 1, tone(iron, 0.2));
  for (let y = top + 1; y < top + 6; y++) {
    img.set(3, y, tone(iron, 0.5));
    img.set(8, y, tone(iron, 0.2));
    for (let x = 4; x < 8; x++) img.set(x, y, tone(glow, 1 - Math.abs(y - top - 3) * 0.18 - (x === 7 ? 0.2 : 0)));
  }
  img.set(5, top - 1, tone(iron, 0.4));
  return img;
}

function fence(palette: Palette, seed: number): PixelImage {
  const rand = seededRandom(seed);
  const img = new PixelImage(16, 16);
  const wood = rampOf(palette, "wood");
  const posts = [1, 13];
  for (const x of posts) {
    const lean = rand() < 0.3 ? 1 : 0;
    for (let y = 3 + lean; y < 15; y++) {
      img.set(x, y, tone(wood, 0.6));
      img.set(x + 1, y, tone(wood, 0.25));
    }
  }
  for (const y of [6, 11]) {
    for (let x = 0; x < 16; x++) img.set(x, y, tone(wood, 0.55));
    for (let x = 0; x < 16; x++) img.set(x, y + 1, tone(wood, 0.2));
  }
  return img;
}

function crate(palette: Palette, seed: number): PixelImage {
  const rand = seededRandom(seed);
  const img = new PixelImage(14, 14);
  const wood = rampOf(palette, rand() < 0.5 ? "wood" : "leather");
  img.rect(1, 1, 12, 12, tone(wood, 0.45));
  for (let i = 1; i < 13; i++) {
    img.set(i, 1, tone(wood, 0.8));
    img.set(1, i, tone(wood, 0.7));
    img.set(i, 12, tone(wood, 0.15));
    img.set(12, i, tone(wood, 0.2));
    // Diagonal brace
    img.set(i, i, tone(wood, 0.25));
  }
  return img;
}

function barrel(palette: Palette, seed: number): PixelImage {
  const rand = seededRandom(seed);
  const img = new PixelImage(14, 16);
  const wood = rampOf(palette, "wood");
  const iron = rampOf(palette, "grey");
  for (let y = 1; y < 15; y++) {
    const bulge = Math.round(Math.sin(((y - 1) / 13) * Math.PI) * 1.5);
    for (let x = 2 - bulge; x < 12 + bulge; x++) {
      const light = 0.75 - ((x + 0.5 - 7) / 7) * 0.5;
      const hoop = y === 3 || y === 12;
      img.set(x, y, hoop ? tone(iron, light * 0.8) : tone(wood, light - (x % 3 === 0 ? 0.15 : 0)));
    }
  }
  // Lid
  img.ellipse(7, 1.5, 4.5, 1.2, () => tone(wood, rand() < 0.5 ? 0.85 : 0.7));
  return img;
}

export const PROP_KINDS: Record<string, (palette: Palette, seed: number) => PixelImage> = {
  tree,
  pine,
  bush,
  lantern,
  fence,
  crate,
  barrel,
};

/** One prop, outlined. */
export function drawProp(kind: string, palette: Palette, seed: number): PixelImage {
  const make = PROP_KINDS[kind];
  if (!make) throw new Error(`Unknown prop ${kind} (have ${Object.keys(PROP_KINDS).join(", ")})`);
  const img = make(palette, seed);
  img.outline(rampOf(palette, "outline")[0]);
  return img;
}
