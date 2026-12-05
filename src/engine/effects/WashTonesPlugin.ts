/**
 * Flat painted tones on Standard materials, GLSL and WGSL: the light a
 * surface receives is flattened into three tones (deep, shade, lit), as a
 * watercolourist plans values, while its albedo (texture, vertex colour) is
 * kept. With WatercolorPostProcess this is what makes a scene read as a flat
 * painting rather than shaded 3D.
 *
 * The light is what Babylon's Standard shader lights the albedo with: the
 * summed lights and shadows (`diffuseBase`) plus emissive and ambient, times a
 * lightmap used as a shadow map (the BSP world). The shader has already
 * clipped that light at 1, so the lit colour is divided by the clipped light
 * and multiplied by the tone.
 * It is pushed through two soft thresholds. A 3D noise in world space moves
 * the thresholds, so the borders between tones are ragged and stay on the
 * surface as the camera moves: they read as shapes painted on the world, not
 * as screen-space shading.
 *
 * Nothing is attached until `setWashTones(scene, true)`: it adds the plugin to
 * the scene's Standard materials and to every one created while the tones are
 * on. Turning them off switches the plugin's define off. The plugin binds the
 * same values every frame until the settings change, so frozen world
 * materials keep it (WorldBundleReplay, BspSurfaceArrays list it).
 */

import type { Material } from "@babylonjs/core/Materials/material";
import type { MaterialDefines } from "@babylonjs/core/Materials/materialDefines";
import { MaterialPluginBase } from "@babylonjs/core/Materials/materialPluginBase";
import { RegisterMaterialPlugin, UnregisterMaterialPlugin } from "@babylonjs/core/Materials/materialPluginManager";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import type { UniformBuffer } from "@babylonjs/core/Materials/uniformBuffer";
import type { Scene } from "@babylonjs/core/scene";

export interface WashTonesSettings {
  /** The light each tone gets (deep, shade, lit); 1 shows the albedo as it is. */
  tones: [number, number, number];
  /** Where deep turns to shade and shade to lit, as a share of full light. */
  cuts: [number, number];
  /** Full light: what a surface facing the light gets, unshadowed. */
  fullLight: number;
  /** Softness of a border between tones, 0 crisp. */
  softness: number;
  /** How far the world noise moves the borders. */
  uneven: number;
  /** Size of the noise's blotches, world units. */
  blotch: number;
}

export const DEFAULT_WASH_TONES: WashTonesSettings = {
  tones: [0.38, 0.6, 0.95],
  cuts: [0.3, 0.62],
  fullLight: 1.5,
  softness: 0.03,
  uneven: 0.35,
  blotch: 64,
};

const PLUGIN_NAME = "WashTones";

/** Materials that keep their light as it is: their lightmap is painted already (PaintedLightmaps). */
let excluded = new WeakSet<Material>();

/** Shared by every plugin instance: one switch and one set of tones for the scene. */
const state = { enabled: false, settings: structuredClone(DEFAULT_WASH_TONES) };

const UNIFORMS = ["washTones", "washShape", "washScale"] as const;

const GLSL_DEFINITIONS = `
#ifdef WASHTONES
float washHash(vec3 p) { p = fract(p * vec3(.1031, .1030, .0973)); p += dot(p, p.yxz + 33.33); return fract((p.x + p.y) * p.z); }
float washNoise(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  f = f * f * (3. - 2. * f);
  vec2 e = vec2(1., 0.);
  return mix(mix(mix(washHash(i), washHash(i + e.xyy), f.x), mix(washHash(i + e.yxy), washHash(i + e.xxy), f.x), f.y),
             mix(mix(washHash(i + e.yyx), washHash(i + e.xyx), f.x), mix(washHash(i + e.yxx), washHash(i + e.xxx), f.x), f.y), f.z);
}
float washFbm(vec3 p) {
  float v = 0.;
  float a = .5;
  for (int i = 0; i < 3; i++) { v += a * washNoise(p); p = p * 2.03 + 17.1; a *= .5; }
  return v / .875;
}
#endif
`;

const WGSL_DEFINITIONS = `
#ifdef WASHTONES
fn washHash(pIn: vec3f) -> f32 {
  var p = fract(pIn * vec3f(.1031, .1030, .0973));
  p += dot(p, p.yxz + 33.33);
  return fract((p.x + p.y) * p.z);
}
fn washNoise(p: vec3f) -> f32 {
  let i = floor(p);
  var f = fract(p);
  f = f * f * (3. - 2. * f);
  let e = vec2f(1., 0.);
  return mix(mix(mix(washHash(i), washHash(i + e.xyy), f.x), mix(washHash(i + e.yxy), washHash(i + e.xxy), f.x), f.y),
             mix(mix(washHash(i + e.yyx), washHash(i + e.xyx), f.x), mix(washHash(i + e.yxx), washHash(i + e.xxx), f.x), f.y), f.z);
}
fn washFbm(pIn: vec3f) -> f32 {
  var p = pIn;
  var v = 0.;
  var a = .5;
  for (var i = 0; i < 3; i++) { v += a * washNoise(p); p = p * 2.03 + 17.1; a *= .5; }
  return v / .875;
}
#endif
`;

// Before fog: `color` is still the shader's own lit colour, albedo times light.
const GLSL_APPLY = `
#ifdef WASHTONES
{
  vec3 washLight = max(diffuseBase + emissiveColor + vAmbientColor, vec3(0.0));
#if defined(LIGHTMAP) && !defined(LIGHTMAPEXCLUDED) && defined(USELIGHTMAPASSHADOWMAP)
  washLight *= lightmapColor.rgb;
#endif
  float lit = dot(washLight, vec3(.299, .587, .114));
  float x = lit / washTones.w + (washFbm(vPositionW * washScale) - .5) * washShape.w;
  float t1 = smoothstep(washShape.x - washShape.z, washShape.x + washShape.z, x);
  float t2 = smoothstep(washShape.y - washShape.z, washShape.y + washShape.z, x);
  float tone = mix(mix(washTones.x, washTones.y, t1), washTones.z, t2);
  color.rgb *= tone / clamp(lit, 1e-3, 1.0);
}
#endif
`;

const WGSL_APPLY = `
#ifdef WASHTONES
{
  var washLight = max(diffuseBase + emissiveColor + uniforms.vAmbientColor, vec3f(0.0));
#if defined(LIGHTMAP) && !defined(LIGHTMAPEXCLUDED) && defined(USELIGHTMAPASSHADOWMAP)
  washLight *= lightmapColor.rgb;
#endif
  let lit = dot(washLight, vec3f(.299, .587, .114));
  let x = lit / uniforms.washTones.w + (washFbm(fragmentInputs.vPositionW * uniforms.washScale) - .5) * uniforms.washShape.w;
  let t1 = smoothstep(uniforms.washShape.x - uniforms.washShape.z, uniforms.washShape.x + uniforms.washShape.z, x);
  let t2 = smoothstep(uniforms.washShape.y - uniforms.washShape.z, uniforms.washShape.y + uniforms.washShape.z, x);
  let tone = mix(mix(uniforms.washTones.x, uniforms.washTones.y, t1), uniforms.washTones.z, t2);
  color = vec4f(color.rgb * (tone / clamp(lit, 1e-3, 1.0)), color.a);
}
#endif
`;

export class WashTonesPlugin extends MaterialPluginBase {
  constructor(material: Material) {
    super(material, PLUGIN_NAME, 310, { WASHTONES: false }, true, true);
  }

  override getClassName(): string {
    return "WashTonesPlugin";
  }

  override isCompatible(shaderLanguage: ShaderLanguage): boolean {
    return shaderLanguage === ShaderLanguage.GLSL || shaderLanguage === ShaderLanguage.WGSL;
  }

  /** Recompile with the switch's current state. */
  refresh(): void {
    this.markAllDefinesAsDirty();
  }

  override prepareDefines(defines: MaterialDefines): void {
    defines.WASHTONES = state.enabled && !excluded.has(this._material);
  }

  override getUniforms(shaderLanguage?: ShaderLanguage) {
    return {
      ubo: [
        { name: UNIFORMS[0], size: 4, type: "vec4" },
        { name: UNIFORMS[1], size: 4, type: "vec4" },
        { name: UNIFORMS[2], size: 1, type: "float" },
      ],
      fragment:
        shaderLanguage === ShaderLanguage.WGSL
          ? ""
          : "#ifdef WASHTONES\nuniform vec4 washTones;\nuniform vec4 washShape;\nuniform float washScale;\n#endif\n",
    };
  }

  override bindForSubMesh(uniformBuffer: UniformBuffer): void {
    if (!state.enabled) return;
    const s = state.settings;
    uniformBuffer.updateFloat4("washTones", s.tones[0], s.tones[1], s.tones[2], Math.max(1e-3, s.fullLight));
    uniformBuffer.updateFloat4("washShape", s.cuts[0], s.cuts[1], Math.max(0, s.softness), s.uneven);
    uniformBuffer.updateFloat("washScale", 1 / Math.max(1e-3, s.blotch));
  }

  override getCustomCode(shaderType: string, shaderLanguage?: ShaderLanguage): { [point: string]: string } | null {
    if (shaderType !== "fragment") return null;
    const wgsl = shaderLanguage === ShaderLanguage.WGSL;
    return {
      CUSTOM_FRAGMENT_DEFINITIONS: wgsl ? WGSL_DEFINITIONS : GLSL_DEFINITIONS,
      CUSTOM_FRAGMENT_BEFORE_FOG: wgsl ? WGSL_APPLY : GLSL_APPLY,
    };
  }
}

let registered = false;

function pluginOf(material: Material): WashTonesPlugin | null {
  return (material.pluginManager?.getPlugin(PLUGIN_NAME) as WashTonesPlugin | null) ?? null;
}

/**
 * Recompile (a switch) or rebind (new settings) every material with the
 * plugin. A frozen material, such as the BSP world's, skips both until it is
 * marked dirty with force.
 */
function touch(scene: Scene, recompile: boolean): void {
  for (const material of scene.materials) {
    const plugin = pluginOf(material);
    if (!plugin) continue;
    if (material.isFrozen) material.markDirty(true);
    else if (recompile) plugin.refresh();
  }
}

/**
 * Turn the flat tones on or off for a scene. Turning them on gives the
 * scene's Standard materials the plugin, and every Standard material created
 * while they are on gets it too. Turning them off switches the plugin's define
 * off and stops adding it to new materials.
 */
export function setWashTones(scene: Scene, enabled: boolean): void {
  if (enabled) {
    if (!registered) {
      registered = true;
      RegisterMaterialPlugin(PLUGIN_NAME, (material) =>
        material instanceof StandardMaterial ? new WashTonesPlugin(material) : null,
      );
    }
    for (const material of scene.materials) {
      if (material instanceof StandardMaterial && !pluginOf(material)) new WashTonesPlugin(material);
    }
  } else if (registered) {
    registered = false;
    UnregisterMaterialPlugin(PLUGIN_NAME);
  }
  if (state.enabled === enabled) return;
  state.enabled = enabled;
  touch(scene, true);
}

/** Change the tones; they apply on the next frame. */
export function setWashTonesSettings(scene: Scene, partial: Partial<WashTonesSettings>): void {
  state.settings = { ...state.settings, ...partial };
  if (state.enabled) touch(scene, false);
}

export function getWashTones(): { enabled: boolean; settings: Readonly<WashTonesSettings> } {
  return { enabled: state.enabled, settings: state.settings };
}

/**
 * Leave these materials' light alone (their lightmaps are painted with the
 * tones already), and every other material to the tones again.
 */
export function excludeFromWashTones(scene: Scene, materials: Iterable<Material>): void {
  const before = excluded;
  excluded = new WeakSet(materials);
  for (const material of scene.materials) {
    if (before.has(material) === excluded.has(material)) continue;
    const plugin = pluginOf(material);
    if (!plugin) continue;
    if (material.isFrozen) material.markDirty(true);
    else plugin.refresh();
  }
}
