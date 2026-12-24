/**
 * Compile a block map to a Quake 3 IBSP v46 file that SHAG's `BspLoader`,
 * `MapLoader` and collision read like any MakeBSP output.
 *
 * What it writes:
 * - one textured polygon face per visible box side, with baked lightmaps
 *   (128x128 IBSP pages) from `LightBaker`;
 * - one solid brush per box, so collision traces work;
 * - a BSP tree of axis-aligned splits (`LeafTree`), so a collision trace
 *   tests only the brushes near it; every leaf is in one cluster, with a PVS
 *   that sees everything;
 * - a light grid matching the world bounds, for lighting models and sprites.
 *
 * Faces are wound clockwise seen from the front, as q3map2 writes them.
 */

import { bendBox, chamferable, chamferBox, gridNormal, type NormalGrid, SIDE_NORMALS, sideIndex } from "./Chamfer";
import { type DayCycleBakes, EVEN_LIGHT_RANGE, sunVectorAt } from "./DayCycle";
import { type Bounds, buildLeafTree } from "./LeafTree";
import { LightBaker, type LightParts } from "./Lighting";
import { type BlockMap, type Box, CLIP_TEXTURE, type DecalFace, type Vec3 } from "./MapSpec";
import { expandShapes } from "./Shapes";
import { checkSlope, slopePlanes, topAt } from "./Slope";

const LIGHTMAP_SIZE = 128;
/** FBSP pages: SHAG's default for FBSP (no `_lightmapImageSize` needed). */
const FBSP_LIGHTMAP_SIZE = 512;
/**
 * FBSP lightmap bytes are linear light over this gain (SHAG's
 * `bspLightingProfile`, worldspawn `_lightingIntensity`, written with it).
 * IBSP's curve reaches 6; 4 keeps lamps near their bake while dark
 * values keep steps of 1/64.
 */
const FBSP_GAIN = 4;
/** Deluxe light is stored divided by N·L, which is kept at least this. */
const DELUXE_MIN_COS = 0.25;
const CONTENTS_SOLID = 1;
const CONTENTS_WATER = 0x20;
const SURF_SKY = 0x4;
const SURF_NOLIGHTMAP = 0x400;
const FACE_POLYGON = 1;

/**
 * How SHAG turns an IBSP lightmap byte into light: `min(1, (b/255)^0.7 * 2)`
 * (`writeBspLightmapRgba` in `loader/bsp/mesh/lightmaps.ts`), times the IBSP
 * gain of 3 (`LIGHTMAP_INTENSITY_IBSP` in MapLoader). Storing the inverse of
 * that curve makes a baked linear value render as that value, up to 6.
 */
const LIGHTMAP_CURVE = 0.7;
const LIGHTMAP_GAIN = 2 * 3;

function lightmapByte(light: number): number {
  return toByte((Math.max(0, light) / LIGHTMAP_GAIN) ** (1 / LIGHTMAP_CURVE));
}

interface Face {
  texture: number;
  origin: Vec3;
  u: Vec3;
  v: Vec3;
  normal: Vec3;
  /** Texture coordinate axes: s and t per world unit. */
  sAxis: Vec3;
  tAxis: Vec3;
  /** Added to s and t (decals fit their texture to the face). */
  sOffset?: number;
  tOffset?: number;
  /** A sky surface: no lightmap; SHAG skips drawing it and shows the shader's skybox. */
  sky: boolean;
  /**
   * The face's outline as (a, b) points of origin + a u + b v, clockwise
   * from the front; the whole parallelogram when left out. A sloped box's
   * walls and a half's triangle are cut from their rectangles this way.
   */
  poly?: [number, number][];
  /** Luxels sample this far out along the normal (a chamfer strip lies inside its brush). */
  sampleOffset?: number;
  /** Bent normals (`bendBox`): the face is drawn as this grid, and luxels light with its normals. */
  grid?: NormalGrid;
  /** A two-sided wire strip: lit as if facing up, its deluxe direction its own normal (so N·L is 1). */
  wire?: boolean;
}

interface LightmapTile {
  page: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface CompiledBsp {
  bytes: Uint8Array;
  stats: { faces: number; brushes: number; lightmaps: number; lightVols: number; textures: string[] };
  /** The per-source bakes for day and night, when the map asks for them (see `DayCycle.ts`). */
  dayCycle?: DayCycleBakes;
}

/** A luxel to light: where it is, and where its byte goes in its page. */
interface Luxel {
  point: Vec3;
  normal: Vec3;
  page: number;
  offset: number;
  /** Its face and spot on it, for the sub-samples of `lighting.smoothing`. */
  face: Face;
  a: number;
  b: number;
  width: number;
  height: number;
}

/**
 * Where a luxel at (a, b) takes its direct-light sub-samples when the map
 * smooths shadow edges (`lighting.smoothing` = n per axis): an n x n grid
 * over the luxel's footprint, kept on the face as the centre is.
 */
function luxelSamples(face: Face, a: number, b: number, n: number, width: number, height: number): Vec3[] {
  const uLength = length(face.u);
  const vLength = length(face.v);
  const stepA = 1 / Math.max(1, width - 1);
  const stepB = 1 / Math.max(1, height - 1);
  const points: Vec3[] = [];
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      let sa = Math.min(Math.max(a + ((x + 0.5) / n - 0.5) * stepA, 0.5 / uLength), 1 - 0.5 / uLength);
      let sb = Math.min(Math.max(b + ((y + 0.5) / n - 0.5) * stepB, 0.5 / vLength), 1 - 0.5 / vLength);
      if (face.poly) [sa, sb] = clampToOutline(sa, sb, face.poly, uLength, vLength);
      let point = add(add(face.origin, scale(face.u, sa)), scale(face.v, sb));
      if (face.sampleOffset) point = add(point, scale(face.normal, face.sampleOffset));
      points.push(point);
    }
  }
  return points;
}

const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
const length = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

interface BoxSide {
  key: "top" | "bottom" | "side";
  origin: Vec3;
  u: Vec3;
  v: Vec3;
  normal: Vec3;
  /** Outline in (a, b), when the side is not the whole parallelogram (see `Face.poly`). */
  poly?: [number, number][];
  /** A half's diagonal wall. */
  diagonal?: boolean;
}

/** The six sides of a box as origin + u + v with u x v pointing out. */
function boxSides(box: Box): BoxSide[] {
  const [x0, y0, z0] = box.mins;
  const [x1, y1, z1] = box.maxs;
  const dx = x1 - x0;
  const dy = y1 - y0;
  const dz = z1 - z0;
  return [
    { key: "top", origin: [x0, y0, z1], u: [dx, 0, 0], v: [0, dy, 0], normal: [0, 0, 1] },
    { key: "bottom", origin: [x0, y0, z0], u: [0, dy, 0], v: [dx, 0, 0], normal: [0, 0, -1] },
    { key: "side", origin: [x1, y0, z0], u: [0, dy, 0], v: [0, 0, dz], normal: [1, 0, 0] },
    { key: "side", origin: [x0, y0, z0], u: [0, 0, dz], v: [0, dy, 0], normal: [-1, 0, 0] },
    { key: "side", origin: [x0, y1, z0], u: [0, 0, dz], v: [dx, 0, 0], normal: [0, 1, 0] },
    { key: "side", origin: [x0, y0, z0], u: [dx, 0, 0], v: [0, 0, dz], normal: [0, -1, 0] },
  ];
}

const RECT: [number, number][] = [
  [0, 0],
  [0, 1],
  [1, 1],
  [1, 0],
];

const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const unit = (a: Vec3): Vec3 => scale(a, 1 / (length(a) || 1));

/** An outline without repeated points (a wall whose top meets its bottom at a corner); null when nothing is left. */
function outline(points: [number, number][]): [number, number][] | null {
  const out: [number, number][] = [];
  for (const p of points) {
    const last = out[out.length - 1];
    if (last && Math.abs(last[0] - p[0]) < 1e-9 && Math.abs(last[1] - p[1]) < 1e-9) continue;
    out.push(p);
  }
  while (
    out.length > 1 &&
    Math.abs(out[0][0] - out[out.length - 1][0]) < 1e-9 &&
    Math.abs(out[0][1] - out[out.length - 1][1]) < 1e-9
  )
    out.pop();
  return out.length >= 3 ? out : null;
}

/**
 * A wall of a sloped box: its rectangle up to `maxs[2]`, with the top edge
 * brought down to the slope at each end.
 */
function wallOutline(box: Box, side: BoxSide): [number, number][] | null {
  const z0 = box.mins[2];
  const dz = box.maxs[2] - z0;
  const verticalV = side.v[2] !== 0;
  return outline(
    RECT.map(([a, b]) => {
      const top = verticalV ? b === 1 : a === 1;
      if (!top) return [a, b];
      const p = add(add(side.origin, scale(side.u, a)), scale(side.v, b));
      const h = (topAt(box, p[0], p[1]) - z0) / dz;
      return verticalV ? [a, h] : [h, b];
    }),
  );
}

/** The sides of a sloped box (`Box.slope`): the sloped top, the flat bottom, the walls under the slope and a half's diagonal. */
function slopedSides(box: Box): BoxSide[] {
  const [x0, y0, z0] = box.mins;
  const [x1, y1, z1] = box.maxs;
  const dx = x1 - x0;
  const dy = y1 - y0;
  const dz = z1 - z0;
  const c = box.slope as [number, number, number, number];
  const sides: BoxSide[] = [];
  let top: BoxSide;
  if (box.half === "x") {
    const u: Vec3 = [dx, 0, c[1] - c[0]];
    const v: Vec3 = [0, dy, c[3] - c[1]];
    top = {
      key: "top",
      origin: [x0, y0, c[0]],
      u,
      v,
      normal: unit(cross(u, v)),
      poly: [
        [0, 0],
        [1, 1],
        [1, 0],
      ],
    };
  } else if (box.half === "y") {
    const u: Vec3 = [dx, 0, c[3] - c[2]];
    const v: Vec3 = [0, dy, c[2] - c[0]];
    top = {
      key: "top",
      origin: [x0, y0, c[0]],
      u,
      v,
      normal: unit(cross(u, v)),
      poly: [
        [0, 0],
        [0, 1],
        [1, 1],
      ],
    };
  } else {
    const u: Vec3 = [dx, 0, c[1] - c[0]];
    const v: Vec3 = [0, dy, c[2] - c[0]];
    top = { key: "top", origin: [x0, y0, c[0]], u, v, normal: unit(cross(u, v)) };
  }
  sides.push(top);
  for (const side of boxSides(box)) {
    if (side.key === "top") continue;
    if (side.key === "bottom") {
      sides.push(side);
      continue;
    }
    const n = side.normal;
    // A half has only the two walls along the edges of its triangle
    if (box.half === "x" && !(n[1] === -1 || n[0] === 1)) continue;
    if (box.half === "y" && !(n[0] === -1 || n[1] === 1)) continue;
    const poly = wallOutline(box, side);
    if (poly) sides.push({ ...side, poly });
  }
  if (box.half) {
    // The diagonal wall, origin at its foot and u along the diagonal, so u x v faces out
    const v: Vec3 = [0, 0, dz];
    const wall: BoxSide =
      box.half === "x"
        ? { key: "side", origin: [x1, y1, z0], u: [-dx, -dy, 0], v, normal: unit([-dy, dx, 0]), diagonal: true }
        : { key: "side", origin: [x0, y0, z0], u: [dx, dy, 0], v, normal: unit([dy, -dx, 0]), diagonal: true };
    const poly = wallOutline(box, wall);
    if (poly) sides.push({ ...wall, poly });
  }
  return sides;
}

/** True when (a, b) is inside a clockwise outline. */
function insideOutline(a: number, b: number, poly: [number, number][]): boolean {
  for (let k = 0; k < poly.length; k++) {
    const [pa, pb] = poly[k];
    const [qa, qb] = poly[(k + 1) % poly.length];
    // Clockwise: inside is on the right of each edge
    if ((qa - pa) * (b - pb) - (qb - pb) * (a - pa) > 1e-9) return false;
  }
  return true;
}

/**
 * The luxel point for (a, b) on a face with an outline: itself when inside,
 * else the nearest point of the outline moved half a unit in, so a luxel
 * past a slope's edge or a triangle's diagonal samples the face, not the
 * box beside it.
 */
function clampToOutline(
  a: number,
  b: number,
  poly: [number, number][],
  uLength: number,
  vLength: number,
): [number, number] {
  if (insideOutline(a, b, poly)) return [a, b];
  // Work in units along u and v
  const pts = poly.map(([pa, pb]) => [pa * uLength, pb * vLength]);
  const x = a * uLength;
  const y = b * vLength;
  let best: [number, number] = [pts[0][0], pts[0][1]];
  let bestD = Infinity;
  for (let k = 0; k < pts.length; k++) {
    const [px, py] = pts[k];
    const [qx, qy] = pts[(k + 1) % pts.length];
    const ex = qx - px;
    const ey = qy - py;
    const t = Math.max(0, Math.min(1, ((x - px) * ex + (y - py) * ey) / (ex * ex + ey * ey || 1)));
    const cx = px + ex * t;
    const cy = py + ey * t;
    const d = Math.hypot(cx - x, cy - y);
    if (d < bestD) {
      bestD = d;
      best = [cx, cy];
    }
  }
  const mx = pts.reduce((sum, p) => sum + p[0], 0) / pts.length;
  const my = pts.reduce((sum, p) => sum + p[1], 0) / pts.length;
  const toward = Math.hypot(mx - best[0], my - best[1]);
  if (toward > 0.5) {
    best = [best[0] + ((mx - best[0]) / toward) * 0.5, best[1] + ((my - best[1]) / toward) * 0.5];
  }
  return [best[0] / uLength, best[1] / vLength];
}

const UP: Vec3 = [0, 0, 1];

/**
 * A wire box's strip (`Box.wire`): upright, through the middle of the box
 * across, along its longer horizontal side, from one end's height to the
 * other's, `thick` tall.
 */
function wireFace(box: Box, texture: number, textureScale: number): Face {
  const wire = box.wire as NonNullable<Box["wire"]>;
  const along = box.maxs[0] - box.mins[0] >= box.maxs[1] - box.mins[1] ? 0 : 1;
  const across = 1 - along;
  const middle = (box.mins[across] + box.maxs[across]) / 2;
  const length = box.maxs[along] - box.mins[along];
  const thick = Math.min(wire.thick, box.maxs[2] - box.mins[2]);
  const low = box.mins[2];
  const high = box.maxs[2] - thick;
  const [z0, z1] =
    wire.slant === "rise" ? [low, high] : wire.slant === "fall" ? [high, low] : [(low + high) / 2, (low + high) / 2];
  const origin: Vec3 = [0, 0, z0];
  origin[along] = box.mins[along];
  origin[across] = middle;
  const u: Vec3 = [0, 0, z1 - z0];
  u[along] = length;
  const v: Vec3 = [0, 0, thick];
  // Clockwise from the front (origin, +v, +u+v, +u): the front is u x v
  const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
  const length3 = Math.hypot(n[0], n[1], n[2]);
  const normal = n.map((c) => c / length3 + 0) as Vec3;
  const axial: Vec3 = [0, 0, 0];
  axial[across] = normal[across] > 0 ? 1 : -1;
  return { texture, origin, u, v, normal, ...textureAxes(axial, textureScale), sky: false, wire: true };
}

/** XY cell edge of the index `sideHidden` searches, in world units. */
const INDEX_CELL = 256;

/** Boxes bucketed by the XY cells they cover, so a face tests only its neighbours. */
class BoxIndex {
  private readonly cells = new Map<string, number[]>();
  private readonly stamps: Uint32Array;
  private stamp = 0;

  constructor(private readonly boxes: Box[]) {
    this.stamps = new Uint32Array(boxes.length);
    boxes.forEach((box, index) => {
      for (const key of this.keys(box.mins, box.maxs)) {
        const list = this.cells.get(key);
        if (list) list.push(index);
        else this.cells.set(key, [index]);
      }
    });
  }

  private *keys(mins: Vec3, maxs: Vec3): Generator<string> {
    const x0 = Math.floor(mins[0] / INDEX_CELL);
    const x1 = Math.floor(maxs[0] / INDEX_CELL);
    const y0 = Math.floor(mins[1] / INDEX_CELL);
    const y1 = Math.floor(maxs[1] / INDEX_CELL);
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) yield `${x},${y}`;
  }

  /** Every box whose cells meet the region, each once. */
  near(mins: Vec3, maxs: Vec3): Box[] {
    this.stamp++;
    const found: Box[] = [];
    for (const key of this.keys(mins, maxs)) {
      for (const index of this.cells.get(key) ?? []) {
        if (this.stamps[index] === this.stamp) continue;
        this.stamps[index] = this.stamp;
        found.push(this.boxes[index]);
      }
    }
    return found;
  }
}

/**
 * True when another box covers this whole side, so it can never be seen. A
 * wall is covered when the box against it reaches at least as high as the
 * wall's top at both ends (a sloped wall's top is lower than `maxs[2]`).
 */
function sideHidden(index: BoxIndex, self: Box, origin: Vec3, u: Vec3, v: Vec3, normal: Vec3): boolean {
  const axis = normal[0] !== 0 ? 0 : normal[1] !== 0 ? 1 : 2;
  const plane = origin[axis];
  const far = add(add(origin, u), v);
  const lo = [0, 1, 2].map((a) => Math.min(origin[a], far[a])) as Vec3;
  const hi = [0, 1, 2].map((a) => Math.max(origin[a], far[a])) as Vec3;
  // A wall's top at both ends of its horizontal extent
  const along = axis === 0 ? 1 : 0;
  const end = (value: number): [number, number] => (axis === 0 ? [plane, value] : [value, plane]);
  const [lx, ly] = end(lo[along]);
  const [hx, hy] = end(hi[along]);
  const selfLo = axis === 2 ? hi[2] : self.slope ? topAt(self, lx, ly) : hi[2];
  const selfHi = axis === 2 ? hi[2] : self.slope ? topAt(self, hx, hy) : hi[2];
  return index.near(lo, hi).some((other) => {
    if (other === self) return false;
    // You can see through water to what is behind it
    if (other.liquid && !self.liquid) return false;
    const touching = normal[axis] > 0 ? other.mins[axis] === plane : other.maxs[axis] === plane;
    if (!touching) return false;
    if (axis === 2) {
      // A half covers no rectangle, and a sloped top is not flat against a bottom
      if (other.half || (normal[2] < 0 && other.slope)) return false;
      for (let a = 0; a < 2; a++) if (other.mins[a] > lo[a] || other.maxs[a] < hi[a]) return false;
      return true;
    }
    if (other.mins[along] > lo[along] || other.maxs[along] < hi[along]) return false;
    if (other.mins[2] > lo[2]) return false;
    if (other.half) {
      // The side of the half against this wall must be one of its two walls
      const minSide = normal[axis] > 0;
      const has =
        axis === 0
          ? minSide
            ? other.half === "y"
            : other.half === "x"
          : minSide
            ? other.half === "x"
            : other.half === "y";
      if (!has) return false;
    }
    return topAt(other, lx, ly) >= selfLo && topAt(other, hx, hy) >= selfHi;
  });
}

/** True when the other half of the same cell stands against a half's diagonal at least as high. */
function diagonalHidden(index: BoxIndex, self: Box): boolean {
  const [x0, y0] = self.mins;
  const [x1, y1] = self.maxs;
  return index
    .near(self.mins, self.maxs)
    .some(
      (other) =>
        other !== self &&
        !!other.half &&
        other.half !== self.half &&
        !(other.liquid && !self.liquid) &&
        other.mins[0] === x0 &&
        other.mins[1] === y0 &&
        other.maxs[0] === x1 &&
        other.maxs[1] === y1 &&
        other.mins[2] <= self.mins[2] &&
        topAt(other, x0, y0) >= topAt(self, x0, y0) &&
        topAt(other, x1, y1) >= topAt(self, x1, y1),
    );
}

/** Planar texture axes: tops map X/Y, sides map their horizontal axis and Z (t runs down). */
function textureAxes(normal: Vec3, textureScale: number): { sAxis: Vec3; tAxis: Vec3 } {
  const k = 1 / textureScale;
  // A half's diagonal wall: s runs along it, as on an axial wall
  if (normal[2] === 0 && normal[0] !== 0 && normal[1] !== 0) {
    return { sAxis: [-k * normal[1], k * normal[0], 0], tAxis: [0, 0, -k] };
  }
  if (normal[2] !== 0) return { sAxis: [k, 0, 0], tAxis: [0, -k, 0] };
  if (normal[0] !== 0) return { sAxis: [0, k * normal[0], 0], tAxis: [0, 0, -k] };
  return { sAxis: [-k * normal[1], 0, 0], tAxis: [0, 0, -k] };
}

/** The t offset that takes a raised box's wall textures up with it (`Box.textureLift`); nothing for tops and flat boxes. */
function liftOffset(box: Box, normal: Vec3, textureScale: number): { tOffset?: number } {
  return box.textureLift && normal[2] === 0 ? { tOffset: box.textureLift / textureScale } : {};
}

/** The normal of a decal's face. */
const DECAL_NORMALS: Record<DecalFace, Vec3> = {
  "+x": [1, 0, 0],
  "-x": [-1, 0, 0],
  "+y": [0, 1, 0],
  "-y": [0, -1, 0],
  "+z": [0, 0, 1],
};

/**
 * Texture axes that stretch a texture once over a decal box's face: s runs
 * left to right as you look at the face, t top to bottom (on the ground, t
 * runs south, so north is the top of the texture).
 */
function decalAxes(box: Box, normal: Vec3): { sAxis: Vec3; tAxis: Vec3; sOffset: number; tOffset: number } {
  const [x0, y0, z0] = box.mins;
  const [x1, y1, z1] = box.maxs;
  if (normal[2] !== 0) {
    return {
      sAxis: [1 / (x1 - x0), 0, 0],
      sOffset: -x0 / (x1 - x0),
      tAxis: [0, -1 / (y1 - y0), 0],
      tOffset: y1 / (y1 - y0),
    };
  }
  const tAxis: Vec3 = [0, 0, -1 / (z1 - z0)];
  const tOffset = z1 / (z1 - z0);
  // Looking at the face (towards -normal) with Z up, right is (-normal) x Z
  if (normal[0] !== 0) {
    const w = y1 - y0;
    // Facing +x you look -x, and right is +y; facing -x, right is -y
    return normal[0] > 0
      ? { sAxis: [0, 1 / w, 0], sOffset: -y0 / w, tAxis, tOffset }
      : { sAxis: [0, -1 / w, 0], sOffset: y1 / w, tAxis, tOffset };
  }
  const w = x1 - x0;
  return normal[1] > 0
    ? { sAxis: [-1 / w, 0, 0], sOffset: x1 / w, tAxis, tOffset }
    : { sAxis: [1 / w, 0, 0], sOffset: -x0 / w, tAxis, tOffset };
}

/** Shelf packer over square lightmap pages. */
class LightmapAtlas {
  readonly pages: Uint8Array[] = [];
  constructor(readonly size: number) {}
  private cursorX = 0;
  private cursorY = 0;
  private shelfHeight = 0;

  allocate(width: number, height: number): LightmapTile {
    if (this.pages.length === 0) this.newPage();
    if (this.cursorX + width > this.size) {
      this.cursorX = 0;
      this.cursorY += this.shelfHeight;
      this.shelfHeight = 0;
    }
    if (this.cursorY + height > this.size) this.newPage();
    const tile = { page: this.pages.length - 1, x: this.cursorX, y: this.cursorY, width, height };
    this.cursorX += width;
    this.shelfHeight = Math.max(this.shelfHeight, height);
    return tile;
  }

  private newPage(): void {
    this.pages.push(new Uint8Array(this.size * this.size * 3));
    this.cursorX = 0;
    this.cursorY = 0;
    this.shelfHeight = 0;
  }
}

/** Little-endian binary builder for lump payloads. */
class LumpBuilder {
  private bytes = new Uint8Array(1024);
  private view = new DataView(this.bytes.buffer);
  length = 0;

  private reserve(count: number): void {
    if (this.length + count <= this.bytes.length) return;
    const next = new Uint8Array(Math.max(this.bytes.length * 2, this.length + count));
    next.set(this.bytes);
    this.bytes = next;
    this.view = new DataView(next.buffer);
  }

  int(value: number): this {
    this.reserve(4);
    this.view.setInt32(this.length, value, true);
    this.length += 4;
    return this;
  }

  float(value: number): this {
    this.reserve(4);
    this.view.setFloat32(this.length, value, true);
    this.length += 4;
    return this;
  }

  vec(value: Vec3): this {
    return this.float(value[0]).float(value[1]).float(value[2]);
  }

  ivec(value: Vec3): this {
    return this.int(value[0]).int(value[1]).int(value[2]);
  }

  byte(value: number): this {
    this.reserve(1);
    this.bytes[this.length++] = value;
    return this;
  }

  short(value: number): this {
    this.reserve(2);
    this.view.setUint16(this.length, value, true);
    this.length += 2;
    return this;
  }

  raw(data: Uint8Array): this {
    this.reserve(data.length);
    this.bytes.set(data, this.length);
    this.length += data.length;
    return this;
  }

  /** A fixed-size, zero-padded string field. */
  text(value: string, size: number): this {
    const encoded = new TextEncoder().encode(value);
    if (encoded.length >= size) throw new Error(`String too long for ${size}-byte field: ${value}`);
    this.reserve(size);
    this.bytes.fill(0, this.length, this.length + size);
    this.bytes.set(encoded, this.length);
    this.length += size;
    return this;
  }

  finish(): Uint8Array {
    return this.bytes.slice(0, this.length);
  }
}

function entityText(entities: Record<string, string>[]): string {
  const blocks = entities.map((entity) => {
    const lines = Object.entries(entity).map(([key, value]) => {
      if (/["\n]/.test(key) || /["\n]/.test(value)) throw new Error(`Invalid entity key/value: ${key}`);
      return `"${key}" "${value}"`;
    });
    return `{\n${lines.join("\n")}\n}\n`;
  });
  return `${blocks.join("")}\0`;
}

/** Q3 light grid direction bytes (longitude from +Z, latitude around Z), for a unit vector. */
function encodeDirection(direction: Vec3): [number, number] {
  const turn = (angle: number) => Math.round((angle / (2 * Math.PI)) * 256) & 255;
  const longitude = Math.acos(Math.max(-1, Math.min(1, direction[2])));
  const latitude = (Math.atan2(direction[1], direction[0]) + 2 * Math.PI) % (2 * Math.PI);
  return [turn(longitude), turn(latitude)];
}

function normalizeDirection(direction: Vec3): Vec3 {
  const length = Math.hypot(direction[0], direction[1], direction[2]) || 1;
  return direction.map((value) => Number((value / length).toFixed(4))) as Vec3;
}

const toByte = (value: number) => Math.max(0, Math.min(255, Math.round(value * 255)));

export function compileBlockMap(input: BlockMap): CompiledBsp {
  // Stairs and arches are boxes too: expand them first
  const map: BlockMap = input.shapes?.length
    ? { ...input, boxes: [...input.boxes, ...expandShapes(input.shapes)], shapes: [] }
    : input;
  if (map.boxes.length === 0) throw new Error("Block map has no boxes");
  for (const box of map.boxes) {
    for (let a = 0; a < 3; a++) {
      if (!(box.maxs[a] > box.mins[a])) throw new Error(`Box has no volume: ${box.mins} ${box.maxs}`);
    }
    checkSlope(box);
    if (box.slope && box.liquid) throw new Error(`A water volume cannot slope: ${box.mins} ${box.maxs}`);
  }

  const baker = new LightBaker(map.boxes, map.lighting, map.albedo);

  // A sky shader needs at least one surface that uses it: a slab under the
  // world whose top face is sky. SHAG skips drawing sky faces and draws the
  // shader's skybox instead.
  const boxes = [...map.boxes];
  let skyBox: Box | null = null;
  if (map.sky) {
    const lo: Vec3 = [Infinity, Infinity, Infinity];
    const hi: Vec3 = [-Infinity, -Infinity, -Infinity];
    for (const box of map.boxes) {
      for (let a = 0; a < 3; a++) {
        lo[a] = Math.min(lo[a], box.mins[a]);
        hi[a] = Math.max(hi[a], box.maxs[a]);
      }
    }
    skyBox = {
      mins: [lo[0], lo[1], lo[2] - 48],
      maxs: [hi[0], hi[1], lo[2] - 32],
      textures: { top: map.sky, side: map.sky },
    };
    boxes.push(skyBox);
  }

  // Textures: one entry per name, solid unless only liquid boxes use it
  const textureNames: string[] = [];
  const textureContents: number[] = [];
  for (const box of boxes) {
    if (box.shadowOnly && !box.clip) continue;
    const contents = box.liquid ? CONTENTS_WATER : CONTENTS_SOLID;
    const names = box.shadowOnly
      ? [CLIP_TEXTURE]
      : [box.textures.top, box.textures.side, box.textures.bottom ?? box.textures.side];
    for (const name of names) {
      const index = textureNames.indexOf(name);
      if (index < 0) {
        textureNames.push(name);
        textureContents.push(contents);
      } else if (textureContents[index] !== contents) {
        throw new Error(`Texture ${name} is used by both liquid and solid boxes`);
      }
    }
  }
  const textureIndex = (name: string) => textureNames.indexOf(name);
  const textureFlags = textureNames.map((name) => (name === map.sky ? SURF_SKY | SURF_NOLIGHTMAP : 0));

  // Planes come in pairs (p, -p), as q3map2 writes them
  const planes: { normal: Vec3; dist: number }[] = [];
  const planeLookup = new Map<string, number>();
  const planeIndex = (normal: Vec3, dist: number) => {
    // Adding 0 turns -0 into 0, so equal planes compare and serialise equal
    dist += 0;
    const key = `${normal.map((n) => Math.round(n * 1e8) + 0).join(",")}:${dist}`;
    const found = planeLookup.get(key);
    if (found !== undefined) return found;
    planeLookup.set(key, planes.length);
    planes.push({ normal, dist }, { normal: scale(normal, -1).map((n) => n + 0) as Vec3, dist: 0 - dist });
    return planes.length - 2;
  };

  // Brushes: sides in the axial order -X, +X, -Y, +Y, -Z, +Z
  const brushes: { firstSide: number; sides: number; texture: number }[] = [];
  const brushSides: { plane: number; texture: number }[] = [];
  const brushBounds: Bounds[] = [];
  for (const box of boxes) {
    // Detail boxes (`solid: false`) are drawn but have no brush, so nothing collides with them
    if (box.solid === false || box.decal || (box.shadowOnly && !box.clip) || box.wire) continue;
    // A clip box: a brush with no drawn face, all sides the clip texture
    const clip = box.shadowOnly ? textureIndex(CLIP_TEXTURE) : -1;
    const side = box.shadowOnly ? clip : textureIndex(box.textures.side);
    const top = box.shadowOnly ? clip : textureIndex(box.textures.top);
    const bottom = box.shadowOnly ? clip : textureIndex(box.textures.bottom ?? box.textures.side);
    const firstSide = brushSides.length;
    brushSides.push(
      { plane: planeIndex([-1, 0, 0], -box.mins[0]), texture: side },
      { plane: planeIndex([1, 0, 0], box.maxs[0]), texture: side },
      { plane: planeIndex([0, -1, 0], -box.mins[1]), texture: side },
      { plane: planeIndex([0, 1, 0], box.maxs[1]), texture: side },
      { plane: planeIndex([0, 0, -1], -box.mins[2]), texture: bottom },
      { plane: planeIndex([0, 0, 1], box.maxs[2]), texture: top },
    );
    // A sloped box: the axial planes above bound it (the +Z one is a bevel at its highest corner),
    // and its top and a half's diagonal cut it
    const [slopeTop, diagonal] = slopePlanes(box);
    if (slopeTop) brushSides.push({ plane: planeIndex(slopeTop.normal, slopeTop.dist), texture: top });
    if (diagonal) brushSides.push({ plane: planeIndex(diagonal.normal, diagonal.dist), texture: side });
    brushes.push({ firstSide, sides: brushSides.length - firstSide, texture: side });
    brushBounds.push({ mins: box.mins, maxs: box.maxs });
  }

  // Faces: visible box sides
  const faces: Face[] = [];
  // Decals hide nothing
  const boxIndex = new BoxIndex(boxes.filter((box) => !box.decal && !box.shadowOnly && !box.wire));
  for (const box of boxes) {
    if (box.shadowOnly) continue;
    if (box.wire) {
      faces.push(wireFace(box, textureIndex(box.textures.side), map.textureScale));
      continue;
    }
    if (box.decal) {
      const normal = DECAL_NORMALS[box.decal];
      const side =
        box.slope && box.decal === "+z"
          ? slopedSides(box)[0]
          : boxSides(box).find((s) => s.normal.every((c, i) => c === normal[i]));
      if (!side || (!box.slope && sideHidden(boxIndex, box, side.origin, side.u, side.v, side.normal))) continue;
      faces.push({
        texture: textureIndex(box.decal === "+z" ? box.textures.top : box.textures.side),
        origin: side.origin,
        u: side.u,
        v: side.v,
        normal: side.normal,
        ...decalAxes(box, side.normal),
        sky: false,
        ...(side.poly ? { poly: side.poly } : {}),
      });
      continue;
    }
    const chamferStyle = map.chamferStyle ?? "cut";
    if (map.chamfer && box !== skyBox && chamferable(box, map.chamfer, chamferStyle)) {
      const visible = [false, false, false, false, false, false];
      for (const side of boxSides(box)) {
        if (side.key === "bottom" && !box.bottomFace) continue;
        visible[sideIndex(side.normal)] = !sideHidden(boxIndex, box, side.origin, side.u, side.v, side.normal);
      }
      const occupied = (lo: Vec3, hi: Vec3) =>
        boxIndex
          .near(lo, hi)
          .some((other) => other !== box && [0, 1, 2].every((a) => other.mins[a] < hi[a] && other.maxs[a] > lo[a]));
      const soften = chamferStyle === "bend" ? bendBox : chamferBox;
      for (const piece of soften(box, map.chamfer, visible, occupied)) {
        const t = piece.textureSide;
        const name =
          t === 5 ? box.textures.top : t === 4 ? (box.textures.bottom ?? box.textures.side) : box.textures.side;
        faces.push({
          texture: textureIndex(name),
          origin: piece.origin,
          u: piece.u,
          v: piece.v,
          normal: piece.normal,
          ...textureAxes(SIDE_NORMALS[t], map.textureScale),
          ...liftOffset(box, SIDE_NORMALS[t], map.textureScale),
          sky: false,
          ...(piece.poly ? { poly: piece.poly } : {}),
          ...(piece.sampleOffset ? { sampleOffset: piece.sampleOffset } : {}),
          ...(piece.grid ? { grid: piece.grid } : {}),
        });
      }
      continue;
    }
    for (const side of box.slope ? slopedSides(box) : boxSides(box)) {
      if (box === skyBox && side.key !== "top") continue;
      if (side.key === "bottom" && !box.bottomFace) continue;
      // A liquid is drawn as its surface only: SHAG's water wants flat batches
      if (box.liquid && side.key !== "top") continue;
      if (
        side.diagonal
          ? diagonalHidden(boxIndex, box)
          : box.slope && side.key === "top"
            ? false
            : sideHidden(boxIndex, box, side.origin, side.u, side.v, side.normal)
      )
        continue;
      const name =
        side.key === "top"
          ? box.textures.top
          : side.key === "bottom"
            ? (box.textures.bottom ?? box.textures.side)
            : box.textures.side;
      faces.push({
        texture: textureIndex(name),
        origin: side.origin,
        u: side.u,
        v: side.v,
        normal: side.normal,
        ...textureAxes(side.normal, map.textureScale),
        ...liftOffset(box, side.normal, map.textureScale),
        sky: box === skyBox,
        ...(side.poly ? { poly: side.poly } : {}),
      });
    }
  }

  // Lightmaps and render geometry
  const fbsp = map.format === "fbsp";
  const deluxe = fbsp && !!map.deluxe;
  const pageSize = fbsp ? FBSP_LIGHTMAP_SIZE : LIGHTMAP_SIZE;
  // A face's lightmap number: deluxe pages sit after each lightmap page
  const pageStride = deluxe ? 2 : 1;
  const encode = fbsp ? (light: number) => toByte(Math.max(0, light) / FBSP_GAIN) : lightmapByte;
  const atlas = new LightmapAtlas(pageSize);
  const directionPages: Uint8Array[] = [];
  const vertices = new LumpBuilder();
  const meshVerts = new LumpBuilder();
  const faceLump = new LumpBuilder();
  let vertexCount = 0;
  const luxels: Luxel[] = [];
  // Lightmap tiles: sized per face, then packed texture by texture (SHAG draws one mesh per
  // texture and IBSP lightmap page, so a texture spread over many pages costs many draw
  // calls) and tallest first within a texture, so the shelves waste little
  const sizes = faces.map((face) => ({
    width: face.sky ? 2 : Math.min(pageSize, Math.ceil(length(face.u) / map.luxelSize) + 1),
    height: face.sky ? 2 : Math.min(pageSize, Math.ceil(length(face.v) / map.luxelSize) + 1),
  }));
  const tiles: LightmapTile[] = new Array(faces.length);
  const order = faces
    .map((_, i) => i)
    .sort(
      (a, b) =>
        faces[a].texture - faces[b].texture || sizes[b].height - sizes[a].height || sizes[b].width - sizes[a].width,
    );
  for (const i of order) {
    const { width, height } = sizes[i];
    tiles[i] = faces[i].sky ? { page: -1, x: 0, y: 0, width, height } : atlas.allocate(width, height);
  }
  for (const [faceIndex, face] of faces.entries()) {
    const uLength = length(face.u);
    const vLength = length(face.v);
    const { width, height } = sizes[faceIndex];
    const tile = tiles[faceIndex];
    const page = atlas.pages[tile.page] ?? new Uint8Array(pageSize * pageSize * 3);
    if (deluxe) while (directionPages.length < atlas.pages.length) directionPages.push(new Uint8Array(page.length));
    const directionPage = directionPages[tile.page];

    // A luxel samples its centre, kept half a unit inside the face so a
    // neighbouring box that shares the edge does not shadow it.
    for (let j = 0; j < (face.sky ? 0 : height); j++) {
      for (let i = 0; i < width; i++) {
        let a = Math.min(Math.max(i / (width - 1), 0.5 / uLength), 1 - 0.5 / uLength);
        let b = Math.min(Math.max(j / (height - 1), 0.5 / vLength), 1 - 0.5 / vLength);
        if (face.poly) [a, b] = clampToOutline(a, b, face.poly, uLength, vLength);
        let point = add(add(face.origin, scale(face.u, a)), scale(face.v, b));
        if (face.sampleOffset) point = add(point, scale(face.normal, face.sampleOffset));
        const normal = face.wire ? UP : face.grid ? gridNormal(face.grid, a, b) : face.normal;
        const smoothing = map.lighting.smoothing ?? 1;
        const samples = smoothing > 1 ? luxelSamples(face, a, b, smoothing, width, height) : undefined;
        const toLight: Vec3 | undefined = deluxe ? [0, 0, 0] : undefined;
        const light = baker.shade(point, normal, undefined, samples, toLight);
        const offset = ((tile.y + j) * pageSize + tile.x + i) * 3;
        if (toLight && directionPage) {
          // The renderer multiplies by N·L with this direction: store the light over it
          // (a wire's direction is its own normal, so it keeps its light from either side)
          const direction = face.wire ? face.normal : deluxeDirection(toLight, normal);
          const cos = face.wire ? 1 : Math.max(DELUXE_MIN_COS, dot(direction, normal));
          for (let c = 0; c < 3; c++) {
            light[c] /= cos;
            directionPage[offset + c] = toByte(direction[c] * 0.5 + 0.5);
          }
        }
        for (let c = 0; c < 3; c++) page[offset + c] = encode(light[c]);
        if (map.lighting.dayCycle) luxels.push({ point, normal, page: tile.page, offset, face, a, b, width, height });
      }
    }

    // Clockwise from the front: origin, +v, +u+v, +u (or the face's outline); a bent face is
    // its grid of cells, each split (0, 0) (0, 1) (1, 1) and (0, 0) (1, 1) (1, 0) as RECT is
    const grid = face.grid;
    const corners: [number, number][] = grid
      ? grid.as.flatMap((a) => grid.bs.map((b): [number, number] => [a, b]))
      : (face.poly ?? RECT);
    for (const [k, [a, b]] of corners.entries()) {
      const position = add(add(face.origin, scale(face.u, a)), scale(face.v, b));
      const lmU = (tile.x + 0.5 + a * (width - 1)) / pageSize;
      const lmV = (tile.y + 0.5 + b * (height - 1)) / pageSize;
      const normal = grid ? grid.normals[Math.floor(k / grid.bs.length)][k % grid.bs.length] : face.normal;
      vertices
        .vec(position)
        .float(dot(position, face.sAxis) + (face.sOffset ?? 0))
        .float(dot(position, face.tAxis) + (face.tOffset ?? 0));
      // FBSP: four lightmap coordinates (one per light style; only the first is used)
      for (let style = 0; style < (fbsp ? 4 : 1); style++) vertices.float(lmU).float(lmV);
      vertices.vec(normal);
      for (let style = 0; style < (fbsp ? 4 : 1); style++) vertices.byte(255).byte(255).byte(255).byte(255);
    }
    const firstMeshVert = meshVerts.length / 4;
    let indexCount = 0;
    if (grid) {
      const rows = grid.bs.length;
      for (let i = 0; i + 1 < grid.as.length; i++) {
        for (let j = 0; j + 1 < rows; j++) {
          const v00 = i * rows + j;
          const v01 = v00 + 1;
          const v10 = v00 + rows;
          const v11 = v10 + 1;
          meshVerts.int(v00).int(v01).int(v11).int(v00).int(v11).int(v10);
          indexCount += 6;
        }
      }
    } else {
      // A fan: (0, 1, 2), (0, 2, 3), ...
      for (let k = 1; k + 1 < corners.length; k++) {
        meshVerts
          .int(0)
          .int(k)
          .int(k + 1);
        indexCount += 3;
      }
    }

    faceLump
      .int(face.texture)
      .int(-1) // effect (fog)
      .int(FACE_POLYGON)
      .int(vertexCount)
      .int(corners.length)
      .int(firstMeshVert)
      .int(indexCount);
    if (fbsp) {
      // Light styles: style 0 (always on) in the first slot, 255 (none) in the rest
      for (let n = 0; n < 2; n++) faceLump.byte(0).byte(255).byte(255).byte(255);
      faceLump
        .int(tile.page < 0 ? -1 : tile.page * pageStride)
        .int(-1)
        .int(-1)
        .int(-1);
      faceLump.int(tile.x).int(0).int(0).int(0);
      faceLump.int(tile.y).int(0).int(0).int(0);
    } else {
      faceLump.int(tile.page).int(tile.x).int(tile.y);
    }
    faceLump
      .int(width)
      .int(height)
      .vec(face.origin)
      .vec(scale(face.u, 1 / Math.max(1, width - 1)))
      .vec(scale(face.v, 1 / Math.max(1, height - 1)))
      .vec(face.normal)
      .int(0)
      .int(0);
    vertexCount += corners.length;
  }

  // World bounds
  const mins: Vec3 = [Infinity, Infinity, Infinity];
  const maxs: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const box of boxes) {
    for (let a = 0; a < 3; a++) {
      mins[a] = Math.min(mins[a], box.mins[a]);
      maxs[a] = Math.max(maxs[a], box.maxs[a]);
    }
  }

  // Light grid, sized exactly as BspLoader.calculateLightGrid predicts
  const grid = map.gridSize;
  const gridOrigin = mins.map((m, a) => Math.ceil(m / grid[a]) * grid[a]) as Vec3;
  const gridMax = maxs.map((m, a) => Math.floor(m / grid[a]) * grid[a]) as Vec3;
  const gridCount = gridOrigin.map((o, a) => Math.max(0, Math.floor((gridMax[a] - o) / grid[a])) + 1);
  // IBSP grid points: ambient, directed light, direction (8 bytes); FBSP's are built from them
  const lightVols = new LumpBuilder();
  for (let z = 0; z < gridCount[2]; z++) {
    for (let y = 0; y < gridCount[1]; y++) {
      for (let x = 0; x < gridCount[0]; x++) {
        const point: Vec3 = [gridOrigin[0] + x * grid[0], gridOrigin[1] + y * grid[1], gridOrigin[2] + z * grid[2]];
        const sample = baker.gridSample(point);
        const direction = encodeDirection(sample.direction);
        for (let c = 0; c < 3; c++) lightVols.byte(toByte(sample.ambient[c] / 2));
        for (let c = 0; c < 3; c++) lightVols.byte(toByte(sample.directional[c] / 2));
        lightVols.byte(direction[0]).byte(direction[1]);
      }
    }
  }

  const dayCycle = map.lighting.dayCycle
    ? bakeDayCycle(
        map,
        baker,
        luxels,
        atlas.pages.length,
        pageSize,
        deluxe,
        { origin: gridOrigin, size: grid, count: gridCount as Vec3 },
        (parts) => {
          const bytes = new Uint8Array(lightVols.length);
          let o = 0;
          for (let z = 0; z < gridCount[2]; z++) {
            for (let y = 0; y < gridCount[1]; y++) {
              for (let x = 0; x < gridCount[0]; x++) {
                const point: Vec3 = [
                  gridOrigin[0] + x * grid[0],
                  gridOrigin[1] + y * grid[1],
                  gridOrigin[2] + z * grid[2],
                ];
                const sample = baker.gridSample(point, parts);
                const direction = encodeDirection(sample.direction);
                for (let c = 0; c < 3; c++) bytes[o++] = toByte(sample.ambient[c] / 2);
                for (let c = 0; c < 3; c++) bytes[o++] = toByte(sample.directional[c] / 2);
                bytes[o++] = direction[0];
                bytes[o++] = direction[1];
              }
            }
          }
          return bytes;
        },
      )
    : undefined;

  // The BSP tree: leaves of few brushes, so a trace tests only those it passes
  const imins = mins.map(Math.floor) as Vec3;
  const imaxs = maxs.map(Math.ceil) as Vec3;
  const tree = buildLeafTree({ mins: imins, maxs: imaxs }, brushBounds, faces.map(faceBounds));
  const nodeLump = new LumpBuilder();
  if (tree.nodes.length) {
    for (const node of tree.nodes) {
      const normal = [0, 0, 0] as Vec3;
      normal[node.axis] = 1;
      nodeLump
        .int(planeIndex(normal, node.dist))
        .int(node.children[0])
        .int(node.children[1])
        .ivec(node.mins.map(Math.floor) as Vec3)
        .ivec(node.maxs.map(Math.ceil) as Vec3);
    }
  } else {
    // One node splitting nothing: everything is in front, in leaf 0, and leaf 1 behind is empty
    tree.leaves.push({ brushes: [], faces: [], mins: imins, maxs: imaxs });
    nodeLump
      .int(planeIndex([0, 0, 1], Math.floor(mins[2]) - 64))
      .int(-1)
      .int(-2)
      .ivec(imins)
      .ivec(imaxs);
  }
  const leafLump = new LumpBuilder();
  const leafFaces = new LumpBuilder();
  const leafBrushes = new LumpBuilder();
  let leafFaceCount = 0;
  let leafBrushCount = 0;
  for (const leaf of tree.leaves) {
    leafLump
      .int(0) // cluster: the one that sees everything
      .int(0) // area
      .ivec(leaf.mins.map(Math.floor) as Vec3)
      .ivec(leaf.maxs.map(Math.ceil) as Vec3)
      .int(leafFaceCount)
      .int(leaf.faces.length)
      .int(leafBrushCount)
      .int(leaf.brushes.length);
    for (const face of leaf.faces) leafFaces.int(face);
    for (const brush of leaf.brushes) leafBrushes.int(brush);
    leafFaceCount += leaf.faces.length;
    leafBrushCount += leaf.brushes.length;
  }

  const lumps: Uint8Array[] = [];
  lumps[0] = new TextEncoder().encode(
    entityText([
      {
        classname: "worldspawn",
        message: map.title,
        gridsize: map.gridSize.join(" "),
        // The baked sun, so a game can aim its real-time sun (sprite shadows) the same way
        _sun_direction: normalizeDirection(map.lighting.sunDirection).join(" "),
        ...(fbsp ? { _lightingIntensity: String(FBSP_GAIN) } : {}),
        ...map.worldspawn,
      },
      ...map.entities,
    ]),
  );
  const textures = new LumpBuilder();
  textureNames.forEach((name, i) => {
    textures.text(name, 64).int(textureFlags[i]).int(textureContents[i]);
  });
  lumps[1] = textures.finish();
  const planeLump = new LumpBuilder();
  for (const plane of planes) planeLump.vec(plane.normal).float(plane.dist);
  lumps[2] = planeLump.finish();
  lumps[3] = nodeLump.finish();
  lumps[4] = leafLump.finish();
  lumps[5] = leafFaces.finish();
  lumps[6] = leafBrushes.finish();
  lumps[7] = new LumpBuilder().vec(mins).vec(maxs).int(0).int(faces.length).int(0).int(brushes.length).finish();
  const brushLump = new LumpBuilder();
  for (const brush of brushes) brushLump.int(brush.firstSide).int(brush.sides).int(brush.texture);
  lumps[8] = brushLump.finish();
  const sideLump = new LumpBuilder();
  // FBSP sides also name a drawn surface; none here
  for (const side of brushSides) {
    sideLump.int(side.plane).int(side.texture);
    if (fbsp) sideLump.int(-1);
  }
  lumps[9] = sideLump.finish();
  lumps[10] = vertices.finish();
  lumps[11] = meshVerts.finish();
  lumps[12] = new Uint8Array(0);
  lumps[13] = faceLump.finish();
  const lightmapLump = new LumpBuilder();
  atlas.pages.forEach((page, i) => {
    lightmapLump.raw(page);
    if (deluxe) lightmapLump.raw(directionPages[i]);
  });
  lumps[14] = lightmapLump.finish();
  if (fbsp) {
    const { records, indices } = fbspLightGrid(lightVols.finish());
    lumps[15] = records;
    lumps[17] = indices;
  } else {
    lumps[15] = lightVols.finish();
  }
  lumps[16] = new LumpBuilder().int(1).int(1).byte(1).finish();

  // Header, lump directory, then 4-byte aligned lumps
  const headerSize = 8 + lumps.length * 8;
  let offset = headerSize;
  const offsets = lumps.map((lump) => {
    const start = offset;
    offset += (lump.length + 3) & ~3;
    return start;
  });
  const bytes = new Uint8Array(offset);
  const view = new DataView(bytes.buffer);
  bytes.set(new TextEncoder().encode(fbsp ? "FBSP" : "IBSP"), 0);
  view.setInt32(4, fbsp ? 1 : 46, true);
  lumps.forEach((lump, i) => {
    view.setInt32(8 + i * 8, offsets[i], true);
    view.setInt32(12 + i * 8, lump.length, true);
    bytes.set(lump, offsets[i]);
  });

  return {
    bytes,
    stats: {
      faces: faces.length,
      brushes: brushes.length,
      lightmaps: atlas.pages.length * pageStride,
      lightVols: gridCount[0] * gridCount[1] * gridCount[2],
      textures: textureNames,
    },
    dayCycle,
  };
}

/**
 * Bake each light source of a day cycle on its own, on the same luxels and
 * grid points as the main bake, so the sets share its pages and UVs.
 */
function bakeDayCycle(
  map: BlockMap,
  baker: LightBaker,
  luxels: readonly Luxel[],
  pageCount: number,
  pageSize: number,
  deluxe: boolean,
  grid: DayCycleBakes["grid"],
  bakeGrid: (parts: LightParts) => Uint8Array,
): DayCycleBakes {
  const cycle = map.lighting.dayCycle as NonNullable<BlockMap["lighting"]["dayCycle"]>;
  const noon = baker.sunVector;
  const encode = cycle.even ? (light: number) => toByte(Math.max(0, light) / EVEN_LIGHT_RANGE) : lightmapByte;
  const bake = (parts: LightParts) => {
    const pages = Array.from({ length: pageCount }, () => new Uint8Array(pageSize * pageSize * 3));
    const directions = deluxe ? pages.map((page) => new Uint8Array(page.length)) : undefined;
    const smoothing = map.lighting.smoothing ?? 1;
    for (const luxel of luxels) {
      const samples =
        smoothing > 1 ? luxelSamples(luxel.face, luxel.a, luxel.b, smoothing, luxel.width, luxel.height) : undefined;
      const toLight: Vec3 | undefined = directions ? [0, 0, 0] : undefined;
      const light = baker.shade(luxel.point, luxel.normal, parts, samples, toLight);
      if (toLight && directions) {
        // As the BSP's deluxe pages: the light over N·L with this set's own direction
        const direction = luxel.face.wire ? luxel.face.normal : deluxeDirection(toLight, luxel.normal);
        const cos = luxel.face.wire ? 1 : Math.max(DELUXE_MIN_COS, dot(direction, luxel.normal));
        for (let c = 0; c < 3; c++) {
          light[c] /= cos;
          directions[luxel.page][luxel.offset + c] = toByte(direction[c] * 0.5 + 0.5);
        }
      }
      for (let c = 0; c < 3; c++) pages[luxel.page][luxel.offset + c] = encode(light[c]);
    }
    return { pages, ...(directions ? { directions } : {}), grid: bakeGrid(parts) };
  };
  const sets: DayCycleBakes["sets"] = [
    { name: "sky", kind: "sky", hour: 12, toSun: noon, ...bake({ sky: true }) },
    { name: "lamps", kind: "lamps", hour: 0, toSun: noon, ...bake({ points: true }) },
  ];
  for (const hour of cycle.sunHours) {
    const toSun = sunVectorAt(noon, hour);
    baker.setSunVector(toSun);
    sets.push({ name: `sun${hour}`, kind: "sun", hour, toSun, ...bake({ sun: true }) });
  }
  const moon = sunVectorAt(noon, 0);
  baker.setSunVector(moon);
  sets.push({ name: "moon", kind: "moon", hour: 0, toSun: moon, ...bake({ sun: true }) });
  baker.setSunVector(noon);
  return { pageSize, pageCount, moon: cycle.moon, ...(cycle.even ? { even: true } : {}), grid, sets };
}

/** A face's bounds: its parallelogram (an outline lies inside it). */
function faceBounds(face: Face): Bounds {
  const mins: Vec3 = [Infinity, Infinity, Infinity];
  const maxs: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const [a, b] of [
    [0, 0],
    [1, 0],
    [0, 1],
    [1, 1],
  ]) {
    for (let k = 0; k < 3; k++) {
      const c = face.origin[k] + a * face.u[k] + b * face.v[k];
      mins[k] = Math.min(mins[k], c);
      maxs[k] = Math.max(maxs[k], c);
    }
  }
  return { mins, maxs };
}

/**
 * The direction a deluxe page stores: where the light comes from, weighted
 * by brightness, leaning to the normal when nothing stands out (`toLight` is
 * the sum `LightBaker.shade` gathers). Q3 axes.
 */
function deluxeDirection(toLight: Vec3, normal: Vec3): Vec3 {
  const len = Math.hypot(toLight[0], toLight[1], toLight[2]);
  if (len < 1e-6) return normal;
  const d: Vec3 = [toLight[0] / len, toLight[1] / len, toLight[2] / len];
  // A direction behind the face lights nothing: fold it to the surface
  return dot(d, normal) > 0.05 ? d : normal;
}

/**
 * FBSP's light grid: 30-byte records (ambient and directed light for four
 * styles, the styles, the direction) shared by identical points, and a
 * 16-bit record number per grid point (the lightarray lump). Built from the
 * IBSP 8-byte points.
 */
function fbspLightGrid(points: Uint8Array): { records: Uint8Array; indices: Uint8Array } {
  const records = new LumpBuilder();
  const indices = new LumpBuilder();
  const seen = new Map<string, number>();
  for (let o = 0; o < points.length; o += 8) {
    const key = points.subarray(o, o + 8).join(",");
    let index = seen.get(key);
    if (index === undefined) {
      index = seen.size;
      if (index >= 0xffff) throw new Error("FBSP light grid has more than 65535 distinct points");
      seen.set(key, index);
      for (let c = 0; c < 3; c++) records.byte(points[o + c]);
      for (let n = 0; n < 9; n++) records.byte(0);
      for (let c = 0; c < 3; c++) records.byte(points[o + 3 + c]);
      for (let n = 0; n < 9; n++) records.byte(0);
      records.byte(0).byte(255).byte(255).byte(255);
      records.byte(points[o + 6]).byte(points[o + 7]);
    }
    indices.short(index);
  }
  return { records: records.finish(), indices: indices.finish() };
}
