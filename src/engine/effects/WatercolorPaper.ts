/**
 * A tileable cold-press watercolour paper for WatercolorPostProcess, made on
 * the CPU the first time the pass is switched on: rounded bumps of two sizes
 * from tileable Worley noise over a gentle fBm undulation, lit by a raking
 * light for the visible relief, plus a fibre noise.
 *
 * Channels: r = height (valleys take pigment: granulation), g = shade under a
 * raking light (relief), b = fibre, a = 255.
 */
import { Constants } from "@babylonjs/core/Engines/constants";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture";
import { Texture } from "@babylonjs/core/Materials/Textures/texture";
import type { Scene } from "@babylonjs/core/scene";

const SIZE = 512;

function hash(x: number, y: number, seed: number): number {
  let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(seed, 2147483647);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

const mod = (a: number, n: number) => ((a % n) + n) % n;

/** Value noise on a lattice of `per` cells that wraps over the unit square. */
function tnoise(u: number, v: number, per: number, seed: number): number {
  const x = u * per,
    y = v * per;
  const xi = Math.floor(x),
    yi = Math.floor(y);
  let fx = x - xi,
    fy = y - yi;
  fx = fx * fx * (3 - 2 * fx);
  fy = fy * fy * (3 - 2 * fy);
  const a = hash(mod(xi, per), mod(yi, per), seed),
    b = hash(mod(xi + 1, per), mod(yi, per), seed);
  const c = hash(mod(xi, per), mod(yi + 1, per), seed),
    d = hash(mod(xi + 1, per), mod(yi + 1, per), seed);
  return (a + (b - a) * fx) * (1 - fy) + (c + (d - c) * fx) * fy;
}

function tfbm(u: number, v: number, per: number, seed: number): number {
  let s = 0,
    a = 0.5;
  for (let i = 0; i < 5; i++) {
    s += a * tnoise(u, v, per, seed + i * 7);
    per *= 2;
    a *= 0.5;
  }
  return s / 0.96875;
}

/** Distance to the nearest jittered feature point, tileable over `per` cells. */
function worley(u: number, v: number, per: number, seed: number): number {
  const x = u * per,
    y = v * per;
  const xi = Math.floor(x),
    yi = Math.floor(y);
  let best = 9;
  for (let j = -1; j <= 1; j++) {
    for (let i = -1; i <= 1; i++) {
      const cx = mod(xi + i, per),
        cy = mod(yi + j, per);
      const px = xi + i + hash(cx, cy, seed) - x;
      const py = yi + j + hash(cx, cy, seed + 31) - y;
      best = Math.min(best, px * px + py * py);
    }
  }
  return Math.sqrt(best);
}

export function makePaperHeight(cells = 40): Float32Array {
  const h = new Float32Array(SIZE * SIZE);
  const cells2 = Math.round(cells * 2.3);
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const u = x / SIZE,
        v = y / SIZE;
      const b1 = 1 - worley(u, v, cells, 1);
      const b2 = 1 - worley(mod(u + 0.37, 1), mod(v + 0.37, 1), cells2, 2);
      let k = b1 * b1 * 0.6 + b2 * b2 * 0.25 + tfbm(u, v, cells * 3, 3) * 0.1;
      k += (tfbm(u, v, 6, 4) - 0.5) * 0.25;
      h[y * SIZE + x] = Math.min(Math.max(k, 0), 1);
    }
  }
  return h;
}

export function createPaperTexture(scene: Scene): RawTexture {
  const h = makePaperHeight();
  const data = new Uint8Array(SIZE * SIZE * 4);
  const L = [-0.55, 0.6, 0.6];
  const ll = Math.hypot(L[0], L[1], L[2]);
  const at = (x: number, y: number) => h[mod(y, SIZE) * SIZE + mod(x, SIZE)];
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const hx = at(x + 1, y) - at(x - 1, y),
        hy = at(x, y + 1) - at(x, y - 1);
      const nx = -hx * 3,
        ny = -hy * 3,
        nz = 1;
      const nl = Math.hypot(nx, ny, nz);
      const ndl = (nx * L[0] + ny * L[1] + nz * L[2]) / (nl * ll);
      const shade = Math.min(Math.max(0.5 + (ndl - L[2] / ll) * 1.6, 0), 1);
      const fibre = tfbm(x / SIZE, y / SIZE, 48, 9);
      const i = (y * SIZE + x) * 4;
      data[i] = Math.round(h[y * SIZE + x] * 255);
      data[i + 1] = Math.round(shade * 255);
      data[i + 2] = Math.round(fibre * 255);
      data[i + 3] = 255;
    }
  }
  const tex = RawTexture.CreateRGBATexture(
    data,
    SIZE,
    SIZE,
    scene,
    true,
    false,
    Constants.TEXTURE_TRILINEAR_SAMPLINGMODE,
  );
  tex.wrapU = Texture.WRAP_ADDRESSMODE;
  tex.wrapV = Texture.WRAP_ADDRESSMODE;
  tex.name = "watercolor paper";
  return tex;
}

export const PAPER_SIZE = SIZE;
