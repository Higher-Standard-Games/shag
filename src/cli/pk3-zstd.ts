/**
 * Pack a pk3 smaller for a release, with Zstandard in place of deflate:
 *
 *   npm run tools:pk3-zstd -- <in.pk3> <out.pk3> [--level 19]
 *
 * SHAG's loader reads both (engine/loader/pk3/PackageZip); other zip readers
 * may not know Zstandard (method 93), so keep the original as the source.
 * Regenerate the index afterwards (`npm run tools:manifest`): it holds each
 * package's checksum. Needs Node 22.15 or later.
 */

import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { repackPk3 } from "./pk3-zstd-pack";

async function main(args: string[]): Promise<void> {
  const at = args.indexOf("--level");
  const level = at < 0 ? 19 : Number(args.splice(at, 2)[1]);
  const [from, to] = args.filter((arg) => arg !== "--");
  if (!from || !to || !(level >= 1 && level <= 22)) {
    throw new Error("Usage: npm run tools:pk3-zstd -- <in.pk3> <out.pk3> [--level 1..22]");
  }
  const source = Uint8Array.from(await readFile(from));
  const packed = await repackPk3(source.buffer, { level });
  await writeFile(to, packed);
  console.log(`[pk3-zstd] ${path.basename(to)}: ${source.length} bytes, now ${packed.length}`);
}

await main(process.argv.slice(2));
