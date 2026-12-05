/**
 * blockmap: compile a box map (JSON, see MapSpec.ts `BlockMap`, or Q3 `.map`
 * source with axis-aligned brushes, see MapReader.ts) to a Quake 3 IBSP that
 * SHAG loads, with baked lightmaps, light grid and collision.
 *
 *   blockmap build <map.json|map.map> [out.bsp]   compile; out defaults to <name>.bsp
 *   blockmap info <map.json|map.map>              count boxes, lights and textures
 *
 * Run from the SHAG root: `npm run tools:blockmap -- build my.json`. The
 * paths resolve against the current folder.
 */

import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { compileBlockMap } from "./BspWriter";
import { readMapSource } from "./MapReader";
import type { BlockMap } from "./MapSpec";

function usage(): never {
  throw new Error("Usage: blockmap build <map.json|map.map> [out.bsp] | blockmap info <map.json|map.map>");
}

async function readMap(file: string): Promise<BlockMap> {
  if (file.endsWith(".map")) return readMapSource(await readFile(file, "utf8"), { name: path.basename(file, ".map") });
  const map = JSON.parse(await readFile(file, "utf8")) as BlockMap;
  if (!map.name || !Array.isArray(map.boxes) || !map.lighting) throw new Error(`${file} is not a block map`);
  map.entities ??= [];
  map.luxelSize ??= 8;
  map.gridSize ??= [64, 64, 64];
  map.textureScale ??= 64;
  map.title ??= map.name;
  return map;
}

async function main(): Promise<void> {
  const [command, input, output] = process.argv.slice(2).filter((arg) => arg !== "--");
  if (!command || !input) usage();
  const map = await readMap(input);
  if (command === "info") {
    const textures = new Set(map.boxes.flatMap((box) => [box.textures.top, box.textures.side, box.textures.bottom]));
    textures.delete(undefined);
    console.log(
      `${map.name}: ${map.boxes.length} boxes, ${map.shapes?.length ?? 0} shapes, ${map.lighting.points.length} lights, ${textures.size} textures, ` +
        `${map.entities.length} entities`,
    );
    return;
  }
  if (command !== "build") usage();
  const started = performance.now();
  const bsp = compileBlockMap(map);
  const out = output ?? path.join(path.dirname(input), `${map.name}.bsp`);
  await writeFile(out, bsp.bytes);
  const seconds = ((performance.now() - started) / 1000).toFixed(2);
  console.log(
    `[blockmap] ${out}: ${bsp.stats.faces} faces, ${bsp.stats.lightmaps} lightmaps, ` +
      `${bsp.stats.lightVols} light grid points, ${seconds} s`,
  );
}

main().catch((error) => {
  console.error(`[blockmap] ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
