/**
 * PostProcessingManager - Manages global graphics effects
 *
 * Uses Babylon.js DefaultRenderingPipeline for:
 * - Bloom (glow on bright objects like grow lights)
 * - Color Grading (mood/atmosphere tied to day/night)
 * - Vignette (subtle darkening at edges)
 * - SSAO (ambient occlusion for grounded feel)
 * - Chromatic Aberration (optional lens effect)
 *
 * Designed to be extensible for future weather effects.
 */

import type { Camera } from "@babylonjs/core/Cameras/camera";
import { Color4 } from "@babylonjs/core/Maths/math.color";
import type { Observer } from "@babylonjs/core/Misc/observable";
import { DefaultRenderingPipeline } from "@babylonjs/core/PostProcesses/RenderPipeline/Pipelines/defaultRenderingPipeline";
import { SSAO2RenderingPipeline } from "@babylonjs/core/PostProcesses/RenderPipeline/Pipelines/ssao2RenderingPipeline";
import type { Scene } from "@babylonjs/core/scene";
import { background } from "../core/AsyncErrors";
import { Cvar } from "../core/Cvar";
import { devLog } from "../core/DevLog";
import { EventBus } from "../core/EventBus";
import { CelOutlinePostProcess } from "./CelOutlinePostProcess";
import { asColorVisionType, ColorCorrectionPostProcess } from "./ColorCorrectionPostProcess";
import { PaintedLightmaps } from "./PaintedLightmaps";
import { excludeFromWashTones, setWashTones, setWashTonesSettings } from "./WashTonesPlugin";
import {
  cvarOptions,
  readPaintSettings,
  readTextureSettings,
  readToneSettings,
  WATERCOLOR_PAINT_CVARS,
  WATERCOLOR_TEXTURE_CVARS,
  WATERCOLOR_TONE_CVARS,
} from "./WatercolorCvars";
import { WatercolorPostProcess } from "./WatercolorPostProcess";

export interface PostProcessingSettings {
  // Master toggle
  enabled: boolean;

  // Bloom settings
  bloom: {
    enabled: boolean;
    threshold: number; // Brightness threshold (0-1)
    weight: number; // Intensity (0-1)
    kernel: number; // Blur kernel size (default 64)
    scale: number; // Resolution scale (0.5 = half res for performance)
  };

  // Color grading
  colorGrading: {
    enabled: boolean;
    contrast: number; // 1.0 = normal
    exposure: number; // 1.0 = normal
    saturation: number; // 1.0 = normal
  };

  // Vignette
  vignette: {
    enabled: boolean;
    weight: number; // Intensity (0-1)
    color: { r: number; g: number; b: number };
    stretch: number; // How much to stretch (0-1)
  };

  // SSAO (Screen Space Ambient Occlusion)
  ssao: {
    enabled: boolean;
    radius: number; // Sample radius
    samples: number; // Quality (8-32)
    intensity: number; // Darkness intensity
  };

  // Chromatic Aberration (subtle lens effect)
  chromaticAberration: {
    enabled: boolean;
    amount: number; // Intensity (0-1)
  };
}

// Default settings - balanced for performance and visuals
const DEFAULT_SETTINGS: PostProcessingSettings = {
  enabled: true,

  bloom: {
    enabled: true,
    threshold: 0.8, // Only bright things glow
    weight: 0.3, // Subtle glow
    kernel: 64,
    scale: 0.5, // Half resolution for performance
  },

  colorGrading: {
    enabled: true,
    contrast: 1.05, // Slightly more contrast
    exposure: 1.0,
    saturation: 1.1, // Slightly more vibrant
  },

  vignette: {
    enabled: true,
    weight: 0.3, // Subtle darkening
    color: { r: 0, g: 0, b: 0 },
    stretch: 0.5,
  },

  ssao: {
    enabled: false, // Disabled by default (performance heavy)
    radius: 2,
    samples: 16,
    intensity: 1.0,
  },

  chromaticAberration: {
    enabled: false, // Disabled by default
    amount: 0.5,
  },
};

export class PostProcessingManager {
  private static instance: PostProcessingManager | null = null;

  /** Clear the cached singleton so ServiceLocator re-inits a fresh one (QA-WO13). */
  static resetInstance(): void {
    PostProcessingManager.instance?.dispose();
    PostProcessingManager.instance = null;
  }

  private scene: Scene | null = null;
  private camera: Camera | null = null;
  private pipeline: DefaultRenderingPipeline | null = null;
  private ssaoPipeline: SSAO2RenderingPipeline | null = null;

  private settings: PostProcessingSettings = structuredClone(DEFAULT_SETTINGS);
  private initialized = false;

  private _cameraChangeUnsub: (() => void) | null = null;
  private clockUnsub: (() => void) | null = null;
  private cameraObserver: Observer<Scene> | null = null;
  private frameObserver: Observer<Scene> | null = null;
  private paintedLightmaps: PaintedLightmaps | null = null;
  private watercolorUnsubs: (() => void)[] = [];

  private constructor() {}

  public static getInstance(): PostProcessingManager {
    if (!PostProcessingManager.instance) {
      PostProcessingManager.instance = new PostProcessingManager();
    }
    return PostProcessingManager.instance;
  }

  /**
   * Initialize post-processing with scene and camera
   */
  public init(scene: Scene, camera: Camera | null = scene.activeCameras?.[0] ?? scene.activeCamera): void {
    if (this.initialized) {
      console.warn("[PostProcessingManager] Already initialized");
      return;
    }

    this.scene = scene;
    this.camera = camera;
    this.initialized = true;

    this.createPipeline();
    this.setupEventListeners();
    this.initCelOutline(scene, camera);
    this.initWatercolor(scene, camera);
    this.initColorCorrection(scene, camera);

    devLog("[PostProcessingManager] Initialized with default settings");
  }

  /**
   * Re-register the managed pipelines on the camera they are already on.
   *
   * `DefaultRenderingPipeline` owns the ordering of `camera._postProcesses`.
   * Anything that calls `camera.attachPostProcess()` directly splices itself
   * into that array behind the pipeline's back, and the pipeline's internal
   * ordering no longer matches what the camera will actually run — which does
   * not degrade, it renders nothing.
   *
   * So whenever something outside this manager attaches a post-process to our
   * camera, it must say so here, and the pipelines are rebuilt on top of it.
   */
  public rebuild(): void {
    if (!this.initialized || !this.scene || !this.camera) return;

    if (this.pipeline) {
      this.pipeline.dispose();
      this.pipeline = null;
    }
    if (this.ssaoPipeline) {
      this.ssaoPipeline.dispose();
      this.ssaoPipeline = null;
    }

    this.createPipeline();
  }

  /**
   * Rebind post-processing to a new active camera.
   * This is needed when the engine swaps scene.activeCamera (e.g. BSP/freefly).
   */
  public setCamera(camera: Camera | null): void {
    if (!this.initialized) return;
    if (!this.scene) return;
    if (this.camera === camera) return;

    this.camera = camera;

    // Rebind cel outline to new camera
    CelOutlinePostProcess.getInstance().setCamera(camera);
    WatercolorPostProcess.getInstance().setCamera(camera);
    ColorCorrectionPostProcess.getInstance().setCamera(camera);

    // Recreate the pipelines to ensure they are attached to the new camera
    if (this.pipeline) {
      this.pipeline.dispose();
      this.pipeline = null;
    }
    if (this.ssaoPipeline) {
      this.ssaoPipeline.dispose();
      this.ssaoPipeline = null;
    }

    this.createPipeline();
  }

  /**
   * Create the rendering pipeline with current settings
   */
  private createPipeline(): void {
    if (!this.scene || !this.camera) return;

    // Create DefaultRenderingPipeline
    this.pipeline = new DefaultRenderingPipeline(
      "defaultPipeline",
      true, // HDR
      this.scene,
      [this.camera],
    );

    // Apply all settings
    this.applySettings();

    devLog("[PostProcessingManager] Pipeline created");
  }

  /**
   * Apply current settings to the pipeline
   */
  private applySettings(): void {
    if (!this.pipeline) return;

    const s = this.settings;

    // Master toggle
    if (!s.enabled) {
      this.pipeline.bloomEnabled = false;
      this.pipeline.imageProcessingEnabled = false;
      this.pipeline.chromaticAberrationEnabled = false;
      this.updateSSAO();
      ColorCorrectionPostProcess.getInstance().keepLast();
      return;
    }

    // A watercolour is paper and pigment: bare paper must not bloom or vignette
    const painting = WatercolorPostProcess.getInstance().isEnabled();

    // Bloom
    this.pipeline.bloomEnabled = s.bloom.enabled && s.bloom.weight > 0 && !painting;
    if (this.pipeline.bloomEnabled) {
      this.pipeline.bloomThreshold = s.bloom.threshold;
      this.pipeline.bloomWeight = s.bloom.weight;
      this.pipeline.bloomKernel = s.bloom.kernel;
      this.pipeline.bloomScale = s.bloom.scale;
    }

    // Color grading (via image processing)
    this.pipeline.imageProcessingEnabled = s.colorGrading.enabled || s.vignette.enabled;
    if (this.pipeline.imageProcessing) {
      this.pipeline.imageProcessing.contrast = s.colorGrading.contrast;
      this.pipeline.imageProcessing.exposure = s.colorGrading.exposure;

      // Vignette
      this.pipeline.imageProcessing.vignetteEnabled = s.vignette.enabled && !painting;
      if (s.vignette.enabled && !painting) {
        this.pipeline.imageProcessing.vignetteWeight = s.vignette.weight;
        this.pipeline.imageProcessing.vignetteColor = new Color4(
          s.vignette.color.r,
          s.vignette.color.g,
          s.vignette.color.b,
          1,
        );
        this.pipeline.imageProcessing.vignetteStretch = s.vignette.stretch;
      }
    }

    // Chromatic Aberration
    this.pipeline.chromaticAberrationEnabled = s.chromaticAberration.enabled;
    if (s.chromaticAberration.enabled && this.pipeline.chromaticAberration) {
      this.pipeline.chromaticAberration.aberrationAmount = s.chromaticAberration.amount;
    }

    // SSAO (separate pipeline)
    this.updateSSAO();
    ColorCorrectionPostProcess.getInstance().keepLast();
  }

  /**
   * Update SSAO pipeline
   */
  private updateSSAO(): void {
    const s = this.settings.ssao;
    const enabled = this.settings.enabled && s.enabled;
    if (!enabled || !this.scene || !this.camera) {
      this.ssaoPipeline?.dispose();
      this.ssaoPipeline = null;
      return;
    }

    if (!this.ssaoPipeline) {
      // Create SSAO2 pipeline (better quality than SSAO)
      this.ssaoPipeline = new SSAO2RenderingPipeline(
        "ssao",
        this.scene,
        {
          ssaoRatio: 0.5, // Half resolution for performance
          blurRatio: 0.5,
        },
        [this.camera],
      );
      this.ssaoPipeline.radius = s.radius;
      this.ssaoPipeline.totalStrength = s.intensity;
      this.ssaoPipeline.samples = s.samples;
      devLog("[PostProcessingManager] SSAO enabled");
    } else {
      // Update existing SSAO settings
      this.ssaoPipeline.radius = s.radius;
      this.ssaoPipeline.totalStrength = s.intensity;
      this.ssaoPipeline.samples = s.samples;
    }
  }

  /**
   * Setup event listeners for day/night cycle integration
   */
  private setupEventListeners(): void {
    // Listen for time changes to adjust color grading
    this.clockUnsub = EventBus.on<{ hour: number; minute: number }>("clock:tick", (data) => {
      this.updateColorGradingForTime(data.hour, data.minute);
    });

    const followCamera = () => {
      const scene = this.scene;
      if (!scene) return;
      const camera = scene.activeCameras?.[0] ?? scene.activeCamera;
      // A render target with its own camera (the sky portal) swaps
      // scene.activeCamera while it draws; the pipeline stays on the view camera.
      if (camera && scene.customRenderTargets.some((rt) => rt.activeCamera === camera)) return;
      this.setCamera(camera);
    };
    this.cameraObserver = this.scene!.onActiveCameraChanged.add(followCamera);
    // Babylon does not notify when activeCameras is replaced. Resolve the world
    // camera before rendering too (e.g. entering/leaving demo playback).
    this.frameObserver = this.scene!.onBeforeRenderObservable.add(followCamera);

    // Keep pipeline attached to the current active camera
    if (!this._cameraChangeUnsub) {
      this._cameraChangeUnsub = EventBus.on<{ type: string }>("camera:controller_changed", () => {
        followCamera();
      });
    }
  }

  /**
   * Adjust color grading based on time of day
   */
  private updateColorGradingForTime(hour: number, minute: number): void {
    if (!this.settings.enabled || !this.pipeline?.imageProcessing || !this.settings.colorGrading.enabled) return;

    // Calculate time as decimal (0-24)
    const time = hour + minute / 60;

    // Adjust exposure and saturation based on time
    // Dawn (5-7): warm, slightly desaturated
    // Day (7-17): normal
    // Dusk (17-20): warm, golden hour
    // Night (20-5): cool, desaturated

    let exposure = 1.0;

    if (time >= 5 && time < 7) {
      // Dawn - gradually brighten
      const t = (time - 5) / 2;
      exposure = 0.8 + t * 0.2;
    } else if (time >= 17 && time < 20) {
      // Dusk - golden hour, then darken
      const t = (time - 17) / 3;
      exposure = 1.0 - t * 0.3;
    } else if (time >= 20 || time < 5) {
      // Night - dark
      exposure = 0.7;
    }

    // Apply smoothly (don't override user settings, just modulate)
    this.pipeline.imageProcessing.exposure = this.settings.colorGrading.exposure * exposure;
    // Note: saturation is not directly available in imageProcessing, would need color curves
  }

  // ==================== Public API ====================

  /**
   * Enable or disable all post-processing
   */
  public setEnabled(enabled: boolean): void {
    this.settings.enabled = enabled;
    this.applySettings();
    devLog(`[PostProcessingManager] ${enabled ? "Enabled" : "Disabled"}`);
  }

  /**
   * Enable or disable bloom
   */
  public setBloomEnabled(enabled: boolean): void {
    this.settings.bloom.enabled = enabled;
    this.applySettings();
  }

  /**
   * Set bloom intensity
   */
  public setBloomIntensity(weight: number): void {
    this.settings.bloom.weight = Math.max(0, Math.min(1, weight));
    if (this.pipeline) {
      this.pipeline.bloomEnabled =
        this.settings.enabled && this.settings.bloom.enabled && this.settings.bloom.weight > 0;
      this.pipeline.bloomWeight = this.settings.bloom.weight;
    }
  }

  /**
   * Set bloom threshold (brightness level that triggers glow)
   */
  public setBloomThreshold(threshold: number): void {
    this.settings.bloom.threshold = Math.max(0, Math.min(1, threshold));
    if (this.pipeline) {
      this.pipeline.bloomThreshold = this.settings.bloom.threshold;
    }
  }

  /**
   * Enable or disable vignette
   */
  public setVignetteEnabled(enabled: boolean): void {
    this.settings.vignette.enabled = enabled;
    this.applySettings();
  }

  /**
   * Set vignette intensity
   */
  public setVignetteIntensity(weight: number): void {
    this.settings.vignette.weight = Math.max(0, Math.min(1, weight));
    if (this.pipeline?.imageProcessing) {
      this.pipeline.imageProcessing.vignetteWeight = this.settings.vignette.weight;
    }
  }

  /**
   * Enable or disable SSAO
   */
  public setSSAOEnabled(enabled: boolean): void {
    this.settings.ssao.enabled = enabled;
    this.updateSSAO();
  }

  /**
   * Set SSAO intensity
   */
  public setSSAOIntensity(intensity: number): void {
    this.settings.ssao.intensity = Math.max(0, Math.min(2, intensity));
    if (this.ssaoPipeline) {
      this.ssaoPipeline.totalStrength = this.settings.ssao.intensity;
    }
  }

  /**
   * Enable or disable chromatic aberration
   */
  public setChromaticAberrationEnabled(enabled: boolean): void {
    this.settings.chromaticAberration.enabled = enabled;
    this.applySettings();
  }

  /**
   * Get current settings
   */
  public getSettings(): Readonly<PostProcessingSettings> {
    return structuredClone(this.settings);
  }

  /**
   * Update multiple settings at once
   */
  public updateSettings(partial: Partial<PostProcessingSettings>): void {
    this.settings = structuredClone({ ...this.settings, ...partial });
    this.applySettings();
  }

  /**
   * Reset to default settings
   */
  public resetToDefaults(): void {
    this.settings = structuredClone(DEFAULT_SETTINGS);
    this.applySettings();
    devLog("[PostProcessingManager] Reset to defaults");
  }

  /**
   * Check if initialized
   */
  public isInitialized(): boolean {
    return this.initialized;
  }

  /**
   * Dispose all resources
   */
  public dispose(): void {
    this.clockUnsub?.();
    this.clockUnsub = null;
    if (this.scene && this.cameraObserver) this.scene.onActiveCameraChanged.remove(this.cameraObserver);
    this.cameraObserver = null;
    if (this.scene && this.frameObserver) this.scene.onBeforeRenderObservable.remove(this.frameObserver);
    this.frameObserver = null;
    if (this.pipeline) {
      this.pipeline.dispose();
      this.pipeline = null;
    }
    if (this.ssaoPipeline) {
      this.ssaoPipeline.dispose();
      this.ssaoPipeline = null;
    }
    CelOutlinePostProcess.getInstance().dispose();
    WatercolorPostProcess.getInstance().dispose();
    for (const unsub of this.watercolorUnsubs) unsub();
    this.watercolorUnsubs = [];
    this.paintedLightmaps?.dispose();
    this.paintedLightmaps = null;
    if (this.scene) setWashTones(this.scene, false);
    ColorCorrectionPostProcess.getInstance().dispose();
    if (this._cameraChangeUnsub) {
      this._cameraChangeUnsub();
      this._cameraChangeUnsub = null;
    }
    this.initialized = false;
    this.scene = null;
    this.camera = null;
    devLog("[PostProcessingManager] Disposed");
  }

  // ==================== Colour-blindness correction ====================

  /** Register r_colorcorrection and friends; they apply at once, also mid-match from the console. */
  private initColorCorrection(scene: Scene, camera: Camera | null): void {
    const pass = ColorCorrectionPostProcess.getInstance();
    pass.init(scene, camera);
    const apply = () =>
      pass.set(
        asColorVisionType(Cvar.get("r_colorcorrection")),
        Cvar.getNumber("r_colorcorrection_strength"),
        asColorVisionType(Cvar.get("r_colorsimulation")),
      );

    Cvar.register("r_colorcorrection", 0, {
      type: "int",
      min: 0,
      max: 3,
      description: "Colour-blindness correction: 0 off, 1 protanopia, 2 deuteranopia, 3 tritanopia",
      onChange: apply,
    });
    Cvar.register("r_colorcorrection_strength", 1, {
      type: "float",
      min: 0,
      max: 1,
      description: "How strongly r_colorcorrection shifts colours (0-1)",
      onChange: apply,
    });
    Cvar.register("r_colorsimulation", 0, {
      developer: true,
      type: "int",
      min: 0,
      max: 3,
      persist: false,
      description:
        "Show the screen as colour-blind eyes see it, for checking maps: 1 protanopia, 2 deuteranopia, 3 tritanopia",
      onChange: apply,
    });
    apply();
  }

  // ==================== Watercolour ====================

  /**
   * The watercolour style: r_watercolor switches on the painting pass and the
   * flat tones together; an r_watercolor_* cvar tunes each of their settings
   * (WatercolorCvars).
   */
  private initWatercolor(scene: Scene, camera: Camera | null): void {
    const pass = WatercolorPostProcess.getInstance();
    pass.init(scene, camera);

    const applyTones = () => setWashTones(scene, Cvar.getBool("r_watercolor") && Cvar.getBool("r_watercolor_tones"));
    const applyEnabled = () => {
      pass.setEnabled(Cvar.getBool("r_watercolor"));
      applyTones();
      // The passes went on the camera behind the pipeline's back; rebuilding
      // also re-applies settings, so bloom and vignette follow the switch
      this.rebuild();
      ColorCorrectionPostProcess.getInstance().keepLast();
      applyMode();
    };
    const read = { number: (n: string) => Cvar.getNumber(n), string: (n: string) => Cvar.getString(n) };
    const applyPaint = () => pass.set(readPaintSettings(read));

    // Texture mode: the world's lightmaps are painted once and swapped in
    const lightmaps = new PaintedLightmaps(scene);
    this.paintedLightmaps = lightmaps;
    let paintTimer: ReturnType<typeof setTimeout> | null = null;
    const textureMode = () => Cvar.getBool("r_watercolor") && Cvar.getInt("r_watercolor_mode") === 1;
    const repaint = () => {
      if (paintTimer) clearTimeout(paintTimer);
      paintTimer = null;
      if (!textureMode()) {
        lightmaps.dispose();
        excludeFromWashTones(scene, []);
        return;
      }
      // Settle a burst of changes (a config, a slider) into one paint
      paintTimer = setTimeout(() => {
        paintTimer = null;
        const tones = readToneSettings(read);
        const { scale, paint } = readTextureSettings(read);
        background(
          lightmaps.paint({ ...tones, paint }, scale).then(() => excludeFromWashTones(scene, lightmaps.materials())),
          "Watercolor lightmaps",
        );
      }, 150);
    };
    const applyMode = () => {
      pass.textureSpace = textureMode();
      repaint();
    };
    const applyToneSettings = () => {
      setWashTonesSettings(scene, readToneSettings(read));
      if (textureMode()) repaint();
    };
    this.watercolorUnsubs.push(
      EventBus.on("map:loaded", () => {
        if (textureMode()) repaint();
      }),
      EventBus.on("map:unloading", () => lightmaps.dispose()),
    );

    Cvar.register("r_watercolor", 0, {
      type: "int",
      min: 0,
      max: 1,
      description: "Watercolour style: paint the frame on paper with flat tones (0/1)",
      onChange: applyEnabled,
    });
    Cvar.register("r_watercolor_tones", 1, {
      type: "int",
      min: 0,
      max: 1,
      description: "Watercolour: flatten lighting into three painted tones (0/1)",
      onChange: applyTones,
    });
    for (const c of WATERCOLOR_PAINT_CVARS) Cvar.register(c.name, c.default, cvarOptions(c, applyPaint));
    for (const c of WATERCOLOR_TONE_CVARS) Cvar.register(c.name, c.default, cvarOptions(c, applyToneSettings));
    Cvar.register("r_watercolor_mode", 0, {
      type: "int",
      min: 0,
      max: 1,
      description:
        "Watercolour: 0 paints the screen every frame, 1 paints the world's lightmaps once (texture space, nothing slides with the camera)",
      onChange: applyMode,
    });
    for (const c of WATERCOLOR_TEXTURE_CVARS) Cvar.register(c.name, c.default, cvarOptions(c, repaint));

    applyPaint();
    applyToneSettings();
    if (Cvar.getBool("r_watercolor")) applyEnabled();
  }

  // ==================== Cel Outline ====================

  /**
   * Initialize cel outline post-process and register cvars
   */
  private initCelOutline(scene: Scene, camera: Camera | null): void {
    const cel = CelOutlinePostProcess.getInstance();
    cel.init(scene, camera);

    // Register cvars with onChange callbacks
    Cvar.register("r_cel_outlines", 0, {
      type: "int",
      min: 0,
      max: 1,
      description: "Enable cel-shading outlines (0/1)",
      onChange: (value) => {
        cel.setEnabled(!!value);
        ColorCorrectionPostProcess.getInstance().keepLast();
      },
    });

    Cvar.register("r_cel_thickness", 1.5, {
      developer: true,
      type: "float",
      min: 0.1,
      max: 8.0,
      description: "Cel outline thickness in pixels",
      onChange: (value) => cel.setThickness(value as number),
    });

    Cvar.register("r_cel_depth_threshold", 0.1, {
      developer: true,
      type: "float",
      min: 0.001,
      max: 1.0,
      description: "Cel outline depth edge sensitivity (lower = more edges)",
      onChange: (value) => cel.setDepthThreshold(value as number),
    });

    Cvar.register("r_cel_normal_threshold", 0.3, {
      developer: true,
      type: "float",
      min: 0.01,
      max: 2.0,
      description: "Cel outline normal edge sensitivity (lower = more edges)",
      onChange: (value) => cel.setNormalThreshold(value as number),
    });

    Cvar.register("r_cel_opacity", 1.0, {
      developer: true,
      type: "float",
      min: 0.0,
      max: 1.0,
      description: "Cel outline opacity",
      onChange: (value) => cel.setOpacity(value as number),
    });

    Cvar.register("r_cel_color", "0 0 0", {
      developer: true,
      type: "string",
      description: 'Cel outline RGB color ("r g b", 0-1 range)',
      onChange: (value) => cel.setColorFromString(value as string),
    });

    // Apply initial cvar values (in case they were loaded from storage)
    cel.setEnabled(Cvar.getBool("r_cel_outlines"));
    cel.setThickness(Cvar.getNumber("r_cel_thickness"));
    cel.setDepthThreshold(Cvar.getNumber("r_cel_depth_threshold"));
    cel.setNormalThreshold(Cvar.getNumber("r_cel_normal_threshold"));
    cel.setOpacity(Cvar.getNumber("r_cel_opacity"));
    cel.setColorFromString(Cvar.getString("r_cel_color"));

    devLog("[PostProcessingManager] Cel outline cvars registered");

    // ── Weapon viewmodel outlines (r_cel_weapon_*) ──
    // Uses Babylon's built-in mesh.renderOutline (inverted hull)
    const getWVM = () => import("../weapon/WeaponViewManager").then((m) => m.getWeaponViewManager());

    Cvar.register("r_cel_weapon_outlines", 1, {
      type: "int",
      min: 0,
      max: 1,
      description: "Enable cel outlines on first-person weapon (0/1)",
      onChange: (value) => getWVM().then((wvm) => wvm.setWeaponOutlineEnabled(!!value)),
    });

    Cvar.register("r_cel_weapon_width", 25, {
      developer: true,
      type: "float",
      min: 0.1,
      max: 100,
      description: "Weapon outline width (0-100 scale, default 25)",
      onChange: (value) => getWVM().then((wvm) => wvm.setWeaponOutlineWidth(value as number)),
    });

    Cvar.register("r_cel_weapon_color", "0 0 0", {
      developer: true,
      type: "string",
      description: 'Weapon outline RGB color ("r g b", 0-1 range)',
      onChange: (value) => getWVM().then((wvm) => wvm.setWeaponOutlineColorFromString(value as string)),
    });

    devLog("[PostProcessingManager] Weapon outline cvars registered");
  }
}
