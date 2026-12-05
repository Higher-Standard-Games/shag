/**
 * Which music plays where: a catalog of tracks tagged by mood, playlists
 * that draw tracks by mood (and style, place, medium), and ordered rules
 * that pick a playlist from where the player is and what is going on. The
 * first rule whose every field matches wins; a field left out matches
 * anything.
 *
 * Tracks are named songs (a style and a seed) plus generators: a style and
 * a run of seeds, each seed a new song, tagged by the style's moods. So a
 * long game can have hundreds of songs from a few lines of data.
 */

import type { MusicStyle } from "./Composer";
import { hashText, makeRand, pick } from "./Dsp";
import type { Medium } from "./Renderer";

/** Where the player is and what is happening, as the game sees it. */
export interface MusicContext {
  /** The view: city, area, side, fight, bar, room, scene, menu, car... */
  view?: string;
  city?: string;
  /** The zone's kind under the player (ward, dark, contested...). */
  zone?: string;
  /** The clock's hour 0..24. */
  hour?: number;
  mission?: string;
  /** A map or place id (a bar, a room). */
  place?: string;
}

export interface MusicRule {
  view?: string | string[];
  city?: string | string[];
  zone?: string | string[];
  /** true: 20:00 to 6:00; false: by day. */
  night?: boolean;
  /** Mission ids; a trailing * matches a prefix ("ch09_*"). */
  mission?: string | string[];
  place?: string | string[];
  playlist: string;
  note?: string;
}

export interface Playlist {
  title: string;
  /** Tracks with any of these moods. */
  moods: string[];
  /** Only these styles (default any). */
  styles?: MusicStyle[];
  /** Mix in the songs of the context's city (songs of other cities never play). */
  local?: boolean;
  /** How it is heard: on the radio, a jukebox's records, the score's tape. */
  medium: Medium;
  /** Seconds of quiet between songs (the score breathes). */
  gap?: number;
}

export interface MusicTrack {
  id: string;
  title: string;
  style: MusicStyle;
  seed: number;
  moods: string[];
  /** A city the track belongs to (place flavour), if any. */
  city?: string;
}

export interface TrackGenerator {
  style: MusicStyle;
  /** Seeds from..to inclusive, each one a song. */
  seeds: [number, number];
  moods: string[];
  city?: string;
  /** Id prefix (default the style). */
  prefix?: string;
}

export interface MusicCatalog {
  moods: Record<string, string>;
  tracks: MusicTrack[];
  generators?: TrackGenerator[];
  playlists: Record<string, Playlist>;
  rules: MusicRule[];
  /** Words for generated titles: "{a} {b}" from two lists. */
  titleWords?: { a: string[]; b: string[] };
}

function matches(value: string | undefined, want: string | string[] | undefined): boolean {
  if (want === undefined) return true;
  if (value === undefined) return false;
  const list = Array.isArray(want) ? want : [want];
  return list.some((w) => (w.endsWith("*") ? value.startsWith(w.slice(0, -1)) : value === w));
}

export function isNight(hour: number | undefined): boolean {
  if (hour === undefined) return false;
  return hour >= 20 || hour < 6;
}

/** The first rule that fits the context, or null. */
export function chooseRule(rules: MusicRule[], ctx: MusicContext): MusicRule | null {
  for (const rule of rules) {
    if (!matches(ctx.view, rule.view)) continue;
    if (!matches(ctx.city, rule.city)) continue;
    if (!matches(ctx.zone, rule.zone)) continue;
    if (!matches(ctx.mission, rule.mission)) continue;
    if (!matches(ctx.place, rule.place)) continue;
    if (rule.night !== undefined && rule.night !== isNight(ctx.hour)) continue;
    return rule;
  }
  return null;
}

/** A generated song's title from the catalog's words, the same for a seed. */
export function generatedTitle(words: { a: string[]; b: string[] } | undefined, id: string): string {
  if (!words) return id;
  const r = makeRand(hashText(id));
  return `${pick(r, words.a)} ${pick(r, words.b)}`;
}

/** Named tracks and every generated one. */
export function allTracks(catalog: MusicCatalog): MusicTrack[] {
  const out = [...catalog.tracks];
  for (const g of catalog.generators ?? []) {
    for (let seed = g.seeds[0]; seed <= g.seeds[1]; seed++) {
      const id = `${g.prefix ?? g.style}_${seed}`;
      out.push({
        id,
        title: generatedTitle(catalog.titleWords, id),
        style: g.style,
        seed,
        moods: g.moods,
        city: g.city,
      });
    }
  }
  return out;
}

/** The tracks a playlist can play in the context. */
export function playlistTracks(playlist: Playlist, tracks: MusicTrack[], ctx: MusicContext): MusicTrack[] {
  const fit = tracks.filter(
    (t) => t.moods.some((m) => playlist.moods.includes(m)) && (!playlist.styles || playlist.styles.includes(t.style)),
  );
  // Place songs stay at home: local playlists mix them in, others leave them out
  return fit.filter((t) => !t.city || (playlist.local === true && t.city === ctx.city));
}

/**
 * Picks songs from the playlist that fits the context, shuffled, never the
 * same song twice in a row and not again until most of the list has played.
 */
export class MusicDirector {
  private readonly tracks: MusicTrack[];
  private readonly played: string[] = [];
  private readonly r: () => number;

  constructor(
    private readonly catalog: MusicCatalog,
    seed = Date.now(),
  ) {
    this.tracks = allTracks(catalog);
    this.r = makeRand(seed);
  }

  playlistFor(ctx: MusicContext): { id: string; playlist: Playlist } | null {
    const rule = chooseRule(this.catalog.rules, ctx);
    if (!rule) return null;
    const playlist = this.catalog.playlists[rule.playlist];
    return playlist ? { id: rule.playlist, playlist } : null;
  }

  /** The next song for the context, or null (silence). */
  next(ctx: MusicContext): { track: MusicTrack; playlist: Playlist; playlistId: string } | null {
    const chosen = this.playlistFor(ctx);
    if (!chosen) return null;
    const list = playlistTracks(chosen.playlist, this.tracks, ctx);
    if (list.length === 0) return null;
    const memory = Math.floor(list.length * 0.7);
    const recent = new Set(this.played.slice(-memory));
    const fresh = list.filter((t) => !recent.has(t.id));
    const track = pick(this.r, fresh.length > 0 ? fresh : list);
    this.played.push(track.id);
    if (this.played.length > 400) this.played.splice(0, 200);
    return { track, playlist: chosen.playlist, playlistId: chosen.id };
  }
}
