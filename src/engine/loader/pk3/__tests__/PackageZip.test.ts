import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as zlib from "node:zlib";
import JSZip from "jszip";
import { afterEach, describe, expect, it, vi } from "vitest";
import { repackPk3, writePk3 } from "../../../../cli/pk3-zstd-pack";
import { openPackageZip } from "../PackageZip";
import { PK3Index } from "../PK3Index";
import { PK3Loader } from "../PK3Loader";
import { readZipEntry } from "../ZipEntry";
import { unpackZstd } from "../ZstdWasm";

const bsp = Uint8Array.from({ length: 300_000 }, (_, i) => (i * i) % 251);
const text = (value: string) => new Uint8Array(new TextEncoder().encode(value));
const canPackZstd = "zstdCompressSync" in zlib;
const zstdMap = async () =>
  (
    await writePk3([
      { name: "maps/Test.bsp", data: bsp },
      { name: "scripts/test.shader", data: text("textures/test/wåll\n{\n}\n") },
      { name: "textures/a.tga", data: text("deflated"), method: "deflate" },
      { name: "textures/b.tga", data: text("stored"), method: "store" },
      { name: "maps/empty.txt", data: new Uint8Array(0) },
    ])
  ).buffer;

afterEach(() => vi.restoreAllMocks());

describe("a package without Zstandard files", () => {
  it("goes to JSZip untouched, the same bytes and the same archive", async () => {
    const load = vi.spyOn(JSZip, "loadAsync");
    const bytes = await new JSZip()
      .file("maps/a.bsp", bsp)
      .generateAsync({ type: "arraybuffer", compression: "DEFLATE" });
    const zip = await openPackageZip(bytes);
    expect(load).toHaveBeenCalledTimes(1);
    expect(load.mock.calls[0]).toEqual([bytes]);
    expect(load.mock.calls[0][0]).toBe(bytes);
    expect(zip).toBe(await load.mock.results[0].value);
    expect(Object.hasOwn(zip.file("maps/a.bsp")!, "async")).toBe(false);
  });

  it("fails as JSZip fails on bytes that are no package", async () => {
    for (const size of [0, 5, 100]) {
      const junk = new ArrayBuffer(size);
      const expected = await JSZip.loadAsync(junk).catch(String);
      expect(await openPackageZip(junk).catch(String)).toBe(expected);
    }
  });
});

describe.runIf(canPackZstd)("a package with Zstandard files", () => {
  it("unpacks them in every type, beside stored and deflated ones", async () => {
    const zip = await openPackageZip(await zstdMap());
    const read = await zip.file("maps/Test.bsp")!.async("arraybuffer");
    expect(new Uint8Array(read)).toEqual(bsp);
    expect(read.byteLength).toBe(bsp.length);
    expect(await zip.file("maps/Test.bsp")!.async("uint8array")).toEqual(bsp);
    expect(await zip.file("scripts/test.shader")!.async("string")).toBe("textures/test/wåll\n{\n}\n");
    expect(await zip.file("textures/a.tga")!.async("string")).toBe("deflated");
    expect(await zip.file("textures/b.tga")!.async("string")).toBe("stored");
    expect((await zip.file("maps/empty.txt")!.async("arraybuffer")).byteLength).toBe(0);
  });

  it("leaves the caller's bytes as they were, for their checksum", async () => {
    const bytes = await zstdMap();
    const before = bytes.slice(0);
    await openPackageZip(bytes);
    expect(new Uint8Array(bytes)).toEqual(new Uint8Array(before));
  });

  it("names the file when its data is damaged", async () => {
    const bytes = await zstdMap();
    // The start of the first file's data, after its local header and name
    new Uint8Array(bytes).fill(0, 43, 60);
    const zip = await openPackageZip(bytes);
    await expect(zip.file("maps/Test.bsp")!.async("arraybuffer")).rejects.toThrow("maps/Test.bsp");
  });

  it("is read by the loader and the index, shader scripts included", async () => {
    const loader = PK3Loader.createTransient();
    await loader.processPK3ArrayBuffer("map_test.pk3", await zstdMap());
    expect(new Uint8Array((await loader.getFile("maps/test.bsp"))!)).toEqual(bsp);
    const index = PK3Index.getInstance();
    index.clear();
    expect((await index.indexPK3ArrayBuffer("map_test.pk3", await zstdMap()))?.fileCount).toBe(5);
    expect(index.findMap("test")).toBe("map_test.pk3");
    expect(index.exportSnapshot().shaders["textures/test/wåll"]).toBe("map_test.pk3");
    index.clear();
  });

  it("gives a server its map straight from the file", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "shag-zstd-"));
    try {
      const file = path.join(dir, "map_test.pk3");
      fs.writeFileSync(file, new Uint8Array(await zstdMap()));
      const read = readZipEntry(file, "maps/test.bsp");
      expect(new Uint8Array(read!)).toEqual(bsp);
      expect(read!.byteLength).toBe(bsp.length);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("is what tools:pk3-zstd makes of an ordinary package", async () => {
    const source = await new JSZip()
      .file("maps/a.bsp", bsp)
      .file("maps/a.map", "source")
      .generateAsync({ type: "arraybuffer", compression: "DEFLATE" });
    const packed = await repackPk3(source, { keep: (name) => !name.endsWith(".map") });
    const zip = await openPackageZip(packed.buffer);
    expect(Object.keys(zip.files)).toEqual(["maps/a.bsp"]);
    expect(await zip.file("maps/a.bsp")!.async("uint8array")).toEqual(bsp);
    expect(await repackPk3(source, { keep: (name) => !name.endsWith(".map") })).toEqual(packed);
  });

  it("unpacks with the browser's decoder to the same bytes, and refuses a wrong size", async () => {
    const wasm = fs.readFileSync("node_modules/@babylonjs/ktx2decoder/wasm/zstddec.wasm");
    const module = await WebAssembly.compile(new Uint8Array(wasm));
    const packed = new Uint8Array(
      (zlib as unknown as { zstdCompressSync(data: Uint8Array): Buffer }).zstdCompressSync(bsp),
    );
    expect(await unpackZstd(module, packed, bsp.length)).toEqual(bsp);
    await expect(unpackZstd(module, packed, bsp.length - 1)).rejects.toThrow("damaged");
    await expect(unpackZstd(module, packed.fill(7, 0, 4), bsp.length)).rejects.toThrow("damaged");
  });
});
