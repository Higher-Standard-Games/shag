import { VertexBuffer } from "@babylonjs/core/Buffers/buffer";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture";
import { CreateGround } from "@babylonjs/core/Meshes/Builders/groundBuilder";
import { Scene } from "@babylonjs/core/scene";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PaintedLightmaps } from "../PaintedLightmaps";
import { DEFAULT_WASH_TONES } from "../WashTonesPlugin";
import { type LightmapPaintSettings, paintLightmap } from "../WatercolorTexturePainter";

const SETTINGS: LightmapPaintSettings = { ...DEFAULT_WASH_TONES, blotch: 8, paint: { spacing: 4, steps: 10 } };

/** A lightmap lit on its left half, in shadow on its right. */
function halfLit(size: number): Uint8Array {
  const px = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const v = x < size / 2 ? 230 : 60;
      px.set([v, v, v, 255], (y * size + x) * 4);
    }
  }
  return px;
}

/** One quad covering the whole lightmap, 64 units a side. */
const QUAD = {
  positions: new Float32Array([0, 0, 0, 64, 0, 0, 64, 0, 64, 0, 0, 64]),
  uvs: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]),
  indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
};

describe("paintLightmap", () => {
  it("paints at the asked scale, keeps light and shadow apart, and repeats exactly", () => {
    const input = { size: 16, pixels: halfLit(16), level: 2, scale: 2, surfaces: [QUAD] };
    const out = paintLightmap(input, SETTINGS);
    expect(out.length).toBe(32 * 32 * 4);
    const row = 16;
    const lit = out[(row * 32 + 4) * 4];
    const shadow = out[(row * 32 + 27) * 4];
    expect(lit).toBeGreaterThan(shadow + 40);
    expect(paintLightmap(input, SETTINGS)).toEqual(out);
  });

  it("leaves texels no surface covers at the lightmap's own light", () => {
    const corner = {
      ...QUAD,
      uvs: new Float32Array([0, 0, 0.25, 0, 0.25, 0.25, 0, 0.25]),
    };
    const pixels = halfLit(16);
    const out = paintLightmap({ size: 16, pixels, level: 2, scale: 1, surfaces: [corner] }, SETTINGS);
    // far from the corner (past the dilation), the original
    const i = (12 * 16 + 14) * 4;
    expect(out[i]).toBe(pixels[i]);
  });
});

describe("PaintedLightmaps", () => {
  let engine: NullEngine;
  let scene: Scene;
  beforeEach(() => {
    engine = new NullEngine();
    scene = new Scene(engine);
  });
  afterEach(() => {
    scene.dispose();
    engine.dispose();
  });

  it("swaps a painted copy in for each lightmap, and puts the original back", async () => {
    const ground = CreateGround("g", { width: 64, height: 64 }, scene);
    ground.setVerticesData(VertexBuffer.UV2Kind, ground.getVerticesData(VertexBuffer.UVKind)!, false, 2);
    const lightmap = RawTexture.CreateRGBATexture(halfLit(16), 16, 16, scene, false);
    lightmap.coordinatesIndex = 1;
    lightmap.level = 2;
    (lightmap.getInternalTexture() as { _bufferView: unknown })._bufferView ??= halfLit(16);
    const material = new StandardMaterial("m", scene);
    material.lightmapTexture = lightmap;
    material.useLightmapAsShadowmap = true;
    ground.material = material;
    material.freeze();
    let forced = 0;
    const markDirty = material.markDirty.bind(material);
    material.markDirty = (force?: boolean) => {
      if (force) forced++;
      markDirty(force);
    };

    const painted = new PaintedLightmaps(scene, async (input, settings) => paintLightmap(input, settings));
    expect(await painted.paint(SETTINGS, 2)).toBe(1);
    const copy = material.lightmapTexture;
    expect(copy).not.toBe(lightmap);
    expect(copy?.getSize().width).toBe(32);
    expect(copy?.coordinatesIndex).toBe(1);
    expect(copy?.level).toBe(2);
    expect([...painted.materials()]).toEqual([material]);
    expect(forced).toBe(1);

    painted.restore();
    expect(material.lightmapTexture).toBe(lightmap);
    expect(scene.textures).not.toContain(copy);
    expect(forced).toBe(2);
  });

  it("drops a paint that a newer one superseded", async () => {
    const ground = CreateGround("g", { width: 64, height: 64 }, scene);
    ground.setVerticesData(VertexBuffer.UV2Kind, ground.getVerticesData(VertexBuffer.UVKind)!, false, 2);
    const lightmap = RawTexture.CreateRGBATexture(halfLit(8), 8, 8, scene, false);
    lightmap.coordinatesIndex = 1;
    (lightmap.getInternalTexture() as { _bufferView: unknown })._bufferView ??= halfLit(8);
    const material = new StandardMaterial("m", scene);
    material.lightmapTexture = lightmap;
    ground.material = material;
    const painted = new PaintedLightmaps(scene, async (input, settings) => paintLightmap(input, settings));
    const first = painted.paint(SETTINGS, 1);
    const second = painted.paint(SETTINGS, 1);
    expect(await first).toBe(0);
    expect(await second).toBe(1);
    expect(painted.count).toBe(1);
    painted.dispose();
    expect(material.lightmapTexture).toBe(lightmap);
  });
});
