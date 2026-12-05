/**
 * Paths over the ground for a top-down or isometric view: A* over a grid of
 * cells that is probed as the search reaches it, so nothing is baked and a
 * map needs no navigation mesh. Each cell is a spot of standing ground (its
 * feet height found by the probe), and two neighbouring cells are joined
 * when the probe says a body can walk from one to the other: collision, not
 * the drawn world, decides where a character can go.
 *
 * Stacked ground (a bridge over a street) is two cells at one grid spot:
 * cells are keyed by their grid spot and a height band.
 *
 * When the goal cannot be reached within the search budget, the path goes to
 * the explored cell nearest the goal, so a character goes as far as it can.
 *
 * Plain numbers, Y up (Babylon axes), no scene: the probe is where the
 * collision world comes in (`CollisionGroundProbe` uses SHAG's).
 */

export interface GroundPoint {
  x: number;
  /** Feet height. */
  y: number;
  z: number;
}

/** What the search asks of the world. */
export interface GroundProbe {
  /** The feet height of standing ground at `x`, `z` reachable from feet height `nearY`, or null (a wall, a drop). */
  ground(x: number, z: number, nearY: number): number | null;
  /** Whether a body standing at `from` can walk straight to `to` (feet points). */
  passable(from: GroundPoint, to: GroundPoint): boolean;
}

export interface GroundPathOptions {
  /** Grid spacing in world units. */
  cell: number;
  /** Most cells the search may expand before it gives up and goes for the nearest one. */
  maxNodes: number;
  /** Height band that tells stacked cells apart (world units). */
  band: number;
  /** Most cells a straightened path may skip in one stretch (each skip costs a probe). */
  maxSkip: number;
}

const DEFAULTS: GroundPathOptions = { cell: 24, maxNodes: 3000, band: 40, maxSkip: 12 };

/** Neighbour steps: four straight, then four diagonal. */
const STEPS: [number, number, number][] = [
  [1, 0, 1],
  [-1, 0, 1],
  [0, 1, 1],
  [0, -1, 1],
  [1, 1, Math.SQRT2],
  [1, -1, Math.SQRT2],
  [-1, 1, Math.SQRT2],
  [-1, -1, Math.SQRT2],
];

interface Node {
  key: string;
  i: number;
  k: number;
  point: GroundPoint;
  g: number;
  f: number;
  parent: Node | null;
  closed: boolean;
  /** Index in the open heap, -1 when not in it. */
  heap: number;
}

/** A binary min-heap on `f`. */
class OpenHeap {
  readonly items: Node[] = [];
  get size(): number {
    return this.items.length;
  }
  push(node: Node): void {
    node.heap = this.items.length;
    this.items.push(node);
    this.up(node.heap);
  }
  pop(): Node | undefined {
    const items = this.items;
    const top = items[0];
    const last = items.pop();
    if (top) top.heap = -1;
    if (last && last !== top) {
      items[0] = last;
      last.heap = 0;
      this.down(0);
    }
    return top;
  }
  update(node: Node): void {
    this.up(node.heap);
  }
  private up(index: number): void {
    const items = this.items;
    let i = index;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (items[parent].f <= items[i].f) break;
      this.swap(i, parent);
      i = parent;
    }
  }
  private down(index: number): void {
    const items = this.items;
    let i = index;
    for (;;) {
      const l = i * 2 + 1;
      const r = l + 1;
      let m = i;
      if (l < items.length && items[l].f < items[m].f) m = l;
      if (r < items.length && items[r].f < items[m].f) m = r;
      if (m === i) break;
      this.swap(i, m);
      i = m;
    }
  }
  private swap(a: number, b: number): void {
    const items = this.items;
    const t = items[a];
    items[a] = items[b];
    items[b] = t;
    items[a].heap = a;
    items[b].heap = b;
  }
}

export interface GroundPathResult {
  /** Feet points from just after the start to the end, straightened. */
  points: GroundPoint[];
  /** Whether the path ends at the goal (false: at the reachable cell nearest it). */
  reached: boolean;
  /** Cells expanded, for tuning the budget. */
  expanded: number;
}

export class GroundPath {
  readonly options: GroundPathOptions;
  /** Ground heights already probed, by grid spot and height band, for one search. */
  private grounds = new Map<string, number | null>();
  private links = new Map<string, boolean>();

  constructor(
    private readonly probe: GroundProbe,
    options: Partial<GroundPathOptions> = {},
  ) {
    this.options = { ...DEFAULTS, ...options };
  }

  /** Forget probed ground (the world changed: a door opened, a wall fell). */
  clear(): void {
    this.grounds.clear();
    this.links.clear();
  }

  private groundAt(i: number, k: number, nearY: number): number | null {
    const { cell, band } = this.options;
    const key = `${i},${k},${Math.round(nearY / band)}`;
    if (this.grounds.has(key)) return this.grounds.get(key) ?? null;
    const y = this.probe.ground(i * cell, k * cell, nearY);
    this.grounds.set(key, y);
    return y;
  }

  private linked(a: Node, b: Node): boolean {
    const key = a.key < b.key ? `${a.key}|${b.key}` : `${b.key}|${a.key}`;
    const known = this.links.get(key);
    if (known !== undefined) return known;
    const ok = this.probe.passable(a.point, b.point);
    this.links.set(key, ok);
    return ok;
  }

  /** Find a path from feet point `from` to `to`. Null when the start has no ground. */
  find(from: GroundPoint, to: GroundPoint): GroundPathResult | null {
    // Probes are cached for one search: the world may change between searches
    this.clear();
    const { cell, band, maxNodes } = this.options;
    const si = Math.round(from.x / cell);
    const sk = Math.round(from.z / cell);
    const gi = Math.round(to.x / cell);
    const gk = Math.round(to.z / cell);
    const nodes = new Map<string, Node>();
    const keyOf = (i: number, k: number, y: number) => `${i},${k},${Math.round(y / band)}`;
    const h = (p: GroundPoint) => Math.hypot(to.x - p.x, to.z - p.z, (to.y - p.y) * 0.5);
    // The start cell stands where the body stands, whether or not its grid spot has ground
    const startPoint: GroundPoint = { x: from.x, y: from.y, z: from.z };
    const start: Node = {
      key: keyOf(si, sk, from.y),
      i: si,
      k: sk,
      point: startPoint,
      g: 0,
      f: h(startPoint),
      parent: null,
      closed: false,
      heap: -1,
    };
    nodes.set(start.key, start);
    const open = new OpenHeap();
    open.push(start);
    let best = start;
    let bestH = h(start.point);
    let expanded = 0;
    let goal: Node | null = null;
    while (open.size && expanded < maxNodes) {
      const node = open.pop() as Node;
      node.closed = true;
      expanded++;
      if (node.i === gi && node.k === gk && Math.abs(node.point.y - to.y) < band) {
        goal = node;
        break;
      }
      for (const [di, dk, cost] of STEPS) {
        const i = node.i + di;
        const k = node.k + dk;
        const y = this.groundAt(i, k, node.point.y);
        if (y === null) continue;
        const key = keyOf(i, k, y);
        let next = nodes.get(key);
        if (next?.closed) continue;
        const point = next?.point ?? { x: i * cell, y, z: k * cell };
        const g = node.g + cost * cell + Math.abs(y - node.point.y) * 0.5;
        if (next && g >= next.g) continue;
        if (!next) {
          next = { key, i, k, point, g, f: 0, parent: node, closed: false, heap: -1 };
          // Only a new link is probed; a cheaper way into a known cell was already
          if (!this.linked(node, next)) continue;
          nodes.set(key, next);
          next.f = g + h(point);
          open.push(next);
        } else {
          if (!this.linked(node, next)) continue;
          next.g = g;
          next.f = g + h(point);
          next.parent = node;
          if (next.heap >= 0) open.update(next);
          else open.push(next);
        }
        const d = h(point);
        if (d < bestH) {
          bestH = d;
          best = next;
        }
      }
    }
    const end = goal ?? best;
    const cells: GroundPoint[] = [];
    for (let n: Node | null = end; n && n !== start; n = n.parent) cells.push(n.point);
    cells.reverse();
    // At the goal, stand on the point asked for rather than the cell's middle, when it can be reached
    if (goal && cells.length) {
      const last = cells[cells.length - 1];
      const exact = { x: to.x, y: to.y, z: to.z };
      if (this.probe.passable(last, exact)) cells.push(exact);
    } else if (goal && !cells.length && this.probe.passable(from, to)) {
      cells.push({ x: to.x, y: to.y, z: to.z });
    }
    return { points: this.straighten(from, cells), reached: !!goal, expanded };
  }

  /** Drop the corners a body can walk past in a straight line. */
  private straighten(from: GroundPoint, cells: GroundPoint[]): GroundPoint[] {
    if (cells.length < 2) return cells;
    const out: GroundPoint[] = [];
    let at = from;
    let index = 0;
    while (index < cells.length) {
      let far = index;
      const limit = Math.min(cells.length - 1, index + this.options.maxSkip);
      for (let j = limit; j > index; j--) {
        if (this.probe.passable(at, cells[j])) {
          far = j;
          break;
        }
      }
      out.push(cells[far]);
      at = cells[far];
      index = far + 1;
    }
    return out;
  }
}
