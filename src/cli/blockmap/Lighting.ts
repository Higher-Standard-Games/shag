/**
 * A tiny CPU light baker for block maps: hemispheric sky ambient, a sun with
 * hard shadows and point lights with shadows. Shadows are ray/box tests
 * against every box, which is fine for a few hundred boxes.
 */

import type { Box, MapLighting, Rgb, Vec3 } from "./MapSpec";
import { type HalfSpace, slopePlanes } from "./Slope";

const EPSILON = 1e-3;
/** What a texture with no measured colour reflects. */
const DEFAULT_ALBEDO: Rgb = [0.4, 0.4, 0.4];
/** Rays per surface point for baked ambient occlusion. */
const OCCLUSION_RAYS = 8;
/** Side of the cubes that share a value on faces too small for the blended samples (`smooth`), in units. */
const SMALL_CELL = 24;

function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

export function normalize(v: Vec3): Vec3 {
  const length = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / length, v[1] / length, v[2] / length];
}

/** True when the segment from `origin` along `direction` for `maxDistance` hits a box. */
function rayHitsBox(origin: Vec3, direction: Vec3, maxDistance: number, box: Box, cuts?: HalfSpace[]): boolean {
  let near = EPSILON;
  let far = maxDistance;
  for (let axis = 0; axis < 3; axis++) {
    const d = direction[axis];
    const o = origin[axis];
    if (Math.abs(d) < 1e-9) {
      if (o <= box.mins[axis] || o >= box.maxs[axis]) return false;
      continue;
    }
    let t0 = (box.mins[axis] - o) / d;
    let t1 = (box.maxs[axis] - o) / d;
    if (t0 > t1) [t0, t1] = [t1, t0];
    near = Math.max(near, t0);
    far = Math.min(far, t1);
    if (near > far) return false;
  }
  // A sloped box: the part of the segment under its top (and inside a half's diagonal)
  for (const cut of cuts ?? []) {
    const d = dot(cut.normal, direction);
    const room = cut.dist - dot(cut.normal, origin);
    if (Math.abs(d) < 1e-12) {
      if (room < 0) return false;
      continue;
    }
    const t = room / d;
    if (d > 0) far = Math.min(far, t);
    else near = Math.max(near, t);
    if (near > far) return false;
  }
  return true;
}

/**
 * Where the ray from `origin` along unit `direction` enters a box within
 * `maxDistance`, and the outward normal of the side it enters by; null when
 * it misses or starts inside.
 */
function rayEntersBox(
  origin: Vec3,
  direction: Vec3,
  maxDistance: number,
  box: Box,
  cuts?: HalfSpace[],
): { t: number; normal: Vec3 } | null {
  let near = -Infinity;
  let far = maxDistance;
  // The side it comes in by; made into a normal only for a box that is hit
  let entered = 2;
  let side = 1;
  let cutNormal: Vec3 | null = null;
  for (let axis = 0; axis < 3; axis++) {
    const d = direction[axis];
    const o = origin[axis];
    if (Math.abs(d) < 1e-9) {
      if (o <= box.mins[axis] || o >= box.maxs[axis]) return null;
      continue;
    }
    let t0 = (box.mins[axis] - o) / d;
    let t1 = (box.maxs[axis] - o) / d;
    const facing = t0 > t1 ? 1 : -1;
    if (t0 > t1) [t0, t1] = [t1, t0];
    if (t0 > near) {
      near = t0;
      entered = axis;
      side = facing;
    }
    far = Math.min(far, t1);
    if (near > far) return null;
  }
  for (const cut of cuts ?? []) {
    const d = dot(cut.normal, direction);
    const room = cut.dist - dot(cut.normal, origin);
    if (Math.abs(d) < 1e-12) {
      if (room < 0) return null;
      continue;
    }
    const t = room / d;
    if (d > 0) far = Math.min(far, t);
    else if (t > near) {
      near = t;
      cutNormal = cut.normal;
    }
    if (near > far) return null;
  }
  if (near <= EPSILON) return null;
  if (cutNormal) return { t: near, normal: cutNormal };
  const normal: Vec3 = [0, 0, 0];
  normal[entered] = side;
  return { t: near, normal };
}

/** Edge of a cell of the 2D grid that shadow rays walk, in world units. */
const CELL = 128;

/** Rec. 709 luma of a linear colour. */
function brightness(color: Rgb): number {
  return 0.2126 * color[0] + 0.7152 * color[1] + 0.0722 * color[2];
}

function addScaled(out: Vec3, v: Vec3, k: number): void {
  out[0] += v[0] * k;
  out[1] += v[1] * k;
  out[2] += v[2] * k;
}

/** Which light sources a bake includes; all of them when left out. */
export interface LightParts {
  /** Sky and ground ambient, with baked occlusion. */
  sky?: boolean;
  sun?: boolean;
  /** Point lights. */
  points?: boolean;
}

const ALL_PARTS: Required<LightParts> = { sky: true, sun: true, points: true };

export class LightBaker {
  private toSun: Vec3;
  /** Boxes that cast shadows: liquids and decals let light through. */
  private readonly occluders: Box[];
  /** The planes cutting each sloped occluder (empty for a plain box). */
  private readonly cuts: HalfSpace[][];
  private readonly mins: Vec3 = [Infinity, Infinity, Infinity];
  private readonly maxs: Vec3 = [-Infinity, -Infinity, -Infinity];
  private readonly columns: number;
  private readonly rows: number;
  /** Occluder indices per XY cell, so a ray tests only the boxes along its path. */
  private readonly cells: number[][];
  /** Per-occluder stamp, so a box spanning several cells is tested once per ray. */
  private readonly visited: Uint32Array;
  private stamp = 0;
  /** Point lights per XY cell: every light whose radius reaches the cell. */
  private readonly lightCells: MapLighting["points"][];

  /** Bounce light shared by the samples in one cell, for the current sun and light parts. */
  private bounceCache = new Map<string, Rgb>();
  private bounceKey = "";
  /** Openness per cell; it depends on the boxes only, so it is kept for every bake. */
  private readonly opennessCache = new Map<string, number>();
  /** The corners `blended` has worked out (null: inside a solid). */
  private readonly opennessCorners = new Map<string, number[] | null>();
  private readonly bounceCorners = new Map<string, number[] | null>();

  constructor(
    boxes: Box[],
    private readonly lighting: MapLighting,
    private readonly albedo: Record<string, Rgb> = {},
  ) {
    const sun = normalize(lighting.sunDirection);
    this.toSun = [-sun[0], -sun[1], -sun[2]];
    this.occluders = boxes.filter((box) => !box.liquid && !box.decal && !box.wire);
    this.cuts = this.occluders.map(slopePlanes);
    for (const box of this.occluders) {
      for (let a = 0; a < 3; a++) {
        this.mins[a] = Math.min(this.mins[a], box.mins[a]);
        this.maxs[a] = Math.max(this.maxs[a], box.maxs[a]);
      }
    }
    this.columns = Math.max(1, Math.ceil((this.maxs[0] - this.mins[0]) / CELL));
    this.rows = Math.max(1, Math.ceil((this.maxs[1] - this.mins[1]) / CELL));
    this.cells = Array.from({ length: this.columns * this.rows }, () => []);
    this.visited = new Uint32Array(this.occluders.length);
    this.occluders.forEach((box, index) => {
      const [c0, r0] = this.cellOf(box.mins[0], box.mins[1]);
      const [c1, r1] = this.cellOf(box.maxs[0], box.maxs[1]);
      for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) this.cells[r * this.columns + c].push(index);
    });
    this.lightCells = Array.from({ length: this.columns * this.rows }, () => []);
    lighting.points.forEach((light) => {
      const [c0, r0] = this.cellOf(light.origin[0] - light.radius, light.origin[1] - light.radius);
      const [c1, r1] = this.cellOf(light.origin[0] + light.radius, light.origin[1] + light.radius);
      for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) this.lightCells[r * this.columns + c].push(light);
    });
  }

  /** Point lights that may reach a point: those whose radius covers its cell (points past the edge use the edge cell). */
  private lightsNear(point: Vec3): MapLighting["points"] {
    const [column, row] = this.cellOf(point[0], point[1]);
    return this.lightCells[row * this.columns + column];
  }

  private cellOf(x: number, y: number): [number, number] {
    const column = Math.floor((x - this.mins[0]) / CELL);
    const row = Math.floor((y - this.mins[1]) / CELL);
    return [Math.min(this.columns - 1, Math.max(0, column)), Math.min(this.rows - 1, Math.max(0, row))];
  }

  /** Direction from a surface towards the sun, unit length. */
  get sunVector(): Vec3 {
    return this.toSun;
  }

  /** Bake with a sun from another direction (towards the sun, any length). */
  setSunVector(toSun: Vec3): void {
    this.toSun = normalize(toSun);
  }

  /** True when the segment from `origin` along unit `direction` for `maxDistance` hits a shadow-casting box. */
  occluded(origin: Vec3, direction: Vec3, maxDistance: number): boolean {
    if (this.occluders.length === 0) return false;
    // Clip the segment to the occluders' bounds
    let near = 0;
    let far = maxDistance;
    for (let axis = 0; axis < 3; axis++) {
      const d = direction[axis];
      if (Math.abs(d) < 1e-9) {
        if (origin[axis] < this.mins[axis] || origin[axis] > this.maxs[axis]) return false;
        continue;
      }
      let t0 = (this.mins[axis] - origin[axis]) / d;
      let t1 = (this.maxs[axis] - origin[axis]) / d;
      if (t0 > t1) [t0, t1] = [t1, t0];
      near = Math.max(near, t0);
      far = Math.min(far, t1);
      if (near > far) return false;
    }

    // Walk the XY cells the clipped segment crosses (2D DDA)
    this.stamp = (this.stamp + 1) >>> 0;
    if (this.stamp === 0) {
      this.visited.fill(0);
      this.stamp = 1;
    }
    const x = origin[0] + direction[0] * near;
    const y = origin[1] + direction[1] * near;
    let [column, row] = this.cellOf(x, y);
    const stepX = Math.sign(direction[0]);
    const stepY = Math.sign(direction[1]);
    const boundaryX = this.mins[0] + (column + (stepX > 0 ? 1 : 0)) * CELL;
    const boundaryY = this.mins[1] + (row + (stepY > 0 ? 1 : 0)) * CELL;
    let nextX = stepX === 0 ? Infinity : near + (boundaryX - x) / direction[0];
    let nextY = stepY === 0 ? Infinity : near + (boundaryY - y) / direction[1];
    const deltaX = stepX === 0 ? Infinity : CELL / Math.abs(direction[0]);
    const deltaY = stepY === 0 ? Infinity : CELL / Math.abs(direction[1]);
    for (;;) {
      for (const index of this.cells[row * this.columns + column]) {
        if (this.visited[index] === this.stamp) continue;
        this.visited[index] = this.stamp;
        if (rayHitsBox(origin, direction, maxDistance, this.occluders[index], this.cuts[index])) return true;
      }
      if (nextX < nextY) {
        if (nextX > far) return false;
        column += stepX;
        nextX += deltaX;
      } else {
        if (nextY > far) return false;
        row += stepY;
        nextY += deltaY;
      }
      if (column < 0 || row < 0 || column >= this.columns || row >= this.rows) return false;
    }
  }

  /** The nearest shadow-casting box the ray enters within `maxDistance`: its index, distance and side normal. */
  firstHit(origin: Vec3, direction: Vec3, maxDistance: number): { index: number; t: number; normal: Vec3 } | null {
    if (this.occluders.length === 0) return null;
    let near = 0;
    let far = maxDistance;
    for (let axis = 0; axis < 3; axis++) {
      const d = direction[axis];
      if (Math.abs(d) < 1e-9) {
        if (origin[axis] < this.mins[axis] || origin[axis] > this.maxs[axis]) return null;
        continue;
      }
      let t0 = (this.mins[axis] - origin[axis]) / d;
      let t1 = (this.maxs[axis] - origin[axis]) / d;
      if (t0 > t1) [t0, t1] = [t1, t0];
      near = Math.max(near, t0);
      far = Math.min(far, t1);
      if (near > far) return null;
    }
    this.stamp = (this.stamp + 1) >>> 0;
    if (this.stamp === 0) {
      this.visited.fill(0);
      this.stamp = 1;
    }
    const x = origin[0] + direction[0] * near;
    const y = origin[1] + direction[1] * near;
    let [column, row] = this.cellOf(x, y);
    const stepX = Math.sign(direction[0]);
    const stepY = Math.sign(direction[1]);
    const boundaryX = this.mins[0] + (column + (stepX > 0 ? 1 : 0)) * CELL;
    const boundaryY = this.mins[1] + (row + (stepY > 0 ? 1 : 0)) * CELL;
    let nextX = stepX === 0 ? Infinity : near + (boundaryX - x) / direction[0];
    let nextY = stepY === 0 ? Infinity : near + (boundaryY - y) / direction[1];
    const deltaX = stepX === 0 ? Infinity : CELL / Math.abs(direction[0]);
    const deltaY = stepY === 0 ? Infinity : CELL / Math.abs(direction[1]);
    let best: { index: number; t: number; normal: Vec3 } | null = null;
    for (;;) {
      for (const index of this.cells[row * this.columns + column]) {
        if (this.visited[index] === this.stamp) continue;
        this.visited[index] = this.stamp;
        const hit = rayEntersBox(
          origin,
          direction,
          best ? best.t : maxDistance,
          this.occluders[index],
          this.cuts[index],
        );
        if (hit && (!best || hit.t < best.t)) best = { index, t: hit.t, normal: hit.normal };
      }
      // A hit before this cell's exit is the nearest: later cells lie beyond it
      const exit = Math.min(nextX, nextY);
      if (best && best.t <= exit) return best;
      if (nextX < nextY) {
        if (nextX > far) return best;
        column += stepX;
        nextX += deltaX;
      } else {
        if (nextY > far) return best;
        row += stepY;
        nextY += deltaY;
      }
      if (column < 0 || row < 0 || column >= this.columns || row >= this.rows) return best;
    }
  }

  /** Hemispheric ambient for a normal: sky above, ground below. */
  ambient(normal: Vec3): Rgb {
    const up = (normal[2] + 1) / 2;
    const { skyAmbient: sky, groundAmbient: ground } = this.lighting;
    return [
      ground[0] + (sky[0] - ground[0]) * up,
      ground[1] + (sky[1] - ground[1]) * up,
      ground[2] + (sky[2] - ground[2]) * up,
    ];
  }

  /**
   * Share of ambient light reaching a surface point (1 = open sky): cosine-
   * weighted rays over the hemisphere, `occlusion.radius` long. The ray set
   * turns about the normal from point to point, so the few rays read as
   * noise-free gradients instead of bands.
   */
  occlusion(
    start: Vec3,
    normal: Vec3,
    settings: { radius: number; strength: number } | undefined = this.lighting.occlusion,
    rays = OCCLUSION_RAYS,
  ): number {
    if (!settings || settings.strength <= 0) return 1;
    // Tangent frame for the normal
    const helper: Vec3 = Math.abs(normal[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
    const tangent = normalize([
      helper[1] * normal[2] - helper[2] * normal[1],
      helper[2] * normal[0] - helper[0] * normal[2],
      helper[0] * normal[1] - helper[1] * normal[0],
    ]);
    const bitangent: Vec3 = [
      normal[1] * tangent[2] - normal[2] * tangent[1],
      normal[2] * tangent[0] - normal[0] * tangent[2],
      normal[0] * tangent[1] - normal[1] * tangent[0],
    ];
    // A per-point turn from a cheap hash of the position
    const hash = Math.sin(start[0] * 12.9898 + start[1] * 78.233 + start[2] * 37.719) * 43758.5453;
    const turn = (hash - Math.floor(hash)) * Math.PI * 2;
    let blocked = 0;
    for (let i = 0; i < rays; i++) {
      // Cosine-weighted: radius sqrt(u) on the disc, lifted onto the hemisphere
      const u = (i + 0.5) / rays;
      const r = Math.sqrt(u);
      const angle = i * 2.39996323 + turn;
      const a = r * Math.cos(angle);
      const b = r * Math.sin(angle);
      const c = Math.sqrt(Math.max(0, 1 - u));
      const direction: Vec3 = [
        tangent[0] * a + bitangent[0] * b + normal[0] * c,
        tangent[1] * a + bitangent[1] * b + normal[1] * c,
        tangent[2] * a + bitangent[2] * b + normal[2] * c,
      ];
      if (this.occluded(start, direction, settings.radius)) blocked++;
    }
    return 1 - settings.strength * (blocked / rays);
  }

  /** Linear light arriving at `point` on a surface with `normal`. */
  /**
   * `samples`, when given, are points over the texel's footprint: the sun
   * and point lights are averaged over them (soft, anti-aliased shadow
   * edges), the slowly changing terms are taken at `point`.
   */
  /**
   * Light reaching a surface point. With `direction`, also adds to it the
   * incoming light's directions weighted by brightness (sun and lamps along
   * their rays; sky, ground and bounce along the normal), for deluxe maps.
   */
  shade(point: Vec3, normal: Vec3, parts: LightParts = ALL_PARTS, samples?: readonly Vec3[], direction?: Vec3): Rgb {
    const start: Vec3 = [point[0] + normal[0] * 0.5, point[1] + normal[1] * 0.5, point[2] + normal[2] * 0.5];
    const color: Rgb = [0, 0, 0];
    if (parts.sky) {
      const open = this.occlusion(start, normal) * this.openness(start, normal);
      const ambient = this.ambient(normal);
      for (let c = 0; c < 3; c++) color[c] = ambient[c] * open;
      if (direction) addScaled(direction, normal, brightness(color));
    }

    if (samples?.length) {
      for (const sample of samples) {
        const at: Vec3 = [sample[0] + normal[0] * 0.5, sample[1] + normal[1] * 0.5, sample[2] + normal[2] * 0.5];
        const direct = this.direct(at, normal, parts, direction, 1 / samples.length);
        for (let c = 0; c < 3; c++) color[c] += direct[c] / samples.length;
      }
    } else {
      const direct = this.direct(start, normal, parts, direction);
      for (let c = 0; c < 3; c++) color[c] += direct[c];
    }
    const bounce = this.bounce(start, normal, parts);
    for (let c = 0; c < 3; c++) color[c] += bounce[c];
    if (direction) addScaled(direction, normal, brightness(bounce));
    return color;
  }

  /** Sun and point light reaching `start` (just off a surface with `normal`), with shadows. */
  private direct(start: Vec3, normal: Vec3, parts: LightParts, direction?: Vec3, weight = 1): Rgb {
    const color: Rgb = [0, 0, 0];
    const sunCos = dot(normal, this.toSun);
    // Wrapped (half-Lambert-like) shading lets the sun reach a little past 90°: (cos + w) / (1 + w)
    const wrap = this.lighting.sunWrap ?? 0;
    const sunShade = wrap > 0 ? (sunCos + wrap) / (1 + wrap) : sunCos;
    if (parts.sun && sunShade > 0 && !this.occluded(start, this.toSun, 1e5)) {
      for (let c = 0; c < 3; c++) color[c] += this.lighting.sunColor[c] * sunShade;
      if (direction) addScaled(direction, this.toSun, brightness(this.lighting.sunColor) * sunShade * weight);
    }

    for (const light of parts.points ? this.lightsNear(start) : []) {
      const delta: Vec3 = [light.origin[0] - start[0], light.origin[1] - start[1], light.origin[2] - start[2]];
      const distance = Math.hypot(delta[0], delta[1], delta[2]);
      if (distance >= light.radius || distance < EPSILON) continue;
      const toLight: Vec3 = [delta[0] / distance, delta[1] / distance, delta[2] / distance];
      const cos = dot(normal, toLight);
      if (cos <= 0 || this.occluded(start, toLight, distance)) continue;
      const falloff = (1 - distance / light.radius) ** 2;
      for (let c = 0; c < 3; c++) color[c] += light.color[c] * cos * falloff;
      if (direction) addScaled(direction, toLight, brightness(light.color) * cos * falloff * weight);
    }
    return color;
  }

  /**
   * Large-scale openness (`lighting.macroOcclusion`, after makebsp's macro
   * ambient occlusion): like `occlusion` but with long rays, so alleys,
   * courtyards and arcades lose sky light while open squares keep it. It
   * changes slowly, so points in one `cell`-sized cube facing one way share a
   * value. 1 when off.
   */
  openness(start: Vec3, normal: Vec3): number {
    const settings = this.lighting.macroOcclusion;
    if (!settings || settings.strength <= 0) return 1;
    const size = settings.cell ?? 32;
    const rays = settings.rays ?? 16;
    if (settings.smooth) {
      const value = this.blended(this.opennessCorners, start, normal, size, (at) => [
        this.occlusion(at, normal, settings, rays),
      ]);
      if (value) return value[0];
      // Under a box laid against the surface: never seen, and not to be shared with what is
      if (this.solidAt(start)) return 1 - settings.strength;
    }
    const cube = settings.smooth ? Math.min(size, SMALL_CELL) : size;
    const key = `${Math.floor(start[0] / cube)},${Math.floor(start[1] / cube)},${Math.floor(start[2] / cube)}:${normal.map((n) => Math.round(n * 4)).join(",")}`;
    const cached = this.opennessCache.get(key);
    if (cached !== undefined) return cached;
    const value = this.occlusion(start, normal, settings, rays);
    this.opennessCache.set(key, value);
    return value;
  }

  /**
   * One bounce of sun and lamp light (`lighting.bounce`): cosine-weighted
   * rays find the surfaces around `start`; each returns the direct light on
   * it times its texture colour. The estimate is irradiance (the 1/pi of the
   * diffuse reflection cancels the pi of the hemisphere). Samples in one
   * cell and facing one way share a value.
   */
  private bounce(start: Vec3, normal: Vec3, parts: LightParts): Rgb {
    const settings = this.lighting.bounce;
    if (!settings || settings.strength <= 0 || !(parts.sun || parts.points)) return [0, 0, 0];
    const key = `${parts.sun ? 1 : 0}${parts.points ? 1 : 0}:${this.toSun.join(",")}`;
    if (key !== this.bounceKey) {
      this.bounceKey = key;
      this.bounceCache.clear();
      this.bounceCorners.clear();
    }
    const size = settings.cell ?? 24;
    if (settings.smooth) {
      const value = this.blended(this.bounceCorners, start, normal, size, (at) =>
        this.bounceRays(at, normal, parts, settings),
      );
      if (value) return value as Rgb;
      if (this.solidAt(start)) return [0, 0, 0];
    }
    const cube = settings.smooth ? Math.min(size, SMALL_CELL) : size;
    const cell = `${Math.floor(start[0] / cube)},${Math.floor(start[1] / cube)},${Math.floor(start[2] / cube)}:${normal.map((n) => Math.round(n * 4)).join(",")}`;
    const cached = this.bounceCache.get(cell);
    if (cached) return cached;
    const result = this.bounceRays(start, normal, parts, settings);
    this.bounceCache.set(cell, result);
    return result;
  }

  /** The bounce estimate at one point: `settings.rays` rays, turned by the point's own hash. */
  private bounceRays(start: Vec3, normal: Vec3, parts: LightParts, settings: NonNullable<MapLighting["bounce"]>): Rgb {
    const rays = settings.rays ?? 8;
    const helper: Vec3 = Math.abs(normal[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
    const tangent = normalize([
      helper[1] * normal[2] - helper[2] * normal[1],
      helper[2] * normal[0] - helper[0] * normal[2],
      helper[0] * normal[1] - helper[1] * normal[0],
    ]);
    const bitangent: Vec3 = [
      normal[1] * tangent[2] - normal[2] * tangent[1],
      normal[2] * tangent[0] - normal[0] * tangent[2],
      normal[0] * tangent[1] - normal[1] * tangent[0],
    ];
    const hash = Math.sin(start[0] * 12.9898 + start[1] * 78.233 + start[2] * 37.719) * 43758.5453;
    const turn = (hash - Math.floor(hash)) * Math.PI * 2;
    const sum: Rgb = [0, 0, 0];
    for (let i = 0; i < rays; i++) {
      const u = (i + 0.5) / rays;
      const r = Math.sqrt(u);
      const angle = i * 2.39996323 + turn;
      const a = r * Math.cos(angle);
      const b = r * Math.sin(angle);
      const c = Math.sqrt(Math.max(0, 1 - u));
      const direction: Vec3 = [
        tangent[0] * a + bitangent[0] * b + normal[0] * c,
        tangent[1] * a + bitangent[1] * b + normal[1] * c,
        tangent[2] * a + bitangent[2] * b + normal[2] * c,
      ];
      const hit = this.firstHit(start, direction, settings.radius);
      if (!hit) continue;
      const box = this.occluders[hit.index];
      const n = hit.normal;
      const at: Vec3 = [
        start[0] + direction[0] * hit.t + n[0] * 0.5,
        start[1] + direction[1] * hit.t + n[1] * 0.5,
        start[2] + direction[2] * hit.t + n[2] * 0.5,
      ];
      const light = this.direct(at, n, parts);
      if (light[0] + light[1] + light[2] <= 0) continue;
      const texture =
        n[2] > 0.5 ? box.textures.top : n[2] < -0.5 ? (box.textures.bottom ?? box.textures.side) : box.textures.side;
      const albedo = this.albedo[texture] ?? DEFAULT_ALBEDO;
      for (let k = 0; k < 3; k++) sum[k] += light[k] * albedo[k];
    }
    const result: Rgb = [0, 0, 0];
    for (let k = 0; k < 3; k++) result[k] = (sum[k] / rays) * settings.strength;
    return result;
  }

  /**
   * A slowly changing value at `start`, blended from the four corners round
   * it of a `size` grid laid over the surface's own plane. Corners inside a
   * solid (past the wall's end) are left out; null when all four are.
   */
  private blended(
    corners: Map<string, number[] | null>,
    start: Vec3,
    normal: Vec3,
    size: number,
    estimate: (at: Vec3) => number[],
  ): number[] | null {
    const steep = [Math.abs(normal[0]), Math.abs(normal[1]), Math.abs(normal[2])];
    const d = steep[2] >= steep[0] && steep[2] >= steep[1] ? 2 : steep[0] >= steep[1] ? 0 : 1;
    const u = d === 0 ? 1 : 0;
    const v = d === 2 ? 1 : 2;
    const plane = dot(normal, start);
    // Surfaces a few units apart (a frame on its wall) share their corners
    const facing = `${normal.map((n) => Math.round(n * 4)).join(",")}:${Math.round(plane / 16)}`;
    const iu = Math.floor(start[u] / size);
    const iv = Math.floor(start[v] / size);
    const fu = start[u] / size - iu;
    const fv = start[v] / size - iv;
    let sum: number[] | null = null;
    let total = 0;
    for (let corner = 0; corner < 4; corner++) {
      const du = corner & 1;
      const dv = corner >> 1;
      const weight = (du ? fu : 1 - fu) * (dv ? fv : 1 - fv);
      if (weight < 1e-4) continue;
      const key = `${iu + du},${iv + dv}:${facing}`;
      let value = corners.get(key);
      if (value === undefined) {
        const at: Vec3 = [0, 0, 0];
        at[u] = (iu + du) * size;
        at[v] = (iv + dv) * size;
        at[d] = (plane - normal[u] * at[u] - normal[v] * at[v]) / normal[d];
        value = this.solidAt(at) ? null : estimate(at);
        corners.set(key, value);
      }
      if (!value) continue;
      total += weight;
      sum ??= value.map(() => 0);
      for (let k = 0; k < value.length; k++) sum[k] += value[k] * weight;
    }
    return sum && total > 1e-3 ? sum.map((x) => x / total) : null;
  }

  /** Whether a point is inside or on one of the light-blocking boxes (under the top of a sloped one). */
  private solidAt(p: Vec3): boolean {
    const [cx, cy] = this.cellOf(p[0], p[1]);
    // Less than the half unit `shade` starts off its surface, so a surface never counts as inside itself
    const skin = 0.25;
    return this.cells[cy * this.columns + cx].some((index) => {
      const { mins, maxs } = this.occluders[index];
      return (
        p.every((value, axis) => value > mins[axis] - skin && value < maxs[axis] + skin) &&
        this.cuts[index].every((cut) => dot(cut.normal, p) < cut.dist + skin)
      );
    });
  }

  /**
   * Light grid sample at a point in open air, for sprites and models: Q3's
   * split into an ambient colour and one directional light. Every light that
   * reaches the point (sun and point lights, with shadows) adds to a weighted
   * direction; three quarters of their colour becomes the directional part
   * and a quarter goes to ambient, so light from opposite sides is not lost.
   */
  gridSample(point: Vec3, parts: LightParts = ALL_PARTS): { ambient: Rgb; directional: Rgb; direction: Vec3 } {
    // A sideways normal: half sky, half ground, as a vertical sprite sees it
    const sky = parts.sky ? this.ambient([1, 0, 0]) : ([0, 0, 0] as Rgb);
    const open = parts.sky ? this.openness(point, [0, 0, 1]) : 1;
    const ambient: Rgb = [sky[0] * open, sky[1] * open, sky[2] * open];
    const total: Rgb = [0, 0, 0];
    const weighted: Vec3 = [0, 0, 0];
    const add = (color: Rgb, direction: Vec3, scale: number) => {
      const weight = (color[0] + color[1] + color[2]) * scale;
      for (let c = 0; c < 3; c++) {
        total[c] += color[c] * scale;
        weighted[c] += direction[c] * weight;
      }
    };
    if (parts.sun && !this.occluded(point, this.toSun, 1e5)) add(this.lighting.sunColor, this.toSun, 1);
    for (const light of parts.points ? this.lightsNear(point) : []) {
      const delta: Vec3 = [light.origin[0] - point[0], light.origin[1] - point[1], light.origin[2] - point[2]];
      const distance = Math.hypot(delta[0], delta[1], delta[2]);
      if (distance >= light.radius) continue;
      const direction: Vec3 =
        distance < EPSILON ? [0, 0, 1] : [delta[0] / distance, delta[1] / distance, delta[2] / distance];
      if (distance >= EPSILON && this.occluded(point, direction, distance)) continue;
      add(light.color, direction, (1 - distance / light.radius) ** 2);
    }
    const length = Math.hypot(weighted[0], weighted[1], weighted[2]);
    const direction: Vec3 =
      length > EPSILON ? [weighted[0] / length, weighted[1] / length, weighted[2] / length] : this.toSun;
    return {
      ambient: [ambient[0] + total[0] * 0.25, ambient[1] + total[1] * 0.25, ambient[2] + total[2] * 0.25],
      directional: [total[0] * 0.75, total[1] * 0.75, total[2] * 0.75],
      direction,
    };
  }
}
