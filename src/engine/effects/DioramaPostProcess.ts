/**
 * The diorama pass: one full-screen post-process for the HD-2D look, run on
 * the HDR scene colour before SHAG's DefaultRenderingPipeline (bloom, image
 * processing, vignette) takes over.
 *
 *  1. Tilt-shift depth of field. Each pixel's blur radius grows with its
 *     camera-space distance from a focus plane, so the diorama reads as a
 *     miniature: a sharp band around what the camera looks at, soft near and
 *     far. A gather blur over a golden-angle disc; a sample nearer the camera
 *     than the pixel only counts if its own blur reaches it, so sharp edges do
 *     not halo into a blurred background.
 *  2. Mist: distance fog towards a haze colour, starting behind the focus band.
 *  3. Height haze: a low-lying haze, thickest near the ground and behind
 *     the focus, glowing towards the sun (world height rebuilt from depth).
 *  4. Grade: saturation, a split tone (cool shadows, warm highlights) and
 *     contrast; then the mood grade (blended profiles: matrix, lift / gamma /
 *     gain, tint, lookup tables), a shaped vignette, and film grain.
 *  5. Spotlight (off unless `spot` > 0): everything outside a box on the
 *     ground (world XZ, a soft edge) is dimmed, greyed and blurred, and the
 *     inside can be lifted, so a fight board reads as the one lit stage.
 *  6. Shade field (off unless `shade` > 0): a small texture laid over a box
 *     of ground (one texel a cell, filtered), red for "dark" and green for
 *     "unseen": dark cells keep `shadeDark` of their brightness in a cold
 *     tint, unseen ones fall to `shadeFog` and lose their colour. Everything
 *     over the field below `shadeTop` takes it (floors, walls, figures), so a
 *     room whose lamps go out goes dark and an unexplored one stays fogged.
 *
 * Depth comes from the pass's own `DepthRenderer` (camera-space Z), as SHAG's
 * CelOutline does, because the scene's shared depth renderer may belong to
 * another effect. Attaching a post-process to the camera directly breaks
 * DefaultRenderingPipeline's ordering, so this calls
 * `PostProcessingManager.rebuild()` after attaching (the engine's rule; see
 * PostProcessingManager.rebuild). The pass is then first and the pipeline runs
 * after it.
 */

import type { Camera } from "@babylonjs/core/Cameras/camera";
import { Constants } from "@babylonjs/core/Engines/constants";
import { Effect } from "@babylonjs/core/Materials/effect";
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture";
import type { RenderTargetTexture } from "@babylonjs/core/Materials/Textures/renderTargetTexture";
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Matrix, Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import { type GradeState, neutralGrade } from "./GradeProfiles";

const NEUTRAL = neutralGrade();

import { PostProcess } from "@babylonjs/core/PostProcesses/postProcess";
import { DepthRenderer } from "@babylonjs/core/Rendering/depthRenderer";
import "@babylonjs/core/Rendering/depthRendererSceneComponent";
import type { Scene } from "@babylonjs/core/scene";
import {
  applyConeLight,
  CONE_LIGHT_GLSL,
  CONE_LIGHT_UNIFORMS,
  type ConeLightSettings,
  DEFAULT_CONE_LIGHT,
} from "../lighting/PixelConeLight";
import { filterRenderList } from "../rendering/FilteredRenderList";
import { PostProcessingManager } from "./PostProcessingManager";

const FRAGMENT = `
precision highp float;
varying vec2 vUV;
uniform sampler2D textureSampler;
uniform sampler2D depthSampler;
// Extra depth to merge (a pixel layer's models), camera-space Z, 0 = empty; used when useExtraDepth > 0.5
uniform sampler2D extraDepthSampler;
uniform float useExtraDepth;
uniform vec2 texelSize;
// x: focus distance, y: half width of the sharp band, z: falloff to full blur, w: far clamp
uniform vec4 focus;
uniform float maxBlur;
// Depth of field samples per pixel (up to 32; fewer is lighter and grainier)
uniform float dofTaps;
uniform vec3 mistColor;
// x: density per focus distance, y: start (distance), z: maximum amount
uniform vec3 mist;
// x: saturation, y: split-tone strength
uniform vec2 grade;
// x: contrast around mid grey (1 = none), y: near blur scale
uniform vec2 shape;
uniform vec3 shadowTint;
// Share of the mist the sky (no depth) gets
uniform float skyMist;
uniform vec3 highlightTint;
// Height haze. x: amount, y: base height, z: height falloff, w: distance per focus distance
uniform vec4 haze;
uniform vec3 hazeColor;
// xyz: direction towards the sun (world), w: glow strength
uniform vec4 sunGlow;
uniform mat4 invView;
// tan of half the field of view, x and y
uniform vec2 viewScale;
// x: grain amount, y: frame seed
uniform vec2 grain;
// Unsharp mask strength on the in-focus picture (0 = off)
uniform float sharpen;
// Mood grade (GradeProfiles): matrix rows, lift, 1/gamma, gain, tint
uniform vec3 gradeR;
uniform vec3 gradeG;
uniform vec3 gradeB;
uniform vec3 gradeLift;
uniform vec3 gradeGammaInv;
uniform vec3 gradeGain;
uniform vec3 gradeTint;
// x: saturation, y: contrast, z: exposure multiplier
uniform vec3 gradeShape;
// Vignette. x: amount, y: inner radius, z: outer radius, w: roundness (1 = circle)
uniform vec4 vignette;
// Multiplies the picture at full vignette (a dark tint, so edges keep detail)
uniform vec3 vignetteColor;
uniform float aspect;
// Extra blur towards the edges, as a share of the maximum blur
uniform float edgeBlur;
// Spotlight. spot: x amount (0 = off). spotBox: xy centre (world x, z), zw half size.
// spotEdge: x soft edge (world units), y top (world height above which counts as outside), z height softness.
// spotLook: x brightness kept outside, y saturation outside, z extra blur outside (share of the maximum), w inside gain
uniform vec4 spot;
uniform vec4 spotBox;
uniform vec3 spotEdge;
uniform vec4 spotLook;
uniform vec3 spotTint;
// Shade field. shade: x amount (0 = off), y top (world height), z brightness kept in the dark, w brightness kept unseen.
// shadeBox: xy the field's corner (world x, z), zw its size. shadeTint: rgb the dark's tint, w saturation kept unseen.
uniform vec4 shade;
uniform vec4 shadeBox;
uniform vec4 shadeTint;
uniform sampler2D shadeMap;

// 0 inside the vignette's inner radius, 1 past its outer radius
float edgeOf(vec2 uv) {
  vec2 q = (uv - 0.5) * 2.0;
  q.x *= mix(1.0, aspect, vignette.w);
  return smoothstep(vignette.y, vignette.z, length(q));
}
uniform sampler2D lutA;
uniform sampler2D lutB;
uniform vec2 lutAmounts;

// A 16x16x16 lookup table laid out as a 256x16 strip (blue slices left to right).
// Returns the two slices' coordinates (xy, zw); the blend between them goes in t.
// (No sampler parameter: WebGPU's GLSL path cannot pass samplers to functions.)
vec4 lutCoords(vec3 c, out float t) {
  c = clamp(c, 0.0, 1.0);
  float b = c.b * 15.0;
  float s0 = floor(b);
  float s1 = min(s0 + 1.0, 15.0);
  float y = (c.g * 15.0 + 0.5) / 16.0;
  t = b - s0;
  return vec4((s0 * 16.0 + c.r * 15.0 + 0.5) / 256.0, y, (s1 * 16.0 + c.r * 15.0 + 0.5) / 256.0, y);
}

float sceneDepth(vec2 uv) {
  float z = textureLod(depthSampler, uv, 0.0).r;
  if (useExtraDepth > 0.5) {
    float e = textureLod(extraDepthSampler, uv, 0.0).r;
    if (e > 0.0 && (z <= 0.0 || e < z)) z = e;
  }
  // 0 is the clear value: nothing drawn (sky)
  return z <= 0.0 ? focus.w : min(z, focus.w);
}

float blurOf(float z) {
  // Nearer than focus blurs faster: the soft foreground of a miniature photo
  float d = (z < focus.x ? (focus.x - z) * shape.y : z - focus.x) - focus.y;
  return clamp(d / focus.z, 0.0, 1.0) * maxBlur;
}

${CONE_LIGHT_GLSL}

// How far outside the spotlight's box a pixel is: 0 inside, 1 past the soft edge (and the sky)
float spotOutside(float z) {
  if (z >= focus.w) return 1.0;
  vec3 ray = vec3((vUV.x * 2.0 - 1.0) * viewScale.x, (vUV.y * 2.0 - 1.0) * viewScale.y, 1.0);
  vec3 world = (invView * vec4(ray * z, 1.0)).xyz;
  vec2 q = abs(world.xz - spotBox.xy) - spotBox.zw;
  float d = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0);
  float side = smoothstep(0.0, max(1.0, spotEdge.x), d);
  float up = smoothstep(spotEdge.y, spotEdge.y + max(1.0, spotEdge.z), world.y);
  return max(side, up);
}

void main(void) {
  float z = sceneDepth(vUV);
  float edge = edgeOf(vUV);
  float spotOut = spot.x > 0.0 ? spotOutside(z) * spot.x : 0.0;
  float radius = max(max(blurOf(z), edge * edgeBlur * maxBlur), spotOut * spotLook.z * maxBlur);
  vec3 color = textureLod(textureSampler, vUV, 0.0).rgb;

  if (sharpen > 0.0) {
    // Unsharp mask: push each pixel away from its surroundings. Bright shapes
    // gain a soft dark rim against darker ground, the crisp look of a sharpened
    // photo. Fades out as depth of field takes over.
    vec2 o = texelSize * 1.5;
    vec3 around = (textureLod(textureSampler, vUV + vec2(o.x, o.y), 0.0).rgb + textureLod(textureSampler, vUV + vec2(-o.x, o.y), 0.0).rgb
      + textureLod(textureSampler, vUV + vec2(o.x, -o.y), 0.0).rgb + textureLod(textureSampler, vUV - o, 0.0).rgb) * 0.25;
    color = max(vec3(0.0), color + (color - around) * sharpen * (1.0 - clamp(radius / 2.0, 0.0, 1.0)));
  }

  if (radius > 0.5) {
    vec3 sum = color;
    float weight = 1.0;
    const int TAPS = 32;
    float taps = clamp(dofTaps, 4.0, float(TAPS));
    for (int i = 0; i < TAPS; i++) {
      if (float(i) >= taps) break;
      float fi = float(i) + 0.5;
      float r = sqrt(fi / taps) * radius;
      float a = fi * 2.39996323;
      vec2 uv = vUV + vec2(cos(a), sin(a)) * r * texelSize;
      float zs = sceneDepth(uv);
      // Behind us: always part of our blur. In front: only if its own blur reaches us.
      float w = zs >= z - 1.0 ? 1.0 : smoothstep(r - 1.0, r + 1.0, blurOf(zs));
      sum += textureLod(textureSampler, uv, 0.0).rgb * w;
      weight += w;
    }
    color = sum / weight;
  }

  // A hand-held lamp (off unless its strength is set): lit before mist and grade, as a real light would be
  color = coneLit(color, z, vUV);

  float behind = max(0.0, z - mist.y);
  float fog = (1.0 - exp(-behind * mist.x / focus.x)) * mist.z;
  if (z >= focus.w) fog = mist.z * skyMist;
  color = mix(color, mistColor, fog);

  if (haze.x > 0.0) {
    vec3 ray = vec3((vUV.x * 2.0 - 1.0) * viewScale.x, (vUV.y * 2.0 - 1.0) * viewScale.y, 1.0);
    vec3 world = (invView * vec4(ray * z, 1.0)).xyz;
    vec3 dir = normalize((invView * vec4(ray, 0.0)).xyz);
    float low = z >= focus.w ? 0.0 : exp(-max(0.0, world.y - haze.y) / max(1.0, haze.z));
    // Builds behind the focus, so what the camera looks at stays clear
    float far = 1.0 - exp(-max(0.0, z - focus.x * 0.8) * haze.w / focus.x);
    float glow = pow(max(0.0, dot(dir, sunGlow.xyz)), 5.0) * sunGlow.w;
    float h = clamp(haze.x * low * far * (1.0 + glow), 0.0, 1.0);
    color = mix(color, hazeColor * (1.0 + glow), h);
  }

  float luma = dot(color, vec3(0.2126, 0.7152, 0.0722));
  color = max(vec3(0.0), mix(vec3(luma), color, grade.x));
  vec3 tone = mix(shadowTint, highlightTint, smoothstep(0.05, 0.6, luma));
  color *= mix(vec3(1.0), tone, grade.y);
  // Photographic contrast in linear light: a power curve pivoting on mid grey
  color = 0.18 * pow(max(color, vec3(0.0)) / 0.18, vec3(shape.x));

  // Mood grade
  color = vec3(dot(gradeR, color), dot(gradeG, color), dot(gradeB, color)) * gradeShape.z;
  color = max(color * gradeGain + gradeLift * (1.0 - clamp(color, 0.0, 1.0)), vec3(0.0));
  color = pow(color, gradeGammaInv);
  float gl = dot(color, vec3(0.2126, 0.7152, 0.0722));
  color = max(vec3(0.0), mix(vec3(gl), color, gradeShape.x)) * gradeTint;
  color = 0.18 * pow(max(color, vec3(0.0)) / 0.18, vec3(gradeShape.y));
  float lt;
  if (lutAmounts.x > 0.0) {
    vec4 lc = lutCoords(color, lt);
    color = mix(color, mix(textureLod(lutA, lc.xy, 0.0).rgb, textureLod(lutA, lc.zw, 0.0).rgb, lt), lutAmounts.x);
  }
  if (lutAmounts.y > 0.0) {
    vec4 lc = lutCoords(color, lt);
    color = mix(color, mix(textureLod(lutB, lc.xy, 0.0).rgb, textureLod(lutB, lc.zw, 0.0).rgb, lt), lutAmounts.y);
  }

  if (vignette.x > 0.0) color = mix(color, color * vignetteColor, clamp(edge * vignette.x, 0.0, 1.0));

  if (spot.x > 0.0) {
    float sl = dot(color, vec3(0.2126, 0.7152, 0.0722));
    vec3 outside = mix(vec3(sl), color, spotLook.y) * spotLook.x * spotTint;
    vec3 inside = color * mix(1.0, spotLook.w, spot.x);
    color = mix(inside, outside, clamp(spotOut, 0.0, 1.0));
  }

  // Sampled outside any branch (WebGPU); the field's texel centres are the cells'
  vec3 shadeRay = vec3((vUV.x * 2.0 - 1.0) * viewScale.x, (vUV.y * 2.0 - 1.0) * viewScale.y, 1.0);
  vec3 shadeWorld = (invView * vec4(shadeRay * z, 1.0)).xyz;
  vec2 shadeUV = (shadeWorld.xz - shadeBox.xy) / max(vec2(1.0), shadeBox.zw);
  vec4 field = textureLod(shadeMap, clamp(shadeUV, 0.0, 1.0), 0.0);
  float inField = step(0.0, shadeUV.x) * step(shadeUV.x, 1.0) * step(0.0, shadeUV.y) * step(shadeUV.y, 1.0)
    * step(shadeWorld.y, shade.y) * step(z, focus.w - 1.0);
  float shadeOn = clamp(shade.x, 0.0, 1.0) * inField;
  if (shadeOn > 0.0) {
    color = mix(color, color * shadeTint.rgb * shade.z, field.r * shadeOn);
    float fl = dot(color, vec3(0.2126, 0.7152, 0.0722));
    color = mix(color, mix(vec3(fl), color, shadeTint.w) * shade.w, field.g * shadeOn);
  }

  if (grain.x > 0.0) {
    // Per-pixel, per-frame noise, strongest in the midtones and gone in the highlights
    float n = fract(sin(dot(floor(gl_FragCoord.xy) + grain.y * vec2(17.31, 41.13), vec2(12.9898, 78.233))) * 43758.5453);
    float l = dot(color, vec3(0.2126, 0.7152, 0.0722));
    color *= 1.0 + (n - 0.5) * grain.x * (1.0 - smoothstep(0.35, 1.4, l));
  }

  gl_FragColor = vec4(color, 1.0);
}
`;

export interface DioramaPostProcessSettings {
  /** Maximum blur radius in pixels at 720 lines (scaled with the screen). 0 turns depth of field off. */
  blur: number;
  /** Depth of field samples per pixel, 4 to 32: fewer is cheaper and a little grainier. */
  taps: number;
  /** Half width of the sharp band, as a share of the focus distance. */
  focusBand: number;
  /** Distance from the band's edge to full blur, as a share of the focus distance. */
  falloff: number;
  /** Mist density per focus distance behind the start; 0 turns it off. */
  mistDensity: number;
  /** Where mist starts, as a share of the focus distance. */
  mistStart: number;
  /** Most mist a pixel can get (0..1). */
  mistMax: number;
  mistColor: Color3;
  /** How much of the most mist the sky gets (0 keeps the sky clear). */
  skyMist: number;
  saturation: number;
  /** Split tone strength: cool shadows, warm highlights (0 = none). */
  splitTone: number;
  /** Contrast around mid grey: 1 = none, above 1 deepens shadows and lifts highlights. */
  contrast: number;
  /** Blur in front of the focus grows this much faster than behind it. */
  nearBlur: number;
  /** Split tone colours for dark and bright pixels. */
  shadowTint: Color3;
  highlightTint: Color3;
  /** Height haze amount (0 = off). */
  hazeAmount: number;
  /** World height where the haze is thickest. */
  hazeBase: number;
  /** Height over which the haze thins to a third, world units. */
  hazeHeight: number;
  /** How fast the haze builds with distance, per focus distance. */
  hazeDistance: number;
  hazeColor: Color3;
  /** Direction the sunlight travels (pointing down), for the haze's glow towards the sun. */
  sunDirection: Vector3;
  /** How much brighter and thicker the haze gets looking towards the sun. */
  sunGlow: number;
  /**
   * Depth ranges (sharp band, falloff, mist and haze build-up) are shares of
   * the focus distance times this. A narrower lens sits farther back for the
   * same framing; passing tan(fov/2) / tan(reference/2) keeps the ranges the
   * same in world units, so the look holds when the lens changes.
   */
  lens: number;
  /** Film grain strength (0 = off). */
  grain: number;
  /** Unsharp mask on the in-focus picture (0 = off). */
  sharpen: number;
  /** The blended mood grade (see GradeProfiles); neutral when left out. */
  grade?: GradeState;
  /** Lookup tables for `grade.luts`, in the same order. */
  lutTextures?: (BaseTexture | null)[];
  /**
   * Vignette: how much of the tint applies at the edges (0..1), inner and
   * outer radius (1 = edge middle), roundness (1 = circle), and the tint the
   * picture is multiplied by there (never black, so edges keep detail).
   */
  vignette: number;
  vignetteInner: number;
  vignetteOuter: number;
  vignetteRoundness: number;
  vignetteColor: Color3;
  /** Extra blur towards the vignette's edges, as a share of `blur` (0 = none). */
  edgeBlur: number;
  /**
   * Spotlight on a box of ground, for a stage such as a fight board: how
   * much of the effect applies (0 = off). Outside the box, the picture keeps
   * `spotDim` of its brightness and `spotSaturation` of its colour, takes
   * `spotTint`, and blurs by `spotBlur` (a share of `blur`); inside it is
   * multiplied by `spotGain`. Anything higher than `spotTop` counts as
   * outside, so roofs and walls rising over the box fade too.
   */
  spot: number;
  /** World x and z of the box's centre (y unused). */
  spotCentre: Vector3;
  /** Half the box's size along world x and z. */
  spotHalfX: number;
  spotHalfZ: number;
  /** Soft edge, world units. */
  spotSoft: number;
  /** World height above which counts as outside, and its softness. */
  spotTop: number;
  spotTopSoft: number;
  spotDim: number;
  spotSaturation: number;
  spotBlur: number;
  spotGain: number;
  spotTint: Color3;
  /**
   * Shade field over a box of ground (see the class note): how much applies
   * (0 = off), the field (R dark, G unseen; null = off), its corner and size
   * in world x and z, the height above which nothing is shaded, what the
   * dark keeps (brightness, tint) and what the unseen keeps (brightness,
   * saturation).
   */
  shade: number;
  shadeMap: BaseTexture | null;
  shadeOriginX: number;
  shadeOriginZ: number;
  shadeSizeX: number;
  shadeSizeZ: number;
  shadeTop: number;
  shadeDark: number;
  shadeDarkTint: Color3;
  shadeFog: number;
  shadeFogSaturation: number;
  /** A hand-held cone light (PixelConeLight); off while its strength is 0. */
  cone: ConeLightSettings;
}

export const DEFAULT_PASS_SETTINGS: DioramaPostProcessSettings = {
  blur: 7,
  taps: 32,
  focusBand: 0.06,
  falloff: 0.3,
  mistDensity: 0.6,
  mistStart: 1.0,
  mistMax: 0.45,
  mistColor: new Color3(0.78, 0.84, 0.92),
  skyMist: 1,
  saturation: 1.15,
  splitTone: 0.6,
  contrast: 1,
  nearBlur: 1,
  shadowTint: new Color3(0.92, 0.97, 1.08),
  highlightTint: new Color3(1.07, 1.0, 0.9),
  hazeAmount: 0,
  hazeBase: 0,
  hazeHeight: 60,
  hazeDistance: 1,
  hazeColor: new Color3(0.9, 0.86, 0.78),
  sunDirection: new Vector3(0, -1, 0),
  sunGlow: 1,
  lens: 1,
  grain: 0,
  sharpen: 0,
  vignette: 0,
  vignetteInner: 0.6,
  vignetteOuter: 1.5,
  vignetteRoundness: 0.3,
  vignetteColor: new Color3(0.32, 0.27, 0.24),
  edgeBlur: 0,
  spot: 0,
  spotCentre: new Vector3(0, 0, 0),
  spotHalfX: 240,
  spotHalfZ: 240,
  spotSoft: 96,
  spotTop: 1e6,
  spotTopSoft: 64,
  spotDim: 0.35,
  spotSaturation: 0.25,
  spotBlur: 0.6,
  spotGain: 1,
  spotTint: new Color3(0.85, 0.9, 1.05),
  shade: 0,
  shadeMap: null,
  shadeOriginX: 0,
  shadeOriginZ: 0,
  shadeSizeX: 1,
  shadeSizeZ: 1,
  shadeTop: 1e6,
  shadeDark: 0.1,
  shadeDarkTint: new Color3(0.6, 0.72, 1.0),
  shadeFog: 0.015,
  shadeFogSaturation: 0,
  cone: DEFAULT_CONE_LIGHT,
};

export class DioramaPostProcess {
  private postProcess: PostProcess | null = null;
  private depth: DepthRenderer | null = null;
  /** More depth to merge into the scene's (camera-space Z, 0 = empty): models a pixel layer drew, so mist and blur see them. */
  extraDepth: (() => BaseTexture | null) | null = null;

  /** The scene depth this pass reads (camera-space Z, 0 where nothing is drawn), while it is on. */
  get depthMap(): RenderTargetTexture | null {
    return this.depth?.getDepthMap() ?? null;
  }
  /** Relative precision of `depthMap`'s values (one step, as a share of the value). */
  depthPrecision = 1e-6;
  /** Meshes to leave out of `depthMap` (for example stand-ins drawn over a real model). */
  skipDepth: ((mesh: AbstractMesh) => boolean) | null = null;
  private readonly settings: DioramaPostProcessSettings;
  private readonly invView = new Matrix();
  private frame = 0;
  private blankTexture: RawTexture | null = null;

  /** A 1x1 texture for unused LUT slots, so the samplers are always bound. */
  private blank(): RawTexture {
    this.blankTexture ??= RawTexture.CreateRGBATexture(new Uint8Array([0, 0, 0, 255]), 1, 1, this.scene, false);
    return this.blankTexture;
  }

  /**
   * @param focusDistance Camera-space distance to keep sharp, read every frame
   *        (the orbit camera's radius: the distance to what it looks at).
   */
  constructor(
    private readonly scene: Scene,
    private readonly camera: Camera,
    private readonly focusDistance: () => number,
    settings: Partial<DioramaPostProcessSettings> = {},
  ) {
    this.settings = { ...DEFAULT_PASS_SETTINGS, ...settings };
    // Its own lamp: callers move the position and direction in place
    const cone = this.settings.cone;
    this.settings.cone = { ...cone, position: cone.position.clone(), direction: cone.direction.clone() };
    Effect.ShadersStore.dioramaPostProcessFragmentShader = FRAGMENT;
  }

  get enabled(): boolean {
    return this.postProcess !== null;
  }

  get current(): Readonly<DioramaPostProcessSettings> {
    return this.settings;
  }

  set(partial: Partial<DioramaPostProcessSettings>): void {
    Object.assign(this.settings, partial);
  }

  enable(): void {
    if (this.postProcess) return;
    const engine = this.scene.getEngine();
    const caps = engine.getCaps();
    // Full float where it renders: edge tests (ink) take second differences of it
    const type = caps.textureFloatRender
      ? Constants.TEXTURETYPE_FLOAT
      : caps.textureHalfFloatRender
        ? Constants.TEXTURETYPE_HALF_FLOAT
        : Constants.TEXTURETYPE_UNSIGNED_BYTE;
    this.depthPrecision =
      type === Constants.TEXTURETYPE_FLOAT ? 1e-6 : type === Constants.TEXTURETYPE_HALF_FLOAT ? 1 / 1024 : 1 / 255;

    // Camera-space Z, cleared to 0 where nothing is drawn. Point sampling: a
    // filtered depth would blend a near edge into the far plane.
    const depth = new DepthRenderer(
      this.scene,
      type,
      this.camera,
      false,
      Constants.TEXTURE_NEAREST_SAMPLINGMODE,
      true,
      "diorama-depth",
    );
    const map = depth.getDepthMap();
    filterRenderList(
      map,
      (mesh) =>
        mesh.isVisible && mesh.isEnabled() && !mesh.material?.needAlphaBlendingForMesh(mesh) && !this.skipDepth?.(mesh),
    );
    this.camera.customRenderTargets.push(map);
    this.depth = depth;

    const pass = new PostProcess(
      "dioramaPostProcess",
      "dioramaPostProcess",
      [
        "texelSize",
        "focus",
        "maxBlur",
        "dofTaps",
        "mistColor",
        "mist",
        "grade",
        "shape",
        "shadowTint",
        "highlightTint",
        "skyMist",
        "haze",
        "hazeColor",
        "sunGlow",
        "invView",
        "viewScale",
        "grain",
        "sharpen",
        "gradeR",
        "gradeG",
        "gradeB",
        "gradeLift",
        "gradeGammaInv",
        "gradeGain",
        "gradeTint",
        "gradeShape",
        "vignette",
        "vignetteColor",
        "edgeBlur",
        "aspect",
        "lutAmounts",
        "useExtraDepth",
        "spot",
        "spotBox",
        "spotEdge",
        "spotLook",
        "spotTint",
        "shade",
        "shadeBox",
        "shadeTint",
        ...CONE_LIGHT_UNIFORMS,
      ],
      ["depthSampler", "extraDepthSampler", "lutA", "lutB", "shadeMap"],
      1.0,
      this.camera,
      Constants.TEXTURE_BILINEAR_SAMPLINGMODE,
      engine,
      false,
      undefined,
      // Keep the HDR frame's precision, as SHAG's own passes do
      Constants.TEXTURETYPE_HALF_FLOAT,
    );
    pass.onApply = (effect) => {
      const s = this.settings;
      const f = Math.max(1, this.focusDistance());
      const height = pass.height || engine.getRenderHeight();
      effect.setFloat2("texelSize", 1 / (pass.width || engine.getRenderWidth()), 1 / height);
      // The ranges, in world units, scaled by the lens
      const r = f * Math.max(0.01, s.lens);
      effect.setFloat4("focus", f, s.focusBand * r, Math.max(1, s.falloff * r), this.camera.maxZ || 1e6);
      effect.setFloat("maxBlur", Math.max(0, s.blur) * (height / 720));
      effect.setFloat("dofTaps", s.taps);
      effect.setColor3("mistColor", s.mistColor);
      // The shader divides mist and haze build-up by the focus distance: hand it the lens-scaled range instead
      effect.setFloat3(
        "mist",
        Math.max(0, s.mistDensity) * (f / r),
        f - (1 - s.mistStart) * r,
        Math.min(1, Math.max(0, s.mistMax)),
      );
      effect.setFloat2("grade", s.saturation, s.splitTone);
      effect.setFloat2("shape", Math.max(0.1, s.contrast), Math.max(0, s.nearBlur));
      effect.setColor3("shadowTint", s.shadowTint);
      effect.setFloat("skyMist", Math.max(0, s.skyMist));
      effect.setColor3("highlightTint", s.highlightTint);
      effect.setTexture("depthSampler", map);
      // Every sampler must be bound (WebGPU): without extra depth, bind the scene's again, unused
      const extraDepth = this.extraDepth?.() ?? null;
      effect.setTexture("extraDepthSampler", extraDepth ?? map);
      effect.setFloat("useExtraDepth", extraDepth ? 1 : 0);
      effect.setFloat4(
        "haze",
        Math.max(0, s.hazeAmount),
        s.hazeBase,
        s.hazeHeight,
        Math.max(0, s.hazeDistance) * (f / r),
      );
      effect.setColor3("hazeColor", s.hazeColor);
      const toSun = s.sunDirection.normalizeToNew().scaleInPlace(-1);
      effect.setFloat4("sunGlow", toSun.x, toSun.y, toSun.z, Math.max(0, s.sunGlow));
      this.camera.getViewMatrix().invertToRef(this.invView);
      effect.setMatrix("invView", this.invView);
      const tanY = Math.tan((this.camera.fov || 0.8) / 2);
      effect.setFloat2("viewScale", tanY * ((pass.width || engine.getRenderWidth()) / height), tanY);
      const g = s.grade ?? NEUTRAL;
      const m = g.matrix;
      effect.setFloat3("gradeR", m[0], m[1], m[2]);
      effect.setFloat3("gradeG", m[3], m[4], m[5]);
      effect.setFloat3("gradeB", m[6], m[7], m[8]);
      effect.setFloat3("gradeLift", g.lift[0], g.lift[1], g.lift[2]);
      const inv = (x: number) => 1 / Math.max(0.05, x);
      effect.setFloat3("gradeGammaInv", inv(g.gamma[0]), inv(g.gamma[1]), inv(g.gamma[2]));
      effect.setFloat3("gradeGain", g.gain[0], g.gain[1], g.gain[2]);
      effect.setFloat3("gradeTint", g.tint[0], g.tint[1], g.tint[2]);
      effect.setFloat3("gradeShape", Math.max(0, g.saturation), Math.max(0.1, g.contrast), 2 ** g.exposure);
      // The profile's vignette adds to the base one and pulls its colour
      const extra = Math.max(0, g.vignette);
      const total = Math.max(0, s.vignette) + extra;
      const share = total > 0 ? extra / total : 0;
      const vc = s.vignetteColor;
      effect.setFloat4("vignette", total, s.vignetteInner, s.vignetteOuter, s.vignetteRoundness);
      effect.setFloat3(
        "vignetteColor",
        vc.r + (g.vignetteColor[0] - vc.r) * share,
        vc.g + (g.vignetteColor[1] - vc.g) * share,
        vc.b + (g.vignetteColor[2] - vc.b) * share,
      );
      effect.setFloat("edgeBlur", Math.max(0, s.edgeBlur));
      effect.setFloat4("spot", Math.min(1, Math.max(0, s.spot)), 0, 0, 0);
      effect.setFloat4("spotBox", s.spotCentre.x, s.spotCentre.z, Math.max(1, s.spotHalfX), Math.max(1, s.spotHalfZ));
      effect.setFloat3("spotEdge", Math.max(1, s.spotSoft), s.spotTop, Math.max(1, s.spotTopSoft));
      effect.setFloat4("spotLook", s.spotDim, s.spotSaturation, Math.max(0, s.spotBlur), Math.max(0, s.spotGain));
      effect.setColor3("spotTint", s.spotTint);
      const shadeMap = s.shadeMap?.isReady() ? s.shadeMap : null;
      effect.setTexture("shadeMap", shadeMap ?? this.blank());
      effect.setFloat4("shade", shadeMap ? Math.max(0, s.shade) : 0, s.shadeTop, s.shadeDark, s.shadeFog);
      effect.setFloat4("shadeBox", s.shadeOriginX, s.shadeOriginZ, s.shadeSizeX, s.shadeSizeZ);
      effect.setFloat4("shadeTint", s.shadeDarkTint.r, s.shadeDarkTint.g, s.shadeDarkTint.b, s.shadeFogSaturation);
      effect.setFloat("aspect", (pass.width || engine.getRenderWidth()) / height);
      const luts = s.lutTextures ?? [];
      const lutA = luts[0] ?? null;
      const lutB = luts[1] ?? null;
      effect.setTexture("lutA", lutA ?? this.blank());
      effect.setTexture("lutB", lutB ?? this.blank());
      effect.setFloat2(
        "lutAmounts",
        lutA?.isReady() ? (g.luts[0]?.amount ?? 0) : 0,
        lutB?.isReady() ? (g.luts[1]?.amount ?? 0) : 0,
      );
      this.frame = (this.frame + 1) % 997;
      effect.setFloat2("grain", Math.max(0, s.grain), this.frame);
      effect.setFloat("sharpen", Math.max(0, s.sharpen));
      applyConeLight(effect, s.cone, this.camera.getViewMatrix(), height);
    };
    this.postProcess = pass;
    // The pipeline must be rebuilt on top of a pass attached behind its back
    PostProcessingManager.getInstance().rebuild();
  }

  /**
   * Make the pass and its depth map anew (when on). On WebGPU's
   * non-compatibility mode the depth map was seen to keep an old frame after
   * the scene's meshes changed in bulk; a fresh one draws again.
   */
  refresh(): void {
    if (!this.postProcess) return;
    this.disable();
    this.enable();
  }

  disable(): void {
    if (!this.postProcess) return;
    this.postProcess.dispose(this.camera);
    this.postProcess = null;
    if (this.depth) {
      const map = this.depth.getDepthMap();
      const index = this.camera.customRenderTargets.indexOf(map);
      if (index >= 0) this.camera.customRenderTargets.splice(index, 1);
      this.depth.dispose();
      this.depth = null;
    }
    PostProcessingManager.getInstance().rebuild();
  }
}
