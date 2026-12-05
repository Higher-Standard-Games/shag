/**
 * A 3D model shown as a pixel-art sprite ("virtual pixels").
 *
 * The model (any meshes under one root, skinned or not) lives on a layer the
 * main camera does not draw. Each frame an orthographic camera looks at it
 * from the main camera's direction and renders it into a small texture, one
 * texel per `unitsPerPixel` world units, with no anti-aliasing. The model is
 * shaded flat: its own colour times a few light bands from a fixed key light,
 * so it reads as drawn. That texture is the sheet of a `LitSprite` standing
 * where the model stands, so the sprite gets the light grid, the shadow map,
 * the outline, the rim light and pixel-art anti-aliasing like a drawn one.
 *
 * Held poses are the caller's: step the animation (SHAG's
 * `PlayerModelManager.stepAnimation`) and the texture shows whatever pose the
 * model is in. `directions` snaps the view to that many angles around the
 * model (0 = follow the camera exactly) for a classic "drawn in N directions"
 * look; it also means the texture only changes on a step or a new angle.
 *
 * The capture looks down at the model at the camera's pitch, while the
 * sprite stands upright; the sprite is stretched by 1 / cos(pitch) so the
 * picture lands on screen at the size it was captured.
 */

import type { Camera } from "@babylonjs/core/Cameras/camera";
import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera";
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine";
import { Constants } from "@babylonjs/core/Engines/constants";
import { ShaderStore } from "@babylonjs/core/Engines/shaderStore";
import { Effect } from "@babylonjs/core/Materials/effect";
import { EffectRenderer, EffectWrapper } from "@babylonjs/core/Materials/effectRenderer";
import type { Material } from "@babylonjs/core/Materials/material";
import type { MaterialDefines } from "@babylonjs/core/Materials/materialDefines";
import { MaterialPluginBase } from "@babylonjs/core/Materials/materialPluginBase";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture";
import { RenderTargetTexture } from "@babylonjs/core/Materials/Textures/renderTargetTexture";
import type { Texture } from "@babylonjs/core/Materials/Textures/texture";
import type { UniformBuffer } from "@babylonjs/core/Materials/uniformBuffer";
import { Color3, Color4 } from "@babylonjs/core/Maths/math.color";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import type { SubMesh } from "@babylonjs/core/Meshes/subMesh";
import type { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import type { Scene } from "@babylonjs/core/scene";
import { LitSprite, type LitSpriteOptions } from "./LitSprite";

/**
 * Tolerance merge, one pass: each opaque pixel becomes the mean of itself
 * and the neighbours whose colour is within `tolerance` of its own (RGB
 * distance, 0..1.73). Repeated, close shades flow together into one colour
 * per patch, like a paint program's fuzzy select with a tolerance, while
 * edges between clearly different colours stay. The last pass can snap the
 * result to `levels` per channel so patches land on the same colour frame
 * after frame. Drawn with Babylon's EffectRenderer between the capture and
 * its scratch target, outside any camera's post-processing.
 */
const MERGE_VERTEX = `attribute vec2 position;
void main(void) {
  gl_Position = vec4(position, 0.0, 1.0);
}`;

const MERGE_FRAGMENT = `precision highp float;
uniform highp sampler2D mergeSource;
uniform float tolerance;
uniform float levels;
void main(void) {
  ivec2 p = ivec2(gl_FragCoord.xy);
  ivec2 size = textureSize(mergeSource, 0);
  vec4 c = texelFetch(mergeSource, p, 0);
  vec3 sum = c.rgb;
  float n = 1.0;
  for (int y = -1; y <= 1; y++) {
    for (int x = -1; x <= 1; x++) {
      vec4 s = texelFetch(mergeSource, clamp(p + ivec2(x, y), ivec2(0), size - 1), 0);
      if ((x != 0 || y != 0) && s.a >= 0.5 && distance(s.rgb, c.rgb) <= tolerance) { sum += s.rgb; n += 1.0; }
    }
  }
  vec3 m = sum / n;
  if (levels > 0.0) m = floor(m * levels + 0.5) / levels;
  gl_FragColor = c.a < 0.5 ? c : vec4(m, c.a);
}`;

const MERGE_VERTEX_WGSL = `attribute position: vec2f;
@vertex
fn main(input: VertexInputs) -> FragmentInputs {
  vertexOutputs.position = vec4f(vertexInputs.position, 0.0, 1.0);
}`;

const MERGE_FRAGMENT_WGSL = `var mergeSource: texture_2d<f32>;
uniform tolerance: f32;
uniform levels: f32;
@fragment
fn main(input: FragmentInputs) -> FragmentOutputs {
  let p = vec2i(fragmentInputs.position.xy);
  let size = vec2i(textureDimensions(mergeSource, 0));
  let c = textureLoad(mergeSource, p, 0);
  var sum = c.rgb;
  var n = 1.0;
  for (var y = -1; y <= 1; y++) {
    for (var x = -1; x <= 1; x++) {
      let s = textureLoad(mergeSource, clamp(p + vec2i(x, y), vec2i(0), size - vec2i(1)), 0);
      if ((x != 0 || y != 0) && s.a >= 0.5 && distance(s.rgb, c.rgb) <= uniforms.tolerance) {
        sum += s.rgb;
        n += 1.0;
      }
    }
  }
  var m = sum / n;
  if (uniforms.levels > 0.0) {
    m = floor(m * uniforms.levels + 0.5) / uniforms.levels;
  }
  fragmentOutputs.color = select(vec4f(m, c.a), c, c.a < 0.5);
}`;

/** One merge renderer and effect per engine, shared by every model sprite. */
interface MergeEffect {
  renderer: EffectRenderer;
  wrapper: EffectWrapper;
  /** What the next pass reads and with which settings. */
  pass: { source: BaseTexture | null; tolerance: number; levels: number };
}

const mergeEffects = new WeakMap<AbstractEngine, MergeEffect>();

function mergeEffect(engine: AbstractEngine): MergeEffect {
  let entry = mergeEffects.get(engine);
  if (!entry) {
    const webgpu = engine.isWebGPU;
    if (webgpu) {
      ShaderStore.ShadersStoreWGSL.modelSpriteMergeVertexShader = MERGE_VERTEX_WGSL;
      ShaderStore.ShadersStoreWGSL.modelSpriteMergeFragmentShader = MERGE_FRAGMENT_WGSL;
    } else {
      Effect.ShadersStore.modelSpriteMergeVertexShader = MERGE_VERTEX;
      Effect.ShadersStore.modelSpriteMergeFragmentShader = MERGE_FRAGMENT;
    }
    const pass: MergeEffect["pass"] = { source: null, tolerance: 0, levels: 0 };
    entry = {
      pass,
      renderer: new EffectRenderer(engine),
      wrapper: new EffectWrapper({
        engine,
        name: "modelSpriteMerge",
        vertexShader: "modelSpriteMerge",
        fragmentShader: "modelSpriteMerge",
        useShaderStore: true,
        uniformNames: ["tolerance", "levels"],
        samplerNames: ["mergeSource"],
        shaderLanguage: webgpu ? ShaderLanguage.WGSL : ShaderLanguage.GLSL,
      }),
    };
    const { wrapper } = entry;
    wrapper.onApplyObservable.add(() => {
      if (pass.source) wrapper.effect.setTexture("mergeSource", pass.source);
      wrapper.effect.setFloat("tolerance", pass.tolerance);
      wrapper.effect.setFloat("levels", pass.levels);
    });
    mergeEffects.set(engine, entry);
  }
  return entry;
}

/** The layer model meshes draw on: no regular camera includes it. */
export const MODEL_SPRITE_LAYER = 0x20000000;

/** Babylon cameras' default layer mask: the layers a regular camera draws. */
const SCENE_LAYERS = 0x0fffffff;

/** The upright quads model sprites are drawn on, for passes that want to skip them. */
const spriteQuads = new WeakSet<AbstractMesh>();

/** Whether `mesh` is a model sprite's quad. */
export function isModelSpriteQuad(mesh: AbstractMesh): boolean {
  return spriteQuads.has(mesh);
}

/** The models' own meshes. */
const modelMeshes = new WeakSet<AbstractMesh>();

/** Whether `mesh` belongs to a model sprite: its quad or one of its model's meshes. */
export function isModelSpritePart(mesh: AbstractMesh): boolean {
  return spriteQuads.has(mesh) || modelMeshes.has(mesh);
}

/** The capture's fixed key light (world space, towards the light). */
const CAPTURE_KEY = new Vector3(-0.5, 0.8, -0.6);

/** Flat banded shading for the capture: colour times N light bands. */
class FlatBandsPlugin extends MaterialPluginBase {
  static readonly NAME = "FlatBands";
  readonly key = CAPTURE_KEY.clone();
  /** Light bands (2 or more); fewer than 2 shades smoothly. */
  bands = 3;
  /** Brightness of the darkest band (1 = no shading). */
  shadeLow = 0.55;
  /** Multiplies the result (the light at the model, when drawn in the scene). */
  readonly tint = new Color3(1, 1, 1);
  /** Mixed over the colour before shading, by `fillAmount` (0 = the model's own colour). */
  readonly fill = new Color3(1, 1, 1);
  fillAmount = 0;
  /** The colour texture decodes to linear light (an sRGB texture): convert back for the sprite sheet. */
  linear = false;
  /** Read the colour texture this many mip levels down (0 = as is): busy textures become flat areas. */
  flatten = 0;
  /** Snap each colour channel to this many levels (0 = off): a small palette. */
  levels = 0;

  constructor(material: Material) {
    super(material, FlatBandsPlugin.NAME, 300, { MODEL_FLAT_BANDS: false }, true, false);
    this.registerForExtraEvents = true;
    this._enable(true);
  }

  override getClassName(): string {
    return "FlatBandsPlugin";
  }

  override isCompatible(language: ShaderLanguage): boolean {
    return language === ShaderLanguage.GLSL || language === ShaderLanguage.WGSL;
  }

  override prepareDefines(defines: MaterialDefines): void {
    defines.MODEL_FLAT_BANDS = true;
  }

  override getUniforms(language?: ShaderLanguage) {
    return {
      ubo: [
        { name: "modelKey", size: 4, type: "vec4" },
        { name: "modelParams", size: 4, type: "vec4" },
        { name: "modelTint", size: 4, type: "vec4" },
        { name: "modelFill", size: 4, type: "vec4" },
      ],
      fragment:
        language === ShaderLanguage.WGSL
          ? ""
          : "uniform vec4 modelKey;\nuniform vec4 modelParams;\nuniform vec4 modelTint;\nuniform vec4 modelFill;\n",
    };
  }

  override hardBindForSubMesh(buffer: UniformBuffer, _scene: Scene, _engine: AbstractEngine, _subMesh: SubMesh): void {
    const k = this.key.normalizeToNew();
    const bands = Math.round(this.bands);
    buffer.updateFloat4("modelKey", k.x, k.y, k.z, bands >= 2 ? bands : 0);
    buffer.updateFloat4(
      "modelParams",
      this.linear ? 1 / 2.2 : 1,
      Math.max(0, this.flatten),
      Math.max(0, Math.round(this.levels)),
      Math.max(0, Math.min(1, this.shadeLow)),
    );
    buffer.updateFloat4("modelTint", this.tint.r, this.tint.g, this.tint.b, 0);
    buffer.updateFloat4("modelFill", this.fill.r, this.fill.g, this.fill.b, Math.max(0, Math.min(1, this.fillAmount)));
  }

  override getCustomCode(shaderType: string, language?: ShaderLanguage): Record<string, string> | null {
    if (shaderType !== "fragment") return null;
    if (language === ShaderLanguage.WGSL) {
      return {
        CUSTOM_FRAGMENT_BEFORE_FOG: `
#ifdef MODEL_FLAT_BANDS
{
  let mbL = dot(normalize(normalW), uniforms.modelKey.xyz) * 0.5 + 0.5;
  let mbN = uniforms.modelKey.w;
  var mbB = clamp(mbL, 0.0, 1.0);
  if (mbN >= 2.0) {
    mbB = min(floor(mbB * mbN), mbN - 1.0) / (mbN - 1.0);
  }
  var mbC = baseColor.rgb;
#ifdef DIFFUSE
  if (uniforms.modelParams.y > 0.0) {
    mbC = textureSampleLevel(diffuseSampler, diffuseSamplerSampler, fragmentInputs.vDiffuseUV, uniforms.modelParams.y).rgb;
  }
#endif
  let mbG = vec3f(uniforms.modelParams.x);
  var mbOut = mix(pow(max(mbC, vec3f(0.0)), mbG), uniforms.modelFill.rgb, uniforms.modelFill.a);
  mbOut = mbOut * pow(vec3f(mix(uniforms.modelParams.w, 1.0, mbB)), mbG);
  if (uniforms.modelParams.z > 0.0) {
    mbOut = floor(mbOut * uniforms.modelParams.z + 0.5) / uniforms.modelParams.z;
  }
  color = vec4f(mbOut * uniforms.modelTint.rgb, color.a);
}
#endif
`,
      };
    }
    return {
      CUSTOM_FRAGMENT_BEFORE_FOG: `
#ifdef MODEL_FLAT_BANDS
{
  float mbL = dot(normalize(normalW), modelKey.xyz) * 0.5 + 0.5;
  float mbN = modelKey.w;
  float mbB = clamp(mbL, 0.0, 1.0);
  if (mbN >= 2.0) mbB = min(floor(mbB * mbN), mbN - 1.0) / (mbN - 1.0);
  vec3 mbC = baseColor.rgb;
#ifdef DIFFUSE
  if (modelParams.y > 0.0) mbC = textureLod(diffuseSampler, vDiffuseUV, modelParams.y).rgb;
#endif
  vec3 mbG = vec3(modelParams.x);
  vec3 mbOut = mix(pow(max(mbC, 0.0), mbG), modelFill.rgb, modelFill.a);
  mbOut *= pow(vec3(mix(modelParams.w, 1.0, mbB)), mbG);
  if (modelParams.z > 0.0) mbOut = floor(mbOut * modelParams.z + 0.5) / modelParams.z;
  color.rgb = mbOut * modelTint.rgb;
}
#endif
`,
    };
  }
}

const WHITE = new Color3(1, 1, 1);

export interface ModelSpriteOptions {
  /** Texture size in art pixels. */
  width: number;
  height: number;
  /** Art pixels of empty space under the feet. */
  footMargin?: number;
  sprite?: Partial<LitSpriteOptions>;
}

export class ModelSprite {
  readonly sprite: LitSprite;
  readonly texture: RenderTargetTexture;
  /** World units per art pixel. */
  readonly unitsPerPixel: number;
  /** Snap the view to this many angles around the model (0 = follow the camera). */
  directions = 0;
  /** Move the sprite in whole art pixels (as seen), so moving figures do not shimmer. */
  snap = false;
  private bodyShown = false;
  private readonly captureCamera: FreeCamera;
  private readonly bands: FlatBandsPlugin[] = [];
  private readonly materials = new Map<Material, StandardMaterial>();
  private readonly meshes: AbstractMesh[];
  private readonly footMargin: number;
  private lastKey = "";
  private readonly eye = new Vector3();
  private mergeTarget: RenderTargetTexture | null = null;
  private mergePasses = 0;
  private mergeTolerance = 0;
  private mergeLevels = 0;
  private captured = false;

  constructor(
    name: string,
    private readonly scene: Scene,
    private readonly viewCamera: Camera,
    private readonly root: TransformNode,
    unitsPerPixel: number,
    options: ModelSpriteOptions,
  ) {
    this.unitsPerPixel = unitsPerPixel;
    this.footMargin = options.footMargin ?? 1;
    this.meshes = root.getChildMeshes(false);
    if ((root as AbstractMesh).getTotalVertices) this.meshes.push(root as AbstractMesh);
    for (const mesh of this.meshes) {
      mesh.layerMask = MODEL_SPRITE_LAYER;
      mesh.isPickable = false;
      mesh.alwaysSelectAsActiveMesh = true;
      modelMeshes.add(mesh);
      if (mesh.material) mesh.material = this.flatten(mesh.material);
    }

    const camera = new FreeCamera(`${name}-capture`, Vector3.Zero(), scene, false);
    camera.mode = FreeCamera.ORTHOGRAPHIC_CAMERA;
    camera.layerMask = MODEL_SPRITE_LAYER;
    camera.minZ = 1;
    camera.maxZ = 2000;
    this.captureCamera = camera;

    const texture = new RenderTargetTexture(
      `${name}-texture`,
      { width: options.width, height: options.height },
      scene,
      { generateMipMaps: true, samplingMode: Constants.TEXTURE_NEAREST_NEAREST_MIPLINEAR },
    );
    texture.activeCamera = camera;
    texture.renderList = this.meshes;
    texture.clearColor = new Color4(0, 0, 0, 0);
    // Clamp: Babylon only clamps a render target made with plain nearest
    // sampling, and wrapping let the feet row bleed in as a line above the head
    texture.wrapU = Constants.TEXTURE_CLAMP_ADDRESSMODE;
    texture.wrapV = Constants.TEXTURE_CLAMP_ADDRESSMODE;
    texture.refreshRate = 0;
    texture.hasAlpha = true;
    texture.renderParticles = false;
    texture.renderSprites = false;
    // Rendered with the scene's own targets, before the frame, when its refresh counter is reset
    scene.customRenderTargets.push(texture);
    this.texture = texture;
    // A capture renders, then unbinds: merge after the unbind, outside its pass
    texture.onAfterRenderObservable.add(() => {
      this.captured = true;
    });
    texture.onAfterUnbindObservable.add(() => this.merge());

    this.sprite = new LitSprite(
      `${name}-sprite`,
      {
        texture: texture as unknown as Texture,
        frameWidth: options.width,
        frameHeight: options.height,
        columns: 1,
        rows: 1,
      },
      scene,
      { unitsPerPixel, ...options.sprite },
    );
    // The texture is drawn upright (row 0 at the top): show it the right way up
    this.sprite.setFrame(0, 0);
    spriteQuads.add(this.sprite.mesh);
  }

  /**
   * Show the model itself in the scene instead of its sprite: the meshes
   * join the regular layers, shaded by the same flat material (see
   * `setBodyLook`), and the sprite's quad leaves them. The capture still
   * runs, so the quad keeps casting the figure's shadow.
   */
  set body(on: boolean) {
    if (on === this.bodyShown) return;
    this.bodyShown = on;
    for (const mesh of this.meshes) mesh.layerMask = on ? MODEL_SPRITE_LAYER | SCENE_LAYERS : MODEL_SPRITE_LAYER;
    this.sprite.mesh.layerMask = on ? MODEL_SPRITE_LAYER << 1 : SCENE_LAYERS;
    if (!on) this.setBodyLook({});
  }

  get body(): boolean {
    return this.bodyShown;
  }

  /**
   * The flat material's other knobs: `tint` multiplies the colour (the light
   * at the model, when it is drawn in the scene), `fill` and `fillAmount` mix
   * a solid colour over the model's own, `shadeLow` is the darkest band's
   * brightness and `key` the direction towards the light (world space).
   * Left out, each goes back to the capture's default.
   */
  setBodyLook(look: { tint?: Color3; fill?: Color3; fillAmount?: number; shadeLow?: number; key?: Vector3 }): void {
    for (const band of this.bands) {
      band.tint.copyFrom(look.tint ?? WHITE);
      band.fill.copyFrom(look.fill ?? WHITE);
      band.fillAmount = look.fillAmount ?? 0;
      band.shadeLow = look.shadeLow ?? 0.55;
      band.key.copyFrom(look.key ?? CAPTURE_KEY);
    }
  }

  /** Light bands on the model (2 or more). */
  set bandCount(count: number) {
    for (const band of this.bands) band.bands = count;
  }

  /** Read the model's colours this many mip levels down (0 = as is), flattening busy textures. */
  set flatLevels(levels: number) {
    for (const band of this.bands) band.flatten = levels;
  }

  /** Snap colours to this many levels per channel (0 = off). */
  set colorLevels(levels: number) {
    for (const band of this.bands) band.levels = levels;
  }

  /**
   * Merge close shades in the capture into flat patches: `tolerance` is the
   * RGB distance two neighbours may differ by and still merge (0 = off, about
   * 0.05-0.2 is useful), `passes` how far a patch can spread (about one pixel
   * per pass), `levels` snaps the result per channel (0 = off).
   */
  setMerge(tolerance: number, passes: number, levels = 0): void {
    this.mergeTolerance = Math.max(0, tolerance);
    this.mergeLevels = Math.max(0, Math.round(levels));
    // Passes go there and back between the capture and a scratch target: an even count
    this.mergePasses = this.mergeTolerance > 0 ? 2 * Math.ceil(Math.max(1, Math.min(16, Math.round(passes))) / 2) : 0;
    if (this.mergePasses > 0 && !this.mergeTarget) {
      const { width, height } = this.texture.getSize();
      this.mergeTarget = new RenderTargetTexture(`${this.texture.name}-merge`, { width, height }, this.scene, {
        generateMipMaps: false,
        generateDepthBuffer: false,
        samplingMode: Constants.TEXTURE_NEAREST_SAMPLINGMODE,
      });
    } else if (this.mergePasses === 0 && this.mergeTarget) {
      this.mergeTarget.dispose();
      this.mergeTarget = null;
    }
  }

  /** After a capture: run the merge passes on it. */
  private merge(): void {
    const scratch = this.mergeTarget;
    if (!this.captured || !scratch || this.mergePasses === 0) return;
    this.captured = false;
    const engine = this.scene.getEngine();
    const { renderer, wrapper, pass } = mergeEffect(engine);
    if (!wrapper.effect.isReady()) return;
    const alphaMode = engine.getAlphaMode();
    engine.setAlphaMode(Constants.ALPHA_DISABLE);
    for (let i = 0; i < this.mergePasses; i++) {
      const source = i % 2 === 0 ? this.texture : scratch;
      const target = i % 2 === 0 ? scratch : this.texture;
      pass.source = source;
      pass.tolerance = this.mergeTolerance;
      pass.levels = i === this.mergePasses - 1 ? this.mergeLevels : 0;
      renderer.render(wrapper, target);
    }
    pass.source = null;
    engine.setAlphaMode(alphaMode);
    const internal = this.texture.getInternalTexture();
    if (internal?.generateMipMaps) engine.generateMipmaps(internal);
  }

  /** The model's own material, drawn flat (its colour texture only) with banded light. */
  private flatten(source: Material): StandardMaterial {
    const known = this.materials.get(source);
    if (known) return known;
    const material = new StandardMaterial(`${source.name}-flat`, this.scene);
    const albedo =
      (source as Material & { albedoTexture?: BaseTexture | null }).albedoTexture ??
      (source as Material & { diffuseTexture?: BaseTexture | null }).diffuseTexture ??
      null;
    if (albedo) material.diffuseTexture = albedo;
    const tint = (source as Material & { albedoColor?: Color3 }).albedoColor;
    material.diffuseColor = tint ? tint.clone() : new Color3(1, 1, 1);
    material.specularColor = Color3.Black();
    material.disableLighting = true;
    material.fogEnabled = false;
    material.backFaceCulling = source.backFaceCulling;
    const bands = new FlatBandsPlugin(material);
    // glTF colour textures are sRGB; Babylon decodes them to linear light when sampling
    const internal = (albedo as (BaseTexture & { _texture?: { _useSRGBBuffer?: boolean } }) | null)?._texture;
    bands.linear = !!internal?._useSRGBBuffer || albedo?.gammaSpace === false;
    this.bands.push(bands);
    this.materials.set(source, material);
    return material;
  }

  /**
   * Follow the model and capture it if its pose or view changed. `poseKey`
   * changes when the pose steps (for example the stepped frame number).
   */
  update(poseKey: string | number): void {
    const t = this.unitsPerPixel;
    const sprite = this.sprite;
    const feet = this.root.getAbsolutePosition();
    sprite.position.copyFrom(feet);

    // View direction from the camera to the model, optionally snapped around it
    const eye = this.eye.copyFrom(this.viewCamera.globalPosition).subtractInPlace(feet);
    let yaw = Math.atan2(eye.x, eye.z);
    if (this.directions > 0) {
      const step = (Math.PI * 2) / this.directions;
      const facing = this.root.rotationQuaternion?.toEulerAngles().y ?? this.root.rotation.y;
      yaw = facing + Math.round((yaw - facing) / step) * step;
    }
    const flat = Math.hypot(eye.x, eye.z);
    const pitch = Math.atan2(eye.y, Math.max(1e-3, flat));
    const cosPitch = Math.max(0.2, Math.cos(pitch));
    if (this.snap) {
      // Move in whole art pixels as seen: across the view by t, into it by
      // the ground distance one pixel row covers. Sub-pixel steps would
      // shift which texels land on screen pixels, and the edges would shimmer.
      const view = Math.atan2(eye.x, eye.z);
      const rx = Math.cos(view);
      const rz = -Math.sin(view);
      const across = feet.x * rx + feet.z * rz;
      const depthStep = t / Math.max(0.2, Math.sin(pitch));
      const deep = -(feet.x * Math.sin(view) + feet.z * Math.cos(view));
      const da = Math.round(across / t) * t - across;
      const dd = Math.round(deep / depthStep) * depthStep - deep;
      sprite.position.x += rx * da - Math.sin(view) * dd;
      sprite.position.z += rz * da - Math.cos(view) * dd;
    }

    const { width, height } = this.texture.getSize();
    const camera = this.captureCamera;
    const halfW = (width * t) / 2;
    const halfH = (height * t) / 2;
    camera.orthoLeft = -halfW;
    camera.orthoRight = halfW;
    camera.orthoTop = halfH;
    camera.orthoBottom = -halfH;
    // Look at the point whose picture lands in the texture's middle, from far along the view
    const toEye = new Vector3(Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch));
    const up = new Vector3(-Math.sin(yaw) * Math.sin(pitch), Math.cos(pitch), -Math.cos(yaw) * Math.sin(pitch));
    const centre = feet.add(up.scale(halfH - this.footMargin * t));
    camera.position.copyFrom(centre).addInPlace(toEye.scale(1000));
    camera.upVector.copyFrom(up);
    camera.setTarget(centre);

    // Stand the sprite upright, stretched so the picture keeps its captured size on screen
    sprite.mesh.scaling.y = 1 / cosPitch;
    sprite.position.y -= (this.footMargin * t) / cosPitch;

    const key = `${poseKey}:${this.directions > 0 ? yaw.toFixed(3) : `${yaw.toFixed(2)},${pitch.toFixed(2)}`}`;
    if (key !== this.lastKey) {
      this.lastKey = key;
      this.texture.resetRefreshCounter();
    }
  }

  dispose(): void {
    this.sprite.dispose();
    const index = this.scene.customRenderTargets.indexOf(this.texture);
    if (index >= 0) this.scene.customRenderTargets.splice(index, 1);
    this.mergeTarget?.dispose();
    this.mergeTarget = null;
    this.texture.dispose();
    this.captureCamera.dispose();
    for (const material of this.materials.values()) material.dispose();
    this.materials.clear();
  }
}
