/**
 * The BSP tree of a compiled block map: axis-aligned splits that halve the
 * world until each leaf holds few brushes, so a collision trace walks down
 * the tree and tests only the brushes of the leaves it passes through
 * (Quake 3's CM_TraceThroughTree, which SHAG's tracer follows). Without it
 * every trace tests every brush of the map.
 *
 * q3map2 splits along brush faces; block maps are boxes on a city grid, so
 * halving the longest side of each region is enough. A brush or face that
 * crosses a split goes into both leaves, as in Quake 3. Every leaf is in
 * the one cluster that sees everything, so drawing is unchanged.
 *
 * Q3 axes (Z up), plain numbers.
 */

import type { Vec3 } from "./MapSpec";

export interface Bounds {
  mins: Vec3;
  maxs: Vec3;
}

export interface TreeNode {
  /** Split axis (0 X, 1 Y, 2 Z) and position: children[0] is the side at or above it. */
  axis: number;
  dist: number;
  /** A node index, or -(leaf + 1) for a leaf, as in the IBSP nodes lump. */
  children: [number, number];
  mins: Vec3;
  maxs: Vec3;
}

export interface TreeLeaf {
  brushes: number[];
  faces: number[];
  mins: Vec3;
  maxs: Vec3;
}

export interface LeafTreeOptions {
  /** A region with at most this many brushes is a leaf. */
  leafBrushes: number;
  /** Regions are not split below this size on any side (world units). */
  minSize: number;
  /** Deepest a leaf may be. */
  maxDepth: number;
}

const DEFAULTS: LeafTreeOptions = { leafBrushes: 12, minSize: 64, maxDepth: 32 };

/**
 * Items reach this far past their bounds when sorted into leaves, so one
 * that touches a split plane is in the leaves on both sides of it.
 */
const MARGIN = 1;

/**
 * Build the tree over `world`. Returns no nodes when the whole world is one
 * leaf (the writer then adds its own node over it).
 */
export function buildLeafTree(
  world: Bounds,
  brushes: readonly Bounds[],
  faces: readonly Bounds[],
  options: Partial<LeafTreeOptions> = {},
): { nodes: TreeNode[]; leaves: TreeLeaf[] } {
  const o = { ...DEFAULTS, ...options };
  const nodes: TreeNode[] = [];
  const leaves: TreeLeaf[] = [];
  const crosses = (b: Bounds, axis: number, min: number, max: number) =>
    b.maxs[axis] + MARGIN > min && b.mins[axis] - MARGIN < max;

  const leaf = (region: Bounds, brushIds: number[], faceIds: number[]) => {
    leaves.push({ brushes: brushIds, faces: faceIds, mins: region.mins, maxs: region.maxs });
    return -leaves.length;
  };

  const build = (region: Bounds, brushIds: number[], faceIds: number[], depth: number): number => {
    if (brushIds.length <= o.leafBrushes || depth >= o.maxDepth) return leaf(region, brushIds, faceIds);
    // The longest side first; another if halving it separates nothing
    const axes = [0, 1, 2].sort((a, b) => region.maxs[b] - region.mins[b] - (region.maxs[a] - region.mins[a]));
    for (const axis of axes) {
      const size = region.maxs[axis] - region.mins[axis];
      if (size < o.minSize * 2) continue;
      const dist = Math.round((region.mins[axis] + region.maxs[axis]) / 2);
      const front = brushIds.filter((i) => crosses(brushes[i], axis, dist, Infinity));
      const back = brushIds.filter((i) => crosses(brushes[i], axis, -Infinity, dist));
      if (front.length === brushIds.length && back.length === brushIds.length) continue;
      const frontRegion: Bounds = { mins: [...region.mins] as Vec3, maxs: [...region.maxs] as Vec3 };
      const backRegion: Bounds = { mins: [...region.mins] as Vec3, maxs: [...region.maxs] as Vec3 };
      frontRegion.mins[axis] = dist;
      backRegion.maxs[axis] = dist;
      const index = nodes.length;
      nodes.push({ axis, dist, children: [0, 0], mins: region.mins, maxs: region.maxs });
      const frontFaces = faceIds.filter((i) => crosses(faces[i], axis, dist, Infinity));
      const backFaces = faceIds.filter((i) => crosses(faces[i], axis, -Infinity, dist));
      nodes[index].children[0] = build(frontRegion, front, frontFaces, depth + 1);
      nodes[index].children[1] = build(backRegion, back, backFaces, depth + 1);
      return index;
    }
    return leaf(region, brushIds, faceIds);
  };

  build(
    world,
    brushes.map((_, i) => i),
    faces.map((_, i) => i),
    0,
  );
  return { nodes, leaves };
}
