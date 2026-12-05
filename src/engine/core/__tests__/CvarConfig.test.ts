import { afterEach, describe, expect, it } from "vitest";
import { Cvar } from "../Cvar";
import { CvarConfig, parseCvarConfig } from "../CvarConfig";

describe("parseCvarConfig", () => {
  it("reads name value lines, skipping comments and blanks", () => {
    const lines = parseCvarConfig('// head\n\nr_a 5\nset R_B "1 0.5 0.2" // tint\n# note\nr_c 0.3 # trail\n');
    expect(lines.map((l) => [l.name, l.value, l.line])).toEqual([
      ["r_a", "5", 3],
      ["r_b", "1 0.5 0.2", 4],
      ["r_c", "0.3", 6],
    ]);
  });
});

describe("CvarConfig", () => {
  afterEach(() => Cvar.clearAll());

  it("makes config values the defaults of unsaved cvars", () => {
    Cvar.register("t_blur", 7, { type: "float", min: 0, max: 10, persist: false });
    new CvarConfig().defaults("t_blur 5");
    expect(Cvar.getNumber("t_blur")).toBe(5);
    Cvar.set("t_blur", 2);
    Cvar.reset("t_blur");
    expect(Cvar.getNumber("t_blur")).toBe(5);
  });

  it("holds lines until their cvar is registered", () => {
    const config = new CvarConfig();
    config.defaults("t_late 0.25");
    expect(config.waiting).toHaveLength(1);
    Cvar.register("t_late", 1, { type: "float", persist: false });
    config.applyPending();
    expect(Cvar.getNumber("t_late")).toBe(0.25);
    expect(Cvar.getCvar("t_late")?.defaultValue).toBe(0.25);
    expect(config.waiting).toHaveLength(0);
  });

  it("leaves saved cvars alone as defaults", () => {
    Cvar.register("t_saved", 1, { type: "float", persist: true });
    new CvarConfig().defaults("t_saved 3");
    expect(Cvar.getNumber("t_saved")).toBe(1);
  });

  it("sets values without changing defaults on exec", async () => {
    Cvar.register("t_fov", 30, { type: "float", persist: false });
    const config = new CvarConfig();
    config.defaults("t_fov 12");
    await config.exec("t_fov 20");
    expect(Cvar.getNumber("t_fov")).toBe(20);
    expect(Cvar.getCvar("t_fov")?.defaultValue).toBe(12);
  });
});
