/**
 * A lit pixel-art sprite for BSP maps: an upright, alpha-tested quad that
 * turns about its vertical axis to face the camera (the HD-2D "paper
 * figure"), sampled nearest, and lit from the map's light grid.
 *
 * Lighting: every frame the sprite samples the BSP light grid at its middle
 * (`BspManager.getLightingInto`, trilinear over the grid) and shades itself
 * with the grid's ambient plus its directional light, half-Lambert against
 * the quad's facing, so a sprite walking past a lamp warms up and one in a
 * house's shadow darkens. The colour goes into the material's emissive term
 * with scene lighting off, so the sprite looks the same whatever lights the
 * scene has; each sprite owns its material for that reason.
 *
 * Alpha test rather than blend: the quad writes depth and sorts correctly
 * with the world.
 *
 * Shadow: SHAG's BSP world draws with its own ShaderMaterials, which do not
 * read Babylon shadow maps, so a shadow generator cannot darken the world
 * from game code. Instead the sprite lays its own silhouette on the ground
 * along the sun (a planar projected shadow), faded out where the light grid
 * says the sun does not reach. It is exact on flat ground and only
 * approximate on steps and walls.
 *
 * Unlike SHAG's `sprites/BillboardSprite` (point lights summed on the CPU into
 * a material shared per sheet, alpha blend, a disc shadow, wired to the
 * `.map` path), this is meant for BSP maps and per-sprite light.
 */

import { VertexBuffer } from "@babylonjs/core/Buffers/buffer";
import type { Camera } from "@babylonjs/core/Cameras/camera";
import { Constants } from "@babylonjs/core/Engines/constants";
import type { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import type { Texture } from "@babylonjs/core/Materials/Textures/texture";
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData";
import type { Scene } from "@babylonjs/core/scene";
import type { BspLightVol } from "../loader/bsp/BspLoader";
import { BspManager } from "../loader/bsp/BspManager";
import { SpriteEdgePlugin } from "./SpriteEdgePlugin";
import { SpriteGlow, type SpriteGlowSettings } from "./SpriteGlow";
import { cutoutMaterial, shadowMaterial } from "./SpriteMaterials";

/** A sprite sheet: a grid of equal frames in one texture. */
export interface LitSpriteSheet {
  texture: Texture;
  frameWidth: number;
  frameHeight: number;
  columns: number;
  rows: number;
}

export interface LitSpriteOptions {
  /** World units per art pixel. */
  unitsPerPixel: number;
  /**
   * Linear light per light grid byte step: q3map2 grids store light at 0..255
   * for 0..1, so 1/255 there; a grid written at half range (0..255 for 0..2)
   * uses 2/255.
   */
  gridScale?: number;
  /** Overall brightness, to match the sprite to the baked world. */
  exposure?: number;
  /** How much of the directional light reaches the back of the quad (0 = Lambert, 1 = flat). */
  wrap?: number;
  /** Light when the map has no light grid. */
  fallback?: Color3;
  /** A projected sun shadow (see `shadowDirection`); off when left out. */
  shadow?: {
    /** Opacity of a shadow in full sun. */
    opacity: number;
    /**
     * Directional light (after `gridScale`, summed over RGB / 3) that counts as
     * full sun: the shadow fades out where the grid's directional light is
     * weaker, in the shade of a house, so shadows do not stack.
     */
    sunLevel?: number;
  };
}

const UP = new Vector3(0, 1, 0);

/**
 * Bring a sprite's light into the 0..1 its material can show. With
 * `LitSprite.keepHue` a light brighter than 1 is scaled down as a whole, so
 * warm sunlight stays warm; otherwise (and as before) each channel is cut at
 * 1, which turns strong coloured light white and shows the art unlit.
 */
export function fitSpriteLight(r: number, g: number, b: number, out: { r: number; g: number; b: number }): void {
  const top = LitSprite.keepHue ? Math.max(r, g, b) : 0;
  if (top > 1) {
    out.r = r / top;
    out.g = g / top;
    out.b = b / top;
  } else {
    out.r = Math.min(1, r);
    out.g = Math.min(1, g);
    out.b = Math.min(1, b);
  }
}

export class LitSprite {
  /** Keep the light's colour when it is brighter than the material shows (see `fitSpriteLight`); off by default. */
  static keepHue = false;

  /**
   * Where every sprite reads its light grid from, instead of the loaded BSP's
   * (for example a mix of light grids by time of day). Null, or a null
   * answer, falls back to the BSP's grid.
   */
  static gridSource: ((position: Vector3, out: BspLightVol) => BspLightVol | null) | null = null;

  /**
   * Crisp shade for sprites: given a point in the middle of the figure, how
   * much of the grid's directional light reaches it (1 = all, for example
   * when nothing blocks a ray to the sun). The light grid is coarse (64
   * units in the village), so a figure walking under an eave darkens late
   * and softly without this. Asked again when the figure moves a few units
   * or every half second; null = off.
   */
  static occlusion: ((point: Vector3) => number) | null = null;

  readonly mesh: Mesh;
  readonly material: StandardMaterial;
  readonly width: number;
  readonly height: number;
  /** The sampled light, before exposure; for probes and debugging. */
  readonly light = new Color3(1, 1, 1);
  /** Whether the last `updateLighting` found the grid. */
  private lit = false;

  private readonly sample: BspLightVol = { ambient: [0, 0, 0], directional: [0, 0, 0], direction: [0, 0] };
  private readonly probe = new Vector3();
  /** Last occlusion answer, where it was asked and how long ago (seconds). */
  private shade = 1;
  private shadeTarget = 1;
  private readonly shadeAt = new Vector3(Number.NaN, 0, 0);
  private shadeAge = 0;
  private readonly toLight = new Vector3();
  private readonly facing = new Vector3();
  private readonly uvs = new Float32Array(8);
  private readonly shadowPositions = new Float32Array(12);
  private readonly shadowMesh: Mesh | null = null;
  private readonly shadowMaterial: StandardMaterial | null = null;
  /** Shadow opacity in full sun; 0 hides it. */
  shadowOpacity: number;
  /** Directional light (summed RGB / 3) that counts as full sun for the shadow. */
  sunLevel: number;
  private flipped = false;
  /**
   * The direction sunlight travels (Babylon axes, pointing down). With a
   * shadow option set, the sprite lays its silhouette on the ground along it:
   * a planar projected shadow, which needs nothing from the world's materials.
   */
  shadowDirection: Vector3 | null = null;
  private column = -1;
  private row = -1;
  private readonly gridScale: number;
  /** How much directional light reaches the back of the quad (0 = Lambert, 1 = flat). */
  wrap: number;
  private readonly fallback: Color3;
  exposure: number;
  /**
   * Dark outline on the art's edge (0 = off, 1 = black) and rim light from the
   * light grid's directional light (0 = off). Both live in a material plugin
   * that is attached the first time either is above 0.
   */
  outline = 0;
  rim = 0;
  /** Rim light when the light is in front of the figure, as a share of its strength from behind. */
  rimFront = 0.35;
  /**
   * Pixel-art anti-aliasing: art pixels stay square and hard at any screen
   * size without crawling (see SpriteEdgePlugin). Switches the sheet to
   * bilinear sampling, which every sprite on the sheet then shares.
   */
  pixelAA = false;
  private edges: SpriteEdgePlugin | null = null;
  /** A soft shadow or glow behind the sprite (SpriteGlow); null until `setGlow`. */
  glow: SpriteGlow | null = null;
  private readonly right = new Vector3();

  constructor(
    name: string,
    readonly sheet: LitSpriteSheet,
    scene: Scene,
    options: LitSpriteOptions,
  ) {
    this.width = sheet.frameWidth * options.unitsPerPixel;
    this.height = sheet.frameHeight * options.unitsPerPixel;
    this.gridScale = options.gridScale ?? 1 / 255;
    this.exposure = options.exposure ?? 1;
    this.wrap = options.wrap ?? 0.5;
    this.fallback = options.fallback ?? new Color3(1, 1, 1);

    // A quad standing on its bottom edge, facing -Z (Babylon's billboard front)
    const mesh = new Mesh(name, scene);
    const halfWidth = this.width / 2;
    const data = new VertexData();
    data.positions = [-halfWidth, 0, 0, halfWidth, 0, 0, halfWidth, this.height, 0, -halfWidth, this.height, 0];
    data.normals = [0, 0, -1, 0, 0, -1, 0, 0, -1, 0, 0, -1];
    data.indices = [0, 2, 1, 0, 3, 2];
    data.uvs = Array.from(this.uvs);
    data.applyToMesh(mesh, true);
    // Turned towards the view camera in updateLighting, not by a billboard mode:
    // a billboard faces whichever camera renders it, which in a shadow pass is the sun
    mesh.isPickable = false;
    this.mesh = mesh;

    const material = cutoutMaterial(`${name}-material`, sheet.texture, scene);
    mesh.material = material;
    this.material = material;

    if (options.shadow) {
      const shadow = new Mesh(`${name}-shadow`, scene);
      const shadowData = new VertexData();
      shadowData.positions = Array.from(this.shadowPositions);
      shadowData.normals = [0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0];
      shadowData.indices = [0, 2, 1, 0, 3, 2];
      shadowData.uvs = Array.from(this.uvs);
      shadowData.applyToMesh(shadow, true);
      shadow.isPickable = false;
      shadow.alwaysSelectAsActiveMesh = true;
      const shade = shadowMaterial(`${name}-shadow-material`, sheet.texture, scene);
      shadow.material = shade;
      this.shadowMesh = shadow;
      this.shadowMaterial = shade;
    }
    this.shadowOpacity = options.shadow?.opacity ?? 0;
    this.sunLevel = options.shadow?.sunLevel ?? 0.6;

    this.setFrame(0, 0);
  }

  /** Feet position in Babylon space. */
  get position(): Vector3 {
    return this.mesh.position;
  }

  get frameColumn(): number {
    return this.column;
  }

  get frameRow(): number {
    return this.row;
  }

  setFrame(column: number, row: number): void {
    if (column === this.column && row === this.row) return;
    this.column = column;
    this.row = row;
    const { columns, rows } = this.sheet;
    const u0 = column / columns;
    const u1 = (column + 1) / columns;
    // Textures load with invertY, so v runs from the sheet's bottom row up
    const v0 = 1 - (row + 1) / rows;
    const v1 = 1 - row / rows;
    const uvs = this.uvs;
    uvs[0] = u0;
    uvs[1] = v0;
    uvs[2] = u1;
    uvs[3] = v0;
    uvs[4] = u1;
    uvs[5] = v1;
    uvs[6] = u0;
    uvs[7] = v1;
    this.mesh.updateVerticesData(VertexBuffer.UVKind, uvs);
    this.shadowMesh?.updateVerticesData(VertexBuffer.UVKind, uvs);
    this.glow?.setFrame(u0, v0, u1, v1);
  }

  /**
   * A soft shadow or glow behind the sprite (see SpriteGlow): settings turn
   * it on (or change it), null takes it away. It follows the frame and
   * breathes with `updateLighting`. Returns the glow, whose `settings` can
   * also be changed directly.
   */
  setGlow(settings: Partial<SpriteGlowSettings> | null): SpriteGlow | null {
    if (!settings) {
      this.glow?.dispose();
      this.glow = null;
      return null;
    }
    if (!this.glow) {
      const { frameWidth, frameHeight, columns, rows } = this.sheet;
      this.glow = new SpriteGlow(`${this.mesh.name}-glow`, this.mesh.getScene(), {
        mesh: this.mesh,
        texture: this.sheet.texture,
        width: this.width,
        height: this.height,
        frameWidth,
        frameHeight,
        textureWidth: frameWidth * columns,
        textureHeight: frameHeight * rows,
      });
      const uvs = this.uvs;
      this.glow.setFrame(uvs[0], uvs[1], uvs[4], uvs[5]);
    }
    Object.assign(this.glow.settings, settings);
    return this.glow;
  }

  /** Mirror the sprite horizontally (a figure walking the other way). */
  setFlipped(flipped: boolean): void {
    this.flipped = flipped;
    this.mesh.scaling.x = flipped ? -1 : 1;
  }

  /** The occlusion at `probe`, asked again when due, eased over a few frames. */
  private updateShade(probe: Vector3): number {
    const occlusion = LitSprite.occlusion;
    if (!occlusion) {
      this.shade = this.shadeTarget = 1;
      return 1;
    }
    const dt = Math.min(0.1, this.mesh.getScene().getEngine().getDeltaTime() / 1000);
    this.shadeAge += dt;
    if (!(Vector3.DistanceSquared(probe, this.shadeAt) < 9) || this.shadeAge > 0.5) {
      this.shadeAt.copyFrom(probe);
      this.shadeAge = Math.random() * 0.1;
      this.shadeTarget = Math.max(0, Math.min(1, occlusion(probe)));
    }
    this.shade += (this.shadeTarget - this.shade) * Math.min(1, dt * 12);
    return this.shade;
  }

  /** Towards the grid's directional light at the sprite (world space), or null without a grid. */
  get lightDirection(): Vector3 | null {
    return this.lit ? this.toLight : null;
  }

  /** Re-light from the light grid. Call once a frame, after moving. */
  updateLighting(camera: Camera): void {
    // Face the camera about the vertical axis (the quad's front is -Z)
    const dx = camera.globalPosition.x - this.mesh.position.x;
    const dz = camera.globalPosition.z - this.mesh.position.z;
    this.mesh.rotation.y = Math.atan2(-dx, -dz);
    this.glow?.update(Math.min(0.1, this.mesh.getScene().getEngine().getDeltaTime() / 1000));
    const probe = this.probe.copyFrom(this.mesh.position);
    probe.y += this.height * 0.5;
    const grid =
      LitSprite.gridSource?.(probe, this.sample) ?? BspManager.getInstance().getLightingInto(probe, this.sample);
    this.lit = !!grid;
    if (!grid) {
      this.light.copyFrom(this.fallback);
    } else {
      // Q3 direction bytes: longitude from +Z, then latitude around Z, in Q3 axes (Z up)
      const longitude = (grid.direction[0] / 256) * Math.PI * 2;
      const latitude = (grid.direction[1] / 256) * Math.PI * 2;
      const sinLongitude = Math.sin(longitude);
      // Q3 (x, y, z) to Babylon (x, z, y)
      this.toLight.set(Math.cos(latitude) * sinLongitude, Math.cos(longitude), Math.sin(latitude) * sinLongitude);
      // The quad faces the camera about the vertical axis
      this.facing.copyFrom(camera.globalPosition).subtractInPlace(this.mesh.position);
      this.facing.y = 0;
      const length = this.facing.length();
      if (length > 1e-4) this.facing.scaleInPlace(1 / length);
      const cos = Vector3.Dot(this.toLight, this.facing);
      const lambert = Math.max(0, cos * (1 - this.wrap) + this.wrap);
      // Light from above still lights an upright figure a little
      const top = Math.max(0, Vector3.Dot(this.toLight, UP)) * 0.35;
      const direct = Math.min(1, lambert + top) * this.updateShade(probe);
      const s = this.gridScale;
      this.light.set(
        grid.ambient[0] * s + grid.directional[0] * s * direct,
        grid.ambient[1] * s + grid.directional[1] * s * direct,
        grid.ambient[2] * s + grid.directional[2] * s * direct,
      );
    }
    const e = this.exposure;
    fitSpriteLight(this.light.r * e, this.light.g * e, this.light.b * e, this.material.emissiveColor);
    if (this.outline > 0 || this.rim > 0 || this.pixelAA || this.edges) this.updateEdges(grid);
    if (this.shadowMesh) {
      const sun = grid ? (grid.directional[0] + grid.directional[1] + grid.directional[2]) * (this.gridScale / 3) : 1;
      this.updateShadow(Math.min(1, (sun * this.shade) / this.sunLevel));
    }
  }

  /** Outline and rim light: project the grid's light onto the sprite's plane. */
  private updateEdges(grid: BspLightVol | null): void {
    if (!this.edges) {
      this.edges = new SpriteEdgePlugin(this.material);
      this.material.markDirty(true);
    }
    const e = this.edges.state;
    const { frameWidth, frameHeight, columns, rows } = this.sheet;
    e.texelU = 1 / (frameWidth * columns);
    e.texelV = 1 / (frameHeight * rows);
    e.outline = this.outline;
    e.pixelAA = this.pixelAA;
    const mode = this.pixelAA ? Constants.TEXTURE_TRILINEAR_SAMPLINGMODE : Constants.TEXTURE_NEAREST_NEAREST_MIPLINEAR;
    if (this.sheet.texture.samplingMode !== mode) this.sheet.texture.updateSamplingMode(mode);
    if (!grid || this.rim <= 0) {
      e.rimR = e.rimG = e.rimB = 0;
      return;
    }
    // The quad's +x in the world (art u runs along it); mirrored with the sprite
    const angle = this.mesh.rotation.y;
    const sign = this.flipped ? -1 : 1;
    this.right.set(Math.cos(angle) * sign, 0, -Math.sin(angle) * sign);
    const u = Vector3.Dot(this.toLight, this.right);
    const v = Vector3.Dot(this.toLight, UP);
    const length = Math.hypot(u, v);
    if (length < 1e-3) {
      e.rimR = e.rimG = e.rimB = 0;
      return;
    }
    e.dirU = u / length;
    e.dirV = v / length;
    // Strongest with the light behind the figure, as seen from the camera
    const behind = Math.max(0, -Vector3.Dot(this.toLight, this.facing));
    const k = this.rim * (this.rimFront + (1 - this.rimFront) * behind) * this.gridScale * this.exposure;
    e.rimR = grid.directional[0] * k;
    e.rimG = grid.directional[1] * k;
    e.rimB = grid.directional[2] * k;
  }

  /** Lay the silhouette on the ground: a card across the sun, flattened along it. */
  private updateShadow(sun: number): void {
    const mesh = this.shadowMesh!;
    const material = this.shadowMaterial!;
    const direction = this.shadowDirection;
    if (!direction || direction.y > -0.05 || sun <= 0.01 || this.shadowOpacity <= 0) {
      mesh.isVisible = false;
      return;
    }
    mesh.isVisible = this.mesh.isVisible && this.mesh.isEnabled();
    material.alpha = this.shadowOpacity * sun;
    // Ground offset of the sprite's top, along the sun's horizontal travel
    const along = Math.min(4, 1 / -direction.y) * this.height;
    const horizontal = Math.hypot(direction.x, direction.z) || 1;
    const ax = direction.x * along;
    const az = direction.z * along;
    // Across the sun, half the sprite wide; mirrored with the sprite
    let cx = -direction.z / horizontal;
    let cz = direction.x / horizontal;
    if (this.flipped) {
      cx = -cx;
      cz = -cz;
    }
    cx *= this.width / 2;
    cz *= this.width / 2;
    const { x, y, z } = this.mesh.position;
    const p = this.shadowPositions;
    const lift = y + 0.5;
    p[0] = x - cx;
    p[1] = lift;
    p[2] = z - cz;
    p[3] = x + cx;
    p[4] = lift;
    p[5] = z + cz;
    p[6] = x + cx + ax;
    p[7] = lift;
    p[8] = z + cz + az;
    p[9] = x - cx + ax;
    p[10] = lift;
    p[11] = z - cz + az;
    mesh.updateVerticesData(VertexBuffer.PositionKind, p);
  }

  dispose(): void {
    this.mesh.dispose();
    this.material.dispose();
    this.shadowMesh?.dispose();
    this.shadowMaterial?.dispose();
    this.glow?.dispose();
    this.glow = null;
  }
}

/** Nearest sampling for a sprite sheet: art pixels stay square at any size. */
export function usePixelSampling(texture: Texture): void {
  texture.updateSamplingMode(Constants.TEXTURE_NEAREST_NEAREST_MIPLINEAR);
}
