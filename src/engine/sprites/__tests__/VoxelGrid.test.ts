import { describe, expect, it } from "vitest";
import { bakeStack, partsFromTable, partsTable, VoxelGrid } from "../VoxelGrid";

describe("VoxelGrid bakeStack", () => {
  it("cuts a slice into parts by bands of rows and trims them", () => {
    const g = new VoxelGrid(40, 30, 2);
    const red = g.color([200, 0, 0]);
    // Slice 0: two bands far apart (rows 2-4 and 22-24); slice 1: one small box
    g.box(5, 2, 0, 14, 4, 0, red);
    g.box(20, 22, 0, 30, 24, 0, red);
    g.box(10, 10, 1, 11, 11, 1, red);
    const baked = bakeStack(g, { gap: 6, atlasWidth: 64 });
    const zero = baked.parts.filter((p) => p.slice === 0);
    expect(zero).toHaveLength(2);
    expect(zero.find((p) => p.sy === 2)).toMatchObject({ sx: 5, w: 10, h: 3 });
    expect(zero.find((p) => p.sy === 22)).toMatchObject({ sx: 20, w: 11, h: 3 });
    expect(baked.parts.filter((p) => p.slice === 1)).toHaveLength(1);
    expect(baked.width).toBeLessThanOrEqual(64);
    // Every filled voxel lands on an opaque atlas pixel
    for (const p of baked.parts)
      for (let y = 0; y < p.h; y++)
        for (let x = 0; x < p.w; x++) {
          const filled = g.get(p.sx + x, p.sy + y, p.slice) !== 0;
          expect(baked.rgba[((p.ay + y) * baked.width + p.ax + x) * 4 + 3] === 255).toBe(filled);
        }
    expect(partsFromTable(partsTable(baked.parts))).toEqual(baked.parts);
  });

  it("shades an underside darker than a top", () => {
    const g = new VoxelGrid(12, 12, 12);
    const white = g.color([200, 200, 200]);
    g.box(2, 2, 2, 9, 9, 9, white);
    const baked = bakeStack(g);
    const at = (slice: number) => {
      const p = baked.parts.find((q) => q.slice === slice);
      if (!p) throw new Error("no part");
      // An edge voxel in the middle of a side
      return baked.rgba[((p.ay + 4) * baked.width + p.ax) * 4];
    };
    expect(at(9)).toBeGreaterThan(at(2));
  });
});
