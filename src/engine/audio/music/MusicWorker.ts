/**
 * Renders songs off the main thread: composes the style and seed, plays it
 * through the medium and posts the samples back (transferred, not copied).
 * A render takes seconds, so the game asks for the next song while the
 * current one plays (`MusicPlayer`).
 */

import { compose, type MusicStyle } from "./Composer";
import { type Medium, renderScore } from "./Renderer";

export interface SongRequest {
  /** Echoed back with the samples. */
  key: string;
  style: MusicStyle;
  seed: number;
  medium: Medium;
  rate: number;
}

export interface SongResult {
  key: string;
  rate: number;
  left: Float32Array;
  right: Float32Array;
  error?: string;
}

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<SongRequest>) => void) | null;
  postMessage(message: SongResult, transfer: Transferable[]): void;
};

scope.onmessage = (event) => {
  const job = event.data;
  try {
    const song = compose({ style: job.style, seed: job.seed });
    const audio = renderScore(song.score, { medium: job.medium, seed: job.seed, rate: job.rate });
    scope.postMessage({ key: job.key, rate: audio.rate, left: audio.left, right: audio.right }, [
      audio.left.buffer,
      audio.right.buffer,
    ]);
  } catch (error) {
    const empty = new Float32Array(0);
    scope.postMessage({ key: job.key, rate: job.rate, left: empty, right: empty, error: String(error) }, []);
  }
};
