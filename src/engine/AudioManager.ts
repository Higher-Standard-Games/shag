import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { Scene } from "@babylonjs/core/scene";
import { AssetLoader } from "./AssetLoader";
import {
  AudioV2Sfx,
  type LoopSfxPlayOptions,
  type SfxChannel,
  type SfxLoop,
  type SpatialSfxPlayOptions,
} from "./audio/AudioV2Sfx";
import type { SfxSink } from "./audio/SfxSink";
import { background } from "./core/AsyncErrors";
import { Cvar } from "./core/Cvar";
import { devLog } from "./core/DevLog";
import { PK3Index } from "./loader/pk3/PK3Index";
import { PK3Loader } from "./loader/pk3/PK3Loader";

// Playlist types
export interface PlaylistTrack {
  file: string;
  title?: string;
}

export interface Playlist {
  name?: string;
  loop?: boolean;
  shuffle?: boolean;
  tracks: PlaylistTrack[];
}

/** The channel volumes: Warsow's cvars, each a share of `s_sfxvolume`. */
const CHANNEL_CVARS: ReadonlyArray<readonly [string, SfxChannel, string]> = [
  ["cg_volume_effects", "effects", "Weapons, impacts and the world (0-1)"],
  ["cg_volume_players", "players", "Other players' voices and steps (0-1)"],
  ["cg_volume_hitsound", "hits", "Hit and kill confirmation (0-1)"],
  ["cg_volume_announcer", "announcer", "The announcer (0-1)"],
];
const DEFAULT_SFX_VOLUME = 1;

export class AudioManager {
  private sfxSink: SfxSink | null = null;

  public ownSfxSink(sink: SfxSink): () => void {
    if (this.sfxSink) throw new Error("SFX presentation already has an owner");
    this.sfxSink = sink;
    let released = false;
    return () => {
      if (!released && this.sfxSink === sink) this.sfxSink = null;
      released = true;
    };
  }

  public readSfxBytes(path: string): Promise<ArrayBuffer> {
    return this.sfxBackend.readSourceBytes(path);
  }

  public get hasSfxSink(): boolean {
    return this.sfxSink !== null;
  }

  public getSfxPresentationTime(): number {
    return this.sfxSink?.nowMs ?? performance.now();
  }
  private static instance: AudioManager | null = null;

  /** Clear the cached singleton so ServiceLocator re-inits a fresh one (QA-WO13). */
  static resetInstance(): void {
    AudioManager.instance = null;
  }

  private currentMusic: HTMLAudioElement | null = null;
  private fadingOutMusic: HTMLAudioElement | null = null;
  private musicVolume = 0.5;
  private musicEnabled = true;

  // Sound effects state
  private sfxVolume = DEFAULT_SFX_VOLUME;
  private sfxEnabled = true;
  private readonly sfxBackend = new AudioV2Sfx();
  private sfxMuteCount = 0;

  /** Temporarily silence gameplay audio without changing saved settings or music. */
  public muteSfx(): () => void {
    this.sfxMuteCount++;
    this.sfxBackend.setMuted(true);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      if (--this.sfxMuteCount === 0) this.sfxBackend.setMuted(false);
    };
  }

  private fadeInterval: number | null = null;

  // Playlist state
  private currentPlaylist: Playlist | null = null;
  private currentTrackIndex = 0;
  private playlistName: string | null = null;
  private readonly mutedPlaylists = new Set<string>();
  private isPlayingPlaylist = false;
  /**
   * Playlists put aside by `switchPlaylist`, by name: the track each was on,
   * paused where it was, to carry on from there when switched back to.
   */
  private readonly parked = new Map<
    string,
    { playlist: Playlist; trackIndex: number; audio: HTMLAudioElement | null; fade: number | null }
  >();
  /** The newest playlist request; one still loading when a newer one comes gives way. */
  private playlistRequest = 0;

  /** Map of active audio elements to their associated Blob URLs for proper cleanup */
  private audioBlobUrls: Map<HTMLAudioElement, string> = new Map();
  /** Tracking the latest request ID to prevent race conditions in async loading */
  private loadingRequestId = 0;

  private constructor() {
    // Register cvars immediately so they're available even if init() isn't called
    this.registerCvars();
  }

  public static getInstance(): AudioManager {
    if (!AudioManager.instance) {
      AudioManager.instance = new AudioManager();
    }
    return AudioManager.instance;
  }

  public async init(scene?: Scene): Promise<void> {
    // Music volume and on/off come from s_volume and s_musicenabled, which hold
    // the player's saved choice; the game config must not override them.
    this.sfxBackend.setVolume(this.sfxVolume);
    await this.sfxBackend.init(scene);
    // Cvars are registered in constructor
  }

  /**
   * Register audio cvars for console control.
   * Call after ConsoleCommandRegistry is initialized.
   */
  public registerCvars(): void {
    Cvar.register("s_volume", this.musicVolume, {
      type: "float",
      min: 0,
      max: 1,
      description: "Music volume (0-1)",
      onChange: (v) => this.setMusicVolume(v as number),
    });

    Cvar.register("s_musicenabled", this.musicEnabled, {
      type: "bool",
      description: "Music enabled (0/1)",
      onChange: (v) => this.setMusicEnabled(v as boolean),
    });

    Cvar.register("s_sfxvolume", DEFAULT_SFX_VOLUME, {
      type: "float",
      min: 0,
      max: 1,
      description: "Sound effects volume (0-1)",
      onChange: (v) => this.setSfxVolume(v as number),
    });

    Cvar.register("s_sfxenabled", this.sfxEnabled, {
      type: "bool",
      description: "Sound effects enabled (0/1)",
      onChange: (v) => this.setSfxEnabled(v as boolean),
    });
    this.setSfxVolume(Cvar.getNumber("s_sfxvolume"));
    // Registering keeps a saved value without calling onChange, so take it here.
    this.musicVolume = Cvar.getNumber("s_volume");
    this.musicEnabled = Cvar.getBool("s_musicenabled");
    this.sfxEnabled = Cvar.getBool("s_sfxenabled");

    // Each channel's share of the effects volume, under Warsow's names
    for (const [name, channel, description] of CHANNEL_CVARS) {
      Cvar.register(name, 1, {
        type: "float",
        min: 0,
        max: 1,
        description,
        onChange: (v) => this.sfxBackend.setChannelVolume(channel, v as number),
      });
      this.sfxBackend.setChannelVolume(channel, Cvar.getNumber(name));
    }

    devLog(`[AudioManager] Registered ${4 + CHANNEL_CVARS.length} cvars`);
  }

  /**
   * Unlock browser audio context after user interaction.
   * Must be called from a user gesture (click/tap) to satisfy browser policies.
   */
  public unlockAudio(): void {
    void this.sfxBackend
      .unlock()
      .then(() => devLog("[AudioManager] Audio context unlocked"))
      .catch((error) => console.warn("[AudioManager] Audio unlock failed:", error));
  }

  public playMusic(key: string, loop = true, fadeIn = true): void {
    if (!this.musicEnabled) return;

    const audio = AssetLoader.getInstance().getAudio(key);
    if (!audio) {
      console.warn(`[AudioManager] Audio not found: ${key}`);
      return;
    }

    // Stop current music
    this.stopMusic(fadeIn);

    // Clone the audio element so we can play it multiple times
    this.currentMusic = audio.cloneNode(true) as HTMLAudioElement;
    this.currentMusic.loop = loop;
    this.currentMusic.volume = fadeIn ? 0 : this.musicVolume;

    this.currentMusic.play().catch((e) => {
      console.warn("Audio autoplay blocked:", e);
    });

    if (fadeIn) {
      this.fadeInMusic();
    }
  }

  public stopMusic(fadeOut = true): void {
    // Also stop any music that's currently fading out
    if (this.fadingOutMusic) {
      this.fadingOutMusic.pause();
      this.fadingOutMusic = null;
    }

    if (!this.currentMusic) return;

    if (fadeOut) {
      this.fadeOutMusic();
    } else {
      if (this.currentMusic) {
        this.currentMusic.pause();
        this.currentMusic.src = ""; // Clear source

        // Cleanup Blob URL if this element had one
        const blobUrl = this.audioBlobUrls.get(this.currentMusic);
        if (blobUrl) {
          URL.revokeObjectURL(blobUrl);
          this.audioBlobUrls.delete(this.currentMusic);
        }

        this.currentMusic = null;
      }
    }
  }

  private fadeInMusic(): void {
    if (!this.currentMusic) return;

    if (this.fadeInterval) {
      clearInterval(this.fadeInterval);
    }

    let volume = 0;
    this.fadeInterval = window.setInterval(() => {
      if (!this.currentMusic) {
        if (this.fadeInterval) clearInterval(this.fadeInterval);
        return;
      }

      volume += 0.02;
      if (volume >= this.musicVolume) {
        this.currentMusic.volume = this.musicVolume;
        if (this.fadeInterval) clearInterval(this.fadeInterval);
      } else {
        this.currentMusic.volume = volume;
      }
    }, 50);
  }

  private fadeOutMusic(): void {
    if (!this.currentMusic && !this.fadingOutMusic) return;

    if (this.fadeInterval) {
      clearInterval(this.fadeInterval);
    }

    // Stop any previously fading music immediately
    if (this.fadingOutMusic) {
      this.fadingOutMusic.pause();
      this.fadingOutMusic = null;
    }

    const musicToFade = this.currentMusic;
    this.currentMusic = null;

    if (!musicToFade) return;

    // Track the fading music so we can stop it if needed
    this.fadingOutMusic = musicToFade;

    this.fadeInterval = window.setInterval(() => {
      if (musicToFade.volume > 0.02) {
        musicToFade.volume -= 0.02;
      } else {
        musicToFade.pause();
        musicToFade.src = ""; // Clear source

        // Cleanup Blob URL when fade finished
        const blobUrl = this.audioBlobUrls.get(musicToFade);
        if (blobUrl) {
          URL.revokeObjectURL(blobUrl);
          this.audioBlobUrls.delete(musicToFade);
        }

        this.fadingOutMusic = null;
        if (this.fadeInterval) clearInterval(this.fadeInterval);
      }
    }, 50);
  }

  public setMusicVolume(volume: number): void {
    this.musicVolume = Math.max(0, Math.min(1, volume));
    if (this.currentMusic) {
      this.currentMusic.volume = this.musicVolume;
    }
  }

  public setMusicEnabled(enabled: boolean): void {
    if (this.musicEnabled === enabled) return;
    this.musicEnabled = enabled;
    if (!enabled) {
      this.loadingRequestId++; // a track still loading must not start
      this.stopMusic(false);
    } else if (this.isPlayingPlaylist && !this.currentMusic) {
      void this.playCurrentTrack(true);
    }
  }

  /**
   * Keep one playlist silent, by its name, without turning music off. It stays
   * the current playlist while muted and plays again when unmuted; other
   * playlists play as usual.
   */
  public setPlaylistMuted(name: string, muted: boolean): void {
    if (muted === this.mutedPlaylists.has(name)) return;
    if (muted) this.mutedPlaylists.add(name);
    else this.mutedPlaylists.delete(name);
    if (this.playlistName !== name) return;
    if (muted) {
      this.loadingRequestId++; // a track still loading must not start
      this.stopMusic(true);
    } else if (this.isPlayingPlaylist && !this.currentMusic) {
      background(this.playCurrentTrack(true), "AudioManager");
    }
  }

  public isPlaylistMuted(name: string): boolean {
    return this.mutedPlaylists.has(name);
  }

  public getMusicVolume(): number {
    return this.musicVolume;
  }

  public isMusicEnabled(): boolean {
    return this.musicEnabled;
  }

  // ==================== Sound Effects ====================

  /**
   * Play a sound effect (one-shot, no looping)
   */
  public playSfx(key: string, volumeMultiplier = 1.0): void {
    if (this.sfxSink) {
      this.sfxSink.play2D(AssetLoader.getInstance().getAudio(key)?.src || key, { volume: volumeMultiplier });
      return;
    }
    if (!this.sfxEnabled) return;

    const audio = AssetLoader.getInstance().getAudio(key);
    const source = audio?.src || key;
    void this.sfxBackend.play2D(source, { volume: volumeMultiplier });
  }

  /** Decode a set of short SFX into the Babylon Audio V2 buffer cache. */
  public async preloadSfx(paths: readonly string[], options?: LoopSfxPlayOptions): Promise<void> {
    if (this.sfxSink) return this.sfxSink.preload(paths, options);
    if (!this.sfxEnabled) return;
    await this.sfxBackend.preload(paths, options);
  }

  /** Play a listener-relative sound without HTMLAudioElement cloning. */
  public playSfx2D(path: string, volumeMultiplier = 1.0, maxInstances = 8, channel?: SfxChannel): void {
    if (this.sfxSink) {
      this.sfxSink.play2D(path, { volume: volumeMultiplier, maxInstances, channel });
      return;
    }
    if (!this.sfxEnabled) return;
    void this.sfxBackend.play2D(path, { volume: volumeMultiplier, maxInstances, channel });
  }

  /** Play a bounded one-shot at an engine-world position. */
  public playSfx3D(
    path: string,
    position: { x: number; y: number; z: number },
    options: SpatialSfxPlayOptions = {},
  ): void {
    if (this.sfxSink) {
      this.sfxSink.play3D(path, position, options);
      return;
    }
    if (!this.sfxEnabled) return;
    void this.sfxBackend.play3D(path, new Vector3(position.x, position.y, position.z), options);
  }

  /**
   * Loop a sound at an engine-world position (or everywhere, when `position` is
   * null) until the handle stops it. The handle can move a spatial source;
   * `signal` cancels pending creation. Loops keep running while SFX is off,
   * silenced, so turning SFX back on restores them.
   */
  public playLoop3D(
    path: string,
    position: { x: number; y: number; z: number } | null,
    options: LoopSfxPlayOptions = {},
    signal?: AbortSignal,
  ): Promise<SfxLoop | null> {
    if (this.sfxSink) return this.sfxSink.playLoop3D(path, position, options, signal);
    const at = position ? new Vector3(position.x, position.y, position.z) : null;
    return this.sfxBackend.playLoop3D(path, at, options, signal);
  }

  /**
   * Play general UI click sound (for taps, selections, etc.)
   */
  public playClick(): void {
    this.playSfx("ui_click", 0.5);
  }

  /**
   * Play 3D button press sound (deeper, more tactile)
   */
  public playButtonPress(): void {
    this.playSfx("button_press", 0.6);
  }

  public setSfxVolume(volume: number): void {
    this.sfxVolume = Math.max(0, Math.min(1, volume));
    this.sfxBackend.setVolume(this.sfxVolume);
  }

  public setSfxEnabled(enabled: boolean): void {
    this.sfxEnabled = enabled;
    this.sfxBackend.setLoopsMuted(!enabled);
  }

  /** Muffle the game's effects, 0 (open) – 1, through a low-pass at `cutoffHz`; music is left clear. */
  public setSfxMuffle(amount: number, cutoffHz: number): void {
    this.sfxBackend.setMuffle(amount, cutoffHz);
  }

  public getSfxVolume(): number {
    return this.sfxVolume;
  }

  public isSfxEnabled(): boolean {
    return this.sfxEnabled;
  }

  // ==================== Playlist System ====================

  /**
   * Start playing a playlist
   * @param playlist The playlist to play
   * @param name Optional name to identify the playlist (prevents reloading same playlist)
   */
  public startPlaylist(playlist: Playlist, name?: string): void {
    // If same playlist is already playing, don't restart
    if (name && this.playlistName === name && this.isPlayingPlaylist) {
      devLog(`[AudioManager] Playlist "${name}" already playing, skipping reload`);
      return;
    }
    // Started afresh, a playlist put aside earlier is not carried on
    if (name) this.discardParked(name);

    devLog(
      `[AudioManager] Starting playlist: ${playlist.name || name || "unnamed"} with ${playlist.tracks.length} tracks`,
    );

    // Invalidate any in-flight async track loads from the previous playlist.
    // playCurrentTrack checks loadingRequestId after each await; bumping it here
    // ensures old loads abort before they call audio.play().
    this.loadingRequestId++;

    // Stop any currently playing music immediately (no crossfade between playlists)
    this.stopMusic(false);

    this.currentPlaylist = playlist;
    this.playlistName = name || null;
    this.currentTrackIndex = 0;
    this.isPlayingPlaylist = true;

    // Shuffle if needed
    if (playlist.shuffle) {
      this.shufflePlaylist();
    }

    // With music off the playlist is remembered, and starts when music is turned on.
    if (this.musicEnabled) background(this.playCurrentTrack(true), "AudioManager");
  }

  /**
   * Load and start a playlist from a URL
   * @param playlistUrl URL to the playlist JSON file
   */
  public async loadPlaylist(playlistUrl: string): Promise<void> {
    const request = ++this.playlistRequest;
    try {
      const playlist = await this.readPlaylist(playlistUrl);
      // A newer request has the music now
      if (request !== this.playlistRequest) return;
      this.startPlaylist(playlist, playlistUrl);
    } catch (e) {
      console.error(`[AudioManager] Failed to load playlist: ${playlistUrl}`, e);
    }
  }

  /**
   * Cross over to another playlist, putting this one aside where it is. The
   * playing track fades out and pauses, and the other playlist fades in: from
   * where it was paused if it was put aside before, from its start if not.
   * Switching back carries the first one on from its paused spot.
   */
  public async switchPlaylist(playlistUrl: string): Promise<void> {
    const request = ++this.playlistRequest;
    if (this.playlistName === playlistUrl && this.isPlayingPlaylist) return;
    const resumed = this.parked.get(playlistUrl);
    let playlist = resumed?.playlist;
    if (!playlist) {
      try {
        playlist = await this.readPlaylist(playlistUrl);
      } catch (e) {
        console.error(`[AudioManager] Failed to load playlist: ${playlistUrl}`, e);
        return;
      }
      if (request !== this.playlistRequest) return;
    }

    this.parkCurrent();
    this.parked.delete(playlistUrl);
    this.currentPlaylist = playlist;
    this.playlistName = playlistUrl;
    this.isPlayingPlaylist = true;
    const audible = this.musicEnabled && !this.mutedPlaylists.has(playlistUrl);
    if (resumed) {
      // Still fading out from being put aside: it comes back from here instead
      if (resumed.fade !== null) clearInterval(resumed.fade);
      this.currentTrackIndex = resumed.trackIndex;
      this.currentMusic = resumed.audio;
      if (this.currentMusic && audible) {
        this.currentMusic.volume = 0;
        this.currentMusic.play().catch((e) => console.warn("[AudioManager] Resumed track blocked:", e));
        this.fadeInMusic();
      } else if (!this.currentMusic && audible) {
        background(this.playCurrentTrack(true), "AudioManager");
      }
      return;
    }
    this.currentTrackIndex = 0;
    if (playlist.shuffle) this.shufflePlaylist();
    if (audible) background(this.playCurrentTrack(true), "AudioManager");
  }

  /** A playlist's JSON, from a loaded package or the server. */
  private async readPlaylist(playlistUrl: string): Promise<Playlist> {
    const pk3 = PK3Loader.getInstance();
    if (pk3.hasFile(playlistUrl)) {
      const buffer = await pk3.getFile(playlistUrl);
      if (!buffer) throw new Error("Failed to read playlist from PK3");
      devLog(`[AudioManager] Loaded playlist from PK3: ${playlistUrl}`);
      return JSON.parse(new TextDecoder().decode(buffer)) as Playlist;
    }
    const response = await fetch(playlistUrl);
    if (!response.ok) throw new Error(`HTTP ${response.status}: ${response.statusText}`);
    devLog(`[AudioManager] Loaded playlist from URL: ${playlistUrl}`);
    return (await response.json()) as Playlist;
  }

  /** Put the current playlist aside: its track fades out and pauses where it is, to be carried on later. */
  private parkCurrent(): void {
    this.loadingRequestId++; // a track still loading for it must not start
    if (this.fadeInterval) {
      clearInterval(this.fadeInterval);
      this.fadeInterval = null;
    }
    if (this.fadingOutMusic) {
      this.fadingOutMusic.pause();
      this.fadingOutMusic = null;
    }
    const audio = this.currentMusic;
    this.currentMusic = null;
    const entry =
      this.currentPlaylist && this.playlistName
        ? { playlist: this.currentPlaylist, trackIndex: this.currentTrackIndex, audio, fade: null as number | null }
        : null;
    if (entry && this.playlistName) {
      this.discardParked(this.playlistName);
      this.parked.set(this.playlistName, entry);
    }
    if (!audio) return;
    const fade = window.setInterval(() => {
      if (audio.volume > 0.02) {
        audio.volume -= 0.02;
        return;
      }
      audio.volume = 0;
      audio.pause();
      clearInterval(fade);
      if (entry) entry.fade = null;
    }, 50);
    if (entry) entry.fade = fade;
  }

  /** Forget a playlist put aside, and free its track. */
  private discardParked(name: string): void {
    const parked = this.parked.get(name);
    if (!parked) return;
    this.parked.delete(name);
    if (parked.fade !== null) clearInterval(parked.fade);
    const audio = parked.audio;
    if (!audio) return;
    audio.pause();
    audio.src = "";
    const blobUrl = this.audioBlobUrls.get(audio);
    if (blobUrl) {
      URL.revokeObjectURL(blobUrl);
      this.audioBlobUrls.delete(audio);
    }
  }

  /**
   * Stop the current playlist
   */
  public stopPlaylist(fadeOut = true): void {
    this.isPlayingPlaylist = false;
    this.currentPlaylist = null;
    this.playlistName = null;
    this.stopMusic(fadeOut);
  }

  /**
   * Play the current track in the playlist
   */
  private failedTrackAttempts = 0;

  private async playCurrentTrack(fadeIn = true): Promise<void> {
    if (!this.currentPlaylist || !this.isPlayingPlaylist || !this.musicEnabled) return;
    if (this.playlistName !== null && this.mutedPlaylists.has(this.playlistName)) return;

    const track = this.currentPlaylist.tracks[this.currentTrackIndex];
    if (!track) {
      console.warn(`[AudioManager] No track at index ${this.currentTrackIndex}`);
      return;
    }

    devLog(
      `[AudioManager] Playing track ${this.currentTrackIndex + 1}/${this.currentPlaylist.tracks.length}: ${track.title || track.file}`,
    );

    // Stop current music first
    if (this.currentMusic) {
      this.stopMusic(fadeIn);
    }

    // Increment request ID to invalidate any slow-loading previous tracks
    const requestId = ++this.loadingRequestId;

    let audio: HTMLAudioElement | null = null;
    let audioUrl: string | null = null;

    // 1. Try AssetLoader first (for preloaded/conventional files)
    const audioKey = track.file.replace(/\.[^.]+$/, "");
    const preloadedAudio = AssetLoader.getInstance().getAudio(audioKey);

    if (preloadedAudio) {
      audio = preloadedAudio.cloneNode(true) as HTMLAudioElement;
      audioUrl = preloadedAudio.src;
    } else {
      // 2. Try PK3Loader (streaming from package)
      const pk3 = PK3Loader.getInstance();

      // Try exact path, then music/ subdir
      let finalPath = track.file;
      if (!pk3.hasFile(finalPath)) {
        finalPath = `music/${track.file}`;
      }

      // If PK3Loader doesn't have the file, check PK3Index to find and load the right pk3
      if (!pk3.hasFile(finalPath)) {
        const pk3Index = PK3Index.getInstance();
        const pk3Name = pk3Index.findFile(track.file) || pk3Index.findFile(`music/${track.file}`);
        if (pk3Name) {
          devLog(`[AudioManager] Loading PK3 for music: ${pk3Name}`);
          try {
            await pk3.ensurePK3(pk3Name);
          } catch (e) {
            console.error(`[AudioManager] Failed to load PK3: ${pk3Name}`, e);
          }
          // Re-resolve the path after loading
          finalPath = track.file;
          if (!pk3.hasFile(finalPath)) {
            finalPath = `music/${track.file}`;
          }
        }
      }

      if (pk3.hasFile(finalPath)) {
        const blobUrl = await pk3.getFileAsURL(finalPath, "audio/mpeg");
        if (blobUrl) {
          audio = new Audio(blobUrl);
          audioUrl = blobUrl;
        }
      }
    }

    // If a newer request was started while we were awaiting PK3, abort this one
    if (requestId !== this.loadingRequestId) {
      devLog(`[AudioManager] Aborting track load for request ${requestId} (now on ${this.loadingRequestId})`);
      if (audioUrl?.startsWith("blob:")) {
        URL.revokeObjectURL(audioUrl);
      }
      return;
    }

    if (!audio) {
      console.warn(`[AudioManager] Track audio not found: ${track.file}, trying next track`);
      this.failedTrackAttempts++;
      if (this.failedTrackAttempts >= this.currentPlaylist.tracks.length) {
        console.error(`[AudioManager] All tracks failed to load, stopping playlist`);
        this.isPlayingPlaylist = false;
        this.failedTrackAttempts = 0;
        return;
      }
      this.nextTrack();
      return;
    }

    this.failedTrackAttempts = 0;
    if (audioUrl?.startsWith("blob:")) {
      this.audioBlobUrls.set(audio, audioUrl);
    }

    this.currentMusic = audio;
    // A looping playlist of one song loops the song itself, without a gap
    this.currentMusic.loop = this.currentPlaylist.tracks.length === 1 && this.currentPlaylist.loop !== false;
    this.currentMusic.volume = fadeIn ? 0 : this.musicVolume;

    // Only the track that is playing moves the playlist on: one put aside or
    // fading out may still reach its end, and must not skip the new music
    const playing = this.currentMusic;
    playing.addEventListener("ended", () => {
      if (this.currentMusic === playing) this.nextTrack();
    });

    this.currentMusic.play().catch((e) => {
      console.warn("[AudioManager] Playlist track autoplay blocked:", e);
    });

    if (fadeIn) {
      this.fadeInMusic();
    }
  }

  /**
   * Advance to the next track in the playlist
   */
  private nextTrack(): void {
    if (!this.currentPlaylist || !this.isPlayingPlaylist) return;

    this.currentTrackIndex++;

    // Check if we've reached the end
    if (this.currentTrackIndex >= this.currentPlaylist.tracks.length) {
      if (this.currentPlaylist.loop !== false) {
        // Loop back to start
        this.currentTrackIndex = 0;
        devLog("[AudioManager] Playlist looping back to start");
      } else {
        // Playlist finished
        devLog("[AudioManager] Playlist finished");
        this.isPlayingPlaylist = false;
        return;
      }
    }

    background(this.playCurrentTrack(false), "AudioManager"); // No fade between tracks
  }

  /**
   * Shuffle the current playlist tracks
   */
  private shufflePlaylist(): void {
    if (!this.currentPlaylist) return;

    const tracks = this.currentPlaylist.tracks;
    for (let i = tracks.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [tracks[i], tracks[j]] = [tracks[j], tracks[i]];
    }
  }

  /**
   * Get current playlist info
   */
  public getCurrentPlaylistInfo(): {
    name: string | null;
    trackIndex: number;
    trackCount: number;
    currentTrack: PlaylistTrack | null;
  } | null {
    if (!this.currentPlaylist) return null;

    return {
      name: this.playlistName,
      trackIndex: this.currentTrackIndex,
      trackCount: this.currentPlaylist.tracks.length,
      currentTrack: this.currentPlaylist.tracks[this.currentTrackIndex] || null,
    };
  }

  /**
   * Check if a playlist is currently playing
   */
  public isPlaylistPlaying(): boolean {
    return this.isPlayingPlaylist;
  }

  /**
   * Get the current playlist name
   */
  public getCurrentPlaylistName(): string | null {
    return this.playlistName;
  }

  /**
   * Tear down all audio resources: stop the playlist and music without fading,
   * clear the fade interval, and revoke any outstanding Blob URLs. Call on scene
   * teardown / app shutdown. Safe to call more than once.
   */
  public dispose(): void {
    for (const name of [...this.parked.keys()]) this.discardParked(name);
    this.stopPlaylist(false);
    this.stopMusic(false);

    if (this.fadeInterval) {
      clearInterval(this.fadeInterval);
      this.fadeInterval = null;
    }

    if (this.fadingOutMusic) {
      this.fadingOutMusic.pause();
      this.fadingOutMusic = null;
    }

    // Revoke any Blob URLs that survived stopMusic (e.g. cached sfx elements).
    for (const blobUrl of this.audioBlobUrls.values()) {
      URL.revokeObjectURL(blobUrl);
    }
    this.audioBlobUrls.clear();
    this.sfxBackend.dispose();
  }
}
