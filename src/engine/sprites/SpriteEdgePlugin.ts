/**
 * Edge shading for pixel-art sprites: a dark outline and a rim light.
 *
 * Outline: an opaque art pixel next to a see-through one (in the four
 * neighbouring texels) is darkened, so every sprite gets the dark one-pixel
 * edge that hand-drawn sprites have, whatever the art.
 *
 * Rim light: the light's direction is projected onto the sprite's own plane
 * (art-texel space: right and up), and an opaque pixel whose neighbour one or
 * two texels towards the light is see-through is lit by the rim colour, mixed
 * from its own colour and white. With the light behind the figure, its hair
 * and shoulders glow along the top and the lit side, the back-lit look of
 * HD-2D scenes. Where the rim lights an edge, the outline gives way.
 *
 * Pixel-art anti-aliasing ("sharp bilinear"): with the sheet sampled
 * bilinear, the texture coordinate is pushed to the middle of its texel
 * except within one screen pixel of a texel's border, where it blends. Art
 * pixels then stay square and hard at any screen size, but no art pixel
 * comes out a screen pixel wider than its neighbour (what plain nearest
 * sampling does at 1.6 or 4.3 screen pixels per art pixel), so edges do not
 * crawl as a sprite moves.
 *
 * All of it works on the sprite sheet itself, so it needs nothing from the art.
 * Off until attached; `LitSprite.setEdges` attaches and updates it.
 *
 * Thin-instanced sprites (`LitSpriteBatch`) carry their own rim: a mesh with
 * the `spriteRimInstance` and `spriteRimDirInstance` instance attributes reads the rim colour
 * and direction from them instead of the uniforms, which then hold only the
 * outline, texel size and anti-aliasing shared by every instance.
 */

import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine";
import type { Material } from "@babylonjs/core/Materials/material";
import type { MaterialDefines } from "@babylonjs/core/Materials/materialDefines";
import { MaterialPluginBase } from "@babylonjs/core/Materials/materialPluginBase";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage";
import type { UniformBuffer } from "@babylonjs/core/Materials/uniformBuffer";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import type { SubMesh } from "@babylonjs/core/Meshes/subMesh";
import type { Scene } from "@babylonjs/core/scene";

export interface SpriteEdgeState {
  /** Outline darkness, 0 = off, 1 = black. */
  outline: number;
  /** One texel of the sheet, in UV units. */
  texelU: number;
  texelV: number;
  /** Rim colour times strength (0 = off), already scaled by the light. */
  rimR: number;
  rimG: number;
  rimB: number;
  /** Light direction on the sprite's plane, in texels (right, up); normalised. */
  dirU: number;
  dirV: number;
  /** Pixel-art anti-aliasing on (needs the sheet sampled bilinear). */
  pixelAA: boolean;
}

/** Per-instance rim colour (rgb) and rim direction (texel offsets in xy) of a thin-instanced sprite (named apart from the uniforms, which WebGL2 declares in the vertex shader too). */
export const SPRITE_RIM_KIND = "spriteRimInstance";
export const SPRITE_RIM_DIR_KIND = "spriteRimDirInstance";

export class SpriteEdgePlugin extends MaterialPluginBase {
  static readonly NAME = "SpriteEdge";

  readonly state: SpriteEdgeState = {
    outline: 0,
    texelU: 1 / 256,
    texelV: 1 / 256,
    rimR: 0,
    rimG: 0,
    rimB: 0,
    dirU: 0,
    dirV: 1,
    pixelAA: false,
  };

  constructor(material: Material) {
    super(material, SpriteEdgePlugin.NAME, 300, { SPRITE_EDGE: false, SPRITE_EDGE_INSTANCED: false }, true, false);
    this.registerForExtraEvents = true;
    this._enable(true);
  }

  override getClassName(): string {
    return "SpriteEdgePlugin";
  }

  override isCompatible(language: ShaderLanguage): boolean {
    return language === ShaderLanguage.GLSL || language === ShaderLanguage.WGSL;
  }

  override prepareDefines(defines: MaterialDefines): void {
    defines.SPRITE_EDGE = true;
  }

  override prepareDefinesBeforeAttributes(defines: MaterialDefines, _scene: Scene, mesh: AbstractMesh): void {
    defines.SPRITE_EDGE_INSTANCED = mesh.isVerticesDataPresent(SPRITE_RIM_KIND);
  }

  override getAttributes(attributes: string[], _scene: Scene, mesh: AbstractMesh): void {
    if (mesh.isVerticesDataPresent(SPRITE_RIM_KIND)) attributes.push(SPRITE_RIM_KIND, SPRITE_RIM_DIR_KIND);
  }

  override getUniforms(language?: ShaderLanguage) {
    return {
      ubo: [
        { name: "spriteEdgeParams", size: 4, type: "vec4" },
        { name: "spriteRim", size: 4, type: "vec4" },
        { name: "spriteRimDir", size: 4, type: "vec4" },
      ],
      fragment:
        language === ShaderLanguage.WGSL
          ? ""
          : "uniform vec4 spriteEdgeParams;\nuniform vec4 spriteRim;\nuniform vec4 spriteRimDir;\n",
    };
  }

  override hardBindForSubMesh(buffer: UniformBuffer, _scene: Scene, _engine: AbstractEngine, _subMesh: SubMesh): void {
    const s = this.state;
    buffer.updateFloat4("spriteEdgeParams", Math.max(0, Math.min(1, s.outline)), s.texelU, s.texelV, s.pixelAA ? 1 : 0);
    buffer.updateFloat4("spriteRim", Math.max(0, s.rimR), Math.max(0, s.rimG), Math.max(0, s.rimB), 0);
    buffer.updateFloat4("spriteRimDir", s.dirU * s.texelU, s.dirV * s.texelV, 0, 0);
  }

  override getCustomCode(shaderType: string, language?: ShaderLanguage): Record<string, string> | null {
    const wgsl = language === ShaderLanguage.WGSL;
    if (shaderType === "vertex") {
      return wgsl
        ? {
            CUSTOM_VERTEX_DEFINITIONS: `#ifdef SPRITE_EDGE_INSTANCED
attribute ${SPRITE_RIM_KIND}: vec4f;
attribute ${SPRITE_RIM_DIR_KIND}: vec4f;
varying vSpriteRim: vec4f;
varying vSpriteRimDir: vec4f;
#endif`,
            CUSTOM_VERTEX_MAIN_END: `#ifdef SPRITE_EDGE_INSTANCED
vertexOutputs.vSpriteRim = vertexInputs.${SPRITE_RIM_KIND};
vertexOutputs.vSpriteRimDir = vertexInputs.${SPRITE_RIM_DIR_KIND};
#endif`,
          }
        : {
            CUSTOM_VERTEX_DEFINITIONS: `#ifdef SPRITE_EDGE_INSTANCED
attribute vec4 ${SPRITE_RIM_KIND};
attribute vec4 ${SPRITE_RIM_DIR_KIND};
varying vec4 vSpriteRim;
varying vec4 vSpriteRimDir;
#endif`,
            CUSTOM_VERTEX_MAIN_END: `#ifdef SPRITE_EDGE_INSTANCED
vSpriteRim = ${SPRITE_RIM_KIND};
vSpriteRimDir = ${SPRITE_RIM_DIR_KIND};
#endif`,
          };
    }
    if (shaderType !== "fragment") return null;
    const literal = (code: string) => code.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (wgsl) {
      const babylon = "TEXRD(diffuseSampler,diffuseSamplerSampler,fragmentInputs.vDiffuseUV+uvOffset);";
      return {
        CUSTOM_FRAGMENT_DEFINITIONS: `#ifdef SPRITE_EDGE_INSTANCED
varying vSpriteRim: vec4f;
varying vSpriteRimDir: vec4f;
#endif
fn spPixelUV(uv: vec2f, params: vec4f) -> vec2f {
  if (params.w < 0.5) { return uv; }
  let size = 1.0 / params.yz;
  let t = uv * size;
  let seam = floor(t + 0.5);
  return (seam + clamp((t - seam) / max(fwidth(t), vec2f(1e-4)), vec2f(-0.5), vec2f(0.5))) / size;
}`,
        [`!${literal(babylon)}`]: `
#ifdef SPRITE_EDGE
TEXRD(diffuseSampler,diffuseSamplerSampler,spPixelUV(fragmentInputs.vDiffuseUV+uvOffset, uniforms.spriteEdgeParams));
#else
${babylon}
#endif`,
        CUSTOM_FRAGMENT_BEFORE_FOG: `
#if defined(SPRITE_EDGE) && defined(DIFFUSE)
{
  let seT = uniforms.spriteEdgeParams.yz;
  let seUV = (floor(fragmentInputs.vDiffuseUV / seT) + 0.5) * seT;
  let seA = textureSampleLevel(diffuseSampler, diffuseSamplerSampler, seUV, 0.0);
  let seEdge = select(0.0, 1.0, min(min(textureSampleLevel(diffuseSampler, diffuseSamplerSampler, seUV + vec2f(seT.x, 0.0), 0.0).a, textureSampleLevel(diffuseSampler, diffuseSamplerSampler, seUV - vec2f(seT.x, 0.0), 0.0).a), min(textureSampleLevel(diffuseSampler, diffuseSamplerSampler, seUV + vec2f(0.0, seT.y), 0.0).a, textureSampleLevel(diffuseSampler, diffuseSamplerSampler, seUV - vec2f(0.0, seT.y), 0.0).a)) < 0.5);
#ifdef SPRITE_EDGE_INSTANCED
  let seD = fragmentInputs.vSpriteRimDir.xy;
  let seRimColor = fragmentInputs.vSpriteRim.rgb;
#else
  let seD = uniforms.spriteRimDir.xy;
  let seRimColor = uniforms.spriteRim.rgb;
#endif
  let seRim = select(0.0, 1.0, textureSampleLevel(diffuseSampler, diffuseSamplerSampler, seUV + seD, 0.0).a < 0.5) + select(0.0, 0.5, textureSampleLevel(diffuseSampler, diffuseSamplerSampler, seUV + seD * 2.0, 0.0).a < 0.5);
  let seLit = min(1.0, seRim) * select(0.0, 1.0, dot(seRimColor, vec3f(1.0)) > 0.0);
  var seColor = color.rgb * (1.0 - uniforms.spriteEdgeParams.x * seEdge * (1.0 - seLit));
  seColor += seRimColor * mix(seA.rgb, vec3f(1.0), 0.35) * min(1.0, seRim);
  color = vec4f(seColor, color.a);
}
#endif
`,
      };
    }
    const babylon = "TEXRD(diffuseSampler,vDiffuseUV+uvOffset);";
    return {
      CUSTOM_FRAGMENT_DEFINITIONS: `#ifdef SPRITE_EDGE_INSTANCED
varying vec4 vSpriteRim;
varying vec4 vSpriteRimDir;
#endif
vec2 spPixelUV(vec2 uv, vec4 params) {
  if (params.w < 0.5) return uv;
  vec2 size = 1.0 / params.yz;
  vec2 t = uv * size;
  vec2 seam = floor(t + 0.5);
  return (seam + clamp((t - seam) / max(fwidth(t), vec2(1e-4)), -0.5, 0.5)) / size;
}`,
      [`!${literal(babylon)}`]: `
#ifdef SPRITE_EDGE
TEXRD(diffuseSampler,spPixelUV(vDiffuseUV+uvOffset, spriteEdgeParams));
#else
${babylon}
#endif`,
      CUSTOM_FRAGMENT_BEFORE_FOG: `
#if defined(SPRITE_EDGE) && defined(DIFFUSE)
{
  vec2 seT = spriteEdgeParams.yz;
  vec2 seUV = (floor(vDiffuseUV / seT) + 0.5) * seT;
  vec4 seA = texture2D(diffuseSampler, seUV);
  float seMin = min(min(texture2D(diffuseSampler, seUV + vec2(seT.x, 0.0)).a, texture2D(diffuseSampler, seUV - vec2(seT.x, 0.0)).a),
                    min(texture2D(diffuseSampler, seUV + vec2(0.0, seT.y)).a, texture2D(diffuseSampler, seUV - vec2(0.0, seT.y)).a));
  float seEdge = seMin < 0.5 ? 1.0 : 0.0;
#ifdef SPRITE_EDGE_INSTANCED
  vec2 seD = vSpriteRimDir.xy;
  vec3 seRimColor = vSpriteRim.rgb;
#else
  vec2 seD = spriteRimDir.xy;
  vec3 seRimColor = spriteRim.rgb;
#endif
  float seRim = (texture2D(diffuseSampler, seUV + seD).a < 0.5 ? 1.0 : 0.0) + (texture2D(diffuseSampler, seUV + seD * 2.0).a < 0.5 ? 0.5 : 0.0);
  float seLit = dot(seRimColor, vec3(1.0)) > 0.0 ? min(1.0, seRim) : 0.0;
  color.rgb *= 1.0 - spriteEdgeParams.x * seEdge * (1.0 - seLit);
  color.rgb += seRimColor * mix(seA.rgb, vec3(1.0), 0.35) * min(1.0, seRim);
}
#endif
`,
    };
  }
}
