/**
 * Generated retro ambience: a city's background sound made in code with
 * Web Audio, no recordings, through a lo-fi chain (noise played from 11 kHz
 * buffers, a low-pass and a 4-bit-ish quantiser) so it sits with pixel art.
 *
 * Layers, each following the state given to `set`:
 * - wind: band-passed noise whose pitch wanders, louder with the wind
 * - rain: hissing high noise with ticks, by the rain's strength
 * - hum: a low, slightly beating drone (generators, the city), more at night
 * - birds: short chirps now and then by day, fewer in rain
 * - crickets: pulsing high chirps on warm nights
 * - far off: now and then a siren's wail at night, a train horn, a dog
 * - on call (`bells`, `siren`): a bell tower striking the hour, a chime,
 *   an air raid siren's curfew warning or all clear
 *
 * And sounds placed in the world (`addSpot`): a generator's put-put
 * drone, a fire's crackle, water lapping. Each kind is one voice whose
 * loudness is the sum of its spots near the listener (`setListener`), and
 * whose stereo position leans towards them, so a hundred spots cost three
 * voices.
 *
 * Silent until `start()` (browsers need a user gesture first). `volume` 0 is
 * off. Owns its AudioContext; `dispose()` closes it.
 */

export interface AmbienceState {
  /** The clock's hour 0..24, or null (no clock: afternoon). */
  hour: number | null;
  /** 0..1 */
  wind: number;
  /** 0..1 */
  rain: number;
  /** Overall loudness 0..1. */
  volume: number;
}

const LOFI_RATE = 11025;

export type SpotKind = "generator" | "fire" | "water";

interface Voice {
  gain: GainNode;
  pan: StereoPannerNode;
  level: number;
}

/** How far each kind carries (world units) and how loud it is up close. */
const SPOT_REACH: Record<SpotKind, { reach: number; loud: number }> = {
  generator: { reach: 700, loud: 0.09 },
  fire: { reach: 450, loud: 0.07 },
  water: { reach: 900, loud: 0.12 },
};

export class RetroAmbience {
  private context: AudioContext | null = null;
  private master: GainNode | null = null;
  private wind: { gain: GainNode; filter: BiquadFilterNode } | null = null;
  private rain: GainNode | null = null;
  private hum: GainNode | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private state: AmbienceState = { hour: null, wind: 0, rain: 0, volume: 0.5 };
  private nextBird = 0;
  private nextCricket = 0;
  private nextFar = 0;
  private nextTick = 0;
  private nextCrackle = 0;
  private readonly spots: { kind: SpotKind; x: number; y: number; z: number }[] = [];
  private readonly voices = new Map<SpotKind, Voice>();
  private listener = { x: 0, y: 0, z: 0, rightX: 1, rightZ: 0, scale: 1 };

  /** The drone's loudness at night (0 = none). */
  humLevel = 0.012;

  get started(): boolean {
    return this.context !== null;
  }

  /** Start the sound (call from a user gesture, such as the first click). */
  start(): void {
    if (this.context) {
      void this.context.resume();
      return;
    }
    const AudioCtor =
      window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtor) return;
    const ctx = new AudioCtor();
    this.context = ctx;

    // The lo-fi chain: master -> low-pass -> quantiser -> out
    const crush = ctx.createWaveShaper();
    const curve = new Float32Array(1024);
    for (let i = 0; i < curve.length; i++) {
      const x = (i / (curve.length - 1)) * 2 - 1;
      // Fine enough steps that quiet layers do not turn into buzz
      curve[i] = Math.round(x * 64) / 64;
    }
    crush.curve = curve;
    const tone = ctx.createBiquadFilter();
    tone.type = "lowpass";
    tone.frequency.value = 4800;
    const master = ctx.createGain();
    master.gain.value = 0;
    master.connect(tone).connect(crush).connect(ctx.destination);
    this.master = master;

    // Two seconds of noise at a low sample rate: played back, it has the old samplers' grit
    const noise = ctx.createBuffer(1, LOFI_RATE * 2, LOFI_RATE);
    const data = noise.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;

    // Wind
    const windSource = this.loop(noise);
    const windFilter = ctx.createBiquadFilter();
    windFilter.type = "bandpass";
    windFilter.frequency.value = 500;
    windFilter.Q.value = 1.2;
    const windGain = ctx.createGain();
    windGain.gain.value = 0;
    windSource.connect(windFilter).connect(windGain).connect(master);
    this.wind = { gain: windGain, filter: windFilter };

    // Rain
    const rainSource = this.loop(noise, 1.37);
    const rainFilter = ctx.createBiquadFilter();
    rainFilter.type = "highpass";
    rainFilter.frequency.value = 1800;
    const rainGain = ctx.createGain();
    rainGain.gain.value = 0;
    rainSource.connect(rainFilter).connect(rainGain).connect(master);
    this.rain = rainGain;

    // Hum
    const humGain = ctx.createGain();
    humGain.gain.value = 0;
    const humFilter = ctx.createBiquadFilter();
    humFilter.type = "lowpass";
    humFilter.frequency.value = 220;
    for (const f of [55, 57.3, 110.4]) {
      const osc = ctx.createOscillator();
      osc.type = "triangle";
      osc.frequency.value = f;
      osc.connect(humFilter);
      osc.start();
    }
    humFilter.connect(humGain).connect(master);
    this.hum = humGain;

    // Placed sounds: one voice per kind
    const generator = this.voice("generator");
    const engine = ctx.createOscillator();
    engine.type = "square";
    engine.frequency.value = 46;
    const engineTone = ctx.createBiquadFilter();
    engineTone.type = "lowpass";
    engineTone.frequency.value = 260;
    const putput = ctx.createGain();
    putput.gain.value = 0.6;
    const beat = ctx.createOscillator();
    beat.frequency.value = 7.5;
    const beatDepth = ctx.createGain();
    beatDepth.gain.value = 0.4;
    beat.connect(beatDepth).connect(putput.gain);
    engine.connect(engineTone).connect(putput).connect(generator.gain);
    engine.start();
    beat.start();
    const water = this.voice("water");
    const lap = this.loop(noise, 0.61);
    const lapTone = ctx.createBiquadFilter();
    lapTone.type = "lowpass";
    lapTone.frequency.value = 520;
    const swell = ctx.createGain();
    swell.gain.value = 0.6;
    const wave = ctx.createOscillator();
    wave.frequency.value = 0.23;
    const waveDepth = ctx.createGain();
    waveDepth.gain.value = 0.4;
    wave.connect(waveDepth).connect(swell.gain);
    lap.connect(lapTone).connect(swell).connect(water.gain);
    wave.start();
    this.voice("fire");

    this.timer = setInterval(() => this.tick(), 100);
  }

  /** A sound at a place in the world (the listener's axes). */
  addSpot(kind: SpotKind, x: number, y: number, z: number): void {
    this.spots.push({ kind, x, y, z });
  }

  clearSpots(): void {
    this.spots.length = 0;
  }

  /**
   * Where the listener is (for example the camera's target, on the ground),
   * its right on the ground (for stereo), and how near the view is (1 close,
   * smaller when zoomed out: everything placed gets quieter).
   */
  setListener(x: number, y: number, z: number, rightX: number, rightZ: number, scale: number): void {
    this.listener = { x, y, z, rightX, rightZ, scale };
  }

  private voice(kind: SpotKind): Voice {
    const ctx = this.context!;
    const gain = ctx.createGain();
    gain.gain.value = 0;
    const pan = ctx.createStereoPanner();
    gain.connect(pan).connect(this.master!);
    const voice = { gain, pan, level: 0 };
    this.voices.set(kind, voice);
    return voice;
  }

  /** Each kind's loudness and lean from the spots near the listener. */
  private placeSpots(now: number): void {
    const l = this.listener;
    const sums = new Map<SpotKind, { level: number; side: number }>();
    for (const spot of this.spots) {
      const { reach, loud } = SPOT_REACH[spot.kind];
      const dx = spot.x - l.x;
      const dz = spot.z - l.z;
      // On the ground plane: the listener's height may be a camera's, not the ground's
      const d = Math.hypot(dx, dz);
      if (d >= reach) continue;
      const near = 1 - d / reach;
      const level = near * near * loud;
      const side = d > 1 ? (dx * l.rightX + dz * l.rightZ) / d : 0;
      const sum = sums.get(spot.kind) ?? { level: 0, side: 0 };
      sum.level += level;
      sum.side += side * level;
      sums.set(spot.kind, sum);
    }
    for (const [kind, voice] of this.voices) {
      const sum = sums.get(kind);
      const level = Math.min(SPOT_REACH[kind].loud * 1.5, sum?.level ?? 0) * l.scale;
      voice.level = level;
      // The fire's voice carries only its crackles, scheduled in tick
      if (kind !== "fire") voice.gain.gain.setTargetAtTime(level, now, 0.3);
      else voice.gain.gain.setTargetAtTime(level > 0 ? 1 : 0, now, 0.3);
      const lean = sum && sum.level > 0 ? Math.max(-1, Math.min(1, sum.side / sum.level)) * 0.8 : 0;
      voice.pan.pan.setTargetAtTime(lean, now, 0.3);
    }
  }

  set(state: Partial<AmbienceState>): void {
    this.state = { ...this.state, ...state };
  }

  private loop(buffer: AudioBuffer, rate = 1): AudioBufferSourceNode {
    const source = this.context!.createBufferSource();
    source.buffer = buffer;
    source.loop = true;
    source.playbackRate.value = rate;
    source.start();
    return source;
  }

  /** 0 by night .. 1 by day, from the hour. */
  private daylight(): number {
    const h = this.state.hour ?? 15;
    if (h < 5 || h > 20.5) return 0;
    if (h < 7) return (h - 5) / 2;
    if (h > 18.5) return (20.5 - h) / 2;
    return 1;
  }

  private tick(): void {
    const ctx = this.context;
    if (!ctx || !this.master || !this.wind || !this.rain || !this.hum) return;
    const now = ctx.currentTime;
    const s = this.state;
    const day = this.daylight();
    const smooth = 0.6;
    this.master.gain.setTargetAtTime(Math.max(0, Math.min(1, s.volume)), now, smooth);
    this.wind.gain.gain.setTargetAtTime(0.015 + 0.25 * s.wind, now, smooth);
    // The wind's pitch wanders, higher in gusts
    this.wind.filter.frequency.setTargetAtTime(
      320 + 500 * s.wind + 140 * Math.sin(now * 0.37) + 90 * Math.sin(now * 1.13),
      now,
      0.4,
    );
    this.rain.gain.setTargetAtTime(0.28 * s.rain, now, smooth);
    // Barely there: a city's low murmur, a little more at night
    this.hum.gain.setTargetAtTime(this.humLevel * (0.4 + 0.6 * (1 - day)), now, smooth);
    this.placeSpots(now);
    if (s.volume <= 0.001) return;

    const fire = this.voices.get("fire");
    if (fire && fire.level > 0.002 && now >= this.nextCrackle) {
      // Crackles and pops, more the nearer
      this.blip(
        700 + Math.random() * 2600,
        0.012 + Math.random() * 0.02,
        fire.level,
        "square",
        undefined,
        0,
        fire.gain,
      );
      this.nextCrackle = now + 0.03 + Math.random() * 0.25;
    }

    if (s.rain > 0.1 && now >= this.nextTick) {
      // Drips on tin
      this.blip(1800 + Math.random() * 1400, 0.03, 0.05 * s.rain, "square");
      this.nextTick = now + 0.05 + Math.random() * (0.5 / s.rain);
    }
    if (day > 0.2 && now >= this.nextBird) {
      if (Math.random() < 1 - s.rain) this.chirp(day);
      this.nextBird = now + 2 + Math.random() * 7;
    }
    const h = s.hour ?? 15;
    const night = h > 21 || h < 4;
    if (night && s.rain < 0.2 && now >= this.nextCricket) {
      this.crickets();
      this.nextCricket = now + 0.8 + Math.random() * 1.6;
    }
    if (now >= this.nextFar) {
      if (this.nextFar > 0) this.farOff(night);
      this.nextFar = now + 35 + Math.random() * 80;
    }
  }

  /** A short tone with a quick fade. */
  private blip(
    freq: number,
    length: number,
    gain: number,
    type: OscillatorType,
    sweepTo?: number,
    at = 0,
    out: AudioNode | null = null,
  ): void {
    const ctx = this.context!;
    const t = ctx.currentTime + at;
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t);
    if (sweepTo) osc.frequency.linearRampToValueAtTime(sweepTo, t + length);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(gain, t + Math.min(0.01, length * 0.2));
    g.gain.exponentialRampToValueAtTime(0.0001, t + length);
    osc.connect(g).connect(out ?? this.master!);
    osc.start(t);
    osc.stop(t + length + 0.02);
  }

  private chirp(day: number): void {
    const notes = 2 + Math.floor(Math.random() * 4);
    const base = 2200 + Math.random() * 1600;
    for (let i = 0; i < notes; i++) {
      this.blip(base * (1 + 0.15 * Math.random()), 0.06, 0.025 * day, "square", base * 1.3, i * 0.11);
    }
  }

  private crickets(): void {
    for (let i = 0; i < 6; i++) this.blip(4300, 0.018, 0.008, "square", undefined, i * 0.035);
  }

  /** Something far away: a siren at night, a train horn, a dog. */
  private farOff(night: boolean): void {
    const ctx = this.context!;
    const roll = Math.random();
    if (night && roll < 0.4) {
      // A siren's slow wail, quiet and muffled
      const osc = ctx.createOscillator();
      osc.type = "triangle";
      const t = ctx.currentTime;
      for (let k = 0; k < 4; k++) {
        osc.frequency.setValueAtTime(520, t + k * 1.6);
        osc.frequency.linearRampToValueAtTime(760, t + k * 1.6 + 0.8);
        osc.frequency.linearRampToValueAtTime(520, t + k * 1.6 + 1.6);
      }
      const lp = ctx.createBiquadFilter();
      lp.type = "lowpass";
      lp.frequency.value = 900;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(0.025, t + 1.5);
      g.gain.linearRampToValueAtTime(0, t + 6.4);
      osc.connect(lp).connect(g).connect(this.master!);
      osc.start(t);
      osc.stop(t + 6.5);
    } else if (roll < 0.75) {
      // A train horn: two notes together, long
      for (const f of [311, 370]) this.blip(f, 1.6, 0.018, "sawtooth");
    } else {
      // A dog, twice
      this.blip(420, 0.09, 0.03, "square", 260);
      this.blip(400, 0.09, 0.03, "square", 240, 0.25);
    }
  }

  /**
   * A bell tower striking: `strikes` slow strokes of one bell (`toll`), or a
   * four-note chime first and then the strokes on a deeper bell (`chimes`).
   * `level` is the loudness (a tower across the map is far and quiet), `pan`
   * -1..1 its side, `far` muffles it.
   */
  bells(kind: "toll" | "chimes", strikes: number, level: number, pan = 0, far = false): void {
    const ctx = this.context;
    if (!ctx || !this.master || level <= 0) return;
    const out = this.placed(pan, far ? 700 : 3200);
    let t = 0;
    if (kind === "chimes") {
      // A short phrase on the small bells
      for (const [k, note] of [392, 330, 349, 262].entries()) this.strike(note, t + k * 0.9, level * 0.6, 2.6, out);
      t += 4.6;
    }
    const base = kind === "chimes" ? 147 : 196;
    for (let k = 0; k < strikes; k++) this.strike(base, t + k * 2.4, level, 5, out);
  }

  /**
   * An air raid siren winding up and down: the curfew warning (`curfew`,
   * three slow wails) or the all clear (`clear`, one steady tone).
   */
  siren(kind: "curfew" | "clear", level: number, pan = 0, far = false): void {
    const ctx = this.context;
    if (!ctx || !this.master || level <= 0) return;
    const out = this.placed(pan, far ? 900 : 2400);
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = "sawtooth";
    const g = ctx.createGain();
    let end: number;
    if (kind === "curfew") {
      osc.frequency.setValueAtTime(140, t);
      for (let k = 0; k < 3; k++) {
        const s0 = t + k * 7;
        osc.frequency.linearRampToValueAtTime(620, s0 + 3.5);
        osc.frequency.linearRampToValueAtTime(220, s0 + 7);
      }
      end = t + 21;
    } else {
      osc.frequency.setValueAtTime(140, t);
      osc.frequency.linearRampToValueAtTime(560, t + 4);
      osc.frequency.setValueAtTime(560, t + 14);
      osc.frequency.linearRampToValueAtTime(120, t + 19);
      end = t + 19;
    }
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(level, t + 2.5);
    g.gain.setValueAtTime(level, end - 3);
    g.gain.linearRampToValueAtTime(0, end);
    osc.connect(g).connect(out);
    osc.start(t);
    osc.stop(end + 0.1);
  }

  /** A gain into a panner and a low-pass into the master, for one placed sound. */
  private placed(pan: number, cutoff: number): AudioNode {
    const ctx = this.context!;
    const lp = ctx.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.value = cutoff;
    const panner = ctx.createStereoPanner();
    panner.pan.value = Math.max(-1, Math.min(1, pan));
    lp.connect(panner).connect(this.master!);
    return lp;
  }

  /** One stroke of a bell: inharmonic partials, the high ones dying first. */
  private strike(freq: number, at: number, level: number, ring: number, out: AudioNode): void {
    const ctx = this.context!;
    const t = ctx.currentTime + at;
    const partials: [ratio: number, amp: number][] = [
      [0.5, 0.5],
      [1, 1],
      [1.19, 0.45],
      [1.5, 0.35],
      [2, 0.5],
      [2.74, 0.22],
      [3.0, 0.15],
    ];
    for (const [ratio, amp] of partials) {
      const osc = ctx.createOscillator();
      osc.type = "sine";
      osc.frequency.value = freq * ratio;
      const g = ctx.createGain();
      const life = ring / Math.sqrt(ratio + 0.5);
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(level * amp * 0.4, t + 0.008);
      g.gain.exponentialRampToValueAtTime(0.0001, t + life);
      osc.connect(g).connect(out);
      osc.start(t);
      osc.stop(t + life + 0.05);
    }
  }

  dispose(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    void this.context?.close();
    this.context = null;
    this.master = null;
  }
}
