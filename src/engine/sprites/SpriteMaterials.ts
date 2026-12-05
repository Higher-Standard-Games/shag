/**
 * The two Babylon materials every pixel sprite system builds: the sprite
 * itself (unlit, alpha-tested cut-out, two-sided) and its blob shadow on the
 * ground (the same cut-out, black, blended over the floor without writing
 * depth). LitSprite, LitSpriteBatch, StackedSprite and StackBatch share them.
 */

import { Material } from "@babylonjs/core/Materials/material";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import type { Texture } from "@babylonjs/core/Materials/Textures/texture";
import { Color3 } from "@babylonjs/core/Maths/math.color";
import type { Scene } from "@babylonjs/core/scene";

/** A sheet of equal frames, row-major (scatter items, critters). */
export interface FrameSheet {
  texture: Texture;
  frameWidth: number;
  frameHeight: number;
  columns: number;
  rows: number;
}

/**
 * Fragment shader of the billboard batches drawn from a FrameSheet: the
 * frame's texel, cut out at half alpha, times the vertex light and `exposure`.
 */
export const FRAME_SHEET_FRAGMENT = `
precision highp float;
varying vec2 vUV;
varying vec3 vLight;
uniform sampler2D sheet;
uniform float exposure;
void main(void) {
  vec4 texel = texture2D(sheet, vUV);
  if (texel.a < 0.5) discard;
  gl_FragColor = vec4(texel.rgb * vLight * exposure, 1.0);
}
`;

/** Unlit, alpha-tested, two-sided: the colour is the texture times `emissiveColor` (white). */
export function cutoutMaterial(name: string, texture: Texture, scene: Scene): StandardMaterial {
  const material = new StandardMaterial(name, scene);
  material.diffuseTexture = texture;
  texture.hasAlpha = true;
  // Needed for the alpha test to read the texture's alpha (DIFFUSEHASALPHA)
  material.useAlphaFromDiffuseTexture = true;
  material.transparencyMode = Material.MATERIAL_ALPHATEST;
  material.alphaCutOff = 0.5;
  material.backFaceCulling = false;
  material.disableLighting = true;
  material.diffuseColor = Color3.Black();
  material.specularColor = Color3.Black();
  material.ambientColor = Color3.Black();
  material.emissiveColor = new Color3(1, 1, 1);
  return material;
}

/** The blob shadow: the texture's cut-out in black, blended (its `alpha` is the opacity), no depth write. */
export function shadowMaterial(name: string, texture: Texture, scene: Scene): StandardMaterial {
  const shade = new StandardMaterial(name, scene);
  shade.diffuseTexture = texture;
  shade.useAlphaFromDiffuseTexture = true;
  shade.transparencyMode = Material.MATERIAL_ALPHATESTANDBLEND;
  shade.alphaCutOff = 0.5;
  shade.backFaceCulling = false;
  shade.disableLighting = true;
  shade.disableDepthWrite = true;
  shade.zOffset = -2;
  shade.diffuseColor = Color3.Black();
  shade.specularColor = Color3.Black();
  shade.emissiveColor = Color3.Black();
  shade.ambientColor = Color3.Black();
  return shade;
}
