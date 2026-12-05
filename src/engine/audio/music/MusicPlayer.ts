/**
 * Plays generated songs in the browser: renders them in workers
 * (`MusicWorker.ts`), keeps a few ready, and crossfades from one to the
 * next through Web Audio. It knows nothing of the game: the caller says
 * which song (a style, a seed, a medium), when, and how loud.
 *
 * Silent until `start()` (browsers need a user gesture first); songs can
 * be rendered before that. `dispose()` closes the context and the workers.
 */

import type { MusicStyle } from "./Composer";
import type { SongRequest, SongResult } from "./MusicWorker";
import type { Medium } from "./Renderer";

export interface SongSource {
  /** Names the rendering (the same key is the same samples). */
  key: string;
  style: MusicStyle;
  seed: number;
  medium: Medium;
  /**
   * A prerendered file of the same song (any format the browser decodes).
   * Fetched and decoded instead of rendered; a failed fetch falls back to
   * rendering from style and seed.
   */
  url?: string;
  /** Play through a small-speaker filter (a file kept in another medium heard on a radio). */
  filter?: "radio";
}

interface Playing {
  key: string;
  source: AudioBufferSourceNode;
  gain: GainNode;
  nodes: AudioNode[];
  started: number;
  duration: number;
}

export interface MusicPlayerOptions {
  /** Samples a second to render at (default 24000: the media keep nothing above 9 kHz). */
  rate?: number;
  /** Workers rendering at once (default 2: a wanted song need not wait behind a song for later). */
  workers?: number;
  /** Rendered songs kept besides the one playing (default 3). */
  keep?: number;
  /** Makes a worker; default the bundled `MusicWorker.ts`. */
  makeWorker?: () => Worker;
}

export class MusicPlayer {
  private context: AudioContext | null = null;
  private master: GainNode | null = null;
  private readonly rate: number;
  private readonly keep: number;
  private readonly workers: { worker: Worker; busy: string | null }[] = [];
  /** Songs ready to play, kept as the buffers they play from (one copy each), most recently used last. */
  private readonly ready = new Map<string, AudioBuffer>();
  private readonly waiting = new Map<string, { job: SongRequest; done: ((r: AudioBuffer | null) => void)[] }>();
  private readonly queue: string[] = [];
  private readonly loading = new Map<string, Promise<AudioBuffer | null>>();
  private playing: Playing | null = null;
  /** The newest play request: an older one finishing its render gives way. */
  private wanted = 0;
  private level = 0.5;
  /** Called when a song plays to its end (not when faded out for another). */
  onEnded: ((key: string) => void) | null = null;

  constructor(options: MusicPlayerOptions = {}) {
    this.rate = options.rate ?? 24000;
    this.keep = options.keep ?? 3;
    const make =
      options.makeWorker ?? (() => new Worker(new URL("./MusicWorker.ts", import.meta.url), { type: "module" }));
    for (let i = 0; i < (options.workers ?? 2); i++) {
      try {
        const slot = { worker: make(), busy: null as string | null };
        slot.worker.onmessage = (event: MessageEvent<SongResult>) => this.finished(slot, event.data);
        slot.worker.onerror = () => {
          const key = slot.busy;
          slot.busy = null;
          if (key) this.settle(key, null);
          this.pump();
        };
        this.workers.push(slot);
      } catch {
        // No workers (tests, old browsers): no music
      }
    }
  }

  get started(): boolean {
    return this.context !== null;
  }

  /** The key of the song playing (or fading in), null in silence. */
  get current(): string | null {
    return this.playing?.key ?? null;
  }

  /** Seconds left of the song playing (0 in silence). */
  get remaining(): number {
    const p = this.playing;
    if (!p || !this.context) return 0;
    return Math.max(0, p.started + p.duration - this.context.currentTime);
  }

  /** Overall loudness 0..1. */
  set volume(value: number) {
    this.level = Math.max(0, Math.min(1, value));
    if (this.context && this.master) this.master.gain.setTargetAtTime(this.level, this.context.currentTime, 0.2);
  }

  get volume(): number {
    return this.level;
  }

  /** Start the sound (call from a user gesture). */
  start(): void {
    if (this.context) {
      void this.context.resume();
      return;
    }
    const AudioCtor =
      window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtor) return;
    this.context = new AudioCtor();
    this.master = this.context.createGain();
    this.master.gain.value = this.level;
    this.master.connect(this.context.destination);
  }

  isReady(key: string): boolean {
    return this.ready.has(key);
  }

  /** Render a song ahead, to play later without a wait. */
  prepare(song: SongSource): Promise<boolean> {
    return this.render(song, false).then((r) => r !== null);
  }

  /**
   * Play the song, fading the one playing out over `fade` seconds as it
   * fades in. If it is not rendered yet the current one plays on until it
   * is. A later call wins over one still waiting for its render.
   */
  async play(song: SongSource, fade = 2.5): Promise<boolean> {
    const ticket = ++this.wanted;
    const buffer = await this.render(song, true);
    if (!buffer || ticket !== this.wanted) return false;
    const ctx = this.context;
    const master = this.master;
    if (!ctx || !master) return false;
    if (this.playing?.key === song.key) return true;
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    const gain = ctx.createGain();
    const now = ctx.currentTime;
    gain.gain.setValueAtTime(fade > 0 && this.playing ? 0 : 1, now);
    if (fade > 0 && this.playing) gain.gain.linearRampToValueAtTime(1, now + fade);
    const nodes = song.filter === "radio" ? radioChain(ctx) : [];
    let tail: AudioNode = source;
    for (const node of nodes) tail = tail.connect(node);
    tail.connect(gain).connect(master);
    this.fadeOut(fade);
    const playing: Playing = { key: song.key, source, gain, nodes, started: now, duration: buffer.duration };
    source.onended = () => {
      if (this.playing !== playing) return;
      this.playing = null;
      this.onEnded?.(song.key);
    };
    source.start(now);
    this.playing = playing;
    return true;
  }

  /** Fade the song playing out to silence. */
  stop(fade = 2): void {
    this.wanted++;
    this.fadeOut(fade);
  }

  private fadeOut(fade: number): void {
    const p = this.playing;
    const ctx = this.context;
    if (!p || !ctx) return;
    this.playing = null;
    const now = ctx.currentTime;
    p.gain.gain.cancelScheduledValues(now);
    p.gain.gain.setValueAtTime(p.gain.gain.value, now);
    p.gain.gain.linearRampToValueAtTime(0, now + Math.max(0.05, fade));
    p.source.onended = () => {
      for (const node of p.nodes) node.disconnect();
      p.gain.disconnect();
    };
    try {
      p.source.stop(now + Math.max(0.05, fade) + 0.05);
    } catch {
      // Already stopped
    }
  }

  private render(song: SongSource, urgent: boolean): Promise<AudioBuffer | null> {
    const have = this.ready.get(song.key);
    if (have) {
      // Most recently used last
      this.ready.delete(song.key);
      this.ready.set(song.key, have);
      return Promise.resolve(have);
    }
    if (song.url) {
      const pending = this.loading.get(song.key);
      if (pending) return pending;
      const url = song.url;
      const load = this.load(url)
        .then((audio) => {
          this.keepReady(song.key, audio);
          return audio;
        })
        .catch(() => this.render({ ...song, url: undefined }, urgent))
        .finally(() => this.loading.delete(song.key));
      this.loading.set(song.key, load);
      return load;
    }
    if (this.workers.length === 0) return Promise.resolve(null);
    return new Promise((resolve) => {
      const pending = this.waiting.get(song.key);
      if (pending) {
        pending.done.push(resolve);
        if (urgent) this.toFront(song.key);
        return;
      }
      const job: SongRequest = {
        key: song.key,
        style: song.style,
        seed: song.seed,
        medium: song.medium,
        rate: this.rate,
      };
      this.waiting.set(song.key, { job, done: [resolve] });
      if (urgent) this.queue.unshift(song.key);
      else this.queue.push(song.key);
      this.pump();
    });
  }

  /**
   * Fetch and decode a file at the player's rate (the files are made at it),
   * not the sound card's: a 48 kHz context would decode to twice the samples.
   */
  private async load(url: string): Promise<AudioBuffer> {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`${url}: ${response.status}`);
    const data = await response.arrayBuffer();
    return new OfflineAudioContext(2, 1, this.rate).decodeAudioData(data);
  }

  /** A worker's samples as a buffer to play (null where the browser cannot make one). */
  private toBuffer(result: SongResult): AudioBuffer | null {
    const options = { numberOfChannels: 2, length: result.left.length, sampleRate: result.rate };
    let buffer: AudioBuffer;
    try {
      buffer = new AudioBuffer(options);
    } catch {
      if (!this.context) return null;
      buffer = this.context.createBuffer(2, options.length, options.sampleRate);
    }
    buffer.copyToChannel(result.left as Float32Array<ArrayBuffer>, 0);
    buffer.copyToChannel(result.right as Float32Array<ArrayBuffer>, 1);
    return buffer;
  }

  private keepReady(key: string, audio: AudioBuffer): void {
    this.ready.set(key, audio);
    while (this.ready.size > this.keep) {
      const oldest = this.ready.keys().next().value as string;
      this.ready.delete(oldest);
    }
  }

  private toFront(key: string): void {
    const i = this.queue.indexOf(key);
    if (i > 0) {
      this.queue.splice(i, 1);
      this.queue.unshift(key);
    }
  }

  private pump(): void {
    for (const slot of this.workers) {
      if (slot.busy || this.queue.length === 0) continue;
      const key = this.queue.shift() as string;
      const pending = this.waiting.get(key);
      if (!pending) continue;
      slot.busy = key;
      slot.worker.postMessage(pending.job);
    }
  }

  private finished(slot: { busy: string | null }, result: SongResult): void {
    slot.busy = null;
    const audio = result.error || result.left.length === 0 ? null : this.toBuffer(result);
    if (audio) this.keepReady(result.key, audio);
    this.settle(result.key, audio);
    this.pump();
  }

  private settle(key: string, audio: AudioBuffer | null): void {
    const pending = this.waiting.get(key);
    this.waiting.delete(key);
    for (const done of pending?.done ?? []) done(audio);
  }

  dispose(): void {
    this.fadeOut(0);
    for (const slot of this.workers) slot.worker.terminate();
    this.workers.length = 0;
    void this.context?.close();
    this.context = null;
  }
}

/** A small speaker: narrow band, a mid bump, a little drive, mono. */
function radioChain(ctx: BaseAudioContext): AudioNode[] {
  const mono = ctx.createGain();
  mono.channelCount = 1;
  mono.channelCountMode = "explicit";
  mono.channelInterpretation = "speakers";
  const filter = (type: BiquadFilterType, frequency: number, gain = 0): BiquadFilterNode => {
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.value = frequency;
    f.gain.value = gain;
    return f;
  };
  const drive = ctx.createWaveShaper();
  const curve = new Float32Array(1024);
  for (let i = 0; i < curve.length; i++) {
    const x = (i / (curve.length - 1)) * 2 - 1;
    curve[i] = Math.tanh(x * 1.8) / Math.tanh(1.8);
  }
  drive.curve = curve;
  const level = ctx.createGain();
  level.gain.value = 1.15;
  return [
    mono,
    filter("highpass", 260),
    filter("lowpass", 3300),
    filter("lowpass", 3300),
    filter("peaking", 1200, 4),
    drive,
    level,
  ];
}
