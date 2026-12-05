/**
 * Pixel layer: draws chosen meshes (map models, props) at a fraction of the
 * screen resolution and composites them back as big square pixels, with a
 * dark outline round each silhouette and optional colour levels, so 3D
 * models in the map read as pixel art next to the pixel-textured world.
 *
 * How it works, each frame:
 *  1. The layer's meshes are hidden from the main view and every render
 *     target that does not opt in (`includeIn`); they show only while the
 *     layer's own targets, and the ones that opted in (a shadow map), render.
 *  2. A colour target at screen size / `pixelSize` draws them with the main
 *     camera and the scene's own lights and materials, nearest-sampled.
 *  3. A depth target at the same size stores their camera-space Z.
 *  4. A post-process, first in the camera's chain, replaces each screen pixel
 *     with its layer cell where that cell is covered and nearer than the
 *     scene's depth at the pixel (so the world, sprites and other models in
 *     front still hide it, at full resolution). An uncovered cell next to a
 *     covered one becomes outline.
 *
 * `depthMap` exposes the layer's depth so later passes (mist, depth of field)
 * can treat the models as present. The layer needs a scene depth map
 * (camera-space Z, 0 where nothing is drawn) that does not contain the layer:
 * pass one in, or the layer makes its own.
 *
 * Off by default: nothing is created until `pixelSize` is set above 0.
 */

import type { Camera } from "@babylonjs/core/Cameras/camera";
import { Constants } from "@babylonjs/core/Engines/constants";
import { Effect } from "@babylonjs/core/Materials/effect";
import { RenderTargetTexture } from "@babylonjs/core/Materials/Textures/renderTargetTexture";
import { Color3, Color4 } from "@babylonjs/core/Maths/math.color";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import type { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import type { Observer } from "@babylonjs/core/Misc/observable";
import { PostProcess } from "@babylonjs/core/PostProcesses/postProcess";
import { DepthRenderer } from "@babylonjs/core/Rendering/depthRenderer";
import "@babylonjs/core/Rendering/depthRendererSceneComponent";
import type { Scene } from "@babylonjs/core/scene";
import { PostProcessingManager } from "../effects/PostProcessingManager";
import { filterRenderList } from "./FilteredRenderList";

const COMPOSITE = `
precision highp float;
varying vec2 vUV;
uniform sampler2D textureSampler;
uniform sampler2D layerColor;
uniform sampler2D layerDepth;
uniform sampler2D sceneDepth;
// Layer size in cells, and its inverse
uniform vec4 layerSize;
// x outline strength, y colour levels (0 = off), z depth tolerance (share of depth), w use scene depth
uniform vec4 params;
uniform vec3 outlineColor;
// Inner edges, after SHAG's cel outline (CelOutlinePostProcess) but per layer cell:
// x strength, y depth threshold (relative), z normal threshold, w world size of a cell per unit of depth
uniform vec4 edges;
// Kuwahara radius in cells (0 = off): flattens the cells into clean patches
uniform float clean;

vec4 cellColor(vec2 cell) {
  return textureLod(layerColor, (cell + 0.5) * layerSize.zw, 0.0);
}

float cellDepth(vec2 cell) {
  return textureLod(layerDepth, (cell + 0.5) * layerSize.zw, 0.0).r;
}

bool inFront(float modelZ) {
  if (params.w < 0.5) return true;
  float z = textureLod(sceneDepth, vUV, 0.0).r;
  // 0: nothing drawn (sky)
  return z <= 0.0 || modelZ <= z * (1.0 + params.z);
}

// The cell's surface normal in view space, from its depth and its right and lower neighbours
vec3 cellNormal(vec2 cell, float z) {
  float zr = cellDepth(cell + vec2(1.0, 0.0));
  float zd = cellDepth(cell + vec2(0.0, -1.0));
  if (zr <= 0.0) zr = z;
  if (zd <= 0.0) zd = z;
  float span = max(1e-4, z * edges.w);
  return normalize(vec3(z - zr, z - zd, span));
}

// 0..1: how much this covered cell sits on an inner edge (a step in depth or a crease)
float innerEdge(vec2 cell, float z) {
  if (edges.x <= 0.0) return 0.0;
  // Depth step: draw on the far side only, so lines stay one cell wide
  float stepEdge = 0.0;
  vec3 n = cellNormal(cell, z);
  vec2 offsets[2];
  offsets[0] = vec2(1.0, 0.0);
  offsets[1] = vec2(0.0, -1.0);
  float crease = 0.0;
  for (int i = 0; i < 2; i++) {
    vec2 nb = cell + offsets[i];
    float zn = cellDepth(nb);
    if (zn <= 0.0 || cellColor(nb).a <= 0.5) continue;
    if ((z - zn) / max(z, 1e-3) > edges.y) stepEdge = 1.0;
    vec3 m = cellNormal(nb, zn);
    crease = max(crease, 1.0 - abs(dot(n, m)));
  }
  return max(stepEdge, crease > edges.z ? 1.0 : 0.0) * edges.x;
}

float luma(vec3 c) {
  return dot(c, vec3(0.299, 0.587, 0.114));
}

// Kuwahara over covered cells: of the four (r+1) x (r+1) quadrants round the
// cell, take the mean colour of the one with the least variance. Flat areas
// stay flat, edges stay sharp, and lone stray pixels disappear.
vec3 kuwahara(vec2 cell, vec3 fallback) {
  float r = clean;
  vec3 best = fallback;
  float bestVariance = 1e30;
  for (int q = 0; q < 4; q++) {
    vec2 dir = vec2(q == 0 || q == 2 ? -1.0 : 1.0, q < 2 ? -1.0 : 1.0);
    vec3 sum = vec3(0.0);
    float sum2 = 0.0;
    float count = 0.0;
    for (int j = 0; j <= 3; j++) {
      for (int i = 0; i <= 3; i++) {
        if (float(i) > r || float(j) > r) continue;
        vec4 s = cellColor(cell + dir * vec2(float(i), float(j)));
        if (s.a <= 0.5) continue;
        float l = luma(s.rgb);
        sum += s.rgb;
        sum2 += l * l;
        count += 1.0;
      }
    }
    if (count < 1.0) continue;
    vec3 mean = sum / count;
    float m = luma(mean);
    float variance = sum2 / count - m * m;
    if (variance < bestVariance) {
      bestVariance = variance;
      best = mean;
    }
  }
  return best;
}

void main(void) {
  vec4 base = texture2D(textureSampler, vUV);
  vec2 cell = floor(vUV * layerSize.xy);
  vec4 c = cellColor(cell);
  if (c.a > 0.5) {
    float z = cellDepth(cell);
    if (inFront(z)) {
      vec3 color = clean > 0.5 ? kuwahara(cell, c.rgb) : c.rgb;
      if (params.y > 1.5) color = floor(color * (params.y - 1.0) + 0.5) / (params.y - 1.0);
      color = mix(color, outlineColor, innerEdge(cell, z));
      gl_FragColor = vec4(color, base.a);
      return;
    }
  } else if (params.x > 0.0) {
    // Outline: the nearest covered neighbour's depth decides whether it shows
    float nearest = 1e30;
    vec2 offsets[4];
    offsets[0] = vec2(1.0, 0.0);
    offsets[1] = vec2(-1.0, 0.0);
    offsets[2] = vec2(0.0, 1.0);
    offsets[3] = vec2(0.0, -1.0);
    for (int i = 0; i < 4; i++) {
      vec2 n = cell + offsets[i];
      if (cellColor(n).a > 0.5) nearest = min(nearest, cellDepth(n));
    }
    if (nearest < 1e29 && inFront(nearest)) {
      gl_FragColor = vec4(mix(base.rgb, outlineColor, params.x), base.a);
      return;
    }
  }
  gl_FragColor = base;
}
`;

export interface PixelLayerSettings {
  /** Screen pixels per layer pixel; 0 turns the layer off (models draw normally). */
  pixelSize: number;
  /** Outline opacity round silhouettes, 0..1. */
  outline: number;
  outlineColor: Color3;
  /** Snap each colour channel to this many levels (0 = off). */
  levels: number;
  /** Depth tolerance against the scene, as a share of the depth (hides seams where a model meets the ground). */
  depthTolerance: number;
  /** Inner edge lines (depth steps and creases inside the silhouette), 0..1. */
  edges: number;
  /** A depth step larger than this share of the depth draws an edge (like r_cel_depth_threshold). */
  edgeDepth: number;
  /** A crease whose normals differ by more than this (1 - |cos|) draws an edge (like r_cel_normal_threshold). */
  edgeNormal: number;
  /** Kuwahara cleanup radius in cells, 0 = off (1 or 2): flat cartoon patches instead of noisy pixels. */
  clean: number;
}

export class PixelLayer {
  readonly settings: PixelLayerSettings = {
    pixelSize: 0,
    outline: 0.85,
    outlineColor: new Color3(0, 0, 0),
    clean: 0,
    levels: 0,
    depthTolerance: 0.004,
    edges: 0.6,
    edgeDepth: 0.1,
    edgeNormal: 0.3,
  };
  private readonly meshes: AbstractMesh[] = [];
  private color: RenderTargetTexture | null = null;
  private depth: DepthRenderer | null = null;
  private ownSceneDepth: DepthRenderer | null = null;
  private composite: PostProcess | null = null;
  private readonly hooks: { target: RenderTargetTexture; before: Observer<unknown>; after: Observer<unknown> }[] = [];
  private readonly includes = new Set<RenderTargetTexture>();
  private resizeObserver: Observer<unknown> | null = null;
  private beforeRender: Observer<Scene> | null = null;
  private builtSize = 0;

  constructor(
    private readonly scene: Scene,
    private readonly camera: Camera,
    /** The scene's depth map (camera-space Z, cleared to 0), or null for the layer to make its own. */
    private readonly sceneDepth: () => RenderTargetTexture | null = () => null,
  ) {
    Effect.ShadersStore.pixelLayerCompositeFragmentShader = COMPOSITE;
  }

  /** The layer's depth (camera-space Z, 0 where empty), for passes that should see the models. */
  get depthMap(): RenderTargetTexture | null {
    return this.depth?.getDepthMap() ?? null;
  }

  get active(): boolean {
    return this.color !== null;
  }

  /** Put a mesh, or every mesh under a node, on the layer. */
  add(node: AbstractMesh | TransformNode): void {
    const meshes = node.getChildMeshes(false);
    if ((node as AbstractMesh).getTotalVertices) meshes.push(node as AbstractMesh);
    for (const mesh of meshes) {
      if (this.meshes.includes(mesh) || !mesh.getTotalVertices()) continue;
      this.meshes.push(mesh);
      if (this.active) mesh.isVisible = false;
    }
  }

  remove(node: AbstractMesh | TransformNode): void {
    const meshes = node.getChildMeshes(false);
    if ((node as AbstractMesh).getTotalVertices) meshes.push(node as AbstractMesh);
    for (const mesh of meshes) {
      const index = this.meshes.indexOf(mesh);
      if (index < 0) continue;
      this.meshes.splice(index, 1);
      mesh.isVisible = true;
    }
  }

  /** Let another render target (a shadow map) see the layer's meshes. */
  includeIn(target: RenderTargetTexture): void {
    this.includes.add(target);
    if (this.active) this.hook(target);
  }

  /** Apply `settings`: builds, resizes or tears down the layer. */
  update(): void {
    const size = Math.max(0, Math.round(this.settings.pixelSize));
    if (size < 2) {
      this.teardown();
      return;
    }
    if (size !== this.builtSize) {
      this.teardown();
      this.build(size);
    }
  }

  private setVisible(on: boolean): void {
    for (const mesh of this.meshes) mesh.isVisible = on;
  }

  private hook(target: RenderTargetTexture): void {
    if (this.hooks.some((h) => h.target === target)) return;
    const before = target.onBeforeRenderObservable.add(() => this.setVisible(true)) as Observer<unknown>;
    const after = target.onAfterRenderObservable.add(() => this.setVisible(false)) as Observer<unknown>;
    this.hooks.push({ target, before, after });
  }

  private cells(size: number): { width: number; height: number } {
    const engine = this.scene.getEngine();
    return {
      width: Math.max(1, Math.ceil(engine.getRenderWidth() / size)),
      height: Math.max(1, Math.ceil(engine.getRenderHeight() / size)),
    };
  }

  private build(size: number): void {
    const engine = this.scene.getEngine();
    const caps = engine.getCaps();
    const floatType = caps.textureFloatRender
      ? Constants.TEXTURETYPE_FLOAT
      : caps.textureHalfFloatRender
        ? Constants.TEXTURETYPE_HALF_FLOAT
        : Constants.TEXTURETYPE_UNSIGNED_BYTE;
    const cells = this.cells(size);

    const color = new RenderTargetTexture("pixelLayerColor", cells, this.scene, {
      generateMipMaps: false,
      generateDepthBuffer: true,
      samplingMode: Constants.TEXTURE_NEAREST_SAMPLINGMODE,
      type: Constants.TEXTURETYPE_HALF_FLOAT,
    });
    color.wrapU = Constants.TEXTURE_CLAMP_ADDRESSMODE;
    color.wrapV = Constants.TEXTURE_CLAMP_ADDRESSMODE;
    color.activeCamera = this.camera;
    color.renderList = this.meshes;
    color.clearColor = new Color4(0, 0, 0, 0);
    color.renderParticles = false;
    color.renderSprites = false;
    this.scene.customRenderTargets.push(color);
    this.color = color;

    const depth = new DepthRenderer(
      this.scene,
      floatType,
      this.camera,
      false,
      Constants.TEXTURE_NEAREST_SAMPLINGMODE,
      true,
      "pixelLayerDepth",
    );
    const depthMap = depth.getDepthMap();
    depthMap.renderList = this.meshes;
    depthMap.resize(cells);
    this.camera.customRenderTargets.push(depthMap);
    this.depth = depth;

    // Scene depth without the layer: the given one, or our own
    if (!this.sceneDepth()) {
      const own = new DepthRenderer(
        this.scene,
        floatType,
        this.camera,
        false,
        Constants.TEXTURE_NEAREST_SAMPLINGMODE,
        true,
        "pixelLayerSceneDepth",
      );
      filterRenderList(
        own.getDepthMap(),
        (mesh) => mesh.isVisible && mesh.isEnabled() && !mesh.material?.needAlphaBlendingForMesh(mesh),
      );
      this.camera.customRenderTargets.push(own.getDepthMap());
      this.ownSceneDepth = own;
    }

    this.hook(color);
    this.hook(depthMap);
    for (const target of this.includes) this.hook(target);
    // Hidden from everything else, including the main view
    this.setVisible(false);
    // A target rendered while the meshes were hidden by an earlier frame's hook stays correct:
    // each frame starts hidden
    this.beforeRender = this.scene.onBeforeRenderObservable.add(() => this.setVisible(false));

    const composite = new PostProcess(
      "pixelLayerComposite",
      "pixelLayerComposite",
      ["layerSize", "params", "outlineColor", "edges", "clean"],
      ["layerColor", "layerDepth", "sceneDepth"],
      1.0,
      null,
      Constants.TEXTURE_NEAREST_SAMPLINGMODE,
      engine,
      false,
      undefined,
      Constants.TEXTURETYPE_HALF_FLOAT,
    );
    composite.onApply = (effect) => {
      const s = this.settings;
      const w = color.getSize().width;
      const h = color.getSize().height;
      effect.setFloat4("layerSize", w, h, 1 / w, 1 / h);
      const scene = this.sceneDepth() ?? this.ownSceneDepth?.getDepthMap() ?? null;
      effect.setFloat4(
        "params",
        Math.max(0, s.outline),
        Math.max(0, Math.round(s.levels)),
        s.depthTolerance,
        scene ? 1 : 0,
      );
      effect.setColor3("outlineColor", s.outlineColor);
      // World size of one cell per unit of depth, for normals from depth
      const fov = (this.camera as Camera & { fov?: number }).fov ?? 0.8;
      effect.setFloat("clean", Math.max(0, Math.min(3, Math.round(s.clean))));
      effect.setFloat4("edges", Math.max(0, s.edges), s.edgeDepth, s.edgeNormal, (2 * Math.tan(fov / 2)) / h);
      effect.setTexture("layerColor", color);
      effect.setTexture("layerDepth", depthMap);
      // WebGPU needs every sampler bound: without scene depth, bind the layer's own (unused)
      effect.setTexture("sceneDepth", scene ?? depthMap);
    };
    // First in the camera's chain, before mist, blur and grading, so the models get them too
    this.camera.attachPostProcess(composite, 0);
    this.composite = composite;
    PostProcessingManager.getInstance().rebuild();

    this.resizeObserver = engine.onResizeObservable.add(() => {
      const next = this.cells(size);
      color.resize(next);
      depthMap.resize(next);
    }) as Observer<unknown>;
    this.builtSize = size;
  }

  private teardown(): void {
    if (!this.color) return;
    for (const { target, before, after } of this.hooks) {
      target.onBeforeRenderObservable.remove(before as never);
      target.onAfterRenderObservable.remove(after as never);
    }
    this.hooks.length = 0;
    if (this.beforeRender) this.scene.onBeforeRenderObservable.remove(this.beforeRender);
    this.beforeRender = null;
    if (this.resizeObserver) this.scene.getEngine().onResizeObservable.remove(this.resizeObserver as never);
    this.resizeObserver = null;
    const index = this.scene.customRenderTargets.indexOf(this.color);
    if (index >= 0) this.scene.customRenderTargets.splice(index, 1);
    this.color.dispose();
    this.color = null;
    for (const renderer of [this.depth, this.ownSceneDepth]) {
      if (!renderer) continue;
      const map = renderer.getDepthMap();
      const i = this.camera.customRenderTargets.indexOf(map);
      if (i >= 0) this.camera.customRenderTargets.splice(i, 1);
      renderer.dispose();
    }
    this.depth = null;
    this.ownSceneDepth = null;
    this.composite?.dispose(this.camera);
    this.composite = null;
    PostProcessingManager.getInstance().rebuild();
    this.setVisible(true);
    this.builtSize = 0;
  }

  dispose(): void {
    this.teardown();
    this.meshes.length = 0;
    this.includes.clear();
  }
}
