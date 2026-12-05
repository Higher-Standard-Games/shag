/**
 * Collision over several maps laid side by side (district tiles): SHAG
 * collides with one map, the loaded one, so a character walking onto a
 * neighbour tile drawn round it would find nothing to stand on. Each tile
 * here has its own SweepCollisionBackend, built from its BSP and moved by
 * its offset; a trace or move is asked of the tile its start point stands
 * in, in that tile's own coordinates.
 *
 * A move that crosses a seam is made in the tile it starts in, where the
 * other side is open ground; whoever moves checks the ground at the end
 * (GroundWalker does), which is then asked of the tile it ended in. A wall
 * just over the seam is met by that check (the end stands inside it).
 *
 * Babylon axes. Engine-candidate: imports only SHAG's collision.
 */

import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { BspFile } from "../loader/bsp/BspLoader";
import type { TraceOptions, TraceResult } from "./CollisionBackend";
import { SweepCollisionBackend } from "./SweepCollisionBackend";

/** What a ground walker asks of collision: SweepCollisionBackend's trace and step-slide move. */
export interface GroundCollision {
  trace(start: Vector3, end: Vector3, options?: TraceOptions): TraceResult;
  stepSlideMove(start: Vector3, velocity: Vector3, options?: TraceOptions): { endPos: Vector3 };
}

interface Tile {
  name: string;
  collision: GroundCollision;
  /** Babylon offset of the tile's own origin. */
  offset: Vector3;
  /** The ground it owns (Babylon XZ). */
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

export class TiledCollision implements GroundCollision {
  private readonly tiles: Tile[] = [];
  private readonly a = new Vector3();
  private readonly b = new Vector3();

  /**
   * Add a tile: its collision, its Babylon offset, and the square of ground
   * it owns (centre at the offset, `half` each way; Infinity for a map that
   * is not a tile).
   */
  add(name: string, collision: GroundCollision, offset: Vector3, half: number): void {
    if (this.tiles.some((t) => t.name === name)) return;
    this.tiles.push({
      name,
      collision,
      offset: offset.clone(),
      minX: offset.x - half,
      maxX: offset.x + half,
      minZ: offset.z - half,
      maxZ: offset.z + half,
    });
  }

  /** Add a tile from its BSP (a new collision backend of its own). */
  async addBsp(name: string, bsp: BspFile, offset: Vector3, half: number): Promise<void> {
    if (this.tiles.some((t) => t.name === name)) return;
    const backend = new SweepCollisionBackend();
    await backend.init(bsp);
    this.add(name, backend, offset, half);
  }

  get count(): number {
    return this.tiles.length;
  }

  /** The tile a point stands in: the one owning it, or the nearest. */
  private at(p: Vector3): Tile | null {
    let best: Tile | null = null;
    let bestD = Infinity;
    for (const t of this.tiles) {
      const dx = Math.max(t.minX - p.x, 0, p.x - t.maxX);
      const dz = Math.max(t.minZ - p.z, 0, p.z - t.maxZ);
      const d = dx * dx + dz * dz;
      if (d === 0) return t;
      if (d < bestD) {
        bestD = d;
        best = t;
      }
    }
    return best;
  }

  trace(start: Vector3, end: Vector3, options?: TraceOptions): TraceResult {
    const tile = this.at(start);
    if (!tile) return { fraction: 1, endPos: end.clone(), startSolid: false, allSolid: false, contents: 0 };
    start.subtractToRef(tile.offset, this.a);
    end.subtractToRef(tile.offset, this.b);
    const result = tile.collision.trace(this.a, this.b, options);
    return { ...result, endPos: result.endPos.add(tile.offset) };
  }

  stepSlideMove(start: Vector3, velocity: Vector3, options?: TraceOptions): { endPos: Vector3 } {
    const tile = this.at(start);
    if (!tile) return { endPos: start.add(velocity) };
    start.subtractToRef(tile.offset, this.a);
    const result = tile.collision.stepSlideMove(this.a, velocity, options);
    return { endPos: result.endPos.add(tile.offset) };
  }
}
