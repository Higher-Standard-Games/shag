/**
 * Readers for the text keys on a compiled map's entities (Quake 3 style):
 * vectors such as `origin`, the worldspawn's keys, and positions in
 * Babylon's axes. Missing or malformed keys read as null, never NaN.
 */

import type { Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { BspEntity, BspFile } from "./BspLoader";
import { q3ToBabylonVec3 } from "./mesh/coordinates";

export type Vec3 = [number, number, number];

/** Three numbers from text such as `"12 -40 8"`, or null when there are not exactly three. */
export function parseVec3(text: string | undefined): Vec3 | null {
  const v = (text ?? "").trim().split(/\s+/).map(Number);
  return v.length === 3 && v.every(Number.isFinite) ? (v as Vec3) : null;
}

/** An entity's `origin` in Quake axes, or null. */
export function entityOrigin(entity: BspEntity): Vec3 | null {
  return parseVec3(entity.properties.origin);
}

/** An entity's `origin` in Babylon axes (Quake x, y, z is Babylon x, z, y), or null. */
export function entityPosition(entity: BspEntity): Vector3 | null {
  const origin = entityOrigin(entity);
  return origin ? q3ToBabylonVec3(origin) : null;
}

/** The map's worldspawn keys (empty when there is no map or no worldspawn). */
export function worldspawnKeys(bsp: Pick<BspFile, "entities"> | null | undefined): Record<string, string> {
  return bsp?.entities.find((e) => e.classname === "worldspawn")?.properties ?? {};
}
