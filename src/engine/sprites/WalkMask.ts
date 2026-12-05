/**
 * Where small walkers (critters) may go, on one level: a grid of square
 * cells, each walkable or not at a given floor height, worked out on first
 * use and kept. A cell is blocked when something solid stands in it above
 * `step` over the floor (a wall, a fence, a box higher than a step), when
 * there is no floor under it (a drop, a hole), or when a blocker (a tree
 * trunk, a pole, a model the solid test cannot see) stands within its
 * radius. Walkers stay on their own floor height: no stairs, no climbing.
 *
 * The solid test is given (for example the map's collision point contents,
 * in Babylon axes), so this knows nothing of any map format.
 */

import { Vector3 } from "@babylonjs/core/Maths/math.vector";

export interface WalkMaskOptions {
  /** Cell side, world units. */
  cell: number;
  /** Highest thing a walker steps onto or over, world units. */
  step: number;
  /** How high above the floor a walker needs room, world units. */
  clearance: number;
}

const DEFAULTS: WalkMaskOptions = { cell: 16, step: 16, clearance: 32 };

export class WalkMask {
  readonly options: WalkMaskOptions;
  private readonly cells = new Map<string, boolean>();
  private readonly blockers: { x: number; z: number; r: number }[] = [];
  private readonly probe = new Vector3();

  constructor(
    private readonly isSolid: (point: Vector3) => boolean,
    options: Partial<WalkMaskOptions> = {},
  ) {
    this.options = { ...DEFAULTS, ...options };
  }

  /** Something the solid test misses (a sprite tree's trunk, a pole): nothing walks within `radius`. */
  block(x: number, z: number, radius: number): void {
    this.blockers.push({ x, z, r: radius });
    this.cells.clear();
  }

  /** Whether a walker on the floor at height `y` may stand at `x`, `z`. */
  walkable(x: number, y: number, z: number): boolean {
    const { cell } = this.options;
    const cx = Math.floor(x / cell);
    const cz = Math.floor(z / cell);
    const level = Math.round(y / 4);
    const key = `${cx},${cz},${level}`;
    let open = this.cells.get(key);
    if (open === undefined) {
      open = this.test((cx + 0.5) * cell, level * 4, (cz + 0.5) * cell);
      this.cells.set(key, open);
    }
    return open;
  }

  /** Whether the straight walk from `from` to `to` stays on walkable cells (at `from`'s height). */
  lineWalkable(from: Vector3, to: Vector3): boolean {
    const dx = to.x - from.x;
    const dz = to.z - from.z;
    const steps = Math.max(1, Math.ceil(Math.hypot(dx, dz) / (this.options.cell * 0.5)));
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      if (!this.walkable(from.x + dx * t, from.y, from.z + dz * t)) return false;
    }
    return true;
  }

  private test(x: number, y: number, z: number): boolean {
    const { cell, step, clearance } = this.options;
    for (const b of this.blockers) {
      if (Math.hypot(b.x - x, b.z - z) < b.r + cell * 0.5) return false;
    }
    const p = this.probe;
    // A floor under it (the walker's height may sit a little above its floor)
    if (![2, 8, 20].some((down) => this.isSolid(p.set(x, y - down, z)))) return false;
    // Room above the step height, at the middle and the corners of the cell
    const h = cell * 0.4;
    for (const [ox, oz] of [
      [0, 0],
      [-h, -h],
      [h, -h],
      [-h, h],
      [h, h],
    ]) {
      for (let up = step + 2; up <= clearance; up += 12) {
        if (this.isSolid(p.set(x + ox, y + up, z + oz))) return false;
      }
    }
    return true;
  }

  clear(): void {
    this.cells.clear();
    this.blockers.length = 0;
  }
}
