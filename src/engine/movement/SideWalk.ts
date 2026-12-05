/**
 * Walking in a side view (a cutaway building, a side-scrolling arena):
 * characters walk along floors, lanes that run along x at a fixed depth, and
 * change floors only by stairs and lifts. Stairs are paths that are walked
 * for the character, step by step, so they can run back into the depth of
 * the scene and out again (nothing to steer, no collision); a lift is a car
 * that runs between stops, carrying whoever stands in it.
 *
 * Plain numbers in the map's own axes (x along, y depth, z up), no scene:
 * the game turns positions into whatever it draws. `SideWalkMap` holds the
 * layout and plans routes; `SideWalker` follows them; `SideLift` is a car.
 */

export type Vec3 = [number, number, number];

/** A walkable floor: x from `x0` to `x1` at height `z`, walked at depth `y`. */
export interface WalkFloor {
  x0: number;
  x1: number;
  z: number;
  y: number;
}

/** A stair: a path from a point on one floor to a point on another, walked as it is. */
export interface WalkStairs {
  path: Vec3[];
}

/** A lift: a car at `x` (its middle), stopping at heights `stops`, `speed` units a second. */
export interface WalkLift {
  x: number;
  /** Depth the car's riders stand at. */
  y: number;
  stops: number[];
  speed: number;
  /** Half the car's width: riders stand inside it, and a floor must reach it. */
  half: number;
}

/** One leg of a route. */
export type RouteLeg =
  | { kind: "walk"; floor: number; x: number }
  | { kind: "stairs"; stairs: number; reverse: boolean }
  | { kind: "lift"; lift: number; from: number; to: number };

/** How far above a floor a point may be and still count as on it. */
const FLOOR_REACH = 48;

const length = (a: Vec3, b: Vec3) => Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);

/** Where a link touches a floor, for route planning. */
interface Door {
  floor: number;
  x: number;
  leg: RouteLeg;
  /** The floor and x the leg comes out at. */
  toFloor: number;
  toX: number;
  cost: number;
}

export class SideWalkMap {
  readonly floors: WalkFloor[] = [];
  readonly stairs: WalkStairs[] = [];
  readonly lifts: WalkLift[] = [];
  /** How much slower than walking a lift ride counts, so short trips take the stairs. */
  liftCost = 1.5;

  addFloor(floor: WalkFloor): number {
    this.floors.push({ ...floor, x0: Math.min(floor.x0, floor.x1), x1: Math.max(floor.x0, floor.x1) });
    return this.floors.length - 1;
  }

  addStairs(path: Vec3[]): number {
    if (path.length < 2) throw new Error("A stair needs at least two points");
    this.stairs.push({ path: path.map((p) => [...p] as Vec3) });
    return this.stairs.length - 1;
  }

  addLift(lift: WalkLift): number {
    this.lifts.push({ ...lift, stops: [...lift.stops].sort((a, b) => a - b) });
    return this.lifts.length - 1;
  }

  /** The floor a point stands on (the nearest one at or below it, reaching its x), or -1. */
  floorAt(x: number, z: number, slack = 0): number {
    let best = -1;
    let gap = Number.POSITIVE_INFINITY;
    this.floors.forEach((floor, index) => {
      if (x < floor.x0 - slack || x > floor.x1 + slack) return;
      const above = z - floor.z;
      if (above < -8 || above > FLOOR_REACH) return;
      if (Math.abs(above) < gap) {
        gap = Math.abs(above);
        best = index;
      }
    });
    return best;
  }

  /** The floor nearest a point anywhere in the view (for a click), and the x on it. */
  nearestFloor(x: number, z: number): { floor: number; x: number } | null {
    let best: { floor: number; x: number } | null = null;
    let cost = Number.POSITIVE_INFINITY;
    this.floors.forEach((floor, index) => {
      const cx = Math.max(floor.x0, Math.min(floor.x1, x));
      // A click belongs to the storey it is in: above the floor counts less than below it
      const dz = z >= floor.z ? (z - floor.z) * 0.5 : (floor.z - z) * 2;
      const d = Math.abs(cx - x) + dz;
      if (d < cost) {
        cost = d;
        best = { floor: index, x: cx };
      }
    });
    return best;
  }

  /** Total length of a stair's path. */
  stairsLength(index: number): number {
    const path = this.stairs[index].path;
    let total = 0;
    for (let i = 1; i < path.length; i++) total += length(path[i - 1], path[i]);
    return total;
  }

  private doors(): Door[] {
    const doors: Door[] = [];
    this.stairs.forEach((stair, index) => {
      const a = stair.path[0];
      const b = stair.path[stair.path.length - 1];
      const fa = this.floorAt(a[0], a[2], 1);
      const fb = this.floorAt(b[0], b[2], 1);
      if (fa < 0 || fb < 0) return;
      const cost = this.stairsLength(index);
      doors.push({
        floor: fa,
        x: a[0],
        toFloor: fb,
        toX: b[0],
        cost,
        leg: { kind: "stairs", stairs: index, reverse: false },
      });
      doors.push({
        floor: fb,
        x: b[0],
        toFloor: fa,
        toX: a[0],
        cost,
        leg: { kind: "stairs", stairs: index, reverse: true },
      });
    });
    this.lifts.forEach((lift, index) => {
      for (const from of lift.stops) {
        const fa = this.floorAt(lift.x, from, lift.half);
        if (fa < 0) continue;
        for (const to of lift.stops) {
          if (to === from) continue;
          const fb = this.floorAt(lift.x, to, lift.half);
          if (fb < 0) continue;
          doors.push({
            floor: fa,
            x: lift.x,
            toFloor: fb,
            toX: lift.x,
            cost: Math.abs(to - from) * this.liftCost + 40,
            leg: { kind: "lift", lift: index, from, to },
          });
        }
      }
    });
    return doors;
  }

  /**
   * The route from (`floor`, `x`) to (`toFloor`, `toX`): walks along floors
   * and the stairs and lift rides between them, shortest first. Null when
   * there is no way.
   */
  route(floor: number, x: number, toFloor: number, toX: number): RouteLeg[] | null {
    if (!this.floors[floor] || !this.floors[toFloor]) return null;
    const clampX = (f: number, v: number) => Math.max(this.floors[f].x0, Math.min(this.floors[f].x1, v));
    toX = clampX(toFloor, toX);
    if (floor === toFloor) return [{ kind: "walk", floor, x: toX }];
    // Dijkstra over states (floor, x), entered by doors
    const doors = this.doors();
    interface State {
      floor: number;
      x: number;
      cost: number;
      legs: RouteLeg[];
    }
    const open: State[] = [{ floor, x, cost: 0, legs: [] }];
    const settled = new Map<string, number>();
    let best: State | null = null;
    while (open.length) {
      open.sort((a, b) => a.cost - b.cost);
      const here = open.shift() as State;
      if (best && here.cost >= best.cost) break;
      const key = `${here.floor}:${Math.round(here.x)}`;
      if ((settled.get(key) ?? Number.POSITIVE_INFINITY) <= here.cost) continue;
      settled.set(key, here.cost);
      if (here.floor === toFloor) {
        const done = {
          ...here,
          cost: here.cost + Math.abs(toX - here.x),
          legs: [...here.legs, { kind: "walk", floor: toFloor, x: toX } as RouteLeg],
        };
        if (!best || done.cost < best.cost) best = done;
      }
      for (const door of doors) {
        if (door.floor !== here.floor) continue;
        const walk = Math.abs(door.x - here.x);
        const legs = [...here.legs];
        if (walk > 0.5) legs.push({ kind: "walk", floor: here.floor, x: door.x });
        legs.push(door.leg);
        open.push({ floor: door.toFloor, x: door.toX, cost: here.cost + walk + door.cost, legs });
      }
    }
    return best ? best.legs : null;
  }
}

/** A lift car: where it is, and where it is going. */
export class SideLift {
  z: number;
  private target: number;

  constructor(readonly spec: WalkLift) {
    this.z = spec.stops[0] ?? 0;
    this.target = this.z;
  }

  call(z: number): void {
    this.target = z;
  }

  get moving(): boolean {
    return Math.abs(this.target - this.z) > 0.01;
  }

  /** Returns how far the car moved this step. */
  update(dt: number): number {
    const delta = this.target - this.z;
    const step = Math.sign(delta) * Math.min(Math.abs(delta), this.spec.speed * dt);
    this.z += step;
    return step;
  }

  at(z: number): boolean {
    return Math.abs(this.z - z) < 0.01;
  }
}

/** What a walker is doing, for drawing it. */
export type WalkerState = "idle" | "walk" | "stairs" | "wait" | "ride";

/** A character in the side view, following routes. */
export class SideWalker {
  readonly position: Vec3;
  floor: number;
  state: WalkerState = "idle";
  /** Walking speed, units a second; stairs are taken at `stairSpeed`. */
  speed = 70;
  stairSpeed = 46;
  /** +1 facing +x, -1 facing -x. */
  facing: 1 | -1 = 1;
  /** Distance walked, for the walk cycle. */
  stride = 0;
  private legs: RouteLeg[] = [];
  private along = 0;
  private steered = false;

  constructor(
    private readonly map: SideWalkMap,
    private readonly lifts: SideLift[],
    floor: number,
    x: number,
  ) {
    this.floor = floor;
    const f = map.floors[floor];
    this.position = [x, f.y, f.z];
  }

  get busy(): boolean {
    return this.legs.length > 0;
  }

  /** Taking stairs or riding: direct steering waits until it is done. */
  get committed(): boolean {
    const leg = this.legs[0];
    return !!leg && leg.kind !== "walk";
  }

  /** Go to x on a floor, by whatever stairs and lifts it takes. Returns false when there is no way. */
  goTo(floor: number, x: number): boolean {
    if (this.committed) return false;
    const legs = this.map.route(this.floor, this.position[0], floor, x);
    if (!legs) return false;
    this.legs = legs;
    this.along = 0;
    return true;
  }

  /** Take a given stair or lift ride now (the player pressed up or down next to it). */
  take(leg: RouteLeg): void {
    if (this.committed) return;
    this.legs = [leg];
    this.along = 0;
  }

  /** Step along the current floor by input, -1..1 (cancels a walk in progress, not a climb). */
  steer(direction: number, dt: number): void {
    if (this.committed || direction === 0) return;
    this.legs = [];
    const f = this.map.floors[this.floor];
    const x = Math.max(f.x0, Math.min(f.x1, this.position[0] + direction * this.speed * dt));
    this.stride += Math.abs(x - this.position[0]);
    if (Math.abs(x - this.position[0]) > 1e-3) this.steered = true;
    this.facing = direction > 0 ? 1 : -1;
    this.position[0] = x;
  }

  /**
   * The stair or lift ride that starts within `reach` of the walker going up
   * (`dir` 1) or down (-1), if any.
   */
  nearbyLink(dir: 1 | -1, reach = 40): RouteLeg | null {
    const [x, , z] = this.position;
    let best: RouteLeg | null = null;
    let gap = reach;
    this.map.stairs.forEach((stair, index) => {
      const a = stair.path[0];
      const b = stair.path[stair.path.length - 1];
      for (const [start, end, reverse] of [
        [a, b, false],
        [b, a, true],
      ] as const) {
        if (Math.abs(start[2] - z) > 8 || Math.sign(end[2] - start[2]) !== dir) continue;
        const d = Math.abs(start[0] - x);
        if (d < gap) {
          gap = d;
          best = { kind: "stairs", stairs: index, reverse };
        }
      }
    });
    this.map.lifts.forEach((lift, index) => {
      const here = lift.stops.findIndex((s) => Math.abs(s - z) < 8);
      const next = lift.stops[here + dir];
      if (here < 0 || next === undefined) return;
      // The car is wide: measure to its nearer edge (less a step), not its middle
      const d = Math.max(0, Math.abs(lift.x - x) - Math.max(0, lift.half - 20));
      if (d < gap) {
        gap = d;
        best = { kind: "lift", lift: index, from: lift.stops[here], to: next };
      }
    });
    return best;
  }

  update(dt: number): void {
    const leg = this.legs[0];
    if (!leg) {
      this.state = this.steered ? "walk" : "idle";
      this.steered = false;
      return;
    }
    if (leg.kind === "walk") this.walk(leg, dt);
    else if (leg.kind === "stairs") this.climb(leg, dt);
    else this.ride(leg, dt);
  }

  private next(): void {
    this.legs.shift();
    this.along = 0;
    if (!this.legs.length) this.state = "idle";
  }

  private walk(leg: Extract<RouteLeg, { kind: "walk" }>, dt: number): void {
    const f = this.map.floors[leg.floor];
    this.floor = leg.floor;
    const delta = leg.x - this.position[0];
    const step = Math.min(Math.abs(delta), this.speed * dt);
    if (Math.abs(delta) > 1e-3) this.facing = delta > 0 ? 1 : -1;
    this.position[0] += Math.sign(delta) * step;
    this.position[1] = f.y;
    this.position[2] = f.z;
    this.stride += step;
    this.state = "walk";
    if (Math.abs(leg.x - this.position[0]) < 0.5) {
      this.position[0] = leg.x;
      this.next();
    }
  }

  private climb(leg: Extract<RouteLeg, { kind: "stairs" }>, dt: number): void {
    const stair = this.map.stairs[leg.stairs];
    const path = leg.reverse ? [...stair.path].reverse() : stair.path;
    const total = this.map.stairsLength(leg.stairs);
    this.along = Math.min(total, this.along + this.stairSpeed * dt);
    this.stride += this.stairSpeed * dt;
    this.state = "stairs";
    let left = this.along;
    for (let i = 1; i < path.length; i++) {
      const a = path[i - 1];
      const b = path[i];
      const l = length(a, b);
      if (left <= l || i === path.length - 1) {
        const t = l > 0 ? Math.min(1, left / l) : 1;
        for (let k = 0; k < 3; k++) this.position[k] = a[k] + (b[k] - a[k]) * t;
        if (Math.abs(b[0] - a[0]) > 1) this.facing = b[0] > a[0] ? 1 : -1;
        break;
      }
      left -= l;
    }
    if (this.along >= total) {
      const end = path[path.length - 1];
      this.floor = Math.max(0, this.map.floorAt(end[0], end[2], 1));
      this.next();
    }
  }

  private ride(leg: Extract<RouteLeg, { kind: "lift" }>, dt: number): void {
    const car = this.lifts[leg.lift];
    const spec = car.spec;
    // Phase by `along`: 0 call the car, 1 step in, 2 ride, 3 step out
    if (this.along === 0) {
      car.call(leg.from);
      this.state = "wait";
      if (car.at(leg.from)) this.along = 1;
      return;
    }
    if (this.along === 1) {
      const delta = spec.x - this.position[0];
      const step = Math.min(Math.abs(delta), this.speed * dt);
      if (Math.abs(delta) > 1e-3) this.facing = delta > 0 ? 1 : -1;
      this.position[0] += Math.sign(delta) * step;
      this.position[1] += (spec.y - this.position[1]) * Math.min(1, dt * 6);
      this.stride += step;
      this.state = "walk";
      if (Math.abs(delta) < 0.5) {
        this.along = 2;
        car.call(leg.to);
      }
      return;
    }
    if (this.along === 2) {
      car.call(leg.to);
      this.state = "ride";
      this.position[2] = car.z;
      if (car.at(leg.to)) {
        this.along = 3;
        this.floor = Math.max(0, this.map.floorAt(spec.x, leg.to, spec.half));
      }
      return;
    }
    const f = this.map.floors[this.floor];
    this.position[2] = f.z;
    this.position[1] += (f.y - this.position[1]) * Math.min(1, dt * 6);
    if (Math.abs(this.position[1] - f.y) < 0.5) {
      this.position[1] = f.y;
      this.next();
    }
  }
}
