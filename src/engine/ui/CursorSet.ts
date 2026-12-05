/**
 * Mouse cursors drawn in code, in a game's own palette.
 *
 * Each cursor is a small vector drawing on a 32 by 32 grid: an outline in
 * ink, a fill with a soft top-to-bottom shade, and a drop shadow under it.
 * `CursorSet` paints every one at 1x and 2x into PNG data URLs and gives
 * CSS `cursor` values for them (an `image-set` where the browser takes one,
 * so a high-density screen gets the sharp copy). Nothing changes until
 * `install()` is called: it sets `--ui-cursor-*` variables on the root,
 * which SHAG's own UI already reads (`--ui-cursor`, `--ui-cursor-hover`,
 * `--ui-cursor-disabled`), so the engine's buttons and panels follow too.
 * `uninstall()` takes them away again and the browser's cursors come back.
 *
 * For a canvas whose cursor depends on what is under it (the ground, an
 * enemy, a door), `show(element, name)` sets the element's cursor only when
 * it changes, so it can be called every frame.
 */

/** Colours as CSS strings (#rrggbb or rgba()). */
export interface CursorPalette {
  /** Outline. */
  ink: string;
  /** Main fill: light, top highlight and bottom shade. */
  fill: string;
  fillHi: string;
  fillLo: string;
  /** Drop shadow. */
  shadow: string;
  /** Attack and refusal marks. */
  danger: string;
  dangerHi: string;
  /** Walking and information. */
  info: string;
  infoHi: string;
  /** Friendly marks (talk, start). */
  friend: string;
  friendHi: string;
}

export type CursorName =
  | "default"
  | "hover"
  | "walk"
  | "attack"
  | "noaim"
  | "enter"
  | "start"
  | "read"
  | "talk"
  | "turn"
  | "text"
  | "busy"
  | "help"
  | "disabled";

interface CursorSpec {
  /** Draws on a 32-unit grid; the shadow is added by the set. */
  draw: (ctx: CanvasRenderingContext2D, p: CursorPalette) => void;
  hotspot: [number, number];
  /** The browser's own cursor when the image cannot be used. */
  fallback: string;
}

/** The CSS variable each cursor goes into; SHAG reads the first three. */
export const CURSOR_VARIABLES: Record<CursorName, string> = {
  default: "--ui-cursor",
  hover: "--ui-cursor-hover",
  disabled: "--ui-cursor-disabled",
  walk: "--ui-cursor-walk",
  attack: "--ui-cursor-attack",
  noaim: "--ui-cursor-noaim",
  enter: "--ui-cursor-enter",
  start: "--ui-cursor-start",
  read: "--ui-cursor-read",
  talk: "--ui-cursor-talk",
  turn: "--ui-cursor-turn",
  text: "--ui-cursor-text",
  busy: "--ui-cursor-busy",
  help: "--ui-cursor-help",
};

const GRID = 32;
/** Outline width in grid units. */
const LINE = 1.7;

type Point = [number, number];

// Drawing helpers

function lerp(a: Point, b: Point, t: number): Point {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
}

function toward(a: Point, b: Point, d: number): Point {
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
  return lerp(a, b, d / len);
}

/**
 * The arrowhead: a triangle with no tail, its tip at `tip`, its bottom edge
 * bowed out into a smooth curve and its two lower corners rounded.
 */
function arrowPath(ctx: CanvasRenderingContext2D, tip: Point, left: Point, right: Point, bow: number, round: number) {
  const mid = lerp(left, right, 0.5);
  // The bow pushes the middle of the bottom edge away from the tip
  const away = toward(mid, [2 * mid[0] - tip[0], 2 * mid[1] - tip[1]], bow);
  const tipR = 0.9;
  ctx.beginPath();
  const t1 = toward(tip, left, tipR);
  ctx.moveTo(t1[0], t1[1]);
  const l1 = toward(left, tip, round);
  ctx.lineTo(l1[0], l1[1]);
  const l2 = toward(left, away, round);
  ctx.quadraticCurveTo(left[0], left[1], l2[0], l2[1]);
  const r2 = toward(right, away, round);
  ctx.quadraticCurveTo(away[0] + (away[0] - mid[0]) * 0.6, away[1] + (away[1] - mid[1]) * 0.6, r2[0], r2[1]);
  const r1 = toward(right, tip, round);
  ctx.quadraticCurveTo(right[0], right[1], r1[0], r1[1]);
  const t2 = toward(tip, right, tipR);
  ctx.lineTo(t2[0], t2[1]);
  ctx.quadraticCurveTo(tip[0], tip[1], t1[0], t1[1]);
  ctx.closePath();
}

const TIP: Point = [3, 2];
const LEFT: Point = [5.2, 23.5];
const RIGHT: Point = [19.5, 15.8];

function shade(ctx: CanvasRenderingContext2D, top: number, bottom: number, hi: string, mid: string, lo: string) {
  const g = ctx.createLinearGradient(0, top, 0, bottom);
  g.addColorStop(0, hi);
  g.addColorStop(0.45, mid);
  g.addColorStop(1, lo);
  return g;
}

function inkFill(ctx: CanvasRenderingContext2D, ink: string, fill: string | CanvasGradient, width = LINE) {
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.lineWidth = width;
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  ctx.strokeStyle = ink;
  ctx.stroke();
}

function arrow(ctx: CanvasRenderingContext2D, p: CursorPalette, hi: string, mid: string, lo: string) {
  arrowPath(ctx, TIP, LEFT, RIGHT, 2.2, 3.2);
  inkFill(ctx, p.ink, shade(ctx, 2, 24, hi, mid, lo));
  // A thin glint down the left edge
  ctx.beginPath();
  const a = toward(TIP, LEFT, 3.2);
  const b = toward(LEFT, TIP, 6);
  ctx.moveTo(a[0] + 1.5, a[1] + 0.6);
  ctx.lineTo(b[0] + 1.6, b[1] - 0.4);
  ctx.lineWidth = 1;
  ctx.strokeStyle = "rgba(255,255,255,0.45)";
  ctx.stroke();
}

function circle(ctx: CanvasRenderingContext2D, x: number, y: number, r: number) {
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
}

/** A small round badge at the arrow's lower right, for help and refusal. */
function badge(ctx: CanvasRenderingContext2D, p: CursorPalette, fill: string) {
  circle(ctx, 22.5, 23.5, 6);
  inkFill(ctx, p.ink, fill);
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
}

// The cursors

const SPECS: Record<CursorName, CursorSpec> = {
  default: {
    hotspot: [3, 2],
    fallback: "default",
    draw: (ctx, p) => arrow(ctx, p, p.fillHi, p.fill, p.fillLo),
  },
  hover: {
    hotspot: [3, 2],
    fallback: "pointer",
    draw: (ctx, p) => {
      // The same arrow, lit up, with a spark at the tip
      arrow(ctx, p, "#ffffff", p.fillHi, p.fill);
      ctx.lineCap = "round";
      for (const [dx, dy, len] of [
        [1, 0, 4],
        [0.72, -0.72, 3.2],
        [0, -1, 2.4],
      ] as const) {
        const sx = 11 + dx * 2;
        const sy = 6 + dy * 2;
        ctx.beginPath();
        ctx.moveTo(sx, sy);
        ctx.lineTo(sx + dx * len, sy + dy * len);
        ctx.lineWidth = 3.4;
        ctx.strokeStyle = p.ink;
        ctx.stroke();
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = p.fillHi;
        ctx.stroke();
      }
    },
  },
  walk: {
    hotspot: [16, 22],
    fallback: "pointer",
    draw: (ctx, p) => {
      // A ring on the ground, seen at the game's angle, and a chevron over it
      ctx.beginPath();
      ctx.ellipse(16, 22, 10, 5, 0, 0, Math.PI * 2);
      ctx.lineWidth = 5;
      ctx.strokeStyle = p.ink;
      ctx.stroke();
      ctx.lineWidth = 2.4;
      ctx.strokeStyle = p.infoHi;
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(10, 6);
      ctx.lineTo(22, 6);
      ctx.quadraticCurveTo(23.5, 6, 22.6, 7.4);
      ctx.lineTo(17.2, 16);
      ctx.quadraticCurveTo(16, 17.6, 14.8, 16);
      ctx.lineTo(9.4, 7.4);
      ctx.quadraticCurveTo(8.5, 6, 10, 6);
      ctx.closePath();
      inkFill(ctx, p.ink, shade(ctx, 6, 17, p.fillHi, p.fill, p.fillLo));
    },
  },
  attack: {
    hotspot: [16, 16],
    fallback: "crosshair",
    draw: (ctx, p) => reticle(ctx, p, p.dangerHi, p.danger),
  },
  noaim: {
    hotspot: [16, 16],
    fallback: "not-allowed",
    draw: (ctx, p) => {
      reticle(ctx, p, p.fillLo, p.fillLo);
      ctx.beginPath();
      ctx.moveTo(9, 23);
      ctx.lineTo(23, 9);
      ctx.lineCap = "round";
      ctx.lineWidth = 5;
      ctx.strokeStyle = p.ink;
      ctx.stroke();
      ctx.lineWidth = 2.4;
      ctx.strokeStyle = p.danger;
      ctx.stroke();
    },
  },
  enter: {
    hotspot: [16, 16],
    fallback: "pointer",
    draw: (ctx, p) => {
      // An arched doorway with a step and a dark way in
      ctx.beginPath();
      ctx.moveTo(7, 27);
      ctx.lineTo(7, 12);
      ctx.arc(16, 12, 9, Math.PI, 0);
      ctx.lineTo(25, 27);
      ctx.closePath();
      inkFill(ctx, p.ink, shade(ctx, 3, 27, p.fillHi, p.fill, p.fillLo));
      ctx.beginPath();
      ctx.moveTo(11, 27);
      ctx.lineTo(11, 13);
      ctx.arc(16, 13, 5, Math.PI, 0);
      ctx.lineTo(21, 27);
      ctx.closePath();
      ctx.fillStyle = p.ink;
      ctx.fill();
      // A warm light inside
      ctx.beginPath();
      ctx.moveTo(16, 15.5);
      ctx.lineTo(16, 23);
      ctx.moveTo(12.8, 20);
      ctx.lineTo(16, 23.4);
      ctx.lineTo(19.2, 20);
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.lineWidth = 2;
      ctx.strokeStyle = p.fillHi;
      ctx.stroke();
      roundRect(ctx, 4.5, 26, 23, 3.4, 1.2);
      inkFill(ctx, p.ink, p.fillLo, 1.4);
    },
  },
  start: {
    hotspot: [8, 28],
    fallback: "pointer",
    draw: (ctx, p) => {
      // A pennant on a pole: a mission starts here
      roundRect(ctx, 6.6, 3, 3, 26, 1.5);
      inkFill(ctx, p.ink, p.fillLo, 1.4);
      ctx.beginPath();
      ctx.moveTo(9.6, 4.5);
      ctx.quadraticCurveTo(17, 2.5, 26, 7.5);
      ctx.quadraticCurveTo(20, 11, 26, 15.5);
      ctx.quadraticCurveTo(17, 13, 9.6, 16);
      ctx.closePath();
      inkFill(ctx, p.ink, shade(ctx, 3, 16, p.friendHi, p.friend, p.friend));
    },
  },
  read: {
    hotspot: [16, 16],
    fallback: "pointer",
    draw: (ctx, p) => {
      // A paper with a turned corner and lines of type
      ctx.beginPath();
      ctx.moveTo(8, 4);
      ctx.lineTo(19.5, 4);
      ctx.lineTo(25, 9.5);
      ctx.lineTo(25, 27);
      ctx.quadraticCurveTo(25, 28, 24, 28);
      ctx.lineTo(8, 28);
      ctx.quadraticCurveTo(7, 28, 7, 27);
      ctx.lineTo(7, 5);
      ctx.quadraticCurveTo(7, 4, 8, 4);
      ctx.closePath();
      inkFill(ctx, p.ink, shade(ctx, 4, 28, "#ffffff", p.fillHi, p.fill));
      ctx.beginPath();
      ctx.moveTo(19.5, 4);
      ctx.lineTo(19.5, 9.5);
      ctx.lineTo(25, 9.5);
      ctx.lineJoin = "round";
      ctx.lineWidth = 1.4;
      ctx.strokeStyle = p.ink;
      ctx.stroke();
      ctx.lineCap = "round";
      ctx.lineWidth = 1.6;
      ctx.strokeStyle = p.fillLo;
      for (const [y, w] of [
        [13, 12],
        [17, 14],
        [21, 10],
        [25, 13],
      ] as const) {
        ctx.beginPath();
        ctx.moveTo(10.5, y);
        ctx.lineTo(10.5 + w, y);
        ctx.stroke();
      }
    },
  },
  talk: {
    hotspot: [16, 16],
    fallback: "pointer",
    draw: (ctx, p) => {
      // A speech bubble with three dots
      ctx.beginPath();
      ctx.ellipse(16, 13.5, 12, 9, 0, 0.72 * Math.PI, 0.55 * Math.PI + 2 * Math.PI);
      ctx.quadraticCurveTo(14, 25, 8, 28.2);
      ctx.quadraticCurveTo(10.5, 25, 9.5, 20.6);
      ctx.closePath();
      inkFill(ctx, p.ink, shade(ctx, 4, 23, "#ffffff", p.fillHi, p.fill));
      ctx.fillStyle = p.ink;
      for (const x of [10.5, 16, 21.5]) {
        circle(ctx, x, 13.5, 1.9);
        ctx.fill();
      }
    },
  },
  turn: {
    hotspot: [16, 16],
    fallback: "grabbing",
    draw: (ctx, p) => {
      // A bowed two-way arrow: the view swings round
      const cx = 16;
      const cy = 11;
      const rx = 11;
      const ry = 7;
      const from = 0.2 * Math.PI;
      const to = 0.8 * Math.PI;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.ellipse(cx, cy, rx, ry, 0, from, to);
      ctx.lineWidth = 6.4;
      ctx.strokeStyle = p.ink;
      ctx.stroke();
      ctx.lineWidth = 3;
      ctx.strokeStyle = p.fill;
      ctx.stroke();
      // An arrowhead at each end, along the curve and pointing out of it
      for (const [a, sign] of [
        [from, -1],
        [to, 1],
      ] as const) {
        const end: Point = [cx + rx * Math.cos(a), cy + ry * Math.sin(a)];
        let dx = sign * -rx * Math.sin(a);
        let dy = sign * ry * Math.cos(a);
        const len = Math.hypot(dx, dy);
        dx /= len;
        dy /= len;
        ctx.beginPath();
        ctx.moveTo(end[0] + dx * 5.5, end[1] + dy * 5.5);
        ctx.lineTo(end[0] - dy * 4.6 - dx * 1.5, end[1] + dx * 4.6 - dy * 1.5);
        ctx.lineTo(end[0] + dy * 4.6 - dx * 1.5, end[1] - dx * 4.6 - dy * 1.5);
        ctx.closePath();
        inkFill(ctx, p.ink, p.fillHi, 1.5);
      }
      circle(ctx, cx, 24, 2.6);
      inkFill(ctx, p.ink, p.infoHi, 1.4);
    },
  },
  text: {
    hotspot: [16, 16],
    fallback: "text",
    draw: (ctx, p) => {
      // An I-beam with serifs, in fill with an ink edge so it shows on paper and on walnut
      const beam = () => {
        ctx.beginPath();
        ctx.moveTo(11, 5);
        ctx.quadraticCurveTo(16, 5, 16, 9);
        ctx.lineTo(16, 23);
        ctx.quadraticCurveTo(16, 27, 11, 27);
        ctx.moveTo(21, 5);
        ctx.quadraticCurveTo(16, 5, 16, 9);
        ctx.moveTo(21, 27);
        ctx.quadraticCurveTo(16, 27, 16, 23);
        ctx.moveTo(13, 16);
        ctx.lineTo(19, 16);
      };
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      beam();
      ctx.lineWidth = 5;
      ctx.strokeStyle = p.ink;
      ctx.stroke();
      beam();
      ctx.lineWidth = 2;
      ctx.strokeStyle = p.fillHi;
      ctx.stroke();
    },
  },
  busy: {
    hotspot: [16, 16],
    fallback: "wait",
    draw: (ctx, p) => {
      // An hourglass in a walnut frame, the sand run half through
      ctx.beginPath();
      ctx.moveTo(10, 7);
      ctx.lineTo(22, 7);
      ctx.quadraticCurveTo(22, 13, 17.4, 16);
      ctx.quadraticCurveTo(22, 19, 22, 25);
      ctx.lineTo(10, 25);
      ctx.quadraticCurveTo(10, 19, 14.6, 16);
      ctx.quadraticCurveTo(10, 13, 10, 7);
      ctx.closePath();
      inkFill(ctx, p.ink, "rgba(255,255,255,0.85)", 1.5);
      ctx.beginPath();
      ctx.moveTo(12.6, 11);
      ctx.lineTo(19.4, 11);
      ctx.quadraticCurveTo(18.4, 13.6, 16, 15.4);
      ctx.quadraticCurveTo(13.6, 13.6, 12.6, 11);
      ctx.moveTo(16, 16);
      ctx.lineTo(16.6, 20);
      ctx.lineTo(20.4, 24.2);
      ctx.lineTo(11.6, 24.2);
      ctx.lineTo(15.4, 20);
      ctx.closePath();
      ctx.fillStyle = p.fill;
      ctx.fill();
      for (const y of [4.5, 25.2]) {
        roundRect(ctx, 7.5, y, 17, 3.2, 1.4);
        inkFill(ctx, p.ink, p.fillLo, 1.4);
      }
    },
  },
  help: {
    hotspot: [3, 2],
    fallback: "help",
    draw: (ctx, p) => {
      arrow(ctx, p, p.fillHi, p.fill, p.fillLo);
      badge(ctx, p, p.info);
      ctx.beginPath();
      ctx.moveTo(20.3, 21.9);
      ctx.quadraticCurveTo(20.3, 19.6, 22.5, 19.6);
      ctx.quadraticCurveTo(24.7, 19.6, 24.7, 21.6);
      ctx.quadraticCurveTo(24.7, 23, 22.5, 23.8);
      ctx.lineTo(22.5, 24.6);
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.lineWidth = 1.7;
      ctx.strokeStyle = p.fillHi;
      ctx.stroke();
      circle(ctx, 22.5, 27, 0.95);
      ctx.fillStyle = p.fillHi;
      ctx.fill();
    },
  },
  disabled: {
    hotspot: [3, 2],
    fallback: "not-allowed",
    draw: (ctx, p) => {
      ctx.globalAlpha = 0.75;
      arrow(ctx, p, p.fill, p.fillLo, p.fillLo);
      ctx.globalAlpha = 1;
      badge(ctx, p, p.danger);
      ctx.beginPath();
      ctx.moveTo(19.6, 26.4);
      ctx.lineTo(25.4, 20.6);
      ctx.lineCap = "round";
      ctx.lineWidth = 2;
      ctx.strokeStyle = p.fillHi;
      ctx.stroke();
    },
  },
};

/** A ring with four notches pointing in and a dot at the middle. */
function reticle(ctx: CanvasRenderingContext2D, p: CursorPalette, hi: string, mid: string) {
  circle(ctx, 16, 16, 9.5);
  ctx.lineWidth = 6;
  ctx.strokeStyle = p.ink;
  ctx.stroke();
  ctx.lineWidth = 2.6;
  ctx.strokeStyle = mid;
  ctx.stroke();
  for (let i = 0; i < 4; i++) {
    const a = (i * Math.PI) / 2;
    const c = Math.cos(a);
    const s = Math.sin(a);
    // A wedge from outside the ring pointing at the middle
    const at = (r: number, side: number): Point => [16 + c * r - s * side, 16 + s * r + c * side];
    const tip = at(8.2, 0);
    const b1 = at(14.6, -2.6);
    const b2 = at(14.6, 2.6);
    ctx.beginPath();
    ctx.moveTo(tip[0], tip[1]);
    ctx.lineTo(b1[0], b1[1]);
    ctx.lineTo(b2[0], b2[1]);
    ctx.closePath();
    inkFill(ctx, p.ink, hi, 1.4);
  }
  circle(ctx, 16, 16, 2.2);
  inkFill(ctx, p.ink, hi, 1.4);
}

export const CURSOR_NAMES = Object.keys(SPECS) as CursorName[];

export interface CursorSetOptions {
  /** Size on screen in CSS pixels (default 32). */
  size?: number;
  /** Shadow offset and blur in grid units (default 1.4, 2.2, 1.6). */
  shadow?: { x: number; y: number; blur: number };
}

export class CursorSet {
  private readonly size: number;
  private readonly shadow: { x: number; y: number; blur: number };
  private readonly values = new Map<CursorName, string>();
  private installedOn: HTMLElement | null = null;
  private readonly shown = new WeakMap<HTMLElement, string>();

  constructor(
    private readonly palette: CursorPalette,
    options: CursorSetOptions = {},
  ) {
    this.size = options.size ?? GRID;
    this.shadow = options.shadow ?? { x: 1.4, y: 2.2, blur: 1.6 };
  }

  /** One cursor painted at `scale` device pixels per CSS pixel. */
  render(name: CursorName, scale = 1): HTMLCanvasElement {
    const spec = SPECS[name];
    const px = Math.round(this.size * scale);
    const canvas = document.createElement("canvas");
    canvas.width = px;
    canvas.height = px;
    const ctx = canvas.getContext("2d");
    if (!ctx) return canvas;
    const k = px / GRID;
    // Drawn once into a layer, then laid over its own blurred shadow
    const layer = document.createElement("canvas");
    layer.width = px;
    layer.height = px;
    const lctx = layer.getContext("2d");
    if (!lctx) return canvas;
    lctx.setTransform(k, 0, 0, k, 0, 0);
    spec.draw(lctx, this.palette);
    ctx.save();
    ctx.shadowColor = this.palette.shadow;
    ctx.shadowOffsetX = this.shadow.x * k;
    ctx.shadowOffsetY = this.shadow.y * k;
    ctx.shadowBlur = this.shadow.blur * k;
    ctx.drawImage(layer, 0, 0);
    ctx.restore();
    return canvas;
  }

  /** The CSS `cursor` value for a cursor, with the browser's own as the fallback. */
  css(name: CursorName): string {
    const cached = this.values.get(name);
    if (cached) return cached;
    const spec = SPECS[name];
    const k = this.size / GRID;
    const x = Math.round(spec.hotspot[0] * k);
    const y = Math.round(spec.hotspot[1] * k);
    const one = this.render(name, 1).toDataURL("image/png");
    const two = this.render(name, 2).toDataURL("image/png");
    const sharp = `image-set(url("${one}") 1x, url("${two}") 2x) ${x} ${y}, ${spec.fallback}`;
    const plain = `url("${one}") ${x} ${y}, ${spec.fallback}`;
    const value = typeof CSS !== "undefined" && CSS.supports("cursor", sharp) ? sharp : plain;
    this.values.set(name, value);
    return value;
  }

  /** Put every cursor in its `--ui-cursor-*` variable on `root` (the document's by default). */
  install(root: HTMLElement = document.documentElement): void {
    if (this.installedOn) this.uninstall();
    for (const name of CURSOR_NAMES) root.style.setProperty(CURSOR_VARIABLES[name], this.css(name));
    this.installedOn = root;
  }

  uninstall(): void {
    const root = this.installedOn;
    if (!root) return;
    for (const name of CURSOR_NAMES) root.style.removeProperty(CURSOR_VARIABLES[name]);
    this.installedOn = null;
  }

  get installed(): boolean {
    return this.installedOn !== null;
  }

  /**
   * Set an element's cursor to one of the set's (through its variable, so it
   * falls back to the browser's when the set is not installed). Cheap to call
   * every frame: it only writes when the cursor changes.
   */
  show(element: HTMLElement, name: CursorName): void {
    if (this.shown.get(element) === name) return;
    this.shown.set(element, name);
    element.style.cursor = `var(${CURSOR_VARIABLES[name]}, ${SPECS[name].fallback})`;
  }
}
