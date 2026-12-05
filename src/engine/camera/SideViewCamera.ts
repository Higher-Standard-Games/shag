/**
 * A side-view camera for cutaway interiors and side-scrolling arenas: it
 * drives an ArcRotateCamera to look straight along the depth axis (Babylon
 * +Z, Quake +Y), tilted down a little so floors show, and follows a point
 * (the player) smoothly. The view is kept inside the arena's bounds where it
 * can be, and the wheel zooms between two distances. A "peek" eases the
 * camera back while it is held (off unless `peekScale` is above 1).
 *
 * It takes the camera over without replacing it, so passes bound to that
 * camera (post-processing, depth) keep working. Nothing happens until
 * `update` is called each frame; `release` hands the camera back as it was.
 */

import type { ArcRotateCamera } from "@babylonjs/core/Cameras/arcRotateCamera";
import { Plane } from "@babylonjs/core/Maths/math.plane";
import { Matrix, Vector3 } from "@babylonjs/core/Maths/math.vector";

export interface SideViewOptions {
  /** Downward tilt, radians (0 is level). */
  pitch: number;
  /** Nearest and farthest distance from the followed point. */
  near: number;
  far: number;
  /** How quickly the view catches up with the point, per second. */
  follow: number;
  /**
   * Distances are measured with this vertical field of view (radians): with
   * another lens the camera moves so the framing stays the same. Null takes
   * distances as they are.
   */
  lens: number | null;
  /** Distance multiplier while peeking (1.25 = a quarter farther; 1 = no peek). */
  peekScale: number;
  /** Seconds to ease into or out of a peek. */
  peekSeconds: number;
}

const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);

export class SideViewCamera {
  readonly options: SideViewOptions;
  /** Distance from the followed point. */
  distance: number;
  /** Whether the peek is held. */
  peeking = false;
  /** 0 not peeking .. 1 fully out. */
  private peekAmount = 0;
  /** The camera's distance without the peek, easing towards `distance`. */
  private base = 0;
  private readonly goal = new Vector3();
  private readonly min = new Vector3(-Infinity, -Infinity, 0);
  private readonly max = new Vector3(Infinity, Infinity, 0);
  private saved: {
    alpha: number;
    beta: number;
    radius: number;
    lower: number | null;
    upper: number | null;
    near: number | null;
    far: number | null;
  } | null = null;

  constructor(
    private readonly camera: ArcRotateCamera,
    options: Partial<SideViewOptions> = {},
  ) {
    this.options = {
      pitch: 0.12,
      near: 260,
      far: 1200,
      follow: 5,
      lens: null,
      peekScale: 1,
      peekSeconds: 0.25,
      ...options,
    };
    this.distance = (this.options.near + this.options.far) / 2;
  }

  /** Take the camera over: look along the depth axis at `point`, at once. */
  start(point: Vector3): void {
    const c = this.camera;
    this.saved = {
      alpha: c.alpha,
      beta: c.beta,
      radius: c.radius,
      lower: c.lowerBetaLimit,
      upper: c.upperBetaLimit,
      near: c.lowerRadiusLimit,
      far: c.upperRadiusLimit,
    };
    c.lowerBetaLimit = null;
    c.upperBetaLimit = null;
    c.lowerRadiusLimit = null;
    c.upperRadiusLimit = null;
    this.peekAmount = this.peeking ? 1 : 0;
    this.base = this.radius();
    c.radius = this.base * this.peekFactor();
    this.goal.copyFrom(point);
    c.setTarget(point.clone());
    this.apply();
  }

  /** Give the camera back as it was before `start`. */
  release(): void {
    const c = this.camera;
    if (!this.saved) return;
    c.lowerBetaLimit = this.saved.lower;
    c.upperBetaLimit = this.saved.upper;
    c.lowerRadiusLimit = this.saved.near;
    c.upperRadiusLimit = this.saved.far;
    c.alpha = this.saved.alpha;
    c.beta = this.saved.beta;
    c.radius = this.saved.radius;
    this.saved = null;
  }

  /** The area the view should stay over (Babylon x and y; z is ignored). */
  setBounds(min: Vector3, max: Vector3): void {
    this.min.set(Math.min(min.x, max.x), Math.min(min.y, max.y), 0);
    this.max.set(Math.max(min.x, max.x), Math.max(min.y, max.y), 0);
  }

  follow(point: Vector3): void {
    this.goal.copyFrom(point);
  }

  /** Zoom by wheel steps (positive is out). */
  zoom(steps: number): void {
    const { near, far } = this.options;
    this.distance = Math.max(near, Math.min(far, this.distance * 1.1 ** steps));
  }

  update(dt: number): void {
    const c = this.camera;
    const k = 1 - Math.exp(-this.options.follow * Math.min(0.1, dt));
    const goal = this.peeking ? 1 : 0;
    const rate = Math.min(0.1, dt) / Math.max(0.01, this.options.peekSeconds);
    this.peekAmount =
      goal > this.peekAmount ? Math.min(1, this.peekAmount + rate) : Math.max(0, this.peekAmount - rate);
    this.base += (this.radius() - this.base) * k;
    const radius = this.base * this.peekFactor();
    const target = c.target.clone();
    target.x += (this.goal.x - target.x) * k;
    target.y += (this.goal.y - target.y) * k;
    target.z = this.goal.z;
    // Keep the view inside the bounds where it is wide enough to
    const engine = c.getScene().getEngine();
    const aspect = engine.getRenderWidth() / Math.max(1, engine.getRenderHeight());
    const halfH = radius * Math.tan(c.fov / 2);
    const halfW = halfH * aspect;
    const clamp = (v: number, lo: number, hi: number, half: number) =>
      hi - lo <= half * 2 ? (lo + hi) / 2 : Math.max(lo + half, Math.min(hi - half, v));
    if (Number.isFinite(this.min.x)) target.x = clamp(target.x, this.min.x, this.max.x, halfW);
    if (Number.isFinite(this.min.y)) target.y = clamp(target.y, this.min.y, this.max.y, halfH);
    c.target.copyFrom(target);
    c.radius = radius;
    this.apply();
  }

  private peekFactor(): number {
    return 1 + (Math.max(1, this.options.peekScale) - 1) * easeInOut(this.peekAmount);
  }

  /** The camera's distance for `distance` with the lens it has now. */
  private radius(): number {
    const lens = this.options.lens;
    if (!lens) return this.distance;
    return (this.distance * Math.tan(lens / 2)) / Math.max(1e-3, Math.tan(this.camera.fov / 2));
  }

  /** Where a screen point (CSS pixels on the canvas) meets the plane at Babylon depth `z`, or null. */
  pick(x: number, y: number, z: number): Vector3 | null {
    const c = this.camera;
    const scene = c.getScene();
    const engine = scene.getEngine();
    const canvas = engine.getRenderingCanvas();
    const scale = canvas ? engine.getRenderWidth() / Math.max(1, canvas.clientWidth) : 1;
    const ray = scene.createPickingRay(x * scale, y * scale, Matrix.Identity(), c);
    const distance = ray.intersectsPlane(Plane.FromPositionAndNormal(new Vector3(0, 0, z), new Vector3(0, 0, -1)));
    return distance === null ? null : ray.origin.add(ray.direction.scale(distance));
  }

  private apply(): void {
    const c = this.camera;
    // Babylon's ArcRotate: alpha -PI/2 puts the camera on -Z looking +Z
    c.alpha = -Math.PI / 2;
    c.beta = Math.PI / 2 - this.options.pitch;
  }
}
