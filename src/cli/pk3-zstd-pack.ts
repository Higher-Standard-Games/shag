/** Writes pk3s with Zstandard files, for `npm run tools:pk3-zstd` (pk3-zstd.ts) and games' release builds. */

import * as zlib from "node:zlib";
import { openPackageZip, ZSTD_METHOD } from "../engine/loader/pk3/PackageZip";

/** The project's Node type definitions predate these. */
const node = zlib as unknown as {
  constants: { ZSTD_c_compressionLevel: number };
  zstdCompress?: (
    data: Uint8Array,
    options: { params: Record<number, number> },
    done: (error: Error | null, packed: Buffer) => void,
  ) => void;
  crc32(data: Uint8Array): number;
};

const STORED = 0;
const DEFLATED = 8;
/** The oldest date a zip can hold: the same files always give the same package. */
const DATE = (1 << 5) | 1;
const UTF8_NAMES = 0x0800;

export interface PackFile {
  name: string;
  data: Uint8Array;
  method?: "store" | "deflate" | "zstd";
}

function zstd(data: Uint8Array, level: number): Promise<Uint8Array> {
  const { zstdCompress } = node;
  if (!zstdCompress) throw new Error("Zstandard needs Node 22.15 or later");
  return new Promise((resolve, reject) => {
    zstdCompress(data, { params: { [node.constants.ZSTD_c_compressionLevel]: level } }, (error, packed) =>
      error ? reject(error) : resolve(new Uint8Array(packed)),
    );
  });
}

/** Write `files` as a pk3, each with its method (Zstandard unless it says otherwise). */
export async function writePk3(files: readonly PackFile[], level = 19): Promise<Uint8Array<ArrayBuffer>> {
  const body: Uint8Array[] = [];
  const directory: Uint8Array[] = [];
  let offset = 0;
  for (const { name, data, method = "zstd" } of files) {
    const packed =
      method === "zstd"
        ? await zstd(data, level)
        : method === "deflate"
          ? new Uint8Array(zlib.deflateRawSync(data, { level: 9 }))
          : data;
    const path = new TextEncoder().encode(name);
    // The fields both headers share, from "version needed" to "extra length"
    const shared = new Uint8Array(26);
    const view = new DataView(shared.buffer);
    view.setUint16(0, method === "zstd" ? 63 : 20, true);
    view.setUint16(2, UTF8_NAMES, true);
    view.setUint16(4, method === "zstd" ? ZSTD_METHOD : method === "deflate" ? DEFLATED : STORED, true);
    view.setUint16(8, DATE, true);
    view.setUint32(10, node.crc32(data), true);
    view.setUint32(14, packed.length, true);
    view.setUint32(18, data.length, true);
    view.setUint16(22, path.length, true);
    const rest = new Uint8Array(14);
    new DataView(rest.buffer).setUint32(10, offset, true);
    body.push(Uint8Array.of(0x50, 0x4b, 3, 4), shared, path, packed);
    directory.push(Uint8Array.of(0x50, 0x4b, 1, 2, 63, 0), shared, rest, path);
    offset += 30 + path.length + packed.length;
  }
  const directorySize = directory.reduce((sum, part) => sum + part.length, 0);
  const end = new Uint8Array(22);
  const view = new DataView(end.buffer);
  end.set([0x50, 0x4b, 5, 6]);
  view.setUint16(8, files.length, true);
  view.setUint16(10, files.length, true);
  view.setUint32(12, directorySize, true);
  view.setUint32(16, offset, true);
  const pk3 = new Uint8Array(offset + directorySize + end.length);
  let at = 0;
  for (const part of [...body, ...directory, end]) {
    pk3.set(part, at);
    at += part.length;
  }
  return pk3;
}

/**
 * `pk3` with every file packed by Zstandard, read back to check it. `keep` can leave files out.
 */
export async function repackPk3(
  pk3: ArrayBuffer,
  { level = 19, keep = () => true }: { level?: number; keep?: (name: string) => boolean } = {},
): Promise<Uint8Array<ArrayBuffer>> {
  const zip = await openPackageZip(pk3);
  const files: PackFile[] = [];
  for (const entry of Object.values(zip.files)) {
    if (!entry.dir && keep(entry.name)) files.push({ name: entry.name, data: await entry.async("uint8array") });
  }
  const packed = await writePk3(files, level);
  const check = await openPackageZip(packed.buffer);
  for (const { name, data } of files) {
    const read = await check.file(name)?.async("uint8array");
    if (!read || Buffer.compare(read, data) !== 0) throw new Error(`${name} does not read back the same`);
  }
  return packed;
}
