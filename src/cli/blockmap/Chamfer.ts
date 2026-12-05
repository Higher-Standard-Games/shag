/**
 * Edge chamfering for block map boxes, after makebsp's automatic edge
 * chamfering (written fresh for boxes, not ported): each outside edge where
 * two drawn sides of a box meet is cut by a flat 45° strip `width` wide, the
 * sides are pulled in to meet it, and a corner where three cut edges meet
 * gets a small triangle. The strips are drawn faces with their own
 * lightmap luxels, so the bevel catches light at its own angle: a thin
 * highlight or shade line along each edge.
 *
 * Drawing only: the box's brush stays sharp, so collision is unchanged.
 *
 * An edge is cut only where it is a real outside corner along its whole
 * length: nothing beside it across either side or diagonally past it (a box
 * flush with the wall below, say). Otherwise it stays sharp, so walls built
 * of several boxes do not get grooves at their joins.
 *
 * Plain boxes only (no slope, half, decal or liquid), and only boxes at
 * least three widths across on every axis. Q3 axes (Z up).
 */

import type { Box, Vec3 } from "./MapSpec";

/** A drawn piece of a chamfered box, in the writer's face terms. */
export interface ChamferPiece {
  key: "top" | "bottom" | "side";
  origin: Vec3;
  u: Vec3;
  v: Vec3;
  normal: Vec3;
  /** Outline in (a, b) of origin + a u + b v, clockwise from the front (the whole parallelogram when left out). */
  poly?: [number, number][];
  /** The box side whose texture and texture axes it uses (normal index, see `sideIndex`). */
  textureSide: number;
  /** A strip or corner: its luxels sample this far out along the normal, past the cut-off corner of the brush. */
  sampleOffset?: number;
  /** Bent normals over the face (`bendBox`). */
  grid?: NormalGrid;
}

/**
 * Normals over a rectangular face: `normals[i][j]` at (as[i], bs[j]) in the
 * face's (a, b), both lists rising from 0 to 1. The face is drawn as this
 * grid of cells, each vertex with its normal, and a luxel's normal is the
 * bilinear blend of its cell's corners.
 */
export interface NormalGrid {
  as: number[];
  bs: number[];
  normals: Vec3[][];
}

/** The bilinear normal of a grid at (a, b), unit length. */
export function gridNormal(grid: NormalGrid, a: number, b: number): Vec3 {
  const cell = (list: number[], t: number) => {
    let k = 0;
    while (k < list.length - 2 && t > list[k + 1]) k++;
    const span = list[k + 1] - list[k];
    return [k, span > 0 ? Math.min(1, Math.max(0, (t - list[k]) / span)) : 0] as const;
  };
  const [i, s] = cell(grid.as, a);
  const [j, t] = cell(grid.bs, b);
  const n00 = grid.normals[i][j];
  const n10 = grid.normals[i + 1][j];
  const n01 = grid.normals[i][j + 1];
  const n11 = grid.normals[i + 1][j + 1];
  const n = [0, 1, 2].map(
    (k) => (1 - s) * (1 - t) * n00[k] + s * (1 - t) * n10[k] + (1 - s) * t * n01[k] + s * t * n11[k],
  ) as Vec3;
  return unit(n);
}

/** Side normals by index: -X, +X, -Y, +Y, -Z, +Z. */
export const SIDE_NORMALS: Vec3[] = [
  [-1, 0, 0],
  [1, 0, 0],
  [0, -1, 0],
  [0, 1, 0],
  [0, 0, -1],
  [0, 0, 1],
];

export const sideIndex = (normal: Vec3): number => {
  const axis = normal[0] !== 0 ? 0 : normal[1] !== 0 ? 1 : 2;
  return axis * 2 + (normal[axis] > 0 ? 1 : 0);
};

/** Whether the box can be chamfered at `width`. */
export function chamferable(box: Box, width: number, style: "cut" | "bend" = "cut"): boolean {
  if (!(width > 0) || box.slope || box.half || box.decal || box.liquid || box.shadowOnly || box.wire) return false;
  // A cut needs room for two strips and a side between; bent strips on one side may meet
  const least = style === "bend" ? width * 2 : width * 3;
  for (let a = 0; a < 3; a++) if (box.maxs[a] - box.mins[a] < least) return false;
  return true;
}

/**
 * The sides of a box with bent edges, after makebsp's normal bending: the
 * shape stays sharp, and along each softened edge a strip `width` wide on
 * each side has its normals turned toward the other side (half way at the
 * edge itself, the corner's three-way blend at a corner), so light rolls
 * over the edge as if it were rounded. One face per side, so its lightmap
 * is one tile with no seam at the strip.
 */
export function bendBox(
  box: Box,
  width: number,
  visible: readonly boolean[],
  occupied: (mins: Vec3, maxs: Vec3) => boolean,
): ChamferPiece[] {
  const soft = edgesToSoften(box, width, visible, occupied);
  const pieces: ChamferPiece[] = [];
  for (let i = 0; i < 6; i++) {
    if (!visible[i]) continue;
    const axis = i >> 1;
    const mins = [...box.mins] as Vec3;
    const maxs = [...box.maxs] as Vec3;
    mins[axis] = maxs[axis] = i & 1 ? box.maxs[axis] : box.mins[axis];
    const piece = sideRectangle(i, mins, maxs);
    // The world axes u and v run along (both point toward + from mins)
    const uAxis = piece.u.findIndex((c) => c !== 0);
    const vAxis = piece.v.findIndex((c) => c !== 0);
    const breaks = (along: number) => {
      const length = maxs[along] - mins[along];
      const lo = soft(i, along * 2);
      const hi = soft(i, along * 2 + 1);
      const list = [0];
      if (lo) list.push(width / length);
      if (hi) list.push(1 - width / length);
      list.push(1);
      return { list: [...new Set(list)].sort((x, y) => x - y), lo, hi };
    };
    const au = breaks(uAxis);
    const bv = breaks(vAxis);
    if (au.list.length === 2 && bv.list.length === 2) {
      pieces.push(piece);
      continue;
    }
    const normals = au.list.map((a) =>
      bv.list.map((b) => {
        const n = [...SIDE_NORMALS[i]] as Vec3;
        const lean = (side: number) => {
          for (let k = 0; k < 3; k++) n[k] += SIDE_NORMALS[side][k];
        };
        if (a === 0 && au.lo) lean(uAxis * 2);
        if (a === 1 && au.hi) lean(uAxis * 2 + 1);
        if (b === 0 && bv.lo) lean(vAxis * 2);
        if (b === 1 && bv.hi) lean(vAxis * 2 + 1);
        return unit(n);
      }),
    );
    pieces.push({ ...piece, grid: { as: au.list, bs: bv.list, normals } });
  }
  return pieces;
}

/** Side `i` as the axis-aligned rectangle `mins`..`maxs` (flat on its axis), u x v facing out. */
function sideRectangle(i: number, mins: Vec3, maxs: Vec3): ChamferPiece {
  const axis = i >> 1;
  const [p, q] = axis === 0 ? [1, 2] : axis === 1 ? [0, 2] : [0, 1];
  const du: Vec3 = [0, 0, 0];
  const dv: Vec3 = [0, 0, 0];
  du[p] = maxs[p] - mins[p];
  dv[q] = maxs[q] - mins[q];
  const n = SIDE_NORMALS[i];
  const [u, v] = dot(cross(du, dv), n) > 0 ? [du, dv] : [dv, du];
  const key = i === 5 ? "top" : i === 4 ? "bottom" : "side";
  return { key, origin: [...mins] as Vec3, u, v, normal: n, textureSide: i };
}

const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const unit = (a: Vec3): Vec3 => scale(a, 1 / (Math.hypot(a[0], a[1], a[2]) || 1));

/**
 * A face over `points` (planar, convex, in order either way), facing
 * `outward`: origin at the first point, u and v spanning the rest, so every
 * outline point is within the parallelogram (its lightmap tile).
 */
function polygonPiece(points: Vec3[], outward: Vec3, textureSide: number, sampleOffset: number): ChamferPiece {
  const origin = points[0];
  // u along the first edge, v across it in the plane
  const n = unit(outward);
  const uu = unit(sub(points[1], origin));
  let v = cross(n, uu);
  let u: Vec3;
  let aMin = 0;
  let aMax = 0;
  let bMin = 0;
  let bMax = 0;
  for (const p of points) {
    const d = sub(p, origin);
    aMin = Math.min(aMin, dot(d, uu));
    aMax = Math.max(aMax, dot(d, uu));
    bMin = Math.min(bMin, dot(d, v));
    bMax = Math.max(bMax, dot(d, v));
  }
  const o = add(add(origin, scale(uu, aMin)), scale(v, bMin));
  u = scale(uu, aMax - aMin);
  v = scale(v, bMax - bMin);
  // u x (n x u) = n: faces out
  const ul = dot(u, u);
  const vl = dot(v, v);
  let poly = points.map((p): [number, number] => {
    const d = sub(p, o);
    return [dot(d, u) / ul, dot(d, v) / vl];
  });
  // Clockwise in (a, b) as the writer's RECT is: negative signed area
  let area = 0;
  for (let k = 0; k < poly.length; k++) {
    const [pa, pb] = poly[k];
    const [qa, qb] = poly[(k + 1) % poly.length];
    area += pa * qb - qa * pb;
  }
  if (area > 0) poly = poly.reverse();
  return { key: "side", origin: o, u, v, normal: n, poly, textureSide, sampleOffset };
}

/**
 * The pieces of a chamfered box. `visible[i]` says whether side `i` (see
 * `SIDE_NORMALS`) is drawn; `occupied(mins, maxs)` whether any other box
 * fills part of a region.
 */
export function chamferBox(
  box: Box,
  width: number,
  visible: readonly boolean[],
  occupied: (mins: Vec3, maxs: Vec3) => boolean,
): ChamferPiece[] {
  const w = width;
  const plane = (i: number) => (i & 1 ? box.maxs[i >> 1] : box.mins[i >> 1]);
  const sign = (i: number) => (i & 1 ? 1 : -1);
  const isCut = edgesToSoften(box, w, visible, occupied);

  const pieces: ChamferPiece[] = [];

  // The sides, pulled in from each cut edge. A corner where only the edge between the two
  // other sides is cut loses a triangle: the strip there ends on this side
  for (let i = 0; i < 6; i++) {
    if (!visible[i]) continue;
    const axis = i >> 1;
    const mins = [...box.mins] as Vec3;
    const maxs = [...box.maxs] as Vec3;
    for (let j = 0; j < 6; j++) {
      if (j >> 1 === axis || !isCut(i, j)) continue;
      if (j & 1) maxs[j >> 1] -= w;
      else mins[j >> 1] += w;
    }
    const [p, q] = axis === 0 ? [1, 2] : axis === 1 ? [0, 2] : [0, 1];
    const loop: [number, number][] = [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
    ];
    const at = (cp: number, cq: number): Vec3 => {
      const v = [0, 0, 0] as Vec3;
      v[axis] = plane(i);
      v[p] = cp ? maxs[p] : mins[p];
      v[q] = cq ? maxs[q] : mins[q];
      return v;
    };
    const points: Vec3[] = [];
    let clipped = false;
    loop.forEach(([cp, cq], n) => {
      const sideP = p * 2 + cp;
      const sideQ = q * 2 + cq;
      const corner = at(cp, cq);
      if (isCut(i, sideP) || isCut(i, sideQ) || !isCut(sideP, sideQ)) {
        points.push(corner);
        return;
      }
      clipped = true;
      // Toward the previous corner, then toward the next
      for (const [np] of [loop[(n + 3) % 4], loop[(n + 1) % 4]]) {
        const moved = [...corner] as Vec3;
        if (np !== cp) moved[p] += cp ? -w : w;
        else moved[q] += cq ? -w : w;
        points.push(moved);
      }
    });
    if (!clipped) {
      mins[axis] = maxs[axis] = plane(i);
      pieces.push(sideRectangle(i, mins, maxs));
      continue;
    }
    const piece = polygonPiece(points, SIDE_NORMALS[i], i, 0);
    piece.key = i === 5 ? "top" : i === 4 ? "bottom" : "side";
    delete piece.sampleOffset;
    pieces.push(piece);
  }

  // A strip along each cut edge, ends pulled back where its neighbours are cut
  for (let i = 0; i < 6; i++) {
    for (let j = i + 1; j < 6; j++) {
      if (!isCut(i, j)) continue;
      const a = i >> 1;
      const b = j >> 1;
      const k = 3 - a - b;
      const point = (ka: number, alongI: boolean): Vec3 => {
        const p: Vec3 = [0, 0, 0];
        p[k] = ka;
        p[a] = alongI ? plane(i) : plane(i) - sign(i) * w;
        p[b] = alongI ? plane(j) - sign(j) * w : plane(j);
        return p;
      };
      const lo = k * 2;
      const hi = k * 2 + 1;
      const kMin = box.mins[k];
      const kMax = box.maxs[k];
      const pts: Vec3[] = [
        point(kMin + (isCut(i, lo) ? w : 0), true),
        point(kMax - (isCut(i, hi) ? w : 0), true),
        point(kMax - (isCut(j, hi) ? w : 0), false),
        point(kMin + (isCut(j, lo) ? w : 0), false),
      ];
      const outward = add(SIDE_NORMALS[i], SIDE_NORMALS[j]);
      // Texture from a wall rather than a top or bottom
      const textureSide = a === 2 ? j : i;
      pieces.push(polygonPiece(pts, outward, textureSide, w));
    }
  }

  // Corners: a triangle where three cut edges meet (with fewer, the sides and strips meet)
  for (const sx of [0, 1]) {
    for (const sy of [2, 3]) {
      for (const sz of [4, 5]) {
        const sides = [sx, sy, sz];
        const edges: [number, number, number][] = [
          [sx, sy, sz],
          [sx, sz, sy],
          [sy, sz, sx],
        ];
        const cuts = edges.filter(([p, q]) => isCut(p, q));
        const corner: Vec3 = [plane(sx), plane(sy), plane(sz)];
        if (cuts.length === 3) {
          const pts = sides.map((s) => {
            const p = [...corner] as Vec3;
            for (const o of sides) if (o !== s) p[o >> 1] -= sign(o) * w;
            return p;
          });
          const outward = add(add(SIDE_NORMALS[sx], SIDE_NORMALS[sy]), SIDE_NORMALS[sz]);
          pieces.push(polygonPiece(pts, outward, sx, w));
        }
      }
    }
  }
  return pieces;
}

/**
 * Which edges of a box to soften (cut or bend): both sides drawn, and
 * nothing within `width` across either side or past the edge along its whole
 * length. Returns a test for a pair of side indices.
 */
export function edgesToSoften(
  box: Box,
  width: number,
  visible: readonly boolean[],
  occupied: (mins: Vec3, maxs: Vec3) => boolean,
): (i: number, j: number) => boolean {
  const w = width;
  const plane = (i: number) => (i & 1 ? box.maxs[i >> 1] : box.mins[i >> 1]);
  const sign = (i: number) => (i & 1 ? 1 : -1);
  // Which edges are cut: both sides drawn and nothing around the edge
  const cut = new Map<number, boolean>();
  const edgeKey = (i: number, j: number) => Math.min(i, j) * 8 + Math.max(i, j);
  const isCut = (i: number, j: number) => cut.get(edgeKey(i, j)) ?? false;
  for (let i = 0; i < 6; i++) {
    for (let j = i + 1; j < 6; j++) {
      const a = i >> 1;
      const b = j >> 1;
      if (a === b || !visible[i] || !visible[j]) continue;
      const k = 3 - a - b;
      // The three quarters around the edge: across i, across j, and past both
      const region = (outA: boolean, outB: boolean) => {
        const mins: Vec3 = [0, 0, 0];
        const maxs: Vec3 = [0, 0, 0];
        mins[k] = box.mins[k];
        maxs[k] = box.maxs[k];
        for (const [axis, side, out] of [
          [a, i, outA],
          [b, j, outB],
        ] as [number, number, boolean][]) {
          const p = plane(side);
          const s = sign(side);
          const lo = out ? p : p - s * w;
          const hi = out ? p + s * w : p;
          mins[axis] = Math.min(lo, hi);
          maxs[axis] = Math.max(lo, hi);
        }
        return occupied(mins, maxs);
      };
      cut.set(edgeKey(i, j), !region(true, false) && !region(false, true) && !region(true, true));
    }
  }

  return isCut;
}
