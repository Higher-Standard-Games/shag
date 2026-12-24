/**
 * A full-screen map screen over the game: a map sheet (one image, drawn
 * pixel-crisp), fog of war over it, names and markers drawn in code on top,
 * and the player's position. It does not pause anything: it is a DOM layer
 * the game keeps running under.
 *
 * - Two zoom levels: "full" fits the whole sheet in the window; "close" is
 *   `closeZoom` times that, centred on the player, and can be dragged.
 * - Fog: a coarse `FogOfWar` grid, drawn as tinted, see-through black with a
 *   dithered rim. Names and markers under fog are not drawn at all.
 * - A name or marker shows once the fog cell at its anchor is seen, or when
 *   the game marks it `known` (a place the player was told about).
 * - Esc or the close button closes it (Esc is taken before the game's own
 *   handlers see it); Z, + and - or the wheel change the zoom.
 *
 * Everything is in sheet pixels; the caller converts world positions. Nothing
 * here runs until an overlay is made and opened.
 */

import type { FogOfWar } from "./FogOfWar";

export type MapLabelStyle = "district" | "special" | "sealed" | "water" | "area" | "stamp";

export interface MapLabel {
  text: string;
  /** Anchor on the sheet, pixels. */
  x: number;
  y: number;
  style: MapLabelStyle;
  /** Shown even under fog (the player knows of it). */
  known?: boolean;
  /** Only at close zoom (small names: areas inside a district). */
  close?: boolean;
  /** A stamp's turn, degrees. */
  angle?: number;
}

/**
 * A mission's place on the map: a red grease-pencil ring and its text, the
 * area it covers outlined. The tracked one is drawn large, with a dashed
 * line from the player at close zoom; `search` draws a dashed circle round
 * the area instead of a spot (a lead, not a place).
 */
export interface MapMissionMark {
  x: number;
  y: number;
  text: string;
  tracked?: boolean;
  search?: boolean;
  /** The area, as rects in sheet pixels [x0, y0, x1, y1]. */
  rects?: [number, number, number, number][];
}

/** A row of the list down the right edge (the missions under way); picking one calls `onListPick`. */
export interface MapListItem {
  id: string;
  text: string;
  sub?: string;
  on?: boolean;
}

/**
 * How the screen looks: "dark" (the default: a dark frame, fog as tinted
 * black, light names) or "paper" (a printed map: a walnut frame, fog as
 * blank paper with pencil hatching, ink names, district names in boxes, a
 * cartouche and a compass rose at full zoom).
 */
export type MapTheme = "dark" | "paper";

/** `stop`: a stop for a ride (a taxi stand, a bus stop), a yellow T. */
export type MapMarkerIcon = "landmark" | "outpost" | "exit" | "stop";

export interface MapMarker {
  name: string;
  x: number;
  y: number;
  icon: MapMarkerIcon;
  known?: boolean;
}

export interface MapPlayer {
  x: number;
  y: number;
  /** Facing on the sheet, radians clockwise from north (up); none draws a dot. */
  heading?: number;
}

export interface MapOverlayOptions {
  /** The sheet: a URL or an image already loaded. */
  image: string | HTMLImageElement;
  fog: FogOfWar;
  /** Sheet pixels per fog cell. */
  cellSize: number;
  title: string;
  subtitle?: string;
  /** Close zoom as a multiple of the full view's scale (default 3). */
  closeZoom?: number;
  /** Where the overlay's element goes (default `document.body`). */
  parent?: HTMLElement;
  /** Font family for everything written (default the browser's monospace; a pixel font the page loads looks best). */
  font?: string;
  /** The look (default "dark"). */
  theme?: MapTheme;
  /** Lines for the paper theme's cartouche (the first is the big one). */
  cartouche?: string[];
  /** Colours, each defaulting to the theme's (see `MapOverlayColors`). */
  colors?: Partial<MapOverlayColors>;
  /**
   * Keep a mission's text on the screen: one that would run past the right edge
   * goes to the left of its ring (default false: always to the right of it).
   */
  fitMissionText?: boolean;
}

/**
 * Every colour the map screen draws with. Hex or any CSS colour, except the
 * "r, g, b" ones, which are mixed with an alpha. Each theme has its own
 * defaults (neutral greys for "dark", a plain grey-and-black print for
 * "paper"); a game sets its own look with `colors`.
 */
export interface MapOverlayColors {
  /** Behind the sheet. */
  panel: string;
  /** Borders, buttons and the list's rows. */
  frame: string;
  frameLight: string;
  /** The top bar's title and button glyphs. */
  text: string;
  /** The top bar's subtitle and hint. */
  muted: string;
  /** Outpost names (dark theme). */
  accent: string;
  /** Text and boxes on the sheet (paper theme), name outlines (dark theme). */
  ink: string;
  /** Pixel outline round marker icons and the player. */
  outline: string;
  /** The edge round names and mission text. */
  halo: string;
  /** Paper boxes: district names, the cartouche, the compass, a stamp's worn speckle. */
  light: string;
  /** Unseen cells, "r, g, b". */
  fog: string;
  /** Pencil hatching over the fog (paper theme), "r, g, b". */
  pencil: string;
  /** The page behind the screen, the top bar and the list's rows. */
  backdrop: string;
  bar: string;
  listRow: string;
  listText: string;
  /** Names by style. */
  district: string;
  water: string;
  sealed: string;
  special: string;
  stamp: string;
  /** Mission rings, areas and text. */
  mission: string;
  /** Marker icon fills. */
  landmark: string;
  outpost: string;
  exit: string;
  stop: string;
  /** The player's marker, blinking between the two, and its ring, "r, g, b". */
  player: string;
  playerBlink: string;
  pulse: string;
}

/** The dark theme's defaults: neutral greys, white names. */
const DARK: MapOverlayColors = {
  panel: "#16181c",
  frame: "#3c3f45",
  frameLight: "#6a6e76",
  text: "#eeeeee",
  muted: "#a0a3a8",
  accent: "#e0c060",
  ink: "#101114",
  outline: "#101114",
  halo: "#101114",
  light: "#e6e6e6",
  fog: "10, 11, 14",
  pencil: "90, 90, 90",
  backdrop: "rgba(6, 8, 12, 0.72)",
  bar: "rgba(22, 24, 28, 0.8)",
  listRow: "rgba(22, 24, 28, 0.86)",
  listText: "#eeeeee",
  district: "#eeeeee",
  water: "#b8d4e0",
  sealed: "#b4b4b4",
  special: "#e0c060",
  stamp: "#c03030",
  mission: "#d03030",
  landmark: "#eeeeee",
  outpost: "#e0c060",
  exit: "#80c8c0",
  stop: "#f0c040",
  player: "#ff5a3c",
  playerBlink: "#ffd0a0",
  pulse: "224, 192, 96",
};

/** The paper theme's defaults: a plain grey print with black ink and red marks. */
const PAPER: MapOverlayColors = {
  panel: "#2a2a2a",
  frame: "#4a4a4a",
  frameLight: "#808080",
  text: "#e8e8e8",
  muted: "#a8a8a8",
  accent: "#d0d0d0",
  ink: "#222222",
  outline: "#101114",
  halo: "#f0f0ec",
  light: "#f0f0ec",
  fog: "228, 228, 222",
  pencil: "100, 100, 100",
  backdrop: "rgba(6, 8, 12, 0.72)",
  bar: "rgba(42, 42, 42, 0.94)",
  listRow: "rgba(240, 240, 236, 0.94)",
  listText: "#222222",
  district: "#222222",
  water: "#2e5070",
  sealed: "#222222",
  special: "#902020",
  stamp: "#b02a20",
  mission: "#c02820",
  landmark: "#f0f0f0",
  outpost: "#e0c060",
  exit: "#80c8c0",
  stop: "#f0c040",
  player: "#ff5a3c",
  playerBlink: "#ffd0a0",
  pulse: "224, 192, 96",
};

/** The font when none is given. */
const DEFAULT_FONT = "ui-monospace, monospace";

/** "r, g, b" as numbers. */
function rgb(value: string): [number, number, number] {
  const [r, g, b] = value.split(",").map((n) => Number(n.trim()));
  return [r || 0, g || 0, b || 0];
}

/**
 * Where a text of `width` starts beside a point at `x`: at `right` of it
 * where that fits, else as far to its left, else against the right edge (never past
 * the left one). A point off the screen keeps its text to the right.
 */
function fitBeside(x: number, right: number, width: number, screen: number, margin: number): number {
  if (x < 0 || x > screen || right + width <= screen - margin) return right;
  const left = x - (right - x) - width;
  return left >= margin ? left : Math.max(margin, screen - margin - width);
}

export class MapOverlay {
  readonly root: HTMLDivElement;
  labels: MapLabel[] = [];
  markers: MapMarker[] = [];
  player: MapPlayer | null = null;
  /** Missions on the map, drawn over the fog (a mission's place is always known). */
  missions: MapMissionMark[] = [];
  /** The list down the right edge; empty hides it. */
  list: MapListItem[] = [];
  onListPick: ((id: string) => void) | null = null;
  /** A second sheet laid over the first with this opacity (0 to 1): the city at night. */
  night: { image: HTMLImageElement; alpha: number } | null = null;
  /** Called after the overlay closes (by key, button or `close()`). */
  onClose: (() => void) | null = null;

  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly image: HTMLImageElement;
  private readonly fogCanvas: HTMLCanvasElement;
  private fogRevision = -1;
  /** Paper theme: blank paper with pencil hatching, the size of the sheet, cut to the fog. */
  private paperFog: HTMLCanvasElement | null = null;
  private paperFogRevision = -1;
  private readonly listBox: HTMLDivElement;
  private listKey = "";
  private readonly paper: boolean;
  private readonly c: MapOverlayColors;
  private readonly font: string;
  private readonly zoomButton: HTMLButtonElement;
  private zoom: "full" | "close" = "full";
  /** Centre of the close view, sheet pixels. */
  private centre = { x: 0, y: 0 };
  private drag: { x: number; y: number; cx: number; cy: number } | null = null;
  private frame = 0;
  private opened = false;
  private taken: { x0: number; y0: number; x1: number; y1: number }[] = [];
  private readonly onKey = (event: KeyboardEvent) => this.key(event);

  constructor(private readonly options: MapOverlayOptions) {
    this.paper = options.theme === "paper";
    this.c = { ...(this.paper ? PAPER : DARK), ...options.colors };
    this.font = options.font ?? DEFAULT_FONT;
    const T = this.c;
    const root = document.createElement("div");
    this.root = root;
    Object.assign(root.style, {
      position: "fixed",
      inset: "0",
      zIndex: "50",
      display: "none",
      background: T.backdrop,
      pointerEvents: "auto",
      userSelect: "none",
    } satisfies Partial<CSSStyleDeclaration>);
    root.setAttribute("role", "dialog");
    root.setAttribute("aria-label", options.title);

    const font = this.font;
    const bar = document.createElement("div");
    Object.assign(bar.style, {
      position: "absolute",
      left: "0",
      right: "0",
      top: "0",
      height: "44px",
      display: "flex",
      alignItems: "center",
      gap: "16px",
      padding: "0 16px",
      background: T.bar,
      borderBottom: `3px solid ${T.frame}`,
      color: T.text,
      font: `600 20px ${font}`,
      letterSpacing: "0.08em",
    } satisfies Partial<CSSStyleDeclaration>);
    const title = document.createElement("span");
    title.textContent = options.title;
    const subtitle = document.createElement("span");
    subtitle.textContent = options.subtitle ?? "";
    Object.assign(subtitle.style, { color: T.muted, font: `400 15px ${font}`, flex: "1" });
    const hint = document.createElement("span");
    hint.textContent = "Z: zoom · drag: pan · Esc: close";
    Object.assign(hint.style, { color: T.muted, font: `400 14px ${font}` });
    this.zoomButton = this.button("+", "Zoom", font, () => this.setZoom(this.zoom === "full" ? "close" : "full"));
    const close = this.button("×", "Close map", font, () => this.close());
    bar.append(title, subtitle, hint, this.zoomButton, close);

    this.canvas = document.createElement("canvas");
    Object.assign(this.canvas.style, {
      position: "absolute",
      left: "0",
      right: "0",
      top: "0",
      bottom: "0",
      width: "100%",
      height: "100%",
      cursor: "grab",
      imageRendering: "pixelated",
    } satisfies Partial<CSSStyleDeclaration>);
    const ctx = this.canvas.getContext("2d");
    if (!ctx) throw new Error("MapOverlay: no 2D canvas");
    this.ctx = ctx;
    this.listBox = document.createElement("div");
    Object.assign(this.listBox.style, {
      position: "absolute",
      top: "60px",
      right: "16px",
      display: "none",
      flexDirection: "column",
      gap: "6px",
      maxWidth: "300px",
      font: `400 17px ${font}`,
    } satisfies Partial<CSSStyleDeclaration>);
    root.append(this.canvas, bar, this.listBox);

    if (typeof options.image === "string") {
      this.image = new Image();
      this.image.src = options.image;
    } else {
      this.image = options.image;
    }
    this.fogCanvas = document.createElement("canvas");

    this.canvas.addEventListener("pointerdown", (e) => {
      if (this.zoom !== "close") return;
      this.drag = { x: e.clientX, y: e.clientY, cx: this.centre.x, cy: this.centre.y };
      this.canvas.setPointerCapture(e.pointerId);
      this.canvas.style.cursor = "grabbing";
    });
    this.canvas.addEventListener("pointermove", (e) => {
      if (!this.drag) return;
      const s = this.scale();
      const dpr = window.devicePixelRatio || 1;
      this.centre.x = this.drag.cx - ((e.clientX - this.drag.x) * dpr) / s.x;
      this.centre.y = this.drag.cy - ((e.clientY - this.drag.y) * dpr) / s.y;
    });
    const endDrag = () => {
      this.drag = null;
      this.canvas.style.cursor = "grab";
    };
    this.canvas.addEventListener("pointerup", endDrag);
    this.canvas.addEventListener("pointercancel", endDrag);
    this.canvas.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        this.setZoom(e.deltaY < 0 ? "close" : "full");
      },
      { passive: false },
    );
    (options.parent ?? document.body).append(root);
  }

  private button(text: string, label: string, font: string, onClick: () => void): HTMLButtonElement {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = text;
    b.setAttribute("aria-label", label);
    Object.assign(b.style, {
      width: "32px",
      height: "32px",
      border: `2px solid ${this.c.frameLight}`,
      background: this.c.frame,
      color: this.c.text,
      font: `600 20px ${font}`,
      lineHeight: "1",
      cursor: "var(--ui-cursor-hover, pointer)",
    } satisfies Partial<CSSStyleDeclaration>);
    b.addEventListener("click", onClick);
    return b;
  }

  get isOpen(): boolean {
    return this.opened;
  }

  get zoomLevel(): "full" | "close" {
    return this.zoom;
  }

  open(): void {
    if (this.opened) return;
    this.opened = true;
    this.root.style.display = "block";
    // Capture, so Esc closes the map before the game's own Esc (leave the map) sees it
    window.addEventListener("keydown", this.onKey, true);
    if (this.player) this.centre = { x: this.player.x, y: this.player.y };
    const tick = () => {
      if (!this.opened) return;
      this.draw();
      this.frame = requestAnimationFrame(tick);
    };
    this.frame = requestAnimationFrame(tick);
  }

  close(): void {
    if (!this.opened) return;
    this.opened = false;
    this.root.style.display = "none";
    window.removeEventListener("keydown", this.onKey, true);
    cancelAnimationFrame(this.frame);
    this.onClose?.();
  }

  toggle(): void {
    if (this.opened) this.close();
    else this.open();
  }

  setZoom(zoom: "full" | "close"): void {
    if (zoom === this.zoom) return;
    this.zoom = zoom;
    this.zoomButton.textContent = zoom === "full" ? "+" : "−";
    if (zoom === "close" && this.player) this.centre = { x: this.player.x, y: this.player.y };
  }

  /** Close zoom centred on a sheet point (show a mission's place). */
  focus(x: number, y: number): void {
    this.setZoom("close");
    this.centre = { x, y };
  }

  dispose(): void {
    this.close();
    this.root.remove();
  }

  /** The list down the right edge, rebuilt only when it changes. */
  private drawList(): void {
    const key = JSON.stringify(this.list);
    if (key === this.listKey) return;
    this.listKey = key;
    const T = this.c;
    this.listBox.replaceChildren();
    this.listBox.style.display = this.list.length ? "flex" : "none";
    for (const item of this.list) {
      const row = document.createElement("button");
      row.type = "button";
      Object.assign(row.style, {
        display: "block",
        textAlign: "left",
        padding: "6px 10px 7px",
        border: `2px solid ${T.frame}`,
        borderLeft: item.on ? `6px solid ${T.mission}` : `2px solid ${T.frame}`,
        background: T.listRow,
        color: T.listText,
        font: "inherit",
        cursor: "var(--ui-cursor-hover, pointer)",
      } satisfies Partial<CSSStyleDeclaration>);
      const title = document.createElement("div");
      title.textContent = item.text;
      row.append(title);
      if (item.sub) {
        const sub = document.createElement("div");
        sub.textContent = item.sub;
        Object.assign(sub.style, { fontSize: "14px", opacity: "0.75" });
        row.append(sub);
      }
      row.addEventListener("click", () => this.onListPick?.(item.id));
      this.listBox.append(row);
    }
  }

  private key(event: KeyboardEvent): void {
    const k = event.key;
    if (k === "Escape") this.close();
    else if (k === "z" || k === "Z") this.setZoom(this.zoom === "full" ? "close" : "full");
    else if (k === "+" || k === "=") this.setZoom("close");
    else if (k === "-") this.setZoom("full");
    else return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }

  /** Is the sheet pixel (x, y) under seen fog? */
  seenAt(x: number, y: number): boolean {
    const { fog, cellSize } = this.options;
    return fog.seen(Math.floor(x / cellSize), Math.floor(y / cellSize));
  }

  /**
   * Device pixels per sheet pixel in the current zoom, across and down. The
   * full view stretches the sheet over the whole window (pixels may come out
   * a little wider or taller than square); close is `closeZoom` times that.
   */
  private scale(): { x: number; y: number } {
    const w = this.image.naturalWidth || 1;
    const h = this.image.naturalHeight || 1;
    const z = this.zoom === "full" ? 1 : (this.options.closeZoom ?? 3);
    return { x: (this.canvas.width / w) * z, y: (this.canvas.height / h) * z };
  }

  private redrawFog(): void {
    const { fog } = this.options;
    if (fog.revision === this.fogRevision && this.fogCanvas.width) return;
    this.fogRevision = fog.revision;
    // Two fog pixels per cell, so the rim can be dithered
    const w = fog.cols * 2;
    const h = fog.rows * 2;
    this.fogCanvas.width = w;
    this.fogCanvas.height = h;
    const ctx = this.fogCanvas.getContext("2d");
    if (!ctx) return;
    const img = ctx.createImageData(w, h);
    const [fr, fg, fb] = rgb(this.c.fog);
    for (let r = 0; r < fog.rows; r++) {
      for (let c = 0; c < fog.cols; c++) {
        if (fog.seen(c, r)) continue;
        const rim =
          fog.seen(c - 1, r) ||
          fog.seen(c + 1, r) ||
          fog.seen(c, r - 1) ||
          fog.seen(c, r + 1) ||
          fog.seen(c - 1, r - 1) ||
          fog.seen(c + 1, r + 1) ||
          fog.seen(c + 1, r - 1) ||
          fog.seen(c - 1, r + 1);
        for (let dy = 0; dy < 2; dy++) {
          for (let dx = 0; dx < 2; dx++) {
            const x = c * 2 + dx;
            const y = r * 2 + dy;
            const full = this.paper ? 255 : 222;
            const a = rim ? ((x + y) % 2 ? 150 : full) : full;
            const o = (y * w + x) * 4;
            img.data[o] = fr;
            img.data[o + 1] = fg;
            img.data[o + 2] = fb;
            img.data[o + 3] = a;
          }
        }
      }
    }
    ctx.putImageData(img, 0, 0);
  }

  /** Draw one frame. */
  draw(): void {
    const dpr = window.devicePixelRatio || 1;
    const cw = Math.round(this.canvas.clientWidth * dpr);
    const ch = Math.round(this.canvas.clientHeight * dpr);
    if (this.canvas.width !== cw || this.canvas.height !== ch) {
      this.canvas.width = cw;
      this.canvas.height = ch;
    }
    const { ctx, image } = this;
    ctx.imageSmoothingEnabled = false;
    ctx.fillStyle = this.c.panel;
    ctx.fillRect(0, 0, cw, ch);
    this.drawList();
    if (!image.complete || !image.naturalWidth) return;
    const iw = image.naturalWidth;
    const ih = image.naturalHeight;
    const s = this.scale();
    let ox = 0;
    let oy = 0;
    if (this.zoom === "close") {
      // Keep the view on the sheet
      const hx = cw / s.x / 2;
      const hy = ch / s.y / 2;
      this.centre.x = Math.min(iw - hx, Math.max(hx, this.centre.x));
      this.centre.y = Math.min(ih - hy, Math.max(hy, this.centre.y));
      ox = Math.round(cw / 2 - this.centre.x * s.x);
      oy = Math.round(ch / 2 - this.centre.y * s.y);
    }
    const X = (x: number) => ox + x * s.x;
    const Y = (y: number) => oy + y * s.y;
    ctx.drawImage(image, ox, oy, iw * s.x, ih * s.y);
    const night = this.night;
    if (night && night.alpha > 0.01 && night.image.complete && night.image.naturalWidth) {
      ctx.globalAlpha = Math.min(1, night.alpha);
      ctx.drawImage(night.image, ox, oy, iw * s.x, ih * s.y);
      ctx.globalAlpha = 1;
    }

    this.redrawFog();
    const { cellSize, fog } = this.options;
    if (this.paper) {
      const paperFog = this.redrawPaperFog(iw, ih);
      if (paperFog) ctx.drawImage(paperFog, ox, oy, iw * s.x, ih * s.y);
    } else ctx.drawImage(this.fogCanvas, ox, oy, fog.cols * cellSize * s.x, fog.rows * cellSize * s.y);

    const font = this.font;
    const big = this.zoom === "close";

    // Marker icons
    const shown = this.markers.filter((m) => m.known || this.seenAt(m.x, m.y));
    for (const m of shown) this.drawMarker(m, X(m.x), Y(m.y), dpr);
    // Screen boxes already holding text, so names never print over each other
    this.taken = [];

    // Area names
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    for (const l of this.labels) {
      if (!l.known && !this.seenAt(l.x, l.y)) continue;
      if (l.close && !big) continue;
      if (l.style === "stamp") {
        this.drawStamp(l, X(l.x), Y(l.y), dpr, font, big);
        continue;
      }
      if (this.paper) {
        this.drawPaperLabel(l, X(l.x), Y(l.y), dpr, font, big);
        continue;
      }
      const size = Math.round((l.style === "district" ? (big ? 26 : 17) : big ? 18 : 13) * dpr);
      ctx.font = `${l.style === "district" ? 600 : 400} ${size}px ${font}`;
      const spaced = l.text.split("").join(l.style === "water" ? "  " : " ");
      ctx.lineWidth = Math.max(2, Math.round(3 * dpr));
      ctx.lineJoin = "round";
      ctx.strokeStyle = this.c.halo;
      ctx.strokeText(spaced, X(l.x), Y(l.y));
      ctx.fillStyle = this.labelColor(l.style);
      ctx.fillText(spaced, X(l.x), Y(l.y));
      const w = ctx.measureText(spaced).width;
      this.taken.push({ x0: X(l.x) - w / 2, y0: Y(l.y) - size / 2, x1: X(l.x) + w / 2, y1: Y(l.y) + size / 2 });
    }

    // Marker names, up close, where they fit
    if (big) for (const m of shown) this.drawMarkerName(m, X(m.x), Y(m.y), dpr, font);

    // Missions: always shown (the player was told where), the tracked one last, on top
    const marks = [...this.missions].sort((a, b) => Number(!!a.tracked) - Number(!!b.tracked));
    for (const m of marks) this.drawMission(m, X, Y, s, dpr, font, big);

    // The printed sheet's cartouche and compass, at full zoom
    if (this.paper && !big) this.drawFurniture(cw, ch, dpr);

    // The player, blinking
    if (this.player) {
      const on = Math.floor(performance.now() / 400) % 2 === 0;
      const px = X(this.player.x);
      const py = Y(this.player.y);
      const u = Math.max(2, Math.round(2 * dpr));
      const ring = (6 + ((performance.now() / 60) % 10)) * u;
      ctx.strokeStyle = `rgba(${this.c.pulse}, ${Math.max(0, 1 - (ring / u - 6) / 10)})`;
      ctx.lineWidth = u;
      ctx.strokeRect(Math.round(px - ring / 2), Math.round(py - ring / 2), Math.round(ring), Math.round(ring));
      this.drawPlayer(px, py, u, on);
    }
  }

  /** A name's fill by its style. */
  private labelColor(style: MapLabelStyle): string {
    const c = this.c;
    if (style === "district") return c.district;
    if (style === "special") return c.special;
    if (style === "water") return c.water;
    return c.sealed;
  }

  private drawMarker(m: MapMarker, x: number, y: number, dpr: number): void {
    const { ctx } = this;
    const u = Math.max(2, Math.round(2 * dpr));
    const px = (dx: number, dy: number, c: string) => {
      ctx.fillStyle = c;
      ctx.fillRect(Math.round(x + dx * u), Math.round(y + dy * u), u, u);
    };
    // 5 x 5 pixel icons with a dark outline
    const shapes: Record<MapMarkerIcon, { rows: string[]; fill: string }> = {
      landmark: { rows: ["..#..", ".#o#.", "#ooo#", ".#o#.", "..#.."], fill: this.c.landmark },
      outpost: { rows: ["#####", "#ooo#", "#ooo#", "#ooo#", "#####"], fill: this.c.outpost },
      exit: { rows: ["..#..", ".#o#.", "#ooo#", "..o..", "..o.."], fill: this.c.exit },
      stop: { rows: ["#####", "#ooo#", "##o##", ".#o#.", ".###."], fill: this.c.stop },
    };
    const shape = shapes[m.icon];
    for (let r = 0; r < 5; r++)
      for (let c = 0; c < 5; c++) {
        const ch = shape.rows[r][c];
        if (ch === ".") continue;
        px(c - 2, r - 2, ch === "#" ? this.c.outline : shape.fill);
      }
  }

  /** A marker's name to its right, or to its left, or not at all when both would cover another name. */
  private drawMarkerName(m: MapMarker, x: number, y: number, dpr: number, font: string): void {
    const { ctx } = this;
    const u = Math.max(2, Math.round(2 * dpr));
    const size = Math.round(14 * dpr);
    ctx.font = `400 ${size}px ${font}`;
    ctx.textBaseline = "middle";
    const w = ctx.measureText(m.name).width;
    const pad = 8 * dpr;
    const free = (x0: number) =>
      !this.taken.some((t) => x0 - pad < t.x1 && x0 + w + pad > t.x0 && y - size / 2 < t.y1 && y + size / 2 > t.y0);
    let x0 = x + 4 * u;
    if (!free(x0)) {
      x0 = x - 4 * u - w;
      if (!free(x0)) return;
    }
    this.taken.push({ x0, y0: y - size / 2, x1: x0 + w, y1: y + size / 2 });
    ctx.textAlign = "left";
    ctx.lineWidth = Math.max(2, Math.round(3 * dpr));
    ctx.strokeStyle = this.c.halo;
    ctx.strokeText(m.name, x0, y);
    const c = this.c;
    if (this.paper) ctx.fillStyle = m.icon === "outpost" ? c.special : c.ink;
    else ctx.fillStyle = m.icon === "outpost" ? c.accent : c.district;
    ctx.fillText(m.name, x0, y);
  }

  /** Blank paper with pencil hatching where the fog is, the sheet's size; redrawn when the fog changes. */
  private redrawPaperFog(iw: number, ih: number): HTMLCanvasElement | null {
    const { fog, cellSize } = this.options;
    if (this.paperFog && this.paperFogRevision === fog.revision) return this.paperFog;
    this.paperFogRevision = fog.revision;
    const canvas = this.paperFog ?? document.createElement("canvas");
    this.paperFog = canvas;
    canvas.width = iw;
    canvas.height = ih;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, iw, ih);
    // The fog's shape (dithered rim), scaled up crisp
    ctx.drawImage(this.fogCanvas, 0, 0, fog.cols * cellSize, fog.rows * cellSize);
    // Paper over it, kept only where the fog is
    ctx.globalCompositeOperation = "source-in";
    ctx.fillStyle = `rgb(${this.c.fog})`;
    ctx.fillRect(0, 0, iw, ih);
    ctx.globalCompositeOperation = "source-atop";
    // Pencil: two diagonal hatchings and a faint survey grid
    ctx.fillStyle = `rgba(${this.c.pencil}, 0.16)`;
    for (let y = 0; y < ih; y++) {
      for (let x = (y * 1) % 9; x < iw; x += 9) ctx.fillRect(x, y, 1, 1);
      for (let x = (iw - y) % 15; x < iw; x += 15) ctx.fillRect(x, y, 1, 1);
    }
    ctx.fillStyle = `rgba(${this.c.pencil}, 0.12)`;
    for (let x = 0; x < iw; x += 64) ctx.fillRect(x, 0, 1, ih);
    for (let y = 0; y < ih; y += 64) ctx.fillRect(0, y, iw, 1);
    ctx.globalCompositeOperation = "source-over";
    return canvas;
  }

  /** A name on the paper sheet: ink with a paper edge; districts boxed; areas small. */
  private drawPaperLabel(l: MapLabel, x: number, y: number, dpr: number, font: string, big: boolean): void {
    const { ctx } = this;
    const district = l.style === "district";
    const size = Math.round((district ? (big ? 26 : 18) : l.style === "area" ? 14 : big ? 18 : 14) * dpr);
    ctx.font = `${district ? 600 : 400} ${size}px ${font}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const spaced = l.style === "area" ? l.text : l.text.split("").join(l.style === "water" ? "  " : " ");
    const w = ctx.measureText(spaced).width;
    if (district) {
      const padX = 8 * dpr;
      const padY = size * 0.62;
      ctx.fillStyle = this.c.light;
      ctx.fillRect(Math.round(x - w / 2 - padX), Math.round(y - padY), Math.round(w + padX * 2), Math.round(padY * 2));
      ctx.lineWidth = Math.max(2, Math.round(2 * dpr));
      ctx.strokeStyle = this.c.ink;
      ctx.strokeRect(
        Math.round(x - w / 2 - padX),
        Math.round(y - padY),
        Math.round(w + padX * 2),
        Math.round(padY * 2),
      );
      ctx.fillStyle = this.c.district;
      ctx.fillText(spaced, x, y + dpr);
    } else {
      // Areas give way to names already written
      if (
        l.style === "area" &&
        this.taken.some((t) => x - w / 2 < t.x1 && x + w / 2 > t.x0 && y - size / 2 < t.y1 && y + size / 2 > t.y0)
      )
        return;
      ctx.lineWidth = Math.max(3, Math.round(4 * dpr));
      ctx.lineJoin = "round";
      ctx.strokeStyle = this.c.halo;
      ctx.strokeText(spaced, x, y);
      ctx.fillStyle = l.style === "area" ? this.c.ink : this.labelColor(l.style);
      ctx.fillText(spaced, x, y);
    }
    this.taken.push({ x0: x - w / 2, y0: y - size / 2, x1: x + w / 2, y1: y + size / 2 });
  }

  /** A worn red rubber stamp (QUARANTINE, ARMY CORDON) over a closed area. */
  private drawStamp(l: MapLabel, x: number, y: number, dpr: number, font: string, big: boolean): void {
    const { ctx } = this;
    const size = Math.round((big ? 34 : 22) * dpr);
    ctx.save();
    ctx.translate(Math.round(x), Math.round(y));
    ctx.rotate(((l.angle ?? -8) * Math.PI) / 180);
    ctx.font = `600 ${size}px ${font}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const spaced = l.text.split("").join(" ");
    const w = ctx.measureText(spaced).width;
    ctx.globalAlpha = 0.72;
    ctx.strokeStyle = this.c.stamp;
    ctx.lineWidth = Math.max(2, Math.round(3 * dpr));
    ctx.strokeRect(
      Math.round(-w / 2 - 10 * dpr),
      Math.round(-size * 0.75),
      Math.round(w + 20 * dpr),
      Math.round(size * 1.5),
    );
    ctx.fillStyle = this.c.stamp;
    ctx.fillText(spaced, 0, dpr);
    // Worn ink: paper showing through in a fixed speckle
    ctx.globalAlpha = 0.5;
    ctx.fillStyle = this.c.light;
    const u = Math.max(2, Math.round(2 * dpr));
    let seed = l.text.length * 977;
    for (let k = 0; k < 90; k++) {
      seed = (seed * 16807) % 2147483647;
      const px = ((seed % 1000) / 1000 - 0.5) * (w + 20 * dpr);
      seed = (seed * 16807) % 2147483647;
      const py = ((seed % 1000) / 1000 - 0.5) * size * 1.5;
      ctx.fillRect(Math.round(px), Math.round(py), u, u);
    }
    ctx.restore();
  }

  /** A mission's ring, its area and its text; the tracked one larger, with a dashed line from the player up close. */
  private drawMission(
    m: MapMissionMark,
    X: (x: number) => number,
    Y: (y: number) => number,
    s: { x: number; y: number },
    dpr: number,
    font: string,
    big: boolean,
  ): void {
    const { ctx } = this;
    const red = this.c.mission;
    const u = Math.max(2, Math.round(2 * dpr));
    const x = X(m.x);
    const y = Y(m.y);
    // The area, outlined in dashes
    if (m.rects && (m.tracked || big)) {
      ctx.save();
      ctx.setLineDash([4 * u, 3 * u]);
      ctx.lineWidth = u;
      ctx.strokeStyle = red;
      ctx.globalAlpha = m.tracked ? 0.9 : 0.5;
      for (const [x0, y0, x1, y1] of m.rects)
        ctx.strokeRect(Math.round(X(x0)), Math.round(Y(y0)), Math.round((x1 - x0) * s.x), Math.round((y1 - y0) * s.y));
      ctx.restore();
    }
    // The dashed route from the player
    if (m.tracked && big && this.player) {
      ctx.save();
      ctx.setLineDash([6 * u, 4 * u]);
      ctx.lineWidth = 1.5 * u;
      ctx.strokeStyle = red;
      ctx.beginPath();
      ctx.moveTo(X(this.player.x), Y(this.player.y));
      ctx.lineTo(x, y);
      ctx.stroke();
      ctx.restore();
    }
    // The ring: three wobbly passes of a grease pencil, or a dashed circle for a lead
    const r = (m.tracked ? 16 : 10) * u * (big ? 1.4 : 1);
    ctx.save();
    ctx.strokeStyle = red;
    ctx.lineWidth = (m.tracked ? 1.5 : 1) * u;
    if (m.search) {
      ctx.setLineDash([3 * u, 3 * u]);
      ctx.beginPath();
      ctx.ellipse(x, y, r * 1.6, r * 1.4, 0, 0, Math.PI * 2);
      ctx.stroke();
    } else {
      const pulse = m.tracked ? 1 + 0.08 * Math.sin(performance.now() / 260) : 1;
      for (let k = 0; k < 3; k++) {
        ctx.beginPath();
        for (let a = 0; a <= 380; a += 10) {
          const t = (a * Math.PI) / 180;
          const rr = r * pulse * (1 + 0.06 * Math.sin(t * 3 + k * 1.7)) + k * u * 0.5;
          const px = x + Math.cos(t) * rr * 1.15;
          const py = y + Math.sin(t) * rr;
          if (a === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.stroke();
      }
    }
    ctx.restore();
    // The text beside it (the tracked one always, others up close)
    if (!m.tracked && !big) return;
    const size = Math.round((m.tracked ? 17 : 14) * dpr);
    ctx.font = `600 ${size}px ${font}`;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    let tx = x + r * 1.3 + 4 * u;
    if (this.options.fitMissionText) tx = fitBeside(x, tx, ctx.measureText(m.text).width, this.canvas.width, 4 * u);
    ctx.lineWidth = Math.max(3, Math.round(4 * dpr));
    ctx.lineJoin = "round";
    ctx.strokeStyle = this.c.halo;
    ctx.strokeText(m.text, tx, y - r * 0.6);
    ctx.fillStyle = red;
    ctx.fillText(m.text, tx, y - r * 0.6);
  }

  /** The cartouche (bottom left) and the compass rose (bottom right) of the printed sheet. */
  private drawFurniture(cw: number, ch: number, dpr: number): void {
    const { ctx } = this;
    const { c, font } = this;
    const lines = this.options.cartouche ?? [];
    const u = dpr;
    if (lines.length) {
      const w = 330 * u;
      const h = (44 + lines.length * 22) * u;
      const x0 = 24 * u;
      const y0 = ch - h - 24 * u;
      ctx.fillStyle = c.light;
      ctx.fillRect(x0, y0, w, h);
      ctx.strokeStyle = c.ink;
      ctx.lineWidth = 3 * u;
      ctx.strokeRect(x0, y0, w, h);
      ctx.lineWidth = u;
      ctx.strokeRect(x0 + 6 * u, y0 + 6 * u, w - 12 * u, h - 12 * u);
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      lines.forEach((line, k) => {
        ctx.font = `${k === 0 ? 600 : 400} ${Math.round((k === 0 ? 24 : 14) * u)}px ${font}`;
        ctx.fillStyle = k === lines.length - 1 && lines.length > 2 ? c.stamp : c.ink;
        ctx.fillText(line, x0 + w / 2, y0 + (k === 0 ? 30 : 40 + k * 22) * u);
      });
    }
    // Compass
    const cx = cw - 70 * u;
    const cy = ch - 80 * u;
    ctx.strokeStyle = c.ink;
    ctx.fillStyle = c.ink;
    ctx.lineWidth = 2 * u;
    ctx.beginPath();
    ctx.arc(cx, cy, 40 * u, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(cx, cy - 52 * u);
    ctx.lineTo(cx + 8 * u, cy);
    ctx.lineTo(cx, cy + 52 * u);
    ctx.lineTo(cx - 8 * u, cy);
    ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(cx - 52 * u, cy);
    ctx.lineTo(cx, cy - 8 * u);
    ctx.lineTo(cx + 52 * u, cy);
    ctx.lineTo(cx, cy + 8 * u);
    ctx.closePath();
    ctx.fillStyle = c.light;
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = c.ink;
    ctx.font = `600 ${Math.round(18 * u)}px ${font}`;
    ctx.textAlign = "center";
    ctx.fillText("N", cx, cy - 64 * u);
  }

  private drawPlayer(x: number, y: number, u: number, on: boolean): void {
    const { ctx } = this;
    const heading = this.player?.heading;
    const fill = on ? this.c.player : this.c.playerBlink;
    if (heading === undefined) {
      ctx.fillStyle = this.c.outline;
      ctx.fillRect(Math.round(x - 3 * u), Math.round(y - 3 * u), 6 * u, 6 * u);
      ctx.fillStyle = fill;
      ctx.fillRect(Math.round(x - 2 * u), Math.round(y - 2 * u), 4 * u, 4 * u);
      return;
    }
    // A chunky arrow, drawn as a path and snapped to the pixel grid by its outline width
    ctx.save();
    ctx.translate(Math.round(x), Math.round(y));
    ctx.rotate(heading);
    ctx.beginPath();
    ctx.moveTo(0, -6 * u);
    ctx.lineTo(4.5 * u, 5 * u);
    ctx.lineTo(0, 2.5 * u);
    ctx.lineTo(-4.5 * u, 5 * u);
    ctx.closePath();
    ctx.lineWidth = 2 * u;
    ctx.strokeStyle = this.c.outline;
    ctx.stroke();
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.restore();
  }
}
