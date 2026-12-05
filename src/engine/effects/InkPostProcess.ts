/**
 * Ink outlines from camera-space depth, in two styles:
 *
 * - **pixel**: hard lines a whole number of rendered pixels wide. In a frame
 *   drawn at low resolution they are one art pixel wide.
 * - **pencil**: smooth, anti-aliased strokes at the screen's resolution whose
 *   width breathes along the line, that wobble a little and carry a paper
 *   grain, drawn over whatever the frame below looks like (pixel art too).
 *
 * Edges are found on 1/z, which is linear across the screen for any flat
 * surface, so a plane gives no line at any angle or distance. The second
 * difference of 1/z, turned back into world units, measures how far the
 * surface leaves its plane at a pixel:
 *
 * - more than `step` world units is a depth step (a silhouette), drawn on the
 *   far side only, so the line sits just outside the nearer shape;
 * - smaller, but more than `crease` times the pixel's own size in the world,
 *   is a crease (a wall meeting the ground, a roof ridge).
 *
 * Both are in world units, not shares of the depth like SHAG's cel outline
 * (`src/engine/effects/CelOutlinePostProcess.ts`), so lines stay the same
 * from a distant top view as up close.
 *
 * Two passes: the first writes the edge mask into the colour's alpha, the
 * second draws the lines from it and puts the alpha back to 1. Off by
 * default: nothing is attached until `enabled` is set.
 *
 * Marked meshes (`marked`, for example characters) can take their own style
 * and width: their lines go into the mask negative, and a third style draws
 * a hard pixel line and a pencil stroke together.
 */

import type { Camera } from "@babylonjs/core/Cameras/camera";
import { Constants } from "@babylonjs/core/Engines/constants";
import { Effect } from "@babylonjs/core/Materials/effect";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture";
import type { Texture } from "@babylonjs/core/Materials/Textures/texture";
import { Color3 } from "@babylonjs/core/Maths/math.color";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import { PostProcess } from "@babylonjs/core/PostProcesses/postProcess";
import { DepthRenderer } from "@babylonjs/core/Rendering/depthRenderer";
import type { Scene } from "@babylonjs/core/scene";
import { filterRenderList } from "../rendering/FilteredRenderList";
import { PostProcessingManager } from "./PostProcessingManager";

const MASK_FRAGMENT = `
precision highp float;
varying vec2 vUV;
uniform sampler2D textureSampler;
uniform sampler2D depthSampler;
uniform sampler2D extraDepthSampler;
uniform sampler2D markSampler;
// 1 when the marked meshes' depth is bound
uniform float useMark;
uniform vec2 depthTexel;
// x step (world units), y crease (share of a pixel's size), z use extra depth, w far
uniform vec4 edge;
// x: 2 tan(fov / 2) / depth height, a pixel's size in the world per unit of depth;
// y: the depth's relative precision (noise floor)
uniform vec2 pixelAngle;

float depthAt(vec2 uv) {
  float z = textureLod(depthSampler, uv, 0.0).r;
  if (edge.z > 0.5) {
    float e = textureLod(extraDepthSampler, uv, 0.0).r;
    if (e > 0.0 && (z <= 0.0 || e < z)) z = e;
  }
  return z <= 0.0 ? edge.w : min(z, edge.w);
}

// A marked mesh is the nearest thing drawn here
bool markedAt(vec2 uv) {
  float m = textureLod(markSampler, uv, 0.0).r;
  return m > 0.0 && m <= depthAt(uv) * 1.002 + 0.5;
}

void main(void) {
  vec4 color = textureLod(textureSampler, vUV, 0.0);
  float zc = depthAt(vUV);
  float wc = 1.0 / zc;
  float wl = 1.0 / depthAt(vUV - vec2(depthTexel.x, 0.0));
  float wr = 1.0 / depthAt(vUV + vec2(depthTexel.x, 0.0));
  float wd = 1.0 / depthAt(vUV - vec2(0.0, depthTexel.y));
  float wu = 1.0 / depthAt(vUV + vec2(0.0, depthTexel.y));
  // Leaving the plane, in world units; positive on the far side of a step
  float scale = 1.0 / (wc * wc);
  float dx = (wl + wr - 2.0 * wc) * scale;
  float dy = (wd + wu - 2.0 * wc) * scale;
  float far = max(dx, dy);
  float size = max(abs(dx), abs(dy));
  // Below a few steps of the depth's own precision is noise, not shape
  float floorNoise = 6.0 * zc * pixelAngle.y;
  float stepAt = max(edge.x, floorNoise);
  float stepLine = far > stepAt ? 1.0 : 0.0;
  float creaseAt = max(edge.y * zc * pixelAngle.x, floorNoise);
  float creaseLine = size <= stepAt && size > creaseAt && zc < edge.w * 0.999 ? 1.0 : 0.0;
  float a = max(stepLine, creaseLine);
  // A marked mesh's line: on it (creases) or just outside it (its silhouette)
  if (a > 0.0 && useMark > 0.5) {
    bool marked = markedAt(vUV) || markedAt(vUV - vec2(depthTexel.x, 0.0)) || markedAt(vUV + vec2(depthTexel.x, 0.0)) ||
      markedAt(vUV - vec2(0.0, depthTexel.y)) || markedAt(vUV + vec2(0.0, depthTexel.y));
    if (marked) a = -a;
  }
  gl_FragColor = vec4(color.rgb, a);
}
`;

const LINE_FRAGMENT = `
precision highp float;
varying vec2 vUV;
uniform sampler2D textureSampler;
uniform vec2 texelSize;
// x width (pixels), y style (0 pixel, 1 pencil, 2 both), z opacity, w wobble (pixels)
uniform vec4 line;
// Marked meshes' lines: x style, y width, z any marked
uniform vec3 marked;
// rgb ink colour, a paper grain
uniform vec4 inkColor;

float hash(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
}

float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash(i);
  float b = hash(i + vec2(1.0, 0.0));
  float c = hash(i + vec2(0.0, 1.0));
  float d = hash(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

// The mask's lines of one kind: 1 unmarked (positive), -1 marked (negative)
float maskAt(vec2 uv, float kind) {
  return max(0.0, textureLod(textureSampler, uv, 0.0).a * kind);
}

// Hard: every pixel within reach of a mask pixel
float pixelLine(float reach, float kind) {
  for (int j = -3; j <= 3; j++) {
    for (int i = -3; i <= 3; i++) {
      vec2 o = vec2(float(i), float(j));
      if (abs(o.x) > reach || abs(o.y) > reach) continue;
      if (maskAt(vUV + o * texelSize, kind) > 0.5) return 1.0;
    }
  }
  return 0.0;
}

// Pencil: the mask splatted with a Gaussian, so a stair-stepped mask gives a
// smooth stroke; its width breathes along the line, it wobbles
float pencilLine(float width, float kind, vec2 px) {
  float sigma = max(0.35, width * 0.5 * (0.6 + 0.8 * noise(px * 0.025)));
  vec2 wobble = (vec2(noise(px * 0.04), noise(px * 0.04 + 31.7)) * 2.0 - 1.0) * line.w;
  vec2 q = vUV + wobble * texelSize;
  float reach = min(5.0, ceil(2.5 * sigma));
  float sum = 0.0;
  for (int j = -5; j <= 5; j++) {
    for (int i = -5; i <= 5; i++) {
      vec2 o = vec2(float(i), float(j));
      if (abs(o.x) > reach || abs(o.y) > reach) continue;
      sum += maskAt(q + o * texelSize, kind) * exp(-dot(o, o) / (2.0 * sigma * sigma));
    }
  }
  // A straight one-pixel line sums to sigma * sqrt(2 pi) across it
  float a = smoothstep(0.05, 1.0, clamp(1.6 * sum / (sigma * 2.5066), 0.0, 1.0));
  // Graphite on paper: grain, and pressure that varies along the stroke
  float grain = 0.55 + 0.45 * hash(floor(px / 1.5));
  return a * mix(1.0, grain, inkColor.a) * (0.75 + 0.25 * noise(px * 0.06 + 7.0));
}

// One kind of line in a style: 0 pixel, 1 pencil, 2 both (a hard core in a pencil stroke)
float styled(float style, float width, float kind, vec2 px) {
  if (style < 0.5) return pixelLine(max(0.0, width - 1.0), kind);
  if (style < 1.5) return pencilLine(width, kind, px);
  return max(pixelLine(floor(max(0.0, width - 1.0) * 0.5), kind), pencilLine(width, kind, px));
}

void main(void) {
  vec4 color = textureLod(textureSampler, vUV, 0.0);
  vec2 px = vUV / texelSize;
  float a = styled(line.y, line.x, 1.0, px);
  if (marked.z > 0.5) a = max(a, styled(marked.x, marked.y, -1.0, px));
  gl_FragColor = vec4(mix(color.rgb, inkColor.rgb, a * line.z), 1.0);
}
`;

function styleOf(style: number): number {
  return Math.max(0, Math.min(2, Math.round(style)));
}

export interface InkSettings {
  /** Depth step that draws a line, world units. */
  step: number;
  /** Crease that draws a line, as a share of a pixel's size in the world (lower = more lines). */
  crease: number;
  /** 0 pixel (hard), 1 pencil (anti-aliased), 2 both (a hard core in a pencil stroke). */
  style: number;
  /** Marked meshes' style, or -1 for `style`. */
  markedStyle: number;
  /** Marked meshes' line width, or 0 for `width`. */
  markedWidth: number;
  /** Line width, pixels. */
  width: number;
  opacity: number;
  /** Pencil wobble, pixels. */
  wobble: number;
  /** Pencil paper grain, 0..1. */
  grain: number;
  color: Color3;
}

export class InkPostProcess {
  private mask: PostProcess | null = null;
  private blank: RawTexture | null = null;
  private lines: PostProcess | null = null;
  private markDepth: DepthRenderer | null = null;
  enabled = false;
  /** Meshes whose lines take `markedStyle` and `markedWidth` (null = none). */
  marked: ((mesh: AbstractMesh) => boolean) | null = null;
  readonly settings: InkSettings = {
    step: 6,
    crease: 0.6,
    style: 0,
    markedStyle: -1,
    markedWidth: 0,
    width: 1,
    opacity: 1,
    wobble: 0.8,
    grain: 0.4,
    color: new Color3(0, 0, 0),
  };

  /**
   * @param depth camera-space Z, 0 where nothing is drawn
   * @param extraDepth more depth to merge (nearest wins), for meshes the first one leaves out
   * @param depthPrecision relative precision of the depth values, so their rounding draws no lines
   */
  constructor(
    private readonly scene: Scene,
    private readonly camera: Camera,
    private readonly depth: () => Texture | null,
    private readonly extraDepth: () => Texture | null = () => null,
    private readonly depthPrecision: () => number = () => 1e-6,
  ) {
    Effect.ShadersStore.inkMaskFragmentShader = MASK_FRAGMENT;
    Effect.ShadersStore.inkLinesFragmentShader = LINE_FRAGMENT;
  }

  get attached(): boolean {
    return !!this.lines;
  }

  /** Attach or detach to match `enabled`; `again` re-attaches it at the end of the chain. */
  update(again = false): void {
    if (this.lines && (!this.enabled || again)) this.detach();
    if (this.enabled && !this.lines) this.attach();
  }

  private attach(): void {
    const engine = this.scene.getEngine();
    const mask = new PostProcess(
      "inkMask",
      "inkMask",
      ["depthTexel", "edge", "pixelAngle", "useMark"],
      ["depthSampler", "extraDepthSampler", "markSampler"],
      1.0,
      this.camera,
      // Bilinear: the pencil reads the mask between pixels
      Constants.TEXTURE_BILINEAR_SAMPLINGMODE,
      engine,
      false,
      undefined,
      Constants.TEXTURETYPE_HALF_FLOAT,
    );
    mask.onApply = (effect) => {
      const s = this.settings;
      const depth = this.depth();
      const extra = this.extraDepth();
      const size = depth?.getSize() ?? { width: engine.getRenderWidth(), height: engine.getRenderHeight() };
      // Every sampler must be bound (WebGPU): without depth, a blank one and no lines
      const bound = depth ?? this.blankTexture();
      effect.setTexture("depthSampler", bound);
      effect.setTexture("extraDepthSampler", extra ?? bound);
      const mark = this.markMap();
      effect.setTexture("markSampler", mark ?? bound);
      effect.setFloat("useMark", mark ? 1 : 0);
      // Neighbours one drawn pixel apart: the depth map can be finer than a
      // frame drawn small (hardware scaling), and the lines are per drawn pixel
      const width = Math.min(size.width, mask.width || size.width);
      const height = Math.min(size.height, mask.height || size.height);
      effect.setFloat2("depthTexel", 1 / width, 1 / height);
      const far = this.camera.maxZ || 1e6;
      effect.setFloat4("edge", depth ? Math.max(0.01, s.step) : 1e9, Math.max(0.01, s.crease), extra ? 1 : 0, far);
      const tanY = Math.tan((this.camera.fov || 0.8) / 2);
      effect.setFloat2("pixelAngle", (2 * tanY) / height, Math.max(0, this.depthPrecision()));
    };
    const lines = new PostProcess(
      "inkLines",
      "inkLines",
      ["texelSize", "line", "inkColor", "marked"],
      null,
      1.0,
      this.camera,
      Constants.TEXTURE_NEAREST_SAMPLINGMODE,
      engine,
      false,
      undefined,
      Constants.TEXTURETYPE_HALF_FLOAT,
    );
    lines.onApply = (effect) => {
      const s = this.settings;
      effect.setFloat2(
        "texelSize",
        1 / (lines.width || engine.getRenderWidth()),
        1 / (lines.height || engine.getRenderHeight()),
      );
      effect.setFloat4(
        "line",
        Math.max(1, Math.min(4, s.width)),
        styleOf(s.style),
        Math.max(0, Math.min(1, s.opacity)),
        Math.max(0, Math.min(3, s.wobble)),
      );
      const markedStyle = s.markedStyle < 0 ? s.style : s.markedStyle;
      const markedWidth = s.markedWidth > 0 ? s.markedWidth : s.width;
      effect.setFloat3(
        "marked",
        styleOf(markedStyle),
        Math.max(1, Math.min(4, markedWidth)),
        this.markDepth && this.marked ? 1 : 0,
      );
      effect.setFloat4("inkColor", s.color.r, s.color.g, s.color.b, Math.max(0, Math.min(1, s.grain)));
    };
    this.mask = mask;
    this.lines = lines;
    // Attached behind SHAG's pipeline's back: rebuild it on top (after these passes)
    PostProcessingManager.getInstance().rebuild();
  }

  /** The marked meshes' depth, made while there is a `marked` filter. */
  private markMap(): Texture | null {
    if (!this.marked) {
      this.disposeMark();
      return null;
    }
    if (!this.markDepth) {
      const engine = this.scene.getEngine();
      const caps = engine.getCaps();
      const type = caps.textureFloatRender ? Constants.TEXTURETYPE_FLOAT : Constants.TEXTURETYPE_HALF_FLOAT;
      const depth = new DepthRenderer(
        this.scene,
        type,
        this.camera,
        false,
        Constants.TEXTURE_NEAREST_SAMPLINGMODE,
        true,
        "inkMarkDepth",
      );
      const map = depth.getDepthMap();
      filterRenderList(
        map,
        (mesh) =>
          !!this.marked?.(mesh) && mesh.isVisible && mesh.isEnabled() && !mesh.material?.needAlphaBlendingForMesh(mesh),
      );
      this.camera.customRenderTargets.push(map);
      this.markDepth = depth;
    }
    return this.markDepth.getDepthMap();
  }

  private disposeMark(): void {
    if (!this.markDepth) return;
    const map = this.markDepth.getDepthMap();
    const index = this.camera.customRenderTargets.indexOf(map);
    if (index >= 0) this.camera.customRenderTargets.splice(index, 1);
    this.markDepth.dispose();
    this.markDepth = null;
  }

  private blankTexture(): RawTexture {
    this.blank ??= RawTexture.CreateRTexture(
      new Float32Array([0]),
      1,
      1,
      this.scene,
      false,
      false,
      Constants.TEXTURE_NEAREST_SAMPLINGMODE,
      Constants.TEXTURETYPE_FLOAT,
    );
    return this.blank;
  }

  private detach(): void {
    this.lines?.dispose(this.camera);
    this.mask?.dispose(this.camera);
    this.lines = null;
    this.mask = null;
    this.disposeMark();
    PostProcessingManager.getInstance().rebuild();
  }

  dispose(): void {
    if (this.lines) this.detach();
    this.blank?.dispose();
    this.blank = null;
  }
}
