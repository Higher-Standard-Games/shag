import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { describe, expect, it } from "vitest";
import type { GroundCollision } from "../../physics/TiledCollision";
import { GroundWalker } from "../GroundWalker";

type Block = { min: [number, number, number]; max: [number, number, number] };

/** A sampled box sweep over axis-aligned blocks (Babylon axes): enough for the walker's traces. */
function world(blocks: Block[]): GroundCollision {
  const hits = (p: Vector3, r: number, h: number) => {
    const y0 = p.y - 0.375 * h + 0.01;
    const y1 = p.y + 0.625 * h - 0.01;
    return blocks.some(
      (b) =>
        p.x + r > b.min[0] &&
        p.x - r < b.max[0] &&
        y1 > b.min[1] &&
        y0 < b.max[1] &&
        p.z + r > b.min[2] &&
        p.z - r < b.max[2],
    );
  };
  const trace: GroundCollision["trace"] = (start, end, options = {}) => {
    const r = options.radius ?? 0;
    const h = options.height ?? 0;
    if (hits(start, r, h)) return { fraction: 0, endPos: start.clone(), startSolid: true, allSolid: true, contents: 1 };
    const n = Math.max(1, Math.ceil(Vector3.Distance(start, end) / 0.5));
    let last = start.clone();
    for (let s = 1; s <= n; s++) {
      const p = Vector3.Lerp(start, end, s / n);
      if (hits(p, r, h)) {
        const normal =
          end.y < start.y
            ? new Vector3(0, 1, 0)
            : end.y > start.y
              ? new Vector3(0, -1, 0)
              : end.subtract(start).normalize().scale(-1);
        return { fraction: (s - 1) / n, endPos: last, normal, startSolid: false, allSolid: false, contents: 1 };
      }
      last = p;
    }
    return { fraction: 1, endPos: end.clone(), startSolid: false, allSolid: false, contents: 0 };
  };
  return {
    trace,
    stepSlideMove: (start, velocity, options) => ({ endPos: trace(start, start.add(velocity), options).endPos }),
  };
}

const floor: Block = { min: [-500, -50, -500], max: [500, 0, 500] };

function run(walker: GroundWalker, seconds: number) {
  for (let t = 0; t < seconds; t += 1 / 60) walker.update(1 / 60);
}

describe("GroundWalker.jump", () => {
  it("hops onto a ledge too tall to step up", () => {
    const ledge: Block = { min: [40, 0, -100], max: [200, 30, 100] };
    const walker = new GroundWalker(world([floor, ledge]), new Vector3(0, 0, 0));
    expect(walker.jump(new Vector3(1, 0, 0))).toBe(true);
    expect(walker.hopping).toBe(true);
    run(walker, 0.6);
    expect(walker.hopping).toBe(false);
    expect(walker.position.y).toBeCloseTo(30, 0);
    // Standing on the ledge: the body (radius 14) over its edge at least
    expect(walker.position.x).toBeGreaterThanOrEqual(40 - 14);
  });

  it("hops on the spot at a wall", () => {
    const wall: Block = { min: [20, 0, -100], max: [40, 200, 100] };
    const walker = new GroundWalker(world([floor, wall]), new Vector3(0, 0, 0));
    expect(walker.jump(new Vector3(1, 0, 0))).toBe(true);
    run(walker, 0.6);
    expect(walker.position.x).toBeCloseTo(0, 3);
    expect(walker.position.y).toBeCloseTo(0, 0);
  });

  it("does not climb past its reach", () => {
    const ledge: Block = { min: [40, 0, -100], max: [200, 70, 100] };
    const walker = new GroundWalker(world([floor, ledge]), new Vector3(0, 0, 0));
    walker.jump(new Vector3(1, 0, 0));
    run(walker, 0.6);
    expect(walker.position.y).toBeCloseTo(0, 0);
  });
});
