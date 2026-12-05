/**
 * A small RGBA image for pixel-art generators: plot, rectangles, blit, an
 * outline pass, palette quantisation with optional ordered dithering, nearest
 * upscaling and PNG in and out. Everything works on whole pixels.
 */

import { PNG } from "pngjs";
import { BAYER4, Matcher, type Rgb } from "./Palette";

export class PixelImage {
  readonly data: Uint8Array;

  constructor(
    readonly width: number,
    readonly height: number,
    data?: Uint8Array,
  ) {
    this.data = data ?? new Uint8Array(width * height * 4);
  }

  static fromPng(bytes: Uint8Array): PixelImage {
    const png = PNG.sync.read(Buffer.from(bytes));
    return new PixelImage(png.width, png.height, new Uint8Array(png.data));
  }

  inside(x: number, y: number): boolean {
    return x >= 0 && y >= 0 && x < this.width && y < this.height;
  }

  alpha(x: number, y: number): number {
    return this.inside(x, y) ? this.data[(y * this.width + x) * 4 + 3] : 0;
  }

  get(x: number, y: number): Rgb {
    const o = (y * this.width + x) * 4;
    return [this.data[o], this.data[o + 1], this.data[o + 2]];
  }

  set(x: number, y: number, color: Rgb | null, alpha = 255): void {
    x = Math.round(x);
    y = Math.round(y);
    if (!this.inside(x, y)) return;
    const o = (y * this.width + x) * 4;
    if (!color) {
      this.data.fill(0, o, o + 4);
      return;
    }
    this.data[o] = color[0];
    this.data[o + 1] = color[1];
    this.data[o + 2] = color[2];
    this.data[o + 3] = alpha;
  }

  rect(x: number, y: number, w: number, h: number, color: Rgb | null): void {
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) this.set(x + i, y + j, color);
  }

  /** A filled ellipse centred on (cx, cy). */
  ellipse(cx: number, cy: number, rx: number, ry: number, color: (x: number, y: number) => Rgb | null): void {
    for (let y = Math.floor(cy - ry); y <= Math.ceil(cy + ry); y++) {
      for (let x = Math.floor(cx - rx); x <= Math.ceil(cx + rx); x++) {
        const dx = (x + 0.5 - cx) / rx;
        const dy = (y + 0.5 - cy) / ry;
        if (dx * dx + dy * dy <= 1) {
          const c = color(x, y);
          if (c) this.set(x, y, c);
        }
      }
    }
  }

  line(x0: number, y0: number, x1: number, y1: number, color: Rgb): void {
    x0 = Math.round(x0);
    y0 = Math.round(y0);
    x1 = Math.round(x1);
    y1 = Math.round(y1);
    const dx = Math.abs(x1 - x0);
    const dy = -Math.abs(y1 - y0);
    const sx = x0 < x1 ? 1 : -1;
    const sy = y0 < y1 ? 1 : -1;
    let err = dx + dy;
    for (;;) {
      this.set(x0, y0, color);
      if (x0 === x1 && y0 === y1) break;
      const e2 = 2 * err;
      if (e2 >= dy) {
        err += dy;
        x0 += sx;
      }
      if (e2 <= dx) {
        err += dx;
        y0 += sy;
      }
    }
  }

  /** Copy `source` in at (x, y); transparent source pixels are skipped. */
  blit(source: PixelImage, x: number, y: number, flipX = false): void {
    for (let j = 0; j < source.height; j++) {
      for (let i = 0; i < source.width; i++) {
        const sx = flipX ? source.width - 1 - i : i;
        if (source.alpha(sx, j) < 128) continue;
        this.set(x + i, y + j, source.get(sx, j));
      }
    }
  }

  /** Draw `color` on every transparent pixel next to an opaque one (4-neighbour, or 8 with `corners`). */
  outline(color: Rgb, corners = false): void {
    const solid = (x: number, y: number) => this.alpha(x, y) >= 128;
    const marks: number[] = [];
    for (let y = 0; y < this.height; y++) {
      for (let x = 0; x < this.width; x++) {
        if (solid(x, y)) continue;
        const near =
          solid(x - 1, y) ||
          solid(x + 1, y) ||
          solid(x, y - 1) ||
          solid(x, y + 1) ||
          (corners && (solid(x - 1, y - 1) || solid(x + 1, y - 1) || solid(x - 1, y + 1) || solid(x + 1, y + 1)));
        if (near) marks.push(x, y);
      }
    }
    for (let i = 0; i < marks.length; i += 2) this.set(marks[i], marks[i + 1], color);
  }

  /** Make alpha binary (cut at 50%), as pixel art has no soft edges. */
  hardenAlpha(): void {
    for (let i = 3; i < this.data.length; i += 4) this.data[i] = this.data[i] >= 128 ? 255 : 0;
  }

  /** Snap every opaque pixel to the palette; `dither` 0..1 mixes in 4x4 ordered dithering. */
  quantize(colors: Rgb[], dither = 0): void {
    const matcher = new Matcher(colors);
    for (let y = 0; y < this.height; y++) {
      for (let x = 0; x < this.width; x++) {
        if (this.alpha(x, y) < 128) continue;
        let c = this.get(x, y);
        if (dither > 0) {
          const bias = ((BAYER4[(y & 3) * 4 + (x & 3)] + 0.5) / 16 - 0.5) * dither * 48;
          c = [c[0] + bias, c[1] + bias, c[2] + bias].map((v) => Math.max(0, Math.min(255, Math.round(v)))) as Rgb;
        }
        this.set(x, y, matcher.nearest(c));
      }
    }
  }

  /** Nearest-neighbour upscale by a whole factor. */
  scaled(factor: number): PixelImage {
    const out = new PixelImage(this.width * factor, this.height * factor);
    for (let y = 0; y < out.height; y++) {
      for (let x = 0; x < out.width; x++) {
        const s = (Math.floor(y / factor) * this.width + Math.floor(x / factor)) * 4;
        const d = (y * out.width + x) * 4;
        out.data[d] = this.data[s];
        out.data[d + 1] = this.data[s + 1];
        out.data[d + 2] = this.data[s + 2];
        out.data[d + 3] = this.data[s + 3];
      }
    }
    return out;
  }

  /** Smallest box holding every opaque pixel, or null when empty. */
  bounds(): { x: number; y: number; w: number; h: number } | null {
    let x0 = this.width;
    let y0 = this.height;
    let x1 = -1;
    let y1 = -1;
    for (let y = 0; y < this.height; y++) {
      for (let x = 0; x < this.width; x++) {
        if (this.alpha(x, y) < 128) continue;
        x0 = Math.min(x0, x);
        y0 = Math.min(y0, y);
        x1 = Math.max(x1, x);
        y1 = Math.max(y1, y);
      }
    }
    return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
  }

  /** Fill transparent pixels with a colour (for previews). */
  flatten(background: Rgb): PixelImage {
    const out = new PixelImage(this.width, this.height, this.data.slice());
    for (let y = 0; y < this.height; y++)
      for (let x = 0; x < this.width; x++) if (out.alpha(x, y) < 128) out.set(x, y, background);
    return out;
  }

  toPng(): Uint8Array {
    const png = new PNG({ width: this.width, height: this.height });
    png.data.set(this.data);
    return new Uint8Array(PNG.sync.write(png));
  }
}

/** Lay images out on a grid sheet (row-major), each cell `cellW` x `cellH`. */
export function sheet(cells: PixelImage[], columns: number, cellW: number, cellH: number, gap = 0): PixelImage {
  const rows = Math.ceil(cells.length / columns);
  const out = new PixelImage(columns * (cellW + gap) - gap, rows * (cellH + gap) - gap);
  cells.forEach((cell, i) => {
    out.blit(cell, (i % columns) * (cellW + gap), Math.floor(i / columns) * (cellH + gap));
  });
  return out;
}

/** A palette swatch strip: one row per ramp. */
export function swatches(ramps: Record<string, Rgb[]>, size = 8): PixelImage {
  const names = Object.keys(ramps);
  const widest = Math.max(...names.map((n) => ramps[n].length));
  const out = new PixelImage(widest * size, names.length * size);
  names.forEach((name, row) => {
    ramps[name].forEach((color, column) => {
      out.rect(column * size, row * size, size, size, color);
    });
  });
  return out;
}
