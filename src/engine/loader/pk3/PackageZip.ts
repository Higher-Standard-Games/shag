/**
 * Opens a pk3's bytes as a JSZip archive.
 *
 * JSZip reads stored and deflated files. A pk3 whose files are packed with
 * Zstandard (zip method 93: smaller, and faster to unpack) opens here too. An
 * archive without such files goes to JSZip as it is.
 *
 * In an archive with them, `file.async(type)` unpacks a Zstandard file like
 * any other. Read only: such an archive cannot be written again with
 * `generateAsync`, and `nodeStream` gives the packed bytes.
 */

import JSZip from "jszip";
import { decompressZstd } from "./ZstdDecoder";

const END_OF_DIRECTORY = 0x06054b50;
const DIRECTORY_ENTRY = 0x02014b50;
const STORED = 0;
export const ZSTD_METHOD = 93;
/** The end-of-directory record and the longest comment it may carry. */
const END_SIZE = 22;
const END_SEARCH = END_SIZE + 0xffff;

interface ZstdEntry {
  /** The entry's record in the central directory. */
  at: number;
  compressed: number;
  uncompressed: number;
}

/**
 * The central directory's Zstandard entries. Empty for anything this does not
 * follow (zip64, a damaged directory): JSZip then says
 * what is wrong with it.
 */
function zstdEntries(view: DataView): ZstdEntry[] {
  const found: ZstdEntry[] = [];
  let end = -1;
  for (let i = view.byteLength - END_SIZE; i >= Math.max(0, view.byteLength - END_SEARCH); i--) {
    if (view.getUint32(i, true) === END_OF_DIRECTORY) {
      end = i;
      break;
    }
  }
  if (end < 0) return found;
  const count = view.getUint16(end + 10, true);
  let at = view.getUint32(end + 16, true);
  for (let n = 0; n < count; n++) {
    if (at + 46 > view.byteLength || view.getUint32(at, true) !== DIRECTORY_ENTRY) return [];
    if (view.getUint16(at + 10, true) === ZSTD_METHOD) {
      found.push({ at, compressed: view.getUint32(at + 20, true), uncompressed: view.getUint32(at + 24, true) });
    }
    at += 46 + view.getUint16(at + 28, true) + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
  }
  return found;
}

/** Open a package; rejects as `JSZip.loadAsync` does. */
export function openPackageZip(bytes: ArrayBuffer): Promise<JSZip> {
  const plain = Object.prototype.toString.call(bytes) === "[object ArrayBuffer]";
  const entries = plain ? zstdEntries(new DataView(bytes)) : [];
  return entries.length === 0 ? JSZip.loadAsync(bytes) : openZstd(bytes, entries);
}

async function openZstd(bytes: ArrayBuffer, entries: ZstdEntry[]): Promise<JSZip> {
  // JSZip gets a copy whose directory calls the Zstandard files stored, so it
  // hands their packed bytes over; the caller's bytes keep their checksum.
  const copy = bytes.slice(0);
  const view = new DataView(copy);
  for (const entry of entries) {
    view.setUint16(entry.at + 10, STORED, true);
    view.setUint32(entry.at + 24, entry.compressed, true);
  }
  const zip = await JSZip.loadAsync(copy);
  const decoder = new TextDecoder();
  for (const entry of entries) {
    const start = entry.at + 46;
    const name = decoder.decode(new Uint8Array(copy, start, view.getUint16(entry.at + 28, true)));
    const file = zip.files[name];
    if (!file) throw new Error(`Unsupported name for a Zstandard file: ${name}`);
    unpackOnRead(file, entry.uncompressed);
  }
  return zip;
}

/** Make `file.async` unpack the Zstandard frame JSZip holds for it. */
function unpackOnRead(file: JSZip.JSZipObject, size: number): void {
  const packed = file.async.bind(file);
  const read = async (type: JSZip.OutputType, onUpdate?: JSZip.OnUpdateCallback): Promise<unknown> => {
    const bytes = await decompressZstd(await packed("uint8array", onUpdate), size, file.name);
    if (type === "arraybuffer") return bytes.buffer;
    if (type === "uint8array") return bytes;
    // JSZip converts to its other types, as for a file it unpacked itself
    return new JSZip().file("file", bytes).file("file")!.async(type);
  };
  file.async = read as typeof file.async;
}
