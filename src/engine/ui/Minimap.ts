/**
 * A round minimap in a corner of the screen: the same map sheet and fog of
 * war as the full map screen, centred on the player.
 *
 * - **Rotating** (the default, as most third-person games do): the map turns
 *   with the camera, so up on the screen is up on the map, and the player's
 *   arrow shows their facing relative to the view. An N on the rim marks
 *   north. `northUp` holds the map still with north up instead.
 * - It is drawn into a small canvas at `pixelScale` screen pixels per map
 *   pixel and scaled up without smoothing, so it stays as chunky as the map.
 * - Fogged parts are dark; markers show only where the fog is cleared.
 * - Clicking it calls `onClick` (the game opens the full map).
 *
 * Positions are sheet pixels and headings radians clockwise from north, as
 * in MapOverlay. Nothing runs until a game makes one and calls `draw`.
 */

import type { FogOfWar } from "./FogOfWar";
import type { MapMarker } from "./MapOverlay";

export interface MinimapOptions {
  /** The sheet, the same image the map screen shows. */
  image: HTMLImageElement;
  fog: FogOfWar;
  /** Sheet pixels per fog cell. */
  cellSize: number;
  /** Diameter on screen, CSS pixels (default 200). */
  size?: number;
  /** Screen pixels per sheet pixel (default 2): how far it reaches. */
  pixelScale?: number;
  parent?: HTMLElement;
  /**
   * Sit in the parent's layout (a HUD column) instead of being fixed to the
   * screen; `place` then does nothing. Off by default.
   */
  inline?: boolean;
  /** A class for the root element, for the game's own CSS. */
  className?: string;
  /** Colours, each defaulting to the neutral grey look below. */
  colors?: Partial<MinimapColors>;
}

export interface MinimapColors {
  /** Outline, background and the N's letter. */
  ink: string;
  /** The rim and its light edge. */
  rim: string;
  rimLight: string;
  /** The dark edge inside the rim, as "r, g, b". */
  shade: string;
  /** Plain markers. */
  text: string;
  /** The N tab and outpost markers. */
  accent: string;
  /** Exit markers. */
  exit: string;
  /** The player's arrow, blinking between the two. */
  player: string;
  playerBlink: string;
}

const DEFAULT_COLORS: MinimapColors = {
  ink: "#101114",
  rim: "#3c3f45",
  rimLight: "#6a6e76",
  shade: "10, 11, 14",
  text: "#eeeeee",
  accent: "#e0c060",
  exit: "#80c8c0",
  player: "#ff5a3c",
  playerBlink: "#ffd0a0",
};

/**
 * Where the tracked goal is, in sheet pixels. Inside the minimap's circle it
 * is drawn where it is (a diamond with a ring); outside, as a dot on the rim
 * pointing to it, larger when it is close. `pulse` is a time
 * (`performance.now()`) the pointer pulses after, for a new step.
 */
export interface MinimapPointer {
  x: number;
  y: number;
  color: string;
  pulse?: number;
  /** A lead, not a place: a dashed circle of this radius (sheet pixels) instead of a diamond. */
  radius?: number;
}

export interface MinimapView {
  /** The player on the sheet, pixels. */
  x: number;
  y: number;
  /** The camera's heading: what is up on the screen. */
  camera: number;
  /** The player's facing; the camera's when unknown. */
  facing?: number;
}

export class Minimap {
  readonly root: HTMLDivElement;
  markers: MapMarker[] = [];
  /** The tracked goal (none by default). */
  pointer: MinimapPointer | null = null;
  /** Hold north up instead of turning with the camera. */
  northUp = false;
  onClick: (() => void) | null = null;

  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly size: number;
  private readonly scale: number;
  /** The fog as a picture, one pixel per cell, redrawn when the fog changes. */
  private readonly fogCanvas = document.createElement("canvas");
  private fogRevision = -1;
  private readonly c: MinimapColors;
  /** What the last frame was drawn from; `draw` skips the canvas work when nothing changed. */
  private drawn = "";
  private drawnMarkers: MapMarker[] | null = null;

  constructor(private readonly options: MinimapOptions) {
    this.size = options.size ?? 200;
    this.scale = options.pixelScale ?? 2;
    this.c = { ...DEFAULT_COLORS, ...options.colors };
    const root = document.createElement("div");
    this.root = root;
    if (options.className) root.className = options.className;
    Object.assign(root.style, {
      position: options.inline ? "relative" : "fixed",
      left: options.inline ? "" : "16px",
      top: options.inline ? "" : "16px",
      flex: "none",
      width: `${this.size}px`,
      height: `${this.size}px`,
      zIndex: "20",
      pointerEvents: "auto",
      cursor: "var(--ui-cursor-hover, pointer)",
      display: "none",
    } satisfies Partial<CSSStyleDeclaration>);
    root.title = "Map";
    this.canvas = document.createElement("canvas");
    const art = Math.round(this.size / this.scale);
    this.canvas.width = art;
    this.canvas.height = art;
    Object.assign(this.canvas.style, {
      width: "100%",
      height: "100%",
      imageRendering: "pixelated",
    } satisfies Partial<CSSStyleDeclaration>);
    const ctx = this.canvas.getContext("2d");
    if (!ctx) throw new Error("Minimap: no 2D canvas");
    this.ctx = ctx;
    root.append(this.canvas);
    root.addEventListener("pointerdown", (e) => e.stopPropagation());
    root.addEventListener("click", (e) => {
      e.stopPropagation();
      this.onClick?.();
    });
    (options.parent ?? document.body).append(root);
  }

  set visible(on: boolean) {
    this.root.style.display = on ? "block" : "none";
  }

  get visible(): boolean {
    return this.root.style.display !== "none";
  }

  /** Where its top-left corner sits, CSS pixels. */
  place(left: number, top: number): void {
    if (this.options.inline) return;
    this.root.style.left = `${Math.round(left)}px`;
    this.root.style.top = `${Math.round(top)}px`;
  }

  private redrawFog(): void {
    const { fog } = this.options;
    if (fog.revision === this.fogRevision) return;
    this.fogRevision = fog.revision;
    this.fogCanvas.width = fog.cols;
    this.fogCanvas.height = fog.rows;
    const ctx = this.fogCanvas.getContext("2d");
    if (!ctx) return;
    const img = ctx.createImageData(fog.cols, fog.rows);
    for (let r = 0; r < fog.rows; r++)
      for (let c = 0; c < fog.cols; c++) if (!fog.seen(c, r)) img.data[(r * fog.cols + c) * 4 + 3] = 255;
    ctx.putImageData(img, 0, 0);
  }

  /**
   * Everything a frame is drawn from, with the animations (the blinking
   * arrow, the goal's ring and pulse) as the step they are at, so a still
   * player costs nothing until something moves.
   */
  private frameKey(view: MinimapView, turn: number): string {
    const now = performance.now();
    const { image, fog } = this.options;
    const goal = this.pointer;
    const blink = Math.floor(now / 400) % 2;
    let goalKey = "";
    if (goal) {
      const pulse = goal.pulse !== undefined ? now - goal.pulse : Number.POSITIVE_INFINITY;
      const grow = pulse < 1800 ? 1 + 0.6 * Math.abs(Math.sin((pulse / 600) * Math.PI)) : 1;
      goalKey = `${goal.x},${goal.y},${goal.color},${goal.radius ?? 0},${grow},${Math.floor((now / 120) % 4)}`;
    }
    const loaded = image.complete && image.naturalWidth > 0 ? 1 : 0;
    return `${view.x},${view.y},${turn},${view.facing ?? view.camera},${fog.revision},${loaded},${blink},${goalKey}`;
  }

  /** Draw it for this frame (skipped when nothing in it changed since the last). */
  draw(view: MinimapView): void {
    const turnNow = this.northUp ? 0 : view.camera;
    const key = this.frameKey(view, turnNow);
    if (key === this.drawn && this.markers === this.drawnMarkers) return;
    this.drawn = key;
    this.drawnMarkers = this.markers;
    const { ctx, canvas, c: colors } = this;
    const INK = colors.ink;
    const { image, cellSize, fog } = this.options;
    const n = canvas.width;
    const c = n / 2;
    const radius = c - 3;
    const turn = this.northUp ? 0 : view.camera;
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, n, n);

    // The map, turned round the player
    ctx.save();
    ctx.beginPath();
    ctx.arc(c, c, radius, 0, Math.PI * 2);
    ctx.clip();
    ctx.fillStyle = INK;
    ctx.fillRect(0, 0, n, n);
    ctx.translate(c, c);
    ctx.rotate(-turn);
    if (image.complete && image.naturalWidth) ctx.drawImage(image, -view.x, -view.y);
    this.redrawFog();
    ctx.globalAlpha = 0.86;
    ctx.drawImage(this.fogCanvas, -view.x, -view.y, fog.cols * cellSize, fog.rows * cellSize);
    ctx.globalAlpha = 1;
    // Markers where the fog is cleared, upright whatever the turn
    for (const m of this.markers) {
      const dx = m.x - view.x;
      const dy = m.y - view.y;
      if (dx * dx + dy * dy > (radius + 4) ** 2) continue;
      if (!m.known && !fog.seen(Math.floor(m.x / cellSize), Math.floor(m.y / cellSize))) continue;
      ctx.save();
      ctx.translate(Math.round(dx), Math.round(dy));
      ctx.rotate(turn);
      const fill = m.icon === "outpost" ? colors.accent : m.icon === "exit" ? colors.exit : colors.text;
      ctx.fillStyle = INK;
      ctx.fillRect(-2, -2, 4, 4);
      ctx.fillStyle = fill;
      ctx.fillRect(-1, -1, 2, 2);
      ctx.restore();
    }
    ctx.restore();

    // The goal inside the circle, where it is
    const goal = this.pointer;
    let rimGoal: { angle: number; near: boolean; grow: number } | null = null;
    if (goal) {
      const dx = goal.x - view.x;
      const dy = goal.y - view.y;
      const d = Math.hypot(dx, dy);
      const pulse = goal.pulse !== undefined ? performance.now() - goal.pulse : Number.POSITIVE_INFINITY;
      const grow = pulse < 1800 ? 1 + 0.6 * Math.abs(Math.sin((pulse / 600) * Math.PI)) : 1;
      if (goal.radius && d < radius + goal.radius) {
        // A lead's circle, turned with the map
        ctx.save();
        ctx.beginPath();
        ctx.arc(c, c, radius, 0, Math.PI * 2);
        ctx.clip();
        const sx = c + Math.cos(-turn) * dx - Math.sin(-turn) * dy;
        const sy = c + Math.sin(-turn) * dx + Math.cos(-turn) * dy;
        ctx.setLineDash([2, 2]);
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = goal.color;
        ctx.beginPath();
        ctx.arc(sx, sy, goal.radius * grow, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
        if (d > goal.radius) rimGoal = d > radius - 6 ? { angle: Math.atan2(sy - c, sx - c), near: true, grow } : null;
      } else if (d < radius - 6) {
        const sx = Math.round(c + Math.cos(-turn) * dx - Math.sin(-turn) * dy);
        const sy = Math.round(c + Math.sin(-turn) * dx + Math.cos(-turn) * dy);
        const k = Math.round(4 * grow);
        ctx.fillStyle = INK;
        ctx.beginPath();
        ctx.moveTo(sx, sy - k - 1);
        ctx.lineTo(sx + k + 1, sy);
        ctx.lineTo(sx, sy + k + 1);
        ctx.lineTo(sx - k - 1, sy);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = goal.color;
        ctx.beginPath();
        ctx.moveTo(sx, sy - k);
        ctx.lineTo(sx + k, sy);
        ctx.lineTo(sx, sy + k);
        ctx.lineTo(sx - k, sy);
        ctx.closePath();
        ctx.fill();
        ctx.strokeStyle = goal.color;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(sx, sy, 7 + Math.floor((performance.now() / 120) % 4), 0, Math.PI * 2);
        ctx.stroke();
      } else {
        // Screen direction of the goal on the turned map
        const ax = Math.cos(-turn) * dx - Math.sin(-turn) * dy;
        const ay = Math.sin(-turn) * dx + Math.cos(-turn) * dy;
        rimGoal = { angle: Math.atan2(ay, ax), near: d < radius * 2.2, grow };
      }
    }

    // A soft dark edge inside the rim, so the map sinks into the frame
    const shade = ctx.createRadialGradient(c, c, radius * 0.7, c, c, radius);
    shade.addColorStop(0, `rgba(${colors.shade}, 0)`);
    shade.addColorStop(1, `rgba(${colors.shade}, 0.86)`);
    ctx.fillStyle = shade;
    ctx.beginPath();
    ctx.arc(c, c, radius, 0, Math.PI * 2);
    ctx.fill();

    // The rim
    ctx.lineWidth = 3;
    ctx.strokeStyle = INK;
    ctx.beginPath();
    ctx.arc(c, c, radius + 1.5, 0, Math.PI * 2);
    ctx.stroke();
    ctx.lineWidth = 2;
    ctx.strokeStyle = colors.rim;
    ctx.beginPath();
    ctx.arc(c, c, radius, 0, Math.PI * 2);
    ctx.stroke();
    ctx.lineWidth = 1;
    ctx.strokeStyle = colors.rimLight;
    ctx.beginPath();
    ctx.arc(c, c, radius - 1.5, Math.PI, Math.PI * 1.5);
    ctx.stroke();

    // The goal off the minimap: a dot on the rim and a chevron inside pointing out
    if (goal && rimGoal) {
      const grow = rimGoal.grow;
      const a = rimGoal.angle;
      const rx = Math.round(c + Math.cos(a) * radius);
      const ry = Math.round(c + Math.sin(a) * radius);
      const k = (rimGoal.near ? 5 : 4) * grow;
      ctx.fillStyle = INK;
      ctx.beginPath();
      ctx.arc(rx, ry, k + 1.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = goal.color;
      ctx.beginPath();
      ctx.arc(rx, ry, k, 0, Math.PI * 2);
      ctx.fill();
      const ix = c + Math.cos(a) * (radius - 11);
      const iy = c + Math.sin(a) * (radius - 11);
      ctx.beginPath();
      ctx.moveTo(ix + Math.cos(a) * 4, iy + Math.sin(a) * 4);
      ctx.lineTo(ix + Math.cos(a + 2.4) * 4, iy + Math.sin(a + 2.4) * 4);
      ctx.lineTo(ix + Math.cos(a - 2.4) * 4, iy + Math.sin(a - 2.4) * 4);
      ctx.closePath();
      ctx.fill();
    }

    // N on the rim, where north is
    const nx = Math.round(c + Math.sin(-turn) * radius);
    const ny = Math.round(c - Math.cos(-turn) * radius);
    ctx.fillStyle = INK;
    ctx.fillRect(nx - 5, ny - 5, 10, 10);
    ctx.fillStyle = colors.accent;
    ctx.fillRect(nx - 4, ny - 4, 8, 8);
    this.letterN(nx - 2, ny - 2);

    // The player at the centre, pointing their facing on this view
    const facing = (view.facing ?? view.camera) - turn;
    ctx.save();
    ctx.translate(c, c);
    ctx.rotate(facing);
    ctx.beginPath();
    ctx.moveTo(0, -7);
    ctx.lineTo(5, 5);
    ctx.lineTo(0, 2);
    ctx.lineTo(-5, 5);
    ctx.closePath();
    ctx.lineJoin = "round";
    ctx.lineWidth = 3;
    ctx.strokeStyle = INK;
    ctx.stroke();
    ctx.fillStyle = Math.floor(performance.now() / 400) % 2 ? colors.playerBlink : colors.player;
    ctx.fill();
    ctx.restore();
  }

  /** A 4 x 4 pixel N in ink. */
  private letterN(x: number, y: number): void {
    const rows = ["#..#", "##.#", "#.##", "#..#"];
    this.ctx.fillStyle = this.c.ink;
    for (let r = 0; r < 4; r++)
      for (let k = 0; k < 4; k++) if (rows[r][k] === "#") this.ctx.fillRect(x + k, y + r, 1, 1);
  }

  dispose(): void {
    this.root.remove();
  }
}
