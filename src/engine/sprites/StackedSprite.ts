/**
 * A sprite stack: a solid-looking pixel object (a car, a crate, a lamp post)
 * drawn as a pile of flat, horizontal pixel slices, the way Nium and other
 * "sprite stacking" games draw theirs. Slice 0 is the object's bottom; each
 * slice above it is one layer higher. Seen from an isometric camera the pile
 * reads as one chunky voxel-like object that turns smoothly to any angle,
 * which baked direction sprites (8 or 16 views) cannot do.
 *
 * Here the slices are real horizontal quads in the 3D world, so the stack
 * sorts with the map by depth, turns with the camera's quarter turns for free
 * and can pitch and roll (a car dipping when it brakes, bobbing on a rough
 * street). All slices are one mesh and one draw call.
 *
 * Gaps: from a camera tilted `beta` from straight down, the gap between two
 * layers shows as a see-through line once a layer is taller than its pixels
 * are long on screen (`layerHeight * tan(beta) > unitsPerPixel`). Each slice
 * is therefore drawn `fill` times, evenly spaced through its layer, so the
 * sides stay solid down to grazing views; `fillFor` gives the count for a beta.
 *
 * Light: like LitSprite, the stack samples the BSP light grid at its middle
 * each `update` and shades itself with the ambient plus the directional light
 * (half-Lambert against straight up: most of a stack's visible pixels are
 * tops). Lower layers are darkened a little (`baseShade`), a cheap ambient
 * occlusion that keeps the bottom from looking pasted on. An optional planar
 * shadow lays one slice's silhouette on the ground along the sun.
 */

import type { Camera } from "@babylonjs/core/Cameras/camera";
import type { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture";
import { Texture } from "@babylonjs/core/Materials/Textures/texture";
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import type { Scene } from "@babylonjs/core/scene";
import type { BspLightVol } from "../loader/bsp/BspLoader";
import { BspManager } from "../loader/bsp/BspManager";
import { fitSpriteLight, LitSprite } from "./LitSprite";
import { cutoutMaterial, shadowMaterial } from "./SpriteMaterials";

/** Slices laid out on one sheet: a grid of equal cells, slice 0 (the bottom) first, row by row. */
export interface StackSheet {
  texture: Texture;
  /** Slice size in art pixels: width runs along the object's forward axis (local +X), height across it (local Z). */
  sliceWidth: number;
  sliceHeight: number;
  columns: number;
  /** Number of slices. */
  count: number;
  /**
   * Trimmed slice pieces packed on an atlas (VoxelGrid.ts `bakeStack`), for
   * big, sparse objects: each part is drawn as its own quad, so empty space
   * costs nothing. `columns` is then unused. Left out, the slices are the
   * plain grid of equal cells (the default).
   */
  atlas?: { width: number; height: number; parts: readonly StackAtlasPart[] };
}

/** One piece of a slice on an atlas: its slice, its rectangle inside the slice and its corner on the atlas (pixels). */
export interface StackAtlasPart {
  slice: number;
  sx: number;
  sy: number;
  w: number;
  h: number;
  ax: number;
  ay: number;
}

export interface StackedSpriteOptions {
  /** World units per art pixel across a slice. */
  unitsPerPixel: number;
  /** World units between two slices; `unitsPerPixel` (cube voxels) when left out. */
  layerHeight?: number;
  /** Copies of each slice through its layer, against gaps (see `fillFor`); 3 when left out. */
  fill?: number;
  /** Brightness of the bottom layer against the top one (1 = no darkening). */
  baseShade?: number;
  /** Linear light per light grid byte step (1/255 for q3map2 grids). */
  gridScale?: number;
  exposure?: number;
  /** Share of the directional light that reaches surfaces facing away from it. */
  wrap?: number;
  /** Light without a grid. */
  fallback?: Color3;
  /** A planar sun shadow made from one slice's silhouette (of `texture`, the sheet's own when left out); off when left out. */
  shadow?: { slice: number; opacity: number; texture?: Texture };
  // (Ignored for a sheet with `atlas`.)
  /**
   * A paint layer: a second sheet in the same layout holding only the
   * painted pixels, in grey, left clear on the main sheet. The GPU
   * multiplies it by `paintColor`, so one pair of sheets serves a car in
   * any colour. Off (one layer, as before) when left out.
   */
  paint?: Texture;
  /**
   * Height above the root (world units) where the light grid is sampled;
   * half the stack's height when left out. A big object whose middle lies
   * inside its own baked shadow (an aircraft over its blocker boxes) samples
   * above its top instead.
   */
  lightHeight?: number;
}

/** Copies per slice that keep a stack solid when seen `beta` radians from straight down. */
export function fillFor(beta: number, layerHeight: number, unitsPerPixel: number): number {
  return Math.max(1, Math.ceil((layerHeight * Math.tan(Math.min(beta, 1.45))) / unitsPerPixel) + 1);
}

const UP = new Vector3(0, 1, 0);

export class StackedSprite {
  /** Move and turn this: position is the middle of the stack's footprint on the ground, rotation.y its heading. */
  readonly root: TransformNode;
  readonly mesh: Mesh;
  readonly material: StandardMaterial;
  /** Length (local X), width (local Z) and height of the stack, world units. */
  readonly length: number;
  readonly width: number;
  readonly height: number;
  readonly light = new Color3(1, 1, 1);
  exposure: number;
  wrap: number;
  /** Direction sunlight travels (Babylon axes, pointing down); the shadow needs it. */
  shadowDirection: Vector3 | null = null;
  shadowOpacity: number;
  /** The paint layer's colour (see `StackedSpriteOptions.paint`). */
  readonly paintColor = new Color3(1, 1, 1);
  /** The paint layer's mesh and material, when there is one. */
  readonly paintMesh: Mesh | null = null;
  readonly paintMaterial: StandardMaterial | null = null;

  private readonly gridScale: number;
  private readonly lightHeight: number | undefined;
  private readonly fallback: Color3;
  private readonly sample: BspLightVol = { ambient: [0, 0, 0], directional: [0, 0, 0], direction: [0, 0] };
  private readonly probe = new Vector3();
  private readonly toLight = new Vector3();
  private readonly shadowMesh: Mesh | null = null;
  private readonly shadowMaterial: StandardMaterial | null = null;

  constructor(
    name: string,
    readonly sheet: StackSheet,
    scene: Scene,
    options: StackedSpriteOptions,
  ) {
    const upp = options.unitsPerPixel;
    const layer = options.layerHeight ?? upp;
    const fill = Math.max(1, Math.round(options.fill ?? 3));
    const baseShade = options.baseShade ?? 0.72;
    this.gridScale = options.gridScale ?? 1 / 255;
    this.lightHeight = options.lightHeight;
    this.exposure = options.exposure ?? 1;
    this.wrap = options.wrap ?? 0.5;
    this.fallback = options.fallback ?? new Color3(1, 1, 1);
    this.length = sheet.sliceWidth * upp;
    this.width = sheet.sliceHeight * upp;
    this.height = sheet.count * layer;

    this.root = new TransformNode(`${name}-root`, scene);
    const rows = Math.ceil(sheet.count / sheet.columns);
    const du = 1 / sheet.columns;
    const dv = 1 / rows;
    const hl = this.length / 2;
    const hw = this.width / 2;
    const { positions, normals, uvs, colors, indices } = stackGeometry(sheet, upp, layer, fill, baseShade);
    const mesh = new Mesh(name, scene);
    const data = new VertexData();
    data.positions = positions;
    data.normals = normals;
    data.uvs = uvs;
    data.colors = colors;
    data.indices = indices;
    data.applyToMesh(mesh);
    mesh.parent = this.root;
    mesh.isPickable = false;
    this.mesh = mesh;

    const material = sliceMaterial(`${name}-material`, sheet.texture, scene);
    mesh.material = material;
    this.material = material;

    if (options.paint) {
      // Same slices, other pixels: the two layers never cover the same texel, so they cannot fight
      const paintMesh = mesh.clone(`${name}-paint`, this.root);
      paintMesh.isPickable = false;
      const paintMaterial = sliceMaterial(`${name}-paint-material`, options.paint, scene);
      paintMesh.material = paintMaterial;
      this.paintMesh = paintMesh;
      this.paintMaterial = paintMaterial;
    }

    this.shadowOpacity = options.shadow?.opacity ?? 0;
    // An atlas sheet has no whole slice to cast (bake its shadow into the map instead)
    if (options.shadow && !sheet.atlas) {
      const s = Math.min(sheet.count - 1, Math.max(0, options.shadow.slice));
      const u0 = (s % sheet.columns) * du;
      const v0 = Math.floor(s / sheet.columns) * dv;
      const shadow = new Mesh(`${name}-shadow`, scene);
      const sd = new VertexData();
      sd.positions = [-hl, 0, hw, hl, 0, hw, hl, 0, -hw, -hl, 0, -hw];
      sd.normals = [0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0];
      sd.uvs = [u0, v0, u0 + du, v0, u0 + du, v0 + dv, u0, v0 + dv];
      sd.indices = [0, 1, 2, 0, 2, 3];
      sd.applyToMesh(shadow);
      shadow.isPickable = false;
      shadow.parent = this.root;
      const shade = shadowMaterial(`${name}-shadow-material`, options.shadow.texture ?? sheet.texture, scene);
      shadow.material = shade;
      this.shadowMesh = shadow;
      this.shadowMaterial = shade;
    }
  }

  get position(): Vector3 {
    return this.root.position;
  }

  /** Heading in radians about the vertical axis: 0 points the stack's front (sheet right) along +X. */
  get heading(): number {
    return this.root.rotation.y;
  }
  set heading(value: number) {
    this.root.rotation.y = value;
  }

  setEnabled(on: boolean): void {
    this.root.setEnabled(on);
  }

  /** Re-light from the light grid and place the shadow. Call once a frame, after moving. */
  update(_camera?: Camera): void {
    const probe = this.probe.copyFrom(this.root.position);
    probe.y += this.lightHeight ?? this.height * 0.5;
    const grid =
      LitSprite.gridSource?.(probe, this.sample) ?? BspManager.getInstance().getLightingInto(probe, this.sample);
    let sun = 1;
    if (!grid) {
      this.light.copyFrom(this.fallback);
    } else {
      const longitude = (grid.direction[0] / 256) * Math.PI * 2;
      const latitude = (grid.direction[1] / 256) * Math.PI * 2;
      const sinLongitude = Math.sin(longitude);
      this.toLight.set(Math.cos(latitude) * sinLongitude, Math.cos(longitude), Math.sin(latitude) * sinLongitude);
      const up = Math.max(0, Vector3.Dot(this.toLight, UP));
      const direct = this.wrap + (1 - this.wrap) * up;
      const s = this.gridScale;
      this.light.set(
        grid.ambient[0] * s + grid.directional[0] * s * direct,
        grid.ambient[1] * s + grid.directional[1] * s * direct,
        grid.ambient[2] * s + grid.directional[2] * s * direct,
      );
      sun = Math.min(1, ((grid.directional[0] + grid.directional[1] + grid.directional[2]) * s) / 3 / 0.6);
    }
    const e = this.exposure;
    fitSpriteLight(this.light.r * e, this.light.g * e, this.light.b * e, this.material.emissiveColor);
    if (this.paintMaterial)
      this.material.emissiveColor.multiplyToRef(this.paintColor, this.paintMaterial.emissiveColor);
    if (this.shadowMesh && this.shadowMaterial) {
      const d = this.shadowDirection;
      const on = this.shadowOpacity > 0 && !!d && d.y < -0.05;
      this.shadowMesh.setEnabled(on);
      if (on && d) {
        // Offset in world space along the sun, then back into the root's turned frame
        const reach = (this.height * 0.45) / Math.max(0.35, -d.y);
        const wx = d.x * reach;
        const wz = d.z * reach;
        const a = this.root.rotation.y;
        const cos = Math.cos(a);
        const sin = Math.sin(a);
        this.shadowMesh.position.set(wx * cos - wz * sin, 0.6, wx * sin + wz * cos);
        this.shadowMaterial.alpha = this.shadowOpacity * sun;
      }
    }
  }

  dispose(): void {
    this.shadowMaterial?.dispose();
    this.shadowMesh?.dispose();
    this.paintMaterial?.dispose();
    this.paintMesh?.dispose();
    this.material.dispose();
    this.mesh.dispose();
    this.root.dispose();
  }
}

/** A stack's slices as plain arrays: local x forward, y up (slice height), z to the left; footprint centred. */
export interface StackGeometry {
  positions: number[];
  normals: number[];
  uvs: number[];
  colors: number[];
  indices: number[];
}

/**
 * The quads of a stack sheet: each slice (or each atlas part) `fill` times
 * through its layer, its vertex colour darkened towards the bottom
 * (`baseShade`). Shared by StackedSprite and StackBatch.
 */
export function stackGeometry(
  sheet: Pick<StackSheet, "sliceWidth" | "sliceHeight" | "columns" | "count" | "atlas">,
  upp: number,
  layer: number,
  fill: number,
  baseShade: number,
): StackGeometry {
  const length = sheet.sliceWidth * upp;
  const width = sheet.sliceHeight * upp;
  const height = sheet.count * layer;
  const rows = Math.ceil(sheet.count / sheet.columns);
  const du = 1 / sheet.columns;
  const dv = 1 / rows;
  const hl = length / 2;
  const hw = width / 2;
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  const atlas = sheet.atlas;
  if (atlas) {
    const sw = sheet.sliceWidth / 2;
    const sh = sheet.sliceHeight / 2;
    for (const p of atlas.parts) {
      if (p.slice < 0 || p.slice >= sheet.count) continue;
      const x0 = (p.sx - sw) * upp;
      const x1 = (p.sx + p.w - sw) * upp;
      const zTop = (sh - p.sy) * upp;
      const zBottom = (sh - p.sy - p.h) * upp;
      const u0 = p.ax / atlas.width;
      const u1 = (p.ax + p.w) / atlas.width;
      const v0 = p.ay / atlas.height;
      const v1 = (p.ay + p.h) / atlas.height;
      for (let c = 0; c < fill; c++) {
        const y = (p.slice + c / fill) * layer;
        const shade = baseShade + (1 - baseShade) * (y / Math.max(1e-6, height - layer));
        const base = positions.length / 3;
        positions.push(x0, y, zTop, x1, y, zTop, x1, y, zBottom, x0, y, zBottom);
        uvs.push(u0, v0, u1, v0, u1, v1, u0, v1);
        for (let k = 0; k < 4; k++) {
          normals.push(0, 1, 0);
          colors.push(shade, shade, shade, 1);
        }
        indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
      }
    }
  }
  for (let s = 0; s < (atlas ? 0 : sheet.count); s++) {
    const u0 = (s % sheet.columns) * du;
    const v0 = Math.floor(s / sheet.columns) * dv;
    for (let c = 0; c < fill; c++) {
      const y = (s + c / fill) * layer;
      const shade = baseShade + (1 - baseShade) * (y / Math.max(1e-6, height - layer));
      const base = positions.length / 3;
      // Sheet pixel (px, py) lands at local (x, z) = (px - w/2, h/2 - py) * upp: the slice's top edge is local +Z
      positions.push(-hl, y, hw, hl, y, hw, hl, y, -hw, -hl, y, -hw);
      uvs.push(u0, v0, u0 + du, v0, u0 + du, v0 + dv, u0, v0 + dv);
      for (let k = 0; k < 4; k++) {
        normals.push(0, 1, 0);
        colors.push(shade, shade, shade, 1);
      }
      indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }
  }
  return { positions, normals, uvs, colors, indices };
}

/** Unlit, alpha-tested, two-sided: the slices' colour is the sheet times `emissiveColor`. */
export const sliceMaterial = cutoutMaterial;

/** A nearest-sampled texture for a stack sheet made in code (RGBA, row 0 at the top, which is v = 0). */
export function stackTexture(name: string, scene: Scene, rgba: Uint8Array, width: number, height: number): Texture {
  const texture = RawTexture.CreateRGBATexture(rgba, width, height, scene, false, false, Texture.NEAREST_SAMPLINGMODE);
  texture.name = name;
  texture.wrapU = Texture.CLAMP_ADDRESSMODE;
  texture.wrapV = Texture.CLAMP_ADDRESSMODE;
  return texture;
}
