/**
 * Reflection volumes: boxes in a map whose surfaces reflect a cubemap of the
 * static world (see `BspReflectionPlugin` for the shading).
 *
 * Each volume captures one cubemap, once, from a point inside it (by default
 * its middle, lifted `probeHeight` above it, so a floor volume captures from
 * standing height). Only meshes the caller's `include` test accepts go into
 * the capture: the static world and sky, not sprites or effects, which would
 * be frozen in it. A capture is a 256-pixel cube with mipmaps, so a blurred
 * reflection costs nothing extra.
 *
 * Volumes are data; a game reads them from its map's entities and hands them
 * over. Nothing happens until `build` is called.
 */

import type { Material } from "@babylonjs/core/Materials/material";
import { RawCubeTexture } from "@babylonjs/core/Materials/Textures/rawCubeTexture";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import { ReflectionProbe } from "@babylonjs/core/Probes/reflectionProbe";
import type { Scene } from "@babylonjs/core/scene";
import {
  BspReflectionPlugin,
  MAX_REFLECTION_VOLUMES,
  type ReflectionFaces,
  type ReflectionGlobals,
  type ReflectionVolume,
} from "../loader/bsp/BspReflectionPlugin";

export interface ReflectionVolumeSpec {
  /** Box corners, Babylon space. */
  min: Vector3;
  max: Vector3;
  /** Capture point; default the box's middle lifted by `probeHeight`. */
  probe?: Vector3;
  probeHeight?: number;
  strength?: number;
  tint?: [number, number, number];
  faces?: ReflectionFaces;
  puddles?: number;
  reach?: number;
}

const PROBE_SIZE = 256;

export class ReflectionVolumes {
  readonly volumes: ReflectionVolume[] = [];
  readonly globals: ReflectionGlobals = {
    strength: 1,
    blur: 1.5,
    darken: 0.4,
    eye: new Vector3(),
    capturing: false,
    placeholder: null,
  };
  private readonly probes: ReflectionProbe[] = [];
  private readonly plugins: BspReflectionPlugin[] = [];
  private stopRecapture: (() => void) | null = null;
  private captured: AbstractMesh[] = [];
  private pending = false;

  constructor(private readonly scene: Scene) {}

  /**
   * Capture a cubemap for each volume (up to four) and attach the reflection
   * to `materials`. Returns how many volumes are live.
   */
  build(
    specs: readonly ReflectionVolumeSpec[],
    materials: Iterable<Material>,
    include: (mesh: AbstractMesh) => boolean,
  ): number {
    this.dispose();
    const captured = this.scene.meshes.filter(include);
    if (!this.globals.placeholder) {
      const grey = new Uint8Array([40, 40, 40, 255]);
      this.globals.placeholder = new RawCubeTexture(this.scene, [grey, grey, grey, grey, grey, grey], 1);
    }
    for (const spec of specs.slice(0, MAX_REFLECTION_VOLUMES)) {
      const min = Vector3.Minimize(spec.min, spec.max);
      const max = Vector3.Maximize(spec.min, spec.max);
      const probePoint =
        spec.probe?.clone() ??
        min
          .add(max)
          .scaleInPlace(0.5)
          .addInPlaceFromFloats(0, spec.probeHeight ?? 48, 0);
      const probe = new ReflectionProbe(`reflectionVolume${this.probes.length}`, PROBE_SIZE, this.scene, true);
      probe.position.copyFrom(probePoint);
      probe.refreshRate = 0;
      const target = probe.cubeTexture;
      target.activeCamera = this.scene.activeCamera;
      target.renderParticles = false;
      target.renderSprites = false;
      probe.cubeTexture.onBeforeRenderObservable.add(() => {
        this.globals.capturing = true;
      });
      probe.cubeTexture.onAfterRenderObservable.add(() => {
        this.globals.capturing = false;
      });
      probe.renderList?.push(...captured);
      this.probes.push(probe);
      this.volumes.push({
        min,
        max,
        probe: probePoint,
        strength: spec.strength ?? 0.6,
        tint: spec.tint ?? [0.85, 0.88, 0.95],
        faces: spec.faces ?? "floors",
        puddles: spec.puddles ?? 0,
        reach: spec.reach ?? 256,
        cube: probe.cubeTexture,
      });
    }
    if (!this.volumes.length) return 0;
    // Captured by hand, as SHAG's own probes are, once every mesh and the
    // probe's passes are ready; again a little later, when streamed textures
    // have arrived; `recapture` takes them again later (the clock moved on)
    this.captured = captured;
    this.pending = true;
    let frames = 0;
    const observer = this.scene.onBeforeRenderObservable.add(() => {
      frames++;
      if (frames === 120) this.recapture();
      if (this.pending) this.pending = !this.capture();
      if (frames > 120 && !this.pending) {
        this.scene.onBeforeRenderObservable.remove(observer);
        this.stopRecapture = null;
      }
    });
    this.stopRecapture = () => this.scene.onBeforeRenderObservable.remove(observer);
    for (const material of materials) {
      if (material.pluginManager?.getPlugin(BspReflectionPlugin.NAME)) continue;
      const frozen = material.isFrozen;
      if (frozen) material.unfreeze();
      this.plugins.push(new BspReflectionPlugin(material, this.volumes, this.globals));
      material.markDirty(true);
      if (frozen) this.scene.onAfterRenderObservable.addOnce(() => material.freeze());
    }
    return this.volumes.length;
  }

  /** Take every capture again (after the world changed); call `capture` or wait a frame. */
  recapture(): void {
    this.pending = true;
    // The first captures' watcher stops after a few seconds: watch again until this one is taken
    if (this.stopRecapture || !this.probes.length) return;
    const observer = this.scene.onBeforeRenderObservable.add(() => {
      if (this.pending) this.pending = !this.capture();
      if (!this.pending) {
        this.scene.onBeforeRenderObservable.remove(observer);
        this.stopRecapture = null;
      }
    });
    this.stopRecapture = () => this.scene.onBeforeRenderObservable.remove(observer);
  }

  /** Render every capture now, if everything is ready. Returns false to try again later. */
  capture(): boolean {
    const meshes = this.captured.filter((m) => !m.isDisposed() && m.isEnabled());
    if (meshes.some((m) => !m.isReady(true) || (m.material && !m.material.isReady(m)))) return false;
    if (this.probes.some((probe) => !probe.cubeTexture.isReadyForRendering())) return false;
    // SHAG keeps BSP visibility (PVS) in isVisible: the capture sees the whole static world
    const visibility = meshes.map((m) => m.isVisible);
    try {
      for (const mesh of meshes) mesh.isVisible = true;
      for (const probe of this.probes) probe.cubeTexture.render(false);
    } finally {
      meshes.forEach((m, i) => {
        m.isVisible = visibility[i];
      });
    }
    return true;
  }

  /** Follow the camera; call once a frame. */
  update(eye: Vector3): void {
    this.globals.eye.copyFrom(eye);
  }

  get count(): number {
    return this.volumes.length;
  }

  dispose(): void {
    this.stopRecapture?.();
    this.stopRecapture = null;
    for (const plugin of this.plugins) plugin.dispose();
    this.plugins.length = 0;
    for (const probe of this.probes) probe.dispose();
    this.probes.length = 0;
    this.volumes.length = 0;
    this.globals.placeholder?.dispose();
    this.globals.placeholder = null;
  }
}
