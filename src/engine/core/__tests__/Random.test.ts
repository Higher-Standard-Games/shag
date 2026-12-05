import { describe, expect, it } from "vitest";
import { hash01, placeHash01, seededRandom } from "../Random";

// Fixed values: generated media and maps depend on these exact sequences
describe("Random", () => {
  it("seededRandom repeats the mulberry32 sequence for a seed", () => {
    const random = seededRandom(1967);
    expect([random(), random(), random()]).toEqual([0.8172265533357859, 0.769480939488858, 0.8485525276046246]);
    expect(seededRandom(5)()).toBe(seededRandom(5)());
  });

  it("hash01 and placeHash01 are fixed numbers in [0, 1)", () => {
    expect(hash01(3)).toBeCloseTo(0.5582225885809748, 12);
    expect(placeHash01(120.4, -88)).toBe(0.5420419424772263);
    for (let i = -50; i < 50; i++) {
      const value = placeHash01(i * 37.5, i * -11);
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThan(1);
    }
  });
});
