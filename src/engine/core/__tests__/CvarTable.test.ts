import { afterEach, describe, expect, it } from "vitest";
import { Cvar } from "../Cvar";
import { registerFloatCvars } from "../CvarTable";

const NAMES = ["test_cvartable_a", "test_cvartable_b"];

describe("registerFloatCvars", () => {
  afterEach(() => Cvar.clearAll());

  it("registers a table once and keeps an existing value", () => {
    const specs = [
      { name: NAMES[0], value: 2, min: 0, max: 4, description: "a" },
      { name: NAMES[1], value: 0.5, min: 0, max: 1, description: "b" },
    ];
    registerFloatCvars(specs);
    expect(Cvar.getNumber(NAMES[0])).toBe(2);
    Cvar.set(NAMES[0], 3);
    registerFloatCvars(specs);
    expect(Cvar.getNumber(NAMES[0])).toBe(3);
    expect(Cvar.getNumber(NAMES[1])).toBe(0.5);
  });
});
