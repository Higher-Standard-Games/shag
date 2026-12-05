/**
 * Low mist lying over water or a hollow: a few soft, slowly drifting
 * layers of noise just above a surface, thick in the middle of the area and
 * thin at its edges, in pixel-art steps (art pixels and dithered alpha).
 * No textures; flat quads with a procedural shader, blended, no depth write.
 *
 * Off unless created: `new LowMist(scene)`, `add(min, max)` per area (Babylon
 * axes, `min.y` the surface), then set `amount` (0 = gone).
 */

import { Effect } from "@babylonjs/core/Materials/effect";
import { ShaderMaterial } from "@babylonjs/core/Materials/shaderMaterial";
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { type Vector3, Vector4 } from "@babylonjs/core/Maths/math.vector";
import { CreateGround } from "@babylonjs/core/Meshes/Builders/groundBuilder";
import type { Mesh } from "@babylonjs/core/Meshes/mesh";
import type { Observer } from "@babylonjs/core/Misc/observable";
import type { Scene } from "@babylonjs/core/scene";

const VERTEX = `
precision highp float;
attribute vec3 position;
attribute vec2 uv;
uniform mat4 world;
uniform mat4 viewProjection;
varying vec2 vUV;
varying vec2 vWorld;
void main(void) {
  vec4 w = world * vec4(position, 1.0);
  vUV = uv;
  vWorld = w.xz;
  gl_Position = viewProjection * w;
}
`;

const FRAGMENT = `
precision highp float;
varying vec2 vUV;
varying vec2 vWorld;
uniform vec3 mistColor;
// x amount, y time, z art pixel size (world units), w layer seed
uniform vec4 mist;
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
}
float bayer(vec2 p) {
  vec2 q = mod(floor(p), 4.0);
  float i = q.x + q.y * 4.0;
  float m = 0.0;
  if (i < 0.5) m = 0.0; else if (i < 1.5) m = 8.0; else if (i < 2.5) m = 2.0; else if (i < 3.5) m = 10.0;
  else if (i < 4.5) m = 12.0; else if (i < 5.5) m = 4.0; else if (i < 6.5) m = 14.0; else if (i < 7.5) m = 6.0;
  else if (i < 8.5) m = 3.0; else if (i < 9.5) m = 11.0; else if (i < 10.5) m = 1.0; else if (i < 11.5) m = 9.0;
  else if (i < 12.5) m = 15.0; else if (i < 13.5) m = 7.0; else if (i < 14.5) m = 13.0; else m = 5.0;
  return (m + 0.5) / 16.0;
}
void main(void) {
  // Art pixels in world space, so the mist is drawn on the same grid however far
  vec2 cell = floor(vWorld / mist.z);
  vec2 p = cell * mist.z;
  vec2 drift = vec2(mist.y * 9.0, mist.y * 3.5);
  float n = noise((p + drift) / 260.0 + mist.w * 17.0) * 0.65 + noise((p - drift * 0.6) / 90.0 + mist.w * 5.0) * 0.35;
  // Thin towards the area's edges
  vec2 e = min(vUV, 1.0 - vUV);
  float edge = smoothstep(0.0, 0.18, min(e.x, e.y));
  float a = smoothstep(0.35, 0.85, n) * edge * mist.x;
  // Alpha in steps with an ordered dither
  float steps = a * 4.0;
  a = (floor(steps) + step(bayer(cell), fract(steps))) / 4.0;
  if (a < 0.01) discard;
  gl_FragColor = vec4(mistColor, a * 0.55);
}
`;

export class LowMist {
  /** 0 gone .. 1 thick. */
  amount = 0;
  readonly color = new Color3(0.82, 0.84, 0.86);
  /** Art pixel size, world units. */
  pixel = 8;
  private readonly layers: { mesh: Mesh; material: ShaderMaterial; seed: number }[] = [];
  private readonly observer: Observer<Scene>;

  constructor(private readonly scene: Scene) {
    Effect.ShadersStore.lowMistVertexShader = VERTEX;
    Effect.ShadersStore.lowMistFragmentShader = FRAGMENT;
    this.observer = scene.onBeforeRenderObservable.add(() => this.update());
  }

  /** An area to lie over: three layers from `min.y` up. */
  add(min: Vector3, max: Vector3): void {
    const width = max.x - min.x;
    const depth = max.z - min.z;
    if (width <= 0 || depth <= 0) return;
    for (const [k, lift] of [6, 18, 32].entries()) {
      const mesh = CreateGround("lowMist", { width, height: depth, subdivisions: 1 }, this.scene);
      mesh.position.set((min.x + max.x) / 2, min.y + lift, (min.z + max.z) / 2);
      const material = new ShaderMaterial(
        "lowMist",
        this.scene,
        { vertex: "lowMist", fragment: "lowMist" },
        {
          attributes: ["position", "uv"],
          uniforms: ["world", "viewProjection", "mistColor", "mist"],
          needAlphaBlending: true,
        },
      );
      material.backFaceCulling = false;
      material.disableDepthWrite = true;
      mesh.material = material;
      mesh.isPickable = false;
      this.layers.push({ mesh, material, seed: this.layers.length + k * 0.37 });
    }
  }

  private update(): void {
    const on = this.amount > 0.01;
    const t = performance.now() / 1000;
    for (const layer of this.layers) {
      layer.mesh.setEnabled(on);
      if (!on) continue;
      layer.material.setColor3("mistColor", this.color);
      layer.material.setVector4("mist", new Vector4(this.amount, t, this.pixel, layer.seed));
    }
  }

  dispose(): void {
    this.scene.onBeforeRenderObservable.remove(this.observer);
    for (const layer of this.layers) {
      layer.mesh.dispose();
      layer.material.dispose();
    }
    this.layers.length = 0;
  }
}
