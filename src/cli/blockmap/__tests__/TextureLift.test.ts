import { describe, expect, it } from "vitest";
import { compileBlockMap } from "../BspWriter";
import type { BlockMap, Box } from "../MapSpec";
import { writeMapSource } from "../MapWriter";

function mapOf(box: Partial<Box>, chamfer = 0): BlockMap {
  return {
    name: "lift",
    title: "lift",
    boxes: [
      { mins: [0, 0, 0], maxs: [64, 64, 64], textures: { top: "textures/t/roof", side: "textures/t/wall" }, ...box },
    ],
    lighting: {
      sunDirection: [0.3, 0.2, -0.9],
      sunColor: [1, 1, 1],
      skyAmbient: [0.4, 0.4, 0.5],
      groundAmbient: [0.2, 0.2, 0.2],
      points: [],
    },
    entities: [],
    luxelSize: 16,
    gridSize: [64, 64, 64],
    textureScale: 64,
    ...(chamfer ? { chamfer, chamferStyle: "bend" as const } : {}),
  };
}

/** The IBSP drawing vertices as [x, y, z, s, t] (44 bytes each: position, st, lightmap st, normal, colour). */
function vertices(map: BlockMap): number[][] {
  const { bytes } = compileBlockMap(map);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const lump = 8 + 10 * 8;
  const [offset, length] = [view.getInt32(lump, true), view.getInt32(lump + 4, true)];
  const out: number[][] = [];
  for (let at = offset; at < offset + length; at += 44)
    out.push([0, 4, 8, 12, 16].map((k) => view.getFloat32(at + k, true)));
  return out;
}

const raised: Partial<Box> = { mins: [0, 0, 40], maxs: [64, 64, 104] };

describe("Box.textureLift", () => {
  for (const chamfer of [0, 8]) {
    it(`takes the wall textures up with a raised box (${chamfer ? "bent edges" : "plain"})`, () => {
      const flat = vertices(mapOf({}, chamfer));
      const lifted = vertices(mapOf({ ...raised, textureLift: 40 }, chamfer));
      expect(lifted).toHaveLength(flat.length);
      lifted.forEach(([x, y, z, s, t], k) => {
        const [x0, y0, z0, s0, t0] = flat[k];
        expect([x, y, z - 40]).toEqual([x0, y0, z0]);
        expect(s).toBeCloseTo(s0, 4);
        expect(t).toBeCloseTo(t0, 4);
      });
    });
  }

  it("changes nothing when left out", () => {
    const wall = vertices(mapOf(raised)).filter(([, , z]) => z === 40);
    expect(wall.length).toBeGreaterThan(0);
    for (const [, , z, , t] of wall) expect(t).toBeCloseTo(-z / 64, 4);
    expect(writeMapSource(mapOf(raised))).toBe(writeMapSource(mapOf({ ...raised, textureLift: 0 })));
    expect(writeMapSource(mapOf({ ...raised, textureLift: 40 }))).toContain("t/wall 0 40 0 1 1");
  });
});
