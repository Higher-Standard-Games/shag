/**
 * Small DOM helpers shared by the HTML overlays (screens, cards, HUD parts).
 */

/** A new element with an optional class list and text. */
export function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text = ""): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

/**
 * Keep pointer presses, releases and the wheel on `root` from reaching the
 * game under it. With `onBackdrop`, a press on `root` itself (the dim round
 * a centred form, not the form) calls it, which usually closes the screen.
 */
export function guardPointer(root: HTMLElement, onBackdrop?: () => void, wheel = true): void {
  root.addEventListener("pointerdown", (event) => {
    event.stopPropagation();
    if (onBackdrop && event.target === root) onBackdrop();
  });
  root.addEventListener("pointerup", (event) => event.stopPropagation());
  if (wheel) root.addEventListener("wheel", (event) => event.stopPropagation());
}

/**
 * A keydown listener that calls `action` for any of `codes` (KeyboardEvent.code)
 * and keeps the key from everyone else; held-key repeats are ignored. Add it
 * on `window` in the capture phase so it runs before the game's own keys.
 */
export function keyCloser(codes: readonly string[], action: () => void): (event: KeyboardEvent) => void {
  return (event) => {
    if (!codes.includes(event.code)) return;
    if (event.repeat) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    action();
  };
}
