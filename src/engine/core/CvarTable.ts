/**
 * Register a table of number cvars at once: each `{ name, value, min, max,
 * description }` becomes a float cvar that is not saved (project defaults
 * come from a cfg file instead). Names already registered are left alone,
 * so calling it again, per map, is safe.
 */

import { Cvar } from "./Cvar";

export interface FloatCvarSpec {
  readonly name: string;
  readonly value: number;
  readonly min: number;
  readonly max: number;
  readonly description: string;
}

/** Register every cvar of `specs` not registered yet; `onChange` runs when any of them changes. */
export function registerFloatCvars(specs: readonly FloatCvarSpec[], onChange?: () => void): void {
  for (const v of specs) {
    if (Cvar.exists(v.name)) continue;
    Cvar.register(v.name, v.value, {
      type: "float",
      min: v.min,
      max: v.max,
      description: v.description,
      persist: false,
      ...(onChange ? { onChange } : {}),
    });
  }
}
