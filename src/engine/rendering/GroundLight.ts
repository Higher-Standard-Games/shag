/**
 * Light on the ground for a board of square cells (a tactics grid): soft
 * glowing shapes drawn by one shader over the board, plus see-through
 * columns of light rising from chosen cells. Additive, unlit, no depth
 * write, so it reads as light spilling onto the street.
 *
 * - **Area** (`setCell` reach): the cells' values are kept in a small texture
 *   (one texel a cell) sampled with linear filtering, so a set of cells
 *   becomes one rounded pool with a bright rim along its border.
 * - **Danger** (`setCell` danger): a pulsing fill with moving hatching.
 * - **Path** (`setCell` path): a glowing dot in each cell's middle.
 * - **Grid** (`setCell` open): faint cell lines, strongest inside the area.
 * - **Rings** (`setRing`): up to four circles with a smooth rim and a soft
 *   inner glow; style 1 pulses, style 2 has turning dashes.
 * - **Columns** (`setColumns`): a box of light per cell, fading upwards.
 * - `pixel` > 0 snaps the drawing to blocks of that many world units and
 *   steps the glow into dithered bands, to sit with pixel art.
 *
 * Generic (no game names); nothing is drawn until a game makes one. The
 * shaders sample only with textureLod in uniform control flow (WebGPU).
 */

import { Constants } from "@babylonjs/core/Engines/constants";
import { Effect } from "@babylonjs/core/Materials/effect";
import { ShaderMaterial } from "@babylonjs/core/Materials/shaderMaterial";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture";
import { Texture } from "@babylonjs/core/Materials/Textures/texture";
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Vector3, Vector4 } from "@babylonjs/core/Maths/math.vector";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData";
import type { Scene } from "@babylonjs/core/scene";
import { WORLD_POSITION_VERTEX } from "./WorldVertex";

export interface GroundLightCell {
  /** Cell centre at feet height (Babylon, Y up). */
  x: number;
  y: number;
  z: number;
}

export interface GroundLightBoard {
  cells: readonly GroundLightCell[];
  cols: number;
  rows: number;
  /** Cell size, world units. */
  size: number;
  /** World x, z of cell (0, 0)'s outer corner. */
  originX: number;
  originZ: number;
}

export interface GroundColumn {
  x: number;
  y: number;
  z: number;
  /** Linear RGB, 0..1 (brighter than 1 glows more). */
  r: number;
  g: number;
  b: number;
}

const VERTEX = WORLD_POSITION_VERTEX;

const FRAGMENT = `
precision highp float;
varying vec3 vWorld;
uniform sampler2D field;
// xy: board origin (world x, z), zw: cols, rows
uniform vec4 board;
// x: cell size, y: time, z: pixel block (0 = smooth), w: opacity
uniform vec4 params;
uniform vec3 areaColor;
uniform vec3 dangerColor;
uniform vec3 pathColor;
// Rings: xyz centre, w radius (0 = off); colour rgb, w style (1 pulse, 2 dashes)
uniform vec4 ring0;
uniform vec4 ring1;
uniform vec4 ring2;
uniform vec4 ring3;
uniform vec4 ringColor0;
uniform vec4 ringColor1;
uniform vec4 ringColor2;
uniform vec4 ringColor3;

float bayer(vec2 p) {
  vec2 q = mod(floor(p), 4.0);
  int i = int(q.x + q.y * 4.0);
  float m[16] = float[16](0.0, 8.0, 2.0, 10.0, 12.0, 4.0, 14.0, 6.0, 3.0, 11.0, 1.0, 9.0, 15.0, 7.0, 13.0, 5.0);
  return (m[i] + 0.5) / 16.0;
}

vec3 ringLight(vec2 p, vec4 ring, vec4 color, float time) {
  if (ring.w <= 0.0) return vec3(0.0);
  vec2 d = p - ring.xz;
  float r = length(d);
  float pulse = color.w > 0.5 && color.w < 1.5 ? 0.75 + 0.25 * sin(time * 4.0) : 1.0;
  float rim = exp(-pow((r - ring.w) / 3.0, 2.0));
  float inner = smoothstep(ring.w, 0.0, r) * 0.35;
  float halo = exp(-pow(max(0.0, r - ring.w) / 10.0, 2.0)) * 0.25;
  if (color.w > 1.5) {
    float a = atan(d.y, d.x) + time * 1.2;
    rim *= step(0.5, fract(a * 6.0 / 6.2831853));
    inner *= 0.4;
  }
  return color.rgb * (rim + inner + halo) * pulse;
}

void main(void) {
  float cell = params.x;
  float time = params.y;
  vec2 p = vWorld.xz;
  if (params.z > 0.0) p = (floor(p / params.z) + 0.5) * params.z;
  vec2 local = (p - board.xy) / cell;
  vec2 size = board.zw;
  // Smooth (linear) and per-cell (crisp) reads of the field
  vec4 smoothF = textureLod(field, local / size, 0.0);
  vec4 cellF = textureLod(field, (floor(local) + 0.5) / size, 0.0);

  // The area: a pool with a bright rim where the filtered value crosses a half
  float area = smoothstep(0.42, 0.62, smoothF.r);
  float rim = exp(-pow((smoothF.r - 0.5) * 7.0, 2.0)) * step(0.02, smoothF.r);
  vec3 light = areaColor * (area * 0.09 + rim * 0.5);

  // Faint cell lines on open cells, stronger inside the area
  vec2 f = fract(local);
  float edge = min(min(f.x, 1.0 - f.x), min(f.y, 1.0 - f.y)) * cell;
  float line = (1.0 - smoothstep(0.5, 1.8, edge)) * cellF.b;
  light += areaColor * line * (0.04 + area * 0.12);

  // Danger: a pulsing fill with hatching
  float hatch = step(0.55, fract((p.x + p.y) / 14.0 - time * 0.6));
  float pulse = 0.6 + 0.4 * sin(time * 6.0);
  light += dangerColor * cellF.g * (0.18 + 0.22 * hatch) * pulse;
  light += dangerColor * exp(-pow((smoothF.g - 0.5) * 7.0, 2.0)) * step(0.02, smoothF.g) * 0.6 * pulse;

  // The path: a warm dot in each cell's middle, with a small halo, on a cell lit a little more
  float dotD = length((fract(local) - 0.5) * cell);
  float dotCore = 1.0 - smoothstep(cell * 0.09, cell * 0.13, dotD);
  light += pathColor * cellF.a * (dotCore * 1.4 + exp(-pow(dotD / (cell * 0.25), 2.0)) * 0.35 + 0.06);

  light += ringLight(p, ring0, ringColor0, time);
  light += ringLight(p, ring1, ringColor1, time);
  light += ringLight(p, ring2, ringColor2, time);
  light += ringLight(p, ring3, ringColor3, time);

  light *= params.w;
  if (params.z > 0.0) {
    // Dithered bands, like a few shades of pixel art
    float level = max(max(light.r, light.g), light.b);
    float banded = floor(level * 4.0 + bayer(vWorld.xz / params.z)) / 4.0;
    light *= level > 0.0 ? banded / level : 0.0;
  }
  gl_FragColor = vec4(light, 1.0);
}
`;

const COLUMN_VERTEX = `
precision highp float;
attribute vec3 position;
attribute vec2 uv;
attribute vec4 color;
uniform mat4 world;
uniform mat4 viewProjection;
varying vec2 vUV;
varying vec4 vColor;
varying vec3 vWorld;
void main(void) {
  vec4 w = world * vec4(position, 1.0);
  vUV = uv;
  vColor = color;
  vWorld = w.xyz;
  gl_Position = viewProjection * w;
}
`;

const COLUMN_FRAGMENT = `
precision highp float;
varying vec2 vUV;
varying vec4 vColor;
varying vec3 vWorld;
// x: time, y: pixel block (0 = smooth), z: opacity
uniform vec3 params;

float bayer(vec2 p) {
  vec2 q = mod(floor(p), 4.0);
  int i = int(q.x + q.y * 4.0);
  float m[16] = float[16](0.0, 8.0, 2.0, 10.0, 12.0, 4.0, 14.0, 6.0, 3.0, 11.0, 1.0, 9.0, 15.0, 7.0, 13.0, 5.0);
  return (m[i] + 0.5) / 16.0;
}

void main(void) {
  // uv.y: 0 at the ground, 1 at the top; uv.x across the face
  float up = vUV.y;
  float fade = pow(1.0 - up, 2.2);
  float sides = 0.55 + 0.45 * smoothstep(0.0, 0.12, min(vUV.x, 1.0 - vUV.x));
  float shimmer = 0.85 + 0.15 * sin(params.x * 3.0 + up * 9.0);
  float level = fade * sides * shimmer * params.z * 0.55;
  if (params.y > 0.0) {
    float banded = floor(level * 4.0 + bayer(vec2(vWorld.x + vWorld.z, vWorld.y) / params.y)) / 4.0;
    level = banded;
  }
  gl_FragColor = vec4(vColor.rgb * level, 1.0);
}
`;

export class GroundLight {
  readonly mesh: Mesh;
  readonly columns: Mesh;
  private readonly material: ShaderMaterial;
  private readonly columnMaterial: ShaderMaterial;
  private readonly field: RawTexture;
  private readonly data: Uint8Array;
  private readonly rings = [new Vector4(), new Vector4(), new Vector4(), new Vector4()];
  private readonly ringColors = [new Vector4(), new Vector4(), new Vector4(), new Vector4()];
  private dirty = false;
  private time = 0;
  /** World units per pixel block (0 = smooth). */
  pixel = 0;
  /** 0..1, fades everything. */
  opacity = 1;
  /** Column height, world units. */
  columnHeight = 72;

  constructor(
    name: string,
    scene: Scene,
    private readonly board: GroundLightBoard,
  ) {
    const { cells, cols, rows, size } = board;
    // The board's ground: one quad per cell at its own height, edge to edge
    const half = size / 2;
    const positions = new Float32Array(cells.length * 12);
    const indices = new Uint32Array(cells.length * 6);
    cells.forEach((c, i) => {
      const y = c.y + 1.5;
      positions.set(
        [c.x - half, y, c.z - half, c.x + half, y, c.z - half, c.x + half, y, c.z + half, c.x - half, y, c.z + half],
        i * 12,
      );
      const v = i * 4;
      indices.set([v, v + 2, v + 1, v, v + 3, v + 2], i * 6);
    });
    const mesh = new Mesh(name, scene);
    const vd = new VertexData();
    vd.positions = positions;
    vd.indices = indices;
    vd.applyToMesh(mesh);

    this.data = new Uint8Array(cols * rows * 4);
    this.field = RawTexture.CreateRGBATexture(
      this.data,
      cols,
      rows,
      scene,
      false,
      false,
      Texture.BILINEAR_SAMPLINGMODE,
    );
    this.field.wrapU = Texture.CLAMP_ADDRESSMODE;
    this.field.wrapV = Texture.CLAMP_ADDRESSMODE;

    Effect.ShadersStore.groundLightVertexShader = VERTEX;
    Effect.ShadersStore.groundLightFragmentShader = FRAGMENT;
    Effect.ShadersStore.groundColumnVertexShader = COLUMN_VERTEX;
    Effect.ShadersStore.groundColumnFragmentShader = COLUMN_FRAGMENT;
    const material = new ShaderMaterial(
      `${name}-material`,
      scene,
      { vertex: "groundLight", fragment: "groundLight" },
      {
        attributes: ["position"],
        uniforms: [
          "world",
          "viewProjection",
          "board",
          "params",
          "areaColor",
          "dangerColor",
          "pathColor",
          "ring0",
          "ring1",
          "ring2",
          "ring3",
          "ringColor0",
          "ringColor1",
          "ringColor2",
          "ringColor3",
        ],
        samplers: ["field"],
      },
    );
    material.alphaMode = Constants.ALPHA_ADD;
    material.needAlphaBlending = () => true;
    material.disableDepthWrite = true;
    material.backFaceCulling = false;
    material.zOffset = -2;
    material.setTexture("field", this.field);
    material.setVector4("board", new Vector4(board.originX, board.originZ, cols, rows));
    material.setColor3("areaColor", new Color3(0.55, 0.8, 1.1));
    material.setColor3("dangerColor", new Color3(1.3, 0.55, 0.12));
    material.setColor3("pathColor", new Color3(1.5, 0.95, 0.35));
    mesh.material = material;
    mesh.isPickable = false;
    mesh.alphaIndex = 1000;
    this.mesh = mesh;
    this.material = material;

    const columns = new Mesh(`${name}-columns`, scene);
    const columnMaterial = new ShaderMaterial(
      `${name}-columns-material`,
      scene,
      { vertex: "groundColumn", fragment: "groundColumn" },
      { attributes: ["position", "uv", "color"], uniforms: ["world", "viewProjection", "params"] },
    );
    columnMaterial.alphaMode = Constants.ALPHA_ADD;
    columnMaterial.needAlphaBlending = () => true;
    columnMaterial.disableDepthWrite = true;
    columnMaterial.backFaceCulling = false;
    columns.material = columnMaterial;
    columns.isPickable = false;
    columns.alphaIndex = 1001;
    columns.setEnabled(false);
    this.columns = columns;
    this.columnMaterial = columnMaterial;
  }

  /** Set one cell: open (grid lines), in the area, danger, on the path (each 0..1). */
  setCell(index: number, open: number, area: number, danger: number, path: number): void {
    const o = index * 4;
    if (o < 0 || o >= this.data.length) return;
    const v = [area, danger, open, path].map((x) => Math.round(Math.max(0, Math.min(1, x)) * 255));
    if (v.every((x, i) => this.data[o + i] === x)) return;
    this.data.set(v, o);
    this.dirty = true;
  }

  /** Ring `slot` (0..3) at a point, radius in world units (0 hides it), colour, style 0 still, 1 pulse, 2 dashes. */
  setRing(
    slot: number,
    at: { x: number; y: number; z: number } | null,
    radius = 0,
    color: [number, number, number] = [1, 1, 1],
    style = 0,
  ): void {
    const ring = this.rings[slot];
    if (!ring) return;
    if (!at || radius <= 0) ring.set(0, 0, 0, 0);
    else ring.set(at.x, at.y, at.z, radius);
    this.ringColors[slot].set(color[0], color[1], color[2], style);
  }

  /** Columns of light rising from cells (replaces the last set). */
  setColumns(list: readonly GroundColumn[]): void {
    if (list.length === 0) {
      this.columns.setEnabled(false);
      return;
    }
    const half = this.board.size / 2 - 2;
    const h = this.columnHeight;
    const positions: number[] = [];
    const uvs: number[] = [];
    const colors: number[] = [];
    const indices: number[] = [];
    for (const c of list) {
      const corners = [
        [c.x - half, c.z - half],
        [c.x + half, c.z - half],
        [c.x + half, c.z + half],
        [c.x - half, c.z + half],
      ];
      for (let s = 0; s < 4; s++) {
        const [ax, az] = corners[s];
        const [bx, bz] = corners[(s + 1) % 4];
        const v = positions.length / 3;
        positions.push(ax, c.y, az, bx, c.y, bz, bx, c.y + h, bz, ax, c.y + h, az);
        uvs.push(0, 0, 1, 0, 1, 1, 0, 1);
        for (let k = 0; k < 4; k++) colors.push(c.r, c.g, c.b, 1);
        indices.push(v, v + 1, v + 2, v, v + 2, v + 3);
      }
    }
    const vd = new VertexData();
    vd.positions = positions;
    vd.uvs = uvs;
    vd.colors = colors;
    vd.indices = indices;
    vd.applyToMesh(this.columns, true);
    this.columns.setEnabled(true);
  }

  /** Advance the animation and upload what changed. */
  update(dt: number): void {
    this.time += dt;
    if (this.dirty) {
      this.dirty = false;
      this.field.update(this.data);
    }
    const m = this.material;
    m.setVector4("params", new Vector4(this.board.size, this.time, Math.max(0, this.pixel), this.opacity));
    for (let i = 0; i < 4; i++) {
      m.setVector4(`ring${i}`, this.rings[i]);
      m.setVector4(`ringColor${i}`, this.ringColors[i]);
    }
    this.columnMaterial.setVector3("params", new Vector3(this.time, Math.max(0, this.pixel), this.opacity));
    this.mesh.setEnabled(this.opacity > 0.001);
  }

  dispose(): void {
    this.mesh.dispose();
    this.columns.dispose();
    this.material.dispose();
    this.columnMaterial.dispose();
    this.field.dispose();
  }
}
