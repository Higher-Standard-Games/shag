/**
 * Many still lit sprites in a few draws: the `LitSprite` look (an upright
 * alpha-tested quad turned to the camera, lit from the light grid, with
 * outline, rim light and pixel-art anti-aliasing) for sprites that stay put,
 * such as trees and bushes.
 *
 * A `LitSprite` is a mesh and a material of its own: a draw in the view, one
 * in each depth pass and one in the shadow map, per sprite. Here every frame
 * of the sheet in use is one thin-instanced quad, so a map's hundreds of
 * plants cost a draw per frame kind in each pass. Each instance carries its
 * own matrix (turned to the camera, leaning, mirrored), its light (instance
 * colour) and its rim (`SpriteEdgePlugin`'s instance attributes).
 *
 * The light grid is sampled for a share of the sprites each frame
 * (`relightEvery`), since still sprites only change light with the clock;
 * the facing term follows the camera every frame.
 *
 * Planar shadows (when no shadow map takes the sprites) are a second
 * thin-instanced quad per frame kind, each instance laid on the ground along
 * the sun with its own opacity.
 */

import type { Camera } from "@babylonjs/core/Cameras/camera";
import { Constants } from "@babylonjs/core/Engines/constants";
import type { Material } from "@babylonjs/core/Materials/material";
import type { MaterialDefines } from "@babylonjs/core/Materials/materialDefines";
import { MaterialPluginBase } from "@babylonjs/core/Materials/materialPluginBase";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage";
import type { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Matrix, Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData";
import "@babylonjs/core/Meshes/thinInstanceMesh";
import type { Scene } from "@babylonjs/core/scene";
import type { BspLightVol } from "../loader/bsp/BspLoader";
import { BspManager } from "../loader/bsp/BspManager";
import { fitSpriteLight, LitSprite, type LitSpriteSheet } from "./LitSprite";
import { SPRITE_RIM_DIR_KIND, SPRITE_RIM_KIND, SpriteEdgePlugin } from "./SpriteEdgePlugin";
import { cutoutMaterial, shadowMaterial } from "./SpriteMaterials";

export interface LitSpriteBatchOptions {
  /** World units per art pixel at scale 1. */
  unitsPerPixel: number;
  /** Linear light per light grid byte step (see `LitSpriteOptions.gridScale`). */
  gridScale?: number;
  /** Light when the map has no light grid. */
  fallback?: Color3;
  /** Planar shadows; off when left out. */
  shadow?: { opacity: number; sunLevel?: number };
  /** Frames over which every sprite re-samples the light grid once (1 = every frame). */
  relightEvery?: number;
}

/** One sprite: where it stands and which frame it shows. */
export interface LitSpriteBatchEntry {
  /** Feet position, Babylon axes. */
  position: Vector3;
  column: number;
  row: number;
  /** Mirrored horizontally. */
  flipped?: boolean;
  /** Size against `unitsPerPixel`. */
  scale?: number;
}

/** A sprite's state between frames. */
interface Sprite {
  position: Vector3;
  flipped: boolean;
  scale: number;
  /** Lean about the feet, radians (wind). */
  lean: number;
  /** Which frame quad draws it, and its instance there. */
  kind: number;
  instance: number;
  /** Cached grid sample: ambient and directional light (after gridScale), towards the light. */
  ambient: Color3;
  directional: Color3;
  toLight: Vector3;
  lit: boolean;
  sampled: boolean;
  /** `lightRevision` when it was last sampled. */
  revision: number | null;
  /** Occlusion towards the light (`LitSprite.occlusion`), 1 = open, eased to its last answer. */
  shade: number;
  shadeTarget: number;
  /** Seconds since occlusion was last asked; negative = never. */
  shadeAge: number;
}

/** One frame of the sheet as a thin-instanced quad, with its planar shadow quad. */
interface Kind {
  mesh: Mesh;
  shadow: Mesh | null;
  count: number;
  matrices: Float32Array;
  colors: Float32Array;
  rims: Float32Array;
  rimDirs: Float32Array;
  shadowMatrices: Float32Array | null;
  shadowColors: Float32Array | null;
}

const UP = new Vector3(0, 1, 0);

/** Multiplies a fragment's alpha by its instance colour's alpha (Babylon takes only its rgb). */
class InstanceAlphaPlugin extends MaterialPluginBase {
  constructor(material: Material) {
    super(material, "InstanceAlpha", 320, { INSTANCE_ALPHA: false }, true, true);
  }
  override getClassName(): string {
    return "InstanceAlphaPlugin";
  }
  override isCompatible(language: ShaderLanguage): boolean {
    return language === ShaderLanguage.GLSL || language === ShaderLanguage.WGSL;
  }
  override prepareDefines(defines: MaterialDefines): void {
    defines.INSTANCE_ALPHA = true;
  }
  override getCustomCode(shaderType: string, language?: ShaderLanguage): Record<string, string> | null {
    if (shaderType !== "fragment") return null;
    const code =
      language === ShaderLanguage.WGSL
        ? "color = vec4f(color.rgb, color.a * fragmentInputs.vColor.a);"
        : "color.a *= vColor.a;";
    return {
      CUSTOM_FRAGMENT_BEFORE_FOG: `
#if defined(INSTANCE_ALPHA) && defined(INSTANCESCOLOR) && defined(INSTANCES)
${code}
#endif`,
    };
  }
}

export class LitSpriteBatch {
  /** Overall brightness, to match the sprites to the baked world. */
  exposure = 1;
  /** How much directional light reaches the back of a quad (0 = Lambert, 1 = flat). */
  wrap = 0.5;
  /** Dark outline (0 = off, 1 = black), rim light (0 = off) and its share with the light in front. */
  outline = 0;
  rim = 0;
  rimFront = 0.35;
  /** Pixel-art anti-aliasing (switches the sheet to bilinear sampling). */
  pixelAA = false;
  /** Planar shadow opacity in full sun; 0 hides them. */
  shadowOpacity: number;
  /** Directional light (summed RGB / 3) that counts as full sun for the shadows. */
  sunLevel: number;
  /** The direction sunlight travels (Babylon axes, pointing down), for planar shadows. */
  shadowDirection: Vector3 | null = null;
  /**
   * Null: the light grid is sampled all the time (a share of the sprites each
   * frame). A number: a revision of the light (the game changes it when the
   * light changes); each sprite is sampled once after each change, then no more.
   */
  lightRevision: number | null = null;

  private readonly sprites: Sprite[] = [];
  private readonly kinds: Kind[] = [];
  private readonly material: StandardMaterial;
  private readonly shadowMaterial: StandardMaterial | null;
  private readonly edges: SpriteEdgePlugin;
  private readonly gridScale: number;
  private readonly fallback: Color3;
  private readonly relightEvery: number;
  private readonly width: number;
  private readonly height: number;
  private frame = 0;
  private built = false;

  private readonly sample: BspLightVol = { ambient: [0, 0, 0], directional: [0, 0, 0], direction: [0, 0] };
  private readonly probe = new Vector3();
  private readonly fitted = { r: 1, g: 1, b: 1 };
  private readonly facing = new Vector3();
  private readonly right = new Vector3();
  private readonly rotation = new Quaternion();
  private readonly scaling = new Vector3();
  private readonly matrix = new Matrix();

  constructor(
    private readonly name: string,
    readonly sheet: LitSpriteSheet,
    private readonly scene: Scene,
    options: LitSpriteBatchOptions,
  ) {
    this.width = sheet.frameWidth * options.unitsPerPixel;
    this.height = sheet.frameHeight * options.unitsPerPixel;
    this.gridScale = options.gridScale ?? 1 / 255;
    this.fallback = options.fallback ?? new Color3(1, 1, 1);
    this.relightEvery = Math.max(1, Math.floor(options.relightEvery ?? 4));
    this.shadowOpacity = options.shadow?.opacity ?? 0;
    this.sunLevel = options.shadow?.sunLevel ?? 0.6;

    // As LitSprite's: lit only by its emissive white, times the instance colour
    const material = cutoutMaterial(`${name}-material`, sheet.texture, scene);
    this.material = material;
    this.edges = new SpriteEdgePlugin(material);

    if (options.shadow) {
      const shade = shadowMaterial(`${name}-shadow-material`, sheet.texture, scene);
      new InstanceAlphaPlugin(shade);
      this.shadowMaterial = shade;
    } else {
      this.shadowMaterial = null;
    }
  }

  /** Add a sprite; call `build` once all are added. Returns its index. */
  add(entry: LitSpriteBatchEntry): number {
    if (this.built) throw new Error("LitSpriteBatch: add before build");
    const { columns } = this.sheet;
    this.sprites.push({
      position: entry.position.clone(),
      flipped: !!entry.flipped,
      scale: entry.scale ?? 1,
      lean: 0,
      kind: entry.row * columns + entry.column,
      instance: 0,
      ambient: new Color3(),
      directional: new Color3(),
      toLight: new Vector3(0, 1, 0),
      lit: false,
      sampled: false,
      revision: null,
      shade: 1,
      shadeTarget: 1,
      shadeAge: -1,
    });
    return this.sprites.length - 1;
  }

  get count(): number {
    return this.sprites.length;
  }

  /** Feet position of sprite `index` (Babylon axes); read only. */
  positionOf(index: number): Vector3 {
    return this.sprites[index].position;
  }

  /** Lean sprite `index` about its feet (radians, in its own plane). */
  setLean(index: number, lean: number): void {
    this.sprites[index].lean = lean;
  }

  /** The quads, one per frame in use: hand them to a shadow map as casters. */
  get meshes(): Mesh[] {
    return this.kinds.map((kind) => kind.mesh);
  }

  /** Make the quads. */
  build(): void {
    if (this.built) return;
    this.built = true;
    const byKind = new Map<number, Sprite[]>();
    for (const sprite of this.sprites) {
      const list = byKind.get(sprite.kind);
      if (list) list.push(sprite);
      else byKind.set(sprite.kind, [sprite]);
    }
    for (const [cell, sprites] of byKind) {
      sprites.forEach((sprite, i) => {
        sprite.instance = i;
        sprite.kind = this.kinds.length;
      });
      const n = sprites.length;
      const column = cell % this.sheet.columns;
      const row = Math.floor(cell / this.sheet.columns);
      const mesh = this.quad(`${this.name}-${column}-${row}`, column, row, false);
      mesh.material = this.material;
      const kind: Kind = {
        mesh,
        shadow: null,
        count: n,
        matrices: new Float32Array(16 * n),
        colors: new Float32Array(4 * n),
        rims: new Float32Array(4 * n),
        rimDirs: new Float32Array(4 * n),
        shadowMatrices: null,
        shadowColors: null,
      };
      mesh.thinInstanceSetBuffer("matrix", kind.matrices, 16, false);
      mesh.thinInstanceSetBuffer("color", kind.colors, 4, false);
      mesh.thinInstanceSetBuffer(SPRITE_RIM_KIND, kind.rims, 4, false);
      mesh.thinInstanceSetBuffer(SPRITE_RIM_DIR_KIND, kind.rimDirs, 4, false);
      if (this.shadowMaterial) {
        const shadow = this.quad(`${this.name}-${column}-${row}-shadow`, column, row, true);
        shadow.material = this.shadowMaterial;
        kind.shadow = shadow;
        kind.shadowMatrices = new Float32Array(16 * n);
        kind.shadowColors = new Float32Array(4 * n);
        shadow.thinInstanceSetBuffer("matrix", kind.shadowMatrices, 16, false);
        shadow.thinInstanceSetBuffer("color", kind.shadowColors, 4, false);
        shadow.isVisible = false;
      }
      this.kinds.push(kind);
    }
  }

  /** A quad of one sheet frame: upright standing on its bottom edge (facing -Z), or flat for a shadow. */
  private quad(name: string, column: number, row: number, flat: boolean): Mesh {
    const { columns, rows } = this.sheet;
    const u0 = column / columns;
    const u1 = (column + 1) / columns;
    // Textures load with invertY, so v runs from the sheet's bottom row up
    const v0 = 1 - (row + 1) / rows;
    const v1 = 1 - row / rows;
    const half = this.width / 2;
    const mesh = new Mesh(name, this.scene);
    const data = new VertexData();
    data.positions = [-half, 0, 0, half, 0, 0, half, this.height, 0, -half, this.height, 0];
    data.normals = flat ? [0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0] : [0, 0, -1, 0, 0, -1, 0, 0, -1, 0, 0, -1];
    data.indices = [0, 2, 1, 0, 3, 2];
    data.uvs = [u0, v0, u1, v0, u1, v1, u0, v1];
    data.applyToMesh(mesh, false);
    mesh.isPickable = false;
    // Its instances spread over the map: always drawn, never culled as one box
    mesh.alwaysSelectAsActiveMesh = true;
    return mesh;
  }

  /** Re-light, turn and lean every sprite. Call once a frame. */
  update(camera: Camera): void {
    if (!this.built) this.build();
    const frame = this.frame++;
    const every = this.relightEvery;
    const e = this.edges.state;
    const { frameWidth, frameHeight, columns, rows } = this.sheet;
    e.texelU = 1 / (frameWidth * columns);
    e.texelV = 1 / (frameHeight * rows);
    e.outline = this.outline;
    e.pixelAA = this.pixelAA;
    e.rimR = e.rimG = e.rimB = 0;
    const mode = this.pixelAA ? Constants.TEXTURE_TRILINEAR_SAMPLINGMODE : Constants.TEXTURE_NEAREST_NEAREST_MIPLINEAR;
    if (this.sheet.texture.samplingMode !== mode) this.sheet.texture.updateSamplingMode(mode);
    const eye = camera.globalPosition;
    const sun = this.shadowDirection;
    const shadows = !!sun && sun.y < -0.05 && this.shadowOpacity > 0 && !!this.shadowMaterial;
    const dt = Math.min(0.1, this.scene.getEngine().getDeltaTime() / 1000);

    this.sprites.forEach((sprite, index) => {
      const kind = this.kinds[sprite.kind];
      const i = sprite.instance;
      const p = sprite.position;
      const yaw = Math.atan2(-(eye.x - p.x), -(eye.z - p.z));
      const due =
        !sprite.sampled ||
        (index % every === frame % every && (this.lightRevision === null || sprite.revision !== this.lightRevision));
      if (due) {
        this.resample(sprite, dt * every);
        sprite.revision = this.lightRevision;
      }
      // The quad faces the camera about the vertical axis
      this.facing.set(eye.x - p.x, 0, eye.z - p.z);
      const length = this.facing.length();
      if (length > 1e-4) this.facing.scaleInPlace(1 / length);
      let r = this.fallback.r;
      let g = this.fallback.g;
      let b = this.fallback.b;
      let rimR = 0;
      let rimG = 0;
      let rimB = 0;
      let dirU = 0;
      let dirV = 1;
      if (sprite.lit) {
        const toLight = sprite.toLight;
        const cos = Vector3.Dot(toLight, this.facing);
        const lambert = Math.max(0, cos * (1 - this.wrap) + this.wrap);
        // Light from above still lights an upright figure a little
        const top = Math.max(0, Vector3.Dot(toLight, UP)) * 0.35;
        const direct = Math.min(1, lambert + top) * sprite.shade;
        r = sprite.ambient.r + sprite.directional.r * direct;
        g = sprite.ambient.g + sprite.directional.g * direct;
        b = sprite.ambient.b + sprite.directional.b * direct;
        if (this.rim > 0) {
          // The quad's +x in the world (art u runs along it); mirrored with the sprite
          const sign = sprite.flipped ? -1 : 1;
          this.right.set(Math.cos(yaw) * sign, 0, -Math.sin(yaw) * sign);
          const u = Vector3.Dot(toLight, this.right);
          const v = toLight.y;
          const len = Math.hypot(u, v);
          if (len >= 1e-3) {
            dirU = u / len;
            dirV = v / len;
            // Strongest with the light behind the sprite, as seen from the camera
            const behind = Math.max(0, -Vector3.Dot(toLight, this.facing));
            const k = this.rim * (this.rimFront + (1 - this.rimFront) * behind) * this.exposure;
            rimR = sprite.directional.r * k;
            rimG = sprite.directional.g * k;
            rimB = sprite.directional.b * k;
          }
        }
      }
      // The material clamps a LitSprite's emissive light to 1 before the texture
      fitSpriteLight(r * this.exposure, g * this.exposure, b * this.exposure, this.fitted);
      kind.colors[i * 4] = this.fitted.r;
      kind.colors[i * 4 + 1] = this.fitted.g;
      kind.colors[i * 4 + 2] = this.fitted.b;
      kind.colors[i * 4 + 3] = 1;
      kind.rims[i * 4] = rimR;
      kind.rims[i * 4 + 1] = rimG;
      kind.rims[i * 4 + 2] = rimB;
      kind.rimDirs[i * 4] = dirU * e.texelU;
      kind.rimDirs[i * 4 + 1] = dirV * e.texelV;

      const s = sprite.scale;
      this.scaling.set(sprite.flipped ? -s : s, s, s);
      Quaternion.RotationYawPitchRollToRef(yaw, 0, sprite.lean, this.rotation);
      Matrix.ComposeToRef(this.scaling, this.rotation, p, this.matrix);
      this.matrix.copyToArray(kind.matrices, i * 16);

      if (kind.shadowMatrices && kind.shadowColors) {
        const light = sprite.lit ? (sprite.directional.r + sprite.directional.g + sprite.directional.b) / 3 : 1;
        const opacity = shadows ? this.shadowOpacity * Math.min(1, (light * sprite.shade) / this.sunLevel) : 0;
        if (sun && opacity > 0.01) this.shadowMatrix(sprite, sun, kind.shadowMatrices, i * 16);
        else kind.shadowMatrices.fill(0, i * 16, i * 16 + 16);
        kind.shadowColors[i * 4 + 3] = opacity;
      }
    });

    for (const kind of this.kinds) {
      kind.mesh.thinInstanceBufferUpdated("matrix");
      kind.mesh.thinInstanceBufferUpdated("color");
      kind.mesh.thinInstanceBufferUpdated(SPRITE_RIM_KIND);
      kind.mesh.thinInstanceBufferUpdated(SPRITE_RIM_DIR_KIND);
      if (kind.shadow) {
        kind.shadow.isVisible = shadows && kind.mesh.isVisible && kind.mesh.isEnabled();
        if (kind.shadow.isVisible) {
          kind.shadow.thinInstanceBufferUpdated("matrix");
          kind.shadow.thinInstanceBufferUpdated("color");
        }
      }
    }
  }

  /** Sample the light grid (and occlusion) at the sprite's middle. */
  private resample(sprite: Sprite, dt: number): void {
    const probe = this.probe.copyFrom(sprite.position);
    probe.y += this.height * sprite.scale * 0.5;
    const grid =
      LitSprite.gridSource?.(probe, this.sample) ?? BspManager.getInstance().getLightingInto(probe, this.sample);
    sprite.sampled = true;
    sprite.lit = !!grid;
    if (!grid) return;
    const s = this.gridScale;
    sprite.ambient.set(grid.ambient[0] * s, grid.ambient[1] * s, grid.ambient[2] * s);
    sprite.directional.set(grid.directional[0] * s, grid.directional[1] * s, grid.directional[2] * s);
    // Q3 direction bytes: longitude from +Z, then latitude around Z, in Q3 axes (Z up)
    const longitude = (grid.direction[0] / 256) * Math.PI * 2;
    const latitude = (grid.direction[1] / 256) * Math.PI * 2;
    const sinLongitude = Math.sin(longitude);
    // Q3 (x, y, z) to Babylon (x, z, y)
    sprite.toLight.set(Math.cos(latitude) * sinLongitude, Math.cos(longitude), Math.sin(latitude) * sinLongitude);
    // Occlusion asked every half second, as LitSprite asks it for a sprite standing still
    const occlusion = LitSprite.occlusion;
    if (!occlusion) {
      sprite.shade = sprite.shadeTarget = 1;
      return;
    }
    if (sprite.shadeAge < 0 || sprite.shadeAge > 0.5) {
      sprite.shadeTarget = Math.max(0, Math.min(1, occlusion(probe)));
      if (sprite.shadeAge < 0) sprite.shade = sprite.shadeTarget;
      sprite.shadeAge = Math.random() * 0.1;
    } else {
      sprite.shadeAge += dt;
    }
    // Eased as LitSprite eases it, over the frames since the last sample
    sprite.shade += (sprite.shadeTarget - sprite.shade) * Math.min(1, dt * 12);
  }

  /** The planar shadow: the frame quad laid on the ground along the sun, as `LitSprite` lays it. */
  private shadowMatrix(sprite: Sprite, sun: Vector3, out: Float32Array, offset: number): void {
    const s = sprite.scale;
    // Ground offset of the top per unit of local height, along the sun's horizontal travel
    const along = Math.min(4, 1 / -sun.y);
    const horizontal = Math.hypot(sun.x, sun.z) || 1;
    // Across the sun per unit of local width; mirrored with the sprite
    let cx = -sun.z / horizontal;
    let cz = sun.x / horizontal;
    if (sprite.flipped) {
      cx = -cx;
      cz = -cz;
    }
    const { x, y, z } = sprite.position;
    // Local x runs across, local y (height) along the sun, local z lifts off the ground
    Matrix.FromValuesToRef(
      cx * s,
      0,
      cz * s,
      0,
      sun.x * along * s,
      0,
      sun.z * along * s,
      0,
      0,
      1,
      0,
      0,
      x,
      y + 0.5,
      z,
      1,
      this.matrix,
    );
    this.matrix.copyToArray(out, offset);
  }

  dispose(): void {
    for (const kind of this.kinds) {
      kind.mesh.dispose();
      kind.shadow?.dispose();
    }
    this.kinds.length = 0;
    this.sprites.length = 0;
    this.material.dispose();
    this.shadowMaterial?.dispose();
  }
}
