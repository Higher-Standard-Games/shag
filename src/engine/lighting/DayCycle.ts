/**
 * Day and night for mixed lightmaps: what each light source looks like at an
 * hour, as tints for `LightmapMixer` and a sun for real-time effects.
 *
 * Colours are keyed by hour and blended in between (a 24-hour loop). The
 * defaults give a warm sunrise and sunset, a blue night with a cool moon, and
 * lamps that light at dusk and go out after dawn. Every curve can be
 * replaced. Tints scale the sets as they were baked, so 1 = the map as
 * authored.
 */

import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { LightmapMixSlot, LightmapSetInfo } from "./LightmapMixer";

/** A colour at an hour; keys sorted by hour, between 0 and 24. */
export type HourCurve = readonly (readonly [hour: number, r: number, g: number, b: number])[];

export interface DayCycleCurves {
  sun: HourCurve;
  sky: HourCurve;
  moon: HourCurve;
  lamps: HourCurve;
}

export const DEFAULT_DAY_CURVES: DayCycleCurves = {
  sun: [
    [0, 0, 0, 0],
    [5.6, 0, 0, 0],
    [6.6, 1.0, 0.5, 0.25],
    [8.5, 1.0, 0.88, 0.75],
    [11, 1, 1, 1],
    [13, 1, 1, 1],
    [15.5, 1.0, 0.88, 0.75],
    [17.4, 1.0, 0.5, 0.25],
    [18.4, 0, 0, 0],
    [24, 0, 0, 0],
  ],
  sky: [
    [0, 0.22, 0.26, 0.45],
    [4.8, 0.22, 0.26, 0.45],
    [6.2, 0.6, 0.48, 0.55],
    [8, 1, 1, 1],
    [16.5, 1, 1, 1],
    [18, 0.85, 0.55, 0.5],
    [19.5, 0.3, 0.3, 0.5],
    [21, 0.22, 0.26, 0.45],
    [24, 0.22, 0.26, 0.45],
  ],
  moon: [
    [0, 0.55, 0.7, 1.1],
    [5, 0.55, 0.7, 1.1],
    [6.4, 0, 0, 0],
    [17.6, 0, 0, 0],
    [19.5, 0.55, 0.7, 1.1],
    [24, 0.55, 0.7, 1.1],
  ],
  lamps: [
    [0, 1, 1, 1],
    [5.8, 1, 1, 1],
    [7, 0, 0, 0],
    [17.2, 0, 0, 0],
    [18.6, 1, 1, 1],
    [24, 1, 1, 1],
  ],
};

/** A curve's colour at `hour` (wrapped into 0-24), linear between keys. */
export function curveAt(curve: HourCurve, hour: number, out = new Color3()): Color3 {
  const h = ((hour % 24) + 24) % 24;
  let i = 0;
  while (i < curve.length - 2 && curve[i + 1][0] <= h) i++;
  const a = curve[i];
  const b = curve[Math.min(i + 1, curve.length - 1)];
  const span = b[0] - a[0];
  const f = span > 0 ? Math.max(0, Math.min(1, (h - a[0]) / span)) : 0;
  return out.set(a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f, a[3] + (b[3] - a[3]) * f);
}

/**
 * The mix for `hour`: sky, lamps, and the two sun bakes either side of the
 * sun (or, before the first and after the last, the nearest sun and the
 * moon). `moon` scales the moon, 1 = as baked.
 */
export interface DayWeather {
  /** 0..1: cloud cover; dims the sun and greys the sky. */
  overcast: number;
  /** 0..: a lightning flash now, lighting the sky and sun or moon bakes blue-white. */
  flash: number;
}

export function dayCycleMix(
  sets: readonly LightmapSetInfo[],
  hour: number,
  moon: number,
  curves: DayCycleCurves = DEFAULT_DAY_CURVES,
  weather: DayWeather = { overcast: 0, flash: 0 },
): LightmapMixSlot[] {
  const h = ((hour % 24) + 24) % 24;
  const slots: LightmapMixSlot[] = [];
  const color = new Color3();
  const tint = (c: Color3, scale = 1): [number, number, number] => [c.r * scale, c.g * scale, c.b * scale];
  const index = (kind: LightmapSetInfo["kind"]) => sets.findIndex((set) => set.kind === kind);
  const sky = index("sky");
  const cover = Math.max(0, Math.min(1, weather.overcast));
  const flash = Math.max(0, weather.flash);
  if (sky >= 0) {
    const c = curveAt(curves.sky, h, color);
    // Clouds grey the sky a little and dim it; lightning lights it blue-white
    const grey = (c.r + c.g + c.b) / 3;
    const dim = 1 - 0.3 * cover;
    slots.push({
      set: sky,
      tint: [
        (c.r + (grey - c.r) * cover * 0.6) * dim + flash * 1.0,
        (c.g + (grey - c.g) * cover * 0.6) * dim + flash * 1.05,
        (c.b + (grey - c.b) * cover * 0.6) * dim + flash * 1.25,
      ],
    });
  }
  const lamps = index("lamps");
  if (lamps >= 0) slots.push({ set: lamps, tint: tint(curveAt(curves.lamps, h, color)) });

  const suns = sets
    .map((set, i) => ({ set, i }))
    .filter(({ set }) => set.kind === "sun")
    .sort((a, b) => a.set.hour - b.set.hour);
  const sun = curveAt(curves.sun, h, new Color3()).scaleInPlace(1 - 0.8 * cover);
  // Lightning on a directional set: shadows from the flash, split like the sun
  const strike = (t: [number, number, number], share: number): [number, number, number] => [
    t[0] + flash * 0.8 * share,
    t[1] + flash * 0.85 * share,
    t[2] + flash * 1.05 * share,
  ];
  const moonSet = index("moon");
  if (suns.length) {
    const first = suns[0];
    const last = suns[suns.length - 1];
    if (h <= first.set.hour || h >= last.set.hour) {
      slots.push({ set: (h <= first.set.hour ? first : last).i, tint: tint(sun) });
      if (moonSet >= 0)
        slots.push({ set: moonSet, tint: strike(tint(curveAt(curves.moon, h, color), moon * (1 - 0.8 * cover)), 1) });
    } else {
      let k = 0;
      while (suns[k + 1].set.hour <= h) k++;
      const a = suns[k];
      const b = suns[k + 1];
      const f = (h - a.set.hour) / Math.max(1e-6, b.set.hour - a.set.hour);
      slots.push({ set: a.i, tint: strike(tint(sun, 1 - f), 1 - f) }, { set: b.i, tint: strike(tint(sun, f), f) });
    }
  } else if (moonSet >= 0) {
    slots.push({ set: moonSet, tint: strike(tint(curveAt(curves.moon, h, color), moon * (1 - 0.8 * cover)), 1) });
  }
  return slots;
}

/**
 * The sun's direction of travel at `hour`, Babylon axes, on the same arc the
 * compiler baked: up at 6, `noon` at 12, down
 * at 18. `noon` is the noon sun's direction of travel (pointing down). At
 * night it gives the moon's, mirrored across the sky.
 */
export function sunDirectionAt(noon: Vector3, hour: number, out = new Vector3()): Vector3 {
  const h = ((hour % 24) + 24) % 24;
  // Towards the sun, Babylon axes: Y up
  const to = noon.scale(-1).normalize();
  const flat = Math.hypot(to.x, to.z);
  const south = flat > 1e-6 ? new Vector3(to.x / flat, 0, to.z / flat) : new Vector3(0, 0, -1);
  if (h < 6 || h > 18) {
    // The moon: high over the other side, a little lower than the noon sun
    return out.set(to.x, -to.y, to.z).normalize();
  }
  // Sunrise a quarter turn from the noon sun's compass direction: Q3's
  // (-south.y, south.x), which is (-south.z, south.x) in Babylon's x and z
  const east = new Vector3(-south.z, 0, south.x);
  const angle = (Math.PI * (h - 6)) / 12;
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return out.set(-(east.x * c + to.x * s), -(east.y * c + to.y * s), -(east.z * c + to.z * s)).normalize();
}
