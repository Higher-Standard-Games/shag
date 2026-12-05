/**
 * A hand-held cone light (a flashlight, a lantern's beam) drawn as pixel art
 * in a full-screen pass, so it lights everything that writes depth the same
 * way: map brushes, sprites, sprite stacks and models.
 *
 * The pass rebuilds each pixel's world position from camera-space depth and:
 *
 *  1. Snaps it to a world grid `pixel` units wide (the art's texels), so the
 *     light lands in whole texels and its edge steps instead of sliding.
 *  2. Takes the surface's facing from the depth of the pixels round it.
 *  3. Lights it by the cone (soft inner and outer angle), the distance
 *     (falls to nothing at `range`) and its facing to the lamp, plus a small
 *     round spill near the lamp, so the holder's feet are never black.
 *  4. Shadows it by marching from the texel to the lamp through the depth
 *     map: anything drawn in front of that line within `thickness` blocks
 *     the light (walls, crates, people), so a beam stops at a wall.
 *  5. Steps the light into `bands` levels with an ordered 4x4 dither laid on
 *     the surface's own texel grid (anchored to the world, so it does not
 *     swim as the camera follows), and colours each band from `edgeColor`
 *     (the dim outer rings) to `coreColor` (the hot middle).
 *  6. Adds it to the picture as reflected light: the pixel's own colour
 *     times `gain`, plus `lift` of the band colour so black stays visible.
 *     Pixels already bright (daylight, a lit lamp) take less of it.
 *
 * A small glow at the lamp's head marks where the light comes from.
 *
 * Generic (no game names); off unless a game sets `strength` > 0. The GLSL
 * samples only with textureLod, so it is safe in any control flow (WebGPU).
 * A pass that includes it must declare `depthSampler`, `sceneDepth(uv)`,
 * `viewScale`, `invView` and `focus.w` (the far clamp) as the diorama pass
 * does, and add `CONE_LIGHT_UNIFORMS` to its uniform list.
 */

import type { Effect } from "@babylonjs/core/Materials/effect";
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Matrix, Vector3 } from "@babylonjs/core/Maths/math.vector";

export interface ConeLightSettings {
  /** 0 off .. 1 full (a dying battery can flicker it). */
  strength: number;
  /** The lamp's head (Babylon world axes). */
  position: Vector3;
  /** Where it points (need not be normalised). */
  direction: Vector3;
  /** How far the light reaches, world units. */
  range: number;
  /** Half angles of the bright middle and the outer edge, radians. */
  inner: number;
  outer: number;
  /** Light levels the beam steps through (0 = smooth). */
  bands: number;
  /** World units per light texel (0 = screen pixels). */
  pixel: number;
  /** Colour of the hot middle and of the dim edge rings (linear, can exceed 1). */
  coreColor: Color3;
  edgeColor: Color3;
  /** How much the picture's own colour is multiplied up where fully lit. */
  gain: number;
  /** Band colour added where fully lit, so black surfaces still show the beam. */
  lift: number;
  /** Brightness (scene luma) above which a pixel takes only a little of the light. */
  bright: number;
  /** How much of the light shadows take away (0 = no shadows). */
  shadow: number;
  /** How thick a blocker in the depth map is taken to be, world units. */
  thickness: number;
  /** Radius and strength of the round spill near the lamp (the holder's surroundings). */
  spill: number;
  spillStrength: number;
  /** Size of the glow at the lamp's head, in screen pixels at 720 lines (0 = none). */
  flare: number;
  /** Shadows ignore blockers this close to the lamp (the holder's own figure), world units. */
  clearance: number;
  /** Debug view instead of the picture: 1 light level, 2 surface facing, 3 shadow (0 = off). */
  debug?: number;
}

export const DEFAULT_CONE_LIGHT: ConeLightSettings = {
  strength: 0,
  position: new Vector3(),
  direction: new Vector3(0, -0.3, 1),
  range: 420,
  inner: 0.2,
  outer: 0.42,
  bands: 4,
  pixel: 3,
  coreColor: new Color3(1.0, 0.84, 0.56),
  edgeColor: new Color3(1.0, 0.52, 0.2),
  gain: 20,
  lift: 0.1,
  bright: 0.45,
  shadow: 0.9,
  thickness: 64,
  spill: 70,
  spillStrength: 0.22,
  flare: 5,
  clearance: 40,
};

/** Uniforms the chunk reads; add them to the pass's uniform list. */
export const CONE_LIGHT_UNIFORMS = [
  "coneLamp",
  "coneDir",
  "coneShape",
  "coneCore",
  "coneEdge",
  "coneLook",
  "coneSpill",
  "coneExtra",
  "coneView",
];

/**
 * Declarations and `vec3 coneLit(vec3 color, float z, vec2 uv)`: the colour
 * with the lamp's light added. Put it after `sceneDepth` in the fragment.
 */
export const CONE_LIGHT_GLSL = `
// Cone light. coneLamp: xyz head (world), w strength (0 = off).
// coneDir: xyz direction, w cos(outer). coneShape: x range, y cos(inner), z bands, w texel (world units).
// coneLook: x gain, y lift, z bright, w shadow. coneSpill: x radius, y strength, z thickness, w flare (px).
uniform vec4 coneLamp;
uniform vec4 coneDir;
uniform vec4 coneShape;
uniform vec3 coneCore;
uniform vec3 coneEdge;
uniform vec4 coneLook;
uniform vec4 coneSpill;
// x: debug view (1 light level, 2 facing, 3 shadow; 0 = off), y: clearance round the lamp (world units)
uniform vec4 coneExtra;
uniform mat4 coneView;

vec3 coneWorldAt(vec2 uv, float z) {
  vec3 ray = vec3((uv.x * 2.0 - 1.0) * viewScale.x, (uv.y * 2.0 - 1.0) * viewScale.y, 1.0);
  return (invView * vec4(ray * z, 1.0)).xyz;
}

// Screen position (xy) and camera-space depth (z) of a world point
vec3 coneProject(vec3 p) {
  vec4 c = coneView * vec4(p, 1.0);
  float d = max(c.z, 0.001);
  return vec3(c.xy / (d * viewScale) * 0.5 + 0.5, c.z);
}

float coneBayer2(vec2 a) {
  a = floor(a);
  return fract(a.x * 0.5 + a.y * a.y * 0.75);
}
float coneBayer4(vec2 a) {
  return coneBayer2(0.5 * a) * 0.25 + coneBayer2(a);
}

vec3 coneLit(vec3 color, float z, vec2 uv) {
  if (coneLamp.w <= 0.0 || z >= focus.w) return color;
  vec3 world = coneWorldAt(uv, z);

  // Facing from the nearer of the two neighbours each way, so an edge does not bend the normal
  vec2 tx = vec2(texelSize.x, 0.0);
  vec2 ty = vec2(0.0, texelSize.y);
  vec3 xa = coneWorldAt(uv + tx, sceneDepth(uv + tx)) - world;
  vec3 xb = world - coneWorldAt(uv - tx, sceneDepth(uv - tx));
  vec3 ya = coneWorldAt(uv + ty, sceneDepth(uv + ty)) - world;
  vec3 yb = world - coneWorldAt(uv - ty, sceneDepth(uv - ty));
  vec3 dx = dot(xa, xa) < dot(xb, xb) ? xa : xb;
  vec3 dy = dot(ya, ya) < dot(yb, yb) ? ya : yb;
  vec3 n = normalize(cross(dy, dx));
  vec3 eye = (invView * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
  if (dot(n, eye - world) < 0.0) n = -n;

  // Snap to the surface's texel grid: the two axes across the surface, not the one along its normal
  vec3 an = abs(n);
  vec3 across = an.y >= an.x && an.y >= an.z ? vec3(1.0, 0.0, 1.0) : (an.x >= an.z ? vec3(0.0, 1.0, 1.0) : vec3(1.0, 1.0, 0.0));
  float px = max(coneShape.w, 0.001);
  vec3 snapped = coneShape.w > 0.0 ? mix(world, (floor(world / px) + 0.5) * px, across) : world;
  vec2 cell = an.y >= an.x && an.y >= an.z ? snapped.xz : (an.x >= an.z ? snapped.zy : snapped.xy);
  cell = coneShape.w > 0.0 ? floor(cell / px) : floor(gl_FragCoord.xy);

  vec3 toLamp = coneLamp.xyz - snapped;
  float dist = length(toLamp);
  vec3 l = toLamp / max(dist, 0.001);
  float cd = dot(-l, normalize(coneDir.xyz));
  float cone = smoothstep(coneDir.w, coneShape.y, cd);
  float fall = clamp(1.0 - dist / max(coneShape.x, 1.0), 0.0, 1.0);
  fall = fall * (2.0 - fall);
  // Facing, kept broad: a lamp at chest height meets the street at a grazing angle, and plain
  // Lambert would leave the floor at a third of the walls. Turned away still goes dark.
  float nl = dot(n, l);
  float facing = nl > 0.0 ? 0.65 + 0.35 * nl : clamp(0.65 + 2.0 * nl, 0.0, 1.0);
  float spill = (1.0 - smoothstep(0.0, max(coneSpill.x, 1.0), dist)) * coneSpill.y;
  float light = (cone * fall + spill) * facing;

  // Shadow: march from the texel towards the lamp through the depth map (fixed count, no break)
  float blocked = 0.0;
  if (coneLook.w > 0.0 && light > 0.0) {
    vec3 start = snapped + n * 1.5;
    const int STEPS = 12;
    // Stop short of the head: the holder's own figure stands there and must not shade the beam
    float reach = clamp(1.0 - coneExtra.y / max(dist, 1.0), 0.0, 1.0);
    for (int i = 1; i <= STEPS; i++) {
      float t = float(i) / float(STEPS) * reach;
      vec3 q = coneProject(mix(start, coneLamp.xyz, t));
      vec2 quv = clamp(q.xy, vec2(0.0), vec2(1.0));
      float zs = sceneDepth(quv);
      float onScreen = step(0.0, q.x) * step(q.x, 1.0) * step(0.0, q.y) * step(q.y, 1.0);
      float front = q.z - zs;
      blocked = max(blocked, onScreen * step(2.0, front) * step(front, coneSpill.z));
    }
  }
  light *= 1.0 - blocked * clamp(coneLook.w, 0.0, 1.0);
  light *= coneLamp.w;

  // Bands with an ordered dither on the texel grid
  float bands = coneShape.z;
  light = sqrt(clamp(light, 0.0, 1.0));
  float level = light;
  if (bands > 0.5) {
    float b = coneBayer4(cell);
    level = clamp(floor(light * bands + b) / bands, 0.0, 1.0);
  }
  vec3 tint = mix(coneEdge, coneCore, smoothstep(0.2, 0.9, level));
  float luma = dot(color, vec3(0.2126, 0.7152, 0.0722));
  float dark = mix(0.12, 1.0, 1.0 - smoothstep(coneLook.z * 0.3, coneLook.z, luma));
  // What it hits, brightened: the pixel's own colour scaled up (its texture and paint show), held
  // under a ceiling so a lit window does not blow out, and a floor so black still shows the beam
  vec3 lit = color + (min(color * coneLook.x, vec3(1.2)) + coneLook.y) * tint * level * dark;

  // The lamp's head: a small hard-edged glow where the lamp is in view
  if (coneSpill.w > 0.0) {
    vec3 h = coneProject(coneLamp.xyz);
    vec2 d = (uv - h.xy) / texelSize;
    float r = length(floor(d / 2.0) * 2.0);
    float seen = step(h.z - 6.0, sceneDepth(clamp(h.xy, vec2(0.0), vec2(1.0))));
    float glow = (1.0 - smoothstep(coneSpill.w * 0.4, coneSpill.w, r)) * seen * coneLamp.w;
    lit += coneCore * glow * 1.5;
  }
  if (coneExtra.x > 0.5) {
    if (coneExtra.x < 1.5) return vec3(level, light, cone * fall);
    if (coneExtra.x < 2.5) return n * 0.5 + 0.5;
    return vec3(blocked, cone * fall, 0.0);
  }
  return lit;
}
`;

const view = new Matrix();

/** Set the chunk's uniforms; `height` is the pass's height in pixels (for the flare's size). */
export function applyConeLight(effect: Effect, s: ConeLightSettings, viewMatrix: Matrix, height: number): void {
  view.copyFrom(viewMatrix);
  effect.setMatrix("coneView", view);
  const d = s.direction.lengthSquared() > 0 ? s.direction.normalizeToNew() : new Vector3(0, 0, 1);
  const outer = Math.max(0.01, s.outer);
  const inner = Math.min(Math.max(0, s.inner), outer - 0.005);
  effect.setFloat4("coneLamp", s.position.x, s.position.y, s.position.z, Math.max(0, s.strength));
  effect.setFloat4("coneDir", d.x, d.y, d.z, Math.cos(outer));
  effect.setFloat4(
    "coneShape",
    Math.max(1, s.range),
    Math.cos(inner),
    Math.max(0, Math.round(s.bands)),
    Math.max(0, s.pixel),
  );
  effect.setColor3("coneCore", s.coreColor);
  effect.setFloat4("coneExtra", s.debug ?? 0, Math.max(0, s.clearance), 0, 0);
  effect.setColor3("coneEdge", s.edgeColor);
  effect.setFloat4(
    "coneLook",
    Math.max(0, s.gain),
    Math.max(0, s.lift),
    Math.max(0.01, s.bright),
    Math.max(0, s.shadow),
  );
  effect.setFloat4(
    "coneSpill",
    Math.max(0, s.spill),
    Math.max(0, s.spillStrength),
    Math.max(4, s.thickness),
    Math.max(0, s.flare) * (height / 720),
  );
}
