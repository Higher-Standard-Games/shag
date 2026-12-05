/**
 * Sloped boxes: the geometry the compiler, the light baker and the `.map`
 * reader and writer share for a box whose top is a plane (`Box.slope`), or
 * the triangle half of one (`Box.half`).
 *
 * A sloped box is still an axis-aligned box from below and from the sides:
 * its bottom is flat at `mins[2]`, its sides stand on its x and y bounds,
 * and `maxs[2]` is its highest top corner. Its top is the plane through its
 * corner heights. A half keeps the triangle on one side of the diagonal
 * from (x0, y0) to (x1, y1), so two halves with their own planes cover a
 * cell whose four corners are not on one plane (a hill's curve).
 */

import type { Box, Vec3 } from "./MapSpec";

/** A half space: the points p with `normal . p <= dist`. `normal` is unit length. */
export interface HalfSpace {
  normal: Vec3;
  dist: number;
}

/** The corners of a box's top in the order `Box.slope` gives them: (x0, y0), (x1, y0), (x0, y1), (x1, y1). */
export type Corners = [number, number, number, number];

/** True when four corner heights lie on one plane. */
export function planar(c: Corners): boolean {
  return Math.abs(c[0] + c[3] - c[1] - c[2]) < 1e-6;
}

/**
 * The top plane as z = z0 + a (x - x0) + b (y - y0), from the corners a box
 * (or its half) uses: all four for a whole box (which must be planar), the
 * three of its triangle for a half.
 */
export function topGradient(box: Box): { z0: number; a: number; b: number } {
  const c = box.slope as Corners;
  const dx = box.maxs[0] - box.mins[0];
  const dy = box.maxs[1] - box.mins[1];
  if (box.half === "x") return { z0: c[0], a: (c[1] - c[0]) / dx, b: (c[3] - c[1]) / dy };
  if (box.half === "y") return { z0: c[0], a: (c[3] - c[2]) / dx, b: (c[2] - c[0]) / dy };
  return { z0: c[0], a: (c[1] - c[0]) / dx, b: (c[2] - c[0]) / dy };
}

/** The height of a box's top over (x, y): its plane for a sloped box, `maxs[2]` otherwise. */
export function topAt(box: Box, x: number, y: number): number {
  if (!box.slope) return box.maxs[2];
  const { z0, a, b } = topGradient(box);
  return z0 + a * (x - box.mins[0]) + b * (y - box.mins[1]);
}

/** The corners a box's top really has: four, or the three of its half. */
export function usedCorners(box: Box): number[] {
  const c = box.slope as Corners;
  if (box.half === "x") return [c[0], c[1], c[3]];
  if (box.half === "y") return [c[0], c[2], c[3]];
  return [...c];
}

/**
 * The planes a sloped box adds to its axis-aligned bounds: the top, and for
 * a half the diagonal. Empty for a plain box.
 */
export function slopePlanes(box: Box): HalfSpace[] {
  if (!box.slope) return [];
  const { z0, a, b } = topGradient(box);
  const [x0, y0] = box.mins;
  const length = Math.hypot(a, b, 1);
  const normal: Vec3 = [-a / length, -b / length, 1 / length];
  const planes: HalfSpace[] = [{ normal, dist: normal[0] * x0 + normal[1] * y0 + normal[2] * z0 }];
  if (box.half) planes.push(diagonalPlane(box));
  return planes;
}

/** A half's diagonal side, facing away from the corner it keeps. */
export function diagonalPlane(box: Box): HalfSpace {
  const [x0, y0] = box.mins;
  const dx = box.maxs[0] - x0;
  const dy = box.maxs[1] - y0;
  const length = Math.hypot(dx, dy);
  // "x" keeps (x1, y0): outside is towards (x0, y1), along (-dy, dx)
  const sign = box.half === "x" ? 1 : -1;
  const normal: Vec3 = [(-dy / length) * sign + 0, (dx / length) * sign + 0, 0];
  return { normal, dist: normal[0] * x0 + normal[1] * y0 };
}

/** Throws unless a box's slope is one it can have. */
export function checkSlope(box: Box): void {
  if (!box.slope) {
    if (box.half) throw new Error(`Box has a half but no slope: ${box.mins} ${box.maxs}`);
    return;
  }
  if (box.slope.length !== 4 || !box.slope.every(Number.isFinite)) throw new Error(`Bad slope ${box.slope}`);
  if (!box.half && !planar(box.slope)) throw new Error(`Slope corners not on one plane: ${box.slope}`);
  const used = usedCorners(box);
  const top = Math.max(...used);
  if (Math.abs(top - box.maxs[2]) > 1e-6) throw new Error(`Sloped box's maxs[2] ${box.maxs[2]} is not its top ${top}`);
  if (Math.min(...used) < box.mins[2]) throw new Error(`Sloped box's top goes under its bottom: ${box.slope}`);
}
