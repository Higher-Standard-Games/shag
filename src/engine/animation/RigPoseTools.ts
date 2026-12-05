/**
 * Edits on a sampled `RigPose`, for re-using clips made for another body
 * language. Mixamo rifle clips (a soldier's walk) become a civilian's walk
 * with `relaxUpperBody`: the chest turned back to face the way the legs walk,
 * the head level, and the arms hanging and swinging against the legs.
 */

import { multiply, type Quat, type RigClip, type RigPose, rotate, type Vec3 } from "./RigClip";

export interface RelaxOptions {
  /** How far the arms swing, as a share of the thighs' swing (0 = hang still). */
  swing?: number;
  /** Extra forward bend at the elbows, radians. */
  elbow?: number;
  /** How far out from the body the arms hang, radians. */
  spread?: number;
  /**
   * Stand up out of a crouched clip: the hips rise by this share of the way
   * back to their rest height (as far as the legs reach), the feet stay put
   * and the knees bend less (0 = keep the clip's crouch).
   */
  straighten?: number;
}

/** Joint indices `relaxUpperBody` needs, looked up once per clip. */
interface RelaxJoints {
  hips: number;
  spine: number;
  chest: number;
  head: number;
  headTop: number;
  upperBody: number[];
  legs: [number, number, number][];
  /** The hips' height in the rest pose. */
  restHips: number;
  arms: { side: number; arm: number; fore: number; hand: number; upLeg: number; knee: number; tree: number[] }[];
}

const cache = new WeakMap<RigClip, RelaxJoints | null>();

function joints(clip: RigClip): RelaxJoints | null {
  if (cache.has(clip)) return cache.get(clip) ?? null;
  const j = (name: string) => clip.joint(name);
  const need = ["Hips", "Spine", "Spine2", "Head", "LeftArm", "RightArm", "LeftUpLeg", "RightUpLeg"];
  let found: RelaxJoints | null = null;
  if (need.every((name) => j(name) >= 0)) {
    found = {
      hips: j("Hips"),
      spine: j("Spine"),
      chest: j("Spine2"),
      head: j("Head"),
      headTop: j("HeadTop_End"),
      upperBody: clip.subtree(j("Spine")),
      legs: [
        [j("LeftUpLeg"), j("LeftLeg"), j("LeftFoot")],
        [j("RightUpLeg"), j("RightLeg"), j("RightFoot")],
      ],
      restHips: clip.rest().positions[j("Hips") * 3 + 1],
      arms: (["Left", "Right"] as const).map((side) => ({
        side: side === "Left" ? 1 : -1,
        arm: j(`${side}Arm`),
        fore: j(`${side}ForeArm`),
        hand: j(`${side}Hand`),
        upLeg: j(`${side}UpLeg`),
        knee: j(`${side}Leg`),
        tree: clip.subtree(j(`${side}Hand`)),
      })),
    };
  }
  cache.set(clip, found);
  return found;
}

/** Turn a rifle stance into a relaxed walk or stand (in place, on `pose`). */
export function relaxUpperBody(clip: RigClip, pose: RigPose, options: RelaxOptions = {}): void {
  const J = joints(clip);
  if (!J) return;
  const P = pose.positions;
  const R = pose.rotations;
  const at = (i: number): Vec3 => [P[i * 3], P[i * 3 + 1], P[i * 3 + 2]];
  const put = (i: number, v: Vec3) => P.set(v, i * 3);
  const rot = (i: number) => R.subarray(i * 4, i * 4 + 4);

  // 1. Untwist: the chest and the pelvis face +Z (the way the legs walk)
  const chestFwd = rotate(rot(J.chest), [0, 0, 1], [0, 0, 0]);
  const chestYaw = Math.atan2(chestFwd[0], chestFwd[2]);
  turnAbout(P, R, J.upperBody, at(J.spine), -chestYaw);
  const hipsFwd = rotate(rot(J.hips), [0, 0, 1], [0, 0, 0]);
  const hipsYaw = Math.atan2(hipsFwd[0], hipsFwd[2]);
  turnAbout(P, R, [J.hips, J.legs[0][0], J.legs[1][0]], at(J.hips), -hipsYaw);

  // 2. Stand taller: raise everything above the knees, re-bend the knees to keep the feet
  const straighten = options.straighten ?? 0.6;
  if (straighten > 0) {
    let rise = (J.restHips - P[J.hips * 3 + 1]) * straighten;
    const reach: { a: number; b: number }[] = [];
    for (const [hip, knee, foot] of J.legs) {
      const a = dist(at(hip), at(knee));
      const b = dist(at(knee), at(foot));
      reach.push({ a, b });
      // The highest the hip may go with the foot where it is
      const h = at(hip);
      const f = at(foot);
      const flat = Math.hypot(h[0] - f[0], h[2] - f[2]);
      const max = Math.sqrt(Math.max(0, (a + b) * 0.995 * ((a + b) * 0.995) - flat * flat)) - (h[1] - f[1]);
      rise = Math.min(rise, max);
    }
    if (rise > 0) {
      for (const i of [J.hips, ...J.upperBody, J.legs[0][0], J.legs[1][0]]) P[i * 3 + 1] += rise;
      J.legs.forEach(([hip, knee, foot], n) => {
        const { a, b } = reach[n];
        const h = at(hip);
        const f = at(foot);
        const k = at(knee);
        const axis: Vec3 = [f[0] - h[0], f[1] - h[1], f[2] - h[2]];
        const d = Math.max(1e-4, Math.hypot(axis[0], axis[1], axis[2]));
        const dir: Vec3 = [axis[0] / d, axis[1] / d, axis[2] / d];
        const x = (a * a - b * b + d * d) / (2 * d);
        const y = Math.sqrt(Math.max(0, a * a - x * x));
        // Bend the way the knee already pointed
        const kh: Vec3 = [k[0] - h[0], k[1] - h[1] + rise, k[2] - h[2]];
        const along = kh[0] * dir[0] + kh[1] * dir[1] + kh[2] * dir[2];
        const bend = norm([kh[0] - dir[0] * along, kh[1] - dir[1] * along, kh[2] - dir[2] * along + 1e-4]);
        put(knee, [h[0] + dir[0] * x + bend[0] * y, h[1] + dir[1] * x + bend[1] * y, h[2] + dir[2] * x + bend[2] * y]);
      });
    }
  }

  // 3. Head level, facing ahead, on top of the neck
  if (J.headTop >= 0) {
    const h = at(J.head);
    const top = at(J.headTop);
    const length = Math.hypot(top[0] - h[0], top[1] - h[1], top[2] - h[2]);
    put(J.headTop, [h[0], h[1] + length, h[2]]);
  }
  R.set([0, 0, 0, 1], J.head * 4);

  // 4. Arms hang, and swing against the thigh on the same side
  const swing = options.swing ?? 0.9;
  const elbow = options.elbow ?? 0.3;
  const spread = options.spread ?? 0.12;
  for (const arm of J.arms) {
    if (arm.arm < 0 || arm.fore < 0 || arm.hand < 0) continue;
    const shoulder = at(arm.arm);
    const upperLength = dist(shoulder, at(arm.fore));
    const foreLength = dist(at(arm.fore), at(arm.hand));
    const hip = at(arm.upLeg);
    const knee = at(arm.knee);
    const thigh = Math.atan2(knee[2] - hip[2], hip[1] - knee[1]);
    const s = -thigh * swing;
    const upper = norm([arm.side * Math.sin(spread), -Math.cos(s), Math.sin(s)]);
    const f = s + elbow + Math.max(0, s) * 0.5;
    const fore = norm([arm.side * Math.sin(spread) * 0.5, -Math.cos(f), Math.sin(f)]);
    const e: Vec3 = [
      shoulder[0] + upper[0] * upperLength,
      shoulder[1] + upper[1] * upperLength,
      shoulder[2] + upper[2] * upperLength,
    ];
    const h: Vec3 = [e[0] + fore[0] * foreLength, e[1] + fore[1] * foreLength, e[2] + fore[2] * foreLength];
    put(arm.fore, e);
    // The hand and its fingers move with the wrist, turned to the forearm
    const oldHand = at(arm.hand);
    const turn = between(rotate(rot(arm.hand), [0, 1, 0], [0, 0, 0]) as Vec3, fore);
    for (const i of arm.tree) {
      const p = at(i);
      const local = rotate(turn, [p[0] - oldHand[0], p[1] - oldHand[1], p[2] - oldHand[2]], [0, 0, 0]);
      put(i, [h[0] + local[0], h[1] + local[1], h[2] + local[2]]);
      R.set(multiply(turn, rot(i)), i * 4);
    }
    R.set(between([0, 1, 0], upper), arm.arm * 4);
    R.set(between([0, 1, 0], fore), arm.fore * 4);
  }
}

/** Turn joints about the vertical axis through `centre` by `angle`. */
function turnAbout(P: Float32Array, R: Float32Array, list: number[], centre: Vec3, angle: number): void {
  const q: Quat = [0, Math.sin(angle / 2), 0, Math.cos(angle / 2)];
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  for (const i of list) {
    const x = P[i * 3] - centre[0];
    const z = P[i * 3 + 2] - centre[2];
    P[i * 3] = centre[0] + x * c + z * s;
    P[i * 3 + 2] = centre[2] - x * s + z * c;
    R.set(multiply(q, R.subarray(i * 4, i * 4 + 4)), i * 4);
  }
}

/** The shortest rotation taking unit vector a to unit vector b. */
function between(a: Vec3, b: Vec3): Quat {
  const d = a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  if (d < -0.9999) return [1, 0, 0, 0];
  const c: Vec3 = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const q: Quat = [c[0], c[1], c[2], 1 + d];
  const l = Math.hypot(q[0], q[1], q[2], q[3]);
  return [q[0] / l, q[1] / l, q[2] / l, q[3] / l];
}

function dist(a: Vec3, b: Vec3): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

function norm(v: Vec3): Vec3 {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}

/**
 * Bend a joint: turn it and everything below it by `angle` radians about
 * `axis` (unit, clip space) through the joint, on a sampled pose. Positive
 * angles about +X lean a forward-facing (+Z) chest forward. For quick moves
 * laid over a clip: a recoil, a flinch.
 */
export function bendJoint(clip: RigClip, pose: RigPose, joint: number, axis: Vec3, angle: number): void {
  if (joint < 0 || angle === 0) return;
  const P = pose.positions;
  const R = pose.rotations;
  const half = angle / 2;
  const s = Math.sin(half);
  const q: Quat = [axis[0] * s, axis[1] * s, axis[2] * s, Math.cos(half)];
  const cx = P[joint * 3];
  const cy = P[joint * 3 + 1];
  const cz = P[joint * 3 + 2];
  const v: Vec3 = [0, 0, 0];
  const out: Vec3 = [0, 0, 0];
  for (const i of clip.subtree(joint)) {
    v[0] = P[i * 3] - cx;
    v[1] = P[i * 3 + 1] - cy;
    v[2] = P[i * 3 + 2] - cz;
    rotate(q, v, out);
    P[i * 3] = cx + out[0];
    P[i * 3 + 1] = cy + out[1];
    P[i * 3 + 2] = cz + out[2];
    R.set(multiply(q, R.subarray(i * 4, i * 4 + 4)), i * 4);
  }
}

/** How a seated pose is made from a standing one (`seatPose`). */
export interface SeatOptions {
  /** Forward lean of the upper body, radians (0 sits upright). */
  lean?: number;
  /** Forearms brought forward from the elbows, radians (hands on the lap or a table). */
  forearms?: number;
  /** How far the knees open from straight forward, radians (a lounging sprawl). */
  spread?: number;
}

/**
 * Sit a standing pose down on a seat at about knee height: the thighs swing
 * forward to level, the shins hang straight down from the knees, and the
 * whole body drops by the thighs' length so the feet stay on the floor. The
 * figure faces +Z with Y up (Mixamo's frame). Joints the clip lacks are
 * skipped, so a pose that cannot sit is left standing.
 */
export function seatPose(clip: RigClip, pose: RigPose, options: SeatOptions = {}): void {
  const j = (name: string) => clip.joint(name);
  const legs = [
    [j("LeftUpLeg"), j("LeftLeg")],
    [j("RightUpLeg"), j("RightLeg")],
  ];
  const hips = j("Hips");
  if (hips < 0 || legs.some(([a, b]) => a < 0 || b < 0)) return;
  const P = pose.positions;
  const at = (i: number): Vec3 => [P[i * 3], P[i * 3 + 1], P[i * 3 + 2]];
  const thigh = dist(at(legs[0][0]), at(legs[0][1]));
  const spread = options.spread ?? 0.12;
  for (const [k, [upLeg, leg]] of legs.entries()) {
    bendJoint(clip, pose, upLeg, [1, 0, 0], -Math.PI / 2);
    bendJoint(clip, pose, leg, [1, 0, 0], Math.PI / 2);
    if (spread) bendJoint(clip, pose, upLeg, [0, 1, 0], (k === 0 ? 1 : -1) * spread);
  }
  bendJoint(clip, pose, j("Spine"), [1, 0, 0], options.lean ?? 0.12);
  const forearms = options.forearms ?? 0.9;
  for (const name of ["LeftForeArm", "RightForeArm"]) bendJoint(clip, pose, j(name), [1, 0, 0], -forearms);
  for (let i = 0; i < P.length; i += 3) P[i + 1] -= thigh;
}
