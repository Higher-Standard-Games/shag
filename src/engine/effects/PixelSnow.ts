/**
 * Slowly falling pixel snow for 2D backdrops: each flake falls at its own
 * speed, sways sideways on a sine and wraps from the bottom back to the top,
 * so `drawPixelSnow` called every frame animates it without any state.
 * Near flakes are 2 x 2 pixels and fall faster, far ones single pixels.
 *
 * Pure TypeScript on an RGBA buffer (ImageData or a PNG's data), like
 * PixelBeams: no Babylon, no DOM. Nothing runs unless a game calls it.
 */

import type { RgbaBuffer } from "./PixelBeams";

export interface PixelFlake {
  /** Position at time 0, in pixels. */
  x: number;
  y: number;
  /** Fall speed in pixels per second. */
  speed: number;
  /** Sideways sway: amplitude in pixels, period in seconds, phase in radians. */
  sway: number;
  period: number;
  phase: number;
  /** 1 or 2 pixels square. */
  size: number;
  color: [number, number, number];
}

/** Draw the flakes as they are at `time` seconds; `clear` empties the buffer first. */
export function drawPixelSnow(target: RgbaBuffer, flakes: PixelFlake[], time: number, clear = true): void {
  const { width, height, data } = target;
  if (clear) data.fill(0);
  for (const f of flakes) {
    const y = Math.floor((((f.y + f.speed * time) % height) + height) % height);
    const x = Math.round(f.x + f.sway * Math.sin((time / f.period) * Math.PI * 2 + f.phase));
    for (let j = 0; j < f.size; j++)
      for (let i = 0; i < f.size; i++) {
        const px = x + i;
        const py = y + j;
        if (px < 0 || py < 0 || px >= width || py >= height) continue;
        const o = (py * width + px) * 4;
        data[o] = f.color[0];
        data[o + 1] = f.color[1];
        data[o + 2] = f.color[2];
        data[o + 3] = 255;
      }
  }
}
