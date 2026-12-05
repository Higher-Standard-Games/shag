/**
 * Kuwahara filter as a camera post-process: each pixel takes the mean colour
 * of whichever of its four (r+1) x (r+1) quadrants varies least. Flat areas
 * go flat, edges stay sharp and lone stray pixels disappear, which turns a
 * noisy low-resolution render into clean, cartoon-like patches. Meant for a
 * frame drawn at low resolution (SHAG's `r_renderscale`), where one pixel is
 * one art pixel; optional colour levels posterise the result.
 *
 * Off by default: nothing is attached until `radius` is 1 or more,
 * `levels` 2 or more or `cell` 2 or more.
 */

import type { Camera } from "@babylonjs/core/Cameras/camera";
import { Constants } from "@babylonjs/core/Engines/constants";
import { Effect } from "@babylonjs/core/Materials/effect";
import { PostProcess } from "@babylonjs/core/PostProcesses/postProcess";
import type { Scene } from "@babylonjs/core/scene";
import { PostProcessingManager } from "./PostProcessingManager";

const FRAGMENT = `
precision highp float;
varying vec2 vUV;
uniform sampler2D textureSampler;
uniform vec2 texelSize;
// x radius (0 = no filter, 1..3), y colour levels (0 = off), z cell size (pixels, 1 = none)
uniform vec3 params;

float luma(vec3 c) {
  return dot(c, vec3(0.299, 0.587, 0.114));
}

void main(void) {
  // Cells: every pixel of a cell reads the cell's centre and steps a cell at a time
  vec2 cellSize = texelSize * max(1.0, params.z);
  // The cell's middle pixel's centre, so nearest sampling reads one pixel
  vec2 uv = params.z > 1.5 ? floor(vUV / cellSize) * cellSize + (floor(params.z * 0.5) + 0.5) * texelSize : vUV;
  vec4 base = textureLod(textureSampler, uv, 0.0);
  float r = params.x;
  vec3 best = base.rgb;
  float bestVariance = 1e30;
  for (int q = 0; q < 4; q++) {
    if (r < 0.5) break;
    vec2 dir = vec2(q == 0 || q == 2 ? -1.0 : 1.0, q < 2 ? -1.0 : 1.0);
    vec3 sum = vec3(0.0);
    float sum2 = 0.0;
    float count = 0.0;
    for (int j = 0; j <= 3; j++) {
      for (int i = 0; i <= 3; i++) {
        if (float(i) > r || float(j) > r) continue;
        vec3 s = textureLod(textureSampler, uv + dir * vec2(float(i), float(j)) * cellSize, 0.0).rgb;
        float l = luma(s);
        sum += s;
        sum2 += l * l;
        count += 1.0;
      }
    }
    vec3 mean = sum / count;
    float m = luma(mean);
    float variance = sum2 / count - m * m;
    if (variance < bestVariance) {
      bestVariance = variance;
      best = mean;
    }
  }
  // Levels in perceptual (gamma) space: the frame here is still linear, before tone mapping
  if (params.y > 1.5) {
    vec3 g = pow(max(best, vec3(0.0)), vec3(1.0 / 2.2));
    best = pow(floor(g * (params.y - 1.0) + 0.5) / (params.y - 1.0), vec3(2.2));
  }
  gl_FragColor = vec4(best, base.a);
}
`;

export class KuwaharaPostProcess {
  private pass: PostProcess | null = null;
  /** Quadrant radius in pixels, 0 = no filter (1..3). */
  radius = 0;
  /** Colour levels per channel after the filter, 0 = off. */
  levels = 0;
  /**
   * Pixelate here instead of drawing small: each cell of this many pixels
   * takes its centre's colour (1 = off). For a frame drawn at full
   * resolution that still wants pixel art, so later passes can draw finer.
   */
  cell = 1;

  constructor(
    private readonly scene: Scene,
    private readonly camera: Camera,
  ) {
    Effect.ShadersStore.kuwaharaFilterFragmentShader = FRAGMENT;
  }

  /** Attach or detach to match the settings; true when that changed the chain. */
  update(): boolean {
    const on = Math.round(this.radius) >= 1 || Math.round(this.levels) >= 2 || Math.round(this.cell) >= 2;
    if (on === !!this.pass) return false;
    if (on) this.attach();
    else this.detach();
    return true;
  }

  private attach(): void {
    const engine = this.scene.getEngine();
    const pass = new PostProcess(
      "kuwaharaFilter",
      "kuwaharaFilter",
      ["texelSize", "params"],
      null,
      1.0,
      this.camera,
      Constants.TEXTURE_NEAREST_SAMPLINGMODE,
      engine,
      false,
      undefined,
      Constants.TEXTURETYPE_HALF_FLOAT,
    );
    pass.onApply = (effect) => {
      effect.setFloat2(
        "texelSize",
        1 / (pass.width || engine.getRenderWidth()),
        1 / (pass.height || engine.getRenderHeight()),
      );
      effect.setFloat3(
        "params",
        Math.max(0, Math.min(3, Math.round(this.radius))),
        Math.max(0, Math.round(this.levels)),
        Math.max(1, Math.round(this.cell)),
      );
    };
    this.pass = pass;
    // Attached behind SHAG's pipeline's back: rebuild it on top (after this pass)
    PostProcessingManager.getInstance().rebuild();
  }

  private detach(): void {
    this.pass?.dispose(this.camera);
    this.pass = null;
    PostProcessingManager.getInstance().rebuild();
  }

  dispose(): void {
    if (this.pass) this.detach();
  }
}
