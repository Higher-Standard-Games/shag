import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { describe, expect, it } from "vitest";
import { BspLoader } from "../../../engine/loader/bsp/BspLoader";
import { GroundWalker } from "../../../engine/movement/GroundWalker";
import { SweepCollisionBackend } from "../../../engine/physics/SweepCollisionBackend";
import { compileBlockMap } from "../BspWriter";
import { readMapSource } from "../MapReader";
import type { BlockMap, Box } from "../MapSpec";
import { writeMapSource } from "../MapWriter";
import { topAt, usedCorners } from "../Slope";

const T = { top: "textures/test/grass", side: "textures/test/stone" };

/** Flat ground west, a ramp up 96 over 512 units, a plateau east; a hill cell in two halves to the north. */
function rampMap(): BlockMap {
  const boxes: Box[] = [
    { mins: [-512, -256, -64], maxs: [0, 256, 0], textures: T },
    { mins: [0, -256, -64], maxs: [512, 256, 96], textures: T, slope: [0, 96, 0, 96] },
    { mins: [512, -256, -64], maxs: [1024, 256, 96], textures: T },
    // Corners 0, 96, 32, 64 are not on one plane: two halves
    { mins: [0, 256, -64], maxs: [512, 512, 96], textures: T, slope: [0, 96, 32, 64], half: "x" },
    { mins: [0, 256, -64], maxs: [512, 512, 64], textures: T, slope: [0, 96, 32, 64], half: "y" },
  ];
  return {
    name: "ramp",
    title: "ramp",
    boxes,
    lighting: {
      sunDirection: [0.3, 0.2, -0.9],
      sunColor: [1, 1, 1],
      skyAmbient: [0.4, 0.4, 0.5],
      groundAmbient: [0.2, 0.2, 0.2],
      points: [],
      occlusion: { radius: 32, strength: 0.5 },
    },
    entities: [],
    luxelSize: 16,
    gridSize: [64, 64, 64],
    textureScale: 64,
  };
}

describe("sloped boxes", () => {
  it("round-trip through .map source", () => {
    const map = rampMap();
    const back = readMapSource(writeMapSource(map), { name: "ramp", warn: (m) => expect.fail(m) });
    // A half keeps only its three corners: the fourth comes back on its plane
    const shape = (b: Box) => [b.mins, b.maxs, b.half, b.slope && usedCorners(b)];
    expect(back.boxes.map(shape)).toEqual(map.boxes.map(shape));
  });

  it("are walked up by the ground walker on SHAG's collision", async () => {
    const bsp = BspLoader.load(compileBlockMap(rampMap()).bytes.slice().buffer as ArrayBuffer);
    const backend = new SweepCollisionBackend();
    await backend.init(bsp);
    // Babylon axes: Quake (x, y, z) is (x, z, y)
    const walker = new GroundWalker(backend, new Vector3(-200, 4, 0));
    expect(walker.position.y).toBeCloseTo(0, 0);
    expect(walker.goTo(new Vector3(800, 96, 0))).toBe(true);
    let highest = 0;
    let halfway = Number.NaN;
    for (let i = 0; i < 600 && walker.mode !== "idle"; i++) {
      walker.update(1 / 30);
      highest = Math.max(highest, walker.position.y);
      if (Number.isNaN(halfway) && walker.position.x >= 256) halfway = walker.position.y;
    }
    expect(walker.position.x).toBeCloseTo(800, -1);
    expect(walker.position.y).toBeCloseTo(96, 0);
    // Half way up the ramp, half way up
    expect(halfway).toBeGreaterThan(40);
    expect(halfway).toBeLessThan(56);
    expect(highest).toBeLessThan(97);
    // On the hill cell: the ground probe finds each half's plane
    const box = rampMap().boxes[3];
    const at = walker.probe.ground(400, 300, topAt(box, 400, 300) + 8);
    expect(at).not.toBeNull();
    // The body's box stands on the slope's highest point under it (14 units out at most)
    expect(at as number).toBeGreaterThanOrEqual(topAt(box, 400, 300) - 0.5);
    expect(at as number).toBeLessThan(topAt(box, 400, 300) + 14 * 0.32);
  });

  it("draw the hill cell's two halves and hide their shared diagonal", () => {
    const plain = compileBlockMap({ ...rampMap(), boxes: rampMap().boxes.slice(0, 3) }).stats.faces;
    // Two tops and three outer walls (the fourth meets the ramp, whose wall goes too); the diagonals hide each other
    expect(compileBlockMap(rampMap()).stats.faces - plain).toBe(4);
  });
});
