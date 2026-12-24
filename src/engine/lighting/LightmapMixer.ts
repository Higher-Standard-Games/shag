/**
 * Mixed lightmaps: a map's light baked once per light source (sky, lamps, the
 * sun at several hours, the moon) and mixed live on the GPU, so the baked
 * light can follow a clock (see the game modules guide in the manual).
 *
 * The sets come from a sidecar written next to the BSP by the block map
 * compiler (`src/cli/blockmap/DayCycle.ts`). They share the BSP's lightmap pages, so every
 * set of page `p` lines up with the page a surface already samples. The pages
 * are split into runs that fit `MAX_ARRAY_LAYERS` with every set: one texture
 * array per run, set `s` of the run's page `q` at layer `s * runPages + q`,
 * built with SHAG's `createBspLightmapArray` so the byte encoding matches.
 * WebGPU devices allow 256 layers unless asked for more, so one array of
 * every set of a big map (143 pages times 8 sets) would fail to create.
 *
 * A material plugin on each Q3 lightmapped world material replaces the
 * lightmap sample, before Babylon scales it by the lightmap level and
 * multiplies the surface with it, by up to four sets each times a tint:
 * `light = Σ tint_i * set_i`. Tints are the mix: a colour and strength per
 * set, set every frame from game code (`DayCycle.ts` gives them for an hour).
 *
 * Qfusion (FBSP) maps draw their lightmaps from one texture array through
 * SHAG's `BspBakedLightingPlugin` (layered surfaces). There a second plugin,
 * `LayeredLightmapMixPlugin`, runs after it and swaps its baked light for
 * the mix, reading one array of every set of every page.
 *
 * Off unless a game builds one for a map that has a sidecar: without it the
 * world keeps its single bake.
 */

import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine";
import type { Material } from "@babylonjs/core/Materials/material";
import type { MaterialDefines } from "@babylonjs/core/Materials/materialDefines";
import { MaterialPluginBase } from "@babylonjs/core/Materials/materialPluginBase";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage";
import { ShaderMaterial } from "@babylonjs/core/Materials/shaderMaterial";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture";
import type { RawTexture2DArray } from "@babylonjs/core/Materials/Textures/rawTexture2DArray";
import type { UniformBuffer } from "@babylonjs/core/Materials/uniformBuffer";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import type { SubMesh } from "@babylonjs/core/Meshes/subMesh";
import type { Scene } from "@babylonjs/core/scene";
import { type BspBakedLightingPlugin, configureBspBakedLighting } from "../loader/bsp/BspBakedLightingPlugin";
import type { BspLightingProfile } from "../loader/bsp/BspLightingProfile";
import type { BspFile, BspLightVol } from "../loader/bsp/BspLoader";
import { surfaceArraySample } from "../loader/bsp/BspSurfaceArrayPlugin";
import { sampleLightGridInto } from "../loader/bsp/LightGridSampling";
import { createLightmapAtlasArray, type LightmapAtlasLayout } from "../loader/bsp/LightmapAtlas";
import { createBspLightmapArray } from "../loader/bsp/mesh/lightmaps";
import { glowOverlayTextures } from "../loader/shader/GlowOverlayShaderMaterial";

export type LightmapSetKind = "sky" | "lamps" | "sun" | "moon";

export interface LightmapSetInfo {
  name: string;
  kind: LightmapSetKind;
  /** Hour the set was baked for (sun sets). */
  hour: number;
  /** Direction towards the sun or moon it was baked with, Q3 axes. */
  toSun: [number, number, number];
}

/** A parsed sidecar. */
export interface LightmapSets {
  pageSize: number;
  pageCount: number;
  /** Moon strength the map asks for, 1 = the sun's. */
  moon: number;
  /** Light grid: first point, spacing and counts, Q3 axes. */
  grid: { origin: [number, number, number]; size: [number, number, number]; count: [number, number, number] };
  sets: LightmapSetInfo[];
  /** Per set, its pages as RGB bytes. */
  pages: Uint8Array[][];
  /** The pages hold light in even steps (a full byte is the IBSP lightmap level, 3), not on the IBSP byte curve. */
  even?: boolean;
  /**
   * Deluxe bakes: per set, the direction page of each page (RGB, the light's
   * direction as `d * 0.5 + 0.5`, Q3 axes; the set's light is over N·L).
   */
  directions?: Uint8Array[][];
  /** Per set, its light grid (8 bytes a point, as the BSP lump). */
  grids: Uint8Array[];
}

/** Read the compiler's sidecar ("DCYC"); null when the bytes are not one. */
export function parseLightmapSets(buffer: ArrayBuffer): LightmapSets | null {
  const bytes = new Uint8Array(buffer);
  if (bytes.length < 8 || new TextDecoder().decode(bytes.subarray(0, 4)) !== "DCYC") return null;
  const headerLength = new DataView(buffer).getUint32(4, true);
  const header = JSON.parse(new TextDecoder().decode(bytes.subarray(8, 8 + headerLength)));
  if (header.version !== 1) return null;
  const start = Math.ceil((8 + headerLength) / 4) * 4;
  const pageBytes = header.pageSize * header.pageSize * 3;
  const slice = ([offset, length]: [number, number]) => bytes.subarray(start + offset, start + offset + length);
  return {
    pageSize: header.pageSize,
    pageCount: header.pageCount,
    moon: header.moon,
    ...(header.even ? { even: true } : {}),
    grid: header.grid,
    sets: header.sets.map((set: LightmapSetInfo) => ({
      name: set.name,
      kind: set.kind,
      hour: set.hour,
      toSun: set.toSun,
    })),
    pages: header.sets.map((set: { lightmaps: [number, number] }) => {
      const all = slice(set.lightmaps);
      return Array.from({ length: header.pageCount }, (_, p) => all.subarray(p * pageBytes, (p + 1) * pageBytes));
    }),
    grids: header.sets.map((set: { grid: [number, number] }) => slice(set.grid)),
    ...(header.sets.length && header.sets.every((set: { directions?: unknown }) => set.directions)
      ? {
          directions: header.sets.map((set: { directions: [number, number] }) => {
            const all = slice(set.directions);
            return Array.from({ length: header.pageCount }, (_, p) => all.subarray(p * pageBytes, (p + 1) * pageBytes));
          }),
        }
      : {}),
  };
}

/** One slot of the mix: a set and its tint (linear RGB, 0 = off). */
export interface LightmapMixSlot {
  set: number;
  tint: [number, number, number];
}

/** Slots the shader mixes; unused slots get a zero tint. */
export const MIX_SLOTS = 4;

/**
 * Layers one texture array may have: the least WebGL2 and WebGPU both
 * guarantee (WebGPU's default `maxTextureArrayLayers`).
 */
export const MAX_ARRAY_LAYERS = 256;

/** One texture array: every set of a run of pages. */
interface MixArray {
  texture: RawTexture2DArray;
  /** First page in it. */
  first: number;
  /** Pages in it, the layer stride between sets. */
  pages: number;
}

/** What every plugin of one mixer reads at draw time. */
interface MixState {
  /** Set of each slot. */
  sets: Float32Array;
  /** Slot tints, xyz per slot. */
  tints: Float32Array;
}

export class LightmapMixPlugin extends MaterialPluginBase {
  static readonly NAME = "LightmapMix";

  constructor(
    material: Material,
    private readonly state: MixState,
    private readonly array: MixArray,
    private readonly page: number,
  ) {
    // Its code replaces Babylon's own lightmap line, so priority only orders it among regex plugins
    super(material, LightmapMixPlugin.NAME, 150, { LIGHTMAP_MIX: false }, true, false);
    this.registerForExtraEvents = true;
    this._enable(true);
  }

  private on = true;

  /** Switch the mix in or out of the shader (recompiles the material). */
  setEnabled(enabled: boolean): void {
    if (enabled === this.on) return;
    this.on = enabled;
    this._enable(enabled);
    const material = this._material;
    const frozen = material.isFrozen;
    if (frozen) material.unfreeze();
    this.markAllDefinesAsDirty();
    if (frozen) material.getScene().onAfterRenderObservable.addOnce(() => material.freeze());
  }

  override getClassName(): string {
    return "LightmapMixPlugin";
  }

  /** The material it mixes on. */
  get material(): Material {
    return this._material;
  }

  override isCompatible(language: ShaderLanguage): boolean {
    return language === ShaderLanguage.GLSL || language === ShaderLanguage.WGSL;
  }

  override prepareDefines(defines: MaterialDefines): void {
    defines.LIGHTMAP_MIX = this.on;
  }

  override getSamplers(samplers: string[]): void {
    samplers.push("mixedLightmapSampler");
  }

  override getActiveTextures(textures: BaseTexture[]): void {
    textures.push(this.array.texture);
  }

  override getUniforms(language?: ShaderLanguage) {
    return {
      ubo: [
        { name: "lightmapMixLayers", size: 4, type: "vec4" },
        { name: "lightmapMixTint0", size: 4, type: "vec4" },
        { name: "lightmapMixTint1", size: 4, type: "vec4" },
        { name: "lightmapMixTint2", size: 4, type: "vec4" },
        { name: "lightmapMixTint3", size: 4, type: "vec4" },
      ],
      fragment:
        language === ShaderLanguage.WGSL
          ? ""
          : "uniform vec4 lightmapMixLayers;\nuniform vec4 lightmapMixTint0;\nuniform vec4 lightmapMixTint1;\nuniform vec4 lightmapMixTint2;\nuniform vec4 lightmapMixTint3;\n",
    };
  }

  override hardBindForSubMesh(buffer: UniformBuffer, _scene: Scene, _engine: AbstractEngine, _subMesh: SubMesh): void {
    const { sets, tints } = this.state;
    const { texture, first, pages } = this.array;
    const p = this.page - first;
    buffer.updateFloat4(
      "lightmapMixLayers",
      sets[0] * pages + p,
      sets[1] * pages + p,
      sets[2] * pages + p,
      sets[3] * pages + p,
    );
    for (let i = 0; i < MIX_SLOTS; i++)
      buffer.updateFloat4(`lightmapMixTint${i}`, tints[i * 3], tints[i * 3 + 1], tints[i * 3 + 2], 0);
    buffer.setTexture("mixedLightmapSampler", texture);
  }

  override getCustomCode(shaderType: string, language?: ShaderLanguage): Record<string, string> | null {
    if (shaderType !== "fragment") return null;
    if (language === ShaderLanguage.WGSL) {
      const sample = (i: number, c: string) =>
        `textureSampleLevel(mixedLightmapSampler, mixedLightmapSamplerSampler, mixUV, i32(uniforms.lightmapMixLayers.${c}), 0.0).rgb * uniforms.lightmapMixTint${i}.rgb`;
      return {
        CUSTOM_FRAGMENT_DEFINITIONS:
          "var mixedLightmapSampler: texture_2d_array<f32>;\nvar mixedLightmapSamplerSampler: sampler;",
        // Babylon's own line that scales the lightmap by its level: mix first, then let it scale
        "!lightmapColor=vec4f\\(lightmapColor\\.rgb\\*uniforms\\.vLightmapInfos\\.y,lightmapColor\\.a\\);": `
#ifdef LIGHTMAP_MIX
{
let mixUV = fragmentInputs.vLightmapUV + uvOffset;
lightmapColor = vec4f(${sample(0, "x")} + ${sample(1, "y")} + ${sample(2, "z")} + ${sample(3, "w")}, lightmapColor.a);
}
#endif
$0`,
      };
    }
    const sample = (i: number, c: string) =>
      `texture(mixedLightmapSampler, vec3(mixUV, lightmapMixLayers.${c})).rgb * lightmapMixTint${i}.rgb`;
    return {
      CUSTOM_FRAGMENT_DEFINITIONS: "uniform highp sampler2DArray mixedLightmapSampler;",
      "!lightmapColor\\.rgb\\*=vLightmapInfos\\.y;": `
#ifdef LIGHTMAP_MIX
{
vec2 mixUV = vLightmapUV + uvOffset;
lightmapColor.rgb = ${sample(0, "x")} + ${sample(1, "y")} + ${sample(2, "z")} + ${sample(3, "w")};
}
#endif
$0`,
    };
  }
}

/** SHAG's plugin that lights FBSP (layered) surfaces from their lightmaps. */
const BSP_BAKED_PLUGIN = "BspBakedLighting";

/** One array of every set of every page: set `s` of page `p` at layer `s * pageCount + p`. */
interface LayeredMixArray {
  texture: RawTexture2DArray;
  /** Deluxe bakes: the sets' direction pages, laid out alike (Babylon axes). */
  directions: RawTexture2DArray | null;
  pageCount: number;
}

/**
 * The mix on a layered (FBSP) surface. SHAG's `BspBakedLightingPlugin`
 * samples the surface's page as `bspLight` (in the page's layer, from the
 * lightmap UV) and writes `base * (bspLight + ...)` to the colour; this runs
 * right after it (a higher priority puts its code later at the same point)
 * and swaps that light for the mix: `colour += base * (mix - bspLight)`.
 * The sets keep the IBSP byte encoding (or its range in even steps), so the mix is scaled by 3 (SHAG's
 * IBSP lightmap level) times SHAG's lightmap scale (`r_lightmap`, inside
 * `bspLighting.x` with the map's gain, which this divides out). Standard
 * materials only.
 */
export class LayeredLightmapMixPlugin extends MaterialPluginBase {
  static readonly NAME = "LayeredLightmapMix";

  constructor(
    material: StandardMaterial,
    private readonly state: MixState,
    private readonly array: LayeredMixArray,
    /** The map's FBSP gain (`bspLightingProfile(bsp).gain`). */
    private readonly gain: number,
  ) {
    super(
      material,
      LayeredLightmapMixPlugin.NAME,
      250,
      { LIGHTMAP_MIX_LAYERED: false, LIGHTMAP_MIX_DELUXE: false },
      true,
      false,
    );
    this.registerForExtraEvents = true;
    this._enable(true);
  }

  private on = true;

  /** Switch the mix in or out of the shader (recompiles the material). */
  setEnabled(enabled: boolean): void {
    if (enabled === this.on) return;
    this.on = enabled;
    this._enable(enabled);
    const material = this._material;
    const frozen = material.isFrozen;
    if (frozen) material.unfreeze();
    this.markAllDefinesAsDirty();
    if (frozen) material.getScene().onAfterRenderObservable.addOnce(() => material.freeze());
  }

  override getClassName(): string {
    return "LayeredLightmapMixPlugin";
  }

  get material(): Material {
    return this._material;
  }

  override isCompatible(language: ShaderLanguage): boolean {
    return language === ShaderLanguage.GLSL || language === ShaderLanguage.WGSL;
  }

  override prepareDefines(defines: MaterialDefines): void {
    defines.LIGHTMAP_MIX_LAYERED = this.on;
    // Babylon can ask before the fields are set
    defines.LIGHTMAP_MIX_DELUXE = this.on && !!this.array?.directions;
  }

  override getSamplers(samplers: string[]): void {
    samplers.push("layeredMixSampler", "layeredMixDirections");
  }

  override getActiveTextures(textures: BaseTexture[]): void {
    textures.push(this.array.texture);
    if (this.array.directions) textures.push(this.array.directions);
  }

  override getUniforms(language?: ShaderLanguage) {
    return {
      ubo: [
        { name: "layeredMixLayers", size: 4, type: "vec4" },
        { name: "layeredMixTint0", size: 4, type: "vec4" },
        { name: "layeredMixTint1", size: 4, type: "vec4" },
        { name: "layeredMixTint2", size: 4, type: "vec4" },
        { name: "layeredMixTint3", size: 4, type: "vec4" },
      ],
      fragment:
        language === ShaderLanguage.WGSL
          ? ""
          : "uniform vec4 layeredMixLayers;\nuniform vec4 layeredMixTint0;\nuniform vec4 layeredMixTint1;\nuniform vec4 layeredMixTint2;\nuniform vec4 layeredMixTint3;\n",
    };
  }

  override hardBindForSubMesh(buffer: UniformBuffer, _scene: Scene, _engine: AbstractEngine, _subMesh: SubMesh): void {
    const { sets, tints } = this.state;
    const n = this.array.pageCount;
    buffer.updateFloat4("layeredMixLayers", sets[0] * n, sets[1] * n, sets[2] * n, sets[3] * n);
    // 3 over the gain: bspLighting.x is gain * r_lightmap
    const level = LIGHTMAP_LEVEL_IBSP / this.gain;
    for (let i = 0; i < MIX_SLOTS; i++)
      buffer.updateFloat4(
        `layeredMixTint${i}`,
        tints[i * 3] * level,
        tints[i * 3 + 1] * level,
        tints[i * 3 + 2] * level,
        0,
      );
    buffer.setTexture("layeredMixSampler", this.array.texture);
    if (this.array.directions) buffer.setTexture("layeredMixDirections", this.array.directions);
  }

  override getCustomCode(shaderType: string, language?: ShaderLanguage): Record<string, string> | null {
    if (shaderType !== "fragment") return null;
    const guard =
      "#if defined(BSP_BAKED) && defined(LIGHTMAP) && defined(BSP_LAYERED) && defined(LIGHTMAP_MIX_LAYERED)";
    const wgsl = language === ShaderLanguage.WGSL;
    const u = wgsl ? "uniforms." : "";
    const layerSample = (sampler: string, c: string) =>
      wgsl
        ? `textureSampleLevel(${sampler}, ${sampler}Sampler, bspLayerUV, i32(${u}layeredMixLayers.${c} + bspLayer), 0.0)`
        : `texture(${sampler}, vec3(bspLayerUV, ${u}layeredMixLayers.${c} + bspLayer))`;
    // A deluxe set lights by N·L with its own direction (so normal maps show), as SHAG's plugin does
    const term = (i: number, c: string, deluxe: boolean) => {
      const light = `${layerSample("layeredMixSampler", c)}.rgb * ${u}layeredMixTint${i}.rgb`;
      if (!deluxe) return light;
      const dir = `(${layerSample("layeredMixDirections", c)}.rgb - ${wgsl ? "vec3f" : "vec3"}(0.5))`;
      const world = `normalize((${u}bspWorld * ${wgsl ? "vec4f" : "vec4"}(${dir}, 0.0)).xyz)`;
      return `${light} * max(dot(normalW, ${world}), 0.0)`;
    };
    const sum = (deluxe: boolean) =>
      `(${term(0, "x", deluxe)} + ${term(1, "y", deluxe)} + ${term(2, "z", deluxe)} + ${term(3, "w", deluxe)})`;
    const body = (deluxe: boolean) =>
      wgsl
        ? `let mixLight = ${sum(deluxe)} * uniforms.bspLighting.x;
color = vec4f(color.rgb + (baseColor.rgb * diffuseColor) * (mixLight - bspLight), color.a);`
        : `vec3 mixLight = ${sum(deluxe)} * bspLighting.x;
color.rgb += (baseColor.rgb * diffuseColor) * (mixLight - bspLight);`;
    return {
      CUSTOM_FRAGMENT_DEFINITIONS: wgsl
        ? "var layeredMixSampler: texture_2d_array<f32>;\nvar layeredMixSamplerSampler: sampler;\n#ifdef LIGHTMAP_MIX_DELUXE\nvar layeredMixDirections: texture_2d_array<f32>;\nvar layeredMixDirectionsSampler: sampler;\n#endif"
        : "uniform highp sampler2DArray layeredMixSampler;\n#ifdef LIGHTMAP_MIX_DELUXE\nuniform highp sampler2DArray layeredMixDirections;\n#endif",
      CUSTOM_FRAGMENT_BEFORE_FOG: `
${guard}
{
#ifdef LIGHTMAP_MIX_DELUXE
${body(true)}
#else
${body(false)}
#endif
}
#endif`,
    };
  }
}

/** SHAG's lightmap level for IBSP pages (`LIGHTMAP_INTENSITY_IBSP`), the sets' encoding. */
const LIGHTMAP_LEVEL_IBSP = 3;

/**
 * A glow layer added after the lightmap: Babylon adds a standard material's
 * emissive texture before the lightmap multiplies the surface, which would
 * put a lit window out at night. This adds the glow texture (sampled like
 * the diffuse texture, times its level) to the final colour instead, as the
 * Q3 glow stage does (`blendFunc GL_ONE GL_ONE` over base x lightmap).
 *
 * With `layers` (a texture array of several surfaces' glow images), a merged
 * surface (`mergeGlowSurfaces`) reads its glow from the layer its vertices
 * name for `BspSurfaceArrayPlugin`; `glow` then only gives the level.
 */
export class GlowAddPlugin extends MaterialPluginBase {
  static readonly NAME = "GlowAdd";

  constructor(
    material: Material,
    readonly glow: BaseTexture,
    private readonly layers: BaseTexture | null = null,
    /**
     * Add the glow after SHAG's baked-lighting plugin (layered FBSP
     * surfaces), which writes the whole colour and would drop a glow added
     * before it.
     */
    afterBakedLighting = false,
  ) {
    super(
      material,
      GlowAddPlugin.NAME,
      afterBakedLighting ? 260 : 160,
      { GLOW_ADD: false, GLOW_ADD_ARRAY: false },
      true,
      false,
    );
    this.registerForExtraEvents = true;
    this._enable(true);
  }

  override getClassName(): string {
    return "GlowAddPlugin";
  }

  override isCompatible(language: ShaderLanguage): boolean {
    return language === ShaderLanguage.GLSL || language === ShaderLanguage.WGSL;
  }

  override prepareDefines(defines: MaterialDefines): void {
    defines.GLOW_ADD = true;
    // Babylon can ask before the fields are set
    defines.GLOW_ADD_ARRAY = !!this.layers;
  }

  override getSamplers(samplers: string[]): void {
    samplers.push("glowAddSampler", "glowAddArray");
  }

  override getActiveTextures(textures: BaseTexture[]): void {
    textures.push(this.layers ?? this.glow);
  }

  override getUniforms(language?: ShaderLanguage) {
    return {
      ubo: [{ name: "glowAddLevel", size: 1, type: "float" }],
      fragment: language === ShaderLanguage.WGSL ? "" : "uniform float glowAddLevel;\n",
    };
  }

  override hardBindForSubMesh(buffer: UniformBuffer): void {
    buffer.updateFloat("glowAddLevel", this.glow.level);
    if (this.layers) buffer.setTexture("glowAddArray", this.layers);
    else buffer.setTexture("glowAddSampler", this.glow);
  }

  override getCustomCode(shaderType: string, language?: ShaderLanguage): Record<string, string> | null {
    if (shaderType !== "fragment") return null;
    if (language === ShaderLanguage.WGSL) {
      return {
        CUSTOM_FRAGMENT_DEFINITIONS: `#ifdef GLOW_ADD_ARRAY
var glowAddArray: texture_2d_array<f32>;
var glowAddArraySampler: sampler;
#else
var glowAddSampler: texture_2d<f32>;
var glowAddSamplerSampler: sampler;
#endif`,
        CUSTOM_FRAGMENT_BEFORE_FOG: `
#if defined(GLOW_ADD) && defined(DIFFUSE)
#if defined(GLOW_ADD_ARRAY) && defined(BSP_SURFACE_ARRAY)
color = vec4f(color.rgb + ${surfaceArraySample("glowAddArray", "fragmentInputs.vDiffuseUV + uvOffset", true)}.rgb * uniforms.glowAddLevel, color.a);
#elif !defined(GLOW_ADD_ARRAY)
color = vec4f(color.rgb + textureSample(glowAddSampler, glowAddSamplerSampler, fragmentInputs.vDiffuseUV + uvOffset).rgb * uniforms.glowAddLevel, color.a);
#endif
#endif`,
      };
    }
    return {
      CUSTOM_FRAGMENT_DEFINITIONS: `#ifdef GLOW_ADD_ARRAY
uniform highp sampler2DArray glowAddArray;
#else
uniform sampler2D glowAddSampler;
#endif`,
      CUSTOM_FRAGMENT_BEFORE_FOG: `
#if defined(GLOW_ADD) && defined(DIFFUSE)
#if defined(GLOW_ADD_ARRAY) && defined(BSP_SURFACE_ARRAY)
color.rgb += ${surfaceArraySample("glowAddArray", "vDiffuseUV + uvOffset", false)}.rgb * glowAddLevel;
#elif !defined(GLOW_ADD_ARRAY)
color.rgb += texture(glowAddSampler, vDiffuseUV + uvOffset).rgb * glowAddLevel;
#endif
#endif`,
    };
  }
}

/**
 * The live mix for one map: texture arrays of every set and a plugin on
 * each Q3 lightmapped world material. Set the mix with `setMix`; `dispose`
 * takes the plugins off, back to the single bake.
 */
export class LightmapMixer {
  private readonly state: MixState;
  private readonly arrays: MixArray[] = [];
  private readonly plugins: (LightmapMixPlugin | LayeredLightmapMixPlugin)[] = [];
  /** Every set of every page, for layered (FBSP) surfaces; made when one is attached. */
  private layered: LayeredMixArray | null = null;
  /** Per set, a BSP stand-in carrying that set's light grid, for SHAG's grid sampler. */
  private grids: BspFile[] = [];
  private readonly slots: LightmapMixSlot[] = [];
  private readonly setSample: BspLightVol = { ambient: [0, 0, 0], directional: [0, 0, 0], direction: [0, 0] };

  /** Whether the sets are packed as the map's lightmap atlas (see `LightmapAtlas.ts`). */
  private readonly atlas: boolean;

  /**
   * `atlas`: the layout the map's surfaces were moved to (`atlasBspLightmaps`).
   * Each set is then packed the same way, one layer per set, and the mix goes
   * only on atlas surfaces; without it, only on surfaces still on their pages.
   */
  constructor(
    private readonly scene: Scene,
    readonly sets: LightmapSets,
    options: { atlas?: LightmapAtlasLayout | null } = {},
  ) {
    const atlas = options.atlas;
    this.atlas =
      !!atlas &&
      atlas.pageSize === sets.pageSize &&
      atlas.pages === sets.pageCount &&
      sets.pages.length <= MAX_ARRAY_LAYERS;
    if (atlas && this.atlas) {
      // Layer s is set s; every surface reads "page 0" of a one-page run
      const texture = createLightmapAtlasArray(sets.pages, atlas, scene, "mixedLightmapAtlas", !!sets.even);
      this.arrays.push({ texture, first: 0, pages: 1 });
    }
    this.state = { sets: new Float32Array(MIX_SLOTS), tints: new Float32Array(MIX_SLOTS * 3) };
  }

  /**
   * Put the mix on the world's Q3 lightmapped materials: those on meshes
   * with a `lightmapIndex` and a `lightmapTexture`, not layered. A material
   * whose meshes use more than one page is left alone. Returns how many
   * materials took it. `only` limits it to some meshes (for example one
   * map's, when several maps are drawn side by side, each with its own bakes).
   */
  attach(only?: (mesh: AbstractMesh) => boolean): number {
    const meshes = only ? this.scene.meshes.filter(only) : this.scene.meshes;
    this.convertGlowOverlays(meshes);
    const pageOf = new Map<Material, number>();
    for (const mesh of meshes) {
      const material = mesh.material;
      const page = mesh.metadata?.lightmapIndex ?? -1;
      if (!material || page < 0 || mesh.metadata?.lightmapLayered) continue;
      if (!!mesh.metadata?.lightmapAtlas !== this.atlas) continue;
      if (!(material as Material & { lightmapTexture?: unknown }).lightmapTexture) continue;
      const known = pageOf.get(material);
      pageOf.set(material, known === undefined || known === page ? page : -1);
    }
    this.attachLayered(meshes);
    // The page runs, made the first time a surface on its own page takes the mix
    if (!this.atlas && !this.arrays.length && [...pageOf.values()].some((page) => page >= 0)) this.buildRuns();
    for (const [material, page] of pageOf) {
      if (page < 0 || page >= this.sets.pageCount) continue;
      if (material.pluginManager?.getPlugin(LightmapMixPlugin.NAME)) continue;
      const frozen = material.isFrozen;
      if (frozen) material.unfreeze();
      const array = this.arrays.find((a) => page >= a.first && page < a.first + a.pages);
      if (!array) continue;
      this.plugins.push(new LightmapMixPlugin(material, this.state, array, page));
      material.markDirty(true);
      if (frozen) this.scene.onAfterRenderObservable.addOnce(() => material.freeze());
    }
    return this.plugins.length;
  }

  /** Every set of runs of pages, each run one texture array that fits `MAX_ARRAY_LAYERS`. */
  private buildRuns(): void {
    const sets = this.sets;
    const setCount = Math.max(1, sets.pages.length);
    const run = Math.max(1, Math.floor(MAX_ARRAY_LAYERS / setCount));
    for (let first = 0; first < sets.pageCount; first += run) {
      const pages = Math.min(run, sets.pageCount - first);
      const layers = sets.pages.flatMap((set) => set.slice(first, first + pages));
      const name = `mixedLightmaps_${this.arrays.length}`;
      const texture = createBspLightmapArray(layers, sets.pageSize, this.scene, name, !!sets.even);
      this.arrays.push({ texture, first, pages });
    }
  }

  get count(): number {
    return this.plugins.length;
  }

  /**
   * The mix on layered (FBSP) surfaces: standard materials SHAG lights with
   * its baked-lighting plugin. Needs every set of every page in one array
   * (`MAX_ARRAY_LAYERS`); a map with more keeps its single bake there.
   */
  private attachLayered(meshes: readonly AbstractMesh[]): void {
    const materials = new Set<StandardMaterial>();
    for (const mesh of meshes) {
      const material = mesh.material;
      if (!mesh.metadata?.lightmapLayered || !(material instanceof StandardMaterial)) continue;
      if (material.pluginManager?.getPlugin(LayeredLightmapMixPlugin.NAME)) continue;
      if (material.pluginManager?.getPlugin(BSP_BAKED_PLUGIN)) materials.add(material);
    }
    if (!materials.size) return;
    const layers = this.sets.pages.length * this.sets.pageCount;
    if (layers > MAX_ARRAY_LAYERS) {
      console.warn(`[LightmapMixer] ${layers} layers for FBSP surfaces, over ${MAX_ARRAY_LAYERS}: single bake kept`);
      return;
    }
    const directions = this.sets.directions;
    this.layered ??= {
      texture: createBspLightmapArray(
        this.sets.pages.flat(),
        this.sets.pageSize,
        this.scene,
        "mixedLightmapLayers",
        !!this.sets.even,
      ),
      // As SHAG builds its own direction pages: raw bytes, turned to Babylon axes
      directions: directions
        ? createBspLightmapArray(directions.flat(), this.sets.pageSize, this.scene, "mixedDirectionLayers", true, true)
        : null,
      pageCount: this.sets.pageCount,
    };
    for (const material of materials) {
      const baked = material.pluginManager?.getPlugin(BSP_BAKED_PLUGIN) as { profile?: { gain: number } } | null;
      const frozen = material.isFrozen;
      if (frozen) material.unfreeze();
      this.plugins.push(new LayeredLightmapMixPlugin(material, this.state, this.layered, baked?.profile?.gain ?? 2));
      material.markDirty(true);
      if (frozen) this.scene.onAfterRenderObservable.addOnce(() => material.freeze());
    }
  }

  /** Standard materials made for glow surfaces (see `convertGlowOverlays`). */
  private readonly glowMaterials: StandardMaterial[] = [];

  /**
   * Glow surfaces (base x lightmap + an additive glow layer, SHAG's glow
   * overlay ShaderMaterial) take no material plugin, so they would keep the
   * single bake: a lit window's whole wall lit by the afternoon sun at
   * night. Give each a standard material instead, set up like a world
   * material on the same lightmap page and sharing its page, with the glow added after the
   * lightmap (GlowAddPlugin), so the mix reaches it like any other surface.
   */
  private convertGlowOverlays(meshes: readonly AbstractMesh[]): void {
    this.convertLayeredGlowOverlays(meshes);
    const donors = new Map<number, StandardMaterial>();
    for (const mesh of meshes) {
      const page = mesh.metadata?.lightmapIndex ?? -1;
      const material = mesh.material;
      if (page < 0 || donors.has(page) || mesh.metadata?.lightmapLayered || mesh.metadata?.isGlowOverlay) continue;
      if (!!mesh.metadata?.lightmapAtlas !== this.atlas) continue;
      if (material instanceof StandardMaterial && material.lightmapTexture && material.useLightmapAsShadowmap)
        donors.set(page, material);
    }
    const anyDonor = donors.values().next().value as StandardMaterial | undefined;
    const made = new Map<string, StandardMaterial>();
    for (const mesh of meshes) {
      const material = mesh.material;
      const page = mesh.metadata?.lightmapIndex ?? -1;
      if (!mesh.metadata?.isGlowOverlay || !(material instanceof ShaderMaterial) || page < 0) continue;
      if (mesh.metadata?.lightmapLayered || !!mesh.metadata?.lightmapAtlas !== this.atlas) continue;
      const textures = glowOverlayTextures(material);
      const base = textures.base;
      const glow = textures.glow;
      // The page's own lightmap: from a world material on the page, else the glow surface's own
      // (on a page whose other surfaces all went into surface arrays there is no donor; left as
      // it was, the surface kept the single bake and glowed with the afternoon sun at dusk)
      const donor = donors.get(page) ?? anyDonor;
      const lightmap = donors.get(page)?.lightmapTexture ?? textures.lightmap;
      if (!donor || !base || !glow || !lightmap) continue;
      if (!donors.has(page) && donor.lightmapTexture) {
        // The glow surface's own page texture is sampled by its shader with its own uniforms:
        // set it up as SHAG sets up a world material's (second UV set, the same level)
        lightmap.coordinatesIndex = 1;
        lightmap.level = donor.lightmapTexture.level;
      }
      const key = `${material.name}@${page}`;
      let standard = made.get(key);
      if (!standard) {
        // A fresh material, set up as SHAG sets up a lightmapped world surface (a clone would
        // carry the donor's surface-array plugin, which a single surface must not have)
        standard = new StandardMaterial(`${material.name}_mixed_${page}`, this.scene);
        standard.diffuseTexture = base;
        // The glow goes on after the lightmap (an emissive texture would be darkened by it)
        new GlowAddPlugin(standard, glow);
        standard.lightmapTexture = lightmap;
        standard.useLightmapAsShadowmap = true;
        standard.diffuseColor.set(1, 1, 1);
        standard.specularColor.copyFrom(donor.specularColor);
        standard.maxSimultaneousLights = donor.maxSimultaneousLights;
        standard.backFaceCulling = material.backFaceCulling;
        made.set(key, standard);
        this.glowMaterials.push(standard);
      }
      mesh.material = standard;
      // The glow overlay it replaced goes when nothing draws with it any more
      if (material.getBindedMeshes().length === 0) material.dispose(false, false);
    }
  }

  /**
   * Glow surfaces of an FBSP map: SHAG draws them with its glow overlay
   * shader reading the layered pages. As on IBSP maps, each gets a standard
   * material instead, set up like the map's other layered surfaces (the
   * white lightmap, SHAG's baked-lighting plugin on the same page layers),
   * with the glow added after the light, so the mix reaches it.
   */
  private convertLayeredGlowOverlays(meshes: readonly AbstractMesh[]): void {
    let donor: StandardMaterial | undefined;
    let baked: { profile: BspLightingProfile; direction: BaseTexture | null; layers: BaseTexture | null } | undefined;
    for (const mesh of meshes) {
      const material = mesh.material;
      if (!mesh.metadata?.lightmapLayered || mesh.metadata?.isGlowOverlay) continue;
      if (!(material instanceof StandardMaterial) || !material.lightmapTexture) continue;
      const plugin = material.pluginManager?.getPlugin<BspBakedLightingPlugin>(BSP_BAKED_PLUGIN);
      if (plugin?.layers && plugin.profile) {
        donor = material;
        baked = plugin;
        break;
      }
    }
    if (!donor || !baked) return;
    const made = new Map<string, StandardMaterial>();
    for (const mesh of meshes) {
      const material = mesh.material;
      if (!mesh.metadata?.isGlowOverlay || !mesh.metadata?.lightmapLayered) continue;
      if (!(material instanceof ShaderMaterial)) continue;
      const textures = glowOverlayTextures(material);
      const base = textures.base;
      const glow = textures.glow;
      if (!base || !glow) continue;
      let standard = made.get(material.name);
      if (!standard) {
        standard = new StandardMaterial(`${material.name}_mixed_layered`, this.scene);
        standard.diffuseTexture = base;
        standard.lightmapTexture = donor.lightmapTexture;
        standard.useLightmapAsShadowmap = true;
        standard.diffuseColor.set(1, 1, 1);
        standard.specularColor.copyFrom(donor.specularColor);
        standard.maxSimultaneousLights = donor.maxSimultaneousLights;
        standard.backFaceCulling = material.backFaceCulling;
        configureBspBakedLighting(standard, mesh, baked.profile, baked.direction, baked.layers);
        new GlowAddPlugin(standard, glow, null, true);
        made.set(material.name, standard);
        this.glowMaterials.push(standard);
      }
      mesh.material = standard;
      if (material.getBindedMeshes().length === 0) material.dispose(false, false);
    }
  }

  /** Layered surfaces left on their single bake (no standard material or no baked-lighting plugin), for a report. */
  unmixedLayered(): string[] {
    const out = new Set<string>();
    for (const mesh of this.scene.meshes) {
      if (!mesh.metadata?.lightmapLayered || !mesh.material) continue;
      if (mesh.material.pluginManager?.getPlugin(LayeredLightmapMixPlugin.NAME)) continue;
      out.add(`${mesh.material.getClassName()}:${mesh.material.name}`);
    }
    return [...out];
  }

  setEnabled(enabled: boolean): void {
    for (const plugin of this.plugins) plugin.setEnabled(enabled);
  }

  /** Let go of the plugins of materials no longer in the scene (merged away). */
  prune(): void {
    const live = new Set(this.scene.materials);
    const kept = this.plugins.filter((plugin) => live.has(plugin.material));
    this.plugins.length = 0;
    this.plugins.push(...kept);
  }

  /**
   * Use the sets' light grids too, on the loaded BSP's grid layout (the
   * sidecar's grids match it point for point). Then `sampleGrid` gives the
   * mixed light at a point, for sprites and models.
   */
  useGrids(bsp: BspFile): boolean {
    const count = bsp.lightVols.length;
    if (!count || this.sets.grids.some((grid) => grid.length !== count * 8)) return false;
    this.grids = this.sets.grids.map((bytes) => {
      const vols: BspLightVol[] = [];
      for (let i = 0; i < count; i++) {
        const o = i * 8;
        vols.push({
          ambient: [bytes[o], bytes[o + 1], bytes[o + 2]],
          directional: [bytes[o + 3], bytes[o + 4], bytes[o + 5]],
          direction: [bytes[o + 6], bytes[o + 7]],
        });
      }
      return { ...bsp, lightVols: vols };
    });
    return true;
  }

  /**
   * The mixed light grid at a point (Babylon axes), in the BSP grid's own
   * form: each slot's set sampled and scaled by its tint, the direction
   * weighted by each set's directional light. Null off the grid, or before
   * `useGrids`.
   */
  sampleGrid(position: { x: number; y: number; z: number }, out: BspLightVol): BspLightVol | null {
    if (!this.grids.length) return null;
    const sample = this.setSample;
    let any = false;
    let dx = 0;
    let dy = 0;
    let dz = 0;
    out.ambient[0] = out.ambient[1] = out.ambient[2] = 0;
    out.directional[0] = out.directional[1] = out.directional[2] = 0;
    for (const slot of this.slots) {
      const [r, g, b] = slot.tint;
      if (r + g + b <= 1e-4) continue;
      // SHAG's sampler takes Q3 axes: x, then Babylon z, then height
      if (!sampleLightGridInto(this.grids[slot.set], position.x, position.z, position.y, sample)) continue;
      any = true;
      out.ambient[0] += sample.ambient[0] * r;
      out.ambient[1] += sample.ambient[1] * g;
      out.ambient[2] += sample.ambient[2] * b;
      const d = [sample.directional[0] * r, sample.directional[1] * g, sample.directional[2] * b];
      out.directional[0] += d[0];
      out.directional[1] += d[1];
      out.directional[2] += d[2];
      // Q3 direction bytes (longitude from +Z, latitude round Z) to a Babylon vector, as LitSprite reads them
      const longitude = (sample.direction[0] / 256) * Math.PI * 2;
      const latitude = (sample.direction[1] / 256) * Math.PI * 2;
      const weight = d[0] + d[1] + d[2];
      dx += Math.cos(latitude) * Math.sin(longitude) * weight;
      dy += Math.cos(longitude) * weight;
      dz += Math.sin(latitude) * Math.sin(longitude) * weight;
    }
    if (!any) return null;
    const length = Math.hypot(dx, dy, dz);
    if (length > 1e-6) {
      const longitude = Math.acos(Math.max(-1, Math.min(1, dy / length)));
      const latitude = Math.atan2(dz, dx);
      const toByte = (angle: number) => (Math.round((angle / (Math.PI * 2)) * 256) + 256) % 256;
      out.direction[0] = toByte(longitude);
      out.direction[1] = toByte(latitude);
    }
    return out;
  }

  /** Counts the mixes that differed from the one before: unchanged, still things need no relighting. */
  revision = 0;

  /** Set the mix: up to `MIX_SLOTS` sets with their tints. */
  setMix(slots: readonly LightmapMixSlot[]): void {
    this.slots.length = 0;
    this.slots.push(...slots.slice(0, MIX_SLOTS));
    const { sets, tints } = this.state;
    let changed = false;
    for (let i = 0; i < MIX_SLOTS; i++) {
      const slot = slots[i];
      const set = slot ? Math.max(0, Math.min(this.sets.sets.length - 1, slot.set)) : 0;
      if (sets[i] !== set) changed = true;
      sets[i] = set;
      for (let c = 0; c < 3; c++) {
        // Stored as float32: compare as stored
        const tint = Math.fround(slot ? slot.tint[c] : 0);
        if (tints[i * 3 + c] !== tint) changed = true;
        tints[i * 3 + c] = tint;
      }
    }
    if (changed) this.revision++;
  }

  dispose(): void {
    for (const plugin of this.plugins) plugin.setEnabled(false);
    this.plugins.length = 0;
    this.grids = [];
    for (const array of this.arrays) array.texture.dispose();
    this.arrays.length = 0;
    this.layered?.texture.dispose();
    this.layered?.directions?.dispose();
    this.layered = null;
    this.glowMaterials.length = 0;
  }
}
