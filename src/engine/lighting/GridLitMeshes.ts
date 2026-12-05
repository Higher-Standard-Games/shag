/**
 * Light static meshes from the map's light grid, per vertex, the way Quake 3
 * lights models (ambient plus directional times N·L), so a model placed at
 * run time follows the baked light: darker in a building's shadow, warm by
 * a lamp, and, with a mixed grid (day/night lightmap sets), the clock.
 *
 * The meshes' materials stop using scene lights (`unlit` for PBR,
 * `disableLighting` for standard materials) and take the light as vertex
 * colours, which both multiply into the base colour. The colours are
 * recomputed when `update` finds the light at the probes changed, so a
 * slow clock costs a few thousand grid samples now and then, not every
 * frame. `restore` puts the materials back.
 *
 * Off unless a game creates one: SHAG lights models with scene lights.
 */

import { VertexBuffer } from "@babylonjs/core/Buffers/buffer";
import type { Material } from "@babylonjs/core/Materials/material";
import { Matrix, Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import type { BspLightVol } from "../loader/bsp/BspLoader";

export type GridSampler = (position: Vector3, out: BspLightVol) => BspLightVol | null;

interface LitMesh {
  mesh: AbstractMesh;
  /** World positions and normals, flat xyz. */
  positions: Float32Array;
  normals: Float32Array;
  colors: Float32Array;
  hadColors: boolean;
}

export class GridLitMeshes {
  private readonly meshes: LitMesh[] = [];
  private readonly materials = new Map<Material, { unlit?: boolean; disableLighting?: boolean }>();
  private readonly sample: BspLightVol = { ambient: [0, 0, 0], directional: [0, 0, 0], direction: [0, 0] };
  private readonly point = new Vector3();
  private readonly toLight = new Vector3();
  private signature = "";
  private age = Number.POSITIVE_INFINITY;
  /** Grid bytes to light (Q3 grids are 0..255). */
  gridScale = 2 / 255;
  /** Multiplies the light. */
  exposure = 1;
  /** Light reaching round the terminator, 0 (Lambert) to 1 (flat). */
  wrap = 0.2;
  /** Light when the grid has nothing at a vertex. */
  fallback: [number, number, number] = [1, 1, 1];
  /** Seconds between checks for a change of light. */
  interval = 0.25;

  constructor(private readonly sampler: () => GridSampler | null) {}

  /** Whether it holds any meshes. */
  get active(): boolean {
    return this.meshes.length > 0;
  }

  /** Take over these meshes' lighting; their world matrices must be final. */
  add(meshes: AbstractMesh[]): void {
    for (const mesh of meshes) {
      const local = mesh.getVerticesData(VertexBuffer.PositionKind);
      const localNormals = mesh.getVerticesData(VertexBuffer.NormalKind);
      if (!local || !localNormals || !mesh.material) continue;
      const world = mesh.computeWorldMatrix(true);
      const normalMatrix = Matrix.Identity();
      world.invertToRef(normalMatrix);
      normalMatrix.transposeToRef(normalMatrix);
      const count = local.length / 3;
      const positions = new Float32Array(count * 3);
      const normals = new Float32Array(count * 3);
      const p = new Vector3();
      const n = new Vector3();
      for (let i = 0; i < count; i++) {
        Vector3.TransformCoordinatesFromFloatsToRef(local[i * 3], local[i * 3 + 1], local[i * 3 + 2], world, p);
        Vector3.TransformNormalFromFloatsToRef(
          localNormals[i * 3],
          localNormals[i * 3 + 1],
          localNormals[i * 3 + 2],
          normalMatrix,
          n,
        );
        n.normalize();
        positions.set([p.x, p.y, p.z], i * 3);
        normals.set([n.x, n.y, n.z], i * 3);
      }
      const hadColors = mesh.isVerticesDataPresent(VertexBuffer.ColorKind);
      const colors = new Float32Array(count * 4).fill(1);
      mesh.setVerticesData(VertexBuffer.ColorKind, colors, true, 4);
      mesh.useVertexColors = true;
      mesh.hasVertexAlpha = false;
      this.takeMaterial(mesh.material);
      this.meshes.push({ mesh, positions, normals, colors, hadColors });
    }
    this.signature = "";
    this.age = Number.POSITIVE_INFINITY;
  }

  private takeMaterial(material: Material): void {
    if (this.materials.has(material)) return;
    const m = material as Material & { unlit?: boolean; disableLighting?: boolean };
    if (m.unlit !== undefined) {
      this.materials.set(material, { unlit: m.unlit });
      m.unlit = true;
    } else if (m.disableLighting !== undefined) {
      this.materials.set(material, { disableLighting: m.disableLighting });
      m.disableLighting = true;
    }
  }

  /** Re-light when the light changed; call once a frame. */
  update(dt: number): void {
    if (!this.meshes.length) return;
    this.age += dt;
    if (this.age < this.interval) return;
    this.age = 0;
    // A cheap fingerprint: the light at each mesh's first vertex, and the settings
    const sampler = this.sampler();
    let signature = `${this.exposure.toFixed(3)} ${this.wrap.toFixed(3)} ${!!sampler}`;
    for (const entry of this.meshes) {
      this.point.set(entry.positions[0], entry.positions[1], entry.positions[2]);
      const grid = sampler?.(this.point, this.sample);
      if (grid) signature += ` ${grid.ambient.join(",")} ${grid.directional.join(",")} ${grid.direction.join(",")}`;
    }
    if (signature === this.signature) return;
    this.signature = signature;
    for (const entry of this.meshes) this.light(entry, sampler);
  }

  private light(entry: LitMesh, sampler: GridSampler | null): void {
    const { positions, normals, colors } = entry;
    const s = this.gridScale;
    const k = this.exposure;
    for (let i = 0; i < positions.length / 3; i++) {
      this.point.set(positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]);
      const grid = sampler?.(this.point, this.sample);
      let r = this.fallback[0];
      let g = this.fallback[1];
      let b = this.fallback[2];
      if (grid) {
        // Q3 direction bytes: longitude from +Z, latitude round Z; Q3 (x, y, z) is Babylon (x, z, y)
        const longitude = (grid.direction[0] / 256) * Math.PI * 2;
        const latitude = (grid.direction[1] / 256) * Math.PI * 2;
        const sinLongitude = Math.sin(longitude);
        this.toLight.set(Math.cos(latitude) * sinLongitude, Math.cos(longitude), Math.sin(latitude) * sinLongitude);
        const cos =
          normals[i * 3] * this.toLight.x + normals[i * 3 + 1] * this.toLight.y + normals[i * 3 + 2] * this.toLight.z;
        const direct = Math.max(0, cos * (1 - this.wrap) + this.wrap);
        r = (grid.ambient[0] + grid.directional[0] * direct) * s;
        g = (grid.ambient[1] + grid.directional[1] * direct) * s;
        b = (grid.ambient[2] + grid.directional[2] * direct) * s;
      }
      colors[i * 4] = r * k;
      colors[i * 4 + 1] = g * k;
      colors[i * 4 + 2] = b * k;
      colors[i * 4 + 3] = 1;
    }
    entry.mesh.updateVerticesData(VertexBuffer.ColorKind, colors);
  }

  /** Hand the meshes back to scene lights. */
  restore(): void {
    for (const { mesh, hadColors } of this.meshes) {
      if (mesh.isDisposed()) continue;
      if (!hadColors) {
        (mesh as AbstractMesh & { removeVerticesData?: (kind: string) => void }).removeVerticesData?.(
          VertexBuffer.ColorKind,
        );
        mesh.useVertexColors = false;
      }
    }
    for (const [material, was] of this.materials) {
      const m = material as Material & { unlit?: boolean; disableLighting?: boolean };
      if (was.unlit !== undefined) m.unlit = was.unlit;
      if (was.disableLighting !== undefined) m.disableLighting = was.disableLighting;
    }
    this.meshes.length = 0;
    this.materials.clear();
    this.signature = "";
  }
}
