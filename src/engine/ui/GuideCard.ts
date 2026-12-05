/**
 * Guide cards: a bobbing pixel hand that points at the thing to use, joined
 * by a dotted line to a big pixel card that says what to do (a key cap or a
 * mouse button, and a short line). One card at a time; it fades in, holds,
 * and fades out. Used for tutorials and live help.
 *
 * Generic: the game says what a card reads (`Guide`) and, each frame, where
 * its pointer goes (`GuideTarget`: a screen point, an element, or a
 * direction off screen). Nothing here knows a mission or a map. Colours and
 * sizes are CSS variables (`--guide-*`) with neutral grey defaults, so a game
 * restyles it without touching this file. Nothing shows until a game makes a
 * `GuideLayer` and calls `show`.
 */

/** The mouse button a card shows instead of (or beside) key caps. */
export type GuideMouse = "left" | "right";

export interface Guide {
  /** Stable id: showing the same id again only refreshes the hold. */
  id: string;
  /** The line, short (the card is big). */
  text: string;
  /** A quieter second line (where, how far). */
  sub?: string;
  /** Key caps, in order ("Q", "E", "Shift"). */
  keys?: string[];
  mouse?: GuideMouse;
  /** The line on a touch screen (keys and the mouse are not drawn there). */
  touchText?: string;
  /** No pointer for this card, even with a target (a card about the whole screen). */
  noPointer?: boolean;
}

/** Where the pointer goes this frame (CSS pixels of the viewport). */
export type GuideTarget =
  | { kind: "point"; x: number; y: number }
  | { kind: "element"; element: Element }
  /** Off screen that way: a unit direction on the screen (y down). */
  | { kind: "edge"; dx: number; dy: number };

export interface GuideLayerOptions {
  /** Space kept free at the bottom of the screen (an action bar), CSS pixels. */
  bottom?: number;
  /** Touch screen: tap icons and `touchText`. Default: `(pointer: coarse)`. */
  touch?: boolean;
  /** Seconds a fade takes. */
  fade?: number;
}

/** A hand pointing up, 16 by 16: X ink, o fill, O shade. Drawn flipped to point down. */
const HAND = [
  "......XX........",
  ".....XooX.......",
  ".....XooX.......",
  ".....XooX.......",
  ".....XooXXX.....",
  ".....XooXooXXX..",
  "..XX.XooXooXooX.",
  ".XooXXooXooXooXX",
  ".XoooXoooooooXoX",
  "..XooXooooooooOX",
  "..XoooooooooooOX",
  "...XooooooooooX.",
  "....XoooooooooX.",
  "....XooooooooX..",
  ".....XooooooX...",
  ".....XXXXXXXX...",
];

/** An arrow pointing right, 16 by 16, for a target off screen. */
const ARROW = [
  "................",
  "........XX......",
  "........XoX.....",
  "........XooX....",
  "........XoooX...",
  "XXXXXXXXXooooX..",
  "XoooooooooooooX.",
  "XoooooooooooooOX",
  "XoooooooooooooOX",
  "XOOOOOOOOOoooOX.",
  "XXXXXXXXXoooOX..",
  "........XooOX...",
  "........XoOX....",
  "........XOX.....",
  "........XX......",
  "................",
];

/** A mouse, 12 by 16: L the lit button side, l the other. */
const MOUSE = [
  "..XXXXXXXX..",
  ".XLLLLXllllX",
  "XLLLLLXlllll",
  "XLLLLLXlllll",
  "XLLLLLXlllll",
  "XXXXXXXXXXXX",
  "XoooooooooOX",
  "XoooooooooOX",
  "XoooooooooOX",
  "XoooooooooOX",
  "XoooooooooOX",
  "XoooooooooOX",
  ".XoooooooOX.",
  ".XooooooOOX.",
  "..XOOOOOOX..",
  "...XXXXXX...",
];

const STYLE_ID = "ui-guide-style";

const CSS = `
.ui-guide { position: fixed; inset: 0; pointer-events: none; z-index: 60; }
.ui-guide[hidden] { display: none; }
.ui-guide__line { position: absolute; inset: 0; width: 100%; height: 100%; overflow: visible; }
.ui-guide__line line { stroke-linecap: square; shape-rendering: crispEdges; }
.ui-guide__card {
  position: absolute; left: 50%; transform: translateX(-50%);
  display: flex; align-items: center; gap: 16px;
  min-width: min(380px, 86vw); max-width: min(620px, 92vw);
  padding: 14px 20px 14px 16px; box-sizing: border-box;
  background: var(--guide-panel, #2b2b2b);
  color: var(--guide-text, #e8e8e8);
  border: 3px solid var(--guide-ink, #111111);
  box-shadow: inset 0 0 0 2px var(--guide-edge, #4a4a4a), inset 0 0 0 4px var(--guide-panel, #2b2b2b),
    inset 0 0 0 5px var(--guide-pin, rgba(232, 232, 232, 0.35)), 0 4px 0 var(--guide-ink, #111111);
  font-family: var(--guide-font, inherit);
  pointer-events: auto; cursor: var(--ui-cursor-hover, pointer);
  image-rendering: pixelated;
}
.ui-guide__icon { display: flex; align-items: center; gap: 6px; flex: none; }
.ui-guide__key {
  display: inline-flex; align-items: center; justify-content: center;
  min-width: 40px; height: 40px; padding: 0 8px; box-sizing: border-box;
  font: 700 22px/1 var(--guide-font, inherit);
  color: var(--guide-ink, #111111);
  background: var(--guide-key, #d0d0d0);
  border: 3px solid var(--guide-ink, #111111);
  box-shadow: inset -3px -4px 0 var(--guide-key-lo, #8a8a8a), inset 3px 3px 0 var(--guide-key-hi, #f2f2f2);
}
.ui-guide__or { font-size: 18px; color: var(--guide-dim, #9a9a9a); }
.ui-guide__words { display: flex; flex-direction: column; gap: 4px; }
.ui-guide__text { font-size: var(--guide-size, 26px); line-height: 1.15; }
.ui-guide__sub { font-size: calc(var(--guide-size, 26px) * 0.72); color: var(--guide-dim, #9a9a9a); }
.ui-guide__pointer { position: absolute; left: 0; top: 0; width: 48px; height: 48px; image-rendering: pixelated; }
.ui-guide__glyph { width: 36px; height: 48px; image-rendering: pixelated; flex: none; }
`;

type Phase = "off" | "in" | "hold" | "out";

export class GuideLayer {
  readonly root = document.createElement("div");
  /** Called when the player clicks or taps a card away. */
  onDismiss: ((id: string) => void) | null = null;
  private readonly card = document.createElement("div");
  private readonly pointer = document.createElement("canvas");
  private readonly svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  private readonly lineInk = document.createElementNS("http://www.w3.org/2000/svg", "line");
  private readonly linePaper = document.createElementNS("http://www.w3.org/2000/svg", "line");
  private guide: Guide | null = null;
  private phase: Phase = "off";
  private alpha = 0;
  private hold: number | null = null;
  private time = 0;
  private bottom: number;
  private drawnPointer = "";
  readonly touch: boolean;
  private readonly fadeSeconds: number;

  constructor(parent: HTMLElement, options: GuideLayerOptions = {}) {
    if (!document.getElementById(STYLE_ID)) {
      const style = document.createElement("style");
      style.id = STYLE_ID;
      style.textContent = CSS;
      document.head.append(style);
    }
    this.bottom = options.bottom ?? 120;
    this.touch = options.touch ?? (typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches);
    this.fadeSeconds = options.fade ?? 0.35;
    this.root.className = "ui-guide";
    this.root.hidden = true;
    this.svg.classList.add("ui-guide__line");
    this.lineInk.setAttribute("stroke-width", "6");
    this.lineInk.setAttribute("stroke-dasharray", "6 6");
    this.lineInk.setAttribute("stroke", "var(--guide-ink, #111111)");
    this.linePaper.setAttribute("stroke-width", "3");
    this.linePaper.setAttribute("stroke-dasharray", "6 6");
    this.linePaper.setAttribute("stroke", "var(--guide-text, #e8e8e8)");
    this.svg.append(this.lineInk, this.linePaper);
    this.card.className = "ui-guide__card";
    this.card.setAttribute("role", "status");
    const dismiss = (event: Event) => {
      event.stopPropagation();
      event.preventDefault();
      const id = this.guide?.id;
      this.hide();
      if (id) this.onDismiss?.(id);
    };
    this.card.addEventListener("pointerdown", (event) => event.stopPropagation());
    this.card.addEventListener("pointerup", dismiss);
    this.pointer.className = "ui-guide__pointer";
    this.pointer.width = 16;
    this.pointer.height = 16;
    this.root.append(this.svg, this.pointer, this.card);
    parent.append(this.root);
  }

  /** The card shown or fading in, or null. */
  get shownId(): string | null {
    return this.phase === "in" || this.phase === "hold" ? (this.guide?.id ?? null) : null;
  }

  get visible(): boolean {
    return this.phase !== "off";
  }

  /** Space to keep free at the bottom (an action bar's height). */
  setBottom(px: number): void {
    this.bottom = px;
  }

  /**
   * Show a card, holding it `hold` seconds before it fades (null: until `hide`).
   * The same id again refreshes the hold and the words.
   */
  show(guide: Guide, hold: number | null = 8): void {
    const same = this.guide?.id === guide.id && (this.phase === "in" || this.phase === "hold");
    this.guide = guide;
    this.hold = hold;
    if (!same) {
      this.phase = "in";
      this.time = 0;
    }
    this.drawCard();
    this.root.hidden = false;
  }

  /** Fade the card out. */
  hide(): void {
    if (this.phase === "off" || this.phase === "out") return;
    this.phase = "out";
  }

  /** Put it away at once (no fade). */
  clear(): void {
    this.phase = "off";
    this.alpha = 0;
    this.guide = null;
    this.root.hidden = true;
  }

  /** Each frame: fade, bob, and put the pointer on the target. */
  update(dt: number, target: GuideTarget | null): void {
    if (this.phase === "off") return;
    this.time += dt;
    const step = dt / Math.max(0.01, this.fadeSeconds);
    if (this.phase === "in") {
      this.alpha = Math.min(1, this.alpha + step);
      if (this.alpha >= 1) this.phase = "hold";
    } else if (this.phase === "hold") {
      if (this.hold !== null) {
        this.hold -= dt;
        if (this.hold <= 0) this.phase = "out";
      }
    } else if (this.phase === "out") {
      this.alpha = Math.max(0, this.alpha - step);
      if (this.alpha <= 0) {
        this.clear();
        return;
      }
    }
    this.root.style.opacity = String(this.alpha);
    // The card slides up a little as it comes in
    const rise = Math.round((1 - this.alpha) * 18);
    this.card.style.bottom = `${this.bottom + 16 - rise}px`;
    this.place(this.guide?.noPointer ? null : target);
  }

  private place(target: GuideTarget | null): void {
    const w = window.innerWidth;
    const h = window.innerHeight;
    if (!target) {
      this.pointer.style.display = "none";
      this.svg.style.display = "none";
      return;
    }
    let x: number;
    let y: number;
    let shape: "down" | "up" | "edge" = "down";
    let angle = 0;
    if (target.kind === "element") {
      const r = target.element.getBoundingClientRect();
      if (!r.width && !r.height) {
        this.place(null);
        return;
      }
      x = r.left + r.width / 2;
      // Point down at its top, or up at its bottom when it sits high on the screen
      if (r.top > 90) y = r.top - 4;
      else {
        y = r.bottom + 4;
        shape = "up";
      }
    } else if (target.kind === "point") {
      x = target.x;
      y = target.y;
      if (y < 90) shape = "up";
    } else {
      // Off screen: an arrow on the edge, that way from the middle
      const len = Math.hypot(target.dx, target.dy) || 1;
      const dx = target.dx / len;
      const dy = target.dy / len;
      const margin = 46;
      const sx = dx ? (w / 2 - margin) / Math.abs(dx) : Infinity;
      const sy = dy ? (h / 2 - margin) / Math.abs(dy) : Infinity;
      const s = Math.min(sx, sy);
      x = w / 2 + dx * s;
      y = h / 2 + dy * s;
      shape = "edge";
      // Snapped to eighths, so the pixel arrow stays clean
      angle = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * 45;
    }
    const bob = Math.round(Math.abs(Math.sin(this.time * 4.2)) * 8);
    const size = 48;
    let left: number;
    let top: number;
    if (shape === "down") {
      left = x - size * 0.42;
      top = y - size - bob;
    } else if (shape === "up") {
      left = x - size * 0.42;
      top = y + bob;
    } else {
      const ex = Math.cos((angle * Math.PI) / 180);
      const ey = Math.sin((angle * Math.PI) / 180);
      left = x - size / 2 - ex * bob;
      top = y - size / 2 - ey * bob;
    }
    left = Math.max(2, Math.min(w - size - 2, left));
    top = Math.max(2, Math.min(h - size - 2, top));
    this.drawPointer(shape);
    this.pointer.style.display = "block";
    this.pointer.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)${shape === "edge" ? ` rotate(${angle}deg)` : ""}`;
    // The line: from the card's nearest edge to the hand's wrist
    const card = this.card.getBoundingClientRect();
    const wristX = shape === "edge" ? left + size / 2 : left + size * 0.55;
    const wristY = shape === "down" ? top + 4 : shape === "up" ? top + size - 4 : top + size / 2;
    const fromX = Math.max(card.left + 12, Math.min(card.right - 12, wristX));
    const fromY = wristY < card.top ? card.top : wristY > card.bottom ? card.bottom : card.top;
    const hidden = Math.hypot(wristX - fromX, wristY - fromY) < 24 || (wristY >= card.top && wristY <= card.bottom);
    this.svg.style.display = hidden ? "none" : "block";
    for (const line of [this.lineInk, this.linePaper]) {
      line.setAttribute("x1", String(Math.round(fromX)));
      line.setAttribute("y1", String(Math.round(fromY)));
      line.setAttribute("x2", String(Math.round(wristX)));
      line.setAttribute("y2", String(Math.round(wristY)));
    }
  }

  private drawPointer(shape: "down" | "up" | "edge"): void {
    if (this.drawnPointer === shape) return;
    this.drawnPointer = shape;
    const ctx = this.pointer.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, 16, 16);
    const art = shape === "edge" ? ARROW : HAND;
    const flip = shape === "down";
    paint(ctx, art, flip, colors(this.root));
  }

  private drawCard(): void {
    const g = this.guide;
    if (!g) return;
    const icon = document.createElement("div");
    icon.className = "ui-guide__icon";
    if (this.touch) {
      if (g.keys?.length || g.mouse) icon.append(glyph(HAND, false, this.root));
    } else {
      if (g.mouse) icon.append(glyph(MOUSE, g.mouse === "right", this.root, true));
      for (const [i, key] of (g.keys ?? []).entries()) {
        if (i > 0 && g.keys && g.keys.length > 2) {
          const or = document.createElement("span");
          or.className = "ui-guide__or";
          or.textContent = " ";
          icon.append(or);
        }
        const cap = document.createElement("kbd");
        cap.className = "ui-guide__key";
        cap.textContent = key;
        icon.append(cap);
      }
    }
    const words = document.createElement("div");
    words.className = "ui-guide__words";
    const text = document.createElement("div");
    text.className = "ui-guide__text";
    text.textContent = this.touch && g.touchText ? g.touchText : g.text;
    words.append(text);
    if (g.sub) {
      const sub = document.createElement("div");
      sub.className = "ui-guide__sub";
      sub.textContent = g.sub;
      words.append(sub);
    }
    this.card.replaceChildren(...(icon.childElementCount ? [icon] : []), words);
  }

  dispose(): void {
    this.root.remove();
  }
}

interface Palette {
  ink: string;
  fill: string;
  shade: string;
  lit: string;
}

function colors(root: HTMLElement): Palette {
  const css = getComputedStyle(root);
  const read = (name: string, fallback: string) => css.getPropertyValue(name).trim() || fallback;
  return {
    ink: read("--guide-ink", "#111111"),
    fill: read("--guide-text", "#e8e8e8"),
    shade: read("--guide-dim", "#9a9a9a"),
    lit: read("--guide-lit", "#4f8f88"),
  };
}

function paint(ctx: CanvasRenderingContext2D, art: readonly string[], flip: boolean, p: Palette, mirror = false): void {
  const fill: Record<string, string> = { X: p.ink, o: p.fill, O: p.shade, L: p.lit, l: p.fill };
  for (let y = 0; y < art.length; y++) {
    const row = art[flip ? art.length - 1 - y : y];
    for (let x = 0; x < row.length; x++) {
      let c = row[mirror ? row.length - 1 - x : x];
      // A mirrored mouse lights the other button
      if (mirror && (c === "L" || c === "l")) c = c === "L" ? "l" : "L";
      const color = fill[c];
      if (!color) continue;
      ctx.fillStyle = color;
      ctx.fillRect(x, y, 1, 1);
    }
  }
}

/** A small pixel picture for the card's icon (the mouse, or a hand on touch screens). */
function glyph(art: readonly string[], mirror: boolean, root: HTMLElement, mouse = false): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.className = "ui-guide__glyph";
  canvas.width = art[0].length;
  canvas.height = art.length;
  const ctx = canvas.getContext("2d");
  if (ctx) paint(ctx, art, false, colors(root), mirror && mouse);
  return canvas;
}
