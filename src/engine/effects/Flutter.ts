/**
 * Cloth in the wind: washing on the lines, flags, banners. A material
 * plugin moves the vertices of the given meshes' materials back and forth
 * along the wind, each by its own phase (from where it is), so a line of
 * washing ripples instead of swinging as one. The motion steps at a few
 * frames a second, like hand-drawn animation, unless `fps` is 0.
 *
 * Off unless attached: `new Flutter().attach(meshes)`.
 */

import type { Material } from "@babylonjs/core/Materials/material";
import { MaterialDefines } from "@babylonjs/core/Materials/materialDefines";
import { MaterialPluginBase } from "@babylonjs/core/Materials/materialPluginBase";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage";
import type { UniformBuffer } from "@babylonjs/core/Materials/uniformBuffer";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";

export interface FlutterSettings {
  /** Seconds, for example performance.now() / 1000. */
  time: number;
  /** How far the cloth moves, world units, at full wind. */
  amplitude: number;
  /** Wind strength 0..1 (a still day still stirs a little: `calm`). */
  wind: number;
  calm: number;
  /** Wind direction on the ground (Babylon x, z), need not be unit length. */
  windX: number;
  windZ: number;
  /** Animation steps a second; 0 moves smoothly. */
  fps: number;
}

class FlutterDefines extends MaterialDefines {
  FLUTTER = false;
}

class FlutterPlugin extends MaterialPluginBase {
  static readonly NAME = "Flutter";

  constructor(
    material: Material,
    private readonly settings: FlutterSettings,
  ) {
    super(material, FlutterPlugin.NAME, 60, { FLUTTER: false }, true, false);
    this._enable(true);
  }

  override getClassName(): string {
    return "FlutterPlugin";
  }

  override isCompatible(language: ShaderLanguage): boolean {
    return language === ShaderLanguage.GLSL || language === ShaderLanguage.WGSL;
  }

  override prepareDefines(defines: MaterialDefines & Partial<FlutterDefines>): void {
    defines.FLUTTER = true;
  }

  override getUniforms(language?: ShaderLanguage) {
    return {
      // x time (stepped), y amplitude now, z w wind direction
      ubo: [{ name: "flutterParams", size: 4, type: "vec4" }],
      vertex: language === ShaderLanguage.WGSL ? "" : "uniform vec4 flutterParams;\n",
    };
  }

  override bindForSubMesh(buffer: UniformBuffer): void {
    const s = this.settings;
    const t = s.fps > 0 ? Math.floor(s.time * s.fps) / s.fps : s.time;
    const length = Math.hypot(s.windX, s.windZ) || 1;
    const strength = s.calm + (1 - s.calm) * Math.max(0, Math.min(1, s.wind));
    buffer.updateFloat4("flutterParams", t, s.amplitude * strength, s.windX / length, s.windZ / length);
  }

  override getCustomCode(shaderType: string, language?: ShaderLanguage): Record<string, string> | null {
    if (shaderType !== "vertex") return null;
    if (language === ShaderLanguage.WGSL) {
      return {
        CUSTOM_VERTEX_UPDATE_POSITION: `
#ifdef FLUTTER
{
  let flutterPhase = dot(positionUpdated, vec3f(0.11, 0.05, 0.13));
  let flutterT = uniforms.flutterParams.x;
  let flutterD = sin(flutterT * 5.0 + flutterPhase) * (0.6 + 0.4 * sin(flutterT * 1.7 + flutterPhase * 0.5));
  positionUpdated = positionUpdated + vec3f(uniforms.flutterParams.z, 0.0, uniforms.flutterParams.w) * flutterD * uniforms.flutterParams.y
    + vec3f(-uniforms.flutterParams.w, 0.0, uniforms.flutterParams.z) * flutterD * uniforms.flutterParams.y * 0.4;
}
#endif
`,
      };
    }
    return {
      CUSTOM_VERTEX_UPDATE_POSITION: `
#ifdef FLUTTER
{
  float flutterPhase = dot(positionUpdated, vec3(0.11, 0.05, 0.13));
  float flutterT = flutterParams.x;
  float flutterD = sin(flutterT * 5.0 + flutterPhase) * (0.6 + 0.4 * sin(flutterT * 1.7 + flutterPhase * 0.5));
  positionUpdated += vec3(flutterParams.z, 0.0, flutterParams.w) * flutterD * flutterParams.y
    + vec3(-flutterParams.w, 0.0, flutterParams.z) * flutterD * flutterParams.y * 0.4;
}
#endif
`,
    };
  }
}

export class Flutter {
  readonly settings: FlutterSettings = {
    time: 0,
    amplitude: 2.5,
    wind: 0,
    calm: 0.35,
    windX: 1,
    windZ: 0.3,
    fps: 8,
  };
  private readonly plugins: FlutterPlugin[] = [];

  /** Make the meshes' materials flutter (Standard and PBR materials). Returns how many took it. */
  attach(meshes: readonly AbstractMesh[]): number {
    let count = 0;
    for (const mesh of meshes) {
      const material = mesh.material;
      if (!material) continue;
      const name = material.getClassName();
      if (name !== "StandardMaterial" && name !== "PBRMaterial") continue;
      if (material.pluginManager?.getPlugin(FlutterPlugin.NAME)) continue;
      // A frozen material would not rebind the time each frame
      if (material.isFrozen) material.unfreeze();
      this.plugins.push(new FlutterPlugin(material, this.settings));
      material.markDirty(true);
      count++;
    }
    return count;
  }

  get count(): number {
    return this.plugins.length;
  }
}
