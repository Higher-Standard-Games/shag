// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FogOfWar } from "../FogOfWar";
import { MapOverlay } from "../MapOverlay";

/** Pixels a letter is wide in the fake context. */
const LETTER = 8;

let texts: { text: string; x: number }[];

beforeEach(() => {
  texts = [];
  const target: Record<string, unknown> = {
    createImageData: (w: number, h: number) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
    measureText: (text: string) => ({ width: text.length * LETTER }),
    createRadialGradient: () => ({ addColorStop: () => {} }),
    fillText: (text: string, x: number) => texts.push({ text, x }),
  };
  const ctx = new Proxy(target, {
    get: (t, key: string) => (key in t ? t[key] : () => {}),
    set: (t, key: string, value) => {
      t[key] = value;
      return true;
    },
  });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx as never);
});
afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

/** Where the mission's text starts and the canvas's width, for a mission at `x` on a 100 wide sheet. */
function drawAt(x: number, text: string, fitMissionText?: boolean): { start: number; screen: number } {
  const image = new Image();
  Object.defineProperty(image, "complete", { value: true });
  Object.defineProperty(image, "naturalWidth", { value: 100 });
  Object.defineProperty(image, "naturalHeight", { value: 40 });
  const fog = new FogOfWar(10, 4);
  const overlay = new MapOverlay({ image, fog, cellSize: 10, title: "Map", fitMissionText });
  const canvas = overlay.root.querySelector("canvas") as HTMLCanvasElement;
  Object.defineProperty(canvas, "clientWidth", { value: 800 });
  Object.defineProperty(canvas, "clientHeight", { value: 400 });
  overlay.missions = [{ x, y: 20, text, tracked: true }];
  texts = [];
  overlay.draw();
  const screen = canvas.width;
  overlay.dispose();
  const drawn = texts.find((t) => t.text === text);
  if (!drawn) throw new Error("the mission's text was not drawn");
  return { start: drawn.x, screen };
}

describe("MapOverlay mission text", () => {
  const text = "Find the man by the church";
  const width = text.length * LETTER;

  it("runs past the right edge by default, as it always has", () => {
    const { start, screen } = drawAt(95, text);
    expect(start + width).toBeGreaterThan(screen);
  });

  it("goes to the left of the ring with fitMissionText", () => {
    const plain = drawAt(95, text);
    const fitted = drawAt(95, text, true);
    expect(fitted.start).toBeGreaterThan(0);
    expect(fitted.start + width).toBeLessThan(plain.start);
  });

  it("stays to the right where it fits", () => {
    expect(drawAt(20, text, true)).toEqual(drawAt(20, text));
  });

  it("ends at the right edge where neither side has room", () => {
    const long = "x".repeat(80);
    const { start, screen } = drawAt(50, long, true);
    expect(start).toBeGreaterThan(0);
    expect(start + long.length * LETTER).toBeLessThan(screen);
  });
});
