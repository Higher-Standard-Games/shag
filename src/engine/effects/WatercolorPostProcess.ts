/**
 * WatercolorPostProcess - repaints the frame as a watercolour on paper.
 *
 * Four passes on the camera, ahead of DefaultRenderingPipeline:
 *
 *   scene ─▶ density ─▶ blur H ─▶ blur V ─▶ composite
 *
 * The chain works in pigment density (optical density, Beer-Lambert) rather
 * than RGB: a colour c on paper p is the density d = -ln(c / p), and the final
 * pixel is p * exp(-d). Densities add like layered glazes, edges and
 * granulation scale density, and anything with no pigment is bare paper.
 *
 *  - density: colour to density, read through a slow noise displacement (hand
 *    tremor). Optionally laid down in one pigment (a monochrome study), rolled
 *    off toward a darkest wash, thinned with distance, and the sky painted
 *    lighter.
 *  - blur: a separable Gaussian of the density.
 *  - composite: brush dabs (off by default), the wet edge (pigment pooled in a
 *    thin line where a wash dried), edge darkening and paper gaps from the
 *    difference of Gaussians, colour bleeding across depth edges, granulation
 *    into the paper's valleys, a wobbling ink outline from depth, and the
 *    paper with its relief.
 *
 * Every noise and the paper are looked up at the pixel plus an offset that
 * follows the camera's yaw and pitch, so they stay on the "sheet" while the
 * view turns instead of sliding over the world (the shower-door effect). The
 * brush dabs are placed on that same sheet grid, so they still slide a little
 * across a moving object; that is why they are off by default.
 *
 * The scene colour arrives linear (the pipeline's image processing runs
 * later). The density pass reads it in display space, as the eye judges
 * paint, and the composite writes linear again for the pipeline to finish.
 *
 * Depth comes from the pass's own `DepthRenderer` (linear view depth), as
 * CelOutlinePostProcess does. Attaching post-processes behind
 * DefaultRenderingPipeline's back breaks its ordering, so whoever switches
 * this pass calls `PostProcessingManager.rebuild()` afterwards
 * (PostProcessingManager's r_watercolor does).
 *
 * Configured by the r_watercolor cvars (PostProcessingManager).
 */

import type { Camera } from "@babylonjs/core/Cameras/camera";
import { Constants } from "@babylonjs/core/Engines/constants";
import { Effect } from "@babylonjs/core/Materials/effect";
import type { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture";
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { PostProcess } from "@babylonjs/core/PostProcesses/postProcess";
import { DepthRenderer } from "@babylonjs/core/Rendering/depthRenderer";
import type { Scene } from "@babylonjs/core/scene";
import { devLog } from "../core/DevLog";
import { createPaperTexture, PAPER_SIZE } from "./WatercolorPaper";

// Register the scene component required by DepthRenderer's constructor.
import "@babylonjs/core/Rendering/depthRendererSceneComponent";

const NOISE = `
float hash12(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * .1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3. - 2. * f);
  return mix(mix(hash12(i), hash12(i + vec2(1., 0.)), f.x), mix(hash12(i + vec2(0., 1.)), hash12(i + vec2(1., 1.)), f.x), f.y);
}
float fbm(vec2 p) {
  float v = 0.;
  float a = .5;
  for (int i = 0; i < 4; i++) { v += a * vnoise(p); p = p * 2.03 + 17.1; a *= .5; }
  return v / .9375;
}
`;

const DENSITY_FRAGMENT = `
precision highp float;
varying vec2 vUV;
uniform sampler2D textureSampler;
uniform sampler2D depthSampler;
uniform vec2 texelSize;
uniform vec2 screenSize;
uniform vec2 paperOffset;
uniform vec3 paperColor;
// x wobble px, y wobble feature size px, z ink strength, w darkest density
uniform vec4 paint;
// x pigment mix, y distance fade, z sky wash
uniform vec3 wash;
// one pigment's density per unit of grey density (mean 1)
uniform vec3 pigmentAbs;
${NOISE}
void main(void) {
  vec2 px = vUV * screenSize + paperOffset;
  vec2 q = px / paint.y;
  vec2 w = vec2(fbm(q), fbm(q + 17.3)) - .5;
  vec2 uv = vUV + w * paint.x * texelSize * 2.;
  vec3 c = pow(clamp(texture2D(textureSampler, uv).rgb, 0., 1.), vec3(1. / 2.2));
  vec3 d = -log(clamp(c / paperColor, vec3(1e-3), vec3(1.))) * paint.z;
  d = mix(d, vec3((d.r + d.g + d.b) / 3.) * pigmentAbs, wash.x);
  // The darkest a wash gets: density rolls off toward paint.w at the same hue
  float g = (d.r + d.g + d.b) / 3.;
  if (g > 1e-4) d *= paint.w * (1. - exp(-g / paint.w)) / g;
  float z = texture2D(depthSampler, uv).r;
  if (z > .999) d *= wash.z;
  else d *= 1. - wash.y * smoothstep(.02, .5, z);
  gl_FragColor = vec4(d, 1.);
}
`;

const BLUR_FRAGMENT = `
precision highp float;
varying vec2 vUV;
uniform sampler2D textureSampler;
uniform vec2 direction;
uniform float radius;
void main(void) {
  vec4 acc = texture2D(textureSampler, vUV);
  float taps = floor(radius + .5);
  if (taps < 1.) { gl_FragColor = acc; return; }
  float s = max(taps / 2.5, .5);
  float sum = 1.;
  for (int i = 1; i <= 12; i++) {
    float fi = float(i);
    if (fi > taps) break;
    float w = exp(-.5 * fi * fi / (s * s));
    acc += w * (texture2D(textureSampler, vUV + direction * fi) + texture2D(textureSampler, vUV - direction * fi));
    sum += 2. * w;
  }
  gl_FragColor = acc / sum;
}
`;

const COMPOSITE_FRAGMENT = `
precision highp float;
varying vec2 vUV;
// blurred density
uniform sampler2D textureSampler;
uniform sampler2D densitySampler;
uniform sampler2D depthSampler;
uniform sampler2D paperSampler;
uniform vec2 texelSize;
uniform vec2 screenSize;
uniform vec2 paperOffset;
uniform vec3 paperColor;
uniform vec3 inkColor;
// x paper scale px, y relief, z grain
uniform vec3 paper;
// x edge darkening, y gaps, z bleed, w wet edge
uniform vec4 edges;
// x strength, y width px, z wobble px, w relative depth jump
uniform vec4 outline;
// x strength, y length px, z width px
uniform vec3 dabs;
${NOISE}
float Z(vec2 uv) { return texture2D(depthSampler, uv).r; }
// Depth discontinuity across a cross of half-width w px, relative to the nearer depth
float depthJump(vec2 uv, float w) {
  vec2 o = texelSize * w;
  float a = Z(uv + vec2(o.x, 0.));
  float b = Z(uv - vec2(o.x, 0.));
  float c = Z(uv + vec2(0., o.y));
  float d = Z(uv - vec2(0., o.y));
  float e = Z(uv);
  float lo = min(min(min(a, b), min(c, d)), e);
  float hi = max(max(max(a, b), max(c, d)), e);
  return (hi - lo) / max(lo, 1e-3);
}
void main(void) {
  vec2 px = vUV * screenSize + paperOffset;
  vec3 d = texture2D(densitySampler, vUV).rgb;
  vec3 b = texture2D(textureSampler, vUV).rgb;

  // Brush dabs: discrete, overlapping flat marks of one colour each, the paint at
  // the dab's centre, laid along the washes' edges. Two layers of a jittered grid on
  // the sheet; a pixel takes the dab drawn last of those covering it, and a dab only
  // paints over the surface its centre is on (same depth).
  if (dabs.x > 0.) {
    vec3 painted = d;
    float cover = 0.;
    float zHere = Z(vUV);
    for (int layer = 0; layer < 2; layer++) {
      float cell = dabs.z * (layer == 0 ? 2.2 : 1.3);
      vec2 gi = floor(px / cell);
      float best = -1.;
      for (int j = -1; j <= 1; j++) {
        for (int i = -1; i <= 1; i++) {
          vec2 id = gi + vec2(float(i), float(j)) + float(layer) * 71.3;
          vec2 c = (gi + vec2(float(i), float(j)) + .2 + .6 * vec2(hash12(id), hash12(id + 19.7))) * cell;
          vec2 cuv = (c - paperOffset) / screenSize;
          if (cuv.x < 0. || cuv.y < 0. || cuv.x > 1. || cuv.y > 1.) continue;
          float zc = Z(cuv);
          if (abs(zc - zHere) > .03 * max(zHere, zc) + .002) continue;
          vec2 e = texelSize * 5.;
          vec2 grad = vec2(
            dot(texture2D(textureSampler, cuv + vec2(e.x, 0.)).rgb - texture2D(textureSampler, cuv - vec2(e.x, 0.)).rgb, vec3(1.)),
            dot(texture2D(textureSampler, cuv + vec2(0., e.y)).rgb - texture2D(textureSampler, cuv - vec2(0., e.y)).rgb, vec3(1.)));
          float ang = (fbm(c / 300. + 3.3) - .5) * 1.6 + (hash12(id + 5.1) - .5) * .5;
          vec2 dir = vec2(cos(ang), sin(ang));
          if (length(grad) > .02) dir = normalize(mix(dir, normalize(vec2(-grad.y, grad.x)), .85));
          vec2 rel = px - c;
          vec2 q = vec2(dot(rel, dir), dot(rel, vec2(-dir.y, dir.x)));
          float len = dabs.y * (.6 + .6 * hash12(id + 3.)) * (layer == 0 ? 1. : .6);
          float wid = dabs.z * (.7 + .5 * hash12(id + 7.)) * (layer == 0 ? 1. : .7);
          float along = abs(q.x) / (len * .5);
          float across = abs(q.y) / (wid * .5);
          float rag = (vnoise(vec2(q.x / 3., id.x * 13. + id.y)) - .5) * .25;
          float shape = along * along * along + across * across;
          float m = 1. - smoothstep(.85 + rag, 1. + rag, shape);
          if (m <= 0.) continue;
          float order = hash12(id + 41.);
          if (order < best) continue;
          best = order;
          vec3 col = texture2D(densitySampler, cuv).rgb;
          painted = mix(painted, col * (1. + smoothstep(.55, .95, shape) * .1), m);
          cover = max(cover, m);
        }
      }
    }
    d = mix(d, painted, clamp(dabs.x, 0., 1.) * cover);
  }

  // Wet edge: pigment pooled in a thin, crisp line where a wash dried, on its dense side
  if (edges.w > 0.) {
    vec2 t = texelSize * 1.5;
    vec3 gx = texture2D(densitySampler, vUV + vec2(t.x, 0.)).rgb - texture2D(densitySampler, vUV - vec2(t.x, 0.)).rgb;
    vec3 gy = texture2D(densitySampler, vUV + vec2(0., t.y)).rgb - texture2D(densitySampler, vUV - vec2(0., t.y)).rgb;
    float edge = length(vec2(dot(gx, vec3(1. / 3.)), dot(gy, vec3(1. / 3.)))) * .5;
    float dense = step(0., dot(d - b, vec3(1.)));
    d *= 1. + clamp(edge * 3., 0., .8) * edges.w * dense;
  }

  // Colour bleeding: across a depth edge, where a noise lets it, the denser
  // neighbour's pigment runs over the edge
  if (edges.z > 0.) {
    float jump = smoothstep(.05, .2, depthJump(vUV, 3.));
    float mask = smoothstep(.45, .7, fbm(px / 45. + 9.7));
    d = mix(d, max(d, b), jump * mask * edges.z);
  }

  // Edge darkening (dense side) and gaps (light side) from the difference of Gaussians
  vec3 dog = d - b;
  d += max(dog, 0.) * edges.x;
  d -= max(-dog, 0.) * edges.y;
  d = max(d, 0.);

  // Granulation: pigment settles in the paper's valleys, most in mid-tones
  vec4 sheet = texture2D(paperSampler, px / paper.x, 1.5);
  float dens = clamp((d.r + d.g + d.b) * (2. / 3.), 0., 1.);
  d *= 1. + (.5 - sheet.r) * 1.6 * paper.z * dens * (1. - dens) * 4.;

  // Ink outline from depth, wobbling and lifting off the paper with pressure
  if (outline.x > 0.) {
    vec2 wq = px / 70.;
    vec2 off = (vec2(vnoise(wq), vnoise(wq + 31.7)) - .5) * outline.z * texelSize;
    float line = smoothstep(outline.w * .6, outline.w, depthJump(vUV + off, outline.y));
    float press = mix(1., smoothstep(.25, .75, vnoise(px / 55. + 57.1)), .7);
    float tooth = smoothstep(.25, .65, sheet.r * .7 + sheet.b * .3);
    d += inkColor * line * press * mix(1., tooth, .5) * outline.x;
  }

  vec3 col = paperColor * (1. + (sheet.g - .5) * paper.y) * exp(-d);
  gl_FragColor = vec4(pow(max(col, vec3(0.)), vec3(2.2)), 1.);
}
`;

export interface WatercolorSettings {
  /** Scales all pigment density. */
  strength: number;
  /** The grey density the darkest wash rolls off toward. */
  darkest: number;
  /** 0: the scene's own colours, 1: one pigment (`pigmentColor`). */
  pigment: number;
  /** The single pigment at full strength on the paper, display RGB 0-1. */
  pigmentColor: [number, number, number];
  /** Paper colour, display RGB 0-1. */
  paperColor: [number, number, number];
  /** Hand tremor, px. */
  wobble: number;
  /** Size of the tremor's features, px. */
  wobbleScale: number;
  /** Aerial perspective: distance thins the paint toward bare paper, 0-1. */
  distanceFade: number;
  /** How much of the sky's colour is painted, 0-1. */
  skyWash: number;
  /** Radius of the density blur, px (0-12). */
  blur: number;
  edgeDarken: number;
  gaps: number;
  bleed: number;
  wetEdge: number;
  grain: number;
  relief: number;
  /** Paper texels per screen pixel. */
  paperZoom: number;
  outline: number;
  outlineWidth: number;
  outlineWobble: number;
  /** Relative depth jump that draws an outline. */
  outlineThreshold: number;
  /** Ink density per channel. */
  inkColor: [number, number, number];
  /** Brush dabs, 0 off. */
  dabs: number;
  dabLength: number;
  dabWidth: number;
}

export const DEFAULT_WATERCOLOR: WatercolorSettings = {
  strength: 0.8,
  darkest: 1.2,
  pigment: 0,
  pigmentColor: [0.43, 0.53, 0.79],
  paperColor: [0.957, 0.937, 0.89],
  wobble: 1.5,
  wobbleScale: 38,
  distanceFade: 0.45,
  skyWash: 0.6,
  blur: 4,
  edgeDarken: 1.2,
  gaps: 0.15,
  bleed: 0.3,
  wetEdge: 0.5,
  grain: 0.25,
  relief: 0.015,
  paperZoom: 1.8,
  outline: 0.3,
  outlineWidth: 1.2,
  outlineWobble: 3,
  outlineThreshold: 0.12,
  inkColor: [0.9, 0.85, 0.7],
  dabs: 0,
  dabLength: 30,
  dabWidth: 10,
};

/** A pigment's density per unit of grey density on this paper, normalised to mean 1. */
export function pigmentAbsorbance(
  pigment: readonly [number, number, number],
  paper: readonly [number, number, number],
): [number, number, number] {
  const abs = [0, 1, 2].map((i) => -Math.log(Math.min(Math.max(pigment[i] / paper[i], 1e-3), 1)));
  const mean = (abs[0] + abs[1] + abs[2]) / 3 || 1;
  return [abs[0] / mean, abs[1] / mean, abs[2] / mean];
}

/**
 * Follows a camera's yaw and pitch as a continuous angle (no jump where yaw
 * wraps at ±π), for the paper offset.
 */
export class ViewAngles {
  yaw = 0;
  pitch = 0;
  private lastYaw: number | null = null;

  update(forward: { x: number; y: number; z: number }): void {
    const yaw = Math.atan2(forward.x, forward.z);
    if (this.lastYaw === null) {
      this.yaw = yaw;
    } else {
      let delta = yaw - this.lastYaw;
      if (delta > Math.PI) delta -= 2 * Math.PI;
      else if (delta < -Math.PI) delta += 2 * Math.PI;
      this.yaw += delta;
    }
    this.lastYaw = yaw;
    this.pitch = Math.asin(Math.max(-1, Math.min(1, forward.y)));
  }

  /** Where the sheet is under the screen, px: turning slides it as far as the view moves at the centre. */
  paperOffset(heightPx: number, fovY: number): [number, number] {
    const pxPerRadian = heightPx / Math.max(fovY, 1e-3);
    return [this.yaw * pxPerRadian, -this.pitch * pxPerRadian];
  }
}

export class WatercolorPostProcess {
  private static _instance: WatercolorPostProcess | null = null;

  static getInstance(): WatercolorPostProcess {
    if (!WatercolorPostProcess._instance) WatercolorPostProcess._instance = new WatercolorPostProcess();
    return WatercolorPostProcess._instance;
  }

  readonly settings: WatercolorSettings = structuredClone(DEFAULT_WATERCOLOR);
  /**
   * The world's paint is baked into its textures (PaintedLightmaps): leave out
   * everything anchored to the screen (tremor, granulation, paper relief,
   * dabs), so nothing slides over the world; edges and the outline stay.
   */
  textureSpace = false;

  private scene: Scene | null = null;
  private camera: Camera | null = null;
  private _enabled = false;
  private passes: PostProcess[] = [];
  private depthRenderer: DepthRenderer | null = null;
  private depthCamera: Camera | null = null;
  private paper: RawTexture | null = null;
  private readonly view = new ViewAngles();
  private readonly forward = new Vector3();

  private constructor() {}

  init(scene: Scene, camera: Camera | null): void {
    this.destroy();
    if (this.paper && this.scene !== scene) {
      this.paper.dispose();
      this.paper = null;
    }
    this.scene = scene;
    this.camera = camera;
    Effect.ShadersStore.watercolorDensityFragmentShader = DENSITY_FRAGMENT;
    Effect.ShadersStore.watercolorBlurFragmentShader = BLUR_FRAGMENT;
    Effect.ShadersStore.watercolorCompositeFragmentShader = COMPOSITE_FRAGMENT;
    if (this._enabled) this.create();
  }

  setCamera(camera: Camera | null): void {
    if (!this.scene || this.camera === camera) return;
    this.camera = camera;
    this.destroy();
    if (this._enabled) this.create();
  }

  isEnabled(): boolean {
    return this._enabled;
  }

  /** Attach or detach the passes; the caller then rebuilds the pipeline on top. */
  setEnabled(enabled: boolean): void {
    if (this._enabled === enabled) return;
    this._enabled = enabled;
    if (enabled) this.create();
    else this.destroy();
  }

  /** Change settings; they apply on the next frame. */
  set(partial: Partial<WatercolorSettings>): void {
    Object.assign(this.settings, partial);
  }

  /** The attached passes, in order (empty when off). */
  getPasses(): readonly PostProcess[] {
    return this.passes;
  }

  dispose(): void {
    this.destroy();
    this.paper?.dispose();
    this.paper = null;
    this._enabled = false;
    this.scene = null;
    this.camera = null;
  }

  private create(): void {
    const scene = this.scene;
    const camera = this.camera;
    if (!scene || !camera || this.passes.length > 0) return;
    const engine = scene.getEngine();
    const caps = engine.getCaps();
    const type = caps.textureHalfFloatRender
      ? Constants.TEXTURETYPE_HALF_FLOAT
      : caps.textureFloatRender
        ? Constants.TEXTURETYPE_FLOAT
        : Constants.TEXTURETYPE_UNSIGNED_BYTE;

    // Own this target: the scene's cached depth renderer can belong to another effect.
    const depthRenderer = new DepthRenderer(
      scene,
      type,
      camera,
      false,
      Constants.TEXTURE_BILINEAR_SAMPLINGMODE,
      false,
      "watercolor-depth",
    );
    const depth = depthRenderer.getDepthMap();
    depth.forceLayerMaskCheck = true;
    depth.renderListPredicate = (mesh) => {
      if (!mesh.isVisible || !mesh.isEnabled() || mesh.visibility < 0.5) return false;
      return !mesh.material?.needAlphaBlendingForMesh(mesh);
    };
    camera.customRenderTargets.push(depth);
    this.depthRenderer = depthRenderer;
    this.depthCamera = camera;

    this.paper ??= createPaperTexture(scene);
    const paper = this.paper;

    const make = (name: string, uniforms: string[], samplers: string[]) =>
      new PostProcess(
        name,
        name,
        uniforms,
        samplers,
        1,
        camera,
        Constants.TEXTURE_BILINEAR_SAMPLINGMODE,
        engine,
        false,
        null,
        type,
      );

    const density = make(
      "watercolorDensity",
      ["texelSize", "screenSize", "paperOffset", "paperColor", "paint", "wash", "pigmentAbs"],
      ["depthSampler"],
    );
    const blurH = make("watercolorBlur", ["direction", "radius"], []);
    const blurV = make("watercolorBlur", ["direction", "radius"], []);
    const composite = make(
      "watercolorComposite",
      ["texelSize", "screenSize", "paperOffset", "paperColor", "inkColor", "paper", "edges", "outline", "dabs"],
      ["densitySampler", "depthSampler", "paperSampler"],
    );
    this.passes = [density, blurH, blurV, composite];

    const offset = (pass: PostProcess): [number, number] =>
      this.view.paperOffset(pass.height || engine.getRenderHeight(), (camera as Camera & { fov?: number }).fov ?? 0.8);

    density.onApply = (effect) => {
      const s = this.settings;
      camera.getDirectionToRef(Vector3.Forward(scene.useRightHandedSystem), this.forward);
      this.view.update(this.forward);
      effect.setFloat2("texelSize", density.texelSize.x, density.texelSize.y);
      effect.setFloat2("screenSize", density.width, density.height);
      const [ox, oy] = offset(density);
      effect.setFloat2("paperOffset", ox, oy);
      effect.setColor3("paperColor", new Color3(...s.paperColor));
      const screen = this.textureSpace ? 0 : 1;
      effect.setFloat4("paint", s.wobble * screen, Math.max(1, s.wobbleScale), s.strength, Math.max(0.05, s.darkest));
      effect.setFloat3("wash", s.pigment, s.distanceFade, s.skyWash);
      const abs = pigmentAbsorbance(s.pigmentColor, s.paperColor);
      effect.setFloat3("pigmentAbs", abs[0], abs[1], abs[2]);
      effect.setTexture("depthSampler", depth);
    };
    blurH.onApply = (effect) => {
      effect.setFloat2("direction", blurH.texelSize.x, 0);
      effect.setFloat("radius", Math.min(12, Math.max(0, this.settings.blur)));
    };
    blurV.onApply = (effect) => {
      effect.setFloat2("direction", 0, blurV.texelSize.y);
      effect.setFloat("radius", Math.min(12, Math.max(0, this.settings.blur)));
    };
    composite.onApply = (effect) => {
      const s = this.settings;
      effect.setFloat2("texelSize", composite.texelSize.x, composite.texelSize.y);
      effect.setFloat2("screenSize", composite.width, composite.height);
      const [ox, oy] = offset(composite);
      effect.setFloat2("paperOffset", ox, oy);
      effect.setColor3("paperColor", new Color3(...s.paperColor));
      effect.setColor3("inkColor", new Color3(...s.inkColor));
      const screen = this.textureSpace ? 0 : 1;
      effect.setFloat3("paper", PAPER_SIZE * Math.max(0.1, s.paperZoom), s.relief * screen, s.grain * screen);
      effect.setFloat4("edges", s.edgeDarken, s.gaps, s.bleed, s.wetEdge);
      effect.setFloat4("outline", s.outline, s.outlineWidth, s.outlineWobble, Math.max(1e-3, s.outlineThreshold));
      effect.setFloat3("dabs", s.dabs * screen, Math.max(1, s.dabLength), Math.max(1, s.dabWidth));
      effect.setTextureFromPostProcessOutput("densitySampler", density);
      effect.setTexture("depthSampler", depth);
      effect.setTexture("paperSampler", paper);
    };
    devLog("[Watercolor] Attached");
  }

  private destroy(): void {
    const camera = this.camera;
    for (const pass of this.passes) pass.dispose(camera ?? undefined);
    this.passes = [];
    if (this.depthRenderer) {
      const map = this.depthRenderer.getDepthMap();
      const owner = this.depthCamera;
      if (owner) {
        const i = owner.customRenderTargets.indexOf(map);
        if (i >= 0) owner.customRenderTargets.splice(i, 1);
      }
      // Babylon only disposes the target itself for scene-registered renderers.
      map.dispose();
      this.depthRenderer.dispose();
      this.depthRenderer = null;
      this.depthCamera = null;
    }
  }
}
