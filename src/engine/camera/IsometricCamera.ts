/**
 * A locked isometric camera rig over a Babylon ArcRotateCamera: a fixed
 * pitch and distance, the yaw at one of four corners (45 degrees off the
 * map's axes, the classic isometric view), turned a quarter at a time with a
 * short eased spin or swung by hand and let go to settle on a corner, a "peek" that eases the camera back and up while it is
 * held, and a soft follow of a target point (the player's feet).
 *
 * The rig takes the camera over while it is active (`take`) and gives it
 * back as it found it (`release`), so a free orbit camera can share it.
 * Off by default: nothing happens until `take`.
 */

import type { ArcRotateCamera } from "@babylonjs/core/Cameras/arcRotateCamera";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";

export interface IsometricCameraSettings {
  /** Distance from the target (world units). */
  distance: number;
  /** Angle down from straight overhead, radians (ArcRotateCamera beta). 0.955 is true isometric (35.3 degrees above the ground). */
  pitch: number;
  /** Yaw of corner 0 (ArcRotateCamera alpha), radians. Each corner is a quarter turn on. */
  yaw: number;
  /** Seconds a quarter turn takes. */
  turnSeconds: number;
  /** Distance multiplier while peeking (1.25 = a quarter farther). */
  peekScale: number;
  /** Seconds to ease into or out of a peek. */
  peekSeconds: number;
  /** How fast the view catches up with the target (1/s; higher is tighter). */
  followRate: number;
  /** Height above the target's feet the camera looks at (world units). */
  lookHeight: number;
  /**
   * How fast the view's height catches up with the target's (1/s), so a
   * walk up a slope or a terrace lifts the camera smoothly and a kerb does
   * not jolt it. Null follows height at `followRate`, like the ground.
   */
  heightRate: number | null;
}

const DEFAULTS: IsometricCameraSettings = {
  distance: 1100,
  pitch: 0.955,
  yaw: (-3 * Math.PI) / 4,
  turnSeconds: 0.32,
  peekScale: 1.25,
  peekSeconds: 0.25,
  followRate: 10,
  lookHeight: 24,
  heightRate: null,
};

const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);

interface Saved {
  alpha: number;
  beta: number;
  radius: number;
  target: Vector3;
  limits: [number | null, number | null, number | null, number | null];
}

export class IsometricCamera {
  readonly settings: IsometricCameraSettings;
  /** Which corner the view is at (0..3); fractional while turning. */
  private corner = 0;
  private turnFrom = 0;
  private turnTo = 0;
  private turnTime = 1;
  /** A hand swing under way (a drag), in corners off the corner the view is at. */
  private swingOffset = 0;
  private swingingNow = false;
  /** 0 not peeking .. 1 fully out. */
  private peekAmount = 0;
  /** Whether the peek is held. */
  peeking = false;
  private saved: Saved | null = null;
  private readonly focus = new Vector3();
  private hasFocus = false;

  constructor(
    readonly camera: ArcRotateCamera,
    settings: Partial<IsometricCameraSettings> = {},
  ) {
    this.settings = { ...DEFAULTS, ...settings };
  }

  get active(): boolean {
    return this.saved !== null;
  }

  /** The corner the view is at or turning to (0..3). */
  get facing(): number {
    return ((Math.round(this.turnTo) % 4) + 4) % 4;
  }

  /** Whether a turn is under way. */
  get turning(): boolean {
    return this.turnTime < 1;
  }

  /** Take the camera over, looking at `target` (feet). */
  take(target: Vector3): void {
    const c = this.camera;
    if (!this.saved) {
      this.saved = {
        alpha: c.alpha,
        beta: c.beta,
        radius: c.radius,
        target: c.target.clone(),
        limits: [c.lowerBetaLimit, c.upperBetaLimit, c.lowerRadiusLimit, c.upperRadiusLimit],
      };
    }
    // The rig sets the angles itself; the camera's own limits would clamp them
    c.lowerBetaLimit = null;
    c.upperBetaLimit = null;
    c.lowerRadiusLimit = null;
    c.upperRadiusLimit = null;
    c.inertialAlphaOffset = 0;
    c.inertialBetaOffset = 0;
    c.inertialRadiusOffset = 0;
    c.inertialPanningX = 0;
    c.inertialPanningY = 0;
    this.focus.copyFrom(target);
    this.hasFocus = true;
    this.turnTime = 1;
    this.peekAmount = this.peeking ? 1 : 0;
    this.apply();
  }

  /** Give the camera back as it was before `take`. */
  release(): void {
    const s = this.saved;
    if (!s) return;
    const c = this.camera;
    [c.lowerBetaLimit, c.upperBetaLimit, c.lowerRadiusLimit, c.upperRadiusLimit] = s.limits;
    c.alpha = s.alpha;
    c.beta = s.beta;
    c.radius = s.radius;
    c.target.copyFrom(s.target);
    this.saved = null;
    this.hasFocus = false;
  }

  /** Turn a quarter: +1 one way, -1 the other. Turns queue up while one is under way. */
  turn(direction: 1 | -1): void {
    if (this.swingingNow) return;
    this.turnFrom = this.corner;
    this.turnTo += direction;
    this.turnTime = 0;
  }

  /**
   * Swing the view by hand (a drag): `corners` more of a quarter turn
   * (1 = a whole quarter). The view follows at once; `endSwing` settles it.
   */
  swing(corners: number): void {
    if (!this.swingingNow) {
      // A drag takes over from a turn under way, from where it has got to
      this.swingOffset = this.corner - this.turnTo;
      this.turnFrom = this.turnTo;
      this.turnTime = 1;
      this.swingingNow = true;
    }
    this.swingOffset = Math.max(-1.6, Math.min(1.6, this.swingOffset + corners));
    this.corner = this.turnTo + this.swingOffset;
  }

  /**
   * Let go of a swing: past `threshold` of a quarter it spins on to the next
   * corner that way (or the nearest one, swung farther), else back.
   */
  endSwing(threshold = 0.12): void {
    if (!this.swingingNow) return;
    const offset = this.swingOffset;
    this.swingingNow = false;
    this.swingOffset = 0;
    const steps = Math.abs(offset) < threshold ? 0 : Math.sign(offset) * Math.max(1, Math.round(Math.abs(offset)));
    this.turnFrom = this.turnTo + offset;
    this.turnTo += steps;
    this.turnTime = 0;
  }

  /** Whether a hand swing is under way. */
  get swinging(): boolean {
    return this.swingingNow;
  }

  /** Each frame: ease the turn and the peek, follow `target` (feet). */
  update(dt: number, target: Vector3 | null): void {
    if (!this.saved) return;
    const s = this.settings;
    if (this.swingingNow) {
      this.corner = this.turnTo + this.swingOffset;
    } else if (this.turnTime < 1) {
      this.turnTime = Math.min(1, this.turnTime + dt / Math.max(0.01, s.turnSeconds));
      this.corner = this.turnFrom + (this.turnTo - this.turnFrom) * easeInOut(this.turnTime);
    } else {
      // Keep the numbers small after many turns
      const wrap = Math.floor(this.turnTo / 4) * 4;
      this.turnTo -= wrap;
      this.turnFrom = this.turnTo;
      this.corner = this.turnTo;
    }
    const goal = this.peeking ? 1 : 0;
    const rate = dt / Math.max(0.01, s.peekSeconds);
    this.peekAmount =
      goal > this.peekAmount ? Math.min(1, this.peekAmount + rate) : Math.max(0, this.peekAmount - rate);
    if (target) {
      if (!this.hasFocus) this.focus.copyFrom(target);
      const k = 1 - Math.exp(-s.followRate * dt);
      this.focus.x += (target.x - this.focus.x) * k;
      const ky = s.heightRate === null ? k : 1 - Math.exp(-s.heightRate * dt);
      this.focus.y += (target.y - this.focus.y) * ky;
      this.focus.z += (target.z - this.focus.z) * k;
      this.hasFocus = true;
    }
    this.apply();
  }

  /** Snap the view onto `target` at once (a teleport, a map start). */
  snap(target: Vector3): void {
    this.focus.copyFrom(target);
    this.hasFocus = true;
    this.apply();
  }

  /** The distance now, with the peek eased in. */
  get distance(): number {
    const s = this.settings;
    return s.distance * (1 + (s.peekScale - 1) * easeInOut(this.peekAmount));
  }

  private apply(): void {
    const c = this.camera;
    const s = this.settings;
    c.alpha = s.yaw + (this.corner * Math.PI) / 2;
    c.beta = s.pitch;
    c.radius = this.distance;
    c.target.set(this.focus.x, this.focus.y + s.lookHeight, this.focus.z);
  }
}
