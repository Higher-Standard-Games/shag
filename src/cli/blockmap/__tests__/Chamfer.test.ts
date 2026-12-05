import { describe, expect, it } from "vitest";
import { bendBox, type ChamferPiece, chamferable, chamferBox, gridNormal } from "../Chamfer";
import type { Box, Vec3 } from "../MapSpec";

const box = (mins: Vec3, maxs: Vec3): Box => ({ mins, maxs, textures: { top: "t", side: "s" } });

/** A piece's outline as world points, in drawing order. */
function corners(piece: ChamferPiece): Vec3[] {
  const poly = piece.poly ?? [
    [0, 0],
    [0, 1],
    [1, 1],
    [1, 0],
  ];
  return poly.map(([a, b]) => [0, 1, 2].map((k) => piece.origin[k] + a * piece.u[k] + b * piece.v[k]) as Vec3);
}

/**
 * Whether the outlines close a surface (sum of area x normal is zero: no
 * hole), and the volume they hold (a doubled piece would add to it). Pieces
 * may meet with T-junctions, so edges are not matched one to one.
 */
function closure(pieces: ChamferPiece[]): { open: number; volume: number } {
  const flux: Vec3 = [0, 0, 0];
  let volume = 0;
  for (const piece of pieces) {
    const pts = corners(piece);
    for (let k = 1; k + 1 < pts.length; k++) {
      const [a, b, c] = [pts[0], pts[k], pts[k + 1]];
      const e1 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
      const e2 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
      // Clockwise from the front: e2 x e1 faces out
      const n: Vec3 = [e2[1] * e1[2] - e2[2] * e1[1], e2[2] * e1[0] - e2[0] * e1[2], e2[0] * e1[1] - e2[1] * e1[0]];
      for (let i = 0; i < 3; i++) flux[i] += n[i] / 2;
      volume += (a[0] * n[0] + a[1] * n[1] + a[2] * n[2]) / 6;
    }
  }
  return { open: Math.hypot(...flux), volume };
}

/** u x v faces out along the normal, for every piece. */
function facesOut(pieces: ChamferPiece[]): boolean {
  return pieces.every((p) => {
    const c = [p.u[1] * p.v[2] - p.u[2] * p.v[1], p.u[2] * p.v[0] - p.u[0] * p.v[2], p.u[0] * p.v[1] - p.u[1] * p.v[0]];
    return c[0] * p.normal[0] + c[1] * p.normal[1] + c[2] * p.normal[2] > 0;
  });
}

describe("chamferBox", () => {
  const all = [true, true, true, true, true, true];
  const nothing = () => false;

  it("cuts every edge of a lone box: 6 sides, 12 strips, 8 corners, closed", () => {
    const pieces = chamferBox(box([0, 0, 0], [64, 64, 64]), 4, all, nothing);
    expect(pieces).toHaveLength(26);
    const { open, volume } = closure(pieces);
    expect(open).toBeLessThan(1e-6);
    // The cube less 12 edge prisms (56 x 4 x 4 / 2) and 8 corner cells, each keeping a 4^3 / 6 simplex
    expect(volume).toBeCloseTo(64 ** 3 - 12 * 56 * 8 - 8 * (64 - 64 / 6), 3);
    expect(facesOut(pieces)).toBe(true);
    // Strips at 45°: their normals have two equal parts
    const strips = pieces.filter((p) => p.sampleOffset && p.poly?.length === 4);
    expect(strips).toHaveLength(12);
  });

  it("keeps edges sharp next to a hidden side, and stays closed", () => {
    // Standing on the ground: no bottom drawn
    const visible = [true, true, true, true, false, true];
    const pieces = chamferBox(box([0, 0, 0], [64, 32, 96]), 4, visible, nothing);
    // 5 sides, 8 strips (4 top, 4 upright), 4 top corners
    expect(pieces).toHaveLength(17);
    const surface = [...pieces];
    // Close it with its bottom outline (corners cut by the upright strips), to check the rest meets
    surface.push({
      key: "bottom",
      origin: [0, 0, 0],
      u: [0, 32, 0],
      v: [64, 0, 0],
      normal: [0, 0, -1],
      textureSide: 4,
      poly: [
        [0, 60 / 64],
        [4 / 32, 1],
        [28 / 32, 1],
        [1, 60 / 64],
        [1, 4 / 64],
        [28 / 32, 0],
        [4 / 32, 0],
        [0, 4 / 64],
      ],
    });
    expect(closure(surface).open).toBeLessThan(1e-6);
  });

  it("keeps an edge sharp where a box stands flush past it", () => {
    // A lower box against the +Y wall, flush with it on X: the upright +Y edges and the
    // +Y bottom edge stay sharp, the +Y top edge is cut
    const other = box([0, 64, 0], [64, 128, 32]);
    const occupied = (mins: Vec3, maxs: Vec3) =>
      [0, 1, 2].every((a) => other.mins[a] < maxs[a] && other.maxs[a] > mins[a]);
    const pieces = chamferBox(box([0, 0, 0], [64, 64, 64]), 4, all, occupied);
    const strips = pieces.filter((p) => p.sampleOffset && p.poly?.length === 4);
    expect(strips).toHaveLength(9);
    expect(closure(pieces).open).toBeLessThan(1e-6);
  });

  it("leaves small, sloped and decal boxes alone", () => {
    expect(chamferable(box([0, 0, 0], [8, 64, 64]), 4)).toBe(false);
    expect(chamferable({ ...box([0, 0, 0], [64, 64, 64]), decal: "+z" }, 4)).toBe(false);
    expect(chamferable(box([0, 0, 0], [64, 64, 64]), 0)).toBe(false);
    expect(chamferable(box([0, 0, 0], [64, 64, 64]), 4)).toBe(true);
  });
});

describe("bendBox", () => {
  const all = [true, true, true, true, true, true];
  const close = (a: number[], b: number[]) => a.every((x, k) => Math.abs(x - b[k]) < 1e-9);

  it("keeps a lone box's sides flat and whole, with normals bent over every edge", () => {
    const pieces = bendBox(box([0, 0, 0], [64, 64, 64]), 8, all, () => false);
    expect(pieces).toHaveLength(6);
    const top = pieces.find((p) => p.normal[2] === 1)!;
    expect(
      top.u
        .concat(top.v)
        .filter((c) => c !== 0)
        .sort(),
    ).toEqual([64, 64]);
    const grid = top.grid!;
    expect(grid.as).toEqual([0, 8 / 64, 56 / 64, 1]);
    const r3 = 1 / Math.sqrt(3);
    const r2 = 1 / Math.sqrt(2);
    // Corner: all three; middle of an edge: half way; inside the strips: the side's own
    expect(close(grid.normals[0][0].map(Math.abs), [r3, r3, r3])).toBe(true);
    expect(close(gridNormal(grid, 0, 0.5).map(Math.abs), [r2, 0, r2])).toBe(true);
    expect(close(gridNormal(grid, 0.5, 0.5), [0, 0, 1])).toBe(true);
    // A quarter into the strip: a quarter turned
    const n = gridNormal(grid, 6 / 64, 0.5);
    expect(n[2]).toBeGreaterThan(r2);
    expect(n[2]).toBeLessThan(1);
  });

  it("leaves a side plain when none of its edges bends", () => {
    // Only the top drawn: its edges have no drawn neighbour, nothing bends
    const pieces = bendBox(box([0, 0, 0], [64, 64, 64]), 8, [false, false, false, false, false, true], () => false);
    expect(pieces).toHaveLength(1);
    expect(pieces[0].grid).toBeUndefined();
  });
});
