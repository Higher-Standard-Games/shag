import { describe, expect, it } from "vitest";
import type { BspEntity } from "../BspLoader";
import { entityOrigin, entityPosition, parseVec3, worldspawnKeys } from "../EntityKeys";

const entity = (classname: string, properties: Record<string, string>) =>
  ({ classname, properties: { classname, ...properties } }) as BspEntity;

describe("EntityKeys", () => {
  it("parseVec3 reads exactly three numbers", () => {
    expect(parseVec3("12 -40 8")).toEqual([12, -40, 8]);
    expect(parseVec3("  1   2 3 ")).toEqual([1, 2, 3]);
    expect(parseVec3("1 2")).toBeNull();
    expect(parseVec3("1 2 x")).toBeNull();
    expect(parseVec3(undefined)).toBeNull();
    expect(parseVec3("")).toBeNull();
  });

  it("entityOrigin and entityPosition swap Quake y and z", () => {
    const lamp = entity("light", { origin: "10 20 30" });
    expect(entityOrigin(lamp)).toEqual([10, 20, 30]);
    const at = entityPosition(lamp);
    expect([at?.x, at?.y, at?.z]).toEqual([10, 30, 20]);
    expect(entityPosition(entity("light", {}))).toBeNull();
  });

  it("worldspawnKeys finds the worldspawn or gives an empty record", () => {
    const bsp = { entities: [entity("light", {}), entity("worldspawn", { _view: "side" })] };
    expect(worldspawnKeys(bsp)._view).toBe("side");
    expect(worldspawnKeys({ entities: [] })).toEqual({});
    expect(worldspawnKeys(null)).toEqual({});
  });
});
