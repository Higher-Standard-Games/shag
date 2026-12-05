import { describe, expect, it } from "vitest";
import { type KeyValueStore, readJson, readText, removeKey, writeJson, writeText } from "../SafeStorage";

function memory(): KeyValueStore & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, v),
    removeItem: (k) => void data.delete(k),
  };
}

const blocked: KeyValueStore = {
  getItem: () => {
    throw new Error("blocked");
  },
  setItem: () => {
    throw new Error("quota");
  },
  removeItem: () => {
    throw new Error("blocked");
  },
};

describe("SafeStorage", () => {
  it("round-trips text and JSON", () => {
    const s = memory();
    expect(writeText("a", "1", s)).toBe(true);
    expect(readText("a", s)).toBe("1");
    expect(writeJson("b", { x: [1, 2] }, s)).toBe(true);
    expect(readJson("b", s)).toEqual({ x: [1, 2] });
    removeKey("a", s);
    expect(readText("a", s)).toBeNull();
  });

  it("reads missing and broken saves as nothing", () => {
    const s = memory();
    expect(readJson("none", s)).toBeUndefined();
    s.data.set("bad", "{not json");
    expect(readJson("bad", s)).toBeUndefined();
  });

  it("never throws on blocked storage or none", () => {
    expect(readText("a", blocked)).toBeNull();
    expect(readJson("a", blocked)).toBeUndefined();
    expect(writeText("a", "1", blocked)).toBe(false);
    expect(writeJson("a", 1, null)).toBe(false);
    expect(() => removeKey("a", blocked)).not.toThrow();
  });
});
