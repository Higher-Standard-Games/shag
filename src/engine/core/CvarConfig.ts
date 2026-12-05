/**
 * Cvar config files for a game: a shipped defaults file and a player's
 * autoexec, both in the console's own `name value` line format (what a tuner
 * or `cvarlist` prints), applied from game code on top of SHAG's Cvar.
 *
 *  - Defaults (`CvarConfig.defaults`) become each cvar's *default*: the value
 *    it starts at and the one `reset` (or a tuner's Reset) returns to. Only
 *    unsaved cvars (`persist: false`) take them, so a game's defaults never
 *    write SHAG's saved cvars, which other games on the same origin share.
 *  - An autoexec (`CvarConfig.exec`) runs like the console: cvar lines set
 *    the current value, other lines run as console commands.
 *
 * Games register cvars at different times (some only when a map loads), so a
 * line whose cvar is not registered yet is held and applied by `applyPending`
 * once it is. With no config text, nothing changes.
 */

import { CommandRegistry } from "../console/CommandRegistry";
import { Cvar } from "./Cvar";

/** One `name value` line of a config file. */
export interface CvarLine {
  name: string;
  /** The value as written, quotes removed (several words join with spaces). */
  value: string;
  /** 1-based line number in its file, for warnings. */
  line: number;
  /** The whole line, for running it as a console command. */
  text: string;
}

/**
 * Parse config text: one command per line, `//` and `#` comments, blank lines
 * skipped, `set name value` accepted for `name value`, quotes group words.
 */
export function parseCvarConfig(text: string): CvarLine[] {
  const lines: CvarLine[] = [];
  text.split(/\r?\n/).forEach((raw, index) => {
    const trimmed = stripComment(raw).trim();
    if (!trimmed) return;
    const words = splitWords(trimmed);
    if (words[0]?.toLowerCase() === "set" || words[0]?.toLowerCase() === "seta") words.shift();
    const [name, ...rest] = words;
    if (!name) return;
    lines.push({ name: name.toLowerCase(), value: rest.join(" "), line: index + 1, text: trimmed });
  });
  return lines;
}

/** A line without its `//` or `#` comment (outside quotes). */
function stripComment(line: string): string {
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"') quoted = !quoted;
    else if (!quoted && (c === "#" || (c === "/" && line[i + 1] === "/"))) return line.slice(0, i);
  }
  return line;
}

/** Words split on spaces and tabs, double quotes grouping. */
function splitWords(line: string): string[] {
  const words: string[] = [];
  let current = "";
  let quoted = false;
  let started = false;
  for (const c of line) {
    if (c === '"') {
      quoted = !quoted;
      started = true;
    } else if (!quoted && (c === " " || c === "\t")) {
      if (started) words.push(current);
      current = "";
      started = false;
    } else {
      current += c;
      started = true;
    }
  }
  if (started) words.push(current);
  return words;
}

type Mode = "default" | "value";

interface Pending extends CvarLine {
  mode: Mode;
  source: string;
}

/** Config layers applied to the cvar registry, holding lines for cvars not registered yet. */
export class CvarConfig {
  private pending: Pending[] = [];

  /** Lines still waiting for their cvar to be registered. */
  get waiting(): readonly CvarLine[] {
    return this.pending;
  }

  /**
   * Make each line's value its cvar's default (and current value). `source`
   * names the file in warnings.
   */
  defaults(text: string, source = "defaults"): void {
    for (const line of parseCvarConfig(text)) {
      if (line.value === "") {
        console.warn(`[CvarConfig] ${source}:${line.line}: "${line.name}" has no value`);
        continue;
      }
      this.queue({ ...line, mode: "default", source });
    }
  }

  /**
   * Run config text like the console: a line naming a cvar sets its current
   * value (held if the cvar is not registered yet); any other line naming a
   * console command runs it.
   */
  async exec(text: string, source = "autoexec"): Promise<void> {
    const registry = CommandRegistry.getInstance();
    for (const line of parseCvarConfig(text)) {
      if (!Cvar.exists(line.name) && registry.getDefinition(line.name)) {
        const result = await registry.executeChecked(line.text);
        if (!result.ok) console.warn(`[CvarConfig] ${source}:${line.line}: ${result.output ?? "failed"}`);
        continue;
      }
      if (line.value === "") continue;
      this.queue({ ...line, mode: "value", source });
    }
  }

  /**
   * Apply held lines whose cvars are registered now, in file order. Cheap
   * when nothing is held, so it can run every frame.
   */
  applyPending(): void {
    if (this.pending.length === 0) return;
    const still: Pending[] = [];
    for (const line of this.pending) {
      if (Cvar.exists(line.name)) this.applyLine(line);
      else still.push(line);
    }
    this.pending = still;
  }

  private queue(line: Pending): void {
    if (Cvar.exists(line.name)) this.applyLine(line);
    else this.pending.push(line);
  }

  private applyLine(line: Pending): void {
    const cvar = Cvar.getCvar(line.name);
    if (!cvar) return;
    const where = `${line.source}:${line.line}`;
    if (line.mode === "default" && cvar.flags.persist) {
      console.warn(`[CvarConfig] ${where}: ${line.name} is a saved cvar; set it in an autoexec instead`);
      return;
    }
    if (!Cvar.set(line.name, line.value)) {
      console.warn(`[CvarConfig] ${where}: could not set ${line.name} to "${line.value}"`);
      return;
    }
    // The coerced value (clamped to the cvar's range) becomes its default
    if (line.mode === "default") cvar.defaultValue = cvar.value;
  }
}
