/**
 * A character walking the ground of a BSP map with SHAG's collision: goes to
 * a clicked point by a `GroundPath` (A* over cells probed against the
 * collision world), or is steered straight at a point that moves (a held
 * mouse button), sliding along walls and stepping up stairs with the
 * engine's Q3 step-slide move. Gravity pulls it down off ledges.
 *
 * `CollisionGroundProbe` is the path search's view of the same collision,
 * with the same box, so the path only goes where the walk can.
 *
 * Babylon axes (Y up), feet positions. Off until the game makes one.
 */

import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { getCollisionManager } from "../physics/CollisionManager";
import { PLAYER_MINS_Z, STEPSIZE } from "../physics/PlayerPhysicsConstants";
import type { GroundCollision } from "../physics/TiledCollision";
import { GroundPath, type GroundPathOptions, type GroundPoint, type GroundProbe } from "./GroundPath";

export interface GroundBody {
  /** Box half width (world units). */
  radius: number;
  /** Box height. */
  height: number;
  /** Most a walk may drop in one cell and still count as walking (world units). */
  drop: number;
}

const DEFAULT_BODY: GroundBody = { radius: 14, height: 56, drop: 40 };

/** The trace box's origin sits this share of the height above the feet, as SHAG's player box does. */
const ORIGIN_SHARE = -PLAYER_MINS_Z / 64;

/** The path search's probe over SHAG's sweep collision (the loaded map's). */
export class CollisionGroundProbe implements GroundProbe {
  private readonly from = new Vector3();
  private readonly to = new Vector3();

  constructor(
    private readonly backend: GroundCollision,
    readonly body: GroundBody = DEFAULT_BODY,
  ) {}

  get originHeight(): number {
    return this.body.height * ORIGIN_SHARE;
  }

  private get trace() {
    return { radius: this.body.radius, height: this.body.height };
  }

  ground(x: number, z: number, nearY: number): number | null {
    const lift = this.originHeight;
    // From a step above, down past a short drop
    this.from.set(x, nearY + lift + STEPSIZE + 2, z);
    this.to.set(x, nearY + lift - this.body.drop, z);
    const down = this.backend.trace(this.from, this.to, this.trace);
    if (down.startSolid || down.allSolid || down.fraction >= 1) return null;
    // Floors only, not a steep slope or the top of a wall
    if (!down.normal || down.normal.y < 0.7) return null;
    return down.endPos.y - lift;
  }

  passable(a: GroundPoint, b: GroundPoint): boolean {
    const lift = this.originHeight;
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const length = Math.hypot(dx, dz);
    if (length < 1e-3) return true;
    // Straight across, a step up, so a stair or kerb is not a wall
    const y = Math.max(a.y, b.y) + lift + STEPSIZE;
    this.from.set(a.x, y, a.z);
    this.to.set(b.x, y, b.z);
    const across = this.backend.trace(this.from, this.to, this.trace);
    if (across.startSolid || across.fraction < 1) return false;
    // And ground all the way: no hole or drop on the way (sampled every 16 units)
    const samples = Math.floor(length / 16);
    let feet = a.y;
    for (let s = 1; s <= samples; s++) {
      const t = s / (samples + 1);
      const ground = this.ground(a.x + dx * t, a.z + dz * t, feet);
      if (ground === null) return false;
      feet = ground;
    }
    return Math.abs(feet - b.y) <= STEPSIZE + this.body.drop;
  }

  /**
   * How tall the obstacle at `x`, `z` stands over a floor at `floorY`: a
   * thin trace down from `reach` above the floor, so a drum reads about 32
   * and a wall `reach` or more (the top of whatever it hits first, or
   * `reach` when it starts inside something). 0 where nothing stands.
   */
  obstacleTop(x: number, z: number, floorY: number, reach = 160): number {
    const box = { radius: 2, height: 2 };
    this.from.set(x, floorY + reach, z);
    this.to.set(x, floorY + 2, z);
    const down = this.backend.trace(this.from, this.to, box);
    if (down.startSolid || down.allSolid) return reach;
    if (down.fraction >= 1) return 0;
    return Math.max(0, down.endPos.y - floorY);
  }
}

export type WalkMode = "idle" | "path" | "steer";

export interface GroundWalkerOptions {
  /** Walking speed, units a second. */
  speed: number;
  /** Close enough to a waypoint (units). */
  reach: number;
  body: GroundBody;
  path: Partial<GroundPathOptions>;
}

const GRAVITY = 800;
/** Deepest fall before the walker is put back on the last ground it stood on. */
const FALL_LIMIT = 96;

/** A hop: how high it climbs onto (units over the feet), how far it reaches, and how long it lasts. */
export interface HopOptions {
  up: number;
  reach: number;
  seconds: number;
}

const DEFAULT_HOP: HopOptions = { up: 48, reach: 56, seconds: 0.42 };

/** A hop under way: from and to (feet), its top over the higher end, and the time. */
interface Hop {
  from: Vector3;
  to: Vector3;
  arc: number;
  seconds: number;
  time: number;
}

export class GroundWalker {
  /** Feet position (Babylon). */
  readonly position = new Vector3();
  /** Ground heading of the last move (unit, XZ). */
  readonly heading = new Vector3(0, 0, 1);
  readonly options: GroundWalkerOptions;
  readonly probe: CollisionGroundProbe;
  readonly paths: GroundPath;
  mode: WalkMode = "idle";
  /** Distance walked, for the walk cycle. */
  stride = 0;
  /** Whether it moved in the last update. */
  moving = false;
  /** The path being walked (feet points), for debugging and drawing. */
  path: GroundPoint[] = [];
  private steerAt: Vector3 | null = null;
  private fall = 0;
  private stuck = 0;
  private readonly origin = new Vector3();
  private readonly move = new Vector3();
  private readonly down = new Vector3();
  /** Called when a fall is caught: where it had fallen to, and the ground it goes back to. */
  onFall: ((at: Vector3, back: Vector3) => void) | null = null;
  /** The last feet point that stood on ground. */
  private readonly safe = new Vector3();
  private hasSafe = false;
  private hop: Hop | null = null;

  constructor(
    private readonly backend: GroundCollision,
    feet: Vector3,
    options: Partial<GroundWalkerOptions> = {},
  ) {
    this.options = {
      speed: 120,
      reach: 6,
      body: DEFAULT_BODY,
      path: {},
      ...options,
    };
    this.probe = new CollisionGroundProbe(backend, this.options.body);
    this.paths = new GroundPath(this.probe, this.options.path);
    this.position.copyFrom(feet);
    this.settle(64);
  }

  /** A walker on the loaded map's collision, or null when there is none. */
  static onLoadedMap(feet: Vector3, options: Partial<GroundWalkerOptions> = {}): GroundWalker | null {
    const backend = getCollisionManager().getSweepBackend();
    return backend ? new GroundWalker(backend, feet, options) : null;
  }

  /** Walk to a point by a path. Returns whether there is anywhere to go. */
  goTo(point: Vector3): boolean {
    this.steerAt = null;
    const result = this.paths.find(this.position, point);
    this.path = result?.points ?? [];
    this.mode = this.path.length ? "path" : "idle";
    this.stuck = 0;
    return this.path.length > 0;
  }

  /** Walk straight at `point` until `stop` (call each frame with where the cursor is). */
  steer(point: Vector3): void {
    this.path = [];
    this.mode = "steer";
    this.steerAt ??= new Vector3();
    this.steerAt.copyFrom(point);
  }

  stop(): void {
    this.mode = "idle";
    this.path = [];
    this.steerAt = null;
  }

  /**
   * Move the feet by `move` (along the ground) as a push from outside, a
   * shove or a knock: the same step and slide against walls as walking, so
   * nothing pushes the walker into a building or off the ground. Leaves the
   * walk's goal as it was.
   */
  shove(move: Vector3): void {
    if (move.x * move.x + move.z * move.z < 1e-6) return;
    const lift = this.probe.originHeight;
    this.origin.set(this.position.x, this.position.y + lift, this.position.z);
    const end = this.walk(new Vector3(move.x, 0, move.z));
    this.position.set(end.x, end.y - lift, end.z);
  }

  /** Whether a hop is under way. */
  get hopping(): boolean {
    return this.hop !== null;
  }

  /** How far through the hop, 0..1 (0 when not hopping). */
  get hopShare(): number {
    return this.hop ? Math.min(1, this.hop.time / this.hop.seconds) : 0;
  }

  /**
   * Hop along `direction` (XZ): onto the nearest ground ahead that is up to
   * `up` higher than the feet (a ledge, a kerb too tall to step) or no
   * deeper than the walker's drop, with room for the body over the way;
   * where there is none, straight up and down on the spot. Returns whether
   * it hopped (not while falling or already hopping).
   */
  jump(direction: Vector3, options: Partial<HopOptions> = {}): boolean {
    if (this.hop || this.fall > 0) return false;
    const o = { ...DEFAULT_HOP, ...options };
    const length = Math.hypot(direction.x, direction.z);
    const feet = this.position.y;
    let to: Vector3 | null = null;
    if (length > 1e-4) {
      const dx = direction.x / length;
      const dz = direction.z / length;
      // The highest a body may rise to: what is overhead caps it
      const lift = this.probe.originHeight;
      this.origin.set(this.position.x, feet + lift, this.position.z);
      this.down.set(this.position.x, feet + lift + o.up + 8, this.position.z);
      const rise = this.backend.trace(this.origin, this.down, this.trace);
      const top = rise.startSolid ? 0 : rise.endPos.y - this.origin.y;
      for (let d = 16; d <= o.reach && top > STEPSIZE; d += 8) {
        const x = this.position.x + dx * d;
        const z = this.position.z + dz * d;
        // Ground below the highest the hop reaches, then room across at that height
        const ground = this.probe.ground(x, z, feet + Math.min(o.up, top - 8) - STEPSIZE - 2);
        if (ground === null || ground > feet + o.up || ground < feet - this.options.body.drop) continue;
        const over = Math.max(ground, feet) + lift + Math.min(8, top - (ground - feet));
        this.origin.set(this.position.x, over, this.position.z);
        this.down.set(x, over, z);
        const across = this.backend.trace(this.origin, this.down, this.trace);
        if (across.startSolid || across.fraction < 1) break;
        // A hop is for getting up or over: plain ground within a step ahead is a walk, keep looking past it
        if (Math.abs(ground - feet) <= STEPSIZE && d < o.reach) {
          to ??= new Vector3(x, ground, z);
          continue;
        }
        to = new Vector3(x, ground, z);
        break;
      }
      if (to) this.heading.set(dx, 0, dz);
    }
    to ??= this.position.clone();
    this.stop();
    this.hop = { from: this.position.clone(), to, arc: 18, seconds: o.seconds, time: 0 };
    return true;
  }

  private updateHop(dt: number): void {
    const hop = this.hop as Hop;
    hop.time += dt;
    const t = Math.min(1, hop.time / hop.seconds);
    // Up onto a ledge: at its height by mid-air; down: along the way. A small arc over both
    const rise = hop.to.y > hop.from.y ? Math.min(1, t * 2) : t;
    const y = hop.from.y + (hop.to.y - hop.from.y) * rise + hop.arc * Math.sin(t * Math.PI);
    this.position.set(hop.from.x + (hop.to.x - hop.from.x) * t, y, hop.from.z + (hop.to.z - hop.from.z) * t);
    this.moving = false;
    if (t >= 1) {
      this.position.copyFrom(hop.to);
      this.hop = null;
      this.fall = 0;
      this.settle(STEPSIZE);
    }
  }

  /** Put the walker at a feet point at once. */
  place(feet: Vector3): void {
    this.hop = null;
    this.position.copyFrom(feet);
    this.stop();
    this.settle(64);
  }

  update(dt: number): void {
    const step = Math.min(0.1, dt);
    if (this.hop) {
      this.updateHop(step);
      return;
    }
    const goal = this.nextGoal();
    this.moving = false;
    if (goal) {
      const dx = goal.x - this.position.x;
      const dz = goal.z - this.position.z;
      const distance = Math.hypot(dx, dz);
      const travel = Math.min(distance, this.options.speed * step);
      if (travel > 0.01) {
        this.move.set((dx / distance) * travel, 0, (dz / distance) * travel);
        const lift = this.probe.originHeight;
        this.origin.set(this.position.x, this.position.y + lift, this.position.z);
        const end = this.walk(this.move);
        const moved = Math.hypot(end.x - this.origin.x, end.z - this.origin.z);
        this.position.set(end.x, end.y - lift, end.z);
        this.heading.set(dx / distance, 0, dz / distance);
        if (moved > 0.05) {
          this.moving = true;
          this.stride += moved;
        }
        // Blocked for a while (pushed against a wall the path did not know): give up
        if (moved < travel * 0.2) this.stuck += step;
        else this.stuck = 0;
        if (this.stuck > 0.6 && this.mode === "path") this.stop();
      }
    }
    this.settle(STEPSIZE, step);
  }

  /**
   * The step-slide move from `this.origin`, kept on the ground: a move that
   * would leave standing ground (the edge of the map, a drop deeper than
   * `body.drop`) is tried along each axis alone, so the body slides along
   * the edge, and otherwise not made.
   */
  private walk(move: Vector3): Vector3 {
    const feet = this.position.y;
    const lift = this.probe.originHeight;
    const tries = [move, new Vector3(move.x, 0, 0), new Vector3(0, 0, move.z)];
    for (const attempt of tries) {
      if (attempt.lengthSquared() < 1e-6) continue;
      const result = this.backend.stepSlideMove(this.origin, attempt, this.trace);
      const end = result.endPos;
      if (this.probe.ground(end.x, end.z, Math.max(feet, end.y - lift)) !== null) return end.clone();
    }
    return this.origin.clone();
  }

  private get trace() {
    return { radius: this.options.body.radius, height: this.options.body.height };
  }

  /** Where to head now, advancing along the path; null when there is nowhere to go. */
  private nextGoal(): GroundPoint | null {
    if (this.mode === "steer" && this.steerAt) {
      const d = Math.hypot(this.steerAt.x - this.position.x, this.steerAt.z - this.position.z);
      return d > this.options.reach ? this.steerAt : null;
    }
    if (this.mode !== "path") return null;
    while (this.path.length) {
      const next = this.path[0];
      const d = Math.hypot(next.x - this.position.x, next.z - this.position.z);
      if (d > this.options.reach) return next;
      this.path.shift();
    }
    this.mode = "idle";
    return null;
  }

  /** Stand on the ground below, within `reach`; otherwise fall. */
  private settle(reach: number, dt = 0): void {
    const lift = this.probe.originHeight;
    this.origin.set(this.position.x, this.position.y + lift + 1, this.position.z);
    const drop = Math.max(reach, this.fall * dt) + 1;
    this.down.set(this.origin.x, this.origin.y - drop, this.origin.z);
    const hit = this.backend.trace(this.origin, this.down, this.trace);
    if (hit.startSolid) return;
    if (hit.fraction < 1) {
      this.position.y = hit.endPos.y - lift;
      this.fall = 0;
      this.safe.copyFrom(this.position);
      this.hasSafe = true;
    } else if (dt > 0) {
      this.fall = Math.min(2000, this.fall + GRAVITY * dt);
      this.position.y -= this.fall * dt;
      // Never through the world: a fall deeper than a storey goes back to the last ground stood on
      if (this.hasSafe && this.position.y < this.safe.y - FALL_LIMIT) {
        this.onFall?.(this.position.clone(), this.safe.clone());
        this.position.copyFrom(this.safe);
        this.fall = 0;
        this.stop();
      }
    }
  }
}
