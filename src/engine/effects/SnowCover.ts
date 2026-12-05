/**
 * Snow that has settled: a material plugin that whitens every surface
 * facing the sky, so roofs, ledges, cornices, fences, statues, crates and
 * kerbs all carry snow without the map having to model it.
 *
 * In the fragment shader, after the baked light, the caster shadows and
 * the day/night mix, the plugin works out how much light reached the
 * surface (its lit colour over its own texture colour) and mixes in the
 * snow's colour lit by the same light, where the surface's geometric
 * normal points up. World noise thins the cover into patches as the amount
 * drops, and it is quantised to `texel` world units so its edges stay
 * pixel-sharp like the textures. Shading only: no geometry, no extra
 * textures (nothing is sampled, so it is safe in non-uniform control flow
 * under WebGPU).
 *
 * Off unless attached (attach it only to a map that wants snow: the code is
 * compiled in once attached, since world materials are frozen after load);
 * the amount then changes freely, 0 showing none. Standard materials only.
 */

import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine";
import type { Material } from "@babylonjs/core/Materials/material";
import type { MaterialDefines } from "@babylonjs/core/Materials/materialDefines";
import { MaterialPluginBase } from "@babylonjs/core/Materials/materialPluginBase";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage";
import type { UniformBuffer } from "@babylonjs/core/Materials/uniformBuffer";
import type { SubMesh } from "@babylonjs/core/Meshes/subMesh";
import type { Scene } from "@babylonjs/core/scene";

export interface SnowSettings {
  /** How much of the up-facing ground and tops is snow: 0 none, 1 all. */
  amount: number;
  /** The snow's colour before light (keep it below white so it does not burn out). */
  tint: [number, number, number];
  /** Size of a snow pixel, world units (the textures' texel). */
  texel: number;
  /** How much the texture underneath shows through the snow (setts, planks), 0..1. */
  detail: number;
  /** How flat a surface must be to hold snow: the normal's up component where the cover starts. */
  flat: number;
}

const GLSL_FUNCTION = `
float snHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float snNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(snHash(i), snHash(i + vec2(1.0, 0.0)), f.x), mix(snHash(i + vec2(0.0, 1.0)), snHash(i + vec2(1.0, 1.0)), f.x), f.y);
}
`;

const WGSL_FUNCTION = `
fn snHash(p: vec2f) -> f32 { return fract(sin(dot(p, vec2f(127.1, 311.7))) * 43758.5453); }
fn snNoise(p: vec2f) -> f32 {
  let i = floor(p);
  var f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(snHash(i), snHash(i + vec2f(1.0, 0.0)), f.x), mix(snHash(i + vec2f(0.0, 1.0)), snHash(i + vec2f(1.0, 1.0)), f.x), f.y);
}
`;

class SnowCoverPlugin extends MaterialPluginBase {
  static readonly NAME = "SnowCover";

  constructor(
    material: Material,
    private readonly settings: SnowSettings,
  ) {
    // After the baked light (200), the caster shadows (300); before reflections (310), which snow then dulls
    super(material, SnowCoverPlugin.NAME, 305, { SNOW_COVER: false }, true, false);
    // hardBindForSubMesh is an extra event: without this the uniforms are never written
    this.registerForExtraEvents = true;
    this._enable(true);
  }

  override getClassName(): string {
    return "SnowCoverPlugin";
  }

  override isCompatible(language: ShaderLanguage): boolean {
    return language === ShaderLanguage.GLSL || language === ShaderLanguage.WGSL;
  }

  override prepareDefines(defines: MaterialDefines): void {
    defines.SNOW_COVER = true;
  }

  override getUniforms(language?: ShaderLanguage) {
    return {
      ubo: [
        { name: "snowParams", size: 4, type: "vec4" },
        { name: "snowTint", size: 4, type: "vec4" },
      ],
      fragment: language === ShaderLanguage.WGSL ? "" : "uniform vec4 snowParams;\nuniform vec4 snowTint;\n",
    };
  }

  override hardBindForSubMesh(buffer: UniformBuffer, _scene: Scene, _engine: AbstractEngine, _subMesh: SubMesh): void {
    const s = this.settings;
    const a = Math.max(0, Math.min(1, s.amount));
    buffer.updateFloat4("snowParams", a, Math.max(1, s.texel), Math.max(0, Math.min(0.95, s.flat)), 0);
    buffer.updateFloat4("snowTint", s.tint[0], s.tint[1], s.tint[2], Math.max(0, Math.min(1, s.detail)));
  }

  override getCustomCode(shaderType: string, language?: ShaderLanguage): Record<string, string> | null {
    if (shaderType !== "fragment") return null;
    if (language === ShaderLanguage.WGSL) {
      return {
        CUSTOM_FRAGMENT_DEFINITIONS: `#ifdef SNOW_COVER\n${WGSL_FUNCTION}\n#endif`,
        CUSTOM_FRAGMENT_BEFORE_FOG: `
#ifdef SNOW_COVER
{
#ifdef NORMAL
  let snUp = normalize(fragmentInputs.vNormalW).y;
#else
  let snUp = normalize(normalW).y;
#endif
  let snP = floor(fragmentInputs.vPositionW.xz / uniforms.snowParams.y);
  let snN = snNoise(snP / 13.0) * 0.6 + snNoise(snP / 3.0) * 0.3 + snHash(snP) * 0.1;
  let snT = 1.15 - 1.3 * uniforms.snowParams.x;
  let snMask = smoothstep(uniforms.snowParams.z, uniforms.snowParams.z + 0.15, snUp) * step(snT, snN);
  let snBase = max(baseColor.rgb * diffuseColor, vec3f(0.0));
  let snLum = dot(snBase, vec3f(0.299, 0.587, 0.114));
  let snGrey = vec3f(dot(color.rgb, vec3f(0.299, 0.587, 0.114)) / max(snLum, 0.04));
  let snLight = clamp(mix(snGrey, color.rgb / max(snBase, vec3f(0.04)), smoothstep(vec3f(0.03), vec3f(0.2), snBase)), vec3f(0.0), vec3f(2.5));
  let snDetail = mix(1.0, clamp(snLum * 2.2, 0.6, 1.25), uniforms.snowTint.w);
  color = vec4f(mix(color.rgb, uniforms.snowTint.rgb * snLight * snDetail, snMask), color.a);
}
#endif
`,
      };
    }
    return {
      CUSTOM_FRAGMENT_DEFINITIONS: `#ifdef SNOW_COVER\n${GLSL_FUNCTION}\n#endif`,
      CUSTOM_FRAGMENT_BEFORE_FOG: `
#ifdef SNOW_COVER
{
#ifdef NORMAL
  float snUp = normalize(vNormalW).y;
#else
  float snUp = normalize(normalW).y;
#endif
  vec2 snP = floor(vPositionW.xz / snowParams.y);
  float snN = snNoise(snP / 13.0) * 0.6 + snNoise(snP / 3.0) * 0.3 + snHash(snP) * 0.1;
  float snT = 1.15 - 1.3 * snowParams.x;
  float snMask = smoothstep(snowParams.z, snowParams.z + 0.15, snUp) * step(snT, snN);
  vec3 snBase = max(baseColor.rgb * diffuseColor, vec3(0.0));
  float snLum = dot(snBase, vec3(0.299, 0.587, 0.114));
  vec3 snGrey = vec3(dot(color.rgb, vec3(0.299, 0.587, 0.114)) / max(snLum, 0.04));
  vec3 snLight = clamp(mix(snGrey, color.rgb / max(snBase, vec3(0.04)), smoothstep(vec3(0.03), vec3(0.2), snBase)), vec3(0.0), vec3(2.5));
  float snDetail = mix(1.0, clamp(snLum * 2.2, 0.6, 1.25), snowTint.w);
  color.rgb = mix(color.rgb, snowTint.rgb * snLight * snDetail, snMask);
}
#endif
`,
    };
  }
}

export class SnowCover {
  readonly settings: SnowSettings = { amount: 0, tint: [0.8, 0.83, 0.88], texel: 3, flat: 0.6, detail: 0.35 };
  private readonly plugins: SnowCoverPlugin[] = [];

  /**
   * Give the materials snow (Standard materials only; `skip` leaves some
   * out, such as water and glass). Returns how many took it.
   */
  attach(materials: Iterable<Material>, skip: (material: Material) => boolean = () => false): number {
    let count = 0;
    for (const material of materials) {
      if (material.getClassName() !== "StandardMaterial" || skip(material)) continue;
      if (material.pluginManager?.getPlugin(SnowCoverPlugin.NAME)) continue;
      if (material.isFrozen) material.unfreeze();
      this.plugins.push(new SnowCoverPlugin(material, this.settings));
      material.markDirty(true);
      count++;
    }
    return count;
  }

  get count(): number {
    return this.plugins.length;
  }

  dispose(): void {
    for (const p of this.plugins) p.dispose();
    this.plugins.length = 0;
  }
}
