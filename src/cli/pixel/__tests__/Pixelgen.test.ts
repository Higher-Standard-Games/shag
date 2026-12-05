import { describe, expect, it } from "vitest";
import { seededRandom } from "../../../engine/core/Random";
import { drawCharacter, rollGenes } from "../Characters";
import { colorsOf, Matcher, ramp, villagePalette } from "../Palette";
import { drawProp, PROP_KINDS } from "../Props";
import { TILE, TRANSITIONS, transitionSet } from "../Tiles";

const palette = villagePalette();

describe("palette", () => {
  it("builds ramps that climb in lightness", () => {
    const r = ramp({ hue: 20, saturation: 0.5 });
    const value = (c: number[]) => c[0] * 0.3 + c[1] * 0.59 + c[2] * 0.11;
    for (let i = 1; i < r.length; i++) expect(value(r[i])).toBeGreaterThan(value(r[i - 1]));
  });

  it("matches a palette colour to itself", () => {
    const colors = colorsOf(palette);
    const matcher = new Matcher(colors);
    for (const color of colors) expect(matcher.nearest(color)).toEqual(color);
  });
});

describe("characters", () => {
  it("are the same for the same seed", () => {
    const a = drawCharacter(rollGenes(5, seededRandom(5)), palette);
    const b = drawCharacter(rollGenes(5, seededRandom(5)), palette);
    expect(Buffer.from(a.data).equals(Buffer.from(b.data))).toBe(true);
  });

  it("use only palette colours", () => {
    const image = drawCharacter(rollGenes(9, seededRandom(9)), palette);
    const keys = new Set(colorsOf(palette).map((c) => c.join(",")));
    for (let y = 0; y < image.height; y++)
      for (let x = 0; x < image.width; x++)
        if (image.alpha(x, y) > 0) expect(keys.has(image.get(x, y).join(","))).toBe(true);
  });
});

describe("tiles", () => {
  it("draws the all-lower and all-upper corner tiles as one terrain each", () => {
    const set = transitionSet(TRANSITIONS[0], palette, 3);
    expect(set).toHaveLength(16);
    const grassy = (index: number) => {
      let upper = 0;
      for (let y = 0; y < TILE; y++)
        for (let x = 0; x < TILE; x++)
          if (palette.ramps.grass.some((c) => c.join() === set[index].get(x, y).join())) upper++;
      return upper / (TILE * TILE);
    };
    expect(grassy(0)).toBeLessThan(0.05);
    expect(grassy(15)).toBeGreaterThan(0.6);
  });
});

describe("props", () => {
  it("draws every kind with something in it", () => {
    for (const kind of Object.keys(PROP_KINDS)) expect(drawProp(kind, palette, 1).bounds()).not.toBeNull();
  });
});
