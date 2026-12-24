/**
 * The mixer splits a big map's sets into texture arrays that fit WebGPU's
 * default 256 layers, and each material samples its own array at the right
 * layer (NullEngine; the arrays are stand-ins that record their layers).
 */

import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { MaterialPluginBase } from "@babylonjs/core/Materials/materialPluginBase";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { Texture } from "@babylonjs/core/Materials/Textures/texture";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { Scene } from "@babylonjs/core/scene";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  LayeredLightmapMixPlugin,
  LightmapMixer,
  LightmapMixPlugin,
  type LightmapSets,
  MAX_ARRAY_LAYERS,
} from "../LightmapMixer";

const built: { name: string; layers: readonly Uint8Array[]; raw?: boolean }[] = [];

vi.mock("../../loader/bsp/mesh/lightmaps", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../loader/bsp/mesh/lightmaps")>();
  return {
    ...actual,
    createBspLightmapArray: (
      layers: readonly Uint8Array[],
      _size: number,
      _scene: unknown,
      name: string,
      raw?: boolean,
    ) => {
      built.push({ name, layers, raw });
      return { name, layers, dispose: () => {} };
    },
  };
});

let engine: NullEngine;
let scene: Scene;

beforeEach(() => {
  built.length = 0;
  engine = new NullEngine();
  scene = new Scene(engine);
});

afterEach(() => {
  scene.dispose();
  engine.dispose();
});

/** `setCount` sets of `pageCount` pages; each page tagged with its set and page in its first two bytes. */
function sets(pageCount: number, setCount: number): LightmapSets {
  return {
    pageSize: 2,
    pageCount,
    moon: 1,
    grid: { origin: [0, 0, 0], size: [1, 1, 1], count: [1, 1, 1] },
    sets: Array.from({ length: setCount }, (_, s) => ({ name: `s${s}`, kind: "sun", hour: s, toSun: [0, 0, 1] })),
    pages: Array.from({ length: setCount }, (_, s) =>
      Array.from({ length: pageCount }, (_, p) => new Uint8Array([s, p, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])),
    ),
    grids: [],
  };
}

/** A lightmapped world mesh on `page`. */
function surface(page: number): StandardMaterial {
  const material = new StandardMaterial(`m${page}`, scene);
  material.lightmapTexture = new Texture(null, scene);
  const mesh = new Mesh(`bsp_${page}`, scene);
  mesh.material = material;
  mesh.metadata = { lightmapIndex: page };
  return material;
}

/** The layer and texture a material's plugin binds for each slot. */
function bound(material: StandardMaterial) {
  const plugin = material.pluginManager?.getPlugin(LightmapMixPlugin.NAME) as LightmapMixPlugin;
  const values: Record<string, number[]> = {};
  let texture: { layers: Uint8Array[] } | null = null;
  const buffer = {
    updateFloat4: (name: string, x: number, y: number, z: number, w: number) => {
      values[name] = [x, y, z, w];
    },
    setTexture: (_name: string, t: unknown) => {
      texture = t as { layers: Uint8Array[] };
    },
  };
  // biome-ignore lint/suspicious/noExplicitAny: the plugin only calls the two methods above
  plugin.hardBindForSubMesh(buffer as any, scene, engine, null as any);
  return { layers: values.lightmapMixLayers, texture: texture as unknown as { layers: Uint8Array[] } };
}

describe("LightmapMixer arrays", () => {
  it("keeps every array within the layer limit (143 pages, 8 sets)", () => {
    surface(0);
    new LightmapMixer(scene, sets(143, 8)).attach();
    expect(built.length).toBe(5);
    for (const array of built) expect(array.layers.length).toBeLessThanOrEqual(MAX_ARRAY_LAYERS);
    expect(built.reduce((n, a) => n + a.layers.length, 0)).toBe(143 * 8);
  });

  it("keeps one array when everything fits", () => {
    surface(0);
    new LightmapMixer(scene, sets(20, 8)).attach();
    expect(built.map((a) => a.layers.length)).toEqual([160]);
  });

  it("uploads even pages byte for byte, others on the curve", () => {
    surface(0);
    new LightmapMixer(scene, sets(2, 2)).attach();
    surface(1);
    new LightmapMixer(scene, { ...sets(2, 2), even: true }).attach();
    expect(built.map((a) => a.raw)).toEqual([false, true]);
  });

  it("samples each slot's set of the material's own page", () => {
    const materials = [0, 31, 32, 100, 142].map(surface);
    const mixer = new LightmapMixer(scene, sets(143, 8));
    expect(mixer.attach()).toBe(5);
    mixer.setMix([
      { set: 7, tint: [1, 1, 1] },
      { set: 2, tint: [1, 1, 1] },
      { set: 0, tint: [1, 1, 1] },
    ]);
    for (const [i, page] of [0, 31, 32, 100, 142].entries()) {
      const { layers, texture } = bound(materials[i]);
      expect(layers.map((layer) => [texture.layers[layer][0], texture.layers[layer][1]])).toEqual([
        [7, page],
        [2, page],
        [0, page],
        [0, page],
      ]);
    }
  });

  it("builds no arrays before a surface takes the mix", () => {
    new LightmapMixer(scene, sets(20, 8)).attach();
    expect(built).toEqual([]);
  });
});

describe("LightmapMixer on layered (FBSP) surfaces", () => {
  /** Stands in for SHAG's BspBakedLightingPlugin: its name and public profile. */
  class BakedStandIn extends MaterialPluginBase {
    constructor(
      material: StandardMaterial,
      readonly profile: { gain: number },
    ) {
      super(material, "BspBakedLighting", 200, {}, true, false);
    }
  }

  /** A layered world mesh whose material SHAG lights with its baked-lighting plugin. */
  function layered(gain = 4): StandardMaterial {
    const material = new StandardMaterial("layered", scene);
    new BakedStandIn(material, { gain });
    const mesh = new Mesh("bsp_layered", scene);
    mesh.material = material;
    mesh.metadata = { lightmapIndex: 0, lightmapLayered: true };
    return material;
  }

  it("puts every set of every page in one array and binds each slot's set", () => {
    const material = layered();
    const mixer = new LightmapMixer(scene, sets(20, 8));
    expect(mixer.attach()).toBe(1);
    expect(built.map((a) => a.layers.length)).toEqual([160]);
    expect(built[0].layers[3 * 20 + 5][0]).toBe(3);
    expect(built[0].layers[3 * 20 + 5][1]).toBe(5);
    mixer.setMix([{ set: 3, tint: [2, 2, 2] }]);
    // biome-ignore lint/complexity/useLiteralKeys: reads the private plugin list
    const plugin = mixer["plugins"].find((p) => p instanceof LayeredLightmapMixPlugin) as LayeredLightmapMixPlugin;
    expect(plugin.material).toBe(material);
    const values: Record<string, number[]> = {};
    const buffer = {
      updateFloat4: (name: string, x: number, y: number, z: number, w: number) => {
        values[name] = [x, y, z, w];
      },
      setTexture: () => {},
    };
    // biome-ignore lint/suspicious/noExplicitAny: the plugin only calls the two methods above
    plugin.hardBindForSubMesh(buffer as any, scene, engine, null as any);
    expect(values.layeredMixLayers[0]).toBe(60);
    // Tint 2 times 3 (the IBSP level of the sets) over the map's gain 4
    expect(values.layeredMixTint0[0]).toBeCloseTo(1.5);
  });

  it("keeps the single bake when the sets do not fit one array", () => {
    layered();
    const mixer = new LightmapMixer(scene, sets(40, 8));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(mixer.attach()).toBe(0);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});
