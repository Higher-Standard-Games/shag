/**
 * Checks on a block map's boxes, before it is compiled:
 *
 * - `coplanarFaces`: two drawn boxes whose faces lie on the same plane, face
 *   the same way and overlap. Both get drawn there, so the renderer flickers
 *   between them (z-fighting): a beam inside a building whose top is flush
 *   with the roof, a sill flush with a wall. The compiler drops a face that
 *   another box's face covers whole (`coveredByCoplanar` in BspWriter);
 *   partial overlaps are left for the map to fix and listed here.
 * - `floatingGroups`: boxes that touch nothing that leads down to the
 *   ground: a group of touching boxes that is not joined to the group
 *   holding the ground.
 *
 * Plain functions over `Box` lists, no compile, no scene.
 */

import type { Box, Vec3 } from "./MapSpec";

/** XY cell of the spatial hash (world units). */
const HASH = 256;

/** Boxes that can be seen: not decals, light blockers or water. */
export function drawnBox(box: Box): boolean {
  return !box.decal && !box.shadowOnly && !box.liquid;
}

/** Boxes whose faces can z-fight: drawn boxes but wires (a wire is one strip inside its box). */
function facedBox(box: Box): boolean {
  return drawnBox(box) && !box.wire;
}

/** Boxes bucketed by the XY cells they cover. */
export class BoxHash {
  private readonly cells = new Map<number, number[]>();
  private readonly stamps: Uint32Array;
  private stamp = 0;

  constructor(
    readonly boxes: readonly Box[],
    private readonly pad = 0,
  ) {
    this.stamps = new Uint32Array(boxes.length);
    boxes.forEach((box, index) => {
      for (const key of this.keys(box.mins, box.maxs)) {
        const list = this.cells.get(key);
        if (list) list.push(index);
        else this.cells.set(key, [index]);
      }
    });
  }

  private *keys(mins: Vec3 | number[], maxs: Vec3 | number[]): Generator<number> {
    const x0 = Math.floor((mins[0] - this.pad) / HASH);
    const x1 = Math.floor((maxs[0] + this.pad) / HASH);
    const y0 = Math.floor((mins[1] - this.pad) / HASH);
    const y1 = Math.floor((maxs[1] + this.pad) / HASH);
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) yield x * 100003 + y;
  }

  /** Indices of the boxes whose cells meet the region, each once. */
  near(mins: Vec3 | number[], maxs: Vec3 | number[]): number[] {
    this.stamp++;
    const found: number[] = [];
    for (const key of this.keys(mins, maxs)) {
      for (const index of this.cells.get(key) ?? []) {
        if (this.stamps[index] === this.stamp) continue;
        this.stamps[index] = this.stamp;
        found.push(index);
      }
    }
    return found;
  }
}

export interface CoplanarFace {
  /** Box indices. */
  a: number;
  b: number;
  /** The face: axis (0 x, 1 y, 2 z) and direction (+1, -1). */
  axis: number;
  sign: number;
  plane: number;
  /** The overlap on the other two axes. */
  lo: Vec3;
  hi: Vec3;
  area: number;
  /** True when one face covers the other whole (the compiler drops the covered one). */
  covered: boolean;
}

/** The two axes of a face other than its normal axis. */
function across(axis: number): [number, number] {
  return axis === 0 ? [1, 2] : axis === 1 ? [0, 2] : [0, 1];
}

/**
 * Whether a point just outside a face is inside some other drawn box (so
 * the face is hidden there anyway).
 */
function buried(hash: BoxHash, boxes: readonly Box[], skip: number[], point: Vec3): boolean {
  for (const k of hash.near(point, point)) {
    if (skip.includes(k)) continue;
    const o = boxes[k];
    if (!drawnBox(o) || o.slope) continue;
    if ([0, 1, 2].every((a) => o.mins[a] < point[a] && o.maxs[a] > point[a])) return true;
  }
  return false;
}

/**
 * Pairs of drawn boxes with coplanar faces facing the same way that overlap
 * by more than `minArea` square units, where the overlap is not buried
 * inside a third box. Sloped boxes are left out (their tops are not on
 * axis planes) except for their flat sides.
 */
export function coplanarFaces(boxes: readonly Box[], minArea = 4): CoplanarFace[] {
  const hash = new BoxHash(boxes);
  const out: CoplanarFace[] = [];
  for (let i = 0; i < boxes.length; i++) {
    const a = boxes[i];
    if (!facedBox(a)) continue;
    for (const j of hash.near(a.mins, a.maxs)) {
      if (j <= i) continue;
      const b = boxes[j];
      if (!facedBox(b)) continue;
      for (let axis = 0; axis < 3; axis++) {
        const [p, q] = across(axis);
        for (const sign of [1, -1]) {
          // Tops of sloped boxes are not flat; bottoms are drawn only when asked
          if (axis === 2 && sign > 0 && (a.slope || b.slope)) continue;
          if (axis === 2 && sign < 0 && !(a.bottomFace && b.bottomFace)) continue;
          if (axis !== 2 && (a.slope || b.slope)) continue;
          const pa = sign > 0 ? a.maxs[axis] : a.mins[axis];
          const pb = sign > 0 ? b.maxs[axis] : b.mins[axis];
          if (pa !== pb) continue;
          const lo: Vec3 = [0, 0, 0];
          const hi: Vec3 = [0, 0, 0];
          lo[axis] = hi[axis] = pa;
          let ok = true;
          for (const c of [p, q]) {
            lo[c] = Math.max(a.mins[c], b.mins[c]);
            hi[c] = Math.min(a.maxs[c], b.maxs[c]);
            if (hi[c] <= lo[c]) ok = false;
          }
          if (!ok) continue;
          const area = (hi[p] - lo[p]) * (hi[q] - lo[q]);
          if (area <= minArea) continue;
          // Hidden by a box in front of the face: test the overlap's middle
          const mid: Vec3 = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2];
          mid[axis] += sign * 0.5;
          if (buried(hash, boxes, [i, j], mid)) continue;
          const covers = (x: Box, y: Box) => [p, q].every((c) => x.mins[c] <= y.mins[c] && x.maxs[c] >= y.maxs[c]);
          out.push({ a: i, b: j, axis, sign, plane: pa, lo, hi, area, covered: covers(a, b) || covers(b, a) });
        }
      }
    }
  }
  return out;
}

export interface FloatingGroup {
  /** Box indices. */
  boxes: number[];
  mins: Vec3;
  maxs: Vec3;
  /** Gap from the group's bottom to the nearest drawn box under it (Infinity: nothing under it). */
  gap: number;
  /** Gap sideways to the nearest drawn box beside the group at its heights (Infinity: none within 64). */
  side: number;
}

/**
 * Groups of touching drawn boxes (within `touch` units) that are not joined
 * to the largest group, the one the ground slabs make. `entityBoxes`
 * (optional) are extra boxes that count as supports, such as the bounds of
 * models standing in the map. Groups whose bottom lies within `touch` of
 * nothing are floating.
 */
export function floatingGroups(boxes: readonly Box[], touch = 1): FloatingGroup[] {
  const n = boxes.length;
  const parent = new Int32Array(n);
  for (let i = 0; i < n; i++) parent[i] = i;
  const find = (i: number): number => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]];
      i = parent[i];
    }
    return i;
  };
  const hash = new BoxHash(boxes, touch);
  const meets = (a: Box, b: Box) =>
    [0, 1, 2].every((c) => a.mins[c] <= b.maxs[c] + touch && b.mins[c] <= a.maxs[c] + touch);
  for (let i = 0; i < n; i++) {
    if (!drawnBox(boxes[i]) && !boxes[i].liquid) continue;
    for (const j of hash.near(boxes[i].mins, boxes[i].maxs)) {
      if (j <= i || (!drawnBox(boxes[j]) && !boxes[j].liquid)) continue;
      if (meets(boxes[i], boxes[j])) parent[find(i)] = find(j);
    }
  }
  const groups = new Map<number, number[]>();
  for (let i = 0; i < n; i++) {
    if (!drawnBox(boxes[i]) && !boxes[i].liquid) continue;
    const r = find(i);
    const list = groups.get(r);
    if (list) list.push(i);
    else groups.set(r, [i]);
  }
  // The ground's group: the one covering the most floor area
  let world = -1;
  let worldArea = -1;
  for (const [r, list] of groups) {
    let area = 0;
    for (const k of list) area += (boxes[k].maxs[0] - boxes[k].mins[0]) * (boxes[k].maxs[1] - boxes[k].mins[1]);
    if (area > worldArea) {
      worldArea = area;
      world = r;
    }
  }
  const out: FloatingGroup[] = [];
  for (const [r, list] of groups) {
    if (r === world) continue;
    const mins: Vec3 = [Infinity, Infinity, Infinity];
    const maxs: Vec3 = [-Infinity, -Infinity, -Infinity];
    for (const k of list) {
      for (let c = 0; c < 3; c++) {
        mins[c] = Math.min(mins[c], boxes[k].mins[c]);
        maxs[c] = Math.max(maxs[c], boxes[k].maxs[c]);
      }
    }
    // The nearest drawn box under the group's middle
    let gap = Infinity;
    const mx = (mins[0] + maxs[0]) / 2;
    const my = (mins[1] + maxs[1]) / 2;
    for (const k of hash.near([mx, my, 0], [mx, my, 0])) {
      const o = boxes[k];
      if (list.includes(k) || !drawnBox(o)) continue;
      if (o.mins[0] > mx || o.maxs[0] < mx || o.mins[1] > my || o.maxs[1] < my) continue;
      if (o.maxs[2] <= mins[2] + touch) gap = Math.min(gap, mins[2] - o.maxs[2]);
    }
    // The nearest drawn box beside it, at its heights
    let side = Infinity;
    const members = new Set(list);
    const reach = 64;
    for (const k of hash.near([mins[0] - reach, mins[1] - reach, 0], [maxs[0] + reach, maxs[1] + reach, 0])) {
      const o = boxes[k];
      if (members.has(k) || !drawnBox(o)) continue;
      if (o.maxs[2] <= mins[2] || o.mins[2] >= maxs[2]) continue;
      const dx = Math.max(0, o.mins[0] - maxs[0], mins[0] - o.maxs[0]);
      const dy = Math.max(0, o.mins[1] - maxs[1], mins[1] - o.maxs[1]);
      const d = Math.hypot(dx, dy);
      if (d <= reach) side = Math.min(side, d);
    }
    out.push({ boxes: list, mins, maxs, gap, side });
  }
  return out;
}

/**
 * Take z-fighting out of a map: for each pair of boxes with overlapping
 * coplanar faces (`coplanarFaces`), move one box's face by one unit so the
 * two no longer share the plane. The face that gives way is the smaller
 * one (the later box when they are equal): a box thicker than two units
 * there is pulled in (its face goes behind the other's, as a beam flush with
 * a roof does), a thinner one is pushed out (a patch or a sign flush with a
 * wall then shows on it). Sloped boxes, decals and water are left alone.
 * Returns how many faces moved; replaces moved boxes in `boxes` with moved copies.
 */
export function separateCoplanar(boxes: Box[], passes = 3): number {
  let moved = 0;
  for (let pass = 0; pass < passes; pass++) {
    const pairs = coplanarFaces(boxes);
    if (!pairs.length) break;
    // One move per face: key box index, axis, sign
    const moves = new Map<string, { box: number; axis: number; sign: number; delta: number }>();
    for (const f of pairs) {
      const a = boxes[f.a];
      const b = boxes[f.b];
      const [p, q] = across(f.axis);
      const area = (x: Box) => (x.maxs[p] - x.mins[p]) * (x.maxs[q] - x.mins[q]);
      const loser = area(a) < area(b) ? f.a : area(b) < area(a) ? f.b : Math.max(f.a, f.b);
      const box = boxes[loser];
      const thick = box.maxs[f.axis] - box.mins[f.axis];
      // Pull in (towards the box's inside) or push out by one unit
      const delta = thick > 2 ? -f.sign : f.sign;
      moves.set(`${loser}:${f.axis}:${f.sign}`, { box: loser, axis: f.axis, sign: f.sign, delta });
    }
    for (const m of moves.values()) {
      if (boxes[m.box].slope) continue;
      // A copy: tiles cut from one district may share box objects
      const box: Box = { ...boxes[m.box], mins: [...boxes[m.box].mins], maxs: [...boxes[m.box].maxs] };
      boxes[m.box] = box;
      if (m.sign > 0) box.maxs[m.axis] += m.delta;
      else box.mins[m.axis] += m.delta;
      moved++;
    }
  }
  return moved;
}
