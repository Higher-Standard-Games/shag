/**
 * A skeleton clip read straight from a glTF binary (GLB): the node
 * hierarchy and one animation, sampled into world-space joint positions and
 * rotations. No meshes, no Babylon scene: a pose is plain numbers, so the
 * same clip drives sprites in the game and pictures in command-line tools.
 *
 * Made for Mixamo clips exported without a skin (one node per bone, named
 * `mixamorig:<Bone>`), but any GLB whose animation targets nodes works.
 * Joints are found by name with or without a `prefix:`.
 *
 * Space: the clip's own (glTF: Y up, the character faces +Z, metres for
 * Mixamo). `inPlace` removes the hips' travel across the ground, so a walk
 * stays on the spot and the game moves the character.
 */

export type Vec3 = [number, number, number];
export type Quat = [number, number, number, number];

/** One sampled pose: per joint, a world position (xyz) and rotation (xyzw). */
export interface RigPose {
  readonly positions: Float32Array;
  readonly rotations: Float32Array;
}

interface Channel {
  node: number;
  path: "translation" | "rotation" | "scale";
  times: Float32Array;
  values: Float32Array;
  step: boolean;
}

export class RigClip {
  /** The animation names in a GLB, in file order. */
  static animationNames(bytes: Uint8Array): string[] {
    return ((readGlb(bytes).json.animations ?? []) as { name?: string }[]).map((a, i) => a.name ?? `animation${i}`);
  }

  /** Joint (node) names, as in the file. */
  readonly names: string[];
  readonly duration: number;
  private readonly parents: Int32Array;
  /** Nodes in an order where every parent comes before its children. */
  private readonly order: number[];
  private readonly restT: Float32Array;
  private readonly restR: Float32Array;
  private readonly restS: Float32Array;
  private readonly channels: Channel[];
  private readonly byName = new Map<string, number>();
  private readonly localT: Float32Array;
  private readonly localR: Float32Array;
  private readonly localS: Float32Array;
  private readonly worldS: Float32Array;
  private readonly hips: number;
  /** Remove the hips' horizontal travel (a walk stays on the spot). */
  inPlace = true;

  constructor(bytes: Uint8Array, animation: number | string = 0) {
    const { json, bin } = readGlb(bytes);
    const nodes = (json.nodes ?? []) as GltfNode[];
    const n = nodes.length;
    this.names = nodes.map((node, i) => node.name ?? `node${i}`);
    this.parents = new Int32Array(n).fill(-1);
    nodes.forEach((node, i) => {
      for (const child of node.children ?? []) this.parents[child] = i;
    });
    this.order = [];
    const visit = (i: number) => {
      this.order.push(i);
      for (const child of nodes[i].children ?? []) visit(child);
    };
    for (let i = 0; i < n; i++) if (this.parents[i] < 0) visit(i);
    this.restT = new Float32Array(n * 3);
    this.restR = new Float32Array(n * 4);
    this.restS = new Float32Array(n * 3).fill(1);
    nodes.forEach((node, i) => {
      this.restT.set(node.translation ?? [0, 0, 0], i * 3);
      this.restR.set(node.rotation ?? [0, 0, 0, 1], i * 4);
      this.restS.set(node.scale ?? [1, 1, 1], i * 3);
    });
    this.names.forEach((name, i) => {
      this.byName.set(name, i);
      const bare = name.includes(":") ? name.slice(name.lastIndexOf(":") + 1) : name;
      if (!this.byName.has(bare)) this.byName.set(bare, i);
    });
    const animations = (json.animations ?? []) as (GltfAnimation & { name?: string })[];
    const anim = typeof animation === "string" ? animations.find((a) => a.name === animation) : animations[animation];
    if (!anim) throw new Error(`RigClip: no animation ${animation} in the file`);
    const accessors = json.accessors as GltfAccessor[];
    const views = json.bufferViews as GltfBufferView[];
    this.channels = anim.channels
      .filter((c) => c.target.node !== undefined && c.target.path !== "weights")
      .map((c) => {
        const sampler = anim.samplers[c.sampler];
        const times = readFloats(bin, accessors[sampler.input], views);
        let values = readFloats(bin, accessors[sampler.output], views);
        const width = c.target.path === "rotation" ? 4 : 3;
        if (sampler.interpolation === "CUBICSPLINE") {
          // Keep the values, drop the tangents (in, value, out per key)
          const kept = new Float32Array(times.length * width);
          for (let k = 0; k < times.length; k++)
            kept.set(values.subarray((k * 3 + 1) * width, (k * 3 + 2) * width), k * width);
          values = kept;
        }
        return {
          node: c.target.node as number,
          path: c.target.path as Channel["path"],
          times,
          values,
          step: sampler.interpolation === "STEP",
        };
      });
    this.duration = Math.max(1e-3, ...this.channels.map((c) => c.times[c.times.length - 1] ?? 0));
    this.localT = new Float32Array(n * 3);
    this.localR = new Float32Array(n * 4);
    this.localS = new Float32Array(n * 3);
    this.worldS = new Float32Array(n * 3);
    this.hips = this.joint("Hips");
  }

  get jointCount(): number {
    return this.names.length;
  }

  /** A joint's index by name (`Hips` finds `mixamorig:Hips`), or -1. */
  joint(name: string): number {
    return this.byName.get(name) ?? -1;
  }

  /** A joint's parent, or -1. */
  parent(joint: number): number {
    return joint >= 0 ? this.parents[joint] : -1;
  }

  /** A joint and everything below it. */
  subtree(joint: number): number[] {
    const out: number[] = [];
    if (joint < 0) return out;
    const inTree = new Set([joint]);
    for (const i of this.order) {
      if (i === joint || inTree.has(this.parents[i])) {
        inTree.add(i);
        out.push(i);
      }
    }
    return out;
  }

  /** A new, empty pose for this clip. */
  createPose(): RigPose {
    return { positions: new Float32Array(this.jointCount * 3), rotations: new Float32Array(this.jointCount * 4) };
  }

  /** Sample the pose at `time` seconds (wrapped to the clip's length) into `out`. */
  sample(time: number, out: RigPose = this.createPose()): RigPose {
    return this.evaluate(time, true, out);
  }

  /** The skeleton's rest pose (the file's node transforms, no animation). */
  rest(out: RigPose = this.createPose()): RigPose {
    return this.evaluate(0, false, out);
  }

  private evaluate(time: number, animate: boolean, out: RigPose): RigPose {
    const t = ((time % this.duration) + this.duration) % this.duration;
    this.localT.set(this.restT);
    this.localR.set(this.restR);
    this.localS.set(this.restS);
    for (const c of animate ? this.channels : []) {
      const width = c.path === "rotation" ? 4 : 3;
      const target = c.path === "translation" ? this.localT : c.path === "rotation" ? this.localR : this.localS;
      sampleChannel(c, t, width, target, c.node * width);
    }
    const P = out.positions;
    const R = out.rotations;
    const S = this.worldS;
    const q: Quat = [0, 0, 0, 1];
    const v: Vec3 = [0, 0, 0];
    for (const i of this.order) {
      const p = this.parents[i];
      const lt = this.localT;
      const lr = this.localR;
      const ls = this.localS;
      if (p < 0) {
        P.set(lt.subarray(i * 3, i * 3 + 3), i * 3);
        R.set(lr.subarray(i * 4, i * 4 + 4), i * 4);
        S.set(ls.subarray(i * 3, i * 3 + 3), i * 3);
        continue;
      }
      // World = parent * local (translation scaled and rotated by the parent)
      v[0] = lt[i * 3] * S[p * 3];
      v[1] = lt[i * 3 + 1] * S[p * 3 + 1];
      v[2] = lt[i * 3 + 2] * S[p * 3 + 2];
      q[0] = R[p * 4];
      q[1] = R[p * 4 + 1];
      q[2] = R[p * 4 + 2];
      q[3] = R[p * 4 + 3];
      rotate(q, v, v);
      P[i * 3] = P[p * 3] + v[0];
      P[i * 3 + 1] = P[p * 3 + 1] + v[1];
      P[i * 3 + 2] = P[p * 3 + 2] + v[2];
      const m = multiply(q, [lr[i * 4], lr[i * 4 + 1], lr[i * 4 + 2], lr[i * 4 + 3]]);
      R.set(m, i * 4);
      S[i * 3] = S[p * 3] * ls[i * 3];
      S[i * 3 + 1] = S[p * 3 + 1] * ls[i * 3 + 1];
      S[i * 3 + 2] = S[p * 3 + 2] * ls[i * 3 + 2];
    }
    if (this.inPlace && this.hips >= 0) {
      const dx = P[this.hips * 3];
      const dz = P[this.hips * 3 + 2];
      for (let i = 0; i < this.jointCount; i++) {
        P[i * 3] -= dx;
        P[i * 3 + 2] -= dz;
      }
    }
    return out;
  }
}

/** Rotate `v` by the unit quaternion `q` into `out`. */
export function rotate(q: ArrayLike<number>, v: ArrayLike<number>, out: Vec3 | Float32Array): Vec3 | Float32Array {
  const [qx, qy, qz, qw] = [q[0], q[1], q[2], q[3]];
  const [vx, vy, vz] = [v[0], v[1], v[2]];
  // t = 2 * cross(q.xyz, v); v' = v + w t + cross(q.xyz, t)
  const tx = 2 * (qy * vz - qz * vy);
  const ty = 2 * (qz * vx - qx * vz);
  const tz = 2 * (qx * vy - qy * vx);
  out[0] = vx + qw * tx + (qy * tz - qz * ty);
  out[1] = vy + qw * ty + (qz * tx - qx * tz);
  out[2] = vz + qw * tz + (qx * ty - qy * tx);
  return out;
}

export function multiply(a: ArrayLike<number>, b: ArrayLike<number>): Quat {
  return [
    a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
    a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
    a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
    a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
  ];
}

function sampleChannel(c: Channel, t: number, width: number, out: Float32Array, at: number): void {
  const { times, values } = c;
  const last = times.length - 1;
  if (last < 0) return;
  if (t <= times[0] || last === 0) {
    out.set(values.subarray(0, width), at);
    return;
  }
  if (t >= times[last]) {
    out.set(values.subarray(last * width, last * width + width), at);
    return;
  }
  let lo = 0;
  let hi = last;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (times[mid] <= t) lo = mid;
    else hi = mid;
  }
  const f = c.step ? 0 : (t - times[lo]) / Math.max(1e-6, times[hi] - times[lo]);
  const a = lo * width;
  const b = hi * width;
  if (width === 4) {
    // Normalised lerp along the shorter arc: close enough to slerp between keys
    const dot =
      values[a] * values[b] +
      values[a + 1] * values[b + 1] +
      values[a + 2] * values[b + 2] +
      values[a + 3] * values[b + 3];
    const s = dot < 0 ? -1 : 1;
    let len = 0;
    for (let k = 0; k < 4; k++) {
      const x = values[a + k] * (1 - f) + values[b + k] * f * s;
      out[at + k] = x;
      len += x * x;
    }
    len = Math.sqrt(len) || 1;
    for (let k = 0; k < 4; k++) out[at + k] /= len;
  } else {
    for (let k = 0; k < width; k++) out[at + k] = values[a + k] * (1 - f) + values[b + k] * f;
  }
}

interface GltfNode {
  name?: string;
  children?: number[];
  translation?: number[];
  rotation?: number[];
  scale?: number[];
}
interface GltfAccessor {
  bufferView?: number;
  byteOffset?: number;
  componentType: number;
  count: number;
  type: string;
}
interface GltfBufferView {
  byteOffset?: number;
  byteLength: number;
  byteStride?: number;
}
interface GltfAnimation {
  channels: { sampler: number; target: { node?: number; path: string } }[];
  samplers: { input: number; output: number; interpolation?: string }[];
}

const COMPONENTS: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };

function readGlb(bytes: Uint8Array): { json: Record<string, unknown[]>; bin: DataView } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0, true) !== 0x46546c67) throw new Error("RigClip: not a GLB file");
  let offset = 12;
  let json: Record<string, unknown[]> | null = null;
  let bin: DataView | null = null;
  while (offset + 8 <= bytes.byteLength) {
    const length = view.getUint32(offset, true);
    const type = view.getUint32(offset + 4, true);
    const start = offset + 8;
    if (type === 0x4e4f534a) json = JSON.parse(new TextDecoder().decode(bytes.subarray(start, start + length)));
    else if (type === 0x004e4942) bin = new DataView(bytes.buffer, bytes.byteOffset + start, length);
    offset = start + length;
  }
  if (!json || !bin) throw new Error("RigClip: GLB without JSON or binary chunk");
  return { json, bin };
}

function readFloats(bin: DataView, accessor: GltfAccessor, views: GltfBufferView[]): Float32Array {
  const width = COMPONENTS[accessor.type] ?? 1;
  const out = new Float32Array(accessor.count * width);
  if (accessor.bufferView === undefined) return out;
  const bv = views[accessor.bufferView];
  const base = (bv.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
  const type = accessor.componentType;
  const size = type === 5126 ? 4 : type === 5123 || type === 5122 ? 2 : 1;
  const stride = bv.byteStride ?? width * size;
  for (let i = 0; i < accessor.count; i++) {
    for (let k = 0; k < width; k++) {
      const at = base + i * stride + k * size;
      let x: number;
      if (type === 5126) x = bin.getFloat32(at, true);
      else if (type === 5123) x = bin.getUint16(at, true) / 65535;
      else if (type === 5122) x = Math.max(-1, bin.getInt16(at, true) / 32767);
      else if (type === 5121) x = bin.getUint8(at) / 255;
      else x = Math.max(-1, bin.getInt8(at) / 127);
      out[i * width + k] = x;
    }
  }
  return out;
}
