/**
 * Lamps that come on during play, over a map's baked light.
 *
 * A map's lamps are baked into its lightmaps, so a room lit later (a
 * generator started, a fuse thrown) cannot show it in the bake. Each switched
 * light is a live point light, dark until its key turns on; then it warms up
 * over `warm` seconds with a few stutters, like a filament catching on a
 * generator still finding its speed, and stays on. A key turning off puts it
 * out at once.
 *
 * Lights go into SHAG's dynamic light cluster where the renderer supports
 * it. Nothing happens until `build`, and a map with no switched lights costs
 * nothing.
 */

import { PointLight } from "@babylonjs/core/Lights/pointLight";
import { Color3 } from "@babylonjs/core/Maths/math.color";
import type { Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { Scene } from "@babylonjs/core/scene";
import { hash01 } from "../core/Random";
import { addToDynamicLightCluster, disposeClusteredLight } from "./DynamicLightCluster";

export interface SwitchedLightSpec {
  origin: Vector3;
  color: [number, number, number];
  radius: number;
  /** Strength when fully on. */
  intensity: number;
  /** The key that turns it on (a story flag, a switch's name). */
  key: string;
}

interface Live {
  light: PointLight;
  spec: SwitchedLightSpec;
  /** 0 dark .. 1 fully warmed. */
  level: number;
  on: boolean;
  seed: number;
}

export class SwitchedLights {
  /** Seconds a lamp takes to come up. */
  warm = 1.6;
  private readonly lights: Live[] = [];
  private time = 0;

  constructor(private readonly scene: Scene) {}

  /** Make the lights; `isOn` says which keys are on already (those start fully lit). */
  build(specs: readonly SwitchedLightSpec[], isOn: (key: string) => boolean = () => false): number {
    this.dispose();
    specs.forEach((spec, i) => {
      const light = new PointLight(`switched${i}`, spec.origin.clone(), this.scene);
      light.diffuse = new Color3(...spec.color);
      light.specular = Color3.Black();
      light.range = spec.radius;
      const on = isOn(spec.key);
      light.intensity = on ? spec.intensity : 0;
      light.setEnabled(on);
      addToDynamicLightCluster(this.scene, light);
      this.lights.push({ light, spec, level: on ? 1 : 0, on, seed: hash01(i * 3.17 + 0.25) * 50 });
    });
    return this.lights.length;
  }

  get count(): number {
    return this.lights.length;
  }

  /** Each frame: `isOn` per key; lamps newly on start warming, lamps off go dark. */
  update(dt: number, isOn: (key: string) => boolean): void {
    if (!this.lights.length) return;
    this.time += dt;
    for (const live of this.lights) {
      const on = isOn(live.spec.key);
      if (on !== live.on) {
        live.on = on;
        if (!on) live.level = 0;
        live.light.setEnabled(on);
      }
      if (!on) continue;
      if (live.level < 1) live.level = Math.min(1, live.level + dt / Math.max(0.01, this.warm));
      live.light.intensity = live.spec.intensity * warmCurve(live.level, this.time, live.seed);
    }
  }

  dispose(): void {
    for (const { light } of this.lights) disposeClusteredLight(light);
    this.lights.length = 0;
  }
}

/** Brightness while warming: a slow rise with a few dips (the load catching), then steady. */
export function warmCurve(level: number, time: number, seed: number): number {
  if (level >= 1) return 1;
  const rise = level * level * (3 - 2 * level);
  const step = Math.floor(time / 0.07 + seed);
  const dip = hash01(step) < 0.35 * (1 - level) ? 0.35 : 1;
  return rise * dip;
}
