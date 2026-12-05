/**
 * Rooms behind windows ("interior mapping"): a flat quad on a window's glass
 * shows a little room behind it (back wall, side walls, floor and ceiling),
 * found per pixel by casting the view ray into a box behind the glass, so the
 * room shifts with the view like a real one. Pixel art rooms come from an
 * atlas, one row per room and five faces per row (back, left, right, floor,
 * ceiling); which room a window shows is a hash of where it is.
 *
 * The plugin replaces the material's diffuse colour (the quad's own texture,
 * what shows without it) before lighting, so the room takes the window's
 * lightmap like the wall round it; a lit room adds its own light after
 * lighting, by `glow` (for example the clock's lamp level).
 *
 * Needs the quad's texture to span it once (u across, v up or down the
 * glass). Off unless attached: `InteriorRooms.attach(meshes, atlas, stateOf)`.
 */

import type { Material } from "@babylonjs/core/Materials/material";
import { MaterialDefines } from "@babylonjs/core/Materials/materialDefines";
import { MaterialPluginBase } from "@babylonjs/core/Materials/materialPluginBase";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage";
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture";
import type { UniformBuffer } from "@babylonjs/core/Materials/uniformBuffer";
import { Color3 } from "@babylonjs/core/Maths/math.color";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";

/** How a window's room is lit. */
export interface RoomLook {
  /** Light the room gives off itself (0 for a dark room). */
  emit: Color3;
  /** Daylight reaching the room through the window, 0..1. */
  daylight: number;
  /** Glass over the room, 0 (none: broken) .. 1. */
  glass: number;
}

export const ROOM_LOOKS: Record<string, RoomLook> = {
  dark: { emit: new Color3(0, 0, 0), daylight: 0.55, glass: 1 },
  broken: { emit: new Color3(0, 0, 0), daylight: 0.45, glass: 0 },
  lit: { emit: new Color3(1.0, 0.78, 0.48), daylight: 0.8, glass: 0.7 },
  candle: { emit: new Color3(0.75, 0.42, 0.18), daylight: 0.6, glass: 0.8 },
  fluor: { emit: new Color3(0.7, 0.92, 0.76), daylight: 0.8, glass: 0.7 },
};

export interface RoomShared {
  /** Room depth behind the glass, world units. */
  depth: number;
  /** Scale of lit rooms' own light. */
  glow: number;
  /** Rooms in the atlas (rows). */
  rooms: number;
  /**
   * The clock's hour (0..24) for windows that keep their own hours: each
   * lit window comes on at its own time between `on[0]` and `on[1]` and
   * goes dark at its own time between `off[0]` and `off[1]` (past
   * midnight as 24 and up). Negative: every lit window stays lit.
   */
  hour: number;
  on: [number, number];
  off: [number, number];
}

class InteriorDefines extends MaterialDefines {
  INTERIOR_ROOM = false;
}

const GLSL_FUNCTIONS = `
uniform sampler2D roomAtlasSampler;
float roomHash(vec3 p) { return fract(sin(dot(p, vec3(12.9898, 78.233, 37.719))) * 43758.5453); }
float roomLitNow(vec3 P) {
  if (roomClock.x < 0.0) return 1.0;
  vec3 cell = floor(P / 96.0);
  float onAt = mix(roomClock.y, roomClock.z, roomHash(cell + vec3(3.1, 7.7, 1.3)));
  float offAt = mix(roomClock.w, roomHours, roomHash(cell + vec3(9.4, 2.2, 5.8)));
  float t = roomClock.x < 12.0 ? roomClock.x + 24.0 : roomClock.x;
  return (t >= onAt && t < offAt) ? 1.0 : 0.0;
}
vec3 roomFace(float column, float row, vec2 f) {
  vec2 uv = vec2((column + clamp(f.x, 0.001, 0.999)) / 5.0, 1.0 - (row + 1.0 - clamp(f.y, 0.001, 0.999)) / roomParams.z);
  return texture(roomAtlasSampler, uv).rgb;
}
// The room seen through this pixel of the glass; uv on the quad, P world, V eye-to-P
vec3 roomColor(vec2 uv, vec3 P, vec3 V, vec3 dpx, vec3 dpy, vec2 dux, vec2 duy, out float facing) {
  vec3 N = normalize(cross(dpx, dpy));
  if (dot(N, V) > 0.0) N = -N;
  vec3 dpyPerp = cross(dpy, N);
  vec3 dpxPerp = cross(N, dpx);
  float det = dot(dpx, dpyPerp);
  vec3 gu = (dpyPerp * dux.x + dpxPerp * duy.x) / det;
  vec3 gv = (dpyPerp * dux.y + dpxPerp * duy.y) / det;
  // Room space: x across, y up, z into the room (0 at the glass, 1 at the back)
  float up = gv.y < 0.0 ? -1.0 : 1.0;
  vec3 p = vec3(fract(uv.x), up > 0.0 ? fract(uv.y) : 1.0 - fract(uv.y), 0.0);
  vec3 d = vec3(dot(gu, V), dot(gv, V) * up, max(dot(V, -N), 1e-3) / roomParams.x);
  facing = abs(dot(V, N));
  vec3 t3 = vec3(
    d.x > 0.0 ? (1.0 - p.x) / max(d.x, 1e-5) : p.x / max(-d.x, 1e-5),
    d.y > 0.0 ? (1.0 - p.y) / max(d.y, 1e-5) : p.y / max(-d.y, 1e-5),
    1.0 / d.z);
  float t = min(t3.x, min(t3.y, t3.z));
  vec3 h = p + d * t;
  float row = floor(roomHash(floor(P / 96.0)) * roomParams.z);
  vec3 c;
  if (t == t3.z) c = roomFace(0.0, row, h.xy);
  else if (t == t3.x) c = d.x < 0.0 ? roomFace(1.0, row, vec2(1.0 - h.z, h.y)) * 0.8 : roomFace(2.0, row, vec2(h.z, h.y)) * 0.8;
  else c = d.y < 0.0 ? roomFace(3.0, row, vec2(h.x, h.z)) * 0.72 : roomFace(4.0, row, vec2(h.x, 1.0 - h.z)) * 0.86;
  // Deeper is darker; a sash bar across the middle of the glass
  c *= mix(1.0, 0.55, h.z);
  if (abs(p.y - 0.5) < 0.025) c = vec3(0.16, 0.13, 0.11);
  return c;
}
`;

const WGSL_FUNCTIONS = `
var roomAtlasSampler: texture_2d<f32>;
var roomAtlasSamplerSampler: sampler;
fn roomHash(p: vec3f) -> f32 { return fract(sin(dot(p, vec3f(12.9898, 78.233, 37.719))) * 43758.5453); }
fn roomLitNow(P: vec3f) -> f32 {
  if (uniforms.roomClock.x < 0.0) { return 1.0; }
  let cell = floor(P / 96.0);
  let onAt = mix(uniforms.roomClock.y, uniforms.roomClock.z, roomHash(cell + vec3f(3.1, 7.7, 1.3)));
  let offAt = mix(uniforms.roomClock.w, uniforms.roomHours, roomHash(cell + vec3f(9.4, 2.2, 5.8)));
  let t = select(uniforms.roomClock.x, uniforms.roomClock.x + 24.0, uniforms.roomClock.x < 12.0);
  return select(0.0, 1.0, t >= onAt && t < offAt);
}
fn roomFace(column: f32, row: f32, f: vec2f) -> vec3f {
  let uv = vec2f((column + clamp(f.x, 0.001, 0.999)) / 5.0, 1.0 - (row + 1.0 - clamp(f.y, 0.001, 0.999)) / uniforms.roomParams.z);
  return textureSampleLevel(roomAtlasSampler, roomAtlasSamplerSampler, uv, 0.0).rgb;
}
fn roomColor(uv: vec2f, P: vec3f, V: vec3f, dpx: vec3f, dpy: vec3f, dux: vec2f, duy: vec2f) -> vec4f {
  var N = normalize(cross(dpx, dpy));
  if (dot(N, V) > 0.0) { N = -N; }
  let dpyPerp = cross(dpy, N);
  let dpxPerp = cross(N, dpx);
  let det = dot(dpx, dpyPerp);
  let gu = (dpyPerp * dux.x + dpxPerp * duy.x) / det;
  let gv = (dpyPerp * dux.y + dpxPerp * duy.y) / det;
  let up = select(1.0, -1.0, gv.y < 0.0);
  let p = vec3f(fract(uv.x), select(1.0 - fract(uv.y), fract(uv.y), up > 0.0), 0.0);
  let d = vec3f(dot(gu, V), dot(gv, V) * up, max(dot(V, -N), 1e-3) / uniforms.roomParams.x);
  let facing = abs(dot(V, N));
  let t3 = vec3f(
    select(p.x / max(-d.x, 1e-5), (1.0 - p.x) / max(d.x, 1e-5), d.x > 0.0),
    select(p.y / max(-d.y, 1e-5), (1.0 - p.y) / max(d.y, 1e-5), d.y > 0.0),
    1.0 / d.z);
  let t = min(t3.x, min(t3.y, t3.z));
  let h = p + d * t;
  let row = floor(roomHash(floor(P / 96.0)) * uniforms.roomParams.z);
  var c: vec3f;
  if (t == t3.z) {
    c = roomFace(0.0, row, h.xy);
  } else if (t == t3.x) {
    c = select(roomFace(2.0, row, vec2f(h.z, h.y)), roomFace(1.0, row, vec2f(1.0 - h.z, h.y)), d.x < 0.0) * 0.8;
  } else {
    c = select(roomFace(4.0, row, vec2f(h.x, 1.0 - h.z)) * 0.86, roomFace(3.0, row, vec2f(h.x, h.z)) * 0.72, d.y < 0.0);
  }
  c = c * mix(1.0, 0.55, h.z);
  if (abs(p.y - 0.5) < 0.025) { c = vec3f(0.16, 0.13, 0.11); }
  return vec4f(c, facing);
}
`;

/** One window state's material: its room look, the shared atlas and settings. */
export class InteriorRoomPlugin extends MaterialPluginBase {
  static readonly NAME = "InteriorRoom";

  constructor(
    material: Material,
    private readonly atlas: BaseTexture,
    private readonly look: RoomLook,
    private readonly shared: RoomShared,
  ) {
    super(material, InteriorRoomPlugin.NAME, 120, { INTERIOR_ROOM: false }, true, false);
    this._enable(true);
  }

  override getClassName(): string {
    return "InteriorRoomPlugin";
  }

  override isCompatible(language: ShaderLanguage): boolean {
    return language === ShaderLanguage.GLSL || language === ShaderLanguage.WGSL;
  }

  override prepareDefines(defines: MaterialDefines & Partial<InteriorDefines>): void {
    defines.INTERIOR_ROOM = true;
  }

  override getSamplers(samplers: string[]): void {
    samplers.push("roomAtlasSampler");
  }

  override getActiveTextures(textures: BaseTexture[]): void {
    textures.push(this.atlas);
  }

  override getUniforms(language?: ShaderLanguage) {
    return {
      ubo: [
        // x depth, y daylight, z rooms, w glass
        { name: "roomParams", size: 4, type: "vec4" },
        { name: "roomEmit", size: 3, type: "vec3" },
        // x hour (negative: always lit), y z first and last switch-on, w first switch-off
        { name: "roomClock", size: 4, type: "vec4" },
        // last switch-off
        { name: "roomHours", size: 1, type: "float" },
      ],
      fragment:
        language === ShaderLanguage.WGSL
          ? ""
          : "uniform vec4 roomParams;\nuniform vec3 roomEmit;\nuniform vec4 roomClock;\nuniform float roomHours;\n",
    };
  }

  override bindForSubMesh(buffer: UniformBuffer): void {
    const { look, shared } = this;
    buffer.updateFloat4("roomParams", shared.depth, look.daylight, shared.rooms, look.glass);
    buffer.updateFloat3("roomEmit", look.emit.r * shared.glow, look.emit.g * shared.glow, look.emit.b * shared.glow);
    buffer.updateFloat4("roomClock", shared.hour, shared.on[0], shared.on[1], shared.off[0]);
    buffer.updateFloat("roomHours", shared.off[1]);
    // Here, not in hardBindForSubMesh: that runs before the material binds its
    // effect, so on WebGPU the atlas never reached the bind group
    buffer.setTexture("roomAtlasSampler", this.atlas);
  }

  override getCustomCode(shaderType: string, language?: ShaderLanguage): Record<string, string> | null {
    if (shaderType !== "fragment") return null;
    if (language === ShaderLanguage.WGSL) {
      return {
        CUSTOM_FRAGMENT_DEFINITIONS: `#if defined(INTERIOR_ROOM) && defined(DIFFUSE)\n${WGSL_FUNCTIONS}#endif\n`,
        CUSTOM_FRAGMENT_UPDATE_DIFFUSE: `
#if defined(INTERIOR_ROOM) && defined(DIFFUSE)
let roomV = normalize(fragmentInputs.vPositionW - scene.vEyePosition.xyz);
let roomResult = roomColor(fragmentInputs.vDiffuseUV, fragmentInputs.vPositionW, roomV,
  dpdx(fragmentInputs.vPositionW), dpdy(fragmentInputs.vPositionW), dpdx(fragmentInputs.vDiffuseUV), dpdy(fragmentInputs.vDiffuseUV));
let roomFresnel = pow(1.0 - roomResult.a, 3.0);
let roomGlass = uniforms.roomParams.w;
let roomSeen = roomResult.rgb * uniforms.roomParams.y;
baseColor = vec4f(mix(roomSeen, baseColor.rgb, roomGlass * (0.18 + 0.5 * roomFresnel)), baseColor.a);
#endif
`,
        CUSTOM_FRAGMENT_BEFORE_FOG: `
#if defined(INTERIOR_ROOM) && defined(DIFFUSE)
color = vec4f(color.rgb + roomResult.rgb * uniforms.roomEmit * roomLitNow(fragmentInputs.vPositionW) * (1.0 - roomGlass * 0.2), color.a);
#endif
`,
      };
    }
    return {
      CUSTOM_FRAGMENT_DEFINITIONS: `#if defined(INTERIOR_ROOM) && defined(DIFFUSE)\n${GLSL_FUNCTIONS}#endif\n`,
      CUSTOM_FRAGMENT_UPDATE_DIFFUSE: `
#if defined(INTERIOR_ROOM) && defined(DIFFUSE)
vec3 roomV = normalize(vPositionW - vEyePosition.xyz);
float roomFacing;
vec3 roomSeenRaw = roomColor(vDiffuseUV, vPositionW, roomV, dFdx(vPositionW), dFdy(vPositionW), dFdx(vDiffuseUV), dFdy(vDiffuseUV), roomFacing);
float roomFresnel = pow(1.0 - roomFacing, 3.0);
float roomGlass = roomParams.w;
baseColor.rgb = mix(roomSeenRaw * roomParams.y, baseColor.rgb, roomGlass * (0.18 + 0.5 * roomFresnel));
#endif
`,
      CUSTOM_FRAGMENT_BEFORE_FOG: `
#if defined(INTERIOR_ROOM) && defined(DIFFUSE)
color.rgb += roomSeenRaw * roomEmit * roomLitNow(vPositionW) * (1.0 - roomGlass * 0.2);
#endif
`,
    };
  }
}

/** Puts rooms behind the windows of the given meshes. */
export class InteriorRooms {
  readonly shared: RoomShared = { depth: 48, glow: 1, rooms: 8, hour: -1, on: [17.5, 20.5], off: [23, 27] };
  private readonly plugins: InteriorRoomPlugin[] = [];

  constructor(private readonly atlas: BaseTexture) {}

  /**
   * Attach to each mesh `stateOf` names a room state for (a key of
   * ROOM_LOOKS, or `looks` given); others are left alone. Returns how many
   * materials took it.
   */
  attach(
    meshes: readonly AbstractMesh[],
    stateOf: (mesh: AbstractMesh) => string | null,
    looks: Record<string, RoomLook> = ROOM_LOOKS,
  ): number {
    let count = 0;
    const done = new Set<Material>();
    for (const mesh of meshes) {
      const material = mesh.material;
      if (!material || done.has(material)) continue;
      done.add(material);
      const state = stateOf(mesh);
      const look = state ? looks[state] : undefined;
      if (!look || material.getClassName() !== "StandardMaterial") continue;
      if (material.pluginManager?.getPlugin(InteriorRoomPlugin.NAME)) continue;
      if (material.isFrozen) material.unfreeze();
      this.plugins.push(new InteriorRoomPlugin(material, this.atlas, look, this.shared));
      material.markDirty(true);
      count++;
    }
    return count;
  }

  get count(): number {
    return this.plugins.length;
  }
}
