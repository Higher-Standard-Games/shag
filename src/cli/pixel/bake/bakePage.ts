/**
 * The browser half of the sprite baker (`pixelgen bake`): loads a .glb into a
 * bare Babylon scene and renders it from an orthographic camera at the
 * sprite's own pixel size, for each direction and animation frame. The Node
 * half drives this page in headless Chromium and turns the frames into a
 * palette-locked, outlined sprite sheet.
 *
 * `window.bake(options)` resolves to the frames as base64 RGBA, rows top-down.
 */

import { ArcRotateCamera } from "@babylonjs/core/Cameras/arcRotateCamera";
import { Camera } from "@babylonjs/core/Cameras/camera";
import { Engine } from "@babylonjs/core/Engines/engine";
import { DirectionalLight } from "@babylonjs/core/Lights/directionalLight";
import { HemisphericLight } from "@babylonjs/core/Lights/hemisphericLight";
import { LoadAssetContainerAsync } from "@babylonjs/core/Loading/sceneLoader";
import { Color3, Color4 } from "@babylonjs/core/Maths/math.color";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import { Scene } from "@babylonjs/core/scene";
import "@babylonjs/core/Animations/animatable";
import "@babylonjs/loaders/glTF";
import "../../../engine/animation/PlayerModelDecoder";

export interface BakeOptions {
  /** Model URL (served by the dev server, e.g. /data/<game>/models/hero.glb). */
  url: string;
  /** Animation clip name; empty = the first; "none" = bind pose. */
  clip: string;
  /** Frame height in pixels; width is the same. */
  size: number;
  /** View directions round the model (8 = every 45 degrees). */
  directions: number;
  /** Animation frames per direction, spread evenly over the clip. */
  frames: number;
  /** Camera elevation, degrees above the horizon. */
  elevation: number;
  /** Supersampling: render this many times larger, the Node side downsamples. */
  supersample: number;
}

export interface BakeResult {
  width: number;
  height: number;
  clip: string;
  clips: string[];
  /** directions x frames, row-major; base64 RGBA, top row first. */
  frames: string[];
}

function toBase64(bytes: Uint8Array): string {
  let text = "";
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
}

async function bake(options: BakeOptions): Promise<BakeResult> {
  const canvas = document.getElementById("bake") as HTMLCanvasElement;
  const px = options.size * options.supersample;
  canvas.width = px;
  canvas.height = px;
  const engine = new Engine(canvas, false, { preserveDrawingBuffer: true, alpha: true, premultipliedAlpha: false });
  const scene = new Scene(engine);
  scene.clearColor = new Color4(0, 0, 0, 0);
  scene.ambientColor = new Color3(0.35, 0.35, 0.4);

  const hemi = new HemisphericLight("sky", new Vector3(0, 1, 0), scene);
  hemi.intensity = 0.9;
  hemi.groundColor = new Color3(0.32, 0.28, 0.3);
  const sun = new DirectionalLight("sun", new Vector3(0.6, -1, 0.8), scene);
  sun.intensity = 2.2;

  const container = await LoadAssetContainerAsync(options.url, scene);
  container.addAllToScene();
  const pivot = new TransformNode("pivot", scene);
  for (const node of container.rootNodes) node.parent = pivot;

  const clips = container.animationGroups.map((g) => g.name);
  for (const group of container.animationGroups) group.stop();
  const group =
    options.clip === "none"
      ? null
      : (container.animationGroups.find((g) => g.name === options.clip) ?? container.animationGroups[0] ?? null);

  const pose = (frame: number) => {
    if (!group) return;
    const t = group.from + ((group.to - group.from) * frame) / options.frames;
    group.start(false, 1, group.from, group.to);
    group.goToFrame(t);
    group.pause();
  };

  const elevation = (options.elevation * Math.PI) / 180;
  const camera = new ArcRotateCamera("bake", -Math.PI / 2, Math.PI / 2 - elevation, 10, Vector3.Zero(), scene);
  camera.mode = Camera.ORTHOGRAPHIC_CAMERA;
  scene.activeCamera = camera;

  // Fit: the bounding box over every frame, so the figure keeps one scale and its feet stay put
  let min = new Vector3(Infinity, Infinity, Infinity);
  let max = new Vector3(-Infinity, -Infinity, -Infinity);
  for (let f = 0; f < options.frames; f++) {
    pose(f);
    scene.render();
    const bounds = pivot.getHierarchyBoundingVectors(true);
    min = Vector3.Minimize(min, bounds.min);
    max = Vector3.Maximize(max, bounds.max);
  }
  const height = max.y - min.y;
  const radius = Math.max(max.x - min.x, max.z - min.z) / 2;
  const centre = new Vector3((min.x + max.x) / 2, (min.y + max.y) / 2, (min.z + max.z) / 2);

  const span = height + radius * 2;
  camera.radius = span * 4;
  camera.setTarget(centre);
  // Square frame that holds the tallest view (upright height, tilted) with a pixel of margin
  const extent = (height * Math.cos(elevation) + radius * 2 * Math.sin(elevation)) / 2;
  const half = Math.max(extent, radius) * (1 + 2 / options.size);
  camera.orthoTop = half;
  camera.orthoBottom = -half;
  camera.orthoLeft = -half;
  camera.orthoRight = half;
  camera.minZ = 0.01;
  camera.maxZ = span * 10;
  // Compile every shader before the first frame is read
  await scene.whenReadyAsync();
  scene.render();

  const frames: string[] = [];
  for (let d = 0; d < options.directions; d++) {
    // Direction 0 faces the viewer, then clockwise as seen from above
    // glTF models face +Z; the camera looks from -Z, so turn half round first
    pivot.rotation.y = Math.PI + (d / options.directions) * Math.PI * 2;
    for (let f = 0; f < options.frames; f++) {
      pose(f);
      scene.render();
      const pixels = (await engine.readPixels(0, 0, px, px)) as Uint8Array;
      // readPixels is bottom-up: flip to top-down rows
      const flipped = new Uint8Array(pixels.length);
      const row = px * 4;
      for (let y = 0; y < px; y++) flipped.set(pixels.subarray((px - 1 - y) * row, (px - y) * row), y * row);
      frames.push(toBase64(flipped));
    }
  }
  engine.dispose();
  return { width: px, height: px, clip: group?.name ?? "none", clips, frames };
}

(window as unknown as { bake: typeof bake }).bake = bake;
(window as unknown as { bakeReady: boolean }).bakeReady = true;
