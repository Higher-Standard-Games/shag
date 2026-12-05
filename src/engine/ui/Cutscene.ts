/**
 * A short full-screen cutscene over the game: a small pixel canvas (drawn
 * crisp, scaled up to fill the window) between black letterbox bars, faded
 * in from black and out to black. What is on the canvas is the caller's: a
 * `draw` callback gets the 2D context, the art size and the time, once per
 * frame. Meant for in-between moments (a taxi ride, a run through smoke).
 *
 * The scene is a DOM layer; the game keeps running under it. `play` returns
 * a promise that settles when the scene has faded out (the screen is black
 * at that moment: `hold` keeps the black up until `release`, so the caller
 * can move the player before the picture comes back).
 *
 * Nothing runs until `play` is called.
 */

export interface CutsceneOptions {
  /** Art pixels across and down (the picture between the bars). */
  width: number;
  height: number;
  /** Seconds of picture, fades included. */
  seconds: number;
  /** Fade in and out (seconds). */
  fade: number;
  /** Letterbox bar height as a share of the window height, each. */
  bars: number;
  /** Keep the screen black after the scene until `release` (to move things under it). */
  hold: boolean;
  /** Seconds fading the game itself to black before the picture (0: start on black). */
  lead: number;
}

export type CutsceneDraw = (ctx: CanvasRenderingContext2D, w: number, h: number, t: number, seconds: number) => void;

export class Cutscene {
  private readonly root: HTMLDivElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly veil: HTMLDivElement;
  private readonly options: CutsceneOptions;
  private frame = 0;

  constructor(
    parent: HTMLElement,
    private readonly draw: CutsceneDraw,
    options: Partial<CutsceneOptions> = {},
  ) {
    this.options = { width: 320, height: 136, seconds: 3, fade: 0.35, bars: 0.12, hold: false, lead: 0, ...options };
    const o = this.options;
    const root = document.createElement("div");
    root.style.cssText = "position:fixed;inset:0;z-index:60;background:#000;display:none;pointer-events:auto;";
    const canvas = document.createElement("canvas");
    canvas.width = o.width;
    canvas.height = o.height;
    canvas.style.cssText = `position:absolute;left:0;right:0;top:${o.bars * 100}%;bottom:${o.bars * 100}%;width:100%;height:${(1 - 2 * o.bars) * 100}%;image-rendering:pixelated;object-fit:cover;`;
    const veil = document.createElement("div");
    veil.style.cssText = "position:absolute;inset:0;background:#000;opacity:1;";
    root.append(canvas, veil);
    parent.append(root);
    this.root = root;
    this.canvas = canvas;
    this.veil = veil;
  }

  /** Fade in from black, play, fade out to black. Resolves when the picture is gone. */
  play(): Promise<void> {
    const o = this.options;
    const ctx = this.canvas.getContext("2d");
    const root = this.root;
    root.style.display = "block";
    this.veil.style.opacity = o.lead > 0 ? "0" : "1";
    root.style.background = o.lead > 0 ? "transparent" : "#000";
    this.canvas.style.visibility = o.lead > 0 ? "hidden" : "";
    return new Promise((resolve) => {
      if (!ctx) {
        this.finish(resolve);
        return;
      }
      ctx.imageSmoothingEnabled = false;
      const begin = performance.now();
      const start = begin + o.lead * 1000;
      const tick = (now: number) => {
        if (now < start) {
          // The game fades to black first
          this.veil.style.opacity = String(Math.min(1, (now - begin) / Math.max(1, o.lead * 1000)));
          this.frame = requestAnimationFrame(tick);
          return;
        }
        root.style.background = "#000";
        this.canvas.style.visibility = "";
        const t = (now - start) / 1000;
        this.draw(ctx, o.width, o.height, Math.min(t, o.seconds), o.seconds);
        const edge = Math.min(t, o.seconds - t);
        this.veil.style.opacity = String(Math.max(0, Math.min(1, 1 - edge / Math.max(0.01, o.fade))));
        if (t >= o.seconds) {
          this.finish(resolve);
          return;
        }
        this.frame = requestAnimationFrame(tick);
      };
      this.frame = requestAnimationFrame(tick);
    });
  }

  private finish(resolve: () => void): void {
    this.veil.style.opacity = "1";
    if (!this.options.hold) this.root.style.display = "none";
    resolve();
  }

  /** Fade the held black away over `seconds` and hide the scene. */
  release(seconds = 0.5): void {
    const root = this.root;
    root.style.background = "transparent";
    this.canvas.style.display = "none";
    this.veil.style.transition = `opacity ${seconds}s linear`;
    requestAnimationFrame(() => {
      this.veil.style.opacity = "0";
    });
    setTimeout(
      () => {
        root.style.display = "none";
        root.style.background = "#000";
        this.canvas.style.display = "";
        this.veil.style.transition = "";
        this.veil.style.opacity = "1";
      },
      seconds * 1000 + 50,
    );
  }

  dispose(): void {
    cancelAnimationFrame(this.frame);
    this.root.remove();
  }
}
