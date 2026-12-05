// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FogOfWar } from "../FogOfWar";
import { MapOverlay } from "../MapOverlay";
import { Minimap } from "../Minimap";

/** A 2D context that remembers every fill and stroke style it was given. */
function fakeContext() {
  const styles: string[] = [];
  const fonts: string[] = [];
  const target: Record<string, unknown> = {
    createImageData: (w: number, h: number) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
    measureText: (text: string) => ({ width: text.length * 8 }),
    createRadialGradient: () => ({ addColorStop: () => {} }),
  };
  const ctx = new Proxy(target, {
    get: (t, key: string) => (key in t ? t[key] : () => {}),
    set: (t, key: string, value) => {
      if ((key === "fillStyle" || key === "strokeStyle") && typeof value === "string") styles.push(value);
      if (key === "font") fonts.push(value);
      t[key] = value;
      return true;
    },
  });
  return { ctx, styles, fonts };
}

let fake: ReturnType<typeof fakeContext>;
beforeEach(() => {
  fake = fakeContext();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(fake.ctx as never);
});
afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

/** An image that reports itself loaded, so `draw` paints the sheet. */
function sheet(): HTMLImageElement {
  const image = new Image();
  Object.defineProperty(image, "complete", { value: true });
  Object.defineProperty(image, "naturalWidth", { value: 100 });
  Object.defineProperty(image, "naturalHeight", { value: 80 });
  return image;
}

describe("MapOverlay colours and font", () => {
  it("draws with neutral defaults and the browser's monospace when nothing is set", () => {
    const fog = new FogOfWar(10, 8);
    fog.revealRect(0, 0, 10, 8);
    const overlay = new MapOverlay({ image: sheet(), fog, cellSize: 10, title: "Map" });
    overlay.labels = [{ text: "North", x: 50, y: 40, style: "district" }];
    overlay.draw();
    expect(fake.styles).toContain("#16181c");
    expect(fake.styles).toContain("#eeeeee");
    expect(fake.fonts.some((f) => f.endsWith("ui-monospace, monospace"))).toBe(true);
    overlay.dispose();
  });

  it("uses a game's colours and font over the theme's", () => {
    const fog = new FogOfWar(10, 8);
    fog.revealRect(0, 0, 10, 8);
    const overlay = new MapOverlay({
      image: sheet(),
      fog,
      cellSize: 10,
      title: "Map",
      theme: "paper",
      font: '"Game Font"',
      colors: { panel: "#2a1d13", district: "#34261c", mission: "#be281e", bar: "rgb(1, 2, 3)" },
    });
    overlay.labels = [{ text: "North", x: 50, y: 40, style: "district" }];
    overlay.missions = [{ x: 30, y: 30, text: "Here", tracked: true }];
    overlay.draw();
    expect(fake.styles).toContain("#2a1d13");
    expect(fake.styles).toContain("#34261c");
    expect(fake.styles).toContain("#be281e");
    // A colour not given keeps the paper theme's default
    expect(fake.styles).toContain("#f0f0ec");
    expect(fake.fonts.every((f) => f.includes('"Game Font"'))).toBe(true);
    const bar = overlay.root.querySelector("div") as HTMLDivElement;
    expect(bar.style.background).toBe("rgb(1, 2, 3)");
    overlay.dispose();
  });
});

describe("Minimap colours", () => {
  it("uses a game's colours over the neutral defaults", () => {
    const fog = new FogOfWar(10, 8);
    fog.revealRect(0, 0, 10, 8);
    const minimap = new Minimap({ image: sheet(), fog, cellSize: 10, colors: { rim: "#5b4431" } });
    minimap.visible = true;
    minimap.draw({ x: 50, y: 40, camera: 0 });
    expect(fake.styles).toContain("#5b4431");
    expect(fake.styles).toContain("#6a6e76");
    minimap.dispose();
  });
});
