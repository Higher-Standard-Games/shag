/**
 * `dayCycle.even`: the day and night pages keep dim light in even steps, and
 * the reader is told. Without it they are what they were.
 */

import { describe, expect, it } from "vitest";
import { parseLightmapSets } from "../../../engine/lighting/LightmapMixer";
import { compileBlockMap } from "../BspWriter";
import { EVEN_LIGHT_RANGE, encodeDayCycle } from "../DayCycle";
import type { BlockMap } from "../MapSpec";

/** A floor under a dim sky. */
const floor = (even?: boolean): BlockMap => ({
  name: "floor",
  title: "Floor",
  boxes: [{ mins: [0, 0, -16], maxs: [64, 64, 0], textures: { top: "a", side: "a" } }],
  lighting: {
    sunDirection: [0, 0.5, -0.8],
    sunColor: [1, 1, 1],
    skyAmbient: [0.05, 0.1, 0.4],
    groundAmbient: [0, 0, 0],
    points: [],
    dayCycle: { sunHours: [12], moon: 0.3, ...(even ? { even } : {}) },
  },
  entities: [],
  luxelSize: 16,
  gridSize: [64, 64, 128],
  textureScale: 0.5,
});

const sky = (even?: boolean) => {
  const bakes = compileBlockMap(floor(even)).dayCycle!;
  const sets = parseLightmapSets(encodeDayCycle(bakes).buffer as ArrayBuffer)!;
  return { sets, first: Array.from(sets.pages[0][0].subarray(0, 3)) };
};

describe("dayCycle.even", () => {
  it("stores light over the range in even steps", () => {
    const { sets, first } = sky(true);
    expect(sets.even).toBe(true);
    expect(first).toEqual([0.05, 0.1, 0.4].map((light) => Math.round((light / EVEN_LIGHT_RANGE) * 255)));
  });

  it("keeps the byte curve when left out", () => {
    const { sets, first } = sky();
    expect(sets.even).toBeUndefined();
    expect(first).toEqual([0.05, 0.1, 0.4].map((light) => Math.round((light / 6) ** (1 / 0.7) * 255)));
  });
});
