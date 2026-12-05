/**
 * PaintedLightmaps - the texture-space watercolour (`r_watercolor_mode 1`):
 * the BSP world's lightmaps are painted once, at map load or when the mode is
 * switched on, and the painted copies replace them on the materials. The
 * light is flattened into three tones with world-fixed ragged borders, laid
 * down as brush dabs, run through a short wet-paper simulation (pooled edges
 * at the borders of light and shadow) and granulated
 * (WatercolorTexturePainter). The paint is part of the surfaces, so nothing
 * slides over the world when the camera turns, and drawing costs what it did.
 *
 * Every Standard or PBR material reading a 2D lightmap through UV2 is
 * painted, grouped by its lightmap (a page or the atlas). Layered lightmaps
 * (texture arrays, FBSP's baked-lighting plugin) and shader materials keep
 * their own. The originals stay; switching the mode off puts them back.
 *
 * Painting runs in a worker where there is one, else on this thread.
 */

import { VertexBuffer } from "@babylonjs/core/Buffers/buffer";
import { Constants } from "@babylonjs/core/Engines/constants";
import type { Material } from "@babylonjs/core/Materials/material";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture";
import { Texture } from "@babylonjs/core/Materials/Textures/texture";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import type { Scene } from "@babylonjs/core/scene";
import { devLog } from "../core/DevLog";
import type { PaintReply, PaintRequest } from "./WatercolorPaintWorker";
import { type LightmapPaintInput, type LightmapPaintSettings, paintLightmap } from "./WatercolorTexturePainter";

type LitMaterial = StandardMaterial | PBRMaterial;

interface Group {
  original: BaseTexture;
  materials: Set<LitMaterial>;
  meshes: AbstractMesh[];
}

/** Paints with a worker, or on this thread where workers are missing (tests, Node). */
export type LightmapPainter = (input: LightmapPaintInput, settings: LightmapPaintSettings) => Promise<Uint8Array>;

function workerPainter(): LightmapPainter | null {
  if (typeof Worker === "undefined") return null;
  let worker: Worker;
  try {
    worker = new Worker(new URL("./WatercolorPaintWorker.ts", import.meta.url), { type: "module" });
  } catch {
    return null;
  }
  let next = 0;
  const waiting = new Map<number, (pixels: Uint8Array) => void>();
  worker.onmessage = (event: MessageEvent<PaintReply>) => {
    waiting.get(event.data.id)?.(event.data.pixels);
    waiting.delete(event.data.id);
  };
  return (input, settings) =>
    new Promise((resolve) => {
      const id = ++next;
      waiting.set(id, resolve);
      const request: PaintRequest = { id, input, settings };
      worker.postMessage(request);
    });
}

const threadPainter: LightmapPainter = async (input, settings) => paintLightmap(input, settings);

/** The 2D lightmap a material reads through UV2, if any. */
function lightmapOf(material: Material | null): BaseTexture | null {
  if (!(material instanceof StandardMaterial || material instanceof PBRMaterial)) return null;
  const texture = material.lightmapTexture;
  if (texture?.coordinatesIndex !== 1 || texture.is2DArray || texture.is3D || texture.isCube) return null;
  return texture;
}

async function pixelsOf(texture: BaseTexture): Promise<{ size: number; pixels: Uint8Array } | null> {
  const { width, height } = texture.getSize();
  if (!width || width !== height) return null;
  const view = texture.getInternalTexture()?._bufferView;
  if (view instanceof Uint8Array && view.length === width * height * 4) return { size: width, pixels: view };
  const read = await texture.readPixels()?.catch(() => null);
  if (read instanceof Uint8Array && read.length === width * height * 4) return { size: width, pixels: read };
  return null;
}

function surfaceOf(mesh: AbstractMesh): LightmapPaintInput["surfaces"][number] | null {
  const positions = mesh.getVerticesData(VertexBuffer.PositionKind);
  const uvs = mesh.getVerticesData(VertexBuffer.UV2Kind);
  const indices = mesh.getIndices();
  if (!positions || !uvs || !indices) return null;
  const m = mesh.computeWorldMatrix(true).m;
  const world = new Float32Array(positions.length);
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i],
      y = positions[i + 1],
      z = positions[i + 2];
    world[i] = x * m[0] + y * m[4] + z * m[8] + m[12];
    world[i + 1] = x * m[1] + y * m[5] + z * m[9] + m[13];
    world[i + 2] = x * m[2] + y * m[6] + z * m[10] + m[14];
  }
  return { positions: world, uvs: Float32Array.from(uvs), indices: Uint32Array.from(indices) };
}

export class PaintedLightmaps {
  private painted = new Map<BaseTexture, RawTexture>();
  private swapped = new Map<LitMaterial, BaseTexture>();
  private generation = 0;
  private painter: LightmapPainter | null = null;

  constructor(
    private readonly scene: Scene,
    painter?: LightmapPainter,
  ) {
    this.painter = painter ?? null;
  }

  /** Lightmaps painted and swapped in now. */
  get count(): number {
    return this.painted.size;
  }

  /**
   * Paint every lightmap the scene's lit materials read and swap the painted
   * copies in. A call made while one runs supersedes it. Resolves with the
   * number of lightmaps painted.
   */
  async paint(settings: LightmapPaintSettings, scale: number): Promise<number> {
    const generation = ++this.generation;
    this.restore();
    const groups = new Map<BaseTexture, Group>();
    for (const mesh of this.scene.meshes) {
      const material = mesh.material;
      const lightmap = lightmapOf(material);
      if (!lightmap) continue;
      let group = groups.get(lightmap);
      if (!group) {
        group = { original: lightmap, materials: new Set(), meshes: [] };
        groups.set(lightmap, group);
      }
      group.materials.add(material as LitMaterial);
      group.meshes.push(mesh);
    }
    this.painter ??= workerPainter() ?? threadPainter;
    const painter = this.painter;
    const started = performance.now();
    const jobs = [...groups.values()].map(async (group) => {
      const source = await pixelsOf(group.original);
      if (!source) return null;
      const surfaces = group.meshes.map(surfaceOf).filter((s) => s !== null);
      const input: LightmapPaintInput = {
        size: source.size,
        pixels: Uint8Array.from(source.pixels),
        level: group.original.level || 1,
        scale,
        surfaces,
      };
      const pixels = await painter(input, settings);
      return { group, pixels, size: Math.round(Math.sqrt(pixels.length / 4)) };
    });
    const results = await Promise.all(jobs);
    if (generation !== this.generation) return 0;
    for (const result of results) {
      if (!result) continue;
      const { group, pixels, size } = result;
      const texture = RawTexture.CreateRGBATexture(
        pixels,
        size,
        size,
        this.scene,
        false,
        false,
        Texture.BILINEAR_SAMPLINGMODE,
        Constants.TEXTURETYPE_UNSIGNED_BYTE,
      );
      texture.name = `${group.original.name} (painted)`;
      texture.coordinatesIndex = 1;
      texture.level = group.original.level;
      texture.wrapU = group.original.wrapU;
      texture.wrapV = group.original.wrapV;
      this.painted.set(group.original, texture);
      for (const material of group.materials) {
        this.swapped.set(material, group.original);
        material.lightmapTexture = texture;
        // A frozen material (the static world) skips its bindings until forced
        if (material.isFrozen) material.markDirty(true);
      }
    }
    devLog(`[Watercolor] Painted ${this.painted.size} lightmaps in ${Math.round(performance.now() - started)} ms`);
    return this.painted.size;
  }

  /** The materials whose lightmaps are painted now. */
  materials(): IterableIterator<LitMaterial> {
    return this.swapped.keys();
  }

  /** Put the original lightmaps back and drop the painted ones. */
  restore(): void {
    for (const [material, original] of this.swapped) {
      if (!this.scene.materials.includes(material)) continue;
      material.lightmapTexture = original;
      if (material.isFrozen) material.markDirty(true);
    }
    this.swapped.clear();
    for (const texture of this.painted.values()) texture.dispose();
    this.painted.clear();
  }

  /** Stop any paint in progress and restore. */
  dispose(): void {
    this.generation++;
    this.restore();
  }
}
