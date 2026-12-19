// Draws model stills off the page's thread: a three.js renderer on an
// OffscreenCanvas, so a model drawn for the first time never stalls a pan.
// The page sends a model's URL and gets back a PNG of it to send the server.

import { ModelStills } from "./model-still.ts";

export interface StillRequest {
  id: number;
  url: string;
  size: number;
  angle: number;
}

export type StillReply = { id: number; png: Blob } | { id: number; error: string };

let stills: ModelStills | null = null;

self.onmessage = async (e: MessageEvent<StillRequest>) => {
  const { id, url, size, angle } = e.data;
  try {
    stills ??= new ModelStills(size, new OffscreenCanvas(size, size));
    const model = await stills.load(url);
    stills.draw(model, angle);
    const png = await (stills.canvas as OffscreenCanvas).convertToBlob({ type: "image/png" });
    self.postMessage({ id, png } satisfies StillReply);
  } catch (err) {
    self.postMessage({ id, error: (err as Error).message } satisfies StillReply);
  }
};
