/**
 * Ground scatter: thousands of small pixel-art sprites (grass tufts, weeds,
 * litter, rubble) in one mesh and one draw. Each item is a quad of one sheet
 * frame: upright items turn about the vertical axis to face the camera in
 * the vertex shader; flat items lie on the ground at their own angle.
 *
 * Nothing runs per item on the CPU each frame except the light: every item
 * keeps a colour sampled from a light source the caller gives (for example
 * the map's light grid, mixed by time of day), refreshed a slice of the
 * items per frame so a clock moving the light costs little. Items are
 * alpha-tested, write depth and cast no shadows (they are too small to
 * need them; the baked light already darkens them in shade).
 *
 * Nothing is drawn until `build` is called; `dispose` removes everything.
 */

import { VertexBuffer } from "@babylonjs/core/Buffers/buffer";
import { Effect } from "@babylonjs/core/Materials/effect";
import { ShaderMaterial } from "@babylonjs/core/Materials/shaderMaterial";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData";
import type { Observer } from "@babylonjs/core/Misc/observable";
import type { Scene } from "@babylonjs/core/scene";
import { FRAME_SHEET_FRAGMENT, type FrameSheet } from "./SpriteMaterials";

const VERTEX = `
precision highp float;
attribute vec3 position;
attribute vec2 uv;
// x, y: the corner's offset (world units); z: 1 for a flat item (x, y are then ground x, z)
attribute vec3 corner;
attribute vec3 light;
uniform mat4 viewProjection;
uniform vec3 cameraRightFlat;
uniform float time;
uniform float wind;
varying vec2 vUV;
varying vec3 vLight;
void main(void) {
  vec3 p = position;
  if (corner.z > 0.5) {
    p += vec3(corner.x, 0.6, corner.y);
  } else {
    // Sway: the top corners move, the foot stays; each item out of step with its neighbours
    float phase = position.x * 0.05 + position.z * 0.07;
    float speed = 0.5 + 2.5 * wind;
    float gust = wind > 0.0 ? 0.6 + 0.4 * sin(time * 0.4 + position.x * 0.0015 - position.z * 0.001) : 1.0;
    float lean = (0.05 + 0.3 * wind) * gust * sin(time * speed + phase) + 0.03 * sin(time * speed * 2.7 + phase * 1.9);
    p += cameraRightFlat * (corner.x + lean * corner.y) + vec3(0.0, corner.y, 0.0);
  }
  gl_Position = viewProjection * vec4(p, 1.0);
  vUV = uv;
  vLight = light;
}
`;

const FRAGMENT = FRAME_SHEET_FRAGMENT;

export type ScatterSheet = FrameSheet;

export interface ScatterItem {
  /** Where the item stands (Babylon axes): the middle of its foot, or its centre if flat. */
  position: Vector3;
  /** Frame index in the sheet, row-major. */
  frame: number;
  /** World units per art pixel. */
  unitsPerPixel: number;
  /** Lies on the ground (litter, rubble) instead of standing up (grass, bottles). */
  flat: boolean;
  /** Flat items: turn on the ground, radians. */
  angle?: number;
  /** Mirror the frame. */
  flip?: boolean;
}

/** Light at a point (Babylon axes) as linear RGB, written into `out`; false when there is none. */
export type ScatterLightSource = (position: Vector3, out: [number, number, number]) => boolean;

export class ScatterSprites {
  readonly material: ShaderMaterial;
  exposure = 1;
  /** Wind, 0 (calm: a slow small sway) .. 1 (strong swings in gusts). */
  wind = 0;
  /** Items re-lit per frame. */
  relightPerFrame = 600;
  /**
   * Null: items are re-lit all the time, `relightPerFrame` a frame. A number:
   * a revision of the light (the game changes it when the light changes);
   * every item is re-lit once after each change, then no more.
   */
  lightRevision: number | null = null;
  private litRevision: number | null = null;
  /** Items still to re-light since the light last changed. */
  private pending = 0;
  private mesh: Mesh | null = null;
  private items: ScatterItem[] = [];
  private lights = new Float32Array(0);
  private cursor = 0;
  private readonly sample: [number, number, number] = [1, 1, 1];
  private readonly probe = new Vector3();
  private readonly observer: Observer<Scene>;

  constructor(
    private readonly scene: Scene,
    private readonly sheet: ScatterSheet,
    private readonly lightAt: ScatterLightSource | null,
  ) {
    Effect.ShadersStore.scatterSpritesVertexShader = VERTEX;
    Effect.ShadersStore.scatterSpritesFragmentShader = FRAGMENT;
    const material = new ShaderMaterial(
      "scatterSprites",
      scene,
      { vertex: "scatterSprites", fragment: "scatterSprites" },
      {
        attributes: ["position", "uv", "corner", "light"],
        uniforms: ["viewProjection", "cameraRightFlat", "exposure", "time", "wind"],
        samplers: ["sheet"],
      },
    );
    material.backFaceCulling = false;
    material.setTexture("sheet", sheet.texture);
    this.material = material;

    const right = new Vector3();
    this.observer = scene.onBeforeRenderObservable.add(() => {
      if (!this.mesh) return;
      const camera = scene.activeCamera;
      if (camera) {
        const view = camera.getViewMatrix();
        // The camera's right axis, flattened so upright items stay upright
        right.set(view.m[0], 0, view.m[8]);
        if (right.lengthSquared() < 1e-6) right.set(1, 0, 0);
        right.normalize();
        material.setVector3("cameraRightFlat", right);
      }
      material.setFloat("exposure", this.exposure);
      material.setFloat("time", (performance.now() / 1000) % 3600);
      material.setFloat("wind", Math.max(0, Math.min(1, this.wind)));
      if (this.lightRevision === null) {
        this.relight(this.relightPerFrame);
        return;
      }
      if (this.lightRevision !== this.litRevision) {
        this.litRevision = this.lightRevision;
        this.pending = this.items.length;
      }
      if (this.pending > 0) {
        const n = Math.min(this.pending, this.relightPerFrame);
        this.pending -= n;
        this.relight(n);
      }
    });
  }

  get count(): number {
    return this.items.length;
  }

  /** Replace the items and build the mesh; every item is lit once now. */
  build(items: readonly ScatterItem[]): void {
    this.mesh?.dispose();
    this.mesh = null;
    this.items = [...items];
    if (!this.items.length) return;
    const { frameWidth, frameHeight, columns, rows } = this.sheet;
    const positions = new Float32Array(this.items.length * 12);
    const uvs = new Float32Array(this.items.length * 8);
    const corners = new Float32Array(this.items.length * 12);
    const indices = new Uint32Array(this.items.length * 6);
    this.lights = new Float32Array(this.items.length * 12).fill(1);
    // Half a texel in from each frame's edge, so neighbours do not bleed in
    const inU = 0.5 / (frameWidth * columns);
    const inV = 0.5 / (frameHeight * rows);
    this.items.forEach((item, n) => {
      const column = item.frame % columns;
      const row = Math.floor(item.frame / columns) % rows;
      const u0 = column / columns + inU;
      const u1 = (column + 1) / columns - inU;
      // Row 0 at the top of the image; textures load with invertY, so v grows upwards
      const v1 = 1 - row / rows - inV;
      const v0 = 1 - (row + 1) / rows + inV;
      const [ua, ub] = item.flip ? [u1, u0] : [u0, u1];
      const w = frameWidth * item.unitsPerPixel;
      const h = frameHeight * item.unitsPerPixel;
      const quad: [number, number, number, number][] = [
        [-w / 2, 0, ua, v0],
        [w / 2, 0, ub, v0],
        [w / 2, h, ub, v1],
        [-w / 2, h, ua, v1],
      ];
      const cos = Math.cos(item.angle ?? 0);
      const sin = Math.sin(item.angle ?? 0);
      quad.forEach(([x, y, u, v], k) => {
        const o = n * 4 + k;
        positions.set([item.position.x, item.position.y, item.position.z], o * 3);
        uvs.set([u, v], o * 2);
        if (item.flat) {
          // Centred on its position, turned by its angle
          const fx = x;
          const fy = y - h / 2;
          corners.set([fx * cos - fy * sin, fx * sin + fy * cos, 1], o * 3);
        } else {
          corners.set([x, y, 0], o * 3);
        }
      });
      indices.set([n * 4, n * 4 + 1, n * 4 + 2, n * 4, n * 4 + 2, n * 4 + 3], n * 6);
    });
    const mesh = new Mesh("scatterSprites", this.scene);
    const data = new VertexData();
    data.positions = positions;
    data.uvs = uvs;
    data.indices = indices;
    data.applyToMesh(mesh, false);
    const engine = this.scene.getEngine();
    mesh.setVerticesBuffer(new VertexBuffer(engine, corners, "corner", false, false, 3));
    mesh.setVerticesBuffer(new VertexBuffer(engine, this.lights, "light", true, false, 3));
    mesh.material = this.material;
    // The shader moves corners off the positions; pad the bounds by the largest item
    const pad = Math.max(
      ...this.items.map((i) => Math.max(this.sheet.frameWidth, this.sheet.frameHeight) * i.unitsPerPixel),
    );
    const bounds = mesh.getBoundingInfo();
    const min = bounds.minimum.subtract(new Vector3(pad, 0, pad));
    const max = bounds.maximum.add(new Vector3(pad, pad, pad));
    mesh.buildBoundingInfo(min, max);
    mesh.isPickable = false;
    this.mesh = mesh;
    this.cursor = 0;
    this.relight(this.items.length);
  }

  /** Re-light the next `count` items from the light source and upload the colours. */
  private relight(count: number): void {
    const mesh = this.mesh;
    if (!mesh || !this.lightAt || !this.items.length) return;
    const n = Math.min(count, this.items.length);
    for (let i = 0; i < n; i++) {
      const index = this.cursor;
      this.cursor = (this.cursor + 1) % this.items.length;
      const item = this.items[index];
      this.probe.copyFrom(item.position);
      this.probe.y += 8;
      if (!this.lightAt(this.probe, this.sample)) continue;
      for (let k = 0; k < 4; k++) this.lights.set(this.sample, (index * 4 + k) * 3);
    }
    mesh.updateVerticesData("light", this.lights, false, false);
  }

  setEnabled(enabled: boolean): void {
    this.mesh?.setEnabled(enabled);
  }

  dispose(): void {
    this.scene.onBeforeRenderObservable.remove(this.observer);
    this.mesh?.dispose();
    this.mesh = null;
    this.material.dispose();
    this.items = [];
  }
}
