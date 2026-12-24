/**
 * A block map: the placeholder map format the media tool compiles to IBSP.
 *
 * Everything is an axis-aligned box in Quake units (Z up), which is enough for
 * a voxel-style diorama and needs no CSG. Real maps will come from SHAGGED and
 * MakeBSP/MakeLight; this exists so the game has a playable BSP before that
 * toolchain is set up for it.
 */

import type { Rgb } from "../../engine/core/Color";
import type { Shape } from "./Shapes";

export type Vec3 = [number, number, number];
export type { Rgb };

/** Texture names without extension, as they appear in the PK3 (`textures/...`). */
export interface BoxTextures {
  top: string;
  side: string;
  bottom?: string;
}

export interface Box {
  mins: Vec3;
  maxs: Vec3;
  textures: BoxTextures;
  /** Emit the bottom face. Off by default: dioramas are seen from above. */
  bottomFace?: boolean;
  /**
   * A water volume: its textures get `CONTENTS_WATER` instead of solid, so
   * SHAG draws them with its liquid renderer and collision lets you in. It
   * casts no shadow, does not hide the faces of boxes it touches, and only
   * its top face is drawn. SHAG's water renderer handles one flat surface per
   * texture best, so give water at different heights different textures.
   */
  liquid?: boolean;
  /**
   * False for a detail box: it is drawn and casts shadows, but gets no brush,
   * so nothing collides with it (antennas, wires, sills, litter). Solid when
   * left out.
   */
  solid?: boolean;
  /**
   * A decal: the box draws only this face, with its texture stretched once
   * over the face (s left to right as you look at it, t top to bottom), and
   * nothing else: no brush, no shadow, and it hides no other box's faces.
   * Give it a decal shader (`polygonOffset`, blended) and make it a unit or
   * two thick, flush against the wall or ground it marks.
   */
  decal?: DecalFace;
  /**
   * A light blocker: it casts shadows in the bake (sun, sky and lamps) but is
   * not drawn and has no brush. A cutaway's missing front wall, so the open
   * section is not lit as if the wall were not there.
   */
  shadowOnly?: boolean;
  /**
   * With `shadowOnly`: also a brush, so things collide with it, still not
   * drawn (its sides are `CLIP_TEXTURE`). Something drawn another way (a
   * sprite) standing there: it shadows the bake and blocks the way.
   */
  clip?: boolean;
  /**
   * A sloped top (terrain, a ramp, a road up a hill): the heights of the top
   * at the corners (x0, y0), (x1, y0), (x0, y1) and (x1, y1). They must lie
   * on one plane (or, with `half`, the three corners of the half are used),
   * and `maxs[2]` must be the highest. The bottom stays flat at `mins[2]`
   * and the sides stand on the x and y bounds. Drawing, collision and the
   * light bake follow the slope. See `Slope.ts`.
   */
  slope?: [number, number, number, number];
  /**
   * With `slope`: only the triangle on one side of the diagonal from
   * (x0, y0) to (x1, y1); "x" keeps the corner (x1, y0), "y" the corner
   * (x0, y1). Two halves, each on its own plane, make a cell whose four
   * corners are not on one plane.
   */
  half?: "x" | "y";
  /**
   * A wire (power line, washing line): drawn as one upright strip through
   * the middle of the box along its longer horizontal side, `thick` tall,
   * running from the bottom of the box at one end to the top at the other
   * ("rise": low at the small end, "fall": high at the small end; "level"
   * keeps it in the middle). It has no brush, hides nothing and casts no
   * shadow; give it a shader with `cull none` so both sides show. It is lit
   * as a surface facing up.
   */
  wire?: { slant: "rise" | "fall" | "level"; thick: number };
  /**
   * How far the box was raised from the height its wall textures line up at:
   * they go up with it. Wall textures are laid from the world's zero, so a
   * house built flat (a window or a door a storey) and then set on a hill
   * would otherwise wear them cut across. 0 when left out.
   */
  textureLift?: number;
}

/** The face a decal box draws, by its outward normal. */
export type DecalFace = "+x" | "-x" | "+y" | "-y" | "+z";

export interface PointLight {
  origin: Vec3;
  /** Linear RGB, 1 = full brightness at the light. */
  color: Rgb;
  /** Distance in units where the light reaches zero. */
  radius: number;
}

export interface MapLighting {
  /** Direction the sunlight travels (pointing down for a sun above). */
  sunDirection: Vec3;
  sunColor: Rgb;
  /** Ambient light from the sky, for faces that look up. */
  skyAmbient: Rgb;
  /** Ambient light bounced from the ground, for faces that look down. */
  groundAmbient: Rgb;
  points: PointLight[];
  /**
   * Baked ambient occlusion (contact shadows): ambient light is dimmed where
   * short rays from a surface hit nearby boxes, so wall feet, corners and the
   * ground under eaves darken. Off when left out.
   */
  occlusion?: {
    /** Ray length in units: how far away a box still darkens. */
    radius: number;
    /** 0..1: how much a fully enclosed spot loses. */
    strength: number;
  };
  /**
   * Sub-samples per texel side for the sun and point lights (2 = four per
   * texel): softer, anti-aliased shadow edges. 1 or left out: one sample.
   */
  smoothing?: number;
  /**
   * Wrapped sun shading, after makebsp's half-Lambert option: light falls
   * off as (cos + w) / (1 + w), so it reaches a little round edges facing
   * away. 0 or left out: plain Lambert.
   */
  sunWrap?: number;
  /**
   * Large-scale ambient occlusion: like `occlusion` with long rays, so
   * narrow streets, courtyards and arcades get less sky light than open
   * squares; also dims the light grid's ambient (sprites, people). Off when
   * left out.
   */
  macroOcclusion?: {
    radius: number;
    strength: number;
    /** Rays per sample (default 16). */
    rays?: number;
    /** Samples share one value per cube this size (world units, default 32). */
    cell?: number;
    /** Blend between samples taken `cell` apart over the surface, so no cube shows as a patch (default false). */
    smooth?: boolean;
  };
  /**
   * One bounce of sun and lamp light: rays from each surface point find the
   * surfaces around it, and the direct light those receive comes back tinted
   * by their texture's colour (`BlockMap.albedo`). Off when left out.
   */
  bounce?: {
    /** 1 = physically plain diffuse bounce; more or less to taste. */
    strength: number;
    /** How far a ray looks for a surface (world units). */
    radius: number;
    /** Rays per sample (default 8). */
    rays?: number;
    /** Samples share one value per cube this size (world units, default 24): bounce light changes slowly. */
    cell?: number;
    /**
     * Blend between samples taken `cell` apart over the surface (default
     * false). A cube's few rays make each its own colour, which shows in
     * shade as a patchwork; blended, a larger `cell` with more `rays` costs
     * the same and reads as one soft light.
     */
    smooth?: boolean;
  };
  /**
   * Day and night: besides the usual single bake, bake each light source on
   * its own (sky, lamps, the sun at several hours, the moon) into a sidecar
   * the game mixes by time of day. Off when left out.
   */
  dayCycle?: DayCycle;
}

export interface DayCycle {
  /**
   * Hours (0-24) to bake the sun at. The sun rises at 6 and sets at 18 on an
   * arc whose noon is `sunDirection`, so its noon shadows match the main bake.
   */
  sunHours: number[];
  /** Moonlight, baked from the night side of the same arc at midnight. Strength 1 = the sun's. */
  moon: number;
  /**
   * Store the light in even steps of 1/85 instead of the IBSP byte curve
   * (default false), whose first steps are ten times as coarse: shade lit by
   * sky and bounce shows them as patches of colour. `parseLightmapSets` hands
   * it on as `LightmapSets.even`; a reader that does not know it draws too bright.
   */
  even?: boolean;
}

export interface BlockMap {
  name: string;
  /** Text for worldspawn `message`. */
  title: string;
  boxes: Box[];
  /** Stairs and arches, built from boxes at compile time (see `Shapes.ts`). */
  shapes?: Shape[];
  lighting: MapLighting;
  /** Extra entities, as key/value pairs. Each needs a `classname`. */
  entities: Record<string, string>[];
  /** World units per lightmap texel. */
  luxelSize: number;
  /** Light grid spacing, written to worldspawn `gridsize`. */
  gridSize: Vec3;
  /** World units covered by one repeat of a texture. */
  textureScale: number;
  /**
   * A sky shader name (from a `.shader` script in the PK3s, with `skyparms`).
   * The compiler adds a hidden sky surface so SHAG draws that skybox, which
   * also gives water something to reflect.
   */
  sky?: string;
  /** More worldspawn keys (for the game: `_grade`, `_look`), written as they are. */
  worldspawn?: Record<string, string>;
  /**
   * Average colour of each texture (0..1 linear-ish RGB), for bounce light.
   * Textures left out reflect a mid grey.
   */
  albedo?: Record<string, Rgb>;
  /**
   * Edge chamfer width in world units (`Chamfer.ts`): outside box edges are
   * drawn cut by a 45° strip this wide. Off (sharp edges) when left out or 0.
   * Drawing only; collision stays sharp.
   */
  chamfer?: number;
  /**
   * How `chamfer` softens an edge: "cut" (default) a flat 45° strip; "bend"
   * keeps the edge sharp and bends the normals of a `chamfer`-wide strip on
   * each side toward the other, as makebsp does.
   */
  chamferStyle?: "cut" | "bend";
  /**
   * Output format: "ibsp" (default, Quake 3 v46, 128x128 lightmap pages) or
   * "fbsp" (Qfusion/Warsow, as Washoi's maps: 512x512 pages of linear light
   * and the layered lightmaps SHAG gives FBSP maps).
   */
  format?: "ibsp" | "fbsp";
  /**
   * FBSP only: write a deluxe (light direction) page after each lightmap
   * page, so SHAG lights normal maps from the baked light (`r_deluxe`).
   */
  deluxe?: boolean;
}

/** The texture of a `clip` box's brush sides (never drawn). */
export const CLIP_TEXTURE = "common/clip";
