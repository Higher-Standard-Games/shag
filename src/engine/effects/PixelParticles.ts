/**
 * Pixel particles: square, glowing specks one or two art pixels wide, the
 * dust motes and embers of HD-2D scenes.
 *
 * Two kinds, one shader, everything moved in the vertex shader (one mesh, one
 * draw, nothing per particle on the CPU):
 *
 * - **Motes** float in a box that follows a point (the camera's focus),
 *   drifting slowly and twinkling. A mote leaving the box comes back in on
 *   the other side, so the box is always full and never pops.
 * - **Embers** rise from points (chimneys, braziers), sway, cool from yellow
 *   to red and go out; each loops through its life on its own phase.
 * - **Rain and snow** fall through a box that follows a point, like motes:
 *   rain as streaks along its fall (slanted by the wind), snow as specks that
 *   sway. A drop leaving the bottom comes back in at the top.
 *
 * Specks are camera-facing squares, added to the colour (they glow) and never
 * written to depth. Nothing is drawn until `motes` or `embers` is called.
 */

import { VertexBuffer } from "@babylonjs/core/Buffers/buffer";
import { Constants } from "@babylonjs/core/Engines/constants";
import { Effect } from "@babylonjs/core/Materials/effect";
import { ShaderMaterial } from "@babylonjs/core/Materials/shaderMaterial";
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Vector3, Vector4 } from "@babylonjs/core/Maths/math.vector";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData";
import type { Observer } from "@babylonjs/core/Misc/observable";
import type { Scene } from "@babylonjs/core/scene";
import { hash01 } from "../core/Random";

const VERTEX = `
precision highp float;
attribute vec3 position;
attribute vec2 uv;
// xyz: random 0..1, w: life phase 0..1
attribute vec4 speck;
uniform mat4 viewProjection;
uniform vec3 cameraRight;
uniform vec3 cameraUp;
uniform float time;
// x: 0 motes, 1 embers; y: speck size, world units; z: seconds per life (embers); w: rise (embers)
uniform vec4 kind;
// Motes, rain and snow: box centre (xyz) and size (w)
uniform vec4 box;
uniform vec3 drift;
// Rain and snow: x streak length (world units, 0 = square speck), y sway (world units), z box height (0 = box.w)
uniform vec4 shape;
varying float vGlow;
varying float vHeat;
void main(void) {
  vec3 r = speck.xyz;
  vec3 p;
  float glow;
  float heat = 0.0;
  vec3 along = cameraUp;
  float extent = kind.y;
  if (kind.x > 1.5) {
    // Fall: drift is the velocity; snow also sways on its own slow loop
    vec3 sway = vec3(sin(time * 0.9 + r.x * 6.28), 0.0, cos(time * 0.7 + r.z * 6.28)) * shape.y;
    // The box may be lower than it is wide (shape.z, 0 = a cube)
    vec3 size = vec3(box.w, shape.z > 0.0 ? shape.z : box.w, box.w);
    vec3 local = fract(r + (drift * time * (0.8 + 0.4 * r.y) + sway - box.xyz) / size) - 0.5;
    p = box.xyz + local * size;
    float edge = 1.0 - smoothstep(0.36, 0.5, max(max(abs(local.x), abs(local.y)), abs(local.z)));
    glow = (0.55 + 0.45 * r.z) * edge;
    if (shape.x > 0.0) {
      along = normalize(drift);
      extent = shape.x;
    }
  } else if (kind.x < 0.5) {
    // Wander: a slow drift plus a small loop of its own, wrapped into the box round the centre
    vec3 wander = drift * time + vec3(sin(time * 0.31 + r.x * 6.28), sin(time * 0.23 + r.y * 6.28) * 0.6, cos(time * 0.27 + r.z * 6.28)) * 9.0;
    vec3 local = fract(r + (wander - box.xyz) / box.w) - 0.5;
    p = box.xyz + local * box.w;
    // Twinkle, and fade towards the box's edges so wrapping never shows
    float edge = 1.0 - smoothstep(0.32, 0.5, max(max(abs(local.x), abs(local.y)), abs(local.z)));
    glow = (0.35 + 0.65 * pow(0.5 + 0.5 * sin(time * (0.7 + r.y * 1.6) + r.z * 40.0), 3.0)) * edge;
  } else {
    float life = fract(time / kind.z + speck.w);
    float sway = sin(time * 1.7 + r.x * 6.28 + life * 5.0) * 7.0 * life;
    p = position + vec3((r.x - 0.5) * 14.0, kind.w * life * (0.6 + 0.4 * r.y), (r.z - 0.5) * 14.0) + cameraRight * sway;
    // Flicker while it burns, out at the end of its life
    glow = (1.0 - smoothstep(0.55, 1.0, life)) * smoothstep(0.0, 0.05, life) * (0.75 + 0.25 * sin(time * 23.0 + r.y * 50.0));
    heat = 1.0 - life;
  }
  vec2 corner = uv - 0.5;
  p += cameraRight * corner.x * kind.y + along * corner.y * extent;
  gl_Position = viewProjection * vec4(p, 1.0);
  vGlow = glow;
  vHeat = heat;
}
`;

const FRAGMENT = `
precision highp float;
varying float vGlow;
varying float vHeat;
uniform vec3 color;
uniform vec3 hotColor;
uniform float intensity;
void main(void) {
  float a = vGlow * intensity;
  if (a < 0.004) discard;
  gl_FragColor = vec4(mix(color, hotColor, vHeat) * a, 1.0);
}
`;

export interface MoteSettings {
  /** Specks in the box. */
  count: number;
  /** Box edge, world units. */
  size: number;
  /** Speck size, world units (one art pixel is 2 in the village). */
  speck: number;
}

export interface PrecipitationSettings {
  /** Drops or flakes in the box. */
  count: number;
  /** Box edge, world units. */
  size: number;
  /** Width of a drop or flake, world units. */
  speck: number;
  /** Rain streak length, world units (0 = square specks). */
  streak: number;
  /** Snow sway, world units. */
  sway: number;
  /** Box height, world units; 0 (default) makes the box a cube of `size`. */
  height: number;
}

export interface EmberSettings {
  /** Specks per origin. */
  perOrigin: number;
  /** How high an ember rises over its life, world units. */
  rise: number;
  /** Seconds an ember lives. */
  life: number;
  speck: number;
}

let shadersStored = false;

export class PixelParticles {
  readonly material: ShaderMaterial;
  /** 0 hides them. */
  intensity = 1;
  /** Motes: their colour; embers: the colour they cool to. */
  readonly color: Color3;
  /** Embers: the colour they start at. */
  readonly hotColor = new Color3(1.0, 0.85, 0.4);
  /** Motes: the point their box follows. */
  readonly centre = new Vector3();
  /** Motes: drift, world units a second. */
  readonly drift = new Vector3(4, 1.5, 2);
  private mesh: Mesh | null = null;
  private time = 0;
  private readonly observer: Observer<Scene>;
  private kindValue = new Vector4(0, 2, 3, 120);
  private readonly shapeValue = new Vector4(0, 0, 0, 0);
  private boxSize = 400;

  private constructor(
    private readonly scene: Scene,
    name: string,
    color: Color3,
  ) {
    if (!shadersStored) {
      Effect.ShadersStore.pixelParticlesVertexShader = VERTEX;
      Effect.ShadersStore.pixelParticlesFragmentShader = FRAGMENT;
      shadersStored = true;
    }
    this.color = color;
    const material = new ShaderMaterial(
      name,
      scene,
      { vertex: "pixelParticles", fragment: "pixelParticles" },
      {
        attributes: ["position", "uv", "speck"],
        uniforms: [
          "viewProjection",
          "cameraRight",
          "cameraUp",
          "time",
          "kind",
          "box",
          "drift",
          "shape",
          "color",
          "hotColor",
          "intensity",
        ],
        needAlphaBlending: true,
      },
    );
    material.backFaceCulling = false;
    material.disableDepthWrite = true;
    material.alphaMode = Constants.ALPHA_ONEONE;
    this.material = material;

    const right = new Vector3();
    const up = new Vector3();
    const box = new Vector4();
    this.observer = scene.onBeforeRenderObservable.add(() => {
      const mesh = this.mesh;
      if (!mesh) return;
      this.time += scene.getEngine().getDeltaTime() / 1000;
      mesh.isVisible = this.intensity > 0;
      const camera = scene.activeCamera;
      if (camera) {
        const view = camera.getViewMatrix();
        right.set(view.m[0], view.m[4], view.m[8]);
        up.set(view.m[1], view.m[5], view.m[9]);
        material.setVector3("cameraRight", right);
        material.setVector3("cameraUp", up);
      }
      material.setFloat("time", this.time);
      material.setVector4("kind", this.kindValue);
      material.setVector4("box", box.set(this.centre.x, this.centre.y, this.centre.z, this.boxSize));
      material.setVector3("drift", this.drift);
      material.setVector4("shape", this.shapeValue);
      material.setColor3("color", this.color);
      material.setColor3("hotColor", this.hotColor);
      material.setFloat("intensity", this.intensity);
    });
  }

  /** Precipitation: rain streak length and snow sway, world units; can change live. */
  setPrecipitationShape(streak: number, sway: number): void {
    this.shapeValue.set(Math.max(0, streak), Math.max(0, sway), this.shapeValue.z, 0);
  }

  /** Dust motes floating round `centre`. */
  static motes(scene: Scene, settings: Partial<MoteSettings> = {}): PixelParticles {
    const s: MoteSettings = { count: 220, size: 420, speck: 2, ...settings };
    const field = new PixelParticles(scene, "pixelMotes", new Color3(1.0, 0.93, 0.75));
    field.kindValue.set(0, s.speck, 1, 0);
    field.boxSize = s.size;
    field.build([new Vector3()], s.count);
    return field;
  }

  /**
   * Rain (streaks) or snow (swaying specks) falling round `centre`. `drift`
   * is the fall velocity: point it a little sideways for wind.
   */
  static precipitation(
    scene: Scene,
    kind: "rain" | "snow",
    settings: Partial<PrecipitationSettings> = {},
  ): PixelParticles {
    const rain = kind === "rain";
    const s: PrecipitationSettings = {
      count: rain ? 1400 : 2200,
      size: 900,
      speck: rain ? 2 : 3,
      streak: rain ? 18 : 0,
      sway: rain ? 0 : 14,
      height: 0,
      ...settings,
    };
    const field = new PixelParticles(
      scene,
      rain ? "pixelRain" : "pixelSnow",
      rain ? new Color3(0.55, 0.62, 0.75) : new Color3(0.9, 0.93, 1.0),
    );
    field.kindValue.set(2, s.speck, 1, 0);
    field.shapeValue.set(s.streak, s.sway, Math.max(0, s.height), 0);
    field.boxSize = s.size;
    field.drift.set(0, rain ? -520 : -55, 0);
    field.build([new Vector3()], s.count);
    return field;
  }

  /** Embers rising from points. */
  static embers(scene: Scene, origins: readonly Vector3[], settings: Partial<EmberSettings> = {}): PixelParticles {
    const s: EmberSettings = { perOrigin: 10, rise: 150, life: 3.2, speck: 2, ...settings };
    const field = new PixelParticles(scene, "pixelEmbers", new Color3(0.9, 0.22, 0.05));
    field.kindValue.set(1, s.speck, Math.max(0.3, s.life), s.rise);
    field.build(origins, s.perOrigin);
    return field;
  }

  get count(): number {
    return (this.mesh?.getTotalVertices() ?? 0) / 4;
  }

  private build(origins: readonly Vector3[], perOrigin: number): void {
    this.mesh?.dispose();
    this.mesh = null;
    const count = Math.max(1, Math.round(perOrigin));
    if (!origins.length) return;
    const positions: number[] = [];
    const uvs: number[] = [];
    const specks: number[] = [];
    const indices: number[] = [];
    let quad = 0;
    origins.forEach((origin, o) => {
      for (let i = 0; i < count; i++) {
        const n = o * 1009 + i;
        const r = [hash01(n * 3.1 + 0.7), hash01(n * 5.7 + 1.3), hash01(n * 7.3 + 2.9)];
        const phase = (i + hash01(o * 13.1)) / count;
        for (const [u, v] of [
          [0, 0],
          [1, 0],
          [1, 1],
          [0, 1],
        ]) {
          positions.push(origin.x, origin.y, origin.z);
          uvs.push(u, v);
          specks.push(r[0], r[1], r[2], phase);
        }
        const base = quad * 4;
        indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
        quad++;
      }
    });
    const mesh = new Mesh(this.material.name, this.scene);
    const data = new VertexData();
    data.positions = positions;
    data.uvs = uvs;
    data.indices = indices;
    data.applyToMesh(mesh, false);
    mesh.setVerticesBuffer(new VertexBuffer(this.scene.getEngine(), specks, "speck", false, false, 4));
    mesh.material = this.material;
    // The shader moves specks away from their origins, so bounds would lie
    mesh.alwaysSelectAsActiveMesh = true;
    mesh.isPickable = false;
    this.mesh = mesh;
  }

  dispose(): void {
    this.scene.onBeforeRenderObservable.remove(this.observer);
    this.mesh?.dispose();
    this.mesh = null;
    this.material.dispose();
  }
}
