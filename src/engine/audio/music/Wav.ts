/** 16-bit PCM WAV bytes from stereo (or mono, when right is null) samples. */
export function encodeWav(rate: number, left: Float32Array, right: Float32Array | null): Uint8Array {
  const channels = right ? 2 : 1;
  const frames = left.length;
  const dataBytes = frames * channels * 2;
  const bytes = new Uint8Array(44 + dataBytes);
  const view = new DataView(bytes.buffer);
  const text = (at: number, s: string) => {
    for (let i = 0; i < s.length; i++) bytes[at + i] = s.charCodeAt(i);
  };
  text(0, "RIFF");
  view.setUint32(4, 36 + dataBytes, true);
  text(8, "WAVE");
  text(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * channels * 2, true);
  view.setUint16(32, channels * 2, true);
  view.setUint16(34, 16, true);
  text(36, "data");
  view.setUint32(40, dataBytes, true);
  let at = 44;
  for (let i = 0; i < frames; i++) {
    view.setInt16(at, Math.round(Math.max(-1, Math.min(1, left[i])) * 32767), true);
    at += 2;
    if (right) {
      view.setInt16(at, Math.round(Math.max(-1, Math.min(1, right[i])) * 32767), true);
      at += 2;
    }
  }
  return bytes;
}
