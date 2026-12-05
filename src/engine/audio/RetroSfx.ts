/**
 * Tiny generated one-shot sounds (lo-fi, like RetroAmbience): a falling
 * hum, a noise burst, a low click. Every caller shares one lazily made
 * AudioContext, so making a new instance per map or per fight does not
 * pile up contexts. Without an audio device the calls are silent.
 */

let shared: AudioContext | null = null;
let master: GainNode | null = null;
let level: () => number = () => 1;

/** Where the effects' loudness (0 to 1) comes from, read at each sound; 1 until a game sets it. */
export function setRetroSfxLevel(source: () => number): void {
  level = source;
}

function audio(): AudioContext | null {
  try {
    shared ??= new AudioContext();
    if (shared.state === "suspended") void shared.resume();
    if (!master) {
      master = shared.createGain();
      master.connect(shared.destination);
    }
    const v = level();
    master.gain.value = Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 1;
    return shared;
  } catch {
    return null;
  }
}

/** The effects' output: every sound goes through the shared loudness. */
function out(c: AudioContext): AudioNode {
  return master ?? c.destination;
}

/** A falling hum: the city's power dying. */
export function sfxPowerDown(): void {
  const c = audio();
  if (!c) return;
  const o = c.createOscillator();
  const g = c.createGain();
  o.type = "sawtooth";
  o.frequency.setValueAtTime(120, c.currentTime);
  o.frequency.exponentialRampToValueAtTime(28, c.currentTime + 0.9);
  g.gain.setValueAtTime(0.08, c.currentTime);
  g.gain.exponentialRampToValueAtTime(0.001, c.currentTime + 1);
  o.connect(g).connect(out(c));
  o.start();
  o.stop(c.currentTime + 1);
}

/** A burst of filtered noise: a floodlight's contactor, a shot, a thump. */
export function sfxBurst(length = 0.08, level = 0.25, pitch = 1800): void {
  const c = audio();
  if (!c) return;
  const buffer = c.createBuffer(1, Math.ceil(c.sampleRate * length), c.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / data.length) ** 2;
  const source = c.createBufferSource();
  source.buffer = buffer;
  const filter = c.createBiquadFilter();
  filter.type = "lowpass";
  filter.frequency.value = pitch;
  const g = c.createGain();
  g.gain.value = level;
  source.connect(filter).connect(g).connect(out(c));
  source.start();
}

/** A low square click falling in pitch: a switch, a breaker. */
export function sfxClick(): void {
  const c = audio();
  if (!c) return;
  const o = c.createOscillator();
  const g = c.createGain();
  o.type = "square";
  o.frequency.setValueAtTime(140, c.currentTime);
  o.frequency.exponentialRampToValueAtTime(50, c.currentTime + 0.12);
  g.gain.setValueAtTime(0.15, c.currentTime);
  g.gain.exponentialRampToValueAtTime(0.001, c.currentTime + 0.15);
  o.connect(g).connect(out(c));
  o.start();
  o.stop(c.currentTime + 0.16);
}

/** A pea whistle: a shrill trill, two short blasts. */
export function sfxWhistle(level = 0.07): void {
  const c = audio();
  if (!c) return;
  for (const [start, length] of [
    [0, 0.22],
    [0.3, 0.45],
  ] as const) {
    const o = c.createOscillator();
    const trill = c.createOscillator();
    const depth = c.createGain();
    const g = c.createGain();
    o.type = "square";
    o.frequency.value = 2400;
    trill.frequency.value = 28;
    depth.gain.value = 260;
    trill.connect(depth).connect(o.frequency);
    const t = c.currentTime + start;
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(level, t + 0.02);
    g.gain.setValueAtTime(level, t + length - 0.04);
    g.gain.linearRampToValueAtTime(0, t + length);
    o.connect(g).connect(out(c));
    o.start(t);
    trill.start(t);
    o.stop(t + length);
    trill.stop(t + length);
  }
}

/** A hand-cranked siren: a wail rising as the handle turns, falling away. */
export function sfxCrankSiren(level = 0.05): void {
  const c = audio();
  if (!c) return;
  const o = c.createOscillator();
  const g = c.createGain();
  o.type = "sawtooth";
  const t = c.currentTime;
  o.frequency.setValueAtTime(260, t);
  o.frequency.linearRampToValueAtTime(760, t + 1.3);
  o.frequency.linearRampToValueAtTime(380, t + 2.4);
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(level, t + 0.4);
  g.gain.linearRampToValueAtTime(0, t + 2.4);
  const filter = c.createBiquadFilter();
  filter.type = "lowpass";
  filter.frequency.value = 1400;
  o.connect(filter).connect(g).connect(out(c));
  o.start(t);
  o.stop(t + 2.5);
}

/** A car horn: two flat honks. */
export function sfxHorn(level = 0.05): void {
  const c = audio();
  if (!c) return;
  for (const start of [0, 0.32]) {
    const o = c.createOscillator();
    const g = c.createGain();
    o.type = "square";
    o.frequency.value = 330;
    const t = c.currentTime + start;
    g.gain.setValueAtTime(level, t);
    g.gain.setValueAtTime(0, t + 0.22);
    o.connect(g).connect(out(c));
    o.start(t);
    o.stop(t + 0.25);
  }
}
