/** Unpacks large Zstandard files off the main thread for ZstdDecoder. */
import { unpackZstd } from "./ZstdWasm";

export interface ZstdRequest {
  id: number;
  module: WebAssembly.Module;
  packed: Uint8Array;
  size: number;
}

export type ZstdReply = { id: number; bytes: Uint8Array<ArrayBuffer> } | { id: number; error: string };

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<ZstdRequest>) => void) | null;
  postMessage(message: ZstdReply, transfer: ArrayBuffer[]): void;
};

scope.onmessage = ({ data: { id, module, packed, size } }) => {
  unpackZstd(module, packed, size).then(
    (bytes) => scope.postMessage({ id, bytes }, [bytes.buffer]),
    (error) => scope.postMessage({ id, error: String(error) }, []),
  );
};
