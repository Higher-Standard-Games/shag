import { describe, expect, it } from "vitest";
import type { BlockMap, Box, Vec3 } from "../MapSpec";
import { drawPlan } from "../PlanImage";

const box = (mins: Vec3, maxs: Vec3, top = "floor", extra: Partial<Box> = {}): Box => ({
  mins,
  maxs,
  textures: { top, side: "s" },
  ...extra,
});

function map(boxes: Box[], worldspawn?: Record<string, string>): BlockMap {
  return {
    name: "t",
    title: "t",
    boxes,
    lighting: {
      sunDirection: [0, 0, -1],
      sunColor: [1, 1, 1],
      skyAmbient: [0, 0, 0],
      groundAmbient: [0, 0, 0],
      points: [],
    },
    entities: [],
    luxelSize: 8,
    gridSize: [64, 64, 64],
    textureScale: 64,
    worldspawn,
  };
}

describe("drawPlan", () => {
  it("draws the area's bounds north up, a wall darker than the floor", () => {
    const plan = drawPlan(
      map(
        [
          box([0, 0, -8], [480, 240, 0]),
          box([0, 228, 0], [480, 240, 72], "cap"),
          box([0, 0, 0], [10, 10, 999], "x", { shadowOnly: true }),
        ],
        {
          _area: "0 0 480 240",
        },
      ),
      { albedo: { floor: [0.8, 0.8, 0.8], cap: [0.1, 0.1, 0.1] } },
    );
    expect(plan).toMatchObject({ width: 40, height: 20, x0: 0, y0: 0, x1: 480, y1: 240, unitsPerPixel: 12 });
    const lum = (c: number, r: number) => plan.pixels[(r * plan.width + c) * 4];
    // The wall runs along the north edge: the top row
    expect(lum(20, 0)).toBeLessThan(lum(20, 10));
    // The light blocker is not drawn; every pixel is covered
    expect(plan.pixels[(19 * plan.width + 0) * 4 + 3]).toBe(255);
  });

  it("keeps a wall thinner than a pixel and leaves empty ground clear", () => {
    const plan = drawPlan(map([box([0, 0, 0], [240, 240, 8]), box([118, 300, 0], [122, 480, 64])]));
    expect(plan.unitsPerPixel).toBe(12);
    const alpha = (c: number, r: number) => plan.pixels[(r * plan.width + c) * 4 + 3];
    expect(alpha(10, 5)).toBe(255);
    expect(alpha(2, 5)).toBe(0);
    expect(alpha(2, 30)).toBe(255);
  });
});
