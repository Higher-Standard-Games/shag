/**
 * Paper-doll character generator: a character is a set of genes (body build,
 * skin, hair style and colour, top, bottom, shoes, accessory), each layer
 * drawn procedurally for four directions and a four-frame walk, then
 * outlined. Colours come from palette ramps by name, so the same genes under
 * another palette are a palette swap.
 *
 * Frame: 16 x 24 pixels, feet on row 22, one free pixel round the figure for
 * the outline. Sheet per character: 4 columns (stand, step, stand, other
 * step) x 4 rows (down, left, right, up), the usual RPG layout.
 */

import { type Palette, type Rgb, rampOf } from "./Palette";
import { PixelImage } from "./PixelImage";

export const FRAME_W = 16;
export const FRAME_H = 24;
export const DIRECTIONS = ["down", "left", "right", "up"] as const;
export type Direction = (typeof DIRECTIONS)[number];

export const HAIR_STYLES = ["short", "long", "bun", "spiky", "bald", "hood", "hat"] as const;
export const TOPS = ["tunic", "vest", "apron", "robe"] as const;
export const BOTTOMS = ["trousers", "skirt", "shorts"] as const;
export const ACCESSORIES = ["none", "belt", "scarf", "satchel"] as const;

export interface Genes {
  seed: number;
  /** 0 slim, 1 regular, 2 broad. */
  build: 0 | 1 | 2;
  /** Taller adults stand 1 pixel higher. */
  tall: boolean;
  skin: string;
  hair: string;
  hairStyle: (typeof HAIR_STYLES)[number];
  top: (typeof TOPS)[number];
  topRamp: string;
  trimRamp: string;
  bottom: (typeof BOTTOMS)[number];
  bottomRamp: string;
  shoes: string;
  accessory: (typeof ACCESSORIES)[number];
  accessoryRamp: string;
}

const SKINS = ["skin", "skin", "skin_dark"];
const HAIRS = ["hair_brown", "hair_blond", "hair_black", "hair_red", "grey"];
const CLOTHS = ["cloth_red", "cloth_blue", "cloth_green", "cloth_purple", "cloth_cream", "leather"];

function pick<T>(rand: () => number, list: readonly T[]): T {
  return list[Math.floor(rand() * list.length) % list.length];
}

/** Roll a character from a seeded random source. */
export function rollGenes(seed: number, rand: () => number): Genes {
  const top = pick(rand, TOPS);
  const topRamp = pick(rand, CLOTHS);
  let trimRamp = pick(rand, [...CLOTHS, "gold"]);
  if (trimRamp === topRamp) trimRamp = "cloth_cream";
  let bottomRamp = pick(rand, ["leather", "cloth_blue", "grey", "cloth_green", "wood"]);
  if (bottomRamp === topRamp) bottomRamp = "leather";
  return {
    seed,
    build: pick(rand, [0, 1, 1, 2] as const),
    tall: rand() < 0.5,
    skin: pick(rand, SKINS),
    hair: pick(rand, HAIRS),
    hairStyle: pick(rand, HAIR_STYLES),
    top,
    topRamp,
    trimRamp,
    bottom: top === "robe" ? "trousers" : pick(rand, BOTTOMS),
    bottomRamp,
    shoes: pick(rand, ["leather", "wood", "hair_black"]),
    accessory: pick(rand, ACCESSORIES),
    accessoryRamp: pick(rand, ["leather", "cloth_red", "cloth_cream", "gold"]),
  };
}

/** Light from the upper left: a 0..1 light amount for a point on an ellipse. */
function lit(x: number, y: number, cx: number, cy: number, rx: number, ry: number): number {
  const nx = (x + 0.5 - cx) / rx;
  const ny = (y + 0.5 - cy) / ry;
  return Math.max(0, Math.min(1, 0.55 - 0.45 * nx - 0.4 * ny));
}

/** Pick a ramp step from a light amount: deep shade 1, base 2-3, highlight 4. */
function tone(ramp: Rgb[], light: number): Rgb {
  const steps = ramp.length;
  const i = Math.max(1, Math.min(steps - 1, Math.round(1 + light * (steps - 2))));
  return ramp[i];
}

/** One frame of one character. `step` is 0 standing, -1 and 1 the two strides. */
export function drawFrame(genes: Genes, palette: Palette, direction: Direction, step: -1 | 0 | 1): PixelImage {
  const img = new PixelImage(FRAME_W, FRAME_H);
  const skin = rampOf(palette, genes.skin);
  const hair = rampOf(palette, genes.hair);
  const top = rampOf(palette, genes.topRamp);
  const trim = rampOf(palette, genes.trimRamp);
  const bottom = rampOf(palette, genes.bottomRamp);
  const shoes = rampOf(palette, genes.shoes);
  const accessory = rampOf(palette, genes.accessoryRamp);
  const ink = rampOf(palette, "outline")[0];

  const side = direction === "left" || direction === "right";
  const back = direction === "up";
  // Draw every side view facing right; "left" is mirrored at the end
  const lift = genes.tall ? 0 : 1;
  // Walking bobs the body down a pixel on the stride frames
  const bob = step === 0 ? 0 : 1;
  const half = [3, 4, 4][genes.build]; // torso half-width
  const cx = 8;
  const headY = 5 + lift + bob;
  const torsoTop = 10 + lift + bob;
  const waist = 16 + bob;
  const feet = 22;

  // Legs and feet, under everything
  const legTop = waist + 1;
  const legPairs: { x: number; dy: number }[] = side
    ? [
        { x: cx - 1 + step * 2, dy: 0 },
        { x: cx - 1 - step * 2, dy: 0 },
      ]
    : [
        { x: cx - 3, dy: step < 0 ? -1 : 0 },
        { x: cx + 1, dy: step > 0 ? -1 : 0 },
      ];
  for (const [index, leg] of legPairs.entries()) {
    const far = side && index === 1;
    for (let y = legTop; y < feet + leg.dy; y++) {
      const bare = genes.bottom === "shorts" && y > legTop + 1;
      const ramp = bare ? skin : bottom;
      img.set(leg.x, y, tone(ramp, far ? 0.15 : 0.6));
      img.set(leg.x + 1, y, tone(ramp, far ? 0.1 : 0.35));
    }
    const shoeY = feet + leg.dy;
    img.set(leg.x, shoeY, tone(shoes, far ? 0.15 : 0.5));
    img.set(leg.x + 1, shoeY, tone(shoes, far ? 0.1 : 0.3));
    if (side) img.set(leg.x + 2, shoeY, tone(shoes, far ? 0.1 : 0.3));
  }

  // Skirt or robe hem over the legs
  if (genes.bottom === "skirt" || genes.top === "robe") {
    const hem = genes.top === "robe" ? feet - 1 : waist + 4;
    const ramp = genes.top === "robe" ? top : bottom;
    for (let y = waist; y <= hem; y++) {
      const widen = Math.floor((y - waist) / 2);
      const w = (side ? half - 1 : half) + widen;
      for (let x = cx - w; x < cx + w; x++) img.set(x, y, tone(ramp, lit(x, y, cx, waist, w + 1, 8)));
    }
  }

  // Arms swing opposite the legs
  const swing = step;
  const drawArm = (x: number, offset: number, far: boolean) => {
    for (let y = torsoTop + 1; y <= waist - 1 + offset; y++) {
      const sleeve = y < waist - 2 + offset || genes.top === "robe";
      img.set(x, y + (y > torsoTop + 1 ? 0 : 0), tone(sleeve ? top : skin, far ? 0.15 : 0.55));
    }
    img.set(x, waist + offset, tone(skin, far ? 0.25 : 0.7));
  };
  if (side) drawArm(cx - 1 - swing, 0, true);

  // Torso
  const torsoHalf = side ? half - 1 : half;
  for (let y = torsoTop; y <= waist; y++) {
    const shoulder = y === torsoTop ? 1 : 0;
    for (let x = cx - torsoHalf + shoulder; x < cx + torsoHalf - shoulder; x++) {
      let ramp = top;
      // Vest: shirt (trim colour) shows down the middle; apron: a cream panel in front
      if (genes.top === "vest" && !side && !back && Math.abs(x + 0.5 - cx) < 1.2) ramp = trim;
      if (genes.top === "apron" && !back && y > torsoTop + 1 && Math.abs(x + 0.5 - cx) < torsoHalf - 1.5)
        ramp = rampOf(palette, "cloth_cream");
      img.set(x, y, tone(ramp, lit(x, y, cx - 1, torsoTop + 1, torsoHalf + 2, 9)));
    }
  }
  // Collar trim
  if (!back) for (let x = cx - 1; x < cx + 1; x++) img.set(side ? x + 1 : x, torsoTop, tone(trim, 0.7));

  // Accessories
  if (genes.accessory === "belt" || genes.top === "robe") {
    for (let x = cx - torsoHalf; x < cx + torsoHalf; x++) img.set(x, waist - 1, tone(accessory, 0.4));
    if (!back && !side) img.set(cx, waist - 1, tone(rampOf(palette, "gold"), 0.8));
  } else if (genes.accessory === "scarf") {
    for (let x = cx - torsoHalf; x < cx + torsoHalf; x++) img.set(x, torsoTop, tone(accessory, 0.6));
    if (!side) img.set(back ? cx + 1 : cx - 2, torsoTop + 1, tone(accessory, 0.4));
  } else if (genes.accessory === "satchel") {
    // Strap across the chest, bag on the hip
    for (let i = 0; i < waist - torsoTop; i++) {
      const x = back ? cx + torsoHalf - 1 - i : cx - torsoHalf + i;
      if (!side) img.set(x, torsoTop + i, tone(accessory, 0.35));
    }
    const bagX = side ? cx - 3 : back ? cx - torsoHalf - 1 : cx + torsoHalf - 1;
    img.rect(bagX, waist - 2, 3, 3, tone(accessory, 0.5));
    img.set(bagX, waist - 2, tone(accessory, 0.8));
  }

  // Near arms
  if (side) drawArm(cx + swing, 0, false);
  else {
    drawArm(cx - torsoHalf - 1, step > 0 ? -1 : 0, false);
    drawArm(cx + torsoHalf, step < 0 ? -1 : 0, true);
  }

  // Head
  const hx = side ? cx + 0.5 : cx;
  const rx = 3.6;
  const ry = 3.9;
  img.ellipse(hx, headY, rx, ry, (x, y) => tone(skin, lit(x, y, hx, headY, rx, ry)));
  // Neck
  img.set(cx - 1, headY + 4, tone(skin, 0.2));
  img.set(cx, headY + 4, tone(skin, 0.15));

  // Face
  const eye = rampOf(palette, "outline")[1];
  if (!back) {
    const ey = headY + 1;
    if (side) {
      img.set(cx + 2, ey, eye);
      // Nose bump
      img.set(cx + 4, ey + 1, tone(skin, 0.5));
    } else {
      img.set(cx - 2, ey, eye);
      img.set(cx + 1, ey, eye);
      img.set(cx - 1, ey + 2, tone(skin, 0.1));
      img.set(cx, ey + 2, tone(skin, 0.1));
    }
  }

  // Hair
  const style = genes.hairStyle;
  const capTop = headY - ry;
  const hairColor = (x: number, y: number) => tone(hair, lit(x, y, hx - 1, capTop + 1, rx + 1, 4));
  const onHead = (x: number, y: number) => {
    const dx = (x + 0.5 - hx) / (rx + 0.6);
    const dy = (y + 0.5 - headY) / (ry + 0.6);
    return dx * dx + dy * dy <= 1;
  };
  if (style !== "bald") {
    for (let y = Math.floor(capTop - 1); y <= headY + 6; y++) {
      for (let x = cx - 6; x <= cx + 6; x++) {
        if (!onHead(x, y) && !(style === "long" && y > headY && Math.abs(x + 0.5 - hx) <= rx + 0.5)) continue;
        const rel = y - capTop;
        let cover = false;
        if (back) cover = rel < (style === "long" ? 10 : style === "short" || style === "spiky" ? 6 : 5);
        else if (side) cover = rel < 2.5 || (x + 0.5 < hx - 0.5 && rel < (style === "long" ? 10 : 6));
        else {
          cover = rel < 2.5;
          // Sides over the ears; long hair falls to the shoulders
          if (Math.abs(x + 0.5 - hx) > rx - 1.2) cover ||= rel < (style === "long" ? 10 : 5);
          // A fringe pixel or two
          if (rel < 3.5 && (x === cx - 2 || x === cx + 1)) cover = true;
        }
        if (style === "hood" && Math.abs(x + 0.5 - hx) > rx - 1.6) cover ||= rel < 8;
        if (cover)
          img.set(x, y, style === "hood" ? tone(top, lit(x, y, hx - 1, capTop + 1, rx + 1, 6)) : hairColor(x, y));
      }
    }
    if (style === "spiky")
      for (let i = -2; i <= 2; i += 2)
        img.set(Math.round(hx + i), Math.floor(capTop - 1), hairColor(hx + i, capTop - 1));
    if (style === "bun") img.ellipse(side ? hx - 2.5 : hx, capTop - 1, 1.8, 1.6, (x, y) => hairColor(x, y));
    if (style === "hat") {
      // Brim and crown in the trim colour
      for (let x = Math.round(hx - rx - 1.5); x <= Math.round(hx + rx + 0.5); x++)
        img.set(x, Math.round(capTop + 1.5), tone(trim, 0.3));
      img.ellipse(hx, capTop + 0.5, rx - 0.8, 2, (x, y) => tone(trim, lit(x, y, hx - 1, capTop, rx, 3)));
    }
  }

  img.outline(ink);
  if (direction === "left") {
    const flipped = new PixelImage(FRAME_W, FRAME_H);
    flipped.blit(img, 0, 0, true);
    return flipped;
  }
  return img;
}

const STEPS: (-1 | 0 | 1)[] = [0, -1, 0, 1];

/** The full 4x4 sheet for one character (columns: walk frames; rows: down, left, right, up). */
export function drawCharacter(genes: Genes, palette: Palette): PixelImage {
  const out = new PixelImage(FRAME_W * 4, FRAME_H * 4);
  DIRECTIONS.forEach((direction, row) => {
    STEPS.forEach((step, column) => {
      out.blit(drawFrame(genes, palette, direction, step), column * FRAME_W, row * FRAME_H);
    });
  });
  return out;
}

/** Villager sheet for the game: one row per character, the four walk frames facing the view. */
export function drawVillagerRows(characters: Genes[], palette: Palette): PixelImage {
  const out = new PixelImage(FRAME_W * 4, FRAME_H * characters.length);
  characters.forEach((genes, row) => {
    STEPS.forEach((step, column) => {
      out.blit(drawFrame(genes, palette, "down", step), column * FRAME_W, row * FRAME_H);
    });
  });
  return out;
}
