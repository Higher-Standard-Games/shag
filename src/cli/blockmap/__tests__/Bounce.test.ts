import { describe, expect, it } from "vitest";
import { LightBaker } from "../Lighting";
import type { Box, MapLighting } from "../MapSpec";

const box = (mins: Box["mins"], maxs: Box["maxs"], side = "wall"): Box => ({
  mins,
  maxs,
  textures: { top: "floor", side },
});

// A floor, a tall wall along its west edge lit by a low sun from the east,
// and a roof over the floor's middle so the spot under it gets no sun
const boxes = [box([0, 0, -16], [512, 256, 0]), box([-32, 0, 0], [0, 256, 256]), box([64, 0, 160], [400, 256, 176])];
const lighting: MapLighting = {
  sunDirection: [-1, 0, -1],
  sunColor: [1, 1, 1],
  skyAmbient: [0, 0, 0],
  groundAmbient: [0, 0, 0],
  points: [],
};

describe("bounce light", () => {
  const spot: [number, number, number] = [96, 128, 0];

  it("lights a shaded floor from the sunlit wall beside it, tinted by the wall", () => {
    const plain = new LightBaker(boxes, lighting).shade(spot, [0, 0, 1]);
    expect(plain).toEqual([0, 0, 0]);
    const albedo = { wall: [0.6, 0.3, 0.2] as [number, number, number] };
    const lit = new LightBaker(boxes, { ...lighting, bounce: { strength: 1, radius: 512 } }, albedo).shade(
      spot,
      [0, 0, 1],
    );
    expect(lit[0]).toBeGreaterThan(0.01);
    // Brick-red wall: more red than blue comes back
    expect(lit[0]).toBeGreaterThan(lit[2] * 2);
  });

  it("blends the bounce over a surface when `smooth` is on: no step from one cell to the next", () => {
    const albedo = { wall: [0.6, 0.3, 0.2] as [number, number, number] };
    const step = (smooth: boolean) => {
      const bounce = { strength: 1, radius: 512, cell: 32, rays: 16, smooth };
      const baker = new LightBaker(boxes, { ...lighting, bounce }, albedo);
      const row = Array.from({ length: 40 }, (_, k) => baker.shade([80 + k * 4, 100, 0], [0, 0, 1])[0]);
      return Math.max(...row.slice(1).map((value, k) => Math.abs(value - row[k])));
    };
    expect(step(true)).toBeGreaterThan(0);
    expect(step(true)).toBeLessThan(step(false) / 3);
  });

  it("leaves out blend corners inside a wall", () => {
    const albedo = { wall: [0.6, 0.6, 0.6] as [number, number, number] };
    const bounce = { strength: 1, radius: 512, cell: 48, rays: 16, smooth: true };
    const baker = new LightBaker(boxes, { ...lighting, bounce }, albedo);
    // At the foot of the wall the nearest corner to the west is inside it: the light stays the floor's
    expect(baker.shade([2, 100, 0], [0, 0, 1])[0]).toBeGreaterThan(0.01);
  });

  it("finds the nearest box a ray enters", () => {
    const baker = new LightBaker(boxes, lighting);
    const hit = baker.firstHit([96, 128, 1], [-1, 0, 0], 1000)!;
    expect(hit.t).toBeCloseTo(96, 6);
    expect(hit.normal).toEqual([1, 0, 0]);
    expect(baker.firstHit([96, 128, 1], [0, 0, 1], 1000)?.t).toBeCloseTo(159, 6);
  });
});

describe("macro occlusion, smoothing and sun wrap", () => {
  const sky: MapLighting = { ...lighting, sunColor: [0, 0, 0], skyAmbient: [1, 1, 1], groundAmbient: [1, 1, 1] };

  it("dims sky light in a narrow street more than on an open square", () => {
    // Two tall blocks 64 apart on a big floor
    const street = [
      box([-1024, -1024, -16], [1024, 1024, 0]),
      box([-512, -64, 0], [-32, 64, 512]),
      box([32, -64, 0], [512, 64, 512]),
    ];
    const baker = new LightBaker(street, { ...sky, macroOcclusion: { radius: 512, strength: 0.8 } });
    const between = baker.shade([0, 0, 0], [0, 0, 1])[0];
    const open = baker.shade([0, 800, 0], [0, 0, 1])[0];
    expect(open).toBeCloseTo(1, 1);
    expect(between).toBeLessThan(open * 0.8);
  });

  it("does not hand the dark under a panel on to the panel (smooth)", () => {
    // A thin panel over every blend corner of the wall round it: both fall back to one value a cube
    const wall = [box([-16, 0, 0], [0, 512, 512]), box([0, 0, 0], [1, 512, 512])];
    const smooth: MapLighting = { ...sky, macroOcclusion: { radius: 384, strength: 0.5, cell: 64, smooth: true } };
    const shade = (baker: LightBaker) => baker.shade([1, 100, 100], [1, 0, 0])[0];
    const used = new LightBaker(wall, smooth);
    expect(used.shade([0, 100, 100], [1, 0, 0])[0]).toBeCloseTo(0.5, 6);
    expect(shade(used)).toBeCloseTo(1, 6);
    expect(shade(new LightBaker(wall, smooth))).toBeCloseTo(1, 6);
  });

  it("blends on the low end of a slope as on flat ground (smooth)", () => {
    // Beside a wall, on a floor that rises 4 units over 512: under the slope is solid, the air over its low end is not
    const wall = box([0, 512, 0], [512, 528, 512]);
    const smooth: MapLighting = { ...sky, macroOcclusion: { radius: 384, strength: 0.5, cell: 64, smooth: true } };
    const flat = new LightBaker([box([0, 0, -16], [512, 512, 0]), wall], smooth);
    const sloped = new LightBaker([{ ...box([0, 0, -16], [512, 512, 4]), slope: [0, 4, 0, 4] }, wall], smooth);
    const length = Math.hypot(4, 512);
    const up: [number, number, number] = [-4 / length, 0, 512 / length];
    for (let y = 300; y < 500; y += 12)
      expect(sloped.shade([100, y, 100 / 128], up)[0]).toBeCloseTo(flat.shade([100, y, 0], [0, 0, 1])[0], 1);
  });

  it("averages the sun over sub-samples, so a shadow edge gets an in-between value", () => {
    const sunny: MapLighting = { ...lighting, sunDirection: [0, 0, -1] };
    // A roof edge at x = 0 over the floor
    const baker = new LightBaker([box([0, 0, -16], [512, 256, 0]), box([0, 0, 100], [256, 256, 116])], sunny);
    const samples: [number, number, number][] = [
      [254, 128, 0],
      [258, 128, 0],
    ];
    expect(baker.shade([256, 128, 0], [0, 0, 1], undefined, samples)[0]).toBeCloseTo(0.5, 6);
  });

  it("wraps the sun a little past a grazing angle", () => {
    const low: MapLighting = { ...lighting, sunDirection: [-1, 0, -0.05] };
    const floor = [box([0, 0, -16], [512, 256, 0])];
    const plain = new LightBaker(floor, low).shade([256, 128, 0], [0, 0, 1])[0];
    const wrapped = new LightBaker(floor, { ...low, sunWrap: 0.5 }).shade([256, 128, 0], [0, 0, 1])[0];
    expect(wrapped).toBeGreaterThan(plain * 5);
  });
});
