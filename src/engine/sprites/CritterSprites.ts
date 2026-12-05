/**
 * Critters: small animated pixel-art sprites that live in a map and react
 * to a threat (the player): birds perched on wires that fly off when it
 * comes near and come back later, strays and rats that wander round their
 * spot and run from it, and paper that lies still in calm air and tumbles
 * along with the wind. Every critter is a camera-facing quad of one sheet
 * frame, mirrored when it moves to the viewer's left; all of them are one
 * mesh and one draw, moved on the CPU each frame (they are few, hundreds at
 * most).
 *
 * Light comes from the caller's light source, like ScatterSprites, refreshed
 * a slice of the critters per frame. Nothing is drawn until `build` is
 * called; `dispose` removes everything.
 */

import { VertexBuffer } from "@babylonjs/core/Buffers/buffer";
import { Effect } from "@babylonjs/core/Materials/effect";
import { ShaderMaterial } from "@babylonjs/core/Materials/shaderMaterial";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData";
import type { Observer } from "@babylonjs/core/Misc/observable";
import type { Scene } from "@babylonjs/core/scene";
import { FRAME_SHEET_FRAGMENT, type FrameSheet } from "./SpriteMaterials";
import type { WalkMask } from "./WalkMask";

/** Scratch for a walker's way to its target (one step at a time, never kept). */
const STEP = new Vector3();

const VERTEX = `
precision highp float;
attribute vec3 position;
attribute vec2 uv;
attribute vec2 corner;
attribute vec3 light;
uniform mat4 viewProjection;
uniform vec3 cameraRightFlat;
varying vec2 vUV;
varying vec3 vLight;
void main(void) {
  vec3 p = position + cameraRightFlat * corner.x + vec3(0.0, corner.y, 0.0);
  gl_Position = viewProjection * vec4(p, 1.0);
  vUV = uv;
  vLight = light;
}
`;

const FRAGMENT = FRAME_SHEET_FRAGMENT;

export type CritterSheet = FrameSheet;

/**
 * How a kind of critter looks and behaves.
 * - `perch` (birds): sits at home; flies off up and away from the threat
 *   inside `shy`, gone a while, back when the threat has left.
 * - `wander` (strays, rats): walks to points within `range` of home and
 *   rests; runs from the threat inside `shy`.
 * - `drift` (paper): lies still; with wind it tumbles downwind and starts
 *   again from home once it is `range` away.
 */
export interface CritterKind {
  behaviour: "perch" | "wander" | "drift";
  /** Frames at rest (cycled slowly), and moving (cycled at `fps`). */
  rest: readonly number[];
  move: readonly number[];
  fps: number;
  /** World units per art pixel. */
  unitsPerPixel: number;
  /** Units per second when moving (fleeing is twice this). */
  speed: number;
  /** Threat distance that scares it, in units (0: never). */
  shy: number;
  /** How far from home it goes, in units. */
  range: number;
}

export interface Critter {
  kind: CritterKind;
  /** Where it lives (Babylon axes): its feet. */
  home: Vector3;
}

/** Light at a point (Babylon axes) as linear RGB, written into `out`; false when there is none. */
export type CritterLightSource = (position: Vector3, out: [number, number, number]) => boolean;

type State = "rest" | "move" | "flee" | "away";

interface Live {
  c: Critter;
  position: Vector3;
  velocity: Vector3;
  target: Vector3;
  state: State;
  timer: number;
  phase: number;
  flip: boolean;
}

export class CritterSprites {
  readonly material: ShaderMaterial;
  exposure = 1;
  /** Wind, 0..1, and the direction it blows (Babylon axes, horizontal). */
  wind = 0;
  readonly windDirection = new Vector3(1, 0, 0.3).normalize();
  /** What scares critters (the player's position), or null. */
  threat: Vector3 | null = null;
  relightPerFrame = 24;
  private mesh: Mesh | null = null;
  private live: Live[] = [];
  private positions = new Float32Array(0);
  private uvs = new Float32Array(0);
  private corners = new Float32Array(0);
  private lights = new Float32Array(0);
  private cursor = 0;
  private readonly sample: [number, number, number] = [1, 1, 1];
  private readonly probe = new Vector3();
  private readonly observer: Observer<Scene>;
  private last = 0;

  constructor(
    private readonly scene: Scene,
    private readonly sheet: CritterSheet,
    private readonly lightAt: CritterLightSource | null,
    private readonly rand: () => number = Math.random,
  ) {
    Effect.ShadersStore.critterSpritesVertexShader = VERTEX;
    Effect.ShadersStore.critterSpritesFragmentShader = FRAGMENT;
    const material = new ShaderMaterial(
      "critterSprites",
      scene,
      { vertex: "critterSprites", fragment: "critterSprites" },
      {
        attributes: ["position", "uv", "corner", "light"],
        uniforms: ["viewProjection", "cameraRightFlat", "exposure"],
        samplers: ["sheet"],
      },
    );
    material.backFaceCulling = false;
    material.setTexture("sheet", sheet.texture);
    this.material = material;

    const right = new Vector3();
    this.observer = scene.onBeforeRenderObservable.add(() => {
      if (!this.mesh) return;
      const now = performance.now() / 1000;
      const dt = this.last ? Math.min(0.1, now - this.last) : 0;
      this.last = now;
      const camera = scene.activeCamera;
      if (camera) {
        const view = camera.getViewMatrix();
        right.set(view.m[0], 0, view.m[8]);
        if (right.lengthSquared() < 1e-6) right.set(1, 0, 0);
        right.normalize();
        material.setVector3("cameraRightFlat", right);
      }
      material.setFloat("exposure", this.exposure);
      this.step(dt, now, right);
      this.relight(this.relightPerFrame);
    });
  }

  get count(): number {
    return this.live.length;
  }

  /** Replace the critters and build the mesh. */
  build(critters: readonly Critter[]): void {
    this.mesh?.dispose();
    this.mesh = null;
    this.live = critters.map((c) => ({
      c,
      position: c.home.clone(),
      velocity: new Vector3(),
      target: c.home.clone(),
      state: "rest" as State,
      timer: this.rand() * 4,
      phase: this.rand() * 10,
      flip: this.rand() < 0.5,
    }));
    const n = this.live.length;
    if (!n) return;
    this.positions = new Float32Array(n * 12);
    this.uvs = new Float32Array(n * 8);
    this.corners = new Float32Array(n * 8);
    this.lights = new Float32Array(n * 12).fill(1);
    const indices = new Uint32Array(n * 6);
    for (let i = 0; i < n; i++) indices.set([i * 4, i * 4 + 1, i * 4 + 2, i * 4, i * 4 + 2, i * 4 + 3], i * 6);
    const mesh = new Mesh("critterSprites", this.scene);
    const data = new VertexData();
    data.positions = this.positions;
    data.uvs = this.uvs;
    data.indices = indices;
    data.applyToMesh(mesh, true);
    const engine = this.scene.getEngine();
    mesh.setVerticesBuffer(new VertexBuffer(engine, this.corners, "corner", true, false, 2));
    mesh.setVerticesBuffer(new VertexBuffer(engine, this.lights, "light", true, false, 3));
    mesh.material = this.material;
    mesh.alwaysSelectAsActiveMesh = true;
    mesh.isPickable = false;
    this.mesh = mesh;
    this.cursor = 0;
    this.step(0, performance.now() / 1000, new Vector3(1, 0, 0));
    this.relight(n);
  }

  /**
   * Where walkers may go (see WalkMask); null lets them walk anywhere in
   * range, through walls. Ground walkers keep to their home's height.
   */
  walkMask: WalkMask | null = null;

  /** A point in range it can walk straight to; false (and no target) if none was found. */
  private pickTarget(l: Live): boolean {
    const r = l.c.kind.range;
    for (let tries = 0; tries < 8; tries++) {
      const a = this.rand() * Math.PI * 2;
      const d = r * (0.3 + 0.7 * this.rand());
      l.target.set(l.c.home.x + Math.cos(a) * d, l.c.home.y, l.c.home.z + Math.sin(a) * d);
      if (!this.walkMask || this.walkMask.lineWalkable(l.position, l.target)) return true;
    }
    l.target.copyFrom(l.position);
    return false;
  }

  /** Move and animate every critter by `dt` seconds, and write the quads. */
  private step(dt: number, now: number, right: Vector3): void {
    const threat = this.threat;
    const { frameWidth, frameHeight, columns, rows } = this.sheet;
    const inU = 0.5 / (frameWidth * columns);
    const inV = 0.5 / (frameHeight * rows);
    this.live.forEach((l, i) => {
      const k = l.c.kind;
      const near =
        threat !== null &&
        k.shy > 0 &&
        Math.hypot(threat.x - l.position.x, threat.z - l.position.z) < k.shy &&
        Math.abs(threat.y - l.position.y) < k.shy * 2;
      l.timer -= dt;
      if (k.behaviour === "perch") {
        if (l.state === "rest" && near) {
          // Off, up and away from the threat
          l.state = "flee";
          const away = threat ? l.position.subtract(threat) : new Vector3(1, 0, 0);
          away.y = 0;
          if (away.lengthSquared() < 1) away.set(this.rand() - 0.5, 0, this.rand() - 0.5);
          away.normalize().scaleInPlace(k.speed * (0.8 + 0.4 * this.rand()));
          l.velocity.set(away.x, k.speed * (0.5 + 0.3 * this.rand()), away.z);
          l.timer = 4;
        } else if (l.state === "flee") {
          l.velocity.scaleAndAddToRef(dt, l.position);
          l.velocity.y += 20 * dt;
          if (l.timer <= 0) {
            l.state = "away";
            l.timer = 15 + this.rand() * 25;
          }
        } else if (l.state === "away") {
          if (l.timer <= 0 && !near) {
            l.state = "rest";
            l.position.copyFrom(l.c.home);
            l.velocity.setAll(0);
          }
        }
      } else if (k.behaviour === "wander") {
        if (near && l.state !== "flee") {
          l.state = "flee";
          const away = threat ? l.position.subtract(threat) : new Vector3(1, 0, 0);
          away.y = 0;
          away.normalize();
          l.target.copyFrom(l.c.home).addInPlace(away.scale(k.range));
          // Cornered: a flight it cannot make becomes any open way off
          if (this.walkMask && !this.walkMask.lineWalkable(l.position, l.target)) this.pickTarget(l);
          l.timer = 3;
        }
        if (l.state === "rest" && l.timer <= 0) {
          if (this.pickTarget(l)) l.state = "move";
          else l.timer = 2 + this.rand() * 4;
        }
        if (l.state === "move" || l.state === "flee") {
          const to = l.target.subtractToRef(l.position, STEP);
          to.y = 0;
          const dist = to.length();
          const speed = k.speed * (l.state === "flee" ? 2 : 1);
          if (dist < speed * dt + 1) {
            l.position.copyFrom(l.target);
            l.velocity.setAll(0);
            l.state = "rest";
            l.timer = 2 + this.rand() * 8;
          } else {
            l.velocity.copyFrom(to.scaleInPlace(speed / dist));
            const nx = l.position.x + l.velocity.x * dt;
            const nz = l.position.z + l.velocity.z * dt;
            if (this.walkMask && !this.walkMask.walkable(nx, l.c.home.y, nz)) {
              // Something in the way after all: stop and think again
              l.velocity.setAll(0);
              l.state = "rest";
              l.timer = 1 + this.rand() * 3;
            } else {
              l.position.x = nx;
              l.position.z = nz;
            }
          }
        }
      } else {
        // Drift: tumble downwind while it blows
        if (this.wind > 0.25) {
          l.state = "move";
          const gust = 0.6 + 0.4 * Math.sin(now * 0.7 + l.phase);
          l.velocity.copyFrom(this.windDirection).scaleInPlace(k.speed * this.wind * gust);
          l.velocity.scaleAndAddToRef(dt, l.position);
          l.position.y = l.c.home.y + Math.abs(Math.sin(now * 2 + l.phase)) * 6 * this.wind;
          if (Vector3.DistanceSquared(l.position, l.c.home) > k.range * k.range) l.position.copyFrom(l.c.home);
        } else if (l.state === "move") {
          l.state = "rest";
          l.velocity.setAll(0);
          l.position.y = l.c.home.y;
        }
      }
      // Face the way it moves, as the viewer sees it
      const side = l.velocity.x * right.x + l.velocity.z * right.z;
      if (Math.abs(side) > 0.5) l.flip = side < 0;
      // Frame
      const moving = l.state === "move" || l.state === "flee";
      const frames = moving ? k.move : k.rest;
      const rate = moving ? k.fps : 0.4;
      const frame = frames[Math.floor(now * rate + l.phase) % frames.length];
      const column = frame % columns;
      const row = Math.floor(frame / columns) % rows;
      const u0 = column / columns + inU;
      const u1 = (column + 1) / columns - inU;
      const v1 = 1 - row / rows - inV;
      const v0 = 1 - (row + 1) / rows + inV;
      const [ua, ub] = l.flip ? [u1, u0] : [u0, u1];
      const w = frameWidth * k.unitsPerPixel;
      const h = l.state === "away" ? 0 : frameHeight * k.unitsPerPixel;
      const quad = [
        [-w / 2, 0, ua, v0],
        [w / 2, 0, ub, v0],
        [w / 2, h, ub, v1],
        [-w / 2, h, ua, v1],
      ];
      quad.forEach(([x, y, u, v], c) => {
        const o = i * 4 + c;
        this.positions[o * 3] = l.position.x;
        this.positions[o * 3 + 1] = l.position.y;
        this.positions[o * 3 + 2] = l.position.z;
        this.uvs[o * 2] = u;
        this.uvs[o * 2 + 1] = v;
        this.corners[o * 2] = x;
        this.corners[o * 2 + 1] = h ? y : 0;
      });
    });
    const mesh = this.mesh;
    if (!mesh) return;
    mesh.updateVerticesData(VertexBuffer.PositionKind, this.positions, false, false);
    mesh.updateVerticesData(VertexBuffer.UVKind, this.uvs, false, false);
    mesh.updateVerticesData("corner", this.corners, false, false);
  }

  private relight(count: number): void {
    const mesh = this.mesh;
    if (!mesh || !this.lightAt || !this.live.length) return;
    const n = Math.min(count, this.live.length);
    for (let i = 0; i < n; i++) {
      const index = this.cursor;
      this.cursor = (this.cursor + 1) % this.live.length;
      this.probe.copyFrom(this.live[index].position);
      this.probe.y += 8;
      if (!this.lightAt(this.probe, this.sample)) continue;
      for (let k = 0; k < 4; k++) this.lights.set(this.sample, (index * 4 + k) * 3);
    }
    mesh.updateVerticesData("light", this.lights, false, false);
  }

  setEnabled(enabled: boolean): void {
    this.mesh?.setEnabled(enabled);
  }

  dispose(): void {
    this.scene.onBeforeRenderObservable.remove(this.observer);
    this.mesh?.dispose();
    this.mesh = null;
    this.material.dispose();
    this.live = [];
  }
}
