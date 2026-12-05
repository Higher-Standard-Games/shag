/**
 * Cubemap reflections on any lightmapped BSP surface, inside reflection
 * volumes.
 *
 * A reflection volume is a box (in a map: a non-solid brush entity, like a
 * trigger). Every world surface inside it, whatever its texture, gets a
 * reflection blended over it, the way a decal would sit on it but without
 * any extra geometry: the world shader reads a cubemap captured once from
 * inside the volume (`ReflectionVolumes`), projects it onto a box around the
 * volume (box projection, so a lamp's reflection stays put as the camera
 * moves), tints it, and adds it, darkening the surface a little first so it
 * reads as wet. The surface's bumped normal bends the reflection, so relief
 * maps ripple it.
 *
 * Per volume: strength, tint, which faces it applies to (all, floors,
 * walls), puddles (0 = an even wet sheen on the bumped surface; above 0,
 * flat mirror-like pools where world noise says water stands, covering more
 * of the floor as the value grows, with a faint sheen between them), and how far the projection box reaches past the volume. Edges fade
 * over up to 16 units, so a volume needs no exact fit.
 *
 * Off unless attached; up to four volumes per map.
 */

import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine";
import type { Material } from "@babylonjs/core/Materials/material";
import type { MaterialDefines } from "@babylonjs/core/Materials/materialDefines";
import { MaterialPluginBase } from "@babylonjs/core/Materials/materialPluginBase";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage";
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture";
import type { UniformBuffer } from "@babylonjs/core/Materials/uniformBuffer";
import type { Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { SubMesh } from "@babylonjs/core/Meshes/subMesh";
import type { Scene } from "@babylonjs/core/scene";

export const MAX_REFLECTION_VOLUMES = 4;

export type ReflectionFaces = "all" | "floors" | "walls";

export interface ReflectionVolume {
  /** Box corners, Babylon space. */
  min: Vector3;
  max: Vector3;
  /** Where the cubemap was captured from, Babylon space. */
  probe: Vector3;
  /** Reflection strength (0 = none); scaled by the global strength. */
  strength: number;
  /** Multiplies the reflection (a reflection is a little darker and coloured by the surface). */
  tint: [number, number, number];
  faces: ReflectionFaces;
  /** 0 = an even sheen, 1 = patchy puddles. */
  puddles: number;
  /** How far the projection box reaches past the volume, world units. */
  reach: number;
  cube: BaseTexture;
}

export interface ReflectionGlobals {
  /** Multiplies every volume's strength (0 = off). */
  strength: number;
  /** Cubemap mip level to sample: 0 = mirror sharp, higher = blurrier. */
  blur: number;
  /** How much a reflecting surface darkens first (wet look), 0..1. */
  darken: number;
  eye: Vector3;
  /**
   * True while a volume's cubemap is being captured: surfaces then bind
   * `placeholder` and reflect nothing, since a texture cannot be read while
   * it is drawn into.
   */
  capturing: boolean;
  placeholder: BaseTexture | null;
}

const FACES: Record<ReflectionFaces, number> = { all: 0, floors: 1, walls: 2 };

const GLSL_FUNCTION = `
float rfHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float rfNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(rfHash(i), rfHash(i + vec2(1.0, 0.0)), f.x), mix(rfHash(i + vec2(0.0, 1.0)), rfHash(i + vec2(1.0, 1.0)), f.x), f.y);
}
// rgb: tinted reflection times weight, a: weight. v: view direction, nb: bumped normal, ng: the surface's own
vec4 rfVolume(samplerCube cube, vec4 mn, vec4 mx, vec4 tint, vec4 probe, vec3 p, vec3 v, vec3 nb, vec3 ng, float lod) {
  vec3 feather = max(vec3(0.5), min(vec3(16.0), (mx.xyz - mn.xyz) * 0.5));
  vec3 inside3 = smoothstep(mn.xyz - 0.5, mn.xyz + feather, p) * (1.0 - smoothstep(mx.xyz - feather, mx.xyz + 0.5, p));
  float inside = inside3.x * inside3.y * inside3.z;
  if (inside <= 0.0) return vec4(0.0);
  float faces = tint.w < 0.5 ? 1.0 : (tint.w < 1.5 ? smoothstep(0.55, 0.8, ng.y) : 1.0 - smoothstep(0.3, 0.55, abs(ng.y)));
  // Puddles: flat mirrors where the noise says water stands, a faint bumped sheen around them
  float pool = smoothstep(0.42, 0.58, rfNoise(p.xz / 56.0) * 0.65 + rfNoise(p.xz / 19.0) * 0.35 + (mx.w - 0.5) * 0.3);
  float wet = mx.w > 0.0 ? pool : 0.0;
  float amount = mx.w > 0.0 ? mix(0.25, 1.6, pool) : 1.0;
  vec3 n = normalize(mix(nb, ng, wet));
  vec3 r = reflect(v, n);
  float fres = pow(1.0 - max(dot(-v, n), 0.0), 3.0);
  vec3 bmin = mn.xyz - probe.w;
  vec3 bmax = mx.xyz + probe.w;
  vec3 rr = r + vec3(r.x >= 0.0 ? 1e-4 : -1e-4, r.y >= 0.0 ? 1e-4 : -1e-4, r.z >= 0.0 ? 1e-4 : -1e-4);
  vec3 tf = max((bmax - p) / rr, (bmin - p) / rr);
  float d = min(min(tf.x, tf.y), tf.z);
  vec3 dir = p + r * d - probe.xyz;
  dir.y *= reflectWet.y;
  vec3 refl = textureCubeLodEXT(cube, dir, lod * (1.0 - 0.7 * wet)).rgb;
  float w = inside * faces * amount * mn.w * mix(0.45, 1.0, fres);
  return vec4(refl * tint.rgb * w, w);
}
`;

const WGSL_FUNCTION = `
fn rfHash(p: vec2f) -> f32 { return fract(sin(dot(p, vec2f(127.1, 311.7))) * 43758.5453); }
fn rfNoise(p: vec2f) -> f32 {
  let i = floor(p);
  var f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(rfHash(i), rfHash(i + vec2f(1.0, 0.0)), f.x), mix(rfHash(i + vec2f(0.0, 1.0)), rfHash(i + vec2f(1.0, 1.0)), f.x), f.y);
}
fn rfVolume(cube: texture_cube<f32>, cubeSampler: sampler, mn: vec4f, mx: vec4f, tint: vec4f, probe: vec4f, p: vec3f, v: vec3f, nb: vec3f, ng: vec3f, lod: f32) -> vec4f {
  let feather = max(vec3f(0.5), min(vec3f(16.0), (mx.xyz - mn.xyz) * 0.5));
  let inside3 = smoothstep(mn.xyz - 0.5, mn.xyz + feather, p) * (1.0 - smoothstep(mx.xyz - feather, mx.xyz + 0.5, p));
  let inside = inside3.x * inside3.y * inside3.z;
  var faces = 1.0;
  if (tint.w > 0.5 && tint.w < 1.5) { faces = smoothstep(0.55, 0.8, ng.y); }
  if (tint.w > 1.5) { faces = 1.0 - smoothstep(0.3, 0.55, abs(ng.y)); }
  let pool = smoothstep(0.42, 0.58, rfNoise(p.xz / 56.0) * 0.65 + rfNoise(p.xz / 19.0) * 0.35 + (mx.w - 0.5) * 0.3);
  let wet = select(0.0, pool, mx.w > 0.0);
  let amount = select(1.0, mix(0.25, 1.6, pool), mx.w > 0.0);
  let n = normalize(mix(nb, ng, wet));
  let r = reflect(v, n);
  let fres = pow(1.0 - max(dot(-v, n), 0.0), 3.0);
  let bmin = mn.xyz - probe.w;
  let bmax = mx.xyz + probe.w;
  let rr = r + select(vec3f(-1e-4), vec3f(1e-4), r >= vec3f(0.0));
  let tf = max((bmax - p) / rr, (bmin - p) / rr);
  let d = min(min(tf.x, tf.y), tf.z);
  var dir = p + r * d - probe.xyz;
  dir.y *= uniforms.reflectWet.y;
  let refl = textureSampleLevel(cube, cubeSampler, dir, lod * (1.0 - 0.7 * wet)).rgb;
  let w = inside * faces * amount * mn.w * mix(0.45, 1.0, fres);
  return vec4f(refl * tint.rgb * w, w);
}
`;

export class BspReflectionPlugin extends MaterialPluginBase {
  static readonly NAME = "BspReflection";

  constructor(
    material: Material,
    private readonly volumes: readonly ReflectionVolume[],
    private readonly globals: ReflectionGlobals,
  ) {
    // After the caster shadows (300), so a reflection is not shadowed twice
    super(material, BspReflectionPlugin.NAME, 310, { BSP_REFLECT: false, BSP_REFLECT_COUNT: 0 }, true, false);
    this.registerForExtraEvents = true;
    this._enable(true);
  }

  private get count(): number {
    return Math.min(MAX_REFLECTION_VOLUMES, this.volumes.length);
  }

  override getClassName(): string {
    return "BspReflectionPlugin";
  }

  override isCompatible(language: ShaderLanguage): boolean {
    return language === ShaderLanguage.GLSL || language === ShaderLanguage.WGSL;
  }

  override prepareDefines(defines: MaterialDefines): void {
    defines.BSP_REFLECT = this.count > 0;
    defines.BSP_REFLECT_COUNT = this.count;
  }

  override getSamplers(samplers: string[]): void {
    for (let i = 0; i < MAX_REFLECTION_VOLUMES; i++) samplers.push(`reflectCube${i}`);
  }

  override getActiveTextures(textures: BaseTexture[]): void {
    for (const volume of this.volumes.slice(0, MAX_REFLECTION_VOLUMES)) textures.push(volume.cube);
  }

  override getUniforms(language?: ShaderLanguage) {
    const ubo = [
      { name: "reflectEye", size: 4, type: "vec4" },
      { name: "reflectWet", size: 4, type: "vec4" },
    ];
    for (let i = 0; i < MAX_REFLECTION_VOLUMES; i++) {
      for (const part of ["Min", "Max", "Tint", "Probe"])
        ubo.push({ name: `reflect${part}${i}`, size: 4, type: "vec4" });
    }
    return {
      ubo,
      fragment:
        language === ShaderLanguage.WGSL
          ? ""
          : ubo
              .map((u) => `uniform vec4 ${u.name};`)
              .join("\n")
              .concat("\n"),
    };
  }

  override hardBindForSubMesh(buffer: UniformBuffer, _scene: Scene, _engine: AbstractEngine, _subMesh: SubMesh): void {
    const g = this.globals;
    buffer.updateFloat4("reflectEye", g.eye.x, g.eye.y, g.eye.z, Math.max(0, g.blur));
    // Babylon's probe cubes are stored upside down (INVCUBIC, mode 6): flip y to read them
    const flip = this.volumes[0]?.cube.coordinatesMode === 6 ? -1 : 1;
    buffer.updateFloat4("reflectWet", Math.max(0, Math.min(1, g.darken)), flip, 0, 0);
    this.volumes.slice(0, MAX_REFLECTION_VOLUMES).forEach((v, i) => {
      const strength = g.capturing ? 0 : Math.max(0, v.strength * g.strength);
      buffer.updateFloat4(`reflectMin${i}`, v.min.x, v.min.y, v.min.z, strength);
      buffer.updateFloat4(`reflectMax${i}`, v.max.x, v.max.y, v.max.z, Math.max(0, Math.min(1, v.puddles)));
      buffer.updateFloat4(`reflectTint${i}`, v.tint[0], v.tint[1], v.tint[2], FACES[v.faces]);
      buffer.updateFloat4(`reflectProbe${i}`, v.probe.x, v.probe.y, v.probe.z, Math.max(0, v.reach));
      buffer.setTexture(`reflectCube${i}`, g.capturing && g.placeholder ? g.placeholder : v.cube);
    });
  }

  override getCustomCode(shaderType: string, language?: ShaderLanguage): Record<string, string> | null {
    if (shaderType !== "fragment") return null;
    const wgsl = language === ShaderLanguage.WGSL;
    const lines: string[] = [];
    const samplers: string[] = [];
    for (let i = 0; i < MAX_REFLECTION_VOLUMES; i++) {
      samplers.push(
        wgsl
          ? `#if BSP_REFLECT_COUNT > ${i}\nvar reflectCube${i}: texture_cube<f32>;\nvar reflectCube${i}Sampler: sampler;\n#endif`
          : `#if BSP_REFLECT_COUNT > ${i}\nuniform samplerCube reflectCube${i};\n#endif`,
      );
      lines.push(
        wgsl
          ? `#if BSP_REFLECT_COUNT > ${i}\n  rfSum += rfVolume(reflectCube${i}, reflectCube${i}Sampler, uniforms.reflectMin${i}, uniforms.reflectMax${i}, uniforms.reflectTint${i}, uniforms.reflectProbe${i}, rfP, rfV, rfN, rfG, uniforms.reflectEye.w);\n#endif`
          : `#if BSP_REFLECT_COUNT > ${i}\n  rfSum += rfVolume(reflectCube${i}, reflectMin${i}, reflectMax${i}, reflectTint${i}, reflectProbe${i}, rfP, rfV, rfN, rfG, reflectEye.w);\n#endif`,
      );
    }
    if (wgsl) {
      return {
        CUSTOM_FRAGMENT_DEFINITIONS: `#ifdef BSP_REFLECT\n${samplers.join("\n")}\n${WGSL_FUNCTION}\n#endif`,
        CUSTOM_FRAGMENT_BEFORE_FOG: `
#ifdef BSP_REFLECT
{
  let rfP = fragmentInputs.vPositionW;
  let rfN = normalize(normalW);
  let rfV = normalize(rfP - uniforms.reflectEye.xyz);
#ifdef NORMAL
  let rfG = normalize(fragmentInputs.vNormalW);
#else
  let rfG = rfN;
#endif
  var rfSum = vec4f(0.0);
${lines.join("\n")}
  let rfWet = min(1.0, rfSum.a);
  color = vec4f(color.rgb * (1.0 - uniforms.reflectWet.x * rfWet) + rfSum.rgb, color.a);
}
#endif
`,
      };
    }
    return {
      CUSTOM_FRAGMENT_DEFINITIONS: `#ifdef BSP_REFLECT\n${samplers.join("\n")}\n${GLSL_FUNCTION}\n#endif`,
      CUSTOM_FRAGMENT_BEFORE_FOG: `
#ifdef BSP_REFLECT
{
  vec3 rfP = vPositionW;
  vec3 rfN = normalize(normalW);
  vec3 rfV = normalize(rfP - reflectEye.xyz);
#ifdef NORMAL
  vec3 rfG = normalize(vNormalW);
#else
  vec3 rfG = rfN;
#endif
  vec4 rfSum = vec4(0.0);
${lines.join("\n")}
  float rfWet = min(1.0, rfSum.a);
  color.rgb = color.rgb * (1.0 - reflectWet.x * rfWet) + rfSum.rgb;
}
#endif
`,
    };
  }
}
