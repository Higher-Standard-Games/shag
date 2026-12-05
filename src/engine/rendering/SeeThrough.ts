/**
 * See-through: a soft circle round a target (the player) where whatever
 * stands between the camera and the target is cut away, so a third-person
 * or isometric view never loses the target behind a wall or a roof. In the
 * cut, the hidden geometry is drawn back as ink lines over the scene, so the
 * walls and roofs still read as shapes.
 *
 * Two parts:
 * - a material plugin on the given meshes' materials discards, with an
 *   ordered dither that softens the circle's rim, every fragment inside the
 *   circle that is nearer the camera than the target and higher than the
 *   target's feet by `lift` (so the ground the target stands on stays);
 * - a depth pass of the same cut fragments, from which a post-process draws
 *   ink outlines (silhouettes and creases) and a faint wash inside the cut.
 *
 * Off by default: nothing is attached until `enabled` is set. `target` is
 * the point to keep in view (Babylon axes), for example the player's feet.
 */

import type { Camera } from "@babylonjs/core/Cameras/camera";
import { Constants } from "@babylonjs/core/Engines/constants";
import { Effect } from "@babylonjs/core/Materials/effect";
import type { Material } from "@babylonjs/core/Materials/material";
import { MaterialDefines } from "@babylonjs/core/Materials/materialDefines";
import { MaterialPluginBase } from "@babylonjs/core/Materials/materialPluginBase";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage";
import { ShaderMaterial } from "@babylonjs/core/Materials/shaderMaterial";
import { RenderTargetTexture } from "@babylonjs/core/Materials/Textures/renderTargetTexture";
import type { UniformBuffer } from "@babylonjs/core/Materials/uniformBuffer";
import { Color3, Color4 } from "@babylonjs/core/Maths/math.color";
import { Matrix, Vector2, Vector3, Vector4 } from "@babylonjs/core/Maths/math.vector";
import { Viewport } from "@babylonjs/core/Maths/math.viewport";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import type { Observer } from "@babylonjs/core/Misc/observable";
import { PostProcess } from "@babylonjs/core/PostProcesses/postProcess";
import type { Scene } from "@babylonjs/core/scene";
import { WORLD_POSITION_VERTEX } from "./WorldVertex";

/** The cut, shared by the plugin, the depth pass and the ink pass. */
interface CutState {
  /** Target x, y, z (Babylon axes) and its distance from the camera. */
  target: Vector4;
  /** Circle centre on screen (pixels, origin bottom left) and radius (pixels). */
  circle: Vector3;
  /** Render height in pixels (WebGPU's fragment origin is the top left). */
  height: number;
  /** x lift above the target's feet, y margin nearer than the target, z rim softness (0..1). */
  params: Vector3;
  /** Colour of the cut's section (rgb) and 1 to paint it, 0 not to. */
  cap: Vector4;
  /** x 1 to cut only inside the blocker boxes, y share of their fragments kept (see-through, not cut away). */
  mode: Vector4;
  /** Blocker boxes: min xyz with w its fade (0..1), then max xyz; BLOCKER_SLOTS pairs. */
  boxes: Vector4[];
  on: boolean;
}

/** How many blocker boxes the shaders take. */
export const BLOCKER_SLOTS = 8;
const BOX_NAMES = Array.from({ length: BLOCKER_SLOTS * 2 }, (_, i) => `seeBox${i}`);
const BOX_GLSL = `uniform vec4 seeMode;\n${BOX_NAMES.map((n) => `uniform vec4 ${n};`).join("\n")}\n`;

const BLOCK_GLSL = `
float seeInBox(vec3 p, vec4 a, vec4 b) {
  return (p.x >= a.x && p.y >= a.y && p.z >= a.z && p.x <= b.x && p.y <= b.y && p.z <= b.z) ? a.w : 0.0;
}
float seeBlocked(vec3 p) {
  float f = 0.0;
${Array.from({ length: BLOCKER_SLOTS }, (_, i) => `  f = max(f, seeInBox(p, seeBox${i * 2}, seeBox${i * 2 + 1}));`).join("\n")}
  return f;
}
`;

const CUT_GLSL = `${BLOCK_GLSL}
bool seeThroughCut(vec3 world, vec3 eye, vec2 fragCoord, out float rim) {
  rim = 0.0;
  vec2 d = (fragCoord - seeCircle.xy) / max(seeCircle.z, 1.0);
  float r = length(d);
  if (r >= 1.0 || world.y < seeTarget.y + seeParams.x) return false;
  if (distance(world, eye) > seeTarget.w - seeParams.y) return false;
  rim = smoothstep(1.0 - seeParams.z, 1.0, r);
  if (seeMode.x > 0.5) {
    // Only what blocks the target, by its fade, and a share kept: see-through, not cut away
    float f = seeBlocked(world);
    if (f <= 0.0) return false;
    rim = 1.0 - (1.0 - rim) * f * (1.0 - seeMode.y);
  }
  return true;
}
`;

const BAYER = `
float seeBayer(vec2 p) {
  int x = int(mod(p.x, 4.0));
  int y = int(mod(p.y, 4.0));
  int i = x + y * 4;
  float m[16] = float[16](0.0, 8.0, 2.0, 10.0, 12.0, 4.0, 14.0, 6.0, 3.0, 11.0, 1.0, 9.0, 15.0, 7.0, 13.0, 5.0);
  return (m[i] + 0.5) / 16.0;
}
`;

/** World-position varyings a ShaderMaterial's fragment shader may carry, in order of preference. */
const WORLD_VARYINGS = ["vPositionW", "vWorld", "vAtmWorld", "vWorldPos", "vPositionWorld"];

/**
 * A ShaderMaterial's fragment shader with the cut added, or null if it has no
 * world-position varying to cut by. The cut is decided at the start and the
 * discard comes at the end of main(), after every texture sample (WebGPU
 * samples only in uniform control flow).
 */
function cutFragment(source: string): string | null {
  const world = WORLD_VARYINGS.find((name) => new RegExp(`varying\\s+(highp\\s+)?vec3\\s+${name}\\s*;`).test(source));
  const main = /void\s+main\s*\(\s*(void)?\s*\)\s*\{/.exec(source);
  const end = source.lastIndexOf("}");
  if (!world || !main || end < main.index) return null;
  const head = `uniform vec4 seeTarget;
uniform vec3 seeCircle;
uniform vec3 seeParams;
uniform vec3 seeEye;
uniform float seeFlip;
${BOX_GLSL}${CUT_GLSL}${BAYER}`;
  const begin = `
  vec2 seeFrag = seeFlip > 0.0 ? vec2(gl_FragCoord.x, seeFlip - gl_FragCoord.y) : gl_FragCoord.xy;
  float seeRim;
  bool seeCutNow = seeThroughCut(${world}, seeEye, seeFrag, seeRim) && seeRim < seeBayer(seeFrag);
`;
  const at = main.index + main[0].length;
  return `${source.slice(0, main.index)}${head}${source.slice(main.index, at)}${begin}${source.slice(at, end)}  if (seeCutNow) discard;\n${source.slice(end)}`;
}

/** A ShaderMaterial given the cut: its own shader path and uniforms, to put back when the cut goes off. */
interface CutShader {
  material: ShaderMaterial;
  path: unknown;
  uniforms: string[];
}

const SEE_SHADER_UNIFORMS = ["seeTarget", "seeCircle", "seeParams", "seeEye", "seeFlip", "seeMode", ...BOX_NAMES];

class SeeThroughDefines extends MaterialDefines {
  SEE_THROUGH = false;
  SEE_CAP = false;
}

/** Cuts the material's fragments inside the circle (see the module comment). */
export class SeeThroughPlugin extends MaterialPluginBase {
  static readonly NAME = "SeeThrough";

  /**
   * `capped`: the material draws its back faces while the cut is on, and the
   * ones inside the circle that the cut lays bare are painted the section
   * colour (StandardMaterial only); all others are discarded.
   */
  constructor(
    material: Material,
    private readonly state: CutState,
    private readonly capped = false,
  ) {
    super(material, SeeThroughPlugin.NAME, 50, { SEE_THROUGH: false, SEE_CAP: false }, true, false);
    this._enable(true);
  }

  override getClassName(): string {
    return "SeeThroughPlugin";
  }

  override isCompatible(language: ShaderLanguage): boolean {
    return language === ShaderLanguage.GLSL || language === ShaderLanguage.WGSL;
  }

  override prepareDefines(defines: MaterialDefines & Partial<SeeThroughDefines>): void {
    defines.SEE_THROUGH = this.state.on;
    defines.SEE_CAP = this.state.on && this.capped;
  }

  override getUniforms(language?: ShaderLanguage) {
    return {
      ubo: [
        { name: "seeTarget", size: 4, type: "vec4" },
        { name: "seeCircle", size: 3, type: "vec3" },
        { name: "seeParams", size: 3, type: "vec3" },
        { name: "seeHeight", size: 1, type: "float" },
        { name: "seeCap", size: 4, type: "vec4" },
        { name: "seeMode", size: 4, type: "vec4" },
        ...BOX_NAMES.map((name) => ({ name, size: 4, type: "vec4" })),
      ],
      fragment:
        language === ShaderLanguage.WGSL
          ? ""
          : `uniform vec4 seeTarget;\nuniform vec3 seeCircle;\nuniform vec3 seeParams;\nuniform float seeHeight;\nuniform vec4 seeCap;\n${BOX_GLSL}`,
    };
  }

  override bindForSubMesh(buffer: UniformBuffer): void {
    buffer.updateVector4("seeTarget", this.state.target);
    buffer.updateVector3("seeCircle", this.state.circle);
    buffer.updateVector3("seeParams", this.state.params);
    buffer.updateFloat("seeHeight", this.state.height);
    buffer.updateVector4("seeCap", this.state.cap);
    buffer.updateVector4("seeMode", this.state.mode);
    for (let i = 0; i < BOX_NAMES.length; i++) buffer.updateVector4(BOX_NAMES[i], this.state.boxes[i]);
  }

  override getCustomCode(shaderType: string, language?: ShaderLanguage): Record<string, string> | null {
    if (shaderType !== "fragment") return null;
    if (language === ShaderLanguage.WGSL) {
      return {
        CUSTOM_FRAGMENT_DEFINITIONS: `#ifdef SEE_THROUGH
fn seeBayer(p: vec2f) -> f32 {
  let x = i32(p.x) % 4;
  let y = i32(p.y) % 4;
  var m = array<f32, 16>(0.0, 8.0, 2.0, 10.0, 12.0, 4.0, 14.0, 6.0, 3.0, 11.0, 1.0, 9.0, 15.0, 7.0, 13.0, 5.0);
  return (m[x + y * 4] + 0.5) / 16.0;
}
fn seeInBox(p: vec3f, a: vec4f, b: vec4f) -> f32 {
  if (all(p >= a.xyz) && all(p <= b.xyz)) { return a.w; }
  return 0.0;
}
#endif
`,
        CUSTOM_FRAGMENT_MAIN_BEGIN: `
#ifdef SEE_THROUGH
var seeCapOn: f32 = 0.0;
{
  // Fragment position with the origin at the bottom left, as the circle is given
  let seeFrag = vec2f(fragmentInputs.position.x, uniforms.seeHeight - fragmentInputs.position.y);
  let seeD = (seeFrag - uniforms.seeCircle.xy) / max(uniforms.seeCircle.z, 1.0);
  let seeR = length(seeD);
  let seeWorld = fragmentInputs.vPositionW;
  var seeCut = false;
  if (seeR < 1.0 && seeWorld.y >= uniforms.seeTarget.y + uniforms.seeParams.x &&
      distance(seeWorld, scene.vEyePosition.xyz) <= uniforms.seeTarget.w - uniforms.seeParams.y) {
    var seeRim = smoothstep(1.0 - uniforms.seeParams.z, 1.0, seeR);
    var seeF = 1.0;
    if (uniforms.seeMode.x > 0.5) {
      seeF = 0.0;
${Array.from({ length: BLOCKER_SLOTS }, (_, i) => `      seeF = max(seeF, seeInBox(seeWorld, uniforms.seeBox${i * 2}, uniforms.seeBox${i * 2 + 1}));`).join("\n")}
      seeRim = 1.0 - (1.0 - seeRim) * seeF * (1.0 - uniforms.seeMode.y);
    }
    seeCut = seeF > 0.0 && seeRim < seeBayer(seeFrag);
  }
#if defined(SEE_CAP) && defined(NORMAL)
  // A back face shows only where the cut lays the inside bare: the section
  if (!seeCut && dot(fragmentInputs.vNormalW, scene.vEyePosition.xyz - seeWorld) < 0.0) {
    seeCut = seeR >= 1.0 || uniforms.seeCap.w < 0.5;
    seeCapOn = 1.0;
  }
#endif
  if (seeCut) {
    discard;
  }
}
#endif
`,
        CUSTOM_FRAGMENT_BEFORE_FRAGCOLOR: `
#ifdef SEE_THROUGH
if (seeCapOn > 0.5) {
  color = vec4f(uniforms.seeCap.rgb, 1.0);
}
#endif
`,
      };
    }
    return {
      CUSTOM_FRAGMENT_DEFINITIONS: `#ifdef SEE_THROUGH\n${CUT_GLSL}${BAYER}#endif\n`,
      CUSTOM_FRAGMENT_MAIN_BEGIN: `
#ifdef SEE_THROUGH
float seeCapOn = 0.0;
{
  float seeRim;
  bool seeCut = seeThroughCut(vPositionW, vEyePosition.xyz, gl_FragCoord.xy, seeRim) && seeRim < seeBayer(gl_FragCoord.xy);
#if defined(SEE_CAP) && defined(NORMAL)
  // A back face shows only where the cut lays the inside bare: the section
  if (!seeCut && dot(vNormalW, vEyePosition.xyz - vPositionW) < 0.0) {
    seeCut = length((gl_FragCoord.xy - seeCircle.xy) / max(seeCircle.z, 1.0)) >= 1.0 || seeCap.w < 0.5;
    seeCapOn = 1.0;
  }
#endif
  if (seeCut) discard;
}
#endif
`,
      CUSTOM_FRAGMENT_BEFORE_FRAGCOLOR: `
#ifdef SEE_THROUGH
if (seeCapOn > 0.5) color = vec4(seeCap.rgb, 1.0);
#endif
`,
    };
  }
}

const GHOST_VERTEX = WORLD_POSITION_VERTEX;

const GHOST_FRAGMENT = `
precision highp float;
varying vec3 vWorld;
uniform vec3 eye;
uniform vec4 seeTarget;
uniform vec3 seeCircle;
uniform vec3 seeParams;
uniform vec2 scale;
// The target's height in pixels on WebGPU (its fragment origin is the top left), else 0
uniform float flipHeight;
${BOX_GLSL}${CUT_GLSL}
void main(void) {
  float rim;
  vec2 fc = gl_FragCoord.xy;
  if (flipHeight > 0.0) fc.y = flipHeight - fc.y;
  // The depth pass may be smaller than the screen: compare in screen pixels
  if (!seeThroughCut(vWorld, eye, fc * scale, rim)) discard;
  gl_FragColor = vec4(distance(vWorld, eye), rim, 0.0, 1.0);
}
`;

/** Camera-space Z, as Babylon's DepthRenderer stores it, with the cut taken out. */
const DEPTH_VERTEX = `
precision highp float;
attribute vec3 position;
uniform mat4 world;
uniform mat4 view;
uniform mat4 viewProjection;
varying vec3 vWorld;
varying float vViewZ;
void main(void) {
  vec4 w = world * vec4(position, 1.0);
  vWorld = w.xyz;
  vViewZ = (view * w).z;
  gl_Position = viewProjection * w;
}
`;

const DEPTH_FRAGMENT = `
precision highp float;
varying vec3 vWorld;
varying float vViewZ;
uniform vec3 eye;
uniform vec4 seeTarget;
uniform vec3 seeCircle;
uniform vec3 seeParams;
uniform vec2 scale;
uniform float flipHeight;
${BOX_GLSL}${CUT_GLSL}${BAYER}
void main(void) {
  float rim;
  vec2 fc = gl_FragCoord.xy;
  if (flipHeight > 0.0) fc.y = flipHeight - fc.y;
  vec2 p = fc * scale;
  if (seeThroughCut(vWorld, eye, p, rim) && rim < seeBayer(p)) discard;
  gl_FragColor = vec4(vViewZ, 0.0, 0.0, 1.0);
}
`;

const INK_FRAGMENT = `
precision highp float;
varying vec2 vUV;
uniform sampler2D textureSampler;
uniform sampler2D ghostSampler;
uniform vec2 texel;
// x silhouette step (world units), y crease (share of the depth), z line opacity, w wash opacity
uniform vec4 ink;
uniform vec3 inkColor;
void main(void) {
  // Every sample up front: WebGPU allows texture sampling only in uniform control flow
  vec4 color = texture2D(textureSampler, vUV);
  vec4 here = texture2D(ghostSampler, vUV);
  vec2 sl = texture2D(ghostSampler, vUV - vec2(texel.x, 0.0)).rg;
  vec2 sr = texture2D(ghostSampler, vUV + vec2(texel.x, 0.0)).rg;
  vec2 sd = texture2D(ghostSampler, vUV - vec2(0.0, texel.y)).rg;
  vec2 su = texture2D(ghostSampler, vUV + vec2(0.0, texel.y)).rg;
  float c = here.r;
  float l = sl.x;
  float r = sr.x;
  float d = sd.x;
  float u = su.x;
  float line = 0.0;
  float rim = here.g;
  if (c <= 0.0) {
    // Outside the cut shapes: a silhouette where a neighbour is inside
    float near = max(max(l, r), max(d, u));
    if (near > 0.0) {
      line = 1.0;
      rim = max(max(sl.y, sr.y), max(sd.y, su.y));
    }
  } else {
    // Inside: a step in depth (one shape in front of another) or a crease (a corner, an edge)
    float lx = l > 0.0 ? l : c;
    float rx = r > 0.0 ? r : c;
    float dy = d > 0.0 ? d : c;
    float uy = u > 0.0 ? u : c;
    float depthStep = max(max(c - lx, c - rx), max(c - dy, c - uy));
    float bendX = abs(1.0 / lx + 1.0 / rx - 2.0 / c) * c;
    float bendY = abs(1.0 / dy + 1.0 / uy - 2.0 / c) * c;
    if (depthStep > ink.x || max(bendX, bendY) > ink.y) line = 1.0;
  }
  float fade = 1.0 - rim;
  vec3 outColor = color.rgb;
  if (c > 0.0) outColor = mix(outColor, inkColor, ink.w * fade);
  outColor = mix(outColor, inkColor, line * ink.z * fade);
  gl_FragColor = vec4(outColor, color.a);
}
`;

export interface SeeThroughSettings {
  /** Circle radius, as a share of the screen's height. */
  radius: number;
  /** Rim softness, 0 (hard) .. 1 (fades from the centre). */
  softness: number;
  /** Height above the target's feet below which nothing is cut (world units). */
  lift: number;
  /** How much nearer than the target a surface must be to be cut (world units). */
  margin: number;
  /** Ink: line and wash opacity, colour, silhouette step and crease threshold. */
  lineOpacity: number;
  washOpacity: number;
  inkColor: Color3;
  step: number;
  crease: number;
  /** The depth pass's size as a share of the screen. */
  depthScale: number;
  /**
   * Paint what the cut lays bare (the insides of solid buildings, which
   * have no faces) in `capColor`, instead of showing through to the void.
   * Draws the cut materials' back faces while on.
   */
  cap: boolean;
  capColor: Color3;
  /**
   * Draw the cut shapes back as ink (lines and wash). Off skips the pass
   * that renders the cut world a second time, the see-through's main cost.
   */
  outlines: boolean;
  /**
   * With blockers set: the share of a blocker's fragments kept inside the
   * circle (0 cuts it away, 0.3 leaves it faintly there, as screen-door
   * transparency).
   */
  keep: number;
}

export interface SeeThroughBlocker {
  min: Vector3;
  max: Vector3;
  fade: number;
}

export class SeeThrough {
  readonly settings: SeeThroughSettings = {
    radius: 0.26,
    softness: 0.15,
    lift: 12,
    margin: 24,
    lineOpacity: 0.85,
    washOpacity: 0.12,
    inkColor: new Color3(0.06, 0.05, 0.09),
    step: 24,
    crease: 0.004,
    depthScale: 0.5,
    cap: false,
    outlines: true,
    capColor: new Color3(0.11, 0.09, 0.12),
    keep: 0.3,
  };
  /**
   * Boxes (Babylon axes) of what blocks the view of the target, each with a
   * fade 0..1; while set, only fragments inside them are made see-through
   * (at most BLOCKER_SLOTS; an empty list cuts nothing). Null cuts whatever
   * is between, as before.
   */
  blockers: SeeThroughBlocker[] | null = null;
  /** The point to keep in view (Babylon axes), e.g. the player's feet; null cuts nothing. */
  target: Vector3 | null = null;
  private readonly state: CutState = {
    target: new Vector4(),
    circle: new Vector3(),
    height: 1,
    params: new Vector3(),
    cap: new Vector4(),
    mode: new Vector4(),
    boxes: BOX_NAMES.map(() => new Vector4()),
    on: false,
  };
  private readonly plugins: SeeThroughPlugin[] = [];
  private readonly thawed = new Set<Material>();
  /** The materials that carry the plugin. */
  private readonly cutMaterials = new Set<Material>();
  /** Materials whose back faces are drawn for the section, and their own culling. */
  private readonly culling = new Map<Material, boolean>();
  private readonly capped = new Set<Material>();
  /** ShaderMaterials cut by a copy of their own shader (see cutFragment). */
  private readonly shaders = new Map<ShaderMaterial, CutShader>();
  private meshes: AbstractMesh[] = [];
  private ghost: RenderTargetTexture | null = null;
  private ghostMaterial: ShaderMaterial | null = null;
  private depthMaterial: ShaderMaterial | null = null;
  /** Depth maps that should not see the cut either (for example the scene depth mist and ink read). */
  private readonly depthMaps = new Set<RenderTargetTexture>();
  private inkPass: PostProcess | null = null;
  private observer: Observer<Scene> | null = null;
  private on = false;
  private readonly projected = new Vector3();

  constructor(
    private readonly scene: Scene,
    private readonly camera: Camera,
  ) {}

  get enabled(): boolean {
    return this.on;
  }

  set enabled(value: boolean) {
    if (value === this.on) return;
    this.on = value;
    if (value) this.attach();
    else this.detach();
  }

  private writeBoxes(): void {
    const boxes = this.state.boxes;
    const list = this.blockers ?? [];
    for (let i = 0; i < BLOCKER_SLOTS; i++) {
      const b = list[i];
      if (b) {
        boxes[i * 2].set(b.min.x, b.min.y, b.min.z, b.fade);
        boxes[i * 2 + 1].set(b.max.x, b.max.y, b.max.z, 0);
      } else {
        boxes[i * 2].set(1, 1, 1, 0);
        boxes[i * 2 + 1].set(0, 0, 0, 0);
      }
    }
  }

  /** The blocker fade at a world point (0 outside every box). */
  private blockedAt(world: Vector3): number {
    let f = 0;
    for (const b of this.blockers ?? []) {
      if (
        world.x >= b.min.x &&
        world.y >= b.min.y &&
        world.z >= b.min.z &&
        world.x <= b.max.x &&
        world.y <= b.max.y &&
        world.z <= b.max.z
      )
        f = Math.max(f, b.fade);
    }
    return f;
  }

  /**
   * Whether a world point is cut away this frame, by the same test as the
   * shaders (without the rim's dither): so a click can go through what the
   * player cannot see to the ground behind it.
   */
  cuts(world: Vector3): boolean {
    if (!this.on || !this.target) return false;
    const engine = this.scene.getEngine();
    const width = engine.getRenderWidth();
    const height = engine.getRenderHeight();
    const p = Vector3.Project(
      world,
      Matrix.IdentityReadOnly,
      this.scene.getTransformMatrix(),
      new Viewport(0, 0, width, height),
    );
    const c = this.state.circle;
    const r = Math.hypot(p.x - c.x, height - p.y - c.y) / Math.max(c.z, 1);
    const s = this.settings;
    if (r >= 1 || world.y < this.target.y + s.lift) return false;
    if (Vector3.Distance(world, this.camera.globalPosition) > this.state.target.w - s.margin) return false;
    // A blocker made see-through counts as cut once it is mostly faded in
    return this.blockers === null || this.blockedAt(world) > 0.5;
  }

  /** The meshes that can be cut (walls, roofs: the world). Call again when the world changes. */
  setMeshes(meshes: AbstractMesh[]): void {
    const was = this.on;
    // More meshes while the cut is on (neighbour tiles joining the map): taken
    // in place. Rebuilding the passes would put a new ink pass in the camera's
    // chain and new materials in the depth maps, which on WebGPU (render
    // bundles recorded for the old ones) left the scene depth frozen: mist and
    // the fight spotlight then read an old frame's depth
    const next = new Set(meshes);
    if (was && this.meshes.every((mesh) => mesh.isDisposed() || next.has(mesh))) {
      const before = new Set(this.meshes);
      const added = meshes.filter((mesh) => !before.has(mesh));
      this.meshes = meshes;
      if (this.ghost) {
        this.ghost.renderList = this.meshes;
        if (this.ghostMaterial) for (const mesh of added) this.ghost.setMaterialForRendering(mesh, this.ghostMaterial);
      }
      if (this.depthMaterial) {
        for (const map of this.depthMaps) {
          if (map.getScene()) for (const mesh of added) map.setMaterialForRendering(mesh, this.depthMaterial);
        }
      }
      this.adopt();
      this.adoptShaders();
      for (const plugin of this.plugins) plugin.markAllDefinesAsDirty();
      for (const material of this.cutMaterials) material.markDirty(true);
      return;
    }
    if (was) this.detach();
    this.meshes = meshes;
    if (was) this.attach();
  }

  /**
   * Put the plugin on the meshes' materials that lack it. Run again now and
   * then: other passes may swap a mesh's material after the map loads.
   */
  private adopt(): void {
    const materials = new Set<Material>();
    // Plugins hook into Babylon's own materials only (not ShaderMaterial)
    for (const mesh of this.meshes) {
      const name = mesh.material?.getClassName();
      if (mesh.material && (name === "StandardMaterial" || name === "PBRMaterial")) materials.add(mesh.material);
    }
    for (const material of materials) {
      // A frozen material would not rebind the circle each frame, nor see its
      // defines change: thawed while the cut is on (again on each attach, as
      // detach freezes it back)
      if (material.isFrozen && this.cutMaterials.has(material)) {
        material.unfreeze();
        this.thawed.add(material);
        material.markDirty(true);
      }
      if (material.pluginManager?.getPlugin(SeeThroughPlugin.NAME)) continue;
      if (material.isFrozen) {
        material.unfreeze();
        this.thawed.add(material);
      }
      const capped = this.settings.cap && material.getClassName() === "StandardMaterial";
      if (capped) this.capped.add(material);
      const plugin = new SeeThroughPlugin(material, this.state, capped);
      this.plugins.push(plugin);
      this.cutMaterials.add(material);
      plugin.markAllDefinesAsDirty();
      material.markDirty(true);
    }
    if (this.state.on) this.adoptShaders();
    for (const material of this.capped) {
      if (this.culling.has(material)) continue;
      this.culling.set(material, material.backFaceCulling);
      material.backFaceCulling = false;
    }
  }

  /** Give the meshes' ShaderMaterials (glow surfaces) the cut, through a copy of their shader. */
  private adoptShaders(): void {
    for (const mesh of this.meshes) {
      const material = mesh.material;
      if (!(material instanceof ShaderMaterial) || this.shaders.has(material)) continue;
      const path = material.shaderPath as unknown;
      const name =
        typeof path === "string" ? path : (path as { fragment?: string; fragmentElement?: string })?.fragment;
      const source = name ? (Effect.ShadersStore[`${name}FragmentShader`] as string | undefined) : undefined;
      const cut = source ? cutFragment(source) : null;
      const vertex = typeof path === "string" ? path : (path as { vertex?: string })?.vertex;
      if (!name || !cut || !vertex) {
        // Not cut, but not tried again either
        this.shaders.set(material, { material, path, uniforms: material.options.uniforms });
        continue;
      }
      Effect.ShadersStore[`${name}SeeFragmentShader`] = cut;
      const uniforms = material.options.uniforms;
      this.shaders.set(material, { material, path, uniforms });
      material.options.uniforms = [...uniforms, ...SEE_SHADER_UNIFORMS];
      material.shaderPath = { vertex, fragment: `${name}See` };
      material.resetDrawCache();
      this.bindShader(material);
    }
  }

  private bindShader(material: ShaderMaterial): void {
    if (material.shaderPath === this.shaders.get(material)?.path) return;
    const engine = this.scene.getEngine();
    material.setVector4("seeTarget", this.state.target);
    material.setVector3("seeCircle", this.state.circle);
    material.setVector3("seeParams", this.state.params);
    material.setVector3("seeEye", this.camera.globalPosition);
    material.setFloat("seeFlip", engine.isWebGPU ? engine.getRenderHeight() : 0);
    material.setVector4("seeMode", this.state.mode);
    for (let i = 0; i < BOX_NAMES.length; i++) material.setVector4(BOX_NAMES[i], this.state.boxes[i]);
  }

  private restoreShaders(): void {
    for (const { material, path, uniforms } of this.shaders.values()) {
      if (material.shaderPath === path) continue;
      material.shaderPath = path as ShaderMaterial["shaderPath"];
      material.options.uniforms = uniforms;
      material.resetDrawCache();
    }
    this.shaders.clear();
  }

  private attach(): void {
    this.adopt();
    let frame = 0;

    const engine = this.scene.getEngine();
    const size = () => ({
      width: Math.max(1, Math.round(engine.getRenderWidth() * this.settings.depthScale)),
      height: Math.max(1, Math.round(engine.getRenderHeight() * this.settings.depthScale)),
    });
    Effect.ShadersStore.seeGhostVertexShader = GHOST_VERTEX;
    Effect.ShadersStore.seeGhostFragmentShader = GHOST_FRAGMENT;
    Effect.ShadersStore.seeInkFragmentShader = INK_FRAGMENT;
    Effect.ShadersStore.seeDepthVertexShader = DEPTH_VERTEX;
    Effect.ShadersStore.seeDepthFragmentShader = DEPTH_FRAGMENT;
    const depthMaterial = new ShaderMaterial(
      "seeDepth",
      this.scene,
      { vertex: "seeDepth", fragment: "seeDepth" },
      {
        attributes: ["position"],
        uniforms: [
          "world",
          "view",
          "viewProjection",
          "eye",
          "seeTarget",
          "seeCircle",
          "seeParams",
          "scale",
          "flipHeight",
          "seeMode",
          ...BOX_NAMES,
        ],
      },
    );
    this.depthMaterial = depthMaterial;
    for (const map of this.depthMaps) this.overrideDepth(map);
    const ghostMaterial = new ShaderMaterial(
      "seeGhost",
      this.scene,
      { vertex: "seeGhost", fragment: "seeGhost" },
      {
        attributes: ["position"],
        uniforms: [
          "world",
          "viewProjection",
          "eye",
          "seeTarget",
          "seeCircle",
          "seeParams",
          "scale",
          "flipHeight",
          "seeMode",
          ...BOX_NAMES,
        ],
      },
    );
    ghostMaterial.backFaceCulling = false;
    this.ghostMaterial = ghostMaterial;
    const ghost = new RenderTargetTexture("seeGhost", size(), this.scene, {
      generateMipMaps: false,
      type: Constants.TEXTURETYPE_FLOAT,
      samplingMode: Constants.TEXTURE_NEAREST_SAMPLINGMODE,
      format: Constants.TEXTUREFORMAT_RG,
    });
    ghost.activeCamera = this.camera;
    ghost.clearColor = new Color4(0, 0, 0, 0);
    ghost.renderList = this.meshes;
    for (const mesh of this.meshes) ghost.setMaterialForRendering(mesh, ghostMaterial);
    this.scene.customRenderTargets.push(ghost);
    this.ghost = ghost;

    const ink = new PostProcess(
      "seeInk",
      "seeInk",
      ["texel", "ink", "inkColor"],
      ["ghostSampler"],
      1,
      this.camera,
      Constants.TEXTURE_NEAREST_SAMPLINGMODE,
      engine,
      false,
      null,
      // Half float, as the HDR passes before it: when those are switched off
      // the scene draws straight into this pass, and WebGPU's cached draws
      // were recorded for a half-float target
      Constants.TEXTURETYPE_HALF_FLOAT,
    );
    ink.onApply = (effect) => {
      const s = this.settings;
      effect.setTexture("ghostSampler", ghost);
      const { width, height } = ghost.getSize();
      effect.setFloat2("texel", 1 / width, 1 / height);
      const show = this.target && s.outlines ? 1 : 0;
      effect.setFloat4("ink", s.step, s.crease, s.lineOpacity * show, s.washOpacity * show);
      effect.setColor3("inkColor", s.inkColor);
    };
    this.inkPass = ink;

    this.observer = this.scene.onBeforeRenderObservable.add(() => {
      if (++frame % 60 === 0) this.adopt();
      // The ghost pass only while outlines are drawn (the ink pass stays in
      // the camera's chain: changing the chain breaks WebGPU's cached draws)
      const targets = this.scene.customRenderTargets;
      const at = targets.indexOf(ghost);
      if (this.settings.outlines && at < 0) targets.push(ghost);
      else if (!this.settings.outlines && at >= 0) targets.splice(at, 1);
      const target = this.target;
      const s = this.settings;
      const width = engine.getRenderWidth();
      const height = engine.getRenderHeight();
      const wanted = size();
      const now = ghost.getSize();
      if (now.width !== wanted.width || now.height !== wanted.height) ghost.resize(wanted);
      if (!target) {
        this.state.circle.set(-1e6, -1e6, 1);
        return;
      }
      const eye = this.camera.globalPosition;
      // The circle sits round the target's middle, a little above the feet
      const middle = target.add(new Vector3(0, s.lift * 2, 0));
      Vector3.ProjectToRef(
        middle,
        Matrix.IdentityReadOnly,
        this.scene.getTransformMatrix(),
        new Viewport(0, 0, width, height),
        this.projected,
      );
      this.state.target.set(target.x, target.y, target.z, Vector3.Distance(eye, target));
      this.state.circle.set(this.projected.x, height - this.projected.y, s.radius * height);
      this.state.height = height;
      this.state.params.set(s.lift, s.margin, s.softness);
      // Blockers are made see-through, not cut open: no section then
      const blockers = this.blockers !== null;
      this.state.cap.set(s.capColor.r, s.capColor.g, s.capColor.b, s.cap && !blockers ? 1 : 0);
      this.state.mode.set(blockers ? 1 : 0, s.keep, 0, 0);
      this.writeBoxes();
      const setBoxes = (material: ShaderMaterial) => {
        material.setVector4("seeMode", this.state.mode);
        for (let i = 0; i < BOX_NAMES.length; i++) material.setVector4(BOX_NAMES[i], this.state.boxes[i]);
      };
      setBoxes(ghostMaterial);
      setBoxes(depthMaterial);
      ghostMaterial.setVector3("eye", eye);
      ghostMaterial.setVector4("seeTarget", this.state.target);
      ghostMaterial.setVector3("seeCircle", this.state.circle);
      ghostMaterial.setVector3("seeParams", this.state.params);
      ghostMaterial.setVector2("scale", new Vector2(width / ghost.getSize().width, height / ghost.getSize().height));
      const webgpu = engine.isWebGPU;
      ghostMaterial.setFloat("flipHeight", webgpu ? ghost.getSize().height : 0);
      for (const map of this.depthMaps) {
        if (map.getScene() === null) this.depthMaps.delete(map);
      }
      depthMaterial.setVector3("eye", eye);
      depthMaterial.setVector4("seeTarget", this.state.target);
      depthMaterial.setVector3("seeCircle", this.state.circle);
      depthMaterial.setVector3("seeParams", this.state.params);
      const first = this.depthMaps.values().next().value as RenderTargetTexture | undefined;
      const depthSize = first?.getSize();
      depthMaterial.setVector2(
        "scale",
        depthSize ? new Vector2(width / depthSize.width, height / depthSize.height) : new Vector2(1, 1),
      );
      depthMaterial.setFloat("flipHeight", webgpu && depthSize ? depthSize.height : 0);
      for (const material of this.shaders.keys()) this.bindShader(material);
    });
    this.state.on = true;
    this.adoptShaders();
    for (const plugin of this.plugins) plugin.markAllDefinesAsDirty();
    for (const material of this.cutMaterials) material.markDirty(true);
  }

  /**
   * Cut the same shapes out of a depth map that other passes read (mist, depth
   * of field, outlines), so they see what is behind the cut. The map must
   * store camera-space Z (Babylon's DepthRenderer with storeCameraSpaceZ).
   * Call again if the map is made anew.
   */
  cutDepth(map: RenderTargetTexture | null): void {
    if (!map || this.depthMaps.has(map)) return;
    this.depthMaps.add(map);
    if (this.on) this.overrideDepth(map);
  }

  private overrideDepth(map: RenderTargetTexture): void {
    if (!this.depthMaterial) return;
    for (const mesh of this.meshes) map.setMaterialForRendering(mesh, this.depthMaterial);
  }

  private detach(): void {
    this.state.on = false;
    for (const map of this.depthMaps) {
      if (map.getScene()) for (const mesh of this.meshes) map.setMaterialForRendering(mesh, undefined);
    }
    this.depthMaterial?.dispose();
    this.depthMaterial = null;
    // Every surface, drawn this frame or not, must drop the cut's shader: a
    // frozen material skips its define check on a mesh it drew before, so the
    // section (back faces painted flat) would stay on the meshes off screen
    // now. markDirty(true) clears that per mesh, frozen or not.
    for (const [material, culling] of this.culling) material.backFaceCulling = culling;
    for (const plugin of this.plugins) {
      plugin.markAllDefinesAsDirty();
    }
    for (const material of this.cutMaterials) material.markDirty(true);
    this.restoreShaders();
    this.culling.clear();
    if (this.observer) this.scene.onBeforeRenderObservable.remove(this.observer);
    this.observer = null;
    if (this.ghost) {
      const index = this.scene.customRenderTargets.indexOf(this.ghost);
      if (index >= 0) this.scene.customRenderTargets.splice(index, 1);
      this.ghost.dispose();
    }
    this.ghost = null;
    this.ghostMaterial?.dispose();
    this.ghostMaterial = null;
    this.inkPass?.dispose(this.camera);
    this.inkPass = null;
    for (const material of this.thawed) {
      this.scene.onAfterRenderObservable.addOnce(() => {
        if (this.on || material.isFrozen) return;
        material.freeze();
        material.markDirty(true);
      });
    }
    this.thawed.clear();
  }

  dispose(): void {
    this.enabled = false;
    this.depthMaps.clear();
    this.capped.clear();
    this.meshes = [];
  }
}
