/**
 * Browser storage that never throws. Private windows, blocked site data and
 * a full quota make localStorage throw on access, on reads or on writes;
 * saves then just last for the visit. Every helper takes the store to use
 * (tests pass an in-memory one) and defaults to localStorage.
 */

/** The part of Storage the helpers use (an in-memory stand-in in tests). */
export type KeyValueStore = Pick<Storage, "getItem" | "setItem"> & Partial<Pick<Storage, "removeItem">>;

/** localStorage, or null where there is none or it is blocked. */
export function safeStorage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

/** The text under `key`, or null when there is none or storage is blocked. */
export function readText(key: string, storage: KeyValueStore | null = safeStorage()): string | null {
  try {
    return storage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

/** Store `value` under `key`; false when storage is blocked or full. */
export function writeText(key: string, value: string, storage: KeyValueStore | null = safeStorage()): boolean {
  try {
    if (!storage) return false;
    storage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

/** Forget `key` (nothing happens when storage is blocked). */
export function removeKey(key: string, storage: KeyValueStore | null = safeStorage()): void {
  try {
    storage?.removeItem?.(key);
  } catch {
    // Blocked storage: nothing was kept anyway
  }
}

/**
 * The JSON value under `key`, or undefined when there is none, it does not
 * parse (a broken save) or storage is blocked. Callers check its shape.
 */
export function readJson(key: string, storage: KeyValueStore | null = safeStorage()): unknown {
  const text = readText(key, storage);
  if (text === null) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/** Store `value` as JSON under `key`; false when storage is blocked or full. */
export function writeJson(key: string, value: unknown, storage: KeyValueStore | null = safeStorage()): boolean {
  return writeText(key, JSON.stringify(value), storage);
}
