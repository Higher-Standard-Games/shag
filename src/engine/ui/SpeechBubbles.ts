/**
 * Pixel-art speech bubbles over things in the world: a short line of text
 * in a small bubble with a tail, drawn at art resolution on a canvas and
 * scaled up with hard pixels, that follows a point in the world (a
 * person's head), stays a while and fades away.
 *
 * The bubbles are DOM elements over the game canvas, placed each frame by
 * projecting their anchor through the camera; a bubble whose anchor is
 * behind the camera or off screen hides. Text is drawn with the given font
 * and thresholded to hard pixels, so any face reads as pixel art; a pixel
 * face reads best, for example Pixelify Sans if the game loads it.
 *
 * Generic: ids are the caller's (one bubble per id; a new line replaces the
 * old), anchors are functions so a bubble follows whatever moves. Nothing
 * shows until a game calls `say`.
 */

import type { Camera } from "@babylonjs/core/Cameras/camera";
import { Matrix, Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { Scene } from "@babylonjs/core/scene";

export interface SpeechBubbleStyle {
  /** Bubble fill, outline, text and drop shadow colours (CSS). */
  fill: string;
  edge: string;
  ink: string;
  shadow: string;
  /** CSS font family for the text. */
  font: string;
  /** Text size in art pixels. */
  fontSize: number;
  /** Screen pixels per art pixel. */
  scale: number;
  /** Longest line in art pixels before the text wraps. */
  maxWidth: number;
  /** Space round the text, art pixels. */
  padding: number;
  /** Text pixels per art pixel: 1 draws the text as coarse as the bubble, 2 gives small text clean glyphs. */
  textDetail: number;
  /** Screen pixels kept clear at the top and bottom of the canvas (a HUD bar). */
  insetTop: number;
  insetBottom: number;
}

/** The default look: white paper, grey edge, near-black ink, in the browser's monospace face. Games pass their own colours and font. */
export const DEFAULT_BUBBLE: SpeechBubbleStyle = {
  fill: "#f2f2f2",
  edge: "#4a4a4a",
  ink: "#1a1a1a",
  shadow: "rgba(0, 0, 0, 0.4)",
  font: "ui-monospace, monospace",
  fontSize: 9,
  scale: 2,
  maxWidth: 110,
  padding: 3,
  textDetail: 2,
  insetTop: 0,
  insetBottom: 0,
};

export interface SayOptions {
  /** Seconds the bubble stays, fade included. */
  seconds?: number;
  /** Seconds of the fade out at the end. */
  fade?: number;
}

interface Bubble {
  element: HTMLCanvasElement;
  anchor: () => Vector3 | null;
  age: number;
  seconds: number;
  fade: number;
  /** Art-pixel size; the tail's tip is at (tailX, height). */
  width: number;
  height: number;
  tailX: number;
}

const TAIL = 4;

export class SpeechBubbles {
  readonly style: SpeechBubbleStyle;
  private readonly layer: HTMLDivElement;
  private readonly bubbles = new Map<string, Bubble>();
  private readonly projected = new Vector3();

  constructor(
    root: HTMLElement,
    private readonly scene: Scene,
    style: Partial<SpeechBubbleStyle> = {},
  ) {
    this.style = { ...DEFAULT_BUBBLE, ...style };
    const layer = document.createElement("div");
    layer.style.cssText = "position:fixed;left:0;top:0;width:0;height:0;pointer-events:none;z-index:5";
    root.appendChild(layer);
    this.layer = layer;
    // Ask for the face early (bubbles drawn before it loads use the fallback)
    void document.fonts?.load(`${this.style.fontSize * 4}px ${this.style.font}`).catch(() => {});
  }

  /** How many bubbles show now. */
  get count(): number {
    return this.bubbles.size;
  }

  /** Whether `id` has a bubble up. */
  speaking(id: string): boolean {
    return this.bubbles.has(id);
  }

  /** Show `text` over `anchor` (world space, the bubble's tail tip) for a while; replaces `id`'s bubble. */
  say(id: string, anchor: () => Vector3 | null, text: string, options: SayOptions = {}): void {
    this.silence(id);
    const element = document.createElement("canvas");
    const size = this.draw(element, text);
    element.style.cssText = `position:fixed;left:0;top:0;image-rendering:pixelated;opacity:0;width:${
      size.width * this.style.scale
    }px;height:${size.height * this.style.scale}px`;
    this.layer.appendChild(element);
    this.bubbles.set(id, {
      element,
      anchor,
      age: 0,
      seconds: options.seconds ?? 5,
      fade: options.fade ?? 1,
      ...size,
    });
  }

  /** Take `id`'s bubble down now. */
  silence(id: string): void {
    const bubble = this.bubbles.get(id);
    if (!bubble) return;
    bubble.element.remove();
    this.bubbles.delete(id);
  }

  /** Age, fade and place the bubbles; call once a frame. */
  update(deltaSeconds: number, camera: Camera): void {
    if (this.bubbles.size === 0) return;
    const engine = this.scene.getEngine();
    const canvas = engine.getRenderingCanvas();
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const width = engine.getRenderWidth();
    const height = engine.getRenderHeight();
    const transform = this.scene.getTransformMatrix();
    const viewport = camera.viewport.toGlobal(width, height);
    const sx = rect.width / width;
    const sy = rect.height / height;
    const scale = this.style.scale;
    for (const [id, b] of this.bubbles) {
      b.age += deltaSeconds;
      if (b.age >= b.seconds) {
        this.silence(id);
        continue;
      }
      const at = b.anchor();
      if (!at) {
        b.element.style.display = "none";
        continue;
      }
      Vector3.ProjectToRef(at, Matrix.IdentityReadOnly, transform, viewport, this.projected);
      const p = this.projected;
      const x = rect.left + p.x * sx;
      const y = rect.top + p.y * sy;
      const off =
        p.z < 0 ||
        p.z > 1 ||
        x < rect.left ||
        x > rect.right ||
        y < rect.top + this.style.insetTop + b.height * scale ||
        y > rect.bottom - this.style.insetBottom;
      b.element.style.display = off ? "none" : "block";
      if (off) continue;
      // A quick rise in, a fade out at the end
      const appear = Math.min(1, b.age / 0.15);
      const fade = b.fade > 0 ? Math.min(1, (b.seconds - b.age) / b.fade) : 1;
      // Kept on screen; the tail points from wherever the bubble ends up
      const w = b.width * scale;
      const left = Math.round(Math.max(rect.left + 2, Math.min(rect.right - w - 2, x - b.tailX * scale)));
      const top = Math.round(y - b.height * scale - (1 - appear) * 2 * scale);
      b.element.style.transform = `translate(${left}px, ${top}px)`;
      b.element.style.opacity = `${appear * fade}`;
    }
  }

  clear(): void {
    for (const id of [...this.bubbles.keys()]) this.silence(id);
  }

  dispose(): void {
    this.clear();
    this.layer.remove();
  }

  /** Draw the bubble at art resolution: outline, fill, tail, shadow and hard-pixel text. */
  private draw(canvas: HTMLCanvasElement, text: string): { width: number; height: number; tailX: number } {
    const s = this.style;
    const font = `${s.fontSize}px ${s.font}`;
    const measure = document.createElement("canvas").getContext("2d") as CanvasRenderingContext2D;
    measure.font = font;
    const lines = wrap(text, s.maxWidth, (t) => measure.measureText(t).width);
    const lineHeight = Math.round(s.fontSize * 1.15);
    const textWidth = Math.ceil(Math.max(...lines.map((l) => measure.measureText(l).width)));
    const boxW = textWidth + s.padding * 2 + 2;
    const boxH = lines.length * lineHeight + s.padding * 2 + 1;
    // Room for the drop shadow (1 px right and down) and the tail below
    const width = boxW + 1;
    const height = boxH + TAIL + 1;
    const detail = Math.max(1, Math.round(s.textDetail));
    canvas.width = width * detail;
    canvas.height = height * detail;
    const ctx = canvas.getContext("2d") as CanvasRenderingContext2D;
    ctx.imageSmoothingEnabled = false;
    ctx.scale(detail, detail);

    const box = (dx: number, dy: number, color: string) => {
      ctx.fillStyle = color;
      // Rounded by one pixel at each corner
      ctx.fillRect(dx + 1, dy, boxW - 2, boxH);
      ctx.fillRect(dx, dy + 1, boxW, boxH - 2);
      // The tail: a step triangle below, a third of the way in
      const tx = dx + Math.min(boxW - 6, Math.max(3, Math.round(boxW / 3)));
      for (let i = 0; i < TAIL; i++) ctx.fillRect(tx, dy + boxH - 1 + i, TAIL - i, 1);
    };
    box(1, 1, s.shadow);
    box(0, 0, s.edge);
    // The fill: the same shape one pixel in
    ctx.fillStyle = s.fill;
    ctx.fillRect(2, 1, boxW - 4, boxH - 2);
    ctx.fillRect(1, 2, boxW - 2, boxH - 4);
    const tx = Math.min(boxW - 6, Math.max(3, Math.round(boxW / 3)));
    for (let i = 0; i < TAIL - 1; i++) ctx.fillRect(tx + 1, boxH - 2 + i, TAIL - 2 - i, 1);

    // Text on its own layer, thresholded to hard pixels
    const ink = document.createElement("canvas");
    ink.width = width * detail;
    ink.height = height * detail;
    const ic = ink.getContext("2d") as CanvasRenderingContext2D;
    ic.font = `${s.fontSize * detail}px ${s.font}`;
    ic.fillStyle = "#000";
    ic.textBaseline = "alphabetic";
    lines.forEach((line, i) => {
      ic.fillText(
        line,
        (1 + s.padding) * detail,
        (1 + s.padding + Math.round(s.fontSize * 0.85) + i * lineHeight) * detail,
      );
    });
    const pixels = ic.getImageData(0, 0, ink.width, ink.height);
    const [r, g, b] = cssRgb(s.ink);
    const d = pixels.data;
    for (let i = 0; i < d.length; i += 4) {
      const on = d[i + 3] >= 100;
      d[i] = r;
      d[i + 1] = g;
      d[i + 2] = b;
      d[i + 3] = on ? 255 : 0;
    }
    ic.putImageData(pixels, 0, 0);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(ink, 0, 0);
    return { width, height, tailX: tx + 1 };
  }
}

/** Greedy word wrap to `maxWidth`. */
function wrap(text: string, maxWidth: number, width: (t: string) => number): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let line = "";
  for (const word of words) {
    const next = line ? `${line} ${word}` : word;
    if (line && width(next) > maxWidth) {
      lines.push(line);
      line = word;
    } else {
      line = next;
    }
  }
  if (line) lines.push(line);
  return lines.length > 0 ? lines : [""];
}

/** A CSS colour as RGB bytes. */
function cssRgb(color: string): [number, number, number] {
  const c = document.createElement("canvas").getContext("2d") as CanvasRenderingContext2D;
  c.fillStyle = color;
  c.fillRect(0, 0, 1, 1);
  const d = c.getImageData(0, 0, 1, 1).data;
  return [d[0], d[1], d[2]];
}
