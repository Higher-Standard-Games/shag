/**
 * A glowing ring on the ground with a soft column of light rising from it:
 * the mark of a place the player can use (a door, a way down, a start).
 * Additive, unlit, no depth write, so it reads as light spilling on the
 * ground. `pixel` > 0 snaps the ring to blocks of that many world units and
 * steps the glow into dithered bands, to sit with pixel art.
 *
 * Generic (no game names); a game makes and places the markers and calls
 * `update` each frame. The shaders sample no textures (WebGPU safe).
 */

import { Constants } from "@babylonjs/core/Engines/constants";
import { Effect } from "@babylonjs/core/Materials/effect";
import { ShaderMaterial } from "@babylonjs/core/Materials/shaderMaterial";
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Matrix, Vector4 } from "@babylonjs/core/Maths/math.vector";
import { CreateCylinder } from "@babylonjs/core/Meshes/Builders/cylinderBuilder";
import { CreateGround } from "@babylonjs/core/Meshes/Builders/groundBuilder";
import type { Mesh } from "@babylonjs/core/Meshes/mesh";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import type { Scene } from "@babylonjs/core/scene";

export interface GlowMarkerOptions {
  /** Ring radius, world units. */
  radius?: number;
  /** Column height, world units (0: no column). */
  height?: number;
  /** Linear RGB; brighter than 1 glows more. */
  color?: Color3;
  /** Pixel block size, world units (0: smooth). */
  pixel?: number;
  /** Turning dashes on the rim instead of a whole ring (a locked or a waiting place). */
  dashed?: boolean;
}

const RING_SHADER = "glowMarkerRing";
const COLUMN_SHADER = "glowMarkerColumn";

const RING_VERTEX = `
precision highp float;
attribute vec3 position;
uniform mat4 world;
uniform mat4 viewProjection;
varying vec2 vLocal;
varying vec3 vWorld;
void main(void) {
  vLocal = position.xz;
  vec4 w = world * vec4(position, 1.0);
  vWorld = w.xyz;
  gl_Position = viewProjection * w;
}
`;

const BAYER = `
float bayer(vec2 p) {
  vec2 q = mod(floor(p), 4.0);
  int i = int(q.x + q.y * 4.0);
  float m[16] = float[16](0.0, 8.0, 2.0, 10.0, 12.0, 4.0, 14.0, 6.0, 3.0, 11.0, 1.0, 9.0, 15.0, 7.0, 13.0, 5.0);
  return (m[i] + 0.5) / 16.0;
}
float band(float v, vec2 p, float pixel) {
  if (pixel <= 0.0) return v;
  return floor(v * 4.0 + bayer(p / pixel)) / 4.0;
}
`;

const RING_FRAGMENT = `
precision highp float;
varying vec2 vLocal;
varying vec3 vWorld;
// x: radius, y: time, z: pixel, w: intensity
uniform vec4 params;
// rgb colour, w: dashed (1) or whole (0)
uniform vec4 tint;
${BAYER}
void main(void) {
  float radius = params.x;
  float pixel = params.z;
  vec2 p = vLocal;
  if (pixel > 0.0) p = (floor(p / pixel) + 0.5) * pixel;
  float r = length(p);
  float width = max(2.0, radius * 0.08);
  float pulse = 0.8 + 0.2 * sin(params.y * 3.0);
  float rim = exp(-pow((r - radius) / width, 2.0));
  if (tint.w > 0.5) {
    float a = atan(p.y, p.x) + params.y * 0.8;
    rim *= step(0.45, fract(a * 8.0 / 6.2831853));
  }
  float inner = smoothstep(radius, 0.0, r) * 0.28;
  float halo = exp(-pow(max(0.0, r - radius) / (radius * 0.35), 2.0)) * 0.22;
  // A second, smaller ring that swells out now and then
  float wave = fract(params.y * 0.45);
  float ripple = exp(-pow((r - radius * wave) / width, 2.0)) * (1.0 - wave) * 0.45;
  float v = (rim + inner + halo + ripple) * pulse * params.w;
  v = band(v, vWorld.xz, pixel);
  gl_FragColor = vec4(tint.rgb * v, 1.0);
}
`;

const COLUMN_VERTEX = `
precision highp float;
attribute vec3 position;
uniform mat4 world;
uniform mat4 viewProjection;
varying float vHeight;
varying vec3 vWorld;
void main(void) {
  vHeight = position.y;
  vec4 w = world * vec4(position, 1.0);
  vWorld = w.xyz;
  gl_Position = viewProjection * w;
}
`;

const COLUMN_FRAGMENT = `
precision highp float;
varying float vHeight;
varying vec3 vWorld;
// x: height, y: time, z: pixel, w: intensity
uniform vec4 params;
uniform vec4 tint;
${BAYER}
void main(void) {
  float t = clamp(vHeight / max(params.x, 1.0), 0.0, 1.0);
  float fade = pow(1.0 - t, 2.2);
  // Motes drifting up: faint bands moving through the column
  float motes = 0.75 + 0.25 * sin(vHeight * 0.25 - params.y * 2.5);
  float v = fade * motes * 0.35 * params.w;
  v = band(v, vec2(vWorld.x + vWorld.z, vWorld.y), params.z);
  gl_FragColor = vec4(tint.rgb * v, 1.0);
}
`;

function registerShaders(): void {
  if (Effect.ShadersStore[`${RING_SHADER}VertexShader`]) return;
  Effect.ShadersStore[`${RING_SHADER}VertexShader`] = RING_VERTEX;
  Effect.ShadersStore[`${RING_SHADER}FragmentShader`] = RING_FRAGMENT;
  Effect.ShadersStore[`${COLUMN_SHADER}VertexShader`] = COLUMN_VERTEX;
  Effect.ShadersStore[`${COLUMN_SHADER}FragmentShader`] = COLUMN_FRAGMENT;
}

function glowMaterial(scene: Scene, name: string, shader: string): ShaderMaterial {
  const material = new ShaderMaterial(
    name,
    scene,
    { vertex: shader, fragment: shader },
    { attributes: ["position"], uniforms: ["world", "viewProjection", "params", "tint"] },
  );
  material.alphaMode = Constants.ALPHA_ADD;
  material.needAlphaBlending = () => true;
  material.disableDepthWrite = true;
  material.backFaceCulling = false;
  return material;
}

export class GlowMarker {
  readonly root: TransformNode;
  private readonly ring: Mesh;
  private readonly column: Mesh | null;
  private readonly ringMaterial: ShaderMaterial;
  private readonly columnMaterial: ShaderMaterial | null;
  private readonly radius: number;
  private readonly height: number;
  private readonly pixel: number;
  private time = Math.random() * 10;
  /** 0..1 and above: how bright the marker burns (a tracked one burns brighter). */
  intensity = 1;
  color: Color3;
  dashed: boolean;

  constructor(scene: Scene, name: string, options: GlowMarkerOptions = {}) {
    registerShaders();
    this.radius = options.radius ?? 40;
    this.height = options.height ?? 90;
    this.pixel = options.pixel ?? 0;
    this.color = options.color ?? new Color3(1.2, 0.85, 0.4);
    this.dashed = options.dashed ?? false;
    this.root = new TransformNode(name, scene);
    // The disc reaches past the rim for the halo
    const size = this.radius * 2.8;
    this.ring = CreateGround(`${name}:ring`, { width: size, height: size }, scene);
    this.ring.parent = this.root;
    this.ring.position.y = 1.5;
    this.ringMaterial = glowMaterial(scene, `${name}:ring`, RING_SHADER);
    this.ring.material = this.ringMaterial;
    this.ring.isPickable = false;
    this.ring.metadata = { glowMarker: true };
    if (this.height > 0) {
      this.column = CreateCylinder(
        `${name}:column`,
        { diameter: this.radius * 1.7, height: this.height, tessellation: 20, cap: 0 },
        scene,
      );
      // The cylinder's own origin is its middle: its foot goes on the ground
      this.column.bakeTransformIntoVertices(Matrix.Translation(0, this.height / 2, 0));
      this.column.parent = this.root;
      this.columnMaterial = glowMaterial(scene, `${name}:column`, COLUMN_SHADER);
      this.column.material = this.columnMaterial;
      this.column.isPickable = false;
      this.column.metadata = { glowMarker: true };
    } else {
      this.column = null;
      this.columnMaterial = null;
    }
  }

  setPosition(x: number, y: number, z: number): void {
    this.root.position.set(x, y, z);
  }

  setEnabled(on: boolean): void {
    this.root.setEnabled(on);
  }

  get enabled(): boolean {
    return this.root.isEnabled();
  }

  get meshes(): Mesh[] {
    return this.column ? [this.ring, this.column] : [this.ring];
  }

  update(dt: number): void {
    if (!this.root.isEnabled()) return;
    this.time += dt;
    const c = this.color;
    const tint = new Vector4(c.r, c.g, c.b, this.dashed ? 1 : 0);
    this.ringMaterial.setVector4("params", new Vector4(this.radius, this.time, this.pixel, this.intensity));
    this.ringMaterial.setVector4("tint", tint);
    this.columnMaterial?.setVector4("params", new Vector4(this.height, this.time, this.pixel, this.intensity));
    this.columnMaterial?.setVector4("tint", tint);
  }

  dispose(): void {
    this.ringMaterial.dispose();
    this.columnMaterial?.dispose();
    this.root.dispose();
  }
}
