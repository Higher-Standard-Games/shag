/**
 * pixelgen: generate pixel-art content from seeds and palettes.
 *
 *   pixelgen palettes [--out dir]                       swatches of every built-in palette
 *   pixelgen chars [--seed N] [--count N] [--palette p] characters: sheets, villager rows, gallery
 *   pixelgen tiles [--seed N] [--palette p]              tilesets with transitions, and their gallery
 *   pixelgen props [--seed N] [--palette p]              trees, bushes, lanterns, fences, crates
 *   pixelgen bake <model.glb> [--size px] [--palette p]  3D model to 8-direction sprite sheet (needs the dev server)
 *
 * Output goes to <out> (default public/data/<game>/gen/, the game being the
 * folder SHAG_APP names, or public/data/gen/ without one), each command in
 * its own folder, with a `*-preview.png` scaled up for looking at. Run from
 * the game folder: `npm run pixelgen -- chars --seed 7`. Paths resolve against
 * the SHAG root.
 */

import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { seededRandom } from "../../engine/core/Random";
import { type Args, parseArgs } from "./args";
import { bakeModel, modelUrl } from "./Bake";
import { drawCharacter, drawVillagerRows, FRAME_H, FRAME_W, rollGenes } from "./Characters";
import { PALETTES, paletteByName, type Rgb } from "./Palette";
import { PixelImage, sheet, swatches } from "./PixelImage";
import { drawProp, PROP_KINDS } from "./Props";
import { demoField, MATERIALS, materialTile, TILE, TRANSITIONS, transitionSet } from "./Tiles";

export const PREVIEW_BACKGROUND: Rgb = [58, 52, 74];

export async function save(dir: string, name: string, image: PixelImage, preview = 0): Promise<void> {
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, name), image.toPng());
  if (preview > 0)
    await writeFile(
      path.join(dir, name.replace(/\.png$/, "-preview.png")),
      image.flatten(PREVIEW_BACKGROUND).scaled(preview).toPng(),
    );
}

async function palettes(out: string): Promise<void> {
  const names = [...Object.keys(PALETTES), "seed1", "seed2", "seed3"];
  for (const name of names)
    await save(path.join(out, "palettes"), `${name}.png`, swatches(paletteByName(name).ramps), 4);
  console.log(`[pixelgen] palettes: ${names.join(", ")}`);
}

async function chars(out: string, options: Map<string, string>): Promise<void> {
  const seed = Number(options.get("seed") ?? 1);
  const count = Number(options.get("count") ?? 16);
  const palette = paletteByName(options.get("palette") ?? "village");
  const rand = seededRandom(seed);
  const characters = Array.from({ length: count }, (_, i) => rollGenes(seed * 1000 + i, rand));
  const dir = path.join(out, "characters");
  const sheets = characters.map((genes) => drawCharacter(genes, palette));
  await save(dir, "characters.png", sheet(sheets, 4, FRAME_W * 4, FRAME_H * 4, 4), 3);
  await save(dir, "villagers.png", drawVillagerRows(characters, palette));
  // Gallery: everyone facing the view, standing
  const fronts = sheets.map((s) => {
    const cell = new PixelImage(FRAME_W, FRAME_H);
    for (let y = 0; y < FRAME_H; y++)
      for (let x = 0; x < FRAME_W; x++) if (s.alpha(x, y) >= 128) cell.set(x, y, s.get(x, y));
    return cell;
  });
  await save(dir, "gallery.png", sheet(fronts, 8, FRAME_W, FRAME_H, 2), 6);
  await mkdir(dir, { recursive: true });
  await writeFile(
    path.join(dir, "characters.json"),
    `${JSON.stringify({ palette: palette.name, characters }, null, 2)}\n`,
  );
  console.log(`[pixelgen] ${count} characters (seed ${seed}, palette ${palette.name}) -> ${dir}`);
}

async function tiles(out: string, options: Map<string, string>): Promise<void> {
  const seed = Number(options.get("seed") ?? 1);
  const palette = paletteByName(options.get("palette") ?? "village");
  const dir = path.join(out, "tiles");
  // Materials: four variants of each, one row per material
  const names = Object.keys(MATERIALS);
  const materials = names.flatMap((name, row) =>
    [0, 1, 2, 3].map((variant) => materialTile(name, palette, seed * 100 + row * 10 + variant)),
  );
  await save(dir, "materials.png", sheet(materials, 4, TILE, TILE), 4);
  const demos: PixelImage[] = [];
  for (const [i, spec] of TRANSITIONS.entries()) {
    const set = transitionSet(spec, palette, seed * 100 + i);
    const name = `${spec.upper}-on-${spec.lower}`;
    await save(dir, `${name}.png`, sheet(set, 4, TILE, TILE), 4);
    demos.push(demoField(set, 12, 8, seed + i * 7));
  }
  await save(dir, "transitions-demo.png", sheet(demos, 2, 12 * TILE, 8 * TILE, 4), 2);
  console.log(`[pixelgen] ${names.length} materials, ${TRANSITIONS.length} transition sets (seed ${seed}) -> ${dir}`);
}

async function props(out: string, options: Map<string, string>): Promise<void> {
  const seed = Number(options.get("seed") ?? 1);
  const palette = paletteByName(options.get("palette") ?? "village");
  const variants = Number(options.get("count") ?? 6);
  const dir = path.join(out, "props");
  const rows: PixelImage[] = [];
  for (const [k, kind] of Object.keys(PROP_KINDS).entries()) {
    const images = Array.from({ length: variants }, (_, i) => drawProp(kind, palette, seed * 1000 + k * 100 + i));
    const w = images[0].width;
    const h = images[0].height;
    const row = sheet(images, variants, w, h, 2);
    await save(dir, `${kind}.png`, sheet(images, variants, w, h));
    rows.push(row);
  }
  // Gallery: every kind's row, bottom-aligned on one strip each
  const width = Math.max(...rows.map((r) => r.width));
  const height = rows.reduce((sum, r) => sum + r.height + 4, 0);
  const gallery = new PixelImage(width, height);
  let y = 0;
  for (const row of rows) {
    gallery.blit(row, 0, y);
    y += row.height + 4;
  }
  await save(dir, "gallery.png", gallery, 3);
  console.log(`[pixelgen] ${Object.keys(PROP_KINDS).length} prop kinds x ${variants} (seed ${seed}) -> ${dir}`);
}

async function bake(out: string, args: Args): Promise<void> {
  const model = args.positional[0];
  if (!model) throw new Error("Usage: pixelgen bake <model.glb under public/, or /data/... URL> [options]");
  const o = args.options;
  const settings = {
    model: await modelUrl(model),
    clip: o.get("clip") ?? "",
    size: Number(o.get("size") ?? 48),
    directions: Number(o.get("dirs") ?? 8),
    frames: Number(o.get("frames") ?? 6),
    elevation: Number(o.get("elevation") ?? 30),
    supersample: Number(o.get("supersample") ?? 4),
    dither: Number(o.get("dither") ?? 0),
    outline: o.get("outline") !== "0",
    palette: paletteByName(o.get("palette") ?? "village"),
    port: Number(o.get("port") ?? 3124),
  };
  const started = performance.now();
  const { sheet: baked, clip, clips } = await bakeModel(settings);
  const name = path.basename(model).replace(/\.glb$/, "");
  const suffix = o.get("name") ?? `${name}${clip && clip !== "none" ? `-${clip}` : ""}`;
  const dir = path.join(out, "baked");
  await save(dir, `${suffix}.png`, baked, 3);
  await writeFile(
    path.join(dir, `${suffix}.json`),
    `${JSON.stringify({ model: settings.model, clip, clips, frameWidth: settings.size, frameHeight: settings.size, columns: settings.frames, rows: settings.directions, palette: settings.palette.name, elevation: settings.elevation }, null, 2)}\n`,
  );
  const seconds = ((performance.now() - started) / 1000).toFixed(1);
  console.log(
    `[pixelgen] baked ${model} clip "${clip}" (${settings.directions} x ${settings.frames}, ${settings.size}px) in ${seconds} s -> ${dir}; clips: ${clips.join(", ")}`,
  );
}

export const COMMANDS: Record<string, (out: string, args: Args) => Promise<void>> = {
  palettes: (out) => palettes(out),
  chars: (out, args) => chars(out, args.options),
  tiles: (out, args) => tiles(out, args.options),
  props: (out, args) => props(out, args.options),
  bake: (out, args) => bake(out, args),
};

/** public/data/<game>/gen for the game SHAG_APP selects (the folder name), else public/data/gen. */
function defaultOut(): string {
  const app = process.env.SHAG_APP;
  return app ? path.join("public/data", path.basename(path.resolve(app)), "gen") : "public/data/gen";
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const out = args.options.get("out") ?? defaultOut();
  const run = COMMANDS[args.command];
  if (!run) throw new Error(`Usage: pixelgen ${Object.keys(COMMANDS).join(" | ")} [options] (see the file header)`);
  await run(out, args);
}

main().catch((error) => {
  console.error(`[pixelgen] ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
