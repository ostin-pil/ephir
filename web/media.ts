// Pictures and models on the canvas, drawn by WebGL rather than the DOM.
//
// Every card with a picture or a model gets a small square thumbnail in a
// texture array, with its own mip levels, so far-off cards sample a small level
// and every picture on the board draws in one call per array. Thumbnails are
// made in the page: a picture is decoded by the browser and shrunk with
// createImageBitmap; a model is drawn by one shared three.js renderer. They are
// made for the cards on screen first, nearest the centre first, a few at a
// time, and uploaded within a per-frame budget so a pan never stalls. The
// arrays hold a fixed number of slots; when they are full the thumbnail seen
// least recently that is not on screen gives up its slot.
//
// The model under the pointer turns live: the shared renderer draws it each
// frame into a larger texture of its own, which the canvas draws over its card.

import type { CanvasData } from "../src/canvas.ts";
import { type GLRenderer, PictureArrays, type PictureInstance } from "./gl.ts";
import type { ModelStills } from "./model-still.ts";
import { mediaUrl } from "./site.ts";

/** Thumbnail edge in texels, slots per texture and the most textures. */
const SIZE = 128;
const CHUNK_LAYERS = 256;
const MAX_CHUNKS = 4;
const LIVE_SIZE = 512;
/** Thumbnails being made at once. */
const CONCURRENCY = 6;
/** Milliseconds of uploading allowed in one frame. */
const UPLOAD_BUDGET = 4;
/** The angle a still shows a model from, and how fast the live one turns. */
const STILL_ANGLE = -0.6;
const TURN_PER_SECOND = 0.9;

interface Slot {
  slot: number;
  u: number;
  v: number;
  /** The `want` call that last asked for it. */
  seen: number;
}

interface Made {
  key: string;
  levels: ImageBitmap[];
  w: number;
  h: number;
}

export interface MediaStats {
  /** Thumbnails held, of each sort, and those that failed to load. */
  pictures: number;
  models: number;
  failed: number;
  queued: number;
  /** GPU memory of the thumbnail arrays made so far. */
  bytes: number;
  capacity: number;
  /** Per thumbnail, in milliseconds: decode and shrink, model load, model draw, upload. */
  decode: number[];
  modelLoad: number[];
  modelDraw: number[];
  upload: number[];
  /** Per live frame: draw the model and copy it into the canvas's texture. */
  live: number[];
}

export class CanvasMedia {
  readonly arrays: PictureArrays;
  private live: PictureArrays;
  private loaded = new Map<string, Slot>();
  private free: number[];
  private queue: string[] = [];
  private inflight = new Set<string>();
  private failed = new Set<string>();
  private ready: Made[] = [];
  private seen = 0;
  private flushing = false;
  private stillsFor: Promise<ModelStills> | null = null;
  private liveFor: Promise<ModelStills> | null = null;
  private liveCard: number | null = null;
  private liveFrame = 0;
  /** Cards that show a thumbnail, and the key each shows. */
  private cards: number[] = [];
  private keys: (string | null)[];
  private readonly stats: MediaStats = { pictures: 0, models: 0, failed: 0, queued: 0, bytes: 0, capacity: 0, decode: [], modelLoad: [], modelDraw: [], upload: [], live: [] };

  private data: CanvasData;
  /** Called when thumbnails or the live model changed and the canvas should draw. */
  private changed: () => void;

  constructor(gl: GLRenderer, data: CanvasData, changed: () => void) {
    this.data = data;
    this.changed = changed;
    this.arrays = new PictureArrays(gl.gl, { size: SIZE, chunkLayers: CHUNK_LAYERS, maxChunks: MAX_CHUNKS });
    this.live = new PictureArrays(gl.gl, { size: LIVE_SIZE, chunkLayers: 1, maxChunks: 1, levels: Math.log2(LIVE_SIZE) + 1 });
    this.free = Array.from({ length: this.arrays.capacity }, (_, i) => this.arrays.capacity - 1 - i);
    const c = data.cards;
    this.keys = c.id.map((_, i) => c.thumb[i] ?? c.model[i] ?? null);
    this.keys.forEach((k, i) => k && this.cards.push(i));
  }

  /** Whether a card shows a picture or a model. */
  has(i: number) {
    return this.keys[i] !== null;
  }

  isModel(i: number) {
    return !this.data.cards.thumb[i] && !!this.data.cards.model[i];
  }

  /**
   * The cards whose thumbnails are wanted now, most wanted first. What is not
   * in the list stops waiting; what is loaded is marked as seen.
   */
  want(cards: number[]) {
    this.seen++;
    const queue: string[] = [];
    const queued = new Set<string>();
    for (const i of cards) {
      const key = this.keys[i];
      if (!key) continue;
      const slot = this.loaded.get(key);
      if (slot) slot.seen = this.seen;
      else if (!this.inflight.has(key) && !this.failed.has(key) && !queued.has(key)) {
        queue.push(key);
        queued.add(key);
      }
    }
    this.queue = queue;
    this.pump();
  }

  /** Picture instances for every card whose thumbnail is held. */
  instances(alpha: (i: number) => number): PictureInstance[] {
    const c = this.data.cards;
    const out: PictureInstance[] = [];
    for (const i of this.cards) {
      const s = this.loaded.get(this.keys[i]!);
      if (s && i !== this.liveCard) out.push({ x: c.x[i]!, y: c.y[i]!, w: c.w[i]!, h: c.h[i]!, slot: s.slot, u: s.u, v: s.v, alpha: alpha(i), radius: 8 });
    }
    return out;
  }

  /** The live model's instance, if one is turning. */
  liveInstance(alpha: (i: number) => number): { pictures: PictureInstance[]; arrays: PictureArrays } {
    const i = this.liveCard;
    const c = this.data.cards;
    const pictures = i === null || !this.liveFrame ? [] : [{ x: c.x[i]!, y: c.y[i]!, w: c.w[i]!, h: c.h[i]!, slot: 0, u: 1, v: 1, alpha: alpha(i), radius: 8 }];
    return { pictures, arrays: this.live };
  }

  report(): MediaStats {
    let pictures = 0;
    for (const key of this.loaded.keys()) if (!key.endsWith(".glb") && !key.endsWith(".gltf")) pictures++;
    return { ...this.stats, pictures, models: this.loaded.size - pictures, failed: this.failed.size, queued: this.queue.length, bytes: this.arrays.bytes + (this.liveFrame ? this.live.bytes : 0), capacity: this.arrays.capacity };
  }

  // Making thumbnails.

  private pump() {
    while (this.inflight.size < CONCURRENCY && this.queue.length) {
      const key = this.queue.shift()!;
      this.inflight.add(key);
      const make = /\.(glb|gltf)$/i.test(key) ? this.makeModel(key) : this.makePicture(key);
      make
        .then((made) => {
          this.ready.push(made);
          this.scheduleFlush();
        })
        .catch(() => this.failed.add(key))
        .finally(() => {
          this.inflight.delete(key);
          this.pump();
        });
    }
  }

  private async makePicture(key: string): Promise<Made> {
    const t0 = performance.now();
    const img = new Image();
    img.decoding = "async";
    img.src = mediaUrl(key);
    await img.decode();
    const made = await this.levels(key, img, img.naturalWidth || 300, img.naturalHeight || 150);
    this.stats.decode.push(performance.now() - t0);
    return made;
  }

  private async makeModel(key: string): Promise<Made> {
    this.stillsFor ??= import("./model-still.ts").then((m) => new m.ModelStills(SIZE * 2));
    const stills = await this.stillsFor;
    const t0 = performance.now();
    const model = await stills.load(mediaUrl(key));
    const t1 = performance.now();
    stills.draw(model, STILL_ANGLE);
    // createImageBitmap copies the canvas before it returns, so the next draw cannot spoil it.
    const made = this.levels(key, stills.canvas, SIZE * 2, SIZE * 2);
    this.stats.modelLoad.push(t1 - t0);
    this.stats.modelDraw.push(performance.now() - t1);
    return made;
  }

  /** Shrinks a source to fit the square slot, then halves it for each mip level. */
  private async levels(key: string, source: CanvasImageSource, width: number, height: number): Promise<Made> {
    const k = SIZE / Math.max(width, height);
    const w = Math.max(1, Math.round(width * k));
    const h = Math.max(1, Math.round(height * k));
    const levels: ImageBitmap[] = [];
    let from: ImageBitmapSource = source as ImageBitmapSource;
    for (let l = 0; l < this.arrays.levels; l++) {
      const bitmap = await createImageBitmap(from, { resizeWidth: Math.max(1, w >> l), resizeHeight: Math.max(1, h >> l), resizeQuality: "high", premultiplyAlpha: "none" });
      levels.push(bitmap);
      from = bitmap;
    }
    return { key, levels, w, h };
  }

  private scheduleFlush() {
    if (this.flushing) return;
    this.flushing = true;
    requestAnimationFrame(() => this.flush());
  }

  /** Uploads what is ready, within the frame's budget. */
  private flush() {
    this.flushing = false;
    const start = performance.now();
    let any = false;
    while (this.ready.length && performance.now() - start < UPLOAD_BUDGET) {
      const made = this.ready.shift()!;
      const slot = this.allocate();
      if (slot !== null) {
        const t0 = performance.now();
        made.levels.forEach((b, l) => this.arrays.upload(slot, l, b, b.width, b.height));
        this.stats.upload.push(performance.now() - t0);
        this.loaded.set(made.key, { slot, u: made.w / SIZE, v: made.h / SIZE, seen: this.seen });
        any = true;
      }
      for (const b of made.levels) b.close();
    }
    if (this.ready.length) this.scheduleFlush();
    if (any) this.changed();
  }

  /** A free slot, or the one seen least recently if it is not wanted now. */
  private allocate(): number | null {
    const free = this.free.pop();
    if (free !== undefined) return free;
    let oldest: [string, Slot] | null = null;
    for (const entry of this.loaded) if (entry[1].seen < this.seen && (!oldest || entry[1].seen < oldest[1].seen)) oldest = entry;
    if (!oldest) return null;
    this.loaded.delete(oldest[0]);
    return oldest[1].slot;
  }

  // The live model.

  /** Turns the model of this card live, or stops when it is null or has no model. */
  setLive(card: number | null, background: string) {
    const model = card === null ? null : this.data.cards.model[card];
    if (!model) card = null;
    if (card === this.liveCard) return;
    this.liveCard = card;
    this.liveFrame = 0;
    this.changed();
    if (card === null || !model) return;
    this.liveFor ??= import("./model-still.ts").then((m) => new m.ModelStills(LIVE_SIZE));
    void this.liveFor.then(async (live) => {
      const obj = await live.load(mediaUrl(model));
      const start = performance.now();
      const step = (now: number) => {
        if (this.liveCard !== card) return;
        const t0 = performance.now();
        live.draw(obj, STILL_ANGLE + ((now - start) / 1000) * TURN_PER_SECOND, background);
        this.live.upload(0, 0, live.canvas, LIVE_SIZE, LIVE_SIZE);
        this.live.generateMipmaps(0);
        this.stats.live.push(performance.now() - t0);
        if (this.stats.live.length > 600) this.stats.live.splice(0, 300);
        this.liveFrame++;
        this.changed();
        requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    });
  }
}
