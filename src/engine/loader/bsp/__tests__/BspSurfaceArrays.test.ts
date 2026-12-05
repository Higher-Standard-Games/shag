import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Material } from "@babylonjs/core/Materials/material";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture";
import { Texture } from "@babylonjs/core/Materials/Textures/texture";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData";
import { Scene } from "@babylonjs/core/scene";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Cvar } from "../../../core/Cvar";
import { BspSurfaceArrayPlugin, SURFACE_LAYER_KIND } from "../BspSurfaceArrayPlugin";
import { mergeBspSurfaceArrays } from "../BspSurfaceArrays";
import type { BspMeshBuildResult } from "../mesh/types";

// NullEngine has no device to copy with: arrays stand in as plain textures
vi.mock("../../../rendering/TextureArrays", () => ({
  textureArrayShape: (texture: BaseTexture) => (texture.name.includes("odd") ? "64x64" : "256x256"),
  createTextureArray: (_textures: BaseTexture[], scene: Scene, name: string) => {
    const array = new BaseTexture(scene);
    array.name = name;
    return array;
  },
}));

describe("texture-array surface merging", () => {
  let engine: NullEngine;
  let scene: Scene;
  let world: Mesh;
  let developer = false;

  beforeEach(() => {
    developer = Cvar.getBool("developer");
    Cvar.register("developer", 0);
    Cvar.set("developer", 1);
    engine = new NullEngine();
    scene = new Scene(engine);
    world = new Mesh("bsp_world", scene);
    Cvar.set("r_surface_arrays", 1);
  });
  afterEach(() => {
    scene.dispose();
    engine.dispose();
    Cvar.set("developer", developer);
  });

  /** A one-quad surface of its own texture, as the BSP builder makes them. */
  const surface = (index: number, textureName: string, options: { image?: string; cull?: boolean } = {}) => {
    const mesh = new Mesh(`bsp_tex_${index}`, scene);
    const data = new VertexData();
    data.positions = [0, 0, index, 1, 0, index, 1, 1, index, 0, 1, index];
    data.normals = [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1];
    data.uvs = [0, 0, 1, 0, 1, 1, 0, 1];
    data.indices = [0, 1, 2, 0, 2, 3];
    data.applyToMesh(mesh);
    const material = new StandardMaterial(`bsp_mat_${index}`, scene);
    const image = new BaseTexture(scene);
    image.name = options.image ?? `image_${index}`;
    material.diffuseTexture = image;
    material.backFaceCulling = options.cull ?? true;
    mesh.material = material;
    mesh.parent = world;
    mesh.metadata = {
      textureName,
      surfaceArrayEligible: true,
      bspPvsClusters: [index],
      contentFlags: 1,
      surfaceFlags: 0,
    };
    return mesh;
  };
  const merge = () => mergeBspSurfaceArrays({ worldMesh: world } as BspMeshBuildResult);

  it("draws surfaces that differ only in their image as one mesh, each vertex naming its layer", () => {
    const [a, b, c] = [surface(1, "textures/a"), surface(2, "textures/b"), surface(3, "textures/c")];
    const first = a.material as StandardMaterial;
    const others = [b.material, c.material];

    expect(merge()).toEqual({ merged: 3, meshes: 1, arrays: 1 });
    const merged = scene.getMeshByName("bsp_tex_1_array") as Mesh;
    expect(merged.getTotalVertices()).toBe(12);
    expect(Array.from(merged.getVerticesData(SURFACE_LAYER_KIND)!)).toEqual([0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2]);
    expect(Array.from(merged.getIndices()!)).toEqual([0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7, 8, 9, 10, 8, 10, 11]);
    expect(Array.from(merged.getVerticesData("position")!).filter((_, i) => i % 3 === 2)).toEqual([
      1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3,
    ]);
    expect(merged.parent).toBe(world);
    expect(merged.metadata.bspPvsClusters).toEqual([1, 2, 3]);
    expect(merged.metadata.surfaceArrayTextures).toEqual(["textures/a", "textures/b", "textures/c"]);
    expect(merged.material).toBe(first);
    expect(first.pluginManager?.getPlugin("BspSurfaceArray")).toBeInstanceOf(BspSurfaceArrayPlugin);
    expect([a, b, c].every((mesh) => mesh.isDisposed())).toBe(true);
    expect(others.every((material) => !scene.materials.includes(material!))).toBe(true);
  });

  it("keeps a surface that draws differently, has another image size or names an effect", () => {
    surface(1, "textures/a");
    surface(2, "textures/b");
    const twoSided = surface(3, "textures/c", { cull: false });
    const otherSize = surface(4, "textures/d", { image: "odd_image" });
    const flare = surface(5, "textures/lights/flare1");
    const ineligible = surface(6, "textures/e");
    ineligible.metadata.surfaceArrayEligible = false;

    expect(merge()).toEqual({ merged: 2, meshes: 1, arrays: 1 });
    for (const mesh of [twoSided, otherSize, flare, ineligible]) expect(mesh.isDisposed()).toBe(false);
  });

  it("keeps surfaces of different shot or collision flags apart", () => {
    surface(1, "textures/a");
    const detail = surface(2, "textures/b");
    detail.metadata.contentFlags = 0x8000000;
    expect(merge().merged).toBe(0);
  });

  it("merges PBR surfaces with their normal and gloss images, never with Standard ones", () => {
    const pbr = (index: number) => {
      const mesh = surface(index, `textures/p${index}`);
      const material = new PBRMaterial(`bsp_pbr_${index}`, scene);
      for (const slot of ["albedoTexture", "bumpTexture", "reflectivityTexture"] as const) {
        const texture = new BaseTexture(scene);
        texture.name = `${slot}_${index}`;
        material[slot] = texture;
      }
      mesh.material = material;
      return mesh;
    };
    pbr(1);
    pbr(2);
    surface(3, "textures/s3");
    surface(4, "textures/s4");
    expect(merge()).toEqual({ merged: 4, meshes: 2, arrays: 4 });
    const merged = scene.getMeshByName("bsp_tex_1_array") as Mesh;
    expect(merged.material).toBeInstanceOf(PBRMaterial);
    expect(merged.material?.pluginManager?.getPlugin("BspSurfaceArray")).toBeInstanceOf(BspSurfaceArrayPlugin);
  });
  it("builds a large group as several arrays of at most maxLayers surfaces", () => {
    for (let index = 1; index <= 5; index++) surface(index, `textures/t${index}`);
    expect(mergeBspSurfaceArrays({ worldMesh: world } as BspMeshBuildResult, { maxLayers: 2 })).toEqual({
      merged: 4,
      meshes: 2,
      arrays: 2,
    });
    expect(scene.getMeshByName("bsp_tex_5")?.isDisposed()).toBe(false);
  });

  it("leaves every surface alone with r_surface_arrays 0", () => {
    surface(1, "textures/a");
    surface(2, "textures/b");
    Cvar.set("r_surface_arrays", 0);
    expect(merge()).toEqual({ merged: 0, meshes: 0, arrays: 0 });
    expect(scene.getMeshByName("bsp_tex_1")?.isDisposed()).toBe(false);
  });

  it("tells materials apart without serializing image buffers, and restores the setting", () => {
    surface(1, "textures/a");
    surface(2, "textures/b");
    Texture.SerializeBuffers = true;
    const seen: boolean[] = [];
    const serialize = StandardMaterial.prototype.serialize;
    const spy = vi.spyOn(StandardMaterial.prototype, "serialize").mockImplementation(function (this: StandardMaterial) {
      seen.push(Texture.SerializeBuffers);
      return serialize.call(this);
    });
    try {
      expect(merge()).toEqual({ merged: 2, meshes: 1, arrays: 1 });
    } finally {
      spy.mockRestore();
    }
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((on) => !on)).toBe(true);
    expect(Texture.SerializeBuffers).toBe(true);
  });

  /** An alpha-tested surface, left out of the merge by the builder, with its own alpha index. */
  const cutout = (index: number, textureName: string, alphaIndex: number) => {
    const mesh = surface(index, textureName);
    const material = mesh.material as StandardMaterial;
    material.transparencyMode = Material.MATERIAL_ALPHATEST;
    material.alphaCutOff = 0.5;
    mesh.metadata.surfaceArrayEligible = false;
    mesh.alphaIndex = alphaIndex;
    return mesh;
  };
  const mergeWith = (alphaTested: boolean) =>
    mergeBspSurfaceArrays({ worldMesh: world } as BspMeshBuildResult, { alphaTested });

  it("leaves alpha-tested surfaces alone by default", () => {
    const [a, b] = [cutout(1, "textures/a", 3), cutout(2, "textures/b", 4)];
    expect(mergeWith(false)).toEqual({ merged: 0, meshes: 0, arrays: 0 });
    expect([a.alphaIndex, b.alphaIndex]).toEqual([3, 4]);
    expect(a.metadata.surfaceArrayEligible).toBe(false);
  });

  it("merges alpha-tested surfaces of the same alpha settings with alphaTested, at the lowest alpha index", () => {
    cutout(1, "textures/a", 5);
    cutout(2, "textures/b", 3);
    const loner = cutout(3, "textures/c", 7);
    (loner.material as StandardMaterial).alphaCutOff = 0.25;
    const animated = cutout(4, "textures/d", 8);
    animated.metadata.needsAnimation = true;

    expect(mergeWith(true)).toEqual({ merged: 2, meshes: 1, arrays: 1 });
    expect((scene.getMeshByName("bsp_tex_1_array") as Mesh).alphaIndex).toBe(3);
    // Those left alone are as the builder made them
    expect([loner.alphaIndex, animated.alphaIndex]).toEqual([7, 8]);
    expect(loner.metadata.surfaceArrayEligible).toBe(false);
    expect(animated.isDisposed()).toBe(false);
  });
});

describe("texture-array material plugin", () => {
  const samples = (wgsl: boolean, sampler: string, uv: string) =>
    wgsl ? `TEXRD(${sampler},${sampler}Sampler,fragmentInputs.${uv}+uvOffset);` : `TEXRD(${sampler},${uv}+uvOffset);`;
  it.each([
    [ShaderLanguage.GLSL, false],
    [ShaderLanguage.WGSL, false],
    [ShaderLanguage.GLSL, true],
    [ShaderLanguage.WGSL, true],
  ])("replaces the base and gloss samples and perturbs the normal from the arrays (%s, PBR %s)", (language, pbr) => {
    const engine = new NullEngine();
    const scene = new Scene(engine);
    const material = pbr ? new PBRMaterial("surface", scene) : new StandardMaterial("surface", scene);
    const arrays = { base: new BaseTexture(scene), bump: new BaseTexture(scene), gloss: new BaseTexture(scene) };
    const plugin = new BspSurfaceArrayPlugin(material, arrays);
    const fragment = plugin.getCustomCode("fragment", language)!;
    const wgsl = language === ShaderLanguage.WGSL;
    const rules = Object.entries(fragment).filter(([key]) => key.startsWith("!"));
    // Each rule matches Babylon's own sample, semicolon included, and keeps it
    const expected = pbr
      ? [samples(wgsl, "albedoSampler", "vAlbedoUV"), samples(wgsl, "reflectivitySampler", "vReflectivityUV")]
      : [samples(wgsl, "diffuseSampler", "vDiffuseUV"), samples(wgsl, "specularSampler", "vSpecularUV")];
    expect(rules).toHaveLength(2);
    expected.forEach((babylon, i) => {
      expect(new RegExp(rules[i][0].slice(1)).test(babylon)).toBe(true);
      // The array under its define, Babylon's own sample otherwise, statement whole either way
      expect(rules[i][1]).toContain(i === 0 ? "#ifdef BSP_SURFACE_ARRAY" : "#ifdef BSP_SURFACE_GLOSS_ARRAY");
      expect(rules[i][1]).toContain(i === 0 ? "bspBaseArray" : "bspGlossArray");
      expect(rules[i][1]).toContain(`#else
${babylon}
#endif`);
    });
    expect(fragment[pbr ? "CUSTOM_FRAGMENT_BEFORE_LIGHTS" : "CUSTOM_FRAGMENT_UPDATE_DIFFUSE"]).toContain(
      "bspBumpArray",
    );
    expect(plugin.getCustomCode("vertex", language)!.CUSTOM_VERTEX_MAIN_END).toContain(SURFACE_LAYER_KIND);
    // Babylon collects the injection points, for the material's own shader
    // language, while constructing the plugin: the class's own rules must be
    // among them, or they never run
    const collected = Object.keys(
      (material.pluginManager as unknown as { _codeInjectionPoints: Record<string, Record<string, boolean>> })
        ._codeInjectionPoints.fragment,
    );
    const own = plugin.getCustomCode("fragment", material.shaderLanguage)!;
    expect(collected).toEqual(expect.arrayContaining(Object.keys(own)));
    scene.dispose();
    engine.dispose();
  });
});
