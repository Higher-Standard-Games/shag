/**
 * Unpacks the Zstandard files of a pk3 (PackageZip): with zlib in Node, else
 * with the WebAssembly decoder Babylon's KTX2 loader already ships, in a worker
 * for large files so a map streaming in does not hold up a frame. Nothing here
 * is fetched or started until a package holds such a file.
 */

import { unpackZstd } from "./ZstdWasm";
import type { ZstdReply, ZstdRequest } from "./ZstdWorker";

/** Smaller files unpack in about a millisecond, less than the trip to a worker. */
const WORKER_SIZE = 1024 * 1024;

type Bytes = Uint8Array<ArrayBuffer>;
type NodeZlib = { zstdDecompressSync?: (data: Uint8Array, options?: { maxOutputLength?: number }) => Uint8Array };

/** Node's zlib from 22.15 on; undefined in a browser and in older versions. */
function nodeZstd(): NodeZlib["zstdDecompressSync"] {
  if (typeof process === "undefined") return undefined;
  const { getBuiltinModule } = process as unknown as { getBuiltinModule?: (id: string) => NodeZlib };
  return getBuiltinModule?.("node:zlib")?.zstdDecompressSync;
}

let compiled: Promise<WebAssembly.Module> | null = null;

/** The decoder, fetched once; a failed fetch is tried again by the next file. */
function decoderModule(): Promise<WebAssembly.Module> {
  compiled ??= (async () => {
    // Not a `?url` import: the servers' esbuild bundles hold this module too
    const url = new URL("@babylonjs/ktx2decoder/wasm/zstddec.wasm", import.meta.url);
    const response = await fetch(url);
    if (!response.ok) throw new Error(`Could not load the Zstandard decoder: HTTP ${response.status}`);
    return WebAssembly.compile(await response.arrayBuffer());
  })().catch((error) => {
    compiled = null;
    throw error;
  });
  return compiled;
}

interface Waiting {
  resolve(bytes: Bytes): void;
  reject(error: Error): void;
}

let worker: Worker | null = null;
/** Set once a worker could not run here: later files unpack on this thread. */
let workerFailed = false;
let nextId = 0;
const waiting = new Map<number, Waiting>();

class WorkerUnavailableError extends Error {}

function startWorker(): Worker {
  const started = new Worker(new URL("./ZstdWorker.ts", import.meta.url), { type: "module" });
  started.onmessage = ({ data }: MessageEvent<ZstdReply>) => {
    const call = waiting.get(data.id);
    waiting.delete(data.id);
    if ("bytes" in data) call?.resolve(data.bytes);
    else call?.reject(new Error(data.error));
  };
  const failed = () => {
    workerFailed = true;
    started.terminate();
    worker = null;
    const calls = [...waiting.values()];
    waiting.clear();
    for (const call of calls) call.reject(new WorkerUnavailableError("Zstandard worker failed"));
  };
  started.onerror = failed;
  started.onmessageerror = failed;
  return started;
}

function unpackInWorker(module: WebAssembly.Module, packed: Uint8Array, size: number): Promise<Bytes> {
  return new Promise((resolve, reject) => {
    const id = ++nextId;
    try {
      worker ??= startWorker();
      waiting.set(id, { resolve, reject });
      const request: ZstdRequest = { id, module, packed, size };
      worker.postMessage(request);
    } catch (error) {
      waiting.delete(id);
      workerFailed = true;
      reject(new WorkerUnavailableError(String(error)));
    }
  });
}

/** `packed` (one Zstandard file) unpacked to `size` bytes; `name` is for the error. */
export async function decompressZstd(packed: Uint8Array, size: number, name: string): Promise<Bytes> {
  if (size === 0) return new Uint8Array(0);
  try {
    const node = nodeZstd();
    if (node) {
      const bytes = node(packed, { maxOutputLength: size });
      if (bytes.length !== size) throw new Error("damaged Zstandard data");
      // Not Node's shared pool, nor a view into a larger buffer
      return new Uint8Array(bytes);
    }
    const module = await decoderModule();
    if (size >= WORKER_SIZE && typeof Worker === "function" && !workerFailed) {
      try {
        return await unpackInWorker(module, packed, size);
      } catch (error) {
        if (!(error instanceof WorkerUnavailableError)) throw error;
      }
    }
    return await unpackZstd(module, packed, size);
  } catch (error) {
    throw new Error(`Could not unpack ${name}: ${error instanceof Error ? error.message : String(error)}`);
  }
}
