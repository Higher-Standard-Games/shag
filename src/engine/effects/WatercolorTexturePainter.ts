/**
 * WatercolorTexturePainter - paints watercolour into a surface's texture
 * once, ahead of time, the way the tree.by.wild.builders demo paints its
 * models, instead of re-painting the screen every frame. The paint belongs to
 * the surface: it moves with it, never slides under a turning camera, and
 * costs nothing at draw time. `r_watercolor_mode 1` uses it on the BSP
 * world's lightmaps (PaintedLightmaps).
 *
 * One layer is painted in three steps, all in texel units:
 *
 *  1. Brush dabs: a jittered grid of flat-brush marks, each laid along a
 *     direction field fixed in the world and carrying ONE colour, the target
 *     density at its centre with a little load variation. The bristles skip
 *     the paper's peaks (dry-brush tooth); overlapping dabs glaze darker.
 *  2. Wet paper: the dabs leave water as well as pigment. For a number of
 *     steps water spreads between wet texels and seeps into dry paper past a
 *     ragged front; texels with dry neighbours evaporate faster, so water
 *     keeps flowing to the edges of a wash and leaves its pigment there (the
 *     pooled rim, a tide line). Pigment settles as it goes, faster as the
 *     paper dries.
 *  3. Granulation: settled pigment collects in the paper's valleys.
 *
 * Densities are Beer-Lambert: a light or colour v is the density -ln(v).
 * Pure TypeScript on typed arrays with no engine, so it runs in a worker
 * (WatercolorPaintWorker), in tests and in tools.
 */

export interface PaintSurface {
  /** Atlas width and height, texels. */
  size: number;
  /** 1 where a surface covers the texel. */
  mask: Uint8Array;
  /** World position per texel (xyz), for world-fixed noise. */
  pos: Float32Array;
  /** Target pigment density per texel (rgb): what the painter aims to lay down. */
  target: Float32Array;
}

export interface PaintParams {
  seed: number;
  /** Dab grid spacing, texels. */
  spacing: number;
  /** Dab length and width as multiples of the spacing. */
  dabLength: number;
  dabWidth: number;
  /** Load variation per dab, 0-1. */
  loadJitter: number;
  /** How much darker overlapping dabs glaze, 0-1. */
  glaze: number;
  /** Dry-brush tooth: bristles skip the paper's peaks, 0-1. */
  tooth: number;
  /** Size of the world-fixed direction field's features, world units. */
  flowScale: number;
  /** Water each dab leaves. */
  water: number;
  /** Wet-paper simulation steps (0 skips it). */
  steps: number;
  /** Water spreading rate per step (stable below 0.25). */
  spread: number;
  /** Evaporation per step inside a wash and at its edge. */
  evaporate: number;
  edgeEvaporate: number;
  /** How readily water seeps into dry paper past the front, 0-1. */
  seep: number;
  /** Pigment settling rate per step. */
  absorb: number;
  /** Granulation strength, 0-1. */
  grain: number;
  /** Paper bumps per 100 texels. */
  paperScale: number;
}

export const DEFAULT_PAINT: PaintParams = {
  seed: 1,
  spacing: 9,
  dabLength: 2.6,
  dabWidth: 1.3,
  loadJitter: 0.12,
  glaze: 0.25,
  tooth: 0.35,
  flowScale: 1.5,
  water: 1,
  steps: 28,
  spread: 0.2,
  evaporate: 0.012,
  edgeEvaporate: 0.06,
  seep: 0.5,
  absorb: 0.02,
  grain: 0.35,
  paperScale: 4,
};

// ---- noise

function hash2(x: number, y: number, seed: number): number {
  let h = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263) ^ Math.imul(seed | 0, 2147483647);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function hash3(x: number, y: number, z: number, seed: number): number {
  return hash2(x + Math.imul(z | 0, 1013904223), y, seed);
}

function noise3(x: number, y: number, z: number, seed: number): number {
  const xi = Math.floor(x),
    yi = Math.floor(y),
    zi = Math.floor(z);
  let fx = x - xi,
    fy = y - yi,
    fz = z - zi;
  fx = fx * fx * (3 - 2 * fx);
  fy = fy * fy * (3 - 2 * fy);
  fz = fz * fz * (3 - 2 * fz);
  const c = (i: number, j: number, k: number) => hash3(xi + i, yi + j, zi + k, seed);
  const l = (a: number, b: number, t: number) => a + (b - a) * t;
  return l(
    l(l(c(0, 0, 0), c(1, 0, 0), fx), l(c(0, 1, 0), c(1, 1, 0), fx), fy),
    l(l(c(0, 0, 1), c(1, 0, 1), fx), l(c(0, 1, 1), c(1, 1, 1), fx), fy),
    fz,
  );
}

function noise2(x: number, y: number, seed: number): number {
  const xi = Math.floor(x),
    yi = Math.floor(y);
  let fx = x - xi,
    fy = y - yi;
  fx = fx * fx * (3 - 2 * fx);
  fy = fy * fy * (3 - 2 * fy);
  const a = hash2(xi, yi, seed),
    b = hash2(xi + 1, yi, seed);
  const c = hash2(xi, yi + 1, seed),
    d = hash2(xi + 1, yi + 1, seed);
  return (a + (b - a) * fx) * (1 - fy) + (c + (d - c) * fx) * fy;
}

/** Paper height per texel, 0-1: rounded bumps (cellular) over a soft undulation. */
export function paperHeight(size: number, perHundred: number, seed: number): Float32Array {
  const h = new Float32Array(size * size);
  const cells = perHundred / 100;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = x * cells,
        v = y * cells;
      const ui = Math.floor(u),
        vi = Math.floor(v);
      let best = 9;
      for (let j = -1; j <= 1; j++) {
        for (let i = -1; i <= 1; i++) {
          const px = ui + i + hash2(ui + i, vi + j, seed) - u;
          const py = vi + j + hash2(ui + i, vi + j, seed + 7) - v;
          best = Math.min(best, px * px + py * py);
        }
      }
      const bump = 1 - Math.min(Math.sqrt(best), 1);
      h[y * size + x] = Math.min(Math.max(bump * bump * 0.75 + noise2(u * 0.25, v * 0.25, seed + 3) * 0.25, 0), 1);
    }
  }
  return h;
}

// ---- painting

/** Paint one layer; returns settled pigment density per texel (rgb). */
export function paintLayer(surface: PaintSurface, params: Partial<PaintParams> = {}): Float32Array {
  const p = { ...DEFAULT_PAINT, ...params };
  const { size, mask, pos, target } = surface;
  const n = size * size;
  const paper = paperHeight(size, p.paperScale, p.seed + 101);

  // 1. dabs: loose pigment P (rgb) and water W
  const P = new Float32Array(n * 3);
  const W = new Float32Array(n);
  const sp = Math.max(2, p.spacing);
  const cellsAcross = Math.ceil(size / sp);
  for (let gy = 0; gy < cellsAcross; gy++) {
    for (let gx = 0; gx < cellsAcross; gx++) {
      const cx = (gx + 0.15 + 0.7 * hash2(gx, gy, p.seed)) * sp;
      const cy = (gy + 0.15 + 0.7 * hash2(gx, gy, p.seed + 1)) * sp;
      const ci = Math.min(size - 1, Math.floor(cy)) * size + Math.min(size - 1, Math.floor(cx));
      if (!mask[ci]) continue;
      // its direction: a slow field fixed in the world, with a little play per dab
      const wx = pos[ci * 3] / p.flowScale,
        wy = pos[ci * 3 + 1] / p.flowScale,
        wz = pos[ci * 3 + 2] / p.flowScale;
      const ang = noise3(wx, wy, wz, p.seed + 5) * Math.PI * 2 + (hash2(gx, gy, p.seed + 2) - 0.5) * 0.6;
      const ax = Math.cos(ang),
        ay = Math.sin(ang);
      const len = sp * p.dabLength * (0.75 + 0.5 * hash2(gx, gy, p.seed + 3)) * 0.5;
      const wid = sp * p.dabWidth * (0.75 + 0.5 * hash2(gx, gy, p.seed + 4)) * 0.5;
      const load = 1 + (hash2(gx, gy, p.seed + 6) - 0.5) * 2 * p.loadJitter;
      const r = Math.ceil(Math.max(len, wid)) + 2;
      const t0 = target[ci * 3] * load,
        t1 = target[ci * 3 + 1] * load,
        t2 = target[ci * 3 + 2] * load;
      const x0 = Math.max(0, Math.floor(cx - r)),
        x1 = Math.min(size - 1, Math.ceil(cx + r));
      const y0 = Math.max(0, Math.floor(cy - r)),
        y1 = Math.min(size - 1, Math.ceil(cy + r));
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          const i = y * size + x;
          if (!mask[i]) continue;
          const dx = x + 0.5 - cx,
            dy = y + 0.5 - cy;
          const along = (dx * ax + dy * ay) / len;
          const across = (-dx * ay + dy * ax) / wid;
          const rag = (noise2(along * 3 + gx * 7.1, gy * 3.3, p.seed + 8) - 0.5) * 0.3;
          const shape = Math.abs(along) ** 3 + across * across;
          let m = 1 - smooth(0.8 + rag, 1 + rag, shape);
          if (m <= 0) continue;
          // dry-brush: the bristles skip the paper's peaks near the dab's edge
          m *= 1 - p.tooth * smooth(0.55, 0.9, paper[i]) * smooth(0.3, 0.9, shape);
          const k = i * 3;
          for (let c = 0; c < 3; c++) {
            const col = c === 0 ? t0 : c === 1 ? t1 : t2;
            const prev = P[k + c];
            // wet-in-wet: the new dab mostly replaces, a little glazes on top
            P[k + c] = prev + (col - prev) * m + Math.min(prev, col) * m * p.glaze;
          }
          W[i] = Math.max(W[i], p.water * m);
        }
      }
    }
  }

  // 2. wet paper
  const S = new Float32Array(n * 3);
  const front = new Float32Array(n);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = y * size + x;
      front[i] = 0.15 + 0.6 * noise2(x / 7, y / 7, p.seed + 11) * (1 - p.seep);
    }
  }
  const active: number[] = [];
  for (let i = 0; i < n; i++) if (mask[i]) active.push(i);
  const W2 = new Float32Array(n);
  const P2 = new Float32Array(n * 3);
  const NB = [-1, 1, -size, size];
  for (let step = 0; step < p.steps; step++) {
    W2.set(W);
    P2.set(P);
    for (const i of active) {
      const w = W[i];
      if (w <= 1e-4) continue;
      const x = i % size;
      let dry = 0;
      for (let k = 0; k < 4; k++) {
        const j = i + NB[k];
        if ((k === 0 && x === 0) || (k === 1 && x === size - 1) || j < 0 || j >= n || !mask[j]) {
          dry++;
          continue;
        }
        const wj = W[j];
        if (wj <= 1e-4) {
          dry++;
          // seep into dry paper only past the ragged front
          if (w < front[j]) continue;
        }
        if (w <= wj) continue;
        const flux = p.spread * (w - wj);
        W2[i] -= flux;
        W2[j] += flux;
        const share = flux / w;
        for (let c = 0; c < 3; c++) {
          const moved = P[i * 3 + c] * share;
          P2[i * 3 + c] -= moved;
          P2[j * 3 + c] += moved;
        }
      }
      // edges dry first, so water keeps flowing to them and leaves its pigment there
      W2[i] -= dry > 0 ? p.edgeEvaporate : p.evaporate;
    }
    for (const i of active) {
      const w = Math.max(W2[i], 0);
      W[i] = w;
      const rate = w <= 1e-4 ? 1 : p.absorb * (1 + 3 * (1 - Math.min(w / p.water, 1)));
      for (let c = 0; c < 3; c++) {
        const k = i * 3 + c;
        const settle = Math.max(P2[k], 0) * rate;
        S[k] += settle;
        P[k] = Math.max(P2[k], 0) - settle;
      }
    }
  }
  for (const i of active) {
    for (let c = 0; c < 3; c++) {
      S[i * 3 + c] += P[i * 3 + c];
    }
  }
  // Texels no dab reached keep the target, so nothing shows bare paper by accident
  for (const i of active) {
    if (W[i] === 0 && S[i * 3] === 0 && S[i * 3 + 1] === 0 && S[i * 3 + 2] === 0) {
      S[i * 3] = target[i * 3];
      S[i * 3 + 1] = target[i * 3 + 1];
      S[i * 3 + 2] = target[i * 3 + 2];
    }
  }

  // 3. granulation
  for (const i of active) {
    const d = (S[i * 3] + S[i * 3 + 1] + S[i * 3 + 2]) / 3;
    const dens = Math.min(d / 1.5, 1);
    const g = 1 + (0.5 - paper[i]) * 1.6 * p.grain * dens * (1 - dens) * 4;
    for (let c = 0; c < 3; c++) S[i * 3 + c] *= g;
  }
  return S;
}

/** Copy covered texels into uncovered ones next to them, so bilinear reads at a chart's edge see paint. */
export function dilate(size: number, mask: Uint8Array, rgb: Float32Array, passes = 3): void {
  let filled = mask.slice();
  for (let pass = 0; pass < passes; pass++) {
    const next = filled.slice();
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const i = y * size + x;
        if (filled[i]) continue;
        let r = 0,
          g = 0,
          b = 0,
          count = 0;
        for (const [dx, dy] of [
          [-1, 0],
          [1, 0],
          [0, -1],
          [0, 1],
        ]) {
          const xx = x + dx,
            yy = y + dy;
          if (xx < 0 || yy < 0 || xx >= size || yy >= size) continue;
          const j = yy * size + xx;
          if (!filled[j]) continue;
          r += rgb[j * 3];
          g += rgb[j * 3 + 1];
          b += rgb[j * 3 + 2];
          count++;
        }
        if (count === 0) continue;
        rgb[i * 3] = r / count;
        rgb[i * 3 + 1] = g / count;
        rgb[i * 3 + 2] = b / count;
        next[i] = 1;
      }
    }
    filled = next;
  }
}

function smooth(a: number, b: number, x: number): number {
  const t = Math.min(Math.max((x - a) / (b - a), 0), 1);
  return t * t * (3 - 2 * t);
}

// ---- atlases

export interface AtlasSource {
  positions: ArrayLike<number>;
  normals: ArrayLike<number> | null;
  /** RGBA per vertex, or null for white. */
  colors: ArrayLike<number> | null;
  /** Paint UVs in [0, 1] (for lightmaps, the UV2 set). */
  uvs: ArrayLike<number>;
  indices: ArrayLike<number>;
}

export interface AtlasTexels {
  size: number;
  mask: Uint8Array;
  pos: Float32Array;
  nrm: Float32Array;
  /** RGB per texel. */
  col: Float32Array;
}

/** Rasterise triangles into texel centres (row 0 = v 0, as a raw texture uploads without a flip). */
export function rasterise(src: AtlasSource, size: number): AtlasTexels {
  const n = size * size;
  const out: AtlasTexels = {
    size,
    mask: new Uint8Array(n),
    pos: new Float32Array(n * 3),
    nrm: new Float32Array(n * 3),
    col: new Float32Array(n * 3),
  };
  const { positions: P, normals: N, colors: C, uvs: U, indices: I } = src;
  for (let t = 0; t < I.length; t += 3) {
    const a = I[t],
      b = I[t + 1],
      c = I[t + 2];
    // texel space: x = u * size, y = v * size
    const ax = U[a * 2] * size,
      ay = U[a * 2 + 1] * size;
    const bx = U[b * 2] * size,
      by = U[b * 2 + 1] * size;
    const cx = U[c * 2] * size,
      cy = U[c * 2 + 1] * size;
    const area = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay);
    if (Math.abs(area) < 1e-9) continue;
    const x0 = Math.max(0, Math.floor(Math.min(ax, bx, cx) - 1));
    const x1 = Math.min(size - 1, Math.ceil(Math.max(ax, bx, cx) + 1));
    const y0 = Math.max(0, Math.floor(Math.min(ay, by, cy) - 1));
    const y1 = Math.min(size - 1, Math.ceil(Math.max(ay, by, cy) + 1));
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const px = x + 0.5,
          py = y + 0.5;
        const w0 = ((bx - px) * (cy - py) - (cx - px) * (by - py)) / area;
        const w1 = ((cx - px) * (ay - py) - (ax - px) * (cy - py)) / area;
        const w2 = 1 - w0 - w1;
        // a little outside the edge too, so neighbouring triangles leave no cracks
        if (w0 < -0.02 || w1 < -0.02 || w2 < -0.02) continue;
        const i = y * size + x;
        out.mask[i] = 1;
        for (let k = 0; k < 3; k++) {
          out.pos[i * 3 + k] = P[a * 3 + k] * w0 + P[b * 3 + k] * w1 + P[c * 3 + k] * w2;
          out.nrm[i * 3 + k] = N ? N[a * 3 + k] * w0 + N[b * 3 + k] * w1 + N[c * 3 + k] * w2 : 0;
          out.col[i * 3 + k] = C ? C[a * 4 + k] * w0 + C[b * 4 + k] * w1 + C[c * 4 + k] * w2 : 1;
        }
      }
    }
  }
  return out;
}

// ---- lightmaps

export interface LightmapPaintInput {
  /** The lightmap's side, texels. */
  size: number;
  /** Its RGBA bytes, row 0 at v 0. */
  pixels: Uint8Array;
  /** The texture's level: a byte of 255 is this much light. */
  level: number;
  /** Paint texels per lightmap texel (1-4). */
  scale: number;
  /** The surfaces that read it: world positions, their UV2 and triangles. */
  surfaces: { positions: Float32Array; uvs: Float32Array; indices: Uint32Array }[];
}

export interface LightmapPaintSettings {
  /** Three tones of light (deep, shade, lit) and where they change, as WashTonesPlugin. */
  tones: [number, number, number];
  cuts: [number, number];
  fullLight: number;
  softness: number;
  uneven: number;
  blotch: number;
  paint: Partial<PaintParams>;
}

/**
 * Paint a lightmap: its light is flattened into three tones with ragged,
 * world-fixed borders, turned into density (shadow is pigment), painted with
 * dabs and wet paper, and turned back into light. Returns RGBA bytes at
 * `size * scale`, row 0 at v 0, for the same level.
 */
export function paintLightmap(input: LightmapPaintInput, settings: LightmapPaintSettings): Uint8Array {
  const { size, pixels, level } = input;
  const scale = Math.max(1, Math.min(4, Math.round(input.scale)));
  const S = size * scale;
  const n = S * S;
  const mask = new Uint8Array(n);
  const pos = new Float32Array(n * 3);
  for (const surface of input.surfaces) {
    const t = rasterise(
      { positions: surface.positions, normals: null, colors: null, uvs: surface.uvs, indices: surface.indices },
      S,
    );
    for (let i = 0; i < n; i++) {
      if (!t.mask[i]) continue;
      mask[i] = 1;
      pos[i * 3] = t.pos[i * 3];
      pos[i * 3 + 1] = t.pos[i * 3 + 1];
      pos[i * 3 + 2] = t.pos[i * 3 + 2];
    }
  }
  // The lightmap's light at each paint texel, bilinear
  const light = new Float32Array(n * 3);
  for (let y = 0; y < S; y++) {
    const fy = Math.min(Math.max((y + 0.5) / scale - 0.5, 0), size - 1);
    const y0 = Math.floor(fy),
      y1 = Math.min(y0 + 1, size - 1),
      ty = fy - y0;
    for (let x = 0; x < S; x++) {
      const fx = Math.min(Math.max((x + 0.5) / scale - 0.5, 0), size - 1);
      const x0 = Math.floor(fx),
        x1 = Math.min(x0 + 1, size - 1),
        tx = fx - x0;
      for (let c = 0; c < 3; c++) {
        const a = pixels[(y0 * size + x0) * 4 + c],
          b = pixels[(y0 * size + x1) * 4 + c];
        const d = pixels[(y1 * size + x0) * 4 + c],
          e = pixels[(y1 * size + x1) * 4 + c];
        const v = (a + (b - a) * tx) * (1 - ty) + (d + (e - d) * tx) * ty;
        light[(y * S + x) * 3 + c] = (v / 255) * level;
      }
    }
  }
  // Tones, then density
  const target = new Float32Array(n * 3);
  const seed = settings.paint.seed ?? DEFAULT_PAINT.seed;
  const [deep, shade, lit] = settings.tones;
  const w = Math.max(settings.softness, 1e-4);
  for (let i = 0; i < n; i++) {
    if (!mask[i]) continue;
    const r = light[i * 3],
      g = light[i * 3 + 1],
      b = light[i * 3 + 2];
    const l = Math.max(r * 0.299 + g * 0.587 + b * 0.114, 1e-4);
    const blot = noise3(
      pos[i * 3] / settings.blotch,
      pos[i * 3 + 1] / settings.blotch,
      pos[i * 3 + 2] / settings.blotch,
      seed + 21,
    );
    const x = l / settings.fullLight + (blot - 0.5) * settings.uneven;
    const t1 = smooth(settings.cuts[0] - w, settings.cuts[0] + w, x);
    const t2 = smooth(settings.cuts[1] - w, settings.cuts[1] + w, x);
    const tone = deep + (shade - deep) * t1 + (lit - (deep + (shade - deep) * t1)) * t2;
    // keep the light's hue, at the tone's brightness, against full light
    const k = (tone * settings.fullLight) / l;
    for (let c = 0; c < 3; c++) {
      const v = (light[i * 3 + c] * k) / settings.fullLight;
      target[i * 3 + c] = -Math.log(Math.min(Math.max(v, 1e-3), 1));
    }
  }
  const painted = paintLayer({ size: S, mask, pos, target }, settings.paint);
  dilate(S, mask, painted, 4);
  const out = new Uint8Array(n * 4);
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const i = y * S + x;
      for (let c = 0; c < 3; c++) {
        const painted01 = Math.exp(-painted[i * 3 + c]) * settings.fullLight;
        // texels no surface covers keep the lightmap's own light
        const v =
          mask[i] || painted[i * 3] + painted[i * 3 + 1] + painted[i * 3 + 2] > 0 ? painted01 : light[i * 3 + c];
        out[i * 4 + c] = Math.round(Math.min(Math.max(v / level, 0), 1) * 255);
      }
      out[i * 4 + 3] = 255;
    }
  }
  return out;
}
