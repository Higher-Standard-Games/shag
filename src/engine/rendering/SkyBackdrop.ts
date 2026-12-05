/**
 * A painted sky round the world: a vertical gradient (zenith, horizon, and
 * the ground haze below the horizon) with up to three skyline layers, each a
 * strip of pixel art on a virtual ring round the map. Every pixel finds where
 * its view ray meets each ring, so the near skyline slides past the far one
 * as the camera moves: real parallax from one dome, without far geometry.
 *
 * Drawn after the world, behind it (no depth write) and outside the depth
 * map (it counts as blended), so mist and depth of field treat it as sky.
 *
 * Each layer's texture holds the art in its top half (colour and alpha) and
 * a glow mask in its bottom half (lit windows, a beacon), which `glow`
 * brightens, for example at night.
 *
 * Side-scrolling views can pin the layers to a horizon line (`footSlope`):
 * each layer's foot then sits on that line, give or take its own `lift`,
 * however high the eye is, so the layers stay stacked close together instead
 * of spreading apart vertically as the eye rises. They still slide sideways
 * at their own rates. Null (the default) traces from the eye as it is.
 *
 * Off by default: nothing is made until `enabled` is set.
 */

import type { Camera } from "@babylonjs/core/Cameras/camera";
import { Constants } from "@babylonjs/core/Engines/constants";
import { Effect } from "@babylonjs/core/Materials/effect";
import { ShaderMaterial } from "@babylonjs/core/Materials/shaderMaterial";
import type { Texture } from "@babylonjs/core/Materials/Textures/texture";
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Vector2, Vector3, Vector4 } from "@babylonjs/core/Maths/math.vector";
import { CreateSphere } from "@babylonjs/core/Meshes/Builders/sphereBuilder";
import type { Mesh } from "@babylonjs/core/Meshes/mesh";
import type { Observer } from "@babylonjs/core/Misc/observable";
import type { Scene } from "@babylonjs/core/scene";

export interface SkyLayer {
  /** Art in the top half, glow mask in the bottom half. Nearest sampling suits pixel art. */
  texture: Texture;
  /** Ring radius round `centre`, world units: nearer rings slide faster. */
  radius: number;
  /** Height of the art on the ring, world units, and the height of its foot. */
  height: number;
  base: number;
  /** Times the art repeats round the ring. */
  repeat: number;
  /** How much the layer fades into the horizon colour (aerial haze), 0..1. */
  haze: number;
  /**
   * With `footSlope` set: how far above the horizon line the foot sits, world
   * units on its ring (negative sinks it below the line). 0 by default.
   */
  lift?: number;
}

export interface SkyColors {
  zenith: Color3;
  horizon: Color3;
  /** Below the horizon (seen past the map's edge). */
  ground: Color3;
  /** Glow colour of the layers' masks. */
  glow: Color3;
}

const VERTEX = `
precision highp float;
attribute vec3 position;
uniform mat4 worldViewProjection;
varying vec3 vDir;
void main(void) {
  vDir = position;
  gl_Position = worldViewProjection * vec4(position, 1.0);
}
`;

const FRAGMENT = `
precision highp float;
varying vec3 vDir;
uniform vec3 eye;
uniform vec3 centre;
uniform vec3 zenith;
uniform vec3 horizon;
uniform vec3 ground;
uniform vec3 glowColor;
// x light (scales everything), y glow strength, z layer count
uniform vec3 levels;
// per layer: x radius, y height, z base, w repeat
uniform vec4 layer0;
uniform vec4 layer1;
uniform vec4 layer2;
uniform vec3 hazes;
// x 1 to pin the layers' feet to the horizon line, y that line's slope
uniform vec2 foot;
// per layer: how far above the line its foot sits
uniform vec3 lifts;
uniform sampler2D tex0;
uniform sampler2D tex1;
uniform sampler2D tex2;

const float TAU = 6.28318530718;

// Where the view ray meets a ring: x u, y v (0..1 up the strip), z 1 if it does
vec3 ring(vec3 d, vec4 L, float lift) {
  vec2 flat2 = d.xz;
  float lenFlat = max(length(flat2), 1e-4);
  vec2 dir = flat2 / lenFlat;
  vec2 o = eye.xz - centre.xz;
  float b = dot(o, dir);
  float c = dot(o, o) - L.x * L.x;
  float disc = b * b - c;
  float s = -b + sqrt(max(disc, 0.0));
  vec2 p = o + dir * s;
  // Pinned: trace from the height that puts the foot at the line's angle at this distance
  float eyeY = mix(eye.y, L.z - foot.y * s - lift, foot.x);
  float y = eyeY + d.y / lenFlat * s;
  float v = (y - L.z) / L.y;
  float u = fract(atan(p.y, p.x) / TAU * L.w);
  float hit = (length(d.xz) >= 1e-4 && disc >= 0.0 && s > 0.0 && v >= 0.0 && v < 1.0) ? 1.0 : 0.0;
  return vec3(u, clamp(v, 0.0, 0.999), hit);
}

// No sampler parameters and no sampling in branches: both trip WebGPU
void main(void) {
  vec3 d = normalize(vDir);
  vec3 color = d.y >= 0.0
    ? mix(horizon, zenith, smoothstep(0.0, 0.55, d.y))
    : mix(horizon, ground, smoothstep(0.0, 0.18, -d.y));
  float light = levels.x;
  color *= light;
  vec3 glow = vec3(0.0);
  vec3 r2 = ring(d, layer2, lifts.z);
  vec3 r1 = ring(d, layer1, lifts.y);
  vec3 r0 = ring(d, layer0, lifts.x);
  vec4 a2 = textureLod(tex2, vec2(r2.x, 0.5 + r2.y * 0.5), 0.0);
  vec4 a1 = textureLod(tex1, vec2(r1.x, 0.5 + r1.y * 0.5), 0.0);
  vec4 a0 = textureLod(tex0, vec2(r0.x, 0.5 + r0.y * 0.5), 0.0);
  float g2 = textureLod(tex2, vec2(r2.x, r2.y * 0.5), 0.0).r * a2.a;
  float g1 = textureLod(tex1, vec2(r1.x, r1.y * 0.5), 0.0).r * a1.a;
  float g0 = textureLod(tex0, vec2(r0.x, r0.y * 0.5), 0.0).r * a0.a;
  // Far to near, each over the last
  float k2 = a2.a * r2.z * step(2.5, levels.z);
  float k1 = a1.a * r1.z * step(1.5, levels.z);
  float k0 = a0.a * r0.z * step(0.5, levels.z);
  color = mix(color, mix(a2.rgb * light, horizon * light, hazes.z), k2);
  glow = mix(glow, glowColor * g2, k2);
  color = mix(color, mix(a1.rgb * light, horizon * light, hazes.y), k1);
  glow = mix(glow, glowColor * g1, k1);
  color = mix(color, mix(a0.rgb * light, horizon * light, hazes.x), k0);
  glow = mix(glow, glowColor * g0, k0);
  gl_FragColor = vec4(color + glow * levels.y, 1.0);
}
`;

export class SkyBackdrop {
  /** Nearest first, at most three. */
  layers: SkyLayer[] = [];
  readonly colors: SkyColors = {
    zenith: new Color3(0.32, 0.36, 0.42),
    horizon: new Color3(0.62, 0.6, 0.55),
    ground: new Color3(0.2, 0.2, 0.2),
    glow: new Color3(1, 0.78, 0.45),
  };
  /** The rings' centre (Babylon axes), usually the map's middle. */
  readonly centre = new Vector3();
  /** Scales the whole sky (the clock's sky light). */
  light = 1;
  /** Glow masks' strength (0 by day). */
  glow = 0;
  /**
   * Pin the layers' feet to a horizon line: the tangent of the line's angle
   * from the eye (negative is below level), for example (ground height - eye
   * height) / distance to where the ground ends. Null traces from the eye.
   */
  footSlope: number | null = null;
  private mesh: Mesh | null = null;
  private material: ShaderMaterial | null = null;
  private observer: Observer<Scene> | null = null;
  private on = false;
  private readonly params = new Vector3();

  constructor(
    private readonly scene: Scene,
    private readonly camera: Camera,
  ) {}

  get enabled(): boolean {
    return this.on;
  }

  set enabled(value: boolean) {
    if (value === this.on) return;
    this.on = value;
    if (value) this.build();
    else this.teardown();
  }

  private build(): void {
    Effect.ShadersStore.skyBackdropVertexShader = VERTEX;
    Effect.ShadersStore.skyBackdropFragmentShader = FRAGMENT;
    const material = new ShaderMaterial(
      "skyBackdrop",
      this.scene,
      { vertex: "skyBackdrop", fragment: "skyBackdrop" },
      {
        attributes: ["position"],
        uniforms: [
          "worldViewProjection",
          "eye",
          "centre",
          "zenith",
          "horizon",
          "ground",
          "glowColor",
          "levels",
          "layer0",
          "layer1",
          "layer2",
          "hazes",
          "foot",
          "lifts",
        ],
        samplers: ["tex0", "tex1", "tex2"],
        // Blended, so the depth passes leave it out and it draws after the world
        needAlphaBlending: true,
      },
    );
    material.backFaceCulling = false;
    material.disableDepthWrite = true;
    material.alphaMode = Constants.ALPHA_COMBINE;
    this.material = material;

    // Inside the far plane; infinite distance keeps it round the eye
    const radius = Math.max(100, this.camera.maxZ * 0.45);
    const mesh = CreateSphere("skyBackdrop", { diameter: radius * 2, segments: 24 }, this.scene);
    mesh.infiniteDistance = true;
    mesh.isPickable = false;
    mesh.material = material;
    mesh.applyFog = false;
    mesh.alphaIndex = -1e6;
    mesh.metadata = { skyBackdrop: true };
    this.mesh = mesh;

    const none = new Vector4(1, 1, -1e9, 1);
    this.observer = this.scene.onBeforeRenderObservable.add(() => {
      const c = this.colors;
      material.setVector3("eye", this.camera.globalPosition);
      material.setVector3("centre", this.centre);
      material.setColor3("zenith", c.zenith);
      material.setColor3("horizon", c.horizon);
      material.setColor3("ground", c.ground);
      material.setColor3("glowColor", c.glow);
      const layers = this.layers.slice(0, 3);
      this.params.set(this.light, this.glow, layers.length);
      material.setVector3("levels", this.params);
      const hazes = [0, 0, 0];
      const lifts = [0, 0, 0];
      for (let i = 0; i < 3; i++) {
        const layer = layers[i];
        lifts[i] = layer?.lift ?? 0;
        material.setVector4(
          `layer${i}`,
          layer ? new Vector4(layer.radius, layer.height, layer.base, layer.repeat) : none,
        );
        const texture = layer?.texture ?? layers[0]?.texture;
        if (texture) material.setTexture(`tex${i}`, texture);
        hazes[i] = layer?.haze ?? 0;
      }
      material.setVector3("hazes", new Vector3(hazes[0], hazes[1], hazes[2]));
      material.setVector2("foot", new Vector2(this.footSlope === null ? 0 : 1, this.footSlope ?? 0));
      material.setVector3("lifts", new Vector3(lifts[0], lifts[1], lifts[2]));
    });
  }

  private teardown(): void {
    if (this.observer) this.scene.onBeforeRenderObservable.remove(this.observer);
    this.observer = null;
    this.mesh?.dispose();
    this.mesh = null;
    this.material?.dispose();
    this.material = null;
  }

  dispose(): void {
    this.enabled = false;
  }
}
