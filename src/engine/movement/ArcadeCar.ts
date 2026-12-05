/**
 * An arcade car on the ground plane: throttle, brake and steering in, a
 * speed and a heading out. Pure numbers (Babylon axes, heading in radians
 * clockwise from +z, so forward is (sin h, cos h)); the game moves the body
 * by `move` through its own collision and calls `hit` when it ran into
 * something. Turning needs speed, reverse steers the other way, and the
 * handbrake swings the tail round.
 *
 * Off until a game makes one.
 */

export interface ArcadeCarSpec {
  /** Top speed forward and backward (units a second). */
  maxSpeed: number;
  maxReverse: number;
  /** Speeding up on the throttle, braking on the brake (units a second squared). */
  accel: number;
  brake: number;
  /** Rolling to a stop with no pedal (units a second squared). */
  roll: number;
  /** Most heading change a second at a good speed (radians). */
  turn: number;
  /** Speed at which steering is at half its strength (units a second). */
  turnHalf: number;
}

export const DEFAULT_CAR: ArcadeCarSpec = {
  maxSpeed: 420,
  maxReverse: 140,
  accel: 240,
  brake: 700,
  roll: 120,
  turn: 2.1,
  turnHalf: 70,
};

export interface CarInput {
  /** -1 (back, or brake while going forward) to 1 (forward). */
  throttle: number;
  /** -1 (left) to 1 (right). */
  steer: number;
  handbrake?: boolean;
}

export class ArcadeCar {
  readonly spec: ArcadeCarSpec;
  heading = 0;
  speed = 0;
  /** No power: the throttle does nothing (out of fuel). */
  dead = false;

  constructor(spec: Partial<ArcadeCarSpec> = {}) {
    this.spec = { ...DEFAULT_CAR, ...spec };
  }

  /** Forward unit vector on the ground (x, z). */
  get forward(): [number, number] {
    return [Math.sin(this.heading), Math.cos(this.heading)];
  }

  /** One step: returns the move (x, z) the body should make this step. */
  step(dt: number, input: CarInput): [number, number] {
    const s = this.spec;
    const v = this.speed;
    // Out of fuel it only rolls and brakes
    const wanted = clamp(input.throttle, -1, 1);
    const throttle = this.dead ? (Math.sign(wanted) === -Math.sign(v) ? wanted : 0) : wanted;
    if (throttle > 0) {
      if (v < 0) this.speed = Math.min(0, v + s.brake * dt * throttle);
      else this.speed = Math.min(s.maxSpeed, v + s.accel * throttle * dt * (1 - (0.5 * v) / s.maxSpeed));
    } else if (throttle < 0) {
      if (v > 0) this.speed = Math.max(0, v + s.brake * dt * throttle);
      else this.speed = Math.max(-s.maxReverse, v + s.accel * 0.6 * throttle * dt);
    } else {
      const r = s.roll * dt;
      this.speed = Math.abs(v) <= r ? 0 : v - Math.sign(v) * r;
    }
    if (input.handbrake) {
      const r = s.brake * 0.6 * dt;
      this.speed = Math.abs(this.speed) <= r ? 0 : this.speed - Math.sign(this.speed) * r;
    }
    const a = Math.abs(this.speed);
    const grip = a / (a + s.turnHalf);
    const swing = input.handbrake ? 1.6 : 1;
    this.heading += clamp(input.steer, -1, 1) * s.turn * grip * swing * Math.sign(this.speed || 1) * dt;
    const [fx, fz] = this.forward;
    return [fx * this.speed * dt, fz * this.speed * dt];
  }

  /** Ran into something: bounce back a little and lose most of the speed. Returns the speed it hit at. */
  hit(bounce = 0.25): number {
    const was = this.speed;
    this.speed = -was * bounce;
    return Math.abs(was);
  }
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}
