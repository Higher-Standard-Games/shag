/** Routes through a three-floor cutaway: stairs at the west end, a lift at the east end. */

import { describe, expect, it } from "vitest";
import { SideLift, SideWalker, SideWalkMap } from "../SideWalk";

function building(): SideWalkMap {
  const map = new SideWalkMap();
  for (const z of [0, 96, 192]) map.addFloor({ x0: -360, x1: 360, z, y: 32 });
  for (const z of [0, 96]) {
    map.addStairs([
      [-330, 32, z],
      [-330, 168, z + 48],
      [-275, 168, z + 48],
      [-275, 32, z + 96],
    ]);
  }
  map.addLift({ x: 320, y: 60, stops: [0, 96, 192], speed: 80, half: 40 });
  return map;
}

describe("SideWalkMap", () => {
  it("finds the floor a point stands on", () => {
    const map = building();
    expect(map.floorAt(0, 0)).toBe(0);
    expect(map.floorAt(0, 100)).toBe(1);
    expect(map.floorAt(0, 300)).toBe(-1);
    expect(map.nearestFloor(10, 150)?.floor).toBe(1);
  });

  it("walks along one floor", () => {
    expect(building().route(0, 0, 0, 200)).toEqual([{ kind: "walk", floor: 0, x: 200 }]);
  });

  it("takes the stairs from the west and the lift from the east", () => {
    const map = building();
    const west = map.route(0, -300, 2, -300) ?? [];
    expect(west.filter((l) => l.kind === "stairs")).toHaveLength(2);
    const east = map.route(0, 300, 2, 300) ?? [];
    expect(east.some((l) => l.kind === "lift")).toBe(true);
    expect(
      map
        .route(2, -275, 0, -330)
        ?.filter((l) => l.kind === "stairs")
        .every((l) => l.kind === "stairs" && l.reverse),
    ).toBe(true);
  });

  it("walks a route to the end", () => {
    const map = building();
    const lifts = map.lifts.map((spec) => new SideLift(spec));
    const walker = new SideWalker(map, lifts, 0, 0);
    expect(walker.goTo(2, 100)).toBe(true);
    for (let i = 0; i < 4000 && walker.busy; i++) {
      walker.update(1 / 30);
      for (const lift of lifts) lift.update(1 / 30);
    }
    expect(walker.busy).toBe(false);
    expect(walker.floor).toBe(2);
    expect(walker.position[0]).toBeCloseTo(100);
    expect(walker.position[2]).toBeCloseTo(192);
  });

  it("offers the nearby stair or lift going up or down", () => {
    const map = building();
    const walker = new SideWalker(map, [], 0, -320);
    expect(walker.nearbyLink(1)?.kind).toBe("stairs");
    expect(walker.nearbyLink(-1)).toBeNull();
    const rider = new SideWalker(map, [], 1, 310);
    expect(rider.nearbyLink(-1)).toEqual({ kind: "lift", lift: 0, from: 96, to: 0 });
  });

  it("offers a wide lift from a floor that ends at its shaft wall, and rides it", () => {
    // As in the Randall shelter: floors stop at x 226, the car's middle is at 300, 160 wide
    const map = new SideWalkMap();
    for (const z of [0, 96, 192]) map.addFloor({ x0: -345, x1: 226, z, y: 32 });
    map.addLift({ x: 300, y: 60, stops: [0, 96, 192], speed: 70, half: 80 });
    const lifts = map.lifts.map((spec) => new SideLift(spec));
    const walker = new SideWalker(map, lifts, 1, 226);
    const up = walker.nearbyLink(1);
    expect(up).toEqual({ kind: "lift", lift: 0, from: 96, to: 192 });
    if (up) walker.take(up);
    for (let i = 0; i < 4000 && walker.busy; i++) {
      walker.update(1 / 30);
      for (const lift of lifts) lift.update(1 / 30);
    }
    expect(walker.floor).toBe(2);
    expect(walker.position[2]).toBeCloseTo(192);
  });
});
