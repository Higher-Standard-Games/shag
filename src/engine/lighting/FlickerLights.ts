/**
 * Flickering lamps on top of baked light.
 *
 * A map's lamps are baked into its lightmaps, which cannot change. Each
 * flicker light is a live point light at a lamp, whose strength swings round
 * zero: positive brightens the lamp's pool of light, negative dims it, so the
 * baked light seems to waver. Dips are kept shallow: subtracting more light
 * than the lamp baked into a surface shifts its hue. The swing is a little smooth noise (two
 * incommensurate sines and a hashed step every 80 ms), different per lamp;
 * `amount` per lamp sets how hard it gutters.
 *
 * Lights go into SHAG's dynamic light cluster where the renderer supports
 * it, so their number costs no shader variants. Nothing happens until `build`.
 */

import { PointLight } from "@babylonjs/core/Lights/pointLight";
import { Color3 } from "@babylonjs/core/Maths/math.color";
import type { Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { Observer } from "@babylonjs/core/Misc/observable";
import type { Scene } from "@babylonjs/core/scene";
import { hash01 } from "../core/Random";
import { addToDynamicLightCluster, disposeClusteredLight } from "./DynamicLightCluster";

export interface FlickerLightSpec {
  origin: Vector3;
  color: [number, number, number];
  radius: number;
  /** 0 = steady, 1 = guttering. */
  amount: number;
}

interface Live {
  light: PointLight;
  amount: number;
  seed: number;
}

export class FlickerLights {
  /** Overall strength of the flicker (0 = off). */
  strength = 1;
  /** Swings a second. */
  speed = 1;
  private readonly lights: Live[] = [];
  private observer: Observer<Scene> | null = null;
  private time = 0;

  constructor(private readonly scene: Scene) {}

  build(specs: readonly FlickerLightSpec[]): number {
    this.dispose();
    specs.forEach((spec, i) => {
      const light = new PointLight(`flicker${i}`, spec.origin.clone(), this.scene);
      light.diffuse = new Color3(...spec.color);
      light.specular = Color3.Black();
      light.range = spec.radius;
      light.intensity = 0;
      // Only the world takes it; probes and captures keep the steady bake
      light.metadata = { ...light.metadata, excludeFromWaterCapture: true };
      addToDynamicLightCluster(this.scene, light);
      this.lights.push({ light, amount: Math.max(0, Math.min(1, spec.amount)), seed: hash01(i * 7.31 + 0.5) * 100 });
    });
    if (this.lights.length) {
      this.observer = this.scene.onBeforeRenderObservable.add(() => {
        this.time += (this.scene.getEngine().getDeltaTime() / 1000) * this.speed;
        for (const live of this.lights)
          live.light.intensity = this.strength * live.amount * flicker(this.time, live.seed);
      });
    }
    return this.lights.length;
  }

  get count(): number {
    return this.lights.length;
  }

  dispose(): void {
    if (this.observer) this.scene.onBeforeRenderObservable.remove(this.observer);
    this.observer = null;
    for (const { light } of this.lights) disposeClusteredLight(light);
    this.lights.length = 0;
  }
}

/** Smooth noise in about -1..1. */
function flicker(t: number, seed: number): number {
  const slow = Math.sin(t * 2.3 + seed) * 0.45 + Math.sin(t * 5.7 + seed * 1.7) * 0.3;
  // A hashed step every 80 ms, blended, for the sudden dips of a flame
  const step = t / 0.08 + seed;
  const i = Math.floor(step);
  const f = step - i;
  const jitter = hash01(i) + (hash01(i + 1) - hash01(i)) * f * f * (3 - 2 * f);
  return slow + (jitter - 0.5) * 0.7;
}
