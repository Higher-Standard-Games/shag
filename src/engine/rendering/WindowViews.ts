/**
 * Views out of a building: surfaces that show a captured outside instead of
 * their own texture, with parallax. For cutaway (side-view) interiors whose
 * windows and edges look out on a place modelled elsewhere, for example the
 * district street a building stands on.
 *
 * The outside is captured once into a cubemap: any meshes the caller hands
 * over (typically a district tile loaded out of sight) are rendered from one
 * point, with a gradient sky behind them. A view surface then casts each
 * pixel's view ray into a box round that point (box projection, as for
 * reflection volumes) and samples the cube where the ray leaves the box, so
 * what a window shows slides behind its frame as the camera moves, and each
 * window sees its own part of the street. Rays are cast from points snapped
 * to a grid of `pixel` units, so the view is drawn in the same chunky pixels
 * as the world's textures.
 *
 * Two kinds of surface: a "window" keeps a little of its own lit glass over
 * the view; a "backdrop" (a big plane past the building's edges) shows only
 * the view. Both show it at the outside's own light, not the room's
 * lightmap.
 *
 * Off unless used: nothing is made until `setSource` and `attach` are called.
 */

import { VertexBuffer } from "@babylonjs/core/Buffers/buffer";
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine";
import type { Material } from "@babylonjs/core/Materials/material";
import { MaterialPluginBase } from "@babylonjs/core/Materials/materialPluginBase";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture";
import { RawCubeTexture } from "@babylonjs/core/Materials/Textures/rawCubeTexture";
import type { RenderTargetTexture } from "@babylonjs/core/Materials/Textures/renderTargetTexture";
import type { UniformBuffer } from "@babylonjs/core/Materials/uniformBuffer";
import { Color3, Color4 } from "@babylonjs/core/Maths/math.color";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import { CreateSphere } from "@babylonjs/core/Meshes/Builders/sphereBuilder";
import type { Mesh } from "@babylonjs/core/Meshes/mesh";
import type { SubMesh } from "@babylonjs/core/Meshes/subMesh";
import { ReflectionProbe } from "@babylonjs/core/Probes/reflectionProbe";
import type { Scene } from "@babylonjs/core/scene";

export type ViewSurface = "window" | "backdrop";

/** Where the view is seen from, in the scene the view surfaces are in (Babylon space). */
export interface ViewPlacement {
  /** The capture point, as it stands in this scene. */
  centre: Vector3;
  /** The box rays are cast into: roughly the street canyon outside (walls opposite, ground, sky). */
  min: Vector3;
  max: Vector3;
}

export interface ViewSettings {
  /** Size of a view pixel, world units (the world's art pixel is 3). */
  pixel: number;
  /** Brightness of the view. */
  strength: number;
  /** Aerial haze over the view: colour and amount 0..1. */
  haze: Color3;
  hazeAmount: number;
  /** Share of a window's own glass kept over the view, 0..1. */
  glass: number;
}

export interface ViewSky {
  zenith: Color3;
  horizon: Color3;
  /** Below the horizon, past the captured meshes. */
  ground: Color3;
}

/** Meshes in this layer are drawn only by the capture, not by the scene's cameras. */
export const VIEW_SOURCE_LAYER = 0x10000000;

const GLSL = `
uniform samplerCube windowViewCube;
vec3 wvLook(vec3 p, vec3 v) {
  vec3 q = (floor(p / viewMin.w) + 0.5) * viewMin.w;
  vec3 vv = v + vec3(v.x >= 0.0 ? 1e-4 : -1e-4, v.y >= 0.0 ? 1e-4 : -1e-4, v.z >= 0.0 ? 1e-4 : -1e-4);
  vec3 tf = max((viewMax.xyz - q) / vv, (viewMin.xyz - q) / vv);
  float d = max(0.0, min(min(tf.x, tf.y), tf.z));
  vec3 dir = q + vv * d - viewCentre.xyz;
  dir.y *= viewCentre.w;
  return textureCubeLodEXT(windowViewCube, dir, 0.0).rgb;
}
`;

const WGSL = `
var windowViewCube: texture_cube<f32>;
var windowViewCubeSampler: sampler;
fn wvLook(p: vec3f, v: vec3f) -> vec3f {
  let q = (floor(p / uniforms.viewMin.w) + 0.5) * uniforms.viewMin.w;
  let vv = v + select(vec3f(-1e-4), vec3f(1e-4), v >= vec3f(0.0));
  let tf = max((uniforms.viewMax.xyz - q) / vv, (uniforms.viewMin.xyz - q) / vv);
  let d = max(0.0, min(min(tf.x, tf.y), tf.z));
  var dir = q + vv * d - uniforms.viewCentre.xyz;
  dir.y *= uniforms.viewCentre.w;
  return textureSampleLevel(windowViewCube, windowViewCubeSampler, dir, 0.0).rgb;
}
`;

interface Shared {
  placement: ViewPlacement;
  settings: ViewSettings;
  eye: Vector3;
  cube: RenderTargetTexture | null;
  placeholder: BaseTexture | null;
}

class WindowViewPlugin extends MaterialPluginBase {
  static readonly NAME = "WindowView";

  constructor(
    material: Material,
    private readonly shared: Shared,
    private readonly surface: ViewSurface,
  ) {
    // After the caster shadows and reflections: the view replaces the lit colour
    super(material, WindowViewPlugin.NAME, 400, { WINDOW_VIEW: false }, true, false);
    this._enable(true);
  }

  override getClassName(): string {
    return "WindowViewPlugin";
  }

  override isCompatible(language: ShaderLanguage): boolean {
    return language === ShaderLanguage.GLSL || language === ShaderLanguage.WGSL;
  }

  override prepareDefines(defines: Record<string, unknown>): void {
    defines.WINDOW_VIEW = true;
  }

  override getSamplers(samplers: string[]): void {
    samplers.push("windowViewCube");
  }

  override getActiveTextures(textures: BaseTexture[]): void {
    const cube = this.shared.cube ?? this.shared.placeholder;
    if (cube) textures.push(cube);
  }

  override getUniforms(language?: ShaderLanguage) {
    const names = ["viewCentre", "viewMin", "viewMax", "viewEye", "viewHaze"];
    return {
      ubo: names.map((name) => ({ name, size: 4, type: "vec4" })),
      fragment: language === ShaderLanguage.WGSL ? "" : `${names.map((n) => `uniform vec4 ${n};`).join("\n")}\n`,
    };
  }

  override hardBindForSubMesh(buffer: UniformBuffer, _scene: Scene, _engine: AbstractEngine, _subMesh: SubMesh): void {
    const { placement: p, settings: s, eye, cube } = this.shared;
    // Babylon's probe cubes are stored upside down (INVCUBIC, mode 6): flip y to read them
    const flip = cube?.coordinatesMode === 6 ? -1 : 1;
    buffer.updateFloat4("viewCentre", p.centre.x, p.centre.y, p.centre.z, flip);
    buffer.updateFloat4("viewMin", p.min.x, p.min.y, p.min.z, Math.max(0.25, s.pixel));
    buffer.updateFloat4("viewMax", p.max.x, p.max.y, p.max.z, Math.max(0, s.strength));
    const glass = this.surface === "window" ? Math.max(0, Math.min(1, s.glass)) : 0;
    buffer.updateFloat4("viewEye", eye.x, eye.y, eye.z, glass);
    buffer.updateFloat4("viewHaze", s.haze.r, s.haze.g, s.haze.b, Math.max(0, Math.min(1, s.hazeAmount)));
  }

  override bindForSubMesh(buffer: UniformBuffer): void {
    // Here, not in hardBindForSubMesh: that runs before the material binds its
    // effect, so the cube could miss the effect (WebGPU bind group, WebGL unit)
    const texture = this.shared.cube ?? this.shared.placeholder;
    if (texture) buffer.setTexture("windowViewCube", texture);
  }

  override getCustomCode(shaderType: string, language?: ShaderLanguage): Record<string, string> | null {
    if (shaderType !== "fragment") return null;
    if (language === ShaderLanguage.WGSL) {
      return {
        CUSTOM_FRAGMENT_DEFINITIONS: `#ifdef WINDOW_VIEW\n${WGSL}\n#endif\n`,
        CUSTOM_FRAGMENT_BEFORE_FOG: `
#ifdef WINDOW_VIEW
{
  let wvP = fragmentInputs.vPositionW;
  let wvSeen = mix(wvLook(wvP, normalize(wvP - uniforms.viewEye.xyz)), uniforms.viewHaze.rgb, uniforms.viewHaze.a) * uniforms.viewMax.w;
  color = vec4f(mix(wvSeen, color.rgb, uniforms.viewEye.w), color.a);
}
#endif
`,
      };
    }
    return {
      CUSTOM_FRAGMENT_DEFINITIONS: `#ifdef WINDOW_VIEW\n${GLSL}\n#endif\n`,
      CUSTOM_FRAGMENT_BEFORE_FOG: `
#ifdef WINDOW_VIEW
{
  vec3 wvSeen = mix(wvLook(vPositionW, normalize(vPositionW - viewEye.xyz)), viewHaze.rgb, viewHaze.a) * viewMax.w;
  color.rgb = mix(wvSeen, color.rgb, viewEye.w);
}
#endif
`,
    };
  }
}

const CUBE_SIZE = 512;

export class WindowViews {
  readonly settings: ViewSettings = {
    pixel: 3,
    strength: 1,
    haze: new Color3(0.62, 0.6, 0.55),
    hazeAmount: 0.12,
    glass: 0.15,
  };
  private readonly shared: Shared;
  private readonly plugins: WindowViewPlugin[] = [];
  private probe: ReflectionProbe | null = null;
  private sky: Mesh | null = null;
  private source: AbstractMesh[] = [];
  private pending = false;
  private observer: ReturnType<Scene["onBeforeRenderObservable"]["add"]> = null;
  /** Called after each capture (for example to log it). */
  onCaptured: (() => void) | null = null;

  constructor(private readonly scene: Scene) {
    this.shared = {
      placement: { centre: Vector3.Zero(), min: new Vector3(-1, -1, -1), max: new Vector3(1, 1, 1) },
      settings: this.settings,
      eye: new Vector3(),
      cube: null,
      placeholder: null,
    };
  }

  get placement(): ViewPlacement {
    return this.shared.placement;
  }

  /**
   * What the view shows: `meshes` (moved into VIEW_SOURCE_LAYER, so only the
   * capture draws them), seen from `from` (where the capture point is among
   * them), and how that point maps into this scene (`placement`).
   */
  setSource(meshes: readonly AbstractMesh[], from: Vector3, placement: ViewPlacement, sky: ViewSky): void {
    this.disposeCapture();
    this.shared.placement = {
      centre: placement.centre.clone(),
      min: Vector3.Minimize(placement.min, placement.max),
      max: Vector3.Maximize(placement.min, placement.max),
    };
    for (const mesh of meshes) mesh.layerMask = VIEW_SOURCE_LAYER;
    this.source = [...meshes];
    this.sky = this.makeSky(from);
    this.setSky(sky);
    const probe = new ReflectionProbe("windowView", CUBE_SIZE, this.scene, false);
    probe.position.copyFrom(from);
    probe.refreshRate = 0;
    probe.cubeTexture.activeCamera = this.scene.activeCamera;
    probe.cubeTexture.renderParticles = false;
    probe.cubeTexture.renderSprites = false;
    probe.cubeTexture.clearColor = new Color4(0, 0, 0, 1);
    probe.renderList?.push(...this.source, this.sky);
    this.probe = probe;
    this.shared.cube = probe.cubeTexture;
    this.pending = true;
    this.observer = this.scene.onBeforeRenderObservable.add(() => {
      if (this.pending) this.pending = !this.capture();
    });
  }

  /** The capture's sky; call `recapture` after changing it. */
  setSky(sky: ViewSky): void {
    const mesh = this.sky;
    if (!mesh) return;
    const positions = mesh.getVerticesData(VertexBuffer.PositionKind);
    if (!positions) return;
    const colors = new Float32Array((positions.length / 3) * 4);
    const radius = mesh.metadata?.radius ?? 1;
    for (let i = 0; i < positions.length / 3; i++) {
      const up = positions[i * 3 + 1] / radius;
      const c =
        up >= 0
          ? Color3.Lerp(sky.horizon, sky.zenith, Math.min(1, Math.sqrt(up * 2.2)))
          : Color3.Lerp(sky.horizon, sky.ground, Math.min(1, -up * 8));
      colors.set([c.r, c.g, c.b, 1], i * 4);
    }
    mesh.setVerticesData(VertexBuffer.ColorKind, colors, true);
  }

  /** Put the view on the materials of `meshes` that `surfaceOf` names a kind for. Returns how many took it. */
  attach(meshes: readonly AbstractMesh[], surfaceOf: (mesh: AbstractMesh) => ViewSurface | null): number {
    if (!this.shared.placeholder) {
      // Until the capture is in, views show a dark grey
      const grey = new Uint8Array([24, 24, 26, 255]);
      this.shared.placeholder = new RawCubeTexture(this.scene, [grey, grey, grey, grey, grey, grey], 1);
    }
    let count = 0;
    const done = new Set<Material>();
    for (const mesh of meshes) {
      const material = mesh.material;
      const surface = surfaceOf(mesh);
      if (!material || !surface || done.has(material)) continue;
      done.add(material);
      if (material.getClassName() !== "StandardMaterial") continue;
      if (material.pluginManager?.getPlugin(WindowViewPlugin.NAME)) continue;
      if (material.isFrozen) material.unfreeze();
      this.plugins.push(new WindowViewPlugin(material, this.shared, surface));
      material.markDirty(true);
      count++;
    }
    return count;
  }

  /** Take the capture again on the next frame that can (the clock or weather moved). */
  recapture(): void {
    if (this.probe) this.pending = true;
  }

  get captured(): boolean {
    return !!this.probe && !this.pending;
  }

  /** Follow the camera; call once a frame. */
  update(eye: Vector3): void {
    this.shared.eye.copyFrom(eye);
  }

  private capture(): boolean {
    const probe = this.probe;
    if (!probe) return true;
    const meshes = this.source.filter((m) => !m.isDisposed() && m.isEnabled());
    if (meshes.some((m) => !m.isReady(true) || (m.material && !m.material.isReady(m)))) return false;
    if (!probe.cubeTexture.isReadyForRendering()) return false;
    // SHAG keeps BSP visibility (PVS) in isVisible: the capture sees everything
    const visibility = meshes.map((m) => m.isVisible);
    try {
      for (const mesh of meshes) mesh.isVisible = true;
      probe.cubeTexture.render(false);
    } finally {
      meshes.forEach((m, i) => {
        m.isVisible = visibility[i];
      });
    }
    this.onCaptured?.();
    return true;
  }

  private makeSky(from: Vector3): Mesh {
    const radius = 40000;
    const sky = CreateSphere("windowViewSky", { diameter: radius * 2, segments: 24, sideOrientation: 1 }, this.scene);
    sky.position.copyFrom(from);
    sky.metadata = { radius };
    sky.layerMask = VIEW_SOURCE_LAYER;
    sky.infiniteDistance = false;
    const material = new StandardMaterial("windowViewSky", this.scene);
    material.disableLighting = true;
    material.emissiveColor = Color3.White();
    material.backFaceCulling = false;
    material.fogEnabled = false;
    sky.material = material;
    sky.useVertexColors = true;
    return sky;
  }

  private disposeCapture(): void {
    if (this.observer) this.scene.onBeforeRenderObservable.remove(this.observer);
    this.observer = null;
    this.probe?.dispose();
    this.probe = null;
    this.shared.cube = null;
    this.sky?.material?.dispose();
    this.sky?.dispose();
    this.sky = null;
    this.source = [];
    this.pending = false;
  }

  dispose(): void {
    this.disposeCapture();
    for (const plugin of this.plugins) plugin.dispose();
    this.plugins.length = 0;
    this.shared.placeholder?.dispose();
    this.shared.placeholder = null;
  }
}
