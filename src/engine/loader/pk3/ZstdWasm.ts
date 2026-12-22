/** One Zstandard frame unpacked by the zstddec module Babylon's KTX2 decoder ships. */

interface ZstdExports {
  memory: WebAssembly.Memory;
  malloc(size: number): number;
  ZSTD_isError(code: number): number;
  ZSTD_decompress(target: number, targetSize: number, source: number, sourceSize: number): number;
}

/**
 * `packed` unpacked to exactly `size` bytes, or an error. Each call has a
 * module instance of its own: a map unpacks to hundreds of megabytes, and
 * WebAssembly memory never shrinks, so it goes with the instance.
 */
export async function unpackZstd(
  module: WebAssembly.Module,
  packed: Uint8Array,
  size: number,
): Promise<Uint8Array<ArrayBuffer>> {
  const instance = await WebAssembly.instantiate(module, { env: { emscripten_notify_memory_growth: () => {} } });
  const zstd = instance.exports as unknown as ZstdExports;
  const source = zstd.malloc(packed.length);
  const target = zstd.malloc(size);
  if (!source || !target) throw new Error("not enough memory");
  new Uint8Array(zstd.memory.buffer).set(packed, source);
  const written = zstd.ZSTD_decompress(target, size, source, packed.length);
  if (zstd.ZSTD_isError(written) || written !== size) throw new Error("damaged Zstandard data");
  return new Uint8Array((zstd.memory.buffer as ArrayBuffer).slice(target, target + size));
}
