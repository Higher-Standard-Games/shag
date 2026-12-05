/**
 * A pixel toggle switch with a word beside it ("[■■■ ] HELP"): a chunky track,
 * a knob that slides, and a lamp in the track that lights when on. It is a
 * `<button role="switch">`, so a click, a tap, Space or Enter flips it.
 *
 * Generic: the game gives the word and listens to `onChange`; colours are CSS
 * variables (`--switch-*`) with neutral grey defaults. Nothing shows until a game
 * makes one and puts its `root` somewhere.
 */

const STYLE_ID = "ui-pixel-switch-style";

const CSS = `
.ui-switch {
  display: inline-flex; align-items: center; gap: 10px;
  min-height: 44px; padding: 4px 12px 4px 6px; box-sizing: border-box;
  background: var(--switch-panel, #2b2b2b);
  color: var(--switch-text, #e8e8e8);
  border: 3px solid var(--switch-ink, #111111);
  box-shadow: inset 0 0 0 2px var(--switch-edge, #4a4a4a), 0 3px 0 var(--switch-ink, #111111);
  font: 700 var(--switch-size, 20px)/1 var(--switch-font, inherit);
  letter-spacing: 0.08em;
  cursor: var(--ui-cursor-hover, pointer);
  pointer-events: auto; user-select: none; -webkit-tap-highlight-color: transparent;
}
.ui-switch:focus-visible { outline: 3px solid var(--switch-lit, #4f8f88); outline-offset: 2px; }
.ui-switch__track {
  position: relative; width: 60px; height: 26px; box-sizing: border-box; flex: none;
  background: var(--switch-well, #111111);
  border: 3px solid var(--switch-ink, #111111);
  box-shadow: inset 0 0 0 2px var(--switch-well-edge, #1f1f1f);
}
.ui-switch__lamp {
  position: absolute; left: 6px; top: 5px; width: 10px; height: 10px;
  background: var(--switch-lamp-off, #333333);
}
.ui-switch[aria-checked="true"] .ui-switch__lamp {
  background: var(--switch-lit, #4f8f88);
  box-shadow: 0 0 6px var(--switch-lit, #4f8f88);
}
.ui-switch__knob {
  position: absolute; top: 1px; left: 1px; width: 22px; height: 18px; box-sizing: border-box;
  background: var(--switch-knob, #d0d0d0);
  box-shadow: inset -3px -3px 0 var(--switch-knob-lo, #8a8a8a), inset 3px 3px 0 var(--switch-knob-hi, #f2f2f2);
  transition: left 0.12s steps(4, end);
}
.ui-switch[aria-checked="true"] .ui-switch__knob { left: 31px; }
.ui-switch[aria-checked="false"] .ui-switch__lamp { left: auto; right: 6px; }
.ui-switch[aria-checked="false"] .ui-switch__word { color: var(--switch-dim, #9a9a9a); }
`;

export class PixelSwitch {
  readonly root = document.createElement("button");
  /** Called after a click or tap flips it (not after `set`). */
  onChange: ((on: boolean) => void) | null = null;
  private value = false;

  constructor(word: string, on = false, tip = "") {
    if (!document.getElementById(STYLE_ID)) {
      const style = document.createElement("style");
      style.id = STYLE_ID;
      style.textContent = CSS;
      document.head.append(style);
    }
    this.root.type = "button";
    this.root.className = "ui-switch";
    this.root.setAttribute("role", "switch");
    if (tip) this.root.title = tip;
    const track = document.createElement("span");
    track.className = "ui-switch__track";
    const lamp = document.createElement("i");
    lamp.className = "ui-switch__lamp";
    const knob = document.createElement("i");
    knob.className = "ui-switch__knob";
    track.append(lamp, knob);
    const label = document.createElement("span");
    label.className = "ui-switch__word";
    label.textContent = word;
    this.root.append(track, label);
    this.root.setAttribute("aria-label", word);
    // A press on the switch stays off the game under it
    this.root.addEventListener("pointerdown", (event) => event.stopPropagation());
    this.root.addEventListener("pointerup", (event) => event.stopPropagation());
    this.root.addEventListener("click", (event) => {
      event.stopPropagation();
      this.set(!this.value);
      // Keys stay with the game, not the focused switch
      this.root.blur();
      this.onChange?.(this.value);
    });
    this.set(on);
  }

  get on(): boolean {
    return this.value;
  }

  /** Show a state without calling `onChange`. */
  set(on: boolean): void {
    this.value = on;
    this.root.setAttribute("aria-checked", on ? "true" : "false");
  }

  dispose(): void {
    this.root.remove();
  }
}
