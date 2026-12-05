import { describe, expect, it } from "vitest";
import { GroundPath, type GroundPoint, type GroundProbe } from "../GroundPath";

/** A flat floor of 24-unit cells with walls at the given cells ("i,k"). */
function gridProbe(walls: Set<string>, size = 40): GroundProbe & { calls: number } {
  const blocked = (x: number, z: number) => {
    const i = Math.round(x / 24);
    const k = Math.round(z / 24);
    return walls.has(`${i},${k}`) || Math.abs(i) > size || Math.abs(k) > size;
  };
  const probe = {
    calls: 0,
    ground(x: number, z: number): number | null {
      probe.calls++;
      return blocked(x, z) ? null : 0;
    },
    passable(a: GroundPoint, b: GroundPoint): boolean {
      const n = Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / 4);
      for (let s = 0; s <= n; s++) {
        const t = n ? s / n : 0;
        if (blocked(a.x + (b.x - a.x) * t, a.z + (b.z - a.z) * t)) return false;
      }
      return true;
    },
  };
  return probe;
}

describe("GroundPath", () => {
  it("goes straight across open ground", () => {
    const path = new GroundPath(gridProbe(new Set())).find({ x: 0, y: 0, z: 0 }, { x: 240, y: 0, z: 0 });
    expect(path?.reached).toBe(true);
    expect(path?.points).toEqual([{ x: 240, y: 0, z: 0 }]);
  });

  it("goes round a wall", () => {
    const walls = new Set<string>();
    for (let k = -5; k <= 5; k++) walls.add(`5,${k}`);
    const probe = gridProbe(walls);
    const path = new GroundPath(probe).find({ x: 0, y: 0, z: 0 }, { x: 240, y: 0, z: 0 });
    expect(path?.reached).toBe(true);
    const points = path?.points ?? [];
    expect(points.at(-1)).toEqual({ x: 240, y: 0, z: 0 });
    // Every leg clear of the wall
    let at: GroundPoint = { x: 0, y: 0, z: 0 };
    for (const p of points) {
      expect(probe.passable(at, p)).toBe(true);
      at = p;
    }
  });

  it("goes as near as it can to a goal it cannot reach", () => {
    const walls = new Set<string>();
    // A closed box round the goal
    for (let d = -2; d <= 2; d++) {
      walls.add(`${8 + d},-2`);
      walls.add(`${8 + d},2`);
      walls.add(`6,${d}`);
      walls.add(`10,${d}`);
    }
    const path = new GroundPath(gridProbe(walls, 15), { maxNodes: 5000 }).find(
      { x: 0, y: 0, z: 0 },
      { x: 192, y: 0, z: 0 },
    );
    expect(path?.reached).toBe(false);
    const end = path?.points.at(-1);
    expect(end).toBeDefined();
    expect(Math.hypot((end?.x ?? 0) - 192, end?.z ?? 0)).toBeLessThanOrEqual(24 * 4.5);
  });
});
