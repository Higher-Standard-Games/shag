/**
 * Swinging searchlight beams for pixel-art backdrops (title screens, painted
 * skies): each beam is a thin cone from a point on the horizon, drawn with
 * 4 x 4 ordered dithering so it stays crisp pixel art at any angle, fading
 * along its length and brightest along its axis. The angle swings on a sine,
 * so calling `drawPixelBeams` every frame animates it; the dither pattern is
 * fixed to the screen, which makes moving beams shimmer like old film.
 *
 * Pure TypeScript on an RGBA buffer (ImageData or a PNG's data): no Babylon,
 * no DOM. A game draws into a small canvas or texture and puts it in its
 * layer stack. Nothing runs unless a game calls it.
 */

export interface PixelBeam {
  /** Source on the buffer, in pixels. */
  x: number;
  y: number;
  /** Centre angle in radians (screen space, -PI/2 points straight up). */
  angle: number;
  /** Swing amplitude in radians, period in seconds and phase in radians. */
  swing: number;
  period: number;
  phase: number;
  /** Half-width of the cone in radians and its length in pixels. */
  width: number;
  reach: number;
  /** Colour (0..255 each) and coverage at the source (0..1). */
  color: [number, number, number];
  strength: number;
}

const BAYER4 = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];

export interface RgbaBuffer {
  width: number;
  height: number;
  data: Uint8Array | Uint8ClampedArray;
}

/** The beam's angle at `time` seconds. */
export function beamAngle(beam: PixelBeam, time: number): number {
  return beam.angle + beam.swing * Math.sin((time / beam.period) * Math.PI * 2 + beam.phase);
}

/**
 * Draw `beams` as they stand at `time` into `target` (opaque pixels over
 * whatever is there). `clear` empties the buffer first, for a beams-only layer.
 * The lamp at each source is drawn as a small bright dot.
 */
export function drawPixelBeams(target: RgbaBuffer, beams: PixelBeam[], time: number, clear = true): void {
  const { width, height, data } = target;
  if (clear) data.fill(0);
  for (const beam of beams) {
    const a = beamAngle(beam, time);
    const dirX = Math.cos(a);
    const dirY = Math.sin(a);
    // Bounding box of the cone, to skip most of the buffer.
    const ends = [
      [beam.x, beam.y],
      [beam.x + Math.cos(a - beam.width) * beam.reach, beam.y + Math.sin(a - beam.width) * beam.reach],
      [beam.x + Math.cos(a + beam.width) * beam.reach, beam.y + Math.sin(a + beam.width) * beam.reach],
      [beam.x + dirX * beam.reach, beam.y + dirY * beam.reach],
    ];
    const x0 = Math.max(0, Math.floor(Math.min(...ends.map((e) => e[0]))));
    const x1 = Math.min(width - 1, Math.ceil(Math.max(...ends.map((e) => e[0]))));
    const y0 = Math.max(0, Math.floor(Math.min(...ends.map((e) => e[1]))));
    const y1 = Math.min(height - 1, Math.ceil(Math.max(...ends.map((e) => e[1]))));
    const tanW = Math.tan(beam.width);
    for (let y = y0; y <= y1; y++)
      for (let x = x0; x <= x1; x++) {
        const dx = x + 0.5 - beam.x;
        const dy = y + 0.5 - beam.y;
        const along = dx * dirX + dy * dirY;
        if (along <= 0 || along > beam.reach) continue;
        const across = Math.abs(-dx * dirY + dy * dirX) / (along * tanW + 0.6);
        if (across > 1) continue;
        const fade = 1 - along / beam.reach;
        const core = 1 - across;
        const coverage = beam.strength * fade * (0.35 + 0.65 * core);
        if ((BAYER4[(y & 3) * 4 + (x & 3)] + 0.5) / 16 >= coverage) continue;
        const o = (y * width + x) * 4;
        data[o] = beam.color[0];
        data[o + 1] = beam.color[1];
        data[o + 2] = beam.color[2];
        data[o + 3] = 255;
      }
    // The lamp.
    const lx = Math.round(beam.x);
    const ly = Math.round(beam.y) - 1;
    for (const [ox, oy] of [
      [0, 0],
      [-1, 0],
      [1, 0],
      [0, -1],
    ]) {
      const px = lx + ox;
      const py = ly + oy;
      if (px < 0 || py < 0 || px >= width || py >= height) continue;
      const o = (py * width + px) * 4;
      data[o] = Math.min(255, beam.color[0] + 30);
      data[o + 1] = Math.min(255, beam.color[1] + 30);
      data[o + 2] = Math.min(255, beam.color[2] + 30);
      data[o + 3] = 255;
    }
  }
}
