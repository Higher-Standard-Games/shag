/**
 * Paints lightmaps off the main thread for PaintedLightmaps
 * (WatercolorTexturePainter.paintLightmap).
 */
import { type LightmapPaintInput, type LightmapPaintSettings, paintLightmap } from "./WatercolorTexturePainter";

export interface PaintRequest {
  id: number;
  input: LightmapPaintInput;
  settings: LightmapPaintSettings;
}

export interface PaintReply {
  id: number;
  pixels: Uint8Array;
}

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<PaintRequest>) => void) | null;
  postMessage(message: PaintReply, transfer: ArrayBuffer[]): void;
};

scope.onmessage = (event) => {
  const { id, input, settings } = event.data;
  const pixels = paintLightmap(input, settings);
  scope.postMessage({ id, pixels }, [pixels.buffer as ArrayBuffer]);
};
