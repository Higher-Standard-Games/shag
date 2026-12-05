/**
 * A pixel figure on a skeleton: simple solid shapes hung on a clip's joints,
 * drawn straight into a small indexed pixel buffer from any view.
 *
 * This is the "pixel parts on a 3D rig" technique (each body part is a flat
 * drawing moved by a 3D skeleton), with the drawings generated instead of
 * hand-made: every part is a shape (a tube between two joints, or a ball at
 * one) whose pixels are decided per view and pose at the final pixel size,
 * so nothing is pixelised after the fact. Pixels hold a colour *slot* and a
 * *shade*, not a colour: the caller colours them with any palette, so many
 * people can share one set of shapes.
 *
 * Units: shape sizes are in art pixels; the skeleton is scaled by
 * `pixelsPerUnit`. View space: x right, y up, z into the screen, in pixels.
 *
 * Pure TypeScript (no Babylon): the game and command-line tools share it.
 */

import { type RigPose, rotate } from "../../animation/RigClip";

/** Shades in a pixel's low two bits. */
export const SHADE_DARK = 0;
export const SHADE_MID = 1;
export const SHADE_LIGHT = 2;
/** Outline and inner lines. */
export const SHADE_LINE = 3;

/**
 * What a part's surface shows at a point. `u` goes round the part (0 at its
 * front, which is the frame joint's +Z, -1..1), `v` along it (0 at `a`, 1 at
 * `b`; a ball's v is its height, -1..1). Return a slot, `-1` for a hole (the
 * part is not there), or `null` for the part's own slot.
 */
export type Paint = (u: number, v: number) => number | null;

interface PartBase {
  /** Colour slot (1..63). */
  slot: number;
  /** Joint whose rotation orients the part (its +Z is the part's front). */
  frame: number;
  paint?: Paint;
  /** Pull the part towards the viewer by this many pixels when depths tie (clothes over skin). */
  bias?: number;
  /** Shade the part flat (no light and dark sides). */
  flat?: boolean;
}

/** A tapering tube from joint `a` to joint `b`. */
export interface Tube extends PartBase {
  kind: "tube";
  a: number;
  b: number;
  /** Radius in pixels along the tube: [v, radius] pairs, v from 0 (at a) to 1 (at b). */
  radius: [number, number][];
  /** Depth over width of the cross-section (1 = round; a chest is about 0.65). */
  squash?: number;
  /** Lengthen the tube past a and b, in pixels (negative shortens). */
  extendA?: number;
  extendB?: number;
  /** Move both ends, in pixels, in the frame joint's axes. */
  offset?: [number, number, number];
}

/** An ellipsoid at a joint. */
export interface Ball extends PartBase {
  kind: "ball";
  joint: number;
  /** Centre offset from the joint in pixels, in the frame joint's axes. */
  offset: [number, number, number];
  /** Half sizes in pixels along the frame's x, y, z. */
  radii: [number, number, number];
}

/** A single pixel on a part's surface: an eye, a button, a badge. */
export interface Mark {
  joint: number;
  frame: number;
  /** Position from the joint in pixels, in the frame's axes. */
  offset: [number, number, number];
  /** The way it faces, in the frame's axes: hidden when turned away. */
  facing: [number, number, number];
  slot: number;
  shade?: number;
}

export type Part = Tube | Ball;

export interface RigFigure {
  parts: Part[];
  marks?: Mark[];
  /** Skeleton units (metres for Mixamo) to art pixels. */
  pixelsPerUnit: number;
}

/** Which way the figure is seen. */
export interface RigView {
  /** The viewer's direction round the figure, radians: 0 looks at its front, PI at its back. */
  yaw: number;
  /** How far the viewer looks down, radians (0 = level). */
  pitch: number;
}

/** A figure drawn in slots: `index` is slot << 2 | shade per pixel, 0 for empty. */
export class RigBuffer {
  readonly index: Uint8Array;
  readonly depth: Float32Array;
  readonly part: Uint8Array;

  constructor(
    readonly width: number,
    readonly height: number,
  ) {
    this.index = new Uint8Array(width * height);
    this.depth = new Float32Array(width * height);
    this.part = new Uint8Array(width * height);
  }

  clear(): void {
    this.index.fill(0);
    this.depth.fill(Number.POSITIVE_INFINITY);
    this.part.fill(0);
  }
}

export interface RasterOptions {
  /** Pixels between the feet and the bottom edge. */
  footMargin?: number;
  /** Outline round the figure, in the darkest colour of the slot it borders. */
  outline?: boolean;
  /** Draw a line where a part passes in front of another this many pixels deeper (0 = no inner lines). */
  innerLines?: number;
  /** Direction towards the light in view space (x right, y up, z into the screen). */
  light?: [number, number, number];
}

const DEFAULT_LIGHT: [number, number, number] = normalise([-0.55, 0.65, -0.55]);

/**
 * Draw `figure` in `pose` seen from `view` into `out` (cleared first). The
 * skeleton's origin (the ground between the feet) lands at the bottom
 * middle, `footMargin` pixels up.
 */
export function rasterizeFigure(
  figure: RigFigure,
  pose: RigPose,
  view: RigView,
  out: RigBuffer,
  options: RasterOptions = {},
): void {
  out.clear();
  const { width, height } = out;
  const s = figure.pixelsPerUnit;
  const cy = Math.cos(view.yaw);
  const sy = Math.sin(view.yaw);
  const cp = Math.cos(view.pitch);
  const sp = Math.sin(view.pitch);
  // Toward the eye (skeleton space): the figure faces +Z, so yaw 0 sees its front
  const toEye: V = [sy * cp, sp, cy * cp];
  const right: V = [cy, 0, -sy];
  const up: V = [-sy * sp, cp, -cy * sp];
  const ox = Math.floor(width / 2);
  const oy = height - 1 - (options.footMargin ?? 1);
  const light = options.light ?? DEFAULT_LIGHT;

  /** Skeleton space vector to view space (pixels; z into the screen). */
  const toView = (v: ArrayLike<number>, scale: number): V => [
    (v[0] * right[0] + v[1] * right[1] + v[2] * right[2]) * scale,
    (v[0] * up[0] + v[1] * up[1] + v[2] * up[2]) * scale,
    -(v[0] * toEye[0] + v[1] * toEye[1] + v[2] * toEye[2]) * scale,
  ];
  const jointView = (j: number): V => toView(pose.positions.subarray(j * 3, j * 3 + 3), s);
  /** A joint's frame axes in view space (unit vectors). */
  const frameView = (j: number): [V, V, V] => {
    const q = pose.rotations.subarray(j * 4, j * 4 + 4);
    return [
      toView(rotate(q, [1, 0, 0], [0, 0, 0]), 1),
      toView(rotate(q, [0, 1, 0], [0, 0, 0]), 1),
      toView(rotate(q, [0, 0, 1], [0, 0, 0]), 1),
    ];
  };

  figure.parts.forEach((part, index) => {
    const id = index + 1;
    if (part.kind === "ball") {
      const [ax, ay, az] = frameView(part.frame);
      const c = add(jointView(part.joint), combine(ax, ay, az, part.offset));
      drawEllipsoid(out, c, ax, ay, az, part.radii, part, id, light, ox, oy, (n) => [n[0], n[1]]);
      return;
    }
    const pa = jointView(part.a);
    const pb = jointView(part.b);
    let [fx, , fz] = frameView(part.frame);
    if (part.offset) {
      const [ax, ay, az] = frameView(part.frame);
      const o = combine(ax, ay, az, part.offset);
      pa[0] += o[0];
      pa[1] += o[1];
      pa[2] += o[2];
      pb[0] += o[0];
      pb[1] += o[1];
      pb[2] += o[2];
    }
    const axis = sub(pb, pa);
    const length = Math.max(1e-3, len(axis));
    const dir = scale(axis, 1 / length);
    const ea = part.extendA ?? 0;
    const eb = part.extendB ?? 0;
    const start = sub(pa, scale(dir, ea));
    const total = Math.max(1e-3, length + ea + eb);
    // Cross-section axes: the frame's x and z made square to the tube
    fz = normalise(sub(fz, scale(dir, dot(fz, dir))));
    if (!Number.isFinite(fz[0])) fz = normalise(cross(dir, [0, 0, 1]));
    fx = normalise(cross(dir, fz));
    const squash = part.squash ?? 1;
    // Spheres (ellipsoids) along the tube, under a pixel apart
    const steps = Math.max(1, Math.ceil(total * 1.25));
    for (let k = 0; k <= steps; k++) {
      const v = k / steps;
      const r = profile(part.radius, v);
      if (r <= 0.05) continue;
      const c = add(start, scale(dir, v * total));
      const radii: V = [r, r, r * squash];
      drawEllipsoid(out, c, fx, dir, fz, radii, part, id, light, ox, oy, (n) => [n[0], v]);
    }
  });

  for (const mark of figure.marks ?? []) {
    const [ax, ay, az] = frameView(mark.frame);
    const p = add(jointView(mark.joint), combine(ax, ay, az, mark.offset));
    const facing = combine(ax, ay, az, mark.facing);
    if (facing[2] > -0.15) continue;
    const x = Math.floor(ox + p[0]);
    const y = Math.floor(oy - p[1]);
    if (x < 0 || y < 0 || x >= width || y >= height) continue;
    const at = y * width + x;
    if (out.index[at] === 0 || p[2] > out.depth[at] + 1.5) continue;
    out.index[at] = (mark.slot << 2) | (mark.shade ?? SHADE_DARK);
    out.part[at] = 255;
  }

  if ((options.innerLines ?? 0) > 0) innerLines(out, options.innerLines as number);
  if (options.outline ?? true) outlineFigure(out);
}

type V = [number, number, number];

/** Draw one ellipsoid (centre c, unit axes ax ay az, half sizes radii) into the buffer. */
function drawEllipsoid(
  out: RigBuffer,
  c: V,
  ax: V,
  ay: V,
  az: V,
  radii: V,
  part: Part,
  id: number,
  light: V,
  ox: number,
  oy: number,
  coords: (unit: V) => [number, number],
): void {
  const { width, height } = out;
  // Screen extent: the ellipsoid's half width along screen x and y
  const ex = Math.hypot(ax[0] * radii[0], ay[0] * radii[1], az[0] * radii[2]);
  const ey = Math.hypot(ax[1] * radii[0], ay[1] * radii[1], az[1] * radii[2]);
  const x0 = Math.max(0, Math.floor(ox + c[0] - ex));
  const x1 = Math.min(width - 1, Math.ceil(ox + c[0] + ex));
  const y0 = Math.max(0, Math.floor(oy - c[1] - ey));
  const y1 = Math.min(height - 1, Math.ceil(oy - c[1] + ey));
  if (x0 > x1 || y0 > y1) return;
  // The ray direction (0, 0, 1) in the ellipsoid's unit space
  const d: V = [az0(ax) / radii[0], az0(ay) / radii[1], az0(az) / radii[2]];
  const dd = dot(d, d);
  const bias = part.bias ?? 0;
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      // Ray through the pixel's centre, from z = 0, in unit space
      const rx = x + 0.5 - ox - c[0];
      const ry = oy - (y + 0.5) - c[1];
      const rz = -c[2];
      const o: V = [
        (rx * ax[0] + ry * ax[1] + rz * ax[2]) / radii[0],
        (rx * ay[0] + ry * ay[1] + rz * ay[2]) / radii[1],
        (rx * az[0] + ry * az[1] + rz * az[2]) / radii[2],
      ];
      const b = dot(o, d);
      const disc = b * b - dd * (dot(o, o) - 1);
      if (disc < 0) continue;
      const root = Math.sqrt(disc);
      // Near side first; if it is a hole, the far side (the inside of a hair cap)
      for (const t of [(-b - root) / dd, (-b + root) / dd]) {
        const n: V = [o[0] + d[0] * t, o[1] + d[1] * t, o[2] + d[2] * t];
        const [u0, v] = coords(n);
        const u = Math.atan2(n[0], n[2]) / Math.PI;
        void u0;
        let slot = part.slot;
        if (part.paint) {
          const painted = part.paint(u, v);
          if (painted === -1) continue;
          if (painted !== null) slot = painted;
        }
        const z = t - bias;
        const at = y * width + x;
        if (z >= out.depth[at]) break;
        out.depth[at] = z;
        out.part[at] = id;
        // Normal: unit-space point through the inverse scale, back to view space
        const nl: V = [n[0] / radii[0], n[1] / radii[1], n[2] / radii[2]];
        const nv = normalise(combine(ax, ay, az, nl));
        const lit = dot(nv, light);
        const shade = part.flat ? SHADE_MID : lit > 0.42 ? SHADE_LIGHT : lit > -0.2 ? SHADE_MID : SHADE_DARK;
        out.index[at] = (slot << 2) | shade;
        break;
      }
    }
  }
}

/** A vector's z (view depth) component: how much of the ray runs along it. */
function az0(v: V): number {
  return v[2];
}

/** Lines where a part passes in front of a clearly deeper one: the deeper pixel goes dark. */
function innerLines(out: RigBuffer, gap: number): void {
  const { width, height, index, depth, part } = out;
  const marked: number[] = [];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const at = y * width + x;
      if (!index[at] || part[at] === 255) continue;
      for (const [dx, dy] of NEIGHBOURS) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        const n = ny * width + nx;
        if (index[n] && part[n] !== part[at] && part[n] !== 255 && depth[at] - depth[n] > gap) {
          marked.push(at);
          break;
        }
      }
    }
  }
  for (const at of marked) index[at] = (index[at] & ~3) | SHADE_LINE;
}

/** One-pixel outline outside the figure, in the line colour of the slot it touches. */
function outlineFigure(out: RigBuffer): void {
  const { width, height, index } = out;
  const add: [number, number][] = [];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (index[y * width + x]) continue;
      for (const [dx, dy] of NEIGHBOURS) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        const n = index[ny * width + nx];
        if (n) {
          add.push([y * width + x, (n & ~3) | SHADE_LINE]);
          break;
        }
      }
    }
  }
  for (const [at, value] of add) index[at] = value;
}

const NEIGHBOURS: [number, number][] = [
  [0, -1],
  [-1, 0],
  [1, 0],
  [0, 1],
];

/**
 * Colour an indexed buffer into RGBA. `palette[slot]` holds the slot's
 * colours as [dark, mid, light, line] RGB triples; a missing line colour is
 * the dark one darkened.
 */
export function colorizeFigure(
  buffer: RigBuffer,
  palette: (readonly (readonly [number, number, number])[] | undefined)[],
  out: Uint8Array = new Uint8Array(buffer.width * buffer.height * 4),
): Uint8Array {
  const { index } = buffer;
  for (let i = 0; i < index.length; i++) {
    const value = index[i];
    const o = i * 4;
    if (!value) {
      out[o] = out[o + 1] = out[o + 2] = out[o + 3] = 0;
      continue;
    }
    const ramp = palette[value >> 2];
    const shade = value & 3;
    let c = ramp?.[shade];
    if (!c) {
      const dark = ramp?.[0] ?? [255, 0, 255];
      c = shade === SHADE_LINE ? [dark[0] * 0.45, dark[1] * 0.45, dark[2] * 0.5] : dark;
    }
    out[o] = c[0];
    out[o + 1] = c[1];
    out[o + 2] = c[2];
    out[o + 3] = 255;
  }
  return out;
}

function profile(points: [number, number][], v: number): number {
  if (points.length === 1) return points[0][1];
  if (v <= points[0][0]) return points[0][1];
  for (let i = 1; i < points.length; i++) {
    const [v1, r1] = points[i];
    if (v <= v1) {
      const [v0, r0] = points[i - 1];
      return r0 + ((r1 - r0) * (v - v0)) / Math.max(1e-6, v1 - v0);
    }
  }
  return points[points.length - 1][1];
}

function add(a: V, b: V): V {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}
function sub(a: V, b: V): V {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}
function scale(a: V, k: number): V {
  return [a[0] * k, a[1] * k, a[2] * k];
}
function dot(a: ArrayLike<number>, b: ArrayLike<number>): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}
function cross(a: V, b: V): V {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}
function len(a: V): number {
  return Math.hypot(a[0], a[1], a[2]);
}
function normalise(a: V): V {
  const l = len(a) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
}
/** x * a + y * b + z * c (a point given in a frame's axes). */
function combine(a: V, b: V, c: V, p: ArrayLike<number>): V {
  return [
    a[0] * p[0] + b[0] * p[1] + c[0] * p[2],
    a[1] * p[0] + b[1] * p[1] + c[1] * p[2],
    a[2] * p[0] + b[2] * p[1] + c[2] * p[2],
  ];
}
