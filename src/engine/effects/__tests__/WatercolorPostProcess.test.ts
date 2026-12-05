import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Scene } from "@babylonjs/core/scene";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  DEFAULT_WASH_TONES,
  getWashTones,
  setWashTones,
  setWashTonesSettings,
  WashTonesPlugin,
} from "../WashTonesPlugin";
import {
  parseRgb,
  readPaintSettings,
  readTextureSettings,
  readToneSettings,
  WATERCOLOR_PAINT_CVARS,
  WATERCOLOR_TEXTURE_CVARS,
  WATERCOLOR_TONE_CVARS,
} from "../WatercolorCvars";
import { DEFAULT_WATERCOLOR, pigmentAbsorbance, ViewAngles, WatercolorPostProcess } from "../WatercolorPostProcess";

let engine: NullEngine;
let scene: Scene;
const watercolor = WatercolorPostProcess.getInstance();

beforeEach(() => {
  engine = new NullEngine();
  engine.getCaps().textureHalfFloatRender = true;
  scene = new Scene(engine);
});
afterEach(() => {
  watercolor.dispose();
  setWashTones(scene, false);
  scene.dispose();
  engine.dispose();
});

describe("watercolour passes", () => {
  it("attaches four passes and its own depth target, and removes them again", () => {
    const camera = new FreeCamera("world", Vector3.Zero(), scene);
    watercolor.init(scene, camera);
    expect(watercolor.getPasses()).toHaveLength(0);
    watercolor.setEnabled(true);
    expect(watercolor.getPasses().map((p) => p.name)).toEqual([
      "watercolorDensity",
      "watercolorBlur",
      "watercolorBlur",
      "watercolorComposite",
    ]);
    expect(camera.customRenderTargets).toHaveLength(1);
    const depth = camera.customRenderTargets[0];
    watercolor.setEnabled(false);
    expect(watercolor.getPasses()).toHaveLength(0);
    expect(camera.customRenderTargets).toHaveLength(0);
    expect(scene.textures).not.toContain(depth);
  });

  it("follows a camera change", () => {
    const first = new FreeCamera("first", Vector3.Zero(), scene);
    const second = new FreeCamera("second", Vector3.Zero(), scene);
    watercolor.init(scene, first);
    watercolor.setEnabled(true);
    watercolor.setCamera(second);
    expect(first.customRenderTargets).toHaveLength(0);
    expect(second.customRenderTargets).toHaveLength(1);
    expect(watercolor.getPasses()).toHaveLength(4);
  });
});

describe("pigment and paper maths", () => {
  it("normalises a pigment's absorbance to a mean of 1", () => {
    const abs = pigmentAbsorbance([0.43, 0.53, 0.79], [0.957, 0.937, 0.89]);
    expect((abs[0] + abs[1] + abs[2]) / 3).toBeCloseTo(1, 6);
    // A blue pigment absorbs red most and blue least
    expect(abs[0]).toBeGreaterThan(abs[1]);
    expect(abs[1]).toBeGreaterThan(abs[2]);
  });

  it("keeps yaw continuous where atan2 wraps, so the paper does not jump", () => {
    const view = new ViewAngles();
    const at = (yaw: number) => ({ x: Math.sin(yaw), y: 0, z: Math.cos(yaw) });
    view.update(at(Math.PI - 0.01));
    view.update(at(-Math.PI + 0.01));
    expect(view.yaw).toBeCloseTo(Math.PI + 0.01, 6);
    const [x] = view.paperOffset(720, 1);
    expect(x).toBeCloseTo((Math.PI + 0.01) * 720, 3);
  });
});

describe("flat tones plugin", () => {
  it("is added to Standard materials only when switched on", () => {
    const standard = new StandardMaterial("standard", scene);
    const pbr = new PBRMaterial("pbr", scene);
    expect(standard.pluginManager?.getPlugin("WashTones")).toBeFalsy();
    setWashTones(scene, true);
    expect(getWashTones().enabled).toBe(true);
    expect(standard.pluginManager?.getPlugin("WashTones")).toBeInstanceOf(WashTonesPlugin);
    expect(pbr.pluginManager?.getPlugin("WashTones")).toBeFalsy();
    const later = new StandardMaterial("later", scene);
    expect(later.pluginManager?.getPlugin("WashTones")).toBeInstanceOf(WashTonesPlugin);
    setWashTones(scene, false);
    expect(getWashTones().enabled).toBe(false);
    // Off, new materials no longer get it
    expect(new StandardMaterial("off", scene).pluginManager?.getPlugin("WashTones")).toBeFalsy();
  });

  it("re-checks frozen materials, which skip their define check otherwise", () => {
    const frozen = new StandardMaterial("frozen", scene);
    frozen.freeze();
    let forced = 0;
    const markDirty = frozen.markDirty.bind(frozen);
    frozen.markDirty = (force?: boolean) => {
      if (force) forced++;
      markDirty(force);
    };
    setWashTones(scene, true);
    expect(forced).toBe(1);
    setWashTonesSettings(scene, { uneven: 0.1 });
    expect(forced).toBe(2);
    expect(getWashTones().settings.uneven).toBe(0.1);
    setWashTonesSettings(scene, { uneven: DEFAULT_WASH_TONES.uneven });
  });

  it("has GLSL and WGSL code at the same injection point", () => {
    const plugin = new WashTonesPlugin(new StandardMaterial("m", scene));
    for (const language of [ShaderLanguage.GLSL, ShaderLanguage.WGSL]) {
      expect(plugin.isCompatible(language)).toBe(true);
      const code = plugin.getCustomCode("fragment", language);
      expect(code?.CUSTOM_FRAGMENT_BEFORE_FOG).toContain("washTones");
      expect(code?.CUSTOM_FRAGMENT_DEFINITIONS).toContain("washFbm");
    }
    expect(plugin.getCustomCode("vertex", ShaderLanguage.GLSL)).toBeNull();
  });
});

describe("tuning cvars", () => {
  it("cover every setting of the pass and the tones, with defaults that read back unchanged", () => {
    const paintKeys = new Set(WATERCOLOR_PAINT_CVARS.map((c) => c.key));
    expect([...paintKeys].sort()).toEqual(Object.keys(DEFAULT_WATERCOLOR).sort());
    const toneKeys = new Set(WATERCOLOR_TONE_CVARS.map((c) => c.key));
    expect([...toneKeys].sort()).toEqual(Object.keys(DEFAULT_WASH_TONES).sort());
    const all = [...WATERCOLOR_PAINT_CVARS, ...WATERCOLOR_TONE_CVARS, ...WATERCOLOR_TEXTURE_CVARS];
    expect(all.every((c) => c.name.startsWith("r_watercolor_"))).toBe(true);
    expect(new Set(all.map((c) => c.name)).size).toBe(all.length);
    const defaults = new Map<string, number | string>(all.map((c) => [c.name, c.default]));
    const read = { number: (n: string) => Number(defaults.get(n)), string: (n: string) => String(defaults.get(n)) };
    expect(readPaintSettings(read)).toEqual(DEFAULT_WATERCOLOR);
    expect(readToneSettings(read)).toEqual(DEFAULT_WASH_TONES);
    const texture = readTextureSettings(read);
    expect(texture.scale).toBe(2);
    expect(texture.paint.steps).toBe(28);
  });

  it("falls back on a malformed colour", () => {
    expect(parseRgb("1 0.5", [0.1, 0.2, 0.3])).toEqual([0.1, 0.2, 0.3]);
    expect(parseRgb(" 2 0.5 -1 ", [0, 0, 0])).toEqual([1, 0.5, 0]);
  });
});
