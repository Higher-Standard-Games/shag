/**
 * A pixel-art title screen backdrop: a stack of PNG layers that slide apart
 * with the pointer (parallax), with live searchlight beams and falling snow
 * (engine/effects/PixelBeams, PixelSnow) drawn into their layers each frame.
 *
 * The layers come from a manifest (`layers.json`):
 *
 *   { view: { width, height, pad }, layers: [{ name, file, depth, animated? }],
 *     beams?: PixelBeam[], snow?: PixelFlake[], logo?: "logo.png" }
 *
 * Layers are `width + 2 * pad` wide so they can slide; `depth` is how far a
 * layer moves (0 fixed, 1 the foreground). A layer marked `animated: "beams"`
 * or `"snow"` is drawn live from the manifest's lists, its PNG only a still
 * for reduced motion. The logo stays put over everything.
 *
 * The canvas keeps the art's own pixels (480 x 270, say) and is scaled up
 * with nearest-neighbour sampling to cover its parent; `layout` says where a
 * view pixel lands on screen, so a game can lay real buttons over the art.
 *
 * Covering a very wide window crops the top and bottom of the view, which
 * can push a logo and buttons off screen. With `fitOverlay` the logo goes on
 * its own canvas and `layout.overlay` gives a second, never larger scale at
 * which the whole view height fits the window, for the logo and the buttons;
 * the art behind still covers. Off by default (logo drawn into the art).
 * Nothing runs until a game creates one.
 */

import { drawPixelBeams, type PixelBeam } from "../effects/PixelBeams";
import { drawPixelSnow, type PixelFlake } from "../effects/PixelSnow";

export interface BackdropLayer {
  name: string;
  file: string;
  depth: number;
  animated?: "beams" | "snow";
}

export interface BackdropManifest {
  view: { width: number; height: number; pad: number };
  layers: BackdropLayer[];
  beams?: PixelBeam[];
  snow?: PixelFlake[];
  logo?: string;
}

/** Where the view sits on screen: CSS pixels per view pixel and the view's top-left corner in its parent. */
export interface BackdropLayout {
  scale: number;
  left: number;
  top: number;
  /** With `fitOverlay`: where the logo sits, at a scale that keeps the whole view height on screen. */
  overlay?: BackdropLayout;
}

export interface ParallaxBackdropOptions {
  /** How far (in view pixels) the foreground slides from the centre to an edge. Default 14. */
  reach?: number;
  /** Gentle sway while the pointer is away. Default true (off when the user prefers reduced motion). */
  sway?: boolean;
  /** View pixels across the centre that must stay on screen on narrow windows (a logo, buttons). Default: none. */
  keepVisible?: number;
  /** Keep the logo (and `layout.overlay`) inside the window height when covering crops the view. Default false. */
  fitOverlay?: boolean;
  /** Called whenever the layout changes (resize). */
  onLayout?: (layout: BackdropLayout) => void;
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error(`Could not load ${url}`));
    image.src = url;
  });
}

export class ParallaxBackdrop {
  readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly live: HTMLCanvasElement;
  private readonly liveCtx: CanvasRenderingContext2D;
  private readonly liveData: ImageData;
  private readonly logoCanvas: HTMLCanvasElement | null = null;
  private readonly still: boolean;
  private readonly resizeObserver: ResizeObserver;
  private frame = 0;
  private running = false;
  private target: number | null = null;
  private shift = 0;
  private readonly start = performance.now();
  private current: BackdropLayout = { scale: 1, left: 0, top: 0 };

  /** Load the manifest at `url` and its images (relative to it), then build the backdrop in `parent`. */
  static async load(
    parent: HTMLElement,
    url: string,
    options: ParallaxBackdropOptions = {},
  ): Promise<ParallaxBackdrop> {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`Could not load ${url} (${response.status})`);
    const manifest = (await response.json()) as BackdropManifest;
    const base = new URL(url, location.href);
    const images = await Promise.all(manifest.layers.map((l) => loadImage(new URL(l.file, base).href)));
    const logo = manifest.logo ? await loadImage(new URL(manifest.logo, base).href) : null;
    return new ParallaxBackdrop(parent, manifest, images, logo, options);
  }

  private constructor(
    private readonly parent: HTMLElement,
    readonly manifest: BackdropManifest,
    private readonly images: HTMLImageElement[],
    private readonly logo: HTMLImageElement | null,
    private readonly options: ParallaxBackdropOptions,
  ) {
    const { width, height, pad } = manifest.view;
    this.still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    this.canvas = document.createElement("canvas");
    this.canvas.width = width;
    this.canvas.height = height;
    Object.assign(this.canvas.style, { position: "absolute", imageRendering: "pixelated", transformOrigin: "0 0" });
    this.ctx = this.canvas.getContext("2d") as CanvasRenderingContext2D;
    this.ctx.imageSmoothingEnabled = false;
    this.live = document.createElement("canvas");
    this.live.width = width + 2 * pad;
    this.live.height = height;
    this.liveCtx = this.live.getContext("2d") as CanvasRenderingContext2D;
    this.liveData = this.liveCtx.createImageData(this.live.width, height);
    parent.prepend(this.canvas);
    if (logo && options.fitOverlay) {
      this.logoCanvas = document.createElement("canvas");
      this.logoCanvas.width = logo.width;
      this.logoCanvas.height = logo.height;
      Object.assign(this.logoCanvas.style, {
        position: "absolute",
        imageRendering: "pixelated",
        pointerEvents: "none",
      });
      const logoCtx = this.logoCanvas.getContext("2d") as CanvasRenderingContext2D;
      logoCtx.imageSmoothingEnabled = false;
      logoCtx.drawImage(logo, 0, 0);
      this.canvas.after(this.logoCanvas);
    }
    parent.addEventListener("pointermove", this.onPointer);
    parent.addEventListener("pointerleave", this.onLeave);
    this.resizeObserver = new ResizeObserver(() => this.layout());
    this.resizeObserver.observe(parent);
    this.layout();
    this.draw(this.start);
  }

  /** Where the view is on screen now. */
  get layoutNow(): BackdropLayout {
    return this.current;
  }

  /** Scale the view to cover the parent, centred, at a whole or half number of screen pixels per art pixel. */
  layout(): void {
    const { width, height } = this.manifest.view;
    const w = this.parent.clientWidth;
    const h = this.parent.clientHeight;
    const cover = Math.max(w / width, h / height);
    let scale = cover >= 2 ? Math.ceil(cover * 2) / 2 : cover;
    if (this.options.keepVisible) scale = Math.min(scale, w / this.options.keepVisible);
    const left = Math.round((w - width * scale) / 2);
    const top = Math.round((h - height * scale) / 2);
    this.current = { scale, left, top };
    Object.assign(this.canvas.style, {
      left: `${left}px`,
      top: `${top}px`,
      width: `${width * scale}px`,
      height: `${height * scale}px`,
    });
    if (this.options.fitOverlay) {
      const fit = h / height;
      const fitted = Math.min(scale, fit >= 2 ? Math.floor(fit * 2) / 2 : fit);
      const overlay = {
        scale: fitted,
        left: Math.round((w - width * fitted) / 2),
        top: Math.round((h - height * fitted) / 2),
      };
      this.current.overlay = overlay;
      if (this.logoCanvas)
        Object.assign(this.logoCanvas.style, {
          left: `${overlay.left}px`,
          top: `${overlay.top}px`,
          width: `${width * fitted}px`,
          height: `${height * fitted}px`,
        });
    }
    this.options.onLayout?.(this.current);
  }

  /** Start animating (beams, snow, parallax). */
  play(): void {
    if (this.running) return;
    this.running = true;
    const tick = (now: number) => {
      if (!this.running) return;
      this.draw(now);
      this.frame = requestAnimationFrame(tick);
    };
    this.frame = requestAnimationFrame(tick);
  }

  /** Stop animating; the last frame stays. */
  pause(): void {
    this.running = false;
    cancelAnimationFrame(this.frame);
  }

  dispose(): void {
    this.pause();
    this.resizeObserver.disconnect();
    this.parent.removeEventListener("pointermove", this.onPointer);
    this.parent.removeEventListener("pointerleave", this.onLeave);
    this.canvas.remove();
    this.logoCanvas?.remove();
  }

  private readonly onPointer = (event: PointerEvent) => {
    const rect = this.parent.getBoundingClientRect();
    this.target = ((event.clientX - rect.left) / rect.width - 0.5) * -2 * (this.options.reach ?? 14);
  };

  private readonly onLeave = () => {
    this.target = null;
  };

  private draw(now: number): void {
    const { manifest, ctx } = this;
    const { width, height, pad } = manifest.view;
    const seconds = (now - this.start) / 1000;
    const moving = !this.still;
    const sway = moving && this.options.sway !== false ? Math.sin(seconds / 2.6) * 10 : 0;
    this.shift += ((this.target ?? sway) - this.shift) * (moving ? 0.08 : 1);
    ctx.clearRect(0, 0, width, height);
    manifest.layers.forEach((layer, i) => {
      const x = Math.round(-pad + this.shift * layer.depth);
      const list = layer.animated === "beams" ? manifest.beams : layer.animated === "snow" ? manifest.snow : undefined;
      if (moving && list) {
        if (layer.animated === "beams") drawPixelBeams(this.liveData, list as PixelBeam[], seconds);
        else drawPixelSnow(this.liveData, list as PixelFlake[], seconds);
        this.liveCtx.putImageData(this.liveData, 0, 0);
        ctx.drawImage(this.live, x, 0);
        return;
      }
      ctx.drawImage(this.images[i], x, 0);
    });
    if (this.logo && !this.logoCanvas) ctx.drawImage(this.logo, 0, 0);
  }
}
