/**
 * Glow surfaces in a few draws: lit windows, signs and lamps that
 * `LightmapMixer` turned into standard materials (base x lightmap, plus a
 * glow layer added after the light, `GlowAddPlugin`) are merged by their
 * images' shape into one mesh each, as SHAG's `mergeBspSurfaceArrays` merges
 * plain surfaces: the base images become layers of one texture array
 * (`BspSurfaceArrayPlugin`) and the glow images layers of another, read at the
 * same layer.
 *
 * SHAG's merge leaves them out: when it runs they are still SHAG glow-overlay
 * shader materials. A district tile has about thirty, one draw each.
 *
 * Two surfaces merge only when everything else that decides how they draw is
 * the same: lightmap, glow level, culling, vertex attributes, parent and the
 * map they belong to. Off unless called.
 */

import type { Material } from "@babylonjs/core/Materials/material";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import type { Scene } from "@babylonjs/core/scene";
import { BspSurfaceArrayPlugin, SURFACE_LAYER_KIND } from "../loader/bsp/BspSurfaceArrayPlugin";
import { createTextureArray, textureArrayShape } from "../rendering/TextureArrays";
import { GlowAddPlugin, MAX_ARRAY_LAYERS } from "./LightmapMixer";

/** Plugins a glow surface may carry and still merge: the mix is put on the merged material again, and SHAG fogs every new material. */
const MERGEABLE_PLUGINS = new Set(["GlowAdd", "LightmapMix", "DetailMap", "AtmosphericFog"]);
/** Image slots that must be empty: the arrays replace only the base and the glow. */
const EMPTY_SLOTS = ["bumpTexture", "specularTexture", "emissiveTexture", "opacityTexture", "ambientTexture"] as const;

export interface GlowMergeResult {
  /** Surfaces merged away. */
  merged: number;
  /** Meshes drawing them now. */
  meshes: number;
}

function sampling(texture: BaseTexture, scene: Scene): unknown {
  const shape = textureArrayShape(texture, scene.getEngine());
  if (!shape) return null;
  return [shape, texture.wrapU, texture.wrapV, texture.coordinatesIndex, texture.getInternalTexture()?.samplingMode];
}

/** The key of the glow surfaces this mesh can share a draw with, or null. */
function signature(mesh: AbstractMesh, scene: Scene): string | null {
  const material = mesh.material;
  if (!(mesh instanceof Mesh) || !(material instanceof StandardMaterial)) return null;
  const glow = material.pluginManager?.getPlugin<GlowAddPlugin>(GlowAddPlugin.NAME);
  const base = material.diffuseTexture;
  if (!glow || !base || material.detailMap?.isEnabled) return null;
  if (EMPTY_SLOTS.some((slot) => material[slot])) return null;
  if ((material.pluginManager?._plugins ?? []).some((plugin) => !MERGEABLE_PLUGINS.has(plugin.name))) return null;
  const baseSampling = sampling(base, scene);
  const glowSampling = sampling(glow.glow, scene);
  if (!baseSampling || !glowSampling) return null;
  const lightmap = material.lightmapTexture;
  const metadata = mesh.metadata ?? {};
  return JSON.stringify([
    baseSampling,
    glowSampling,
    glow.glow.level,
    base.level,
    lightmap?.uniqueId ?? null,
    lightmap?.level ?? null,
    material.useLightmapAsShadowmap,
    material.backFaceCulling,
    material.transparencyMode,
    material.alpha,
    material.specularColor.asArray(),
    material.maxSimultaneousLights,
    mesh.getVerticesDataKinds().sort(),
    [mesh.hasVertexAlpha, mesh.alphaIndex, mesh.renderingGroupId, mesh.layerMask, mesh.isPickable],
    [mesh.checkCollisions, mesh.receiveShadows, mesh.parent?.uniqueId ?? null],
    [metadata.tileNeighbour ?? null, metadata.lightmapIndex ?? null, !!metadata.lightmapAtlas],
  ]);
}

/**
 * Merge the glow surfaces among `meshes` that can share a draw. Run after
 * `LightmapMixer.attach` turned them into standard materials; attach the mix
 * again afterwards (the merged materials do not have it yet) and `prune` the
 * mixer of the materials merged away.
 */
export function mergeGlowSurfaces(meshes: readonly AbstractMesh[], scene: Scene): GlowMergeResult {
  const result: GlowMergeResult = { merged: 0, meshes: 0 };
  const groups = new Map<string, Mesh[]>();
  for (const mesh of meshes) {
    const key = signature(mesh, scene);
    if (!key) continue;
    const members = groups.get(key);
    if (members) members.push(mesh as Mesh);
    else groups.set(key, [mesh as Mesh]);
  }
  // A WebGPU device allows 256 array layers unless asked for more: a bigger
  // group is split into runs that fit, one draw each
  const runs: Mesh[][] = [];
  for (const members of groups.values()) {
    for (let i = 0; i < members.length; i += MAX_ARRAY_LAYERS) runs.push(members.slice(i, i + MAX_ARRAY_LAYERS));
  }
  for (const members of runs) {
    if (members.length < 2) continue;
    const materials = members.map((mesh) => mesh.material as StandardMaterial);
    const glows = materials.map((material) => material.pluginManager!.getPlugin<GlowAddPlugin>(GlowAddPlugin.NAME)!);
    const index = result.meshes;
    const base = createTextureArray(
      materials.map((material) => material.diffuseTexture!),
      scene,
      `glow_surface_base_${index}`,
    );
    const glow = createTextureArray(
      glows.map((plugin) => plugin.glow),
      scene,
      `glow_surface_glow_${index}`,
    );
    if (!base || !glow) {
      base?.dispose();
      glow?.dispose();
      continue;
    }
    const first = materials[0];
    // A fresh material set up as the mixer sets up a glow surface's (a clone would carry its plugins)
    const material = new StandardMaterial(`${first.name}_array`, scene);
    material.diffuseTexture = first.diffuseTexture;
    material.lightmapTexture = first.lightmapTexture;
    material.useLightmapAsShadowmap = first.useLightmapAsShadowmap;
    material.diffuseColor.copyFrom(first.diffuseColor);
    material.specularColor.copyFrom(first.specularColor);
    material.maxSimultaneousLights = first.maxSimultaneousLights;
    material.backFaceCulling = first.backFaceCulling;
    new BspSurfaceArrayPlugin(material, { base, bump: null, gloss: null });
    // The level is the first glow's: the clock dims every glow image by the same factor
    new GlowAddPlugin(material, glows[0].glow, glow);

    const mesh = mergeMeshes(members, scene);
    mesh.material = material;
    mesh.onDisposeObservable.addOnce(() => {
      material.dispose(false, false);
      base.dispose();
      glow.dispose();
    });
    for (const member of members) member.dispose(false, false);
    const used = new Set<Material>(materials);
    for (const old of used) if (old.getBindedMeshes().length === 0) old.dispose(false, false);
    result.merged += members.length;
    result.meshes++;
  }
  return result;
}

/** One mesh drawing every member, each vertex naming its member's layer. */
function mergeMeshes(members: Mesh[], scene: Scene): Mesh {
  const first = members[0];
  const merged = new Mesh(`${first.name}_glow_array`, scene);
  const counts = members.map((mesh) => mesh.getTotalVertices());
  const total = counts.reduce((sum, count) => sum + count, 0);
  for (const kind of first.getVerticesDataKinds()) {
    const size = first.getVertexBuffer(kind)!.getSize();
    const data = new Float32Array(total * size);
    let offset = 0;
    for (const mesh of members) {
      const source = mesh.getVerticesData(kind)!;
      data.set(source, offset);
      offset += source.length;
    }
    merged.setVerticesData(kind, data, false, size);
  }
  const layers = new Float32Array(total);
  const indices: number[] = [];
  let start = 0;
  members.forEach((mesh, layer) => {
    layers.fill(layer, start, start + counts[layer]);
    for (const index of mesh.getIndices() ?? []) indices.push(index + start);
    start += counts[layer];
  });
  merged.setVerticesData(SURFACE_LAYER_KIND, layers, false, 1);
  merged.setIndices(indices, total);
  merged.parent = first.parent;
  merged.isPickable = first.isPickable;
  merged.checkCollisions = first.checkCollisions;
  merged.receiveShadows = first.receiveShadows;
  merged.hasVertexAlpha = first.hasVertexAlpha;
  merged.alphaIndex = first.alphaIndex;
  merged.renderingGroupId = first.renderingGroupId;
  merged.layerMask = first.layerMask;
  const clusters = new Set<number>();
  for (const mesh of members) for (const cluster of mesh.metadata?.bspPvsClusters ?? []) clusters.add(cluster);
  merged.metadata = {
    ...first.metadata,
    bspPvsClusters: [...clusters],
    surfaceArrayTextures: members.map((mesh) => mesh.metadata?.textureName),
  };
  return merged;
}
