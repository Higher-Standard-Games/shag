/**
 * Fog of war for a map screen: a coarse grid of cells over a map sheet, each
 * either unseen or seen. Revealing is permanent (it is what the player has
 * explored), so the grid only ever fills in, and it packs into a short
 * string for a save.
 */
export class FogOfWar {
  readonly cells: Uint8Array;
  /** Bumped on every change, so a view can tell when to redraw. */
  revision = 0;

  /** `cols` x `rows` cells over the sheet. */
  constructor(
    readonly cols: number,
    readonly rows: number,
  ) {
    this.cells = new Uint8Array(cols * rows);
  }

  /** Is cell (c, r) seen? Cells off the grid count as unseen. */
  seen(c: number, r: number): boolean {
    if (c < 0 || r < 0 || c >= this.cols || r >= this.rows) return false;
    return this.cells[r * this.cols + c] !== 0;
  }

  /** Reveal every cell whose centre lies within `radius` cells of (c, r) (fractional). Returns how many were new. */
  reveal(c: number, r: number, radius: number): number {
    let added = 0;
    const r2 = radius * radius;
    for (let y = Math.max(0, Math.floor(r - radius)); y <= Math.min(this.rows - 1, Math.ceil(r + radius)); y++) {
      for (let x = Math.max(0, Math.floor(c - radius)); x <= Math.min(this.cols - 1, Math.ceil(c + radius)); x++) {
        const dx = x + 0.5 - c;
        const dy = y + 0.5 - r;
        if (dx * dx + dy * dy > r2) continue;
        const o = y * this.cols + x;
        if (this.cells[o]) continue;
        this.cells[o] = 1;
        added++;
      }
    }
    if (added) this.revision++;
    return added;
  }

  /** Reveal a rectangle of cells, [c0, c1) x [r0, r1). */
  revealRect(c0: number, r0: number, c1: number, r1: number): number {
    let added = 0;
    for (let y = Math.max(0, Math.floor(r0)); y < Math.min(this.rows, Math.ceil(r1)); y++) {
      for (let x = Math.max(0, Math.floor(c0)); x < Math.min(this.cols, Math.ceil(c1)); x++) {
        const o = y * this.cols + x;
        if (!this.cells[o]) {
          this.cells[o] = 1;
          added++;
        }
      }
    }
    if (added) this.revision++;
    return added;
  }

  revealAll(): void {
    this.cells.fill(1);
    this.revision++;
  }

  clear(): void {
    this.cells.fill(0);
    this.revision++;
  }

  /** The grid as a string: its size, then one bit per cell in base64. */
  serialize(): string {
    const bytes = new Uint8Array(Math.ceil(this.cells.length / 8));
    for (let k = 0; k < this.cells.length; k++) if (this.cells[k]) bytes[k >> 3] |= 1 << (k & 7);
    let text = "";
    for (const b of bytes) text += String.fromCharCode(b);
    return `${this.cols}x${this.rows}:${btoa(text)}`;
  }

  /** Load a string from `serialize`; one for another grid size is ignored. Returns whether it loaded. */
  deserialize(data: string): boolean {
    const m = /^(\d+)x(\d+):(.*)$/.exec(data);
    if (!m || Number(m[1]) !== this.cols || Number(m[2]) !== this.rows) return false;
    const text = atob(m[3]);
    for (let k = 0; k < this.cells.length; k++) this.cells[k] = (text.charCodeAt(k >> 3) >> (k & 7)) & 1;
    this.revision++;
    return true;
  }
}
