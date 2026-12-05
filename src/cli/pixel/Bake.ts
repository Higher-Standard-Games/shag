/**
 * Sprite baker, Node half: starts a private Vite server on SHAG's config,
 * drives `bake/bake.html` in headless Chromium (Playwright) to render a .glb
 * from every direction and animation frame, then turns the frames into
 * pixel art: downsample (alpha by coverage, colour by mean of the covered
 * samples), snap to the palette with optional ordered dither, outline, and
 * lay out as a sheet (rows = directions, columns = frames).
 */

import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { colorsOf, type Palette, type Rgb, rampOf } from "./Palette";
import { PixelImage } from "./PixelImage";

export interface BakeSettings {
  /** URL path the dev server serves the model at, or a file under public/. */
  model: string;
  clip: string;
  size: number;
  directions: number;
  frames: number;
  elevation: number;
  supersample: number;
  dither: number;
  outline: boolean;
  palette: Palette;
  port: number;
}

/** The slice of Playwright's API the baker uses (Playwright is the environment's, not a SHAG dependency). */
interface Page {
  on(event: "console", listener: (message: { text(): string }) => void): void;
  on(event: "pageerror", listener: (error: Error) => void): void;
  goto(url: string): Promise<unknown>;
  waitForFunction(fn: () => boolean, arg: null, options: { timeout: number }): Promise<unknown>;
  evaluate<T, A>(fn: (arg: A) => Promise<T>, arg: A): Promise<T>;
}
interface Chromium {
  launch(options: { args: string[] }): Promise<{ newPage(): Promise<Page>; close(): Promise<void> }>;
}

interface BakeResult {
  width: number;
  height: number;
  clip: string;
  clips: string[];
  frames: string[];
}

/** Box-downsample a supersampled frame: coverage >= half is opaque, colour = mean of opaque samples. */
export function downsample(source: PixelImage, factor: number): PixelImage {
  const out = new PixelImage(Math.floor(source.width / factor), Math.floor(source.height / factor));
  for (let y = 0; y < out.height; y++)
    for (let x = 0; x < out.width; x++) {
      let covered = 0;
      const sum = [0, 0, 0];
      for (let j = 0; j < factor; j++)
        for (let i = 0; i < factor; i++) {
          const sx = x * factor + i;
          const sy = y * factor + j;
          if (source.alpha(sx, sy) < 128) continue;
          const c = source.get(sx, sy);
          sum[0] += c[0];
          sum[1] += c[1];
          sum[2] += c[2];
          covered++;
        }
      if (covered * 2 >= factor * factor) out.set(x, y, sum.map((v) => Math.round(v / covered)) as Rgb);
    }
  return out;
}

/** The bake page as the dev server serves it: its path from the SHAG root, wherever this tool sits. */
function bakePage(): string {
  const file = fileURLToPath(new URL("./bake/bake.html", import.meta.url));
  return path.relative(path.resolve("."), file).split(path.sep).join("/");
}

export async function bakeModel(settings: BakeSettings): Promise<{ sheet: PixelImage; clip: string; clips: string[] }> {
  // Loaded by Node itself, not through vite-node's transform
  const { chromium } = createRequire(import.meta.url)("playwright") as { chromium: Chromium };
  // Its own Vite process: a second in-process server would share vite-node's module graph
  const server = spawn(
    process.execPath,
    ["node_modules/vite/bin/vite.js", "--port", String(settings.port), "--strictPort"],
    {
      stdio: ["ignore", "pipe", "pipe"],
      env: process.env,
    },
  );
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Vite did not start in 60 s")), 60000);
    server.stdout?.on("data", (chunk: Buffer) => {
      if (chunk.toString().includes("Local:")) {
        clearTimeout(timer);
        resolve();
      }
    });
    server.on("exit", (code) => reject(new Error(`Vite exited (${code})`)));
  });
  const browser = await chromium.launch({
    args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"],
  });
  try {
    const page = await browser.newPage();
    page.on("console", (message) => {
      if (message.text().startsWith("[bake]")) console.log(message.text());
    });
    page.on("pageerror", (error) => console.error(`[bake] page: ${error.message}`));
    await page.goto(`http://localhost:${settings.port}/${bakePage()}`);
    await page.waitForFunction(() => (window as unknown as { bakeReady?: boolean }).bakeReady === true, null, {
      timeout: 300000,
    });
    const result = (await page.evaluate(
      (options: unknown) => (window as unknown as { bake: (o: unknown) => Promise<unknown> }).bake(options),
      {
        url: settings.model,
        clip: settings.clip,
        size: settings.size,
        directions: settings.directions,
        frames: settings.frames,
        elevation: settings.elevation,
        supersample: settings.supersample,
      },
    )) as BakeResult;

    const colors = colorsOf(settings.palette);
    const ink = rampOf(settings.palette, "outline")[0];
    const cell = settings.size;
    const sheet = new PixelImage(cell * settings.frames, cell * settings.directions);
    result.frames.forEach((base64, index) => {
      const raw = new PixelImage(result.width, result.height, new Uint8Array(Buffer.from(base64, "base64")));
      const frame = downsample(raw, settings.supersample);
      frame.quantize(colors, settings.dither);
      if (settings.outline) frame.outline(ink);
      sheet.blit(frame, (index % settings.frames) * cell, Math.floor(index / settings.frames) * cell);
    });
    return { sheet, clip: result.clip, clips: result.clips };
  } finally {
    await browser.close();
    server.kill();
  }
}

/** A model path on disk (under public/) as the URL the dev server serves it at. */
export async function modelUrl(model: string): Promise<string> {
  if (model.startsWith("/")) return model;
  const file = path.resolve(model);
  await readFile(file); // fail early when it is missing
  const publicDir = path.resolve("public");
  if (!file.startsWith(publicDir + path.sep))
    throw new Error(`${model} is not under public/ (run npm run media first)`);
  return `/${path.relative(publicDir, file).split(path.sep).join("/")}`;
}
