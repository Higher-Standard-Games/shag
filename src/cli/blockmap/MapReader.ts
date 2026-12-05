/**
 * Read Quake 3 `.map` source (as NetRadiant or SHAGGED save it) into a block
 * map, so a map drawn in an editor compiles with the block map compiler.
 *
 * The compiler only knows axis-aligned boxes, so this reads the subset of a
 * `.map` that is boxes:
 *
 * - every brush of `worldspawn` and of `func_group` (Radiant's groups) whose
 *   planes are all axial becomes a box; its +Z face gives the top texture,
 *   its -Z face the bottom (a caulked bottom is not drawn), and its most
 *   common other face the sides. A brush whose top is one sloped plane
 *   (and, for a half, cut by one upright diagonal) becomes a sloped box
 *   (`Box.slope`, `Box.half`); other cut brushes are skipped with a
 *   warning;
 * - brushes whose faces are all the sky shader set the map's `sky` and are
 *   dropped (the compiler adds its own sky surface), and so are brushes that
 *   are all caulk, clip or nodraw;
 * - a brush is a water volume when its textures say so (`isLiquid`);
 * - a brush with a `decals/` shader on one face and every other face hidden
 *   is a decal box (`Box.decal`), its texture refitted to that face;
 * - `light` entities become baked point lights (`light` is the radius,
 *   `_color` the colour, linear, 1 = full);
 * - every other entity is passed through without brushes;
 * - the lighting the `.map` format has no keys for is read from worldspawn
 *   keys that `MapWriter` writes: `_sun_direction`, `_sun_color`,
 *   `_ambient_sky`, `_ambient_ground`, `_occlusion` ("radius strength"),
 *   `_daycycle` ("hours...; moon"), `_texture_scale`, `_lightmapscale`
 *   (luxel = 16 x scale, as q3map2) and `gridsize`. Any other worldspawn key
 *   starting with `_` is kept in the compiled worldspawn.
 *
 * Texture scale and offsets on brush faces are ignored: the compiler maps
 * textures by world position (`textureScale` units per repeat).
 */

import { type Brush, type Entity, MapParser } from "../../engine/loader/map/MapParser";
import type { BlockMap, Box, DecalFace, MapLighting, PointLight, Rgb, Vec3 } from "./MapSpec";

export interface MapReadOptions {
  /** The map's file name, without `.map`. */
  name: string;
  /** Whether a texture (with `textures/`) is a liquid. Default: its name has "water" or "liquid" in it. */
  isLiquid?: (texture: string) => boolean;
  /** Called for each brush or entity left out, with the reason. */
  warn?: (message: string) => void;
}

/** Shaders that hide a face or a whole brush from the compiler. */
const HIDDEN = /^(textures\/)?common\/(caulk|nodraw|clip|weapclip|playerclip|trigger|hint|skip|areaportal|origin)/i;

const DEFAULT_LIGHTING: Omit<MapLighting, "points"> = {
  sunDirection: [0.6, -0.4, -0.7],
  sunColor: [0.95, 0.8, 0.6],
  skyAmbient: [0.42, 0.48, 0.64],
  groundAmbient: [0.28, 0.25, 0.22],
};

/** Decal shaders: a brush with one of these on one face and the rest hidden is a decal box. */
const DECAL = /^(textures\/)?decals\//i;

/** A shader name as the compiler wants it: with `textures/`. */
function fullName(texture: string): string {
  return texture.startsWith("textures/") ? texture : `textures/${texture}`;
}

function numbers(value: string | undefined): number[] | null {
  if (!value) return null;
  const parts = value.trim().split(/\s+/).map(Number);
  return parts.every(Number.isFinite) ? parts : null;
}

function vec3(value: string | undefined): Vec3 | null {
  const parts = numbers(value);
  return parts && parts.length === 3 ? (parts as Vec3) : null;
}

interface AxialFace {
  axis: number;
  value: number;
  texture: string;
}

/** A plane that is not axial: its outward normal (not unit) and a point on it. */
interface SlopedFace {
  normal: number[];
  point: number[];
  texture: string;
}

/**
 * A brush's faces: the axial ones by axis and coordinate, and the others
 * (a sloped top, a half's diagonal); null for a degenerate plane.
 */
function brushFaces(brush: Brush): { axial: AxialFace[]; sloped: SlopedFace[] } | null {
  const axial: AxialFace[] = [];
  const sloped: SlopedFace[] = [];
  for (const plane of brush.planes) {
    const { p1, p2, p3 } = plane;
    const a = [p2[0] - p1[0], p2[1] - p1[1], p2[2] - p1[2]];
    const b = [p3[0] - p1[0], p3[1] - p1[1], p3[2] - p1[2]];
    // Outward, as the writer winds them: (p3 - p1) x (p2 - p1)
    const normal = [b[1] * a[2] - b[2] * a[1], b[2] * a[0] - b[0] * a[2], b[0] * a[1] - b[1] * a[0]];
    const length = Math.hypot(normal[0], normal[1], normal[2]);
    if (length < 1e-9) return null;
    const axis = normal.findIndex((component) => Math.abs(component) / length > 1 - 1e-9);
    if (axis >= 0) axial.push({ axis, value: p1[axis], texture: plane.texture });
    else sloped.push({ normal, point: p1, texture: plane.texture });
  }
  return { axial, sloped };
}

/** The box a brush is, or why it is not one. */
function brushBox(brush: Brush, isLiquid: (texture: string) => boolean): Box | string {
  const found = brushFaces(brush);
  if (!found) return "a degenerate plane";
  const faces = found.axial;
  // A sloped box: one plane facing up in place of +Z, and for a half one upright diagonal
  const topPlanes = found.sloped.filter((face) => face.normal[2] > 1e-9);
  const diagonals = found.sloped.filter(
    (face) => Math.abs(face.normal[2]) < 1e-9 && face.normal[0] !== 0 && face.normal[1] !== 0,
  );
  if (topPlanes.length + diagonals.length !== found.sloped.length || topPlanes.length > 1 || diagonals.length > 1)
    return "not axis-aligned";
  if (diagonals.length && !topPlanes.length) return "not axis-aligned (a diagonal without a sloped top)";
  const mins: Vec3 = [0, 0, 0];
  const maxs: Vec3 = [0, 0, 0];
  const textures: { low: string; high: string }[] = [];
  for (let axis = 0; axis < 3; axis++) {
    const values = [...new Set(faces.filter((face) => face.axis === axis).map((face) => face.value))].sort(
      (x, y) => x - y,
    );
    const at = (value: number) => faces.find((face) => face.axis === axis && face.value === value)?.texture ?? "";
    if (axis === 2 && topPlanes.length) {
      if (values.length !== 1) return "not a sloped box (extra planes)";
      mins[2] = values[0];
      textures.push({ low: at(values[0]), high: topPlanes[0].texture });
      continue;
    }
    if (values.length !== 2) return "not a box (cut or extra planes)";
    mins[axis] = values[0];
    maxs[axis] = values[1];
    textures.push({ low: at(values[0]), high: at(values[1]) });
  }
  let slope: Box["slope"];
  let half: Box["half"];
  if (topPlanes.length) {
    const { normal, point } = topPlanes[0];
    const z = (x: number, y: number) =>
      Math.round((point[2] - (normal[0] * (x - point[0]) + normal[1] * (y - point[1])) / normal[2]) * 1000) / 1000;
    slope = [z(mins[0], mins[1]), z(maxs[0], mins[1]), z(mins[0], maxs[1]), z(maxs[0], maxs[1])];
    if (diagonals.length) {
      // "x" keeps (x1, y0): its diagonal faces towards (x0, y1), along (-dy, dx)
      const d = diagonals[0].normal;
      half = d[0] < 0 && d[1] > 0 ? "x" : "y";
    }
    const used = half === "x" ? [slope[0], slope[1], slope[3]] : half === "y" ? [slope[0], slope[2], slope[3]] : slope;
    maxs[2] = Math.max(...used);
    if (!(maxs[2] > mins[2])) return "a sloped box with no height";
  }
  const top = textures[2].high;
  const bottom = textures[2].low;
  // A decal: one face with a decal shader, every other face hidden
  const all: [DecalFace | null, string][] = [
    ["-x", textures[0].low],
    ["+x", textures[0].high],
    ["-y", textures[1].low],
    ["+y", textures[1].high],
    [null, bottom],
    ["+z", top],
  ];
  const shown = all.filter(([, texture]) => !HIDDEN.test(texture));
  if (shown.length === 1 && shown[0][0] && DECAL.test(shown[0][1])) {
    const texture = fullName(shown[0][1]);
    return {
      mins,
      maxs,
      textures: { top: texture, side: texture },
      decal: shown[0][0],
      solid: false,
      ...(slope && shown[0][0] === "+z" ? { slope } : {}),
    };
  }
  // The sides: the most common visible texture of the four walls
  const walls = [textures[0].low, textures[0].high, textures[1].low, textures[1].high];
  const counts = new Map<string, number>();
  for (const wall of walls) if (!HIDDEN.test(wall)) counts.set(wall, (counts.get(wall) ?? 0) + 1);
  const side = [...counts.entries()].sort((x, y) => y[1] - x[1])[0]?.[0] ?? (HIDDEN.test(top) ? bottom : top);
  if (HIDDEN.test(top) && HIDDEN.test(side) && HIDDEN.test(bottom)) return "hidden (caulk, clip or nodraw only)";
  const box: Box = {
    mins,
    maxs,
    textures: {
      top: fullName(HIDDEN.test(top) ? side : top),
      side: fullName(side),
      ...(HIDDEN.test(bottom) ? {} : { bottom: fullName(bottom) }),
    },
  };
  if (!HIDDEN.test(bottom)) box.bottomFace = true;
  if (isLiquid(box.textures.top)) box.liquid = true;
  if (slope) box.slope = slope;
  if (half) box.half = half;
  return box;
}

function pointLight(entity: Entity): PointLight | null {
  const origin = vec3(entity.properties.origin);
  if (!origin) return null;
  const radius = Number(entity.properties.light ?? entity.properties._light ?? 300);
  let color = vec3(entity.properties._color) ?? [1, 1, 1];
  // Radiant's colour picker writes 0..255
  if (color.some((c) => c > 4)) color = color.map((c) => c / 255) as Rgb;
  return { origin, color: color as Rgb, radius: Number.isFinite(radius) ? radius : 300 };
}

const LIGHTING_KEYS = new Set([
  "classname",
  "message",
  "gridsize",
  "_lightmapscale",
  "_sun_direction",
  "_sun_color",
  "_ambient_sky",
  "_ambient_ground",
  "_occlusion",
  "_daycycle",
  "_texture_scale",
]);

/** Read `.map` text into a block map (see the file comment for what is read). */
export function readMapSource(text: string, options: MapReadOptions): BlockMap {
  const warn = options.warn ?? ((message: string) => console.warn(`[MapReader] ${message}`));
  const isLiquid = options.isLiquid ?? ((texture: string) => /water|liquid/i.test(texture));
  const entities = MapParser.parse(text);
  const world = entities.find((entity) => entity.classname === "worldspawn");
  if (!world) throw new Error(`${options.name}.map has no worldspawn`);

  const boxes: Box[] = [];
  let sky: string | undefined;
  const take = (brush: Brush, where: string, index: number) => {
    const textures = new Set(brush.planes.map((plane) => plane.texture));
    const skyTexture = [...textures].find((texture) => /sky/i.test(texture) && !HIDDEN.test(texture));
    if (skyTexture && [...textures].every((texture) => texture === skyTexture || HIDDEN.test(texture))) {
      sky ??= fullName(skyTexture);
      return;
    }
    const box = brushBox(brush, isLiquid);
    if (typeof box === "string") {
      if (!box.startsWith("hidden")) warn(`${where} brush ${index}: ${box}, left out`);
      return;
    }
    boxes.push(box);
  };
  for (const [i, brush] of world.brushes.entries()) take(brush, "worldspawn", i);

  const points: PointLight[] = [];
  const others: Record<string, string>[] = [];
  for (const entity of entities) {
    if (entity === world) continue;
    if (entity.classname === "func_group") {
      for (const [i, brush] of entity.brushes.entries()) take(brush, "func_group", i);
      continue;
    }
    if (entity.classname === "light") {
      const light = pointLight(entity);
      if (light) points.push(light);
      else warn("light without an origin, left out");
      continue;
    }
    if (entity.brushes.length || entity.patches.length)
      warn(`${entity.classname}: ${entity.brushes.length} brushes and ${entity.patches.length} patches left out`);
    others.push({ classname: entity.classname, ...entity.properties });
  }

  const keys = world.properties;
  const occlusion = numbers(keys._occlusion);
  const [hours, moon] = (keys._daycycle ?? "").split(";");
  const sunHours = numbers(hours);
  const lighting: MapLighting = {
    sunDirection: vec3(keys._sun_direction) ?? DEFAULT_LIGHTING.sunDirection,
    sunColor: (vec3(keys._sun_color) as Rgb | null) ?? DEFAULT_LIGHTING.sunColor,
    skyAmbient: (vec3(keys._ambient_sky) as Rgb | null) ?? DEFAULT_LIGHTING.skyAmbient,
    groundAmbient: (vec3(keys._ambient_ground) as Rgb | null) ?? DEFAULT_LIGHTING.groundAmbient,
    points,
    ...(occlusion?.length === 2 ? { occlusion: { radius: occlusion[0], strength: occlusion[1] } } : {}),
    ...(sunHours?.length ? { dayCycle: { sunHours, moon: Number(moon ?? 0.3) || 0 } } : {}),
  };
  const worldspawn = Object.fromEntries(
    Object.entries(keys).filter(([key]) => key.startsWith("_") && !LIGHTING_KEYS.has(key)),
  );
  const lightmapScale = Number(keys._lightmapscale);
  return {
    name: options.name,
    title: keys.message ?? options.name,
    boxes,
    lighting,
    entities: others,
    luxelSize: Number.isFinite(lightmapScale) && lightmapScale > 0 ? lightmapScale * 16 : 8,
    gridSize: (vec3(keys.gridsize) as Vec3 | null) ?? [64, 64, 64],
    textureScale: Number(keys._texture_scale) || 64,
    ...(sky ? { sky } : {}),
    ...(Object.keys(worldspawn).length ? { worldspawn } : {}),
  };
}
