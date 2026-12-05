/**
 * Searchlight beams: a soft cone of light from a lamp, sweeping back and
 * forth round its heading, drawn as an additive glow (no real light, no
 * shadows). Brightest at the lamp, fading along its length and towards the
 * cone's edge as seen from the camera.
 *
 * Off unless created: `new Searchlights(scene)`, `add(lamp)`, and set
 * `intensity` (for example from the clock: 0 by day).
 */

import { Constants } from "@babylonjs/core/Engines/constants";
import { Effect } from "@babylonjs/core/Materials/effect";
import { ShaderMaterial } from "@babylonjs/core/Materials/shaderMaterial";
import { Color3 } from "@babylonjs/core/Maths/math.color";
import type { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { CreateCylinder } from "@babylonjs/core/Meshes/Builders/cylinderBuilder";
import type { Mesh } from "@babylonjs/core/Meshes/mesh";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import type { Observer } from "@babylonjs/core/Misc/observable";
import type { Scene } from "@babylonjs/core/scene";

export interface SearchlightLamp {
  /** Where the lamp is (Babylon axes). */
  position: Vector3;
  /** Middle of the sweep, radians round the vertical (0 looks along +x). */
  heading: number;
  /** Full width of the sweep, radians. */
  sweep: number;
  /** Seconds for one sweep there and back. */
  period: number;
  /** Tilt below the horizon, radians. */
  tilt: number;
  /** Beam length and its width at the far end, world units. */
  length: number;
  width: number;
}

const VERTEX = `
precision highp float;
attribute vec3 position;
attribute vec3 normal;
attribute vec2 uv;
uniform mat4 world;
uniform mat4 viewProjection;
varying vec3 vWorld;
varying vec3 vNormal;
varying float vAlong;
void main(void) {
  vec4 w = world * vec4(position, 1.0);
  vWorld = w.xyz;
  vNormal = normalize(mat3(world) * normal);
  vAlong = uv.y;
  gl_Position = viewProjection * w;
}
`;

const FRAGMENT = `
precision highp float;
varying vec3 vWorld;
varying vec3 vNormal;
varying float vAlong;
uniform vec3 eye;
uniform vec3 beamColor;
uniform float intensity;
void main(void) {
  vec3 v = normalize(eye - vWorld);
  // Thick through the middle of the cone, thin at its edge
  float edge = pow(abs(dot(normalize(vNormal), v)), 1.5);
  // uv.y runs 0 at the far end to 1 at the lamp
  float along = pow(clamp(vAlong, 0.0, 1.0), 1.6);
  float a = edge * along * intensity;
  gl_FragColor = vec4(beamColor * a, a);
}
`;

export class Searchlights {
  /** 0 off .. 1 full. */
  intensity = 0;
  readonly color = new Color3(0.95, 0.92, 0.78);
  private readonly beams: { lamp: SearchlightLamp; node: TransformNode; mesh: Mesh; phase: number }[] = [];
  private readonly material: ShaderMaterial;
  private readonly observer: Observer<Scene>;

  constructor(private readonly scene: Scene) {
    Effect.ShadersStore.searchlightVertexShader = VERTEX;
    Effect.ShadersStore.searchlightFragmentShader = FRAGMENT;
    const material = new ShaderMaterial(
      "searchlight",
      scene,
      { vertex: "searchlight", fragment: "searchlight" },
      {
        attributes: ["position", "normal", "uv"],
        uniforms: ["world", "viewProjection", "eye", "beamColor", "intensity"],
        needAlphaBlending: true,
      },
    );
    material.alphaMode = Constants.ALPHA_ADD;
    material.backFaceCulling = false;
    material.disableDepthWrite = true;
    this.material = material;
    this.observer = scene.onBeforeRenderObservable.add(() => this.update());
  }

  add(lamp: SearchlightLamp): void {
    const node = new TransformNode("searchlight", this.scene);
    node.position.copyFrom(lamp.position);
    // A cone along +y, lamp at the top; turned to lie along +x
    const mesh = CreateCylinder(
      "searchlightBeam",
      { height: lamp.length, diameterTop: 6, diameterBottom: lamp.width, tessellation: 16, cap: 0 },
      this.scene,
    );
    mesh.position.y = -lamp.length / 2;
    const arm = new TransformNode("searchlightArm", this.scene);
    arm.parent = node;
    arm.rotation.z = Math.PI / 2;
    mesh.parent = arm;
    mesh.material = this.material;
    mesh.isPickable = false;
    mesh.alwaysSelectAsActiveMesh = true;
    this.beams.push({ lamp, node, mesh, phase: this.beams.length * 1.7 });
  }

  private update(): void {
    const on = this.intensity > 0.01;
    const t = performance.now() / 1000;
    for (const beam of this.beams) {
      beam.mesh.setEnabled(on);
      if (!on) continue;
      const { lamp } = beam;
      const swing = Math.sin((t / lamp.period) * Math.PI * 2 + beam.phase) * lamp.sweep * 0.5;
      // Yaw round the vertical, then tilt the arm down
      beam.node.rotation.set(0, -(lamp.heading + swing), -lamp.tilt);
    }
    if (!on) return;
    const camera = this.scene.activeCamera;
    if (camera) this.material.setVector3("eye", camera.globalPosition);
    this.material.setColor3("beamColor", this.color);
    this.material.setFloat("intensity", this.intensity);
  }

  get count(): number {
    return this.beams.length;
  }

  dispose(): void {
    this.scene.onBeforeRenderObservable.remove(this.observer);
    for (const beam of this.beams) {
      beam.mesh.dispose();
      beam.node.dispose();
    }
    this.beams.length = 0;
    this.material.dispose();
  }
}
