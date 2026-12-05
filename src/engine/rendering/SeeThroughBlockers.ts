/**
 * What blocks the view of a target, for `SeeThrough.blockers`: the buildings
 * a line of sight from the camera to the target passes through. Only those
 * are made see-through, so a pole, a fence or a building behind the target
 * stays as it is.
 *
 * Buildings come from a BSP's brushes (`fromBsp`): solid boxes at least
 * `minWidth` across both ways and `minHeight` tall, standing on the street
 * (the brush top that covers the most ground) and rising well above it, or
 * wide boxes up in the air (a bridge deck, an elevated track), with the
 * piers that touch them.
 * On a map with terrain (any brush cut by a sloped plane), the ground is
 * the brushes standing on the map's floor, never a building, and "the
 * street" is the ground under each box, so a house on a hill counts.
 * Boxes that touch are one building (a terrace is one), and small boxes that
 * sit on top of one (parapets, chimneys, roof rooms) join it; a fence or a
 * pole beside a building at street level stays out.
 * Each frame, rays from the camera to a few points on the target (feet to
 * head, and to either side) find the buildings they pass through; those
 * fade in and the rest fade out. Each blocking building hands the shaders
 * one box: its members that overlap, in plan, the boxes the lines met,
 * grown in plan by `reach` (off by default) for what hangs off the facade.
 *
 * Babylon axes. Off until the game sets `SeeThrough.blockers` from it.
 */

import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { BspFile } from "../loader/bsp/BspLoader";
import { BLOCKER_SLOTS, type SeeThroughBlocker } from "./SeeThrough";

export interface BuildingFilter {
  /** Narrowest a building box may be, both ways (world units). */
  minWidth: number;
  /** Shortest a building box may be. */
  minHeight: number;
  /** Its top must be this far above the lowest brush top (the street). */
  minTop: number;
  /** Grown by this much each way, to take in the facade's detail (signs, sills) off the brush. */
  pad: number;
}

const DEFAULT_FILTER: BuildingFilter = { minWidth: 28, minHeight: 64, minTop: 48, pad: 6 };

interface Box {
  min: Vector3;
  max: Vector3;
  building: number;
  /** Terrain: a ground brush (standing on the map's floor). */
  ground?: boolean;
}

interface Building {
  min: Vector3;
  max: Vector3;
  boxes: Box[];
  fade: number;
  blocking: boolean;
  /** Boxes the sight lines passed through this frame. */
  hit: Box[];
  /** The part made see-through (kept while it fades out). */
  region: { min: Vector3; max: Vector3 };
  hasRegion: boolean;
}

/** Axis-aligned bounds of a BSP brush (Quake axes), or null for a brush that is not a closed box. */
function brushBounds(bsp: BspFile, index: number): { min: number[]; max: number[] } | null {
  const brush = bsp.brushes[index];
  const min = [-Infinity, -Infinity, -Infinity];
  const max = [Infinity, Infinity, Infinity];
  for (let s = 0; s < brush.numSides; s++) {
    const plane = bsp.planes[bsp.brushSides[brush.firstSide + s].planeIndex];
    for (let a = 0; a < 3; a++) {
      if (plane.normal[a] === 1) max[a] = Math.min(max[a], plane.dist);
      else if (plane.normal[a] === -1) min[a] = Math.max(min[a], -plane.dist);
    }
  }
  return min.every(Number.isFinite) && max.every(Number.isFinite) ? { min, max } : null;
}

const touch = (a: { min: Vector3; max: Vector3 }, b: { min: Vector3; max: Vector3 }, gap: number) =>
  a.min.x <= b.max.x + gap &&
  b.min.x <= a.max.x + gap &&
  a.min.y <= b.max.y + gap &&
  b.min.y <= a.max.y + gap &&
  a.min.z <= b.max.z + gap &&
  b.min.z <= a.max.z + gap;

export class SeeThroughBlockers {
  private readonly buildings: Building[] = [];
  /** Seconds to fade a building in or out. */
  fadeSeconds = 0.25;
  /**
   * How far (world units, in plan) the see-through part reaches past the
   * building's brushes, to take in what hangs off its facade without a brush
   * (balconies, awnings, fire escapes). 0 = the brushes only.
   */
  reach = 0;
  private readonly out: SeeThroughBlocker[] = [];
  private readonly dir = new Vector3();

  private constructor() {}

  /** Buildings from the world model's solid brushes. */
  static fromBsp(bsp: BspFile, filter: Partial<BuildingFilter> = {}): SeeThroughBlockers {
    return new SeeThroughBlockers().addBsp(bsp, [0, 0, 0], filter);
  }

  /** Add a map's buildings, the map moved by `offset` (Quake axes; a neighbour tile). */
  addBsp(bsp: BspFile, offset: [number, number, number] = [0, 0, 0], filter: Partial<BuildingFilter> = {}): this {
    const f = { ...DEFAULT_FILTER, ...filter };
    const [ox, oy, oz] = offset;
    const world = bsp.models[0];
    if (!world) return this;
    const all: Box[] = [];
    const tops = new Map<number, number>();
    let terrain = false;
    let floor = Infinity;
    for (let i = world.firstBrush; i < world.firstBrush + world.numBrushes; i++) {
      const texture = bsp.textures[bsp.brushes[i].shaderIndex];
      // Solid, and not the sky box round the map (SURF_SKY)
      if (!texture || (texture.contentFlags & 1) === 0 || (texture.surfaceFlags & 4) !== 0) continue;
      const b = brushBounds(bsp, i);
      if (!b) continue;
      if (bsp.brushes[i].numSides > 6) terrain = true;
      floor = Math.min(floor, b.min[2] + oz);
      // Quake (x, y, z) to Babylon (x, z, y)
      const box: Box = {
        min: new Vector3(b.min[0] + ox - f.pad, b.min[2] + oz, b.min[1] + oy - f.pad),
        max: new Vector3(b.max[0] + ox + f.pad, b.max[2] + oz + f.pad, b.max[1] + oy + f.pad),
        building: -1,
      };
      all.push(box);
      // The street: the top that covers the most ground
      const area = (b.max[0] - b.min[0]) * (b.max[1] - b.min[1]);
      tops.set(b.max[2] + oz, (tops.get(b.max[2] + oz) ?? 0) + area);
    }
    let street = 0;
    let most = -1;
    for (const [top, area] of tops) {
      if (area > most) {
        most = area;
        street = top;
      }
    }
    // Terrain: the ground brushes, and the ground's height under a point (else the street)
    const groundCells = new Map<string, Box[]>();
    const G = 96;
    if (terrain) {
      for (const box of all) {
        if (box.min.y > floor + 1) continue;
        box.ground = true;
        for (let gx = Math.floor(box.min.x / G); gx <= Math.floor(box.max.x / G); gx++)
          for (let gz = Math.floor(box.min.z / G); gz <= Math.floor(box.max.z / G); gz++) {
            const key = `${gx},${gz}`;
            const list = groundCells.get(key);
            if (list) list.push(box);
            else groundCells.set(key, [box]);
          }
      }
    }
    const groundUnder = (b: Box): number => {
      if (!terrain) return street;
      const x = (b.min.x + b.max.x) / 2;
      const z = (b.min.z + b.max.z) / 2;
      let top = -Infinity;
      for (const g of groundCells.get(`${Math.floor(x / G)},${Math.floor(z / G)}`) ?? []) {
        if (x >= g.min.x + f.pad && x <= g.max.x - f.pad && z >= g.min.z + f.pad && z <= g.max.z - f.pad)
          top = Math.max(top, g.max.y - f.pad);
      }
      return Number.isFinite(top) ? top : street;
    };
    const wide = (b: Box) => b.max.x - b.min.x - 2 * f.pad >= f.minWidth && b.max.z - b.min.z - 2 * f.pad >= f.minWidth;
    const isCore = (b: Box) => {
      if (b.ground || !wide(b)) return false;
      const level = groundUnder(b);
      // A building: tall, standing on the street (not a slab under it), rising well above it
      return (
        (b.max.y - f.pad - b.min.y >= f.minHeight &&
          b.max.y - f.pad >= level + f.minTop &&
          b.min.y >= level - f.minTop) ||
        // Or overhead: a bridge deck, an elevated track, a walkway, whatever its thickness
        b.min.y >= level + f.minTop
      );
    };
    const core = all.filter(isCore);
    // Touching cores are one building (union-find)
    const parent = core.map((_, i) => i);
    const find = (i: number): number => {
      let r = i;
      while (parent[r] !== r) r = parent[r];
      while (parent[i] !== r) {
        const next = parent[i];
        parent[i] = r;
        i = next;
      }
      return r;
    };
    const order = core.map((_, i) => i).sort((a, b) => core[a].min.x - core[b].min.x);
    for (let oi = 0; oi < order.length; oi++) {
      const a = core[order[oi]];
      for (let oj = oi + 1; oj < order.length; oj++) {
        const b = core[order[oj]];
        if (b.min.x > a.max.x + 1) break;
        if (touch(a, b, 1)) parent[find(order[oi])] = find(order[oj]);
      }
    }
    const byRoot = new Map<number, Building>();
    core.forEach((box, i) => {
      const root = find(i);
      let building = byRoot.get(root);
      if (!building) {
        building = {
          min: box.min.clone(),
          max: box.max.clone(),
          boxes: [],
          fade: 0,
          blocking: false,
          hit: [],
          region: { min: new Vector3(), max: new Vector3() },
          hasRegion: false,
        };
        byRoot.set(root, building);
        this.buildings.push(building);
      }
      box.building = this.buildings.indexOf(building);
      building.boxes.push(box);
      building.min.minimizeInPlace(box.min);
      building.max.maximizeInPlace(box.max);
    });
    // Small boxes on or against a building, above the street, are part of it
    for (const box of all) {
      if (box.building >= 0 || box.ground || box.max.y - f.pad < groundUnder(box) + 8) continue;
      for (const [index, building] of this.buildings.entries()) {
        if (!touch(box, building, 0)) continue;
        // On top of a member (parapet, chimney, roof room), not beside it at street level (a fence)
        const onTop = (member: Box) =>
          touch(box, member, 1) &&
          box.min.y >= member.max.y - f.pad - 8 &&
          box.min.x >= member.min.x - 1 &&
          box.max.x <= member.max.x + 1 &&
          box.min.z >= member.min.z - 1 &&
          box.max.z <= member.max.z + 1;
        if (!building.boxes.some(onTop)) continue;
        box.building = index;
        building.boxes.push(box);
        building.min.minimizeInPlace(box.min);
        building.max.maximizeInPlace(box.max);
        break;
      }
    }
    return this;
  }

  get count(): number {
    return this.buildings.length;
  }

  /**
   * True when a point is on or in a building above its foot (a roof, an
   * upper floor's ledge): within one of its boxes in plan, and more than
   * `foot` above that box's bottom. Ground, on a hill too, is not.
   * `reach` grows the boxes in plan, for what hangs off a facade without a
   * brush (balconies, awnings); 0 = the brushes only.
   */
  onBuilding(point: Vector3, foot = 16, reach = 0): boolean {
    for (const building of this.buildings) {
      if (
        point.x < building.min.x - reach ||
        point.x > building.max.x + reach ||
        point.z < building.min.z - reach ||
        point.z > building.max.z + reach ||
        point.y < building.min.y + foot ||
        point.y > building.max.y + 1
      )
        continue;
      for (const box of building.boxes) {
        if (
          point.x >= box.min.x - reach &&
          point.x <= box.max.x + reach &&
          point.z >= box.min.z - reach &&
          point.z <= box.max.z + reach &&
          point.y >= box.min.y + foot &&
          point.y <= box.max.y + 1
        )
          return true;
      }
    }
    return false;
  }

  /** Where a segment from `from` to `to` enters a box (0..1), or null. */
  private static enter(from: Vector3, d: Vector3, min: Vector3, max: Vector3): number | null {
    let t0 = 0;
    let t1 = 1;
    for (const axis of ["x", "y", "z"] as const) {
      const o = from[axis];
      const v = d[axis];
      if (Math.abs(v) < 1e-9) {
        if (o < min[axis] || o > max[axis]) return null;
        continue;
      }
      let a = (min[axis] - o) / v;
      let b = (max[axis] - o) / v;
      if (a > b) [a, b] = [b, a];
      t0 = Math.max(t0, a);
      t1 = Math.min(t1, b);
      if (t0 > t1) return null;
    }
    return t0;
  }

  /**
   * Each frame: which buildings the sight lines from `eye` to `points` pass
   * through, eased by `dt`; returns the boxes for `SeeThrough.blockers`.
   */
  update(eye: Vector3, points: Vector3[], dt: number): SeeThroughBlocker[] {
    for (const building of this.buildings) {
      building.blocking = false;
      building.hit.length = 0;
    }
    for (const point of points) {
      point.subtractToRef(eye, this.dir);
      for (const building of this.buildings) {
        if (SeeThroughBlockers.enter(eye, this.dir, building.min, building.max) === null) continue;
        for (const box of building.boxes) {
          const t = SeeThroughBlockers.enter(eye, this.dir, box.min, box.max);
          // Short of the point: a box the point is inside (its own floor) does not block it
          if (t === null || t >= 0.98) continue;
          building.blocking = true;
          if (!building.hit.includes(box)) building.hit.push(box);
        }
      }
    }
    const step = dt / Math.max(0.01, this.fadeSeconds);
    for (const building of this.buildings) {
      building.fade = building.blocking ? Math.min(1, building.fade + step) : Math.max(0, building.fade - step);
      if (building.blocking) SeeThroughBlockers.region(building, this.reach);
    }
    // One box per building: the part of it round the sight lines, nearest the target first
    const target = points[0];
    const d2 = (b: Building) => {
      const cx = (b.region.min.x + b.region.max.x) / 2 - target.x;
      const cz = (b.region.min.z + b.region.max.z) / 2 - target.z;
      return cx * cx + cz * cz;
    };
    this.out.length = 0;
    const shown = this.buildings.filter((b) => b.fade > 0 && b.hasRegion).sort((a, b) => d2(a) - d2(b));
    for (const building of shown.slice(0, BLOCKER_SLOTS))
      this.out.push({ min: building.region.min, max: building.region.max, fade: building.fade });
    return this.out;
  }

  /**
   * The part of a building to make see-through: every box of it whose
   * footprint overlaps a box a sight line passed through, top to bottom (a
   * tower's floors and the balconies the line met are one block; the far
   * wing of an L is left out).
   */
  private static region(building: Building, reach: number): void {
    const { min, max } = building.region;
    min.set(Infinity, Infinity, Infinity);
    max.set(-Infinity, -Infinity, -Infinity);
    for (const box of building.boxes) {
      const over = building.hit.some(
        (hit) => box.min.x <= hit.max.x && hit.min.x <= box.max.x && box.min.z <= hit.max.z && hit.min.z <= box.max.z,
      );
      if (!over) continue;
      min.minimizeInPlace(box.min);
      max.maximizeInPlace(box.max);
    }
    building.hasRegion = Number.isFinite(min.x);
    if (building.hasRegion && reach > 0) {
      min.x -= reach;
      min.z -= reach;
      max.x += reach;
      max.z += reach;
    }
  }
}
