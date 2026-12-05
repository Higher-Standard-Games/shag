import { afterEach, describe, expect, it } from "vitest";
import { fitSpriteLight, LitSprite } from "../LitSprite";

describe("fitSpriteLight", () => {
  afterEach(() => {
    LitSprite.keepHue = false;
  });

  it("cuts each channel at 1 by default, so warm sunlight turns white", () => {
    const out = { r: 0, g: 0, b: 0 };
    fitSpriteLight(1.8, 1.43, 1.15, out);
    expect(out).toEqual({ r: 1, g: 1, b: 1 });
  });

  it("keeps the light's colour with keepHue", () => {
    LitSprite.keepHue = true;
    const out = { r: 0, g: 0, b: 0 };
    fitSpriteLight(1.8, 1.44, 1.08, out);
    expect(out.r).toBe(1);
    expect(out.g).toBeCloseTo(0.8);
    expect(out.b).toBeCloseTo(0.6);
    // Light the material can show is left as it is
    fitSpriteLight(0.5, 0.4, 0.3, out);
    expect(out).toEqual({ r: 0.5, g: 0.4, b: 0.3 });
  });
});
