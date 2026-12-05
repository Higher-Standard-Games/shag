/**
 * Many still sprite stacks of one model in one draw: the `StackedSprite`
 * look (a pile of pixel slices that reads as a voxel object and turns with
 * the camera) for objects that stay put, such as tents, lamps and parked
 * trucks, placed by the hundred on a map.
 *
 * A `StackedSprite` is a mesh of its own, so each one is a draw in every
 * pass. Here the slices are built once and every copy is a thin instance
 * with its own matrix (position, heading, an optional uniform scale) and its
 * light as the instance colour, which Babylon multiplies with the slices'
 * vertex colour (the darkening towards the bottom).
 *
 * The light grid is sampled for a share of the instances each frame
 * (`relightEvery`), since still objects only change light with the clock.
 *
 * Glow: an optional second sheet in the same layout holds only the pixels
 * that give light (a lamp's head, a lit window, a fire), clear elsewhere.
 * It is drawn as its own thin-instanced mesh, unlit and additive, its
 * strength per instance (`setGlow`) times `glowLevel`, so a map can light
 * some lamps and leave others dead and fade them all with the clock.
 *
 * Off unless a game creates one; no shared state.
 */

import { Constants } from "@babylonjs/core/Engines/constants";
import { Material } from "@babylonjs/core/Materials/material";
import type { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import type { Texture } from "@babylonjs/core/Materials/Textures/texture";
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Matrix, Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData";
import "@babylonjs/core/Meshes/thinInstanceMesh";
import type { Scene } from "@babylonjs/core/scene";
import type { BspLightVol } from "../loader/bsp/BspLoader";
import { BspManager } from "../loader/bsp/BspManager";
import { LitSprite } from "./LitSprite";
import { type StackSheet, sliceMaterial, stackGeometry } from "./StackedSprite";

export interface StackBatchOptions {
  /** World units per art pixel across a slice. */
  unitsPerPixel: number;
  /** World units between two slices; `unitsPerPixel` when left out. */
  layerHeight?: number;
  /** Copies of each slice through its layer (StackedSprite `fillFor`); 3 when left out. */
  fill?: number;
  /** Brightness of the bottom layer against the top one. */
  baseShade?: number;
  /** Linear light per light grid byte step (1/255 for q3map2 grids). */
  gridScale?: number;
  exposure?: number;
  /** Share of the directional light that reaches surfaces facing away from it. */
  wrap?: number;
  /** Light without a grid. */
  fallback?: Color3;
  /** Height above an instance's root where the grid is sampled; half the stack's height when left out. */
  lightHeight?: number;
  /** Frames over which every instance re-samples the light grid once (8 when left out). */
  relightEvery?: number;
  /** The glow sheet (see the file comment); none when left out. */
  glow?: Texture;
  /**
   * More glow sheets in the same layout, each its own additive layer with
   * its own strength per copy (`setGlowLayer`): lamps that switch apart, as
   * a traffic light's red, amber and green. Layer 0 is `glow` when both are
   * given. None when left out.
   */
  glowLayers?: Texture[];
  /**
   * Ride the water: every copy bobs this many world units and rocks a
   * little, each on its own phase (boats at a quay). Rewrites the matrices
   * every frame, so keep it for batches of a few. Off when left out.
   */
  bob?: number;
}

interface Instance {
  position: Vector3;
  heading: number;
  scale: number;
  /** Stretch upright on top of `scale` (a tower's legs to its height). */
  stretch: number;
  glow: number;
  /** Strength of each extra glow layer (`glowLayers`), 0 when unset. */
  layers: number[];
}

const UP = new Vector3(0, 1, 0);

export class StackBatch {
  readonly mesh: Mesh;
  readonly material: StandardMaterial;
  readonly glowMesh: Mesh | null = null;
  readonly glowMaterial: StandardMaterial | null = null;
  /** The glow layers' meshes and materials, `glow` first when given (see `glowLayers`). */
  readonly glowMeshes: Mesh[] = [];
  readonly glowMaterials: StandardMaterial[] = [];
  /** How many of `glowMeshes` come from `glowLayers` (they follow the one from `glow`). */
  private readonly layerCount: number;
  private layerColors: Float32Array[] = [];
  /** Length (local X), width (local Z) and height of the model at scale 1, world units. */
  readonly length: number;
  readonly width: number;
  readonly height: number;
  exposure: number;
  wrap: number;
  /** Scales every instance's glow (0 = all dark), e.g. by the time of day. */
  glowLevel = 1;

  private readonly instances: Instance[] = [];
  private matrices = new Float32Array(0);
  private colors = new Float32Array(0);
  private glowColors = new Float32Array(0);
  private built = false;
  private dirtyGlow = true;
  private lastGlowLevel = -1;
  private cursor = 0;
  private readonly relightEvery: number;
  private readonly bob: number;
  private readonly started = performance.now();
  private readonly gridScale: number;
  private readonly lightHeight: number;
  private readonly fallback: Color3;
  private readonly sample: BspLightVol = { ambient: [0, 0, 0], directional: [0, 0, 0], direction: [0, 0] };
  private readonly probe = new Vector3();
  private readonly toLight = new Vector3();

  constructor(
    name: string,
    readonly sheet: StackSheet,
    scene: Scene,
    options: StackBatchOptions,
  ) {
    const upp = options.unitsPerPixel;
    const layer = options.layerHeight ?? upp;
    const fill = Math.max(1, Math.round(options.fill ?? 3));
    this.length = sheet.sliceWidth * upp;
    this.width = sheet.sliceHeight * upp;
    this.height = sheet.count * layer;
    this.exposure = options.exposure ?? 1;
    this.wrap = options.wrap ?? 0.5;
    this.gridScale = options.gridScale ?? 1 / 255;
    this.lightHeight = options.lightHeight ?? this.height * 0.5;
    this.fallback = options.fallback ?? new Color3(1, 1, 1);
    this.relightEvery = Math.max(1, Math.floor(options.relightEvery ?? 8));
    this.bob = options.bob ?? 0;

    const geometry = stackGeometry(sheet, upp, layer, fill, options.baseShade ?? 0.8);
    const data = new VertexData();
    data.positions = geometry.positions;
    data.normals = geometry.normals;
    data.uvs = geometry.uvs;
    data.colors = geometry.colors;
    data.indices = geometry.indices;
    this.mesh = new Mesh(name, scene);
    data.applyToMesh(this.mesh);
    this.mesh.isPickable = false;
    this.mesh.alwaysSelectAsActiveMesh = true;
    this.material = sliceMaterial(`${name}-material`, sheet.texture, scene);
    this.material.emissiveColor.set(1, 1, 1);
    this.mesh.material = this.material;

    const sheets = [...(options.glow ? [options.glow] : []), ...(options.glowLayers ?? [])];
    this.layerCount = options.glowLayers?.length ?? 0;
    sheets.forEach((texture, k) => {
      const glow = new Mesh(`${name}-glow${k ? k : ""}`, scene);
      const gd = new VertexData();
      gd.positions = geometry.positions;
      gd.normals = geometry.normals;
      gd.uvs = geometry.uvs;
      gd.indices = geometry.indices;
      gd.applyToMesh(glow);
      glow.isPickable = false;
      glow.alwaysSelectAsActiveMesh = true;
      const material = sliceMaterial(`${name}-glow${k ? k : ""}-material`, texture, scene);
      material.emissiveColor.set(1, 1, 1);
      material.alphaMode = Constants.ALPHA_ADD;
      material.transparencyMode = Material.MATERIAL_ALPHATESTANDBLEND;
      material.disableDepthWrite = true;
      material.zOffset = -1;
      glow.material = material;
      this.glowMeshes.push(glow);
      this.glowMaterials.push(material);
    });
    if (options.glow) {
      this.glowMesh = this.glowMeshes[0];
      this.glowMaterial = this.glowMaterials[0];
    }
  }

  /** The mesh of extra glow layer `layer` (`glowLayers`). */
  private layerMesh(layer: number): Mesh | undefined {
    return this.glowMeshes[this.glowMeshes.length - this.layerCount + layer];
  }

  get count(): number {
    return this.instances.length;
  }

  /**
   * Add a copy: `position` the middle of its footprint on the ground (Babylon
   * axes), `heading` radians about the vertical (0 = the model's front along
   * +X), `scale` uniform, `stretch` an extra upright scale (1 = none), `glow`
   * its glow strength. Returns its index. Call `build` after the last one.
   */
  add(position: Vector3, heading: number, scale = 1, glow = 1, stretch = 1): number {
    this.instances.push({ position: position.clone(), heading, scale, stretch, glow, layers: [] });
    this.built = false;
    return this.instances.length - 1;
  }

  /** This copy's glow strength (0 = dark). */
  setGlow(index: number, glow: number): void {
    const instance = this.instances[index];
    if (!instance || instance.glow === glow) return;
    instance.glow = glow;
    this.dirtyGlow = true;
  }

  /** This copy's strength on extra glow layer `layer` (`glowLayers`; 0 = dark). */
  setGlowLayer(index: number, layer: number, glow: number): void {
    const instance = this.instances[index];
    if (!instance || layer < 0 || layer >= this.layerCount || (instance.layers[layer] ?? 0) === glow) return;
    instance.layers[layer] = glow;
    this.dirtyGlow = true;
  }

  /** Write the instance buffers (after adding) and light every copy once. */
  build(): void {
    const n = this.instances.length;
    this.matrices = new Float32Array(n * 16);
    this.colors = new Float32Array(n * 4);
    this.writeMatrices(0);
    for (let i = 0; i < n; i++) this.colors[i * 4 + 3] = 1;
    this.mesh.thinInstanceSetBuffer("matrix", this.matrices, 16, !this.bob);
    for (let i = 0; i < n; i++) this.relight(i);
    this.mesh.thinInstanceSetBuffer("color", this.colors, 4, false);
    if (this.glowMesh) {
      this.glowMesh.thinInstanceSetBuffer("matrix", this.matrices, 16, !this.bob);
      this.glowColors = new Float32Array(n * 4);
      this.glowMesh.thinInstanceSetBuffer("color", this.glowColors, 4, false);
      this.dirtyGlow = true;
    }
    this.layerColors = [];
    for (let k = 0; k < this.layerCount; k++) {
      const mesh = this.layerMesh(k);
      const colors = new Float32Array(n * 4);
      this.layerColors.push(colors);
      mesh?.thinInstanceSetBuffer("matrix", this.matrices, 16, !this.bob);
      mesh?.thinInstanceSetBuffer("color", colors, 4, false);
      this.dirtyGlow = true;
    }
    this.built = true;
    this.update();
  }

  /** Re-light a share of the copies and refresh the glow. Call once a frame. */
  update(): void {
    if (!this.built) return;
    const n = this.instances.length;
    if (this.bob && n) {
      this.writeMatrices((performance.now() - this.started) / 1000);
      this.mesh.thinInstanceBufferUpdated("matrix");
      for (const mesh of this.glowMeshes) mesh.thinInstanceBufferUpdated("matrix");
    }
    if (n) {
      const share = Math.ceil(n / this.relightEvery);
      for (let k = 0; k < share; k++) {
        this.relight(this.cursor);
        this.cursor = (this.cursor + 1) % n;
      }
      this.mesh.thinInstanceBufferUpdated("color");
    }
    if (this.glowMeshes.length && (this.dirtyGlow || this.lastGlowLevel !== this.glowLevel)) {
      const level = Math.max(0, this.glowLevel);
      const write = (colors: Float32Array, i: number, g: number) => {
        colors[i * 4] = g;
        colors[i * 4 + 1] = g;
        colors[i * 4 + 2] = g;
        colors[i * 4 + 3] = g > 0 ? 1 : 0;
      };
      this.instances.forEach((it, i) => {
        if (this.glowMesh) write(this.glowColors, i, it.glow * level);
        for (let k = 0; k < this.layerCount; k++) write(this.layerColors[k], i, (it.layers[k] ?? 0) * level);
      });
      if (this.glowMesh) this.glowMesh.thinInstanceBufferUpdated("color");
      for (let k = 0; k < this.layerCount; k++) this.layerMesh(k)?.thinInstanceBufferUpdated("color");
      for (const mesh of this.glowMeshes) mesh.setEnabled(level > 0 && this.mesh.isEnabled());
      this.dirtyGlow = false;
      this.lastGlowLevel = this.glowLevel;
    }
  }

  private readonly m = new Matrix();
  private readonly q = new Quaternion();
  private readonly s = new Vector3();
  private readonly p = new Vector3();

  /** Every copy's matrix at time `t` seconds (the bob's swell; still copies ignore it). */
  private writeMatrices(t: number): void {
    this.instances.forEach((it, i) => {
      this.p.copyFrom(it.position);
      let pitch = 0;
      let roll = 0;
      if (this.bob) {
        const phase = (it.position.x * 0.013 + it.position.z * 0.021) % (Math.PI * 2);
        this.p.y += Math.sin(t * 0.9 + phase) * this.bob;
        // Small rocking about the length and the beam, slower than the bob
        pitch = Math.sin(t * 0.63 + phase * 1.7) * 0.012;
        roll = Math.sin(t * 0.41 + phase * 0.6) * 0.005;
      }
      Quaternion.RotationYawPitchRollToRef(it.heading, pitch, roll, this.q);
      this.s.set(it.scale, it.scale * it.stretch, it.scale);
      Matrix.ComposeToRef(this.s, this.q, this.p, this.m);
      this.m.copyToArray(this.matrices, i * 16);
    });
  }

  setEnabled(on: boolean): void {
    this.mesh.setEnabled(on);
    for (const mesh of this.glowMeshes) mesh.setEnabled(on && this.glowLevel > 0);
  }

  private relight(i: number): void {
    const it = this.instances[i];
    const probe = this.probe.copyFrom(it.position);
    probe.y += this.lightHeight * it.scale * it.stretch;
    const grid =
      LitSprite.gridSource?.(probe, this.sample) ?? BspManager.getInstance().getLightingInto(probe, this.sample);
    let r: number;
    let g: number;
    let b: number;
    if (!grid) {
      r = this.fallback.r;
      g = this.fallback.g;
      b = this.fallback.b;
    } else {
      const longitude = (grid.direction[0] / 256) * Math.PI * 2;
      const latitude = (grid.direction[1] / 256) * Math.PI * 2;
      const sinLongitude = Math.sin(longitude);
      this.toLight.set(Math.cos(latitude) * sinLongitude, Math.cos(longitude), Math.sin(latitude) * sinLongitude);
      const up = Math.max(0, Vector3.Dot(this.toLight, UP));
      const direct = this.wrap + (1 - this.wrap) * up;
      const s = this.gridScale;
      r = grid.ambient[0] * s + grid.directional[0] * s * direct;
      g = grid.ambient[1] * s + grid.directional[1] * s * direct;
      b = grid.ambient[2] * s + grid.directional[2] * s * direct;
    }
    const e = this.exposure;
    this.colors[i * 4] = r * e;
    this.colors[i * 4 + 1] = g * e;
    this.colors[i * 4 + 2] = b * e;
  }

  dispose(): void {
    for (const material of this.glowMaterials) material.dispose();
    for (const mesh of this.glowMeshes) mesh.dispose();
    this.material.dispose();
    this.mesh.dispose();
  }
}
