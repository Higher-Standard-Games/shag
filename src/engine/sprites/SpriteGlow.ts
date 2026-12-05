/**
 * A soft drop shadow or glow behind a pixel-art sprite: the sprite's own
 * silhouette, grown by `size` art pixels, softened by `blur` and filled
 * with one colour.
 *
 * It is a second quad, a child of the sprite's quad (so it turns, flips and
 * stretches with it), a little larger and set a hair behind it. Its shader
 * reads the sprite's frame from the same texture and, for each pixel, finds
 * how far the nearest opaque art pixel is (rings of taps out to size +
 * blur); the glow fades from full at `size - blur/2` to nothing at
 * `size + blur/2`. The sprite writes depth, so it hides the glow where it
 * covers it, and the world hides both. `offsetX`/`offsetY` move it (a drop
 * shadow), `pulse` makes it breathe (highlights, pickups).
 *
 * Off unless a game creates one: `LitSprite.setGlow` is the usual way in.
 * Black by default, to set a figure off from the world; any colour works
 * for highlights.
 */

import { Constants } from "@babylonjs/core/Engines/constants";
import { Effect } from "@babylonjs/core/Materials/effect";
import { ShaderMaterial } from "@babylonjs/core/Materials/shaderMaterial";
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture";
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Vector2, Vector4 } from "@babylonjs/core/Maths/math.vector";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData";
import type { Scene } from "@babylonjs/core/scene";

export interface SpriteGlowSettings {
  /** Fill colour (black for a shadow). */
  color: Color3;
  /** Opacity at the silhouette, 0..1. */
  opacity: number;
  /** How far the glow reaches past the silhouette at full strength, art pixels. */
  size: number;
  /** Width of the soft edge, art pixels (0 = hard). */
  blur: number;
  /** Shift on the sprite's plane, art pixels (right, up): a drop shadow. */
  offsetX: number;
  offsetY: number;
  /** How much the opacity breathes, 0 = steady, 1 = fades fully out and back. */
  pulse: number;
  /** Breaths a second. */
  pulseRate: number;
}

export const DEFAULT_SPRITE_GLOW: SpriteGlowSettings = {
  color: new Color3(0, 0, 0),
  opacity: 0.5,
  size: 1,
  blur: 3,
  offsetX: 0,
  offsetY: 0,
  pulse: 0,
  pulseRate: 1,
};

/** The farthest a glow reaches past the silhouette, art pixels (size + blur/2). */
export const SPRITE_GLOW_MAX_REACH = 12;

/** What the glow follows: the sprite's quad and frame. */
export interface SpriteGlowHost {
  /** The sprite's quad: standing on its bottom edge at the origin, facing -Z. */
  mesh: Mesh;
  texture: BaseTexture;
  /** Quad size in local units. */
  width: number;
  height: number;
  /** One frame's size in art pixels. */
  frameWidth: number;
  frameHeight: number;
  /** The whole texture's size in art pixels. */
  textureWidth: number;
  textureHeight: number;
}

const VERTEX = `
precision highp float;
attribute vec3 position;
attribute vec2 uv;
uniform mat4 worldViewProjection;
varying vec2 vUV;
void main(void) {
  vUV = uv;
  gl_Position = worldViewProjection * vec4(position, 1.0);
}
`;

// Rings every half texel, 16 taps each, out to the reach: the first ring with
// an opaque tap gives the distance to the silhouette
const FRAGMENT = `
precision highp float;
uniform sampler2D sheet;
// The frame in UV: u0, v0, u1, v1
uniform vec4 frame;
// One texel in UV
uniform vec2 texel;
uniform vec3 color;
// x: opacity now, y: size, z: blur, w: reach (size + blur / 2, texels)
uniform vec4 glow;
varying vec2 vUV;
float solid(vec2 uv) {
  if (uv.x < frame.x || uv.y < frame.y || uv.x > frame.z || uv.y > frame.w) return 0.0;
  // textureLod: WGSL allows only explicit-level sampling in non-uniform flow
  return step(0.5, textureLod(sheet, uv, 0.0).a);
}
void main(void) {
  float reach = glow.w;
  float found = reach + 1.0;
  if (solid(vUV) > 0.0) {
    found = 0.0;
  } else {
    for (int ring = 1; ring <= ${SPRITE_GLOW_MAX_REACH * 2}; ring++) {
      float r = float(ring) * 0.5;
      if (r > reach) break;
      float hit = 0.0;
      for (int k = 0; k < 16; k++) {
        float a = float(k) * 0.39269908 + float(ring) * 0.19634954;
        hit = max(hit, solid(vUV + vec2(cos(a), sin(a)) * r * texel));
      }
      if (hit > 0.0) {
        found = r;
        break;
      }
    }
  }
  float soft = max(glow.z, 0.0) * 0.5 + 0.35;
  float a = glow.x * (1.0 - smoothstep(glow.y - soft, glow.y + soft, found));
  if (a < 0.003) discard;
  gl_FragColor = vec4(color, a);
}
`;

let shadersStored = false;

export class SpriteGlow {
  readonly mesh: Mesh;
  readonly material: ShaderMaterial;
  readonly settings: SpriteGlowSettings;
  private readonly frame = new Vector4(0, 0, 1, 1);
  private readonly glow = new Vector4();
  private shapeKey = "";
  private time = 0;

  constructor(
    name: string,
    scene: Scene,
    private readonly host: SpriteGlowHost,
    settings: Partial<SpriteGlowSettings> = {},
  ) {
    this.settings = { ...DEFAULT_SPRITE_GLOW, color: DEFAULT_SPRITE_GLOW.color.clone(), ...settings };
    if (!shadersStored) {
      Effect.ShadersStore.spriteGlowVertexShader = VERTEX;
      Effect.ShadersStore.spriteGlowFragmentShader = FRAGMENT;
      shadersStored = true;
    }
    const material = new ShaderMaterial(
      `${name}-material`,
      scene,
      { vertex: "spriteGlow", fragment: "spriteGlow" },
      {
        attributes: ["position", "uv"],
        uniforms: ["worldViewProjection", "frame", "texel", "color", "glow"],
        samplers: ["sheet"],
        needAlphaBlending: true,
      },
    );
    material.backFaceCulling = false;
    material.disableDepthWrite = true;
    material.alphaMode = Constants.ALPHA_COMBINE;
    material.setTexture("sheet", host.texture);
    this.material = material;

    const mesh = new Mesh(name, scene);
    mesh.isPickable = false;
    mesh.parent = host.mesh;
    mesh.material = material;
    this.mesh = mesh;
    this.update(0);
  }

  /** The sprite's frame in UV (as its quad's corners: u0, v0 bottom left; u1, v1 top right). */
  setFrame(u0: number, v0: number, u1: number, v1: number): void {
    this.frame.set(Math.min(u0, u1), Math.min(v0, v1), Math.max(u0, u1), Math.max(v0, v1));
    this.shapeKey = "";
  }

  /** Follow the settings; call once a frame. */
  update(dt: number): void {
    const s = this.settings;
    const host = this.host;
    const reach = Math.min(SPRITE_GLOW_MAX_REACH, Math.max(0, s.size) + Math.max(0, s.blur) / 2 + 0.5);
    const key = `${reach}:${s.offsetX}:${s.offsetY}:${this.frame.x}:${this.frame.y}:${this.frame.z}:${this.frame.w}`;
    if (key !== this.shapeKey) {
      this.shapeKey = key;
      this.build(reach);
    }
    this.time += dt;
    const breath = s.pulse > 0 ? s.pulse * 0.5 * (1 - Math.cos(this.time * s.pulseRate * Math.PI * 2)) : 0;
    this.glow.set(Math.max(0, Math.min(1, s.opacity)) * (1 - breath), Math.max(0, s.size), Math.max(0, s.blur), reach);
    this.material.setVector4("glow", this.glow);
    this.material.setColor3("color", s.color);
    this.material.setVector4("frame", this.frame);
    this.mesh.isVisible = host.mesh.isVisible && this.glow.x > 0.003;
  }

  /** The quad: the sprite's grown by the reach, moved by the offset, set a hair behind. */
  private build(reach: number): void {
    const host = this.host;
    const unitX = host.width / host.frameWidth;
    const unitY = host.height / host.frameHeight;
    const padX = reach * unitX;
    const padY = reach * unitY;
    const ox = this.settings.offsetX * unitX;
    const oy = this.settings.offsetY * unitY;
    const half = host.width / 2;
    const x0 = -half - padX + ox;
    const x1 = half + padX + ox;
    const y0 = -padY + oy;
    const y1 = host.height + padY + oy;
    // Behind the sprite (it faces -Z), by a little of its width
    const back = Math.max(0.5, host.width * 0.03);
    const { x: u0, y: v0, z: u1, w: v1 } = this.frame;
    // UVs of the grown quad: the sprite's frame where the sprite is, the offset undone
    const du = (u1 - u0) / host.width;
    const dv = (v1 - v0) / host.height;
    const uAt = (x: number) => u0 + (x - ox + half) * du;
    const vAt = (y: number) => v0 + (y - oy) * dv;
    const data = new VertexData();
    data.positions = [x0, y0, back, x1, y0, back, x1, y1, back, x0, y1, back];
    data.normals = [0, 0, -1, 0, 0, -1, 0, 0, -1, 0, 0, -1];
    data.indices = [0, 2, 1, 0, 3, 2];
    data.uvs = [uAt(x0), vAt(y0), uAt(x1), vAt(y0), uAt(x1), vAt(y1), uAt(x0), vAt(y1)];
    data.applyToMesh(this.mesh, true);
    this.material.setVector2("texel", new Vector2(1 / host.textureWidth, 1 / host.textureHeight));
  }

  dispose(): void {
    this.mesh.dispose();
    this.material.dispose();
  }
}
