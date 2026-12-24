/**
 * Write a block map as Quake 3 `.map` source: one axis-aligned brush per box
 * (stairs and arches expanded first), the map's entities, a `light` entity per
 * baked point light and a sky shell around everything so the map is sealed.
 *
 * The block map compiler (`BspWriter.ts`) does not need this: it compiles the
 * boxes straight to IBSP. The `.map` is for opening the same layout in a Q3
 * style editor, or for compiling it with MakeBSP/MakeLight. The sun, sky and
 * ground ambient, occlusion and the day/night bakes have no `.map` form; they
 * are written as worldspawn keys (`_sun_direction`, `_ambient_sky` and so on)
 * that `MapReader.ts` reads back, so an edited `.map` compiles with the same
 * light; MakeLight ignores them and takes its sun from the sky shader.
 * Point lights are linear (`spawnflags 1`) with `light` set to the radius,
 * which approximates the block compiler's falloff.
 */

import { type BlockMap, type Box, CLIP_TEXTURE, type DecalFace, type Vec3 } from "./MapSpec";
import { expandShapes } from "./Shapes";

/** Texture size in pixels that `textureScale` world units cover (the placeholder art is 64x64). */
const TEXTURE_PIXELS = 64;
/** Shader for faces the block compiler does not draw. */
const CAULK = "common/caulk";
const CLIP = CLIP_TEXTURE;
/** Thickness and margin of the sky shell around the map. */
const SKY_WALL = 16;
const SKY_MARGIN = 256;

const n = (value: number): string => String(Math.round(value * 1000) / 1000);

/** A Q3 texture name drops the `textures/` prefix. */
function shaderName(name: string): string {
  return name.startsWith("textures/") ? name.slice("textures/".length) : name;
}

interface Faces {
  top: string;
  side: string;
  bottom: string;
}

/**
 * The six planes of an axis-aligned brush, each with three points wound so
 * Q3's normal points out. A sloped box (`slope`, `half`) has its top plane
 * through its corners in place of +Z, and a half its diagonal too. `lift`
 * (`Box.textureLift`) shifts the wall textures up with a raised box.
 */
function brush(
  mins: Vec3,
  maxs: Vec3,
  faces: Faces,
  scale: number,
  slope?: Box["slope"],
  half?: Box["half"],
  lift = 0,
): string {
  const [x1, y1, z1] = mins;
  const [x2, y2, z2] = maxs;
  const s = n(scale);
  const side = (a: Vec3, b: Vec3, c: Vec3, texture: string, shift = 0) =>
    `( ${a.map(n).join(" ")} ) ( ${b.map(n).join(" ")} ) ( ${c.map(n).join(" ")} ) ${texture} 0 ${n(shift)} 0 ${s} ${s} 0 0 0`;
  // Texture shifts are in pixels, t running down
  const up = lift / scale;
  const lines = [
    "{",
    side([x1, 0, 0], [x1, 1, 0], [x1, 0, 1], faces.side, up),
    side([x2, 0, 0], [x2, 0, 1], [x2, 1, 0], faces.side, up),
    side([0, y1, 0], [0, y1, 1], [1, y1, 0], faces.side, up),
    side([0, y2, 0], [1, y2, 0], [0, y2, 1], faces.side, up),
    side([0, 0, z1], [1, 0, z1], [0, 1, z1], faces.bottom),
  ];
  if (!slope) lines.push(side([0, 0, z2], [0, 1, z2], [1, 0, z2], faces.top));
  else {
    const [c00, c10, c01, c11] = slope;
    // Outward normal (c - a) x (b - a), as the axial planes above
    if (half === "x") lines.push(side([x1, y1, c00], [x2, y2, c11], [x2, y1, c10], faces.top));
    else if (half === "y") lines.push(side([x1, y1, c00], [x1, y2, c01], [x2, y2, c11], faces.top));
    else lines.push(side([x1, y1, c00], [x1, y2, c01], [x2, y1, c10], faces.top));
    if (half === "x") lines.push(side([x1, y1, 0], [x2, y2, 0], [x1, y1, 1], faces.side, up));
    if (half === "y") lines.push(side([x1, y1, 0], [x1, y1, 1], [x2, y2, 0], faces.side, up));
  }
  lines.push("}");
  return lines.join("\n");
}

/**
 * A decal box as a brush: caulk everywhere but its face, which carries the
 * decal shader scaled so the texture (`pixels` wide and high) covers the face
 * once, mirrored where Q3's planar projection would flip it, as an editor
 * shows it. The compiler refits it anyway (`MapReader` reads it back as a decal).
 */
function decalBrush(box: Box, pixels: [number, number]): string {
  const [x1, y1, z1] = box.mins;
  const [x2, y2, z2] = box.maxs;
  const face = box.decal ?? "+z";
  const texture = shaderName(face === "+z" ? box.textures.top : box.textures.side);
  const [pw, ph] = pixels;
  // Q3 projects x faces with s along +y, y faces along +x, z faces along +x with t along -y; t on walls runs down
  const width = face[1] === "x" ? y2 - y1 : x2 - x1;
  const height = face === "+z" ? y2 - y1 : z2 - z1;
  const mirror = face === "-x" || face === "+y" ? -1 : 1;
  const sx = (mirror * width) / pw;
  const sy = height / ph;
  // Shift so the texture's edge lands on the face's edge
  const left = face[1] === "x" ? (mirror > 0 ? y1 : y2) : mirror > 0 ? x1 : x2;
  const top = face === "+z" ? y2 : z2;
  const xoff = -left / sx;
  const yoff = top / sy;
  const plane = (a: Vec3, b: Vec3, c: Vec3, key: DecalFace | "-z") => {
    const own = key === face;
    const scale = own ? `${n(xoff)} ${n(yoff)} 0 ${n(sx)} ${n(sy)}` : `0 0 0 0.5 0.5`;
    return `( ${a.map(n).join(" ")} ) ( ${b.map(n).join(" ")} ) ( ${c.map(n).join(" ")} ) ${own ? texture : CAULK} ${scale} 0 0 0`;
  };
  return [
    "{",
    plane([x1, 0, 0], [x1, 1, 0], [x1, 0, 1], "-x"),
    plane([x2, 0, 0], [x2, 0, 1], [x2, 1, 0], "+x"),
    plane([0, y1, 0], [0, y1, 1], [1, y1, 0], "-y"),
    plane([0, y2, 0], [1, y2, 0], [0, y2, 1], "+y"),
    plane([0, 0, z1], [1, 0, z1], [0, 1, z1], "-z"),
    box.slope
      ? plane([x1, y1, box.slope[0]], [x1, y2, box.slope[2]], [x2, y1, box.slope[1]], "+z")
      : plane([0, 0, z2], [0, 1, z2], [1, 0, z2], "+z"),
    "}",
  ].join("\n");
}

function boxFaces(box: Box): Faces {
  const top = shaderName(box.textures.top);
  // A liquid's contents come from its shader, so every side keeps it
  if (box.liquid) return { top, side: top, bottom: top };
  const side = shaderName(box.textures.side);
  const bottom = box.bottomFace ? shaderName(box.textures.bottom ?? box.textures.side) : CAULK;
  return { top, side, bottom };
}

function entity(keys: Record<string, string>, brushes: string[] = []): string {
  const lines = Object.entries(keys).map(([key, value]) => `"${key}" "${value.replace(/"/g, "'")}"`);
  return ["{", ...lines, ...brushes, "}"].join("\n");
}

/** The six walls of a hollow box around `mins`..`maxs`, overlapping at the corners. */
function skyShell(mins: Vec3, maxs: Vec3, sky: string, scale: number): string[] {
  const lo = mins.map((v) => v - SKY_MARGIN - SKY_WALL) as Vec3;
  const hi = maxs.map((v) => v + SKY_MARGIN + SKY_WALL) as Vec3;
  const faces = { top: sky, side: sky, bottom: sky };
  const walls: string[] = [];
  for (let axis = 0; axis < 3; axis++) {
    const lowMax = [...hi] as Vec3;
    lowMax[axis] = lo[axis] + SKY_WALL;
    walls.push(brush(lo, lowMax, faces, scale));
    const highMin = [...lo] as Vec3;
    highMin[axis] = hi[axis] - SKY_WALL;
    walls.push(brush(highMin, hi, faces, scale));
  }
  return walls;
}

export interface MapWriteOptions {
  /** A decal texture's size in pixels, so the editor shows it fitted; 64 x 64 when unknown. */
  texturePixels?: (texture: string) => [number, number] | undefined;
}

export function writeMapSource(map: BlockMap, options: MapWriteOptions = {}): string {
  const boxes = [...map.boxes, ...expandShapes(map.shapes)];
  const scale = map.textureScale / TEXTURE_PIXELS;
  const mins: Vec3 = [Infinity, Infinity, Infinity];
  const maxs: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const box of boxes) {
    for (let i = 0; i < 3; i++) {
      mins[i] = Math.min(mins[i], box.mins[i]);
      maxs[i] = Math.max(maxs[i], box.maxs[i]);
    }
  }
  const lighting = map.lighting;
  const header = [
    `// ${map.name}.map: written from a block map by cli/blockmap/MapWriter.ts.`,
    `// sun direction ${lighting.sunDirection.join(" ")}, color ${lighting.sunColor.join(" ")}`,
    `// sky ambient ${lighting.skyAmbient.join(" ")}, ground ambient ${lighting.groundAmbient.join(" ")}`,
    lighting.occlusion
      ? `// occlusion radius ${lighting.occlusion.radius}, strength ${lighting.occlusion.strength}`
      : "// occlusion off",
    lighting.dayCycle
      ? `// day cycle sun hours ${lighting.dayCycle.sunHours.join(" ")}, moon ${lighting.dayCycle.moon}`
      : "// day cycle off",
    `// ${boxes.length} brushes, ${lighting.points.length} lights, ${map.entities.length} entities`,
  ];
  const worldBrushes = boxes.map((box) =>
    box.decal
      ? decalBrush(
          box,
          options.texturePixels?.(box.decal === "+z" ? box.textures.top : box.textures.side) ?? [
            TEXTURE_PIXELS,
            TEXTURE_PIXELS,
          ],
        )
      : box.shadowOnly
        ? box.clip
          ? brush(box.mins, box.maxs, { top: CLIP, side: CLIP, bottom: CLIP }, scale)
          : brush(box.mins, box.maxs, { top: CAULK, side: CAULK, bottom: CAULK }, scale)
        : brush(box.mins, box.maxs, boxFaces(box), scale, box.slope, box.half, box.textureLift),
  );
  if (map.sky && boxes.length) worldBrushes.push(...skyShell(mins, maxs, shaderName(map.sky), scale));
  const world = entity(
    {
      classname: "worldspawn",
      message: map.title,
      gridsize: map.gridSize.join(" "),
      // MakeLight/q3map2 sample size is 16 units; scale it to the block map's luxel
      _lightmapscale: n(map.luxelSize / 16),
      _texture_scale: n(map.textureScale),
      _sun_direction: lighting.sunDirection.map(n).join(" "),
      _sun_color: lighting.sunColor.map(n).join(" "),
      _ambient_sky: lighting.skyAmbient.map(n).join(" "),
      _ambient_ground: lighting.groundAmbient.map(n).join(" "),
      ...(lighting.occlusion
        ? { _occlusion: `${n(lighting.occlusion.radius)} ${n(lighting.occlusion.strength)}` }
        : {}),
      ...(lighting.dayCycle
        ? { _daycycle: `${lighting.dayCycle.sunHours.map(n).join(" ")}; ${n(lighting.dayCycle.moon)}` }
        : {}),
      ...map.worldspawn,
    },
    worldBrushes,
  );
  const lights = lighting.points.map((light) =>
    entity({
      classname: "light",
      origin: light.origin.map(n).join(" "),
      _color: light.color.map(n).join(" "),
      light: n(light.radius),
      spawnflags: "1",
    }),
  );
  const others = map.entities.map((keys) => entity(keys));
  return `${[...header, world, ...lights, ...others].join("\n")}\n`;
}
