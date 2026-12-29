// Pictures and models on the canvas, drawn by WebGL rather than the DOM.
//
// Thumbnails come in two tiers, each a set of texture arrays with their own
// mip levels, so every picture in a tier draws in one call per array. The small
// tier (64 px) is for every card with media on and around the screen; the large
// one (256 px) is a small pool for the cards near the camera, drawn over the
// small. Both come from the server, which makes them once with sharp and keeps
// them in ephir's store, served under a key that changes when the file does, so
// the browser's own cache keeps them across loads.
//
// The server has no GPU to draw a model, so the page draws a still the first
// time one is needed, in a worker so the page's thread is never held up, sends
// it to the server to keep, and every later load fetches it like a picture. A
// picture the server cannot read is decoded here instead.
//
// Thumbnails are asked for nearest the centre first, a few at a time, and
// uploaded within a per-frame budget so a pan never stalls. When a tier is
// full, the thumbnail seen least recently that is not wanted now gives up its
// slot. The model under the pointer turns live, drawn each frame into a
// texture of its own.

import type { CanvasData } from "../src/canvas.ts";
import { type GLRenderer, PictureArrays, type PictureInstance } from "./gl.ts";
import type { ModelStills } from "./model-still.ts";
import type { StillReply, StillRequest } from "./still-worker.ts";
import { mediaUrl, site } from "./site.ts";

interface TierSpec {
  size: number;
  chunkLayers: number;
  maxChunks: number;
}

/** 64 px with mips is 21 KiB a slot: 4,096 slots at most, about 87 MiB. */
const SMALL: TierSpec = { size: 64, chunkLayers: 512, maxChunks: 8 };
/** 256 px with mips is 341 KiB a slot: 128 slots at most, about 43 MiB, made 32 at a time. */
const LARGE: TierSpec = { size: 256, chunkLayers: 32, maxChunks: 4 };
/** The model renderer's size: stills sent to the server, and the live model. */
const STILL_SIZE = 512;

/**
 * A picture sits inside its card, in world units: an inset on the sides and
 * top, and a band below where the title is written on the card's own colour.
 * The overlay's picture and title follow the same numbers (web/style.css).
 */
export const PICTURE_INSET = 7;
export const PICTURE_BAND = 44;
export function pictureBox(c: CanvasData["cards"], i: number): { x: number; y: number; w: number; h: number } {
  return { x: c.x[i]! + PICTURE_INSET, y: c.y[i]! + PICTURE_INSET, w: c.w[i]! - 2 * PICTURE_INSET, h: c.h[i]! - PICTURE_INSET - PICTURE_BAND };
}
/** Thumbnails being fetched or made at once, per tier. */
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

/** One tier's arrays, what they hold and what is waiting to be loaded into them. */
class Tier {
  readonly arrays: PictureArrays;
  readonly size: number;
  readonly loaded = new Map<string, Slot>();
  private free: number[];
  private queue: number[] = [];
  private inflight = new Set<string>();
  private failed = new Set<string>();
  private ready: { key: string; levels: ImageBitmap[]; w: number; h: number }[] = [];
  private seen = 0;
  private flushing = false;
  private keys: (string | null)[];
  private source: (card: number, size: number) => Promise<ImageBitmap>;
  private changed: () => void;
  readonly times = { fetch: [] as number[], upload: [] as number[] };

  constructor(gl: WebGL2RenderingContext, spec: TierSpec, keys: (string | null)[], source: (card: number, size: number) => Promise<ImageBitmap>, changed: () => void) {
    this.arrays = new PictureArrays(gl, spec);
    this.size = spec.size;
    this.keys = keys;
    this.source = source;
    this.changed = changed;
    this.free = Array.from({ length: this.arrays.capacity }, (_, i) => this.arrays.capacity - 1 - i);
  }

  get failures() {
    return this.failed.size;
  }

  /** The cards wanted now, most wanted first; what is not listed stops waiting. */
  want(cards: number[]) {
    this.seen++;
    const queue: number[] = [];
    const queued = new Set<string>();
    for (const i of cards) {
      const key = this.keys[i];
      if (!key) continue;
      const slot = this.loaded.get(key);
      if (slot) slot.seen = this.seen;
      else if (!this.inflight.has(key) && !this.failed.has(key) && !queued.has(key)) {
        queue.push(i);
        queued.add(key);
      }
    }
    this.queue = queue;
    this.pump();
  }

  private pump() {
    while (this.inflight.size < CONCURRENCY && this.queue.length) {
      const card = this.queue.shift()!;
      const key = this.keys[card]!;
      this.inflight.add(key);
      const t0 = performance.now();
      this.source(card, this.size)
        .then(async (bitmap) => {
          this.times.fetch.push(performance.now() - t0);
          this.ready.push({ key, ...(await this.levels(bitmap)) });
          this.scheduleFlush();
        })
        .catch(() => this.failed.add(key))
        .finally(() => {
          this.inflight.delete(key);
          this.pump();
        });
    }
  }

  /** Fits a bitmap to the slot, then halves it for each mip level. */
  private async levels(bitmap: ImageBitmap) {
    const k = Math.min(1, this.size / Math.max(bitmap.width, bitmap.height));
    const w = Math.max(1, Math.round(bitmap.width * k));
    const h = Math.max(1, Math.round(bitmap.height * k));
    const levels: ImageBitmap[] = [];
    let from = bitmap;
    for (let l = 0; l < this.arrays.levels; l++) {
      const lw = Math.max(1, w >> l), lh = Math.max(1, h >> l);
      const next = from.width === lw && from.height === lh ? from : await createImageBitmap(from, { resizeWidth: lw, resizeHeight: lh, resizeQuality: "high", premultiplyAlpha: "none" });
      levels.push(next);
      from = next;
    }
    if (!levels.includes(bitmap)) bitmap.close();
    return { levels, w, h };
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
        this.times.upload.push(performance.now() - t0);
        this.loaded.set(made.key, { slot, u: made.w / this.size, v: made.h / this.size, seen: this.seen });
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
}

export interface MediaStats {
  /** Thumbnails held in each tier, and keys that failed to load. */
  small: number;
  large: number;
  failed: number;
  /** GPU memory of the arrays made so far. */
  bytes: number;
  /** Stills the page drew and sent to the server to keep. */
  stillsSent: number;
  /** Per thumbnail, in milliseconds: fetch and decode (each tier), upload. */
  fetchSmall: number[];
  fetchLarge: number[];
  upload: number[];
  /** Per model still drawn in the page, and per live frame. */
  modelDraw: number[];
  live: number[];
}

export class CanvasMedia {
  readonly small: Tier;
  readonly large: Tier;
  private live: PictureArrays;
  private data: CanvasData;
  private changed: () => void;
  /** Cards that show media, and the key each shows. */
  private cards: number[] = [];
  private keys: (string | null)[];
  private stillsFor: Promise<ModelStills> | null = null;
  /** Stills being drawn and sent, by key, so each is drawn once. */
  private sending = new Map<string, Promise<void>>();
  private worker: Worker | null = null;
  private workerFailed = false;
  private replies = new Map<number, (reply: StillReply) => void>();
  private nextId = 1;
  private token: Promise<string> | null = null;
  private liveCard: number | null = null;
  private liveFrame = 0;
  private times = { modelDraw: [] as number[], live: [] as number[], stillsSent: 0 };

  constructor(gl: GLRenderer, data: CanvasData, changed: () => void) {
    this.data = data;
    this.changed = changed;
    const c = data.cards;
    // The server's key names a version of the file; without one, the path does.
    this.keys = c.id.map((_, i) => c.key?.[i] ?? c.thumb[i] ?? c.model[i] ?? null);
    this.keys.forEach((k, i) => k && this.cards.push(i));
    const source = (card: number, size: number) => this.source(card, size);
    this.small = new Tier(gl.gl, SMALL, this.keys, source, changed);
    this.large = new Tier(gl.gl, LARGE, this.keys, source, changed);
    this.live = new PictureArrays(gl.gl, { size: STILL_SIZE, chunkLayers: 1, maxChunks: 1, levels: Math.log2(STILL_SIZE) + 1 });
  }

  /** Whether a card shows a picture or a model. */
  has(i: number) {
    return this.keys[i] !== null;
  }

  /** Small thumbnails for every card that has one and no large one; large ones apart. */
  instances(alpha: (i: number) => number): { small: PictureInstance[]; large: PictureInstance[] } {
    const c = this.data.cards;
    const small: PictureInstance[] = [];
    const large: PictureInstance[] = [];
    for (const i of this.cards) {
      if (i === this.liveCard && this.liveFrame) continue;
      const key = this.keys[i]!;
      const big = this.large.loaded.get(key);
      const s = big ?? this.small.loaded.get(key);
      if (s) (big ? large : small).push({ ...pictureBox(c, i), slot: s.slot, u: s.u, v: s.v, alpha: alpha(i), radius: 6 });
    }
    return { small, large };
  }

  /** The live model's instance, if one is turning. */
  liveInstance(alpha: (i: number) => number): { pictures: PictureInstance[]; arrays: PictureArrays } {
    const i = this.liveCard;
    const c = this.data.cards;
    const pictures = i === null || !this.liveFrame ? [] : [{ ...pictureBox(c, i), slot: 0, u: 1, v: 1, alpha: alpha(i), radius: 6 }];
    return { pictures, arrays: this.live };
  }

  report(): MediaStats {
    return {
      small: this.small.loaded.size,
      large: this.large.loaded.size,
      failed: this.small.failures + this.large.failures,
      bytes: this.small.arrays.bytes + this.large.arrays.bytes + (this.liveFrame ? this.live.bytes : 0),
      stillsSent: this.times.stillsSent,
      fetchSmall: [...this.small.times.fetch],
      fetchLarge: [...this.large.times.fetch],
      upload: [...this.small.times.upload, ...this.large.times.upload],
      modelDraw: [...this.times.modelDraw],
      live: [...this.times.live],
    };
  }

  // Where a thumbnail comes from.

  /** A card's thumbnail at a tier's size: from the server, else made here. */
  private async source(card: number, size: number): Promise<ImageBitmap> {
    const c = this.data.cards;
    const path = c.thumb[card] ?? c.model[card]!;
    const key = c.key?.[card] ?? null;
    if (key) {
      const got = await this.fetchThumb(path, key, size);
      if (got) return got;
      // The server cannot make this one. A model is drawn here once and kept by the server.
      if (!c.thumb[card]) {
        await this.sendStill(path, key);
        const kept = await this.fetchThumb(path, key, size);
        if (kept) return kept;
      }
    }
    return c.thumb[card] ? this.decodeHere(path, size) : this.drawHere(path);
  }

  private async fetchThumb(path: string, key: string, size: number): Promise<ImageBitmap | null> {
    const res = await fetch(`/thumb/${size}/${path.split("/").map(encodeURIComponent).join("/")}?v=${key}`);
    if (!res.ok) return null;
    return createImageBitmap(await res.blob(), { premultiplyAlpha: "none" });
  }

  /** A picture the server could not read, decoded by the browser instead. */
  private async decodeHere(path: string, size: number): Promise<ImageBitmap> {
    const img = new Image();
    img.decoding = "async";
    img.src = mediaUrl(path);
    await img.decode();
    const w = img.naturalWidth || 300, h = img.naturalHeight || 150;
    const k = size / Math.max(w, h);
    return createImageBitmap(img, { resizeWidth: Math.max(1, Math.round(w * k)), resizeHeight: Math.max(1, Math.round(h * k)), resizeQuality: "high", premultiplyAlpha: "none" });
  }

  private stills(): Promise<ModelStills> {
    this.stillsFor ??= import("./model-still.ts").then((m) => new m.ModelStills(STILL_SIZE));
    return this.stillsFor;
  }

  /** Draws a model's still here, without keeping it. */
  private async drawHere(path: string): Promise<ImageBitmap> {
    const stills = await this.stills();
    const model = await stills.load(mediaUrl(path));
    const t0 = performance.now();
    stills.draw(model, STILL_ANGLE);
    // createImageBitmap copies the canvas before it returns, so the next draw cannot spoil it.
    const bitmap = createImageBitmap(stills.canvas, { premultiplyAlpha: "none" });
    this.times.modelDraw.push(performance.now() - t0);
    return bitmap;
  }

  /** Draws a model's still and sends it to the server to keep, once per key. */
  private sendStill(path: string, key: string): Promise<void> {
    let p = this.sending.get(key);
    if (!p) {
      p = (async () => {
        const t0 = performance.now();
        const png = await this.drawPng(path);
        this.times.modelDraw.push(performance.now() - t0);
        // The page's token is renewed when the server restarts; the bench has none and asks for its own.
        const token = (site.info as typeof site.info | null)?.token
          ?? (await (this.token ??= fetch("/api/project").then((r) => r.json()).then((p: { token: string }) => p.token)));
        const res = await fetch(`/api/thumb?path=${encodeURIComponent(path)}&v=${key}`, { method: "POST", headers: { "Content-Type": "image/png", "X-Ephir-Token": token }, body: png });
        if (!res.ok) throw new Error(`the server did not keep the still: ${res.status}`);
        this.times.stillsSent++;
      })();
      this.sending.set(key, p);
      // A failed send may be tried again later.
      p.catch(() => this.sending.delete(key));
    }
    return p;
  }

  /** A PNG still of a model, drawn in the worker, or on the page where a worker cannot draw. */
  private async drawPng(path: string): Promise<Blob> {
    if (!this.workerFailed) {
      try {
        return await this.inWorker(path);
      } catch {
        this.workerFailed = true;
      }
    }
    const stills = await this.stills();
    const model = await stills.load(mediaUrl(path));
    stills.draw(model, STILL_ANGLE);
    const canvas = stills.canvas as HTMLCanvasElement;
    return new Promise<Blob>((done, fail) => canvas.toBlob((b) => (b ? done(b) : fail(new Error("no still"))), "image/png"));
  }

  private inWorker(path: string): Promise<Blob> {
    if (!this.worker) {
      this.worker = new Worker(new URL("./still-worker.ts", import.meta.url), { type: "module" });
      this.worker.onmessage = (e: MessageEvent<StillReply>) => {
        this.replies.get(e.data.id)?.(e.data);
        this.replies.delete(e.data.id);
      };
      this.worker.onerror = () => {
        for (const reply of this.replies.values()) reply({ id: 0, error: "the still worker failed" });
        this.replies.clear();
      };
    }
    const id = this.nextId++;
    const request: StillRequest = { id, url: new URL(mediaUrl(path), location.href).href, size: STILL_SIZE, angle: STILL_ANGLE };
    return new Promise((done, fail) => {
      this.replies.set(id, (reply) => ("png" in reply ? done(reply.png) : fail(new Error(reply.error))));
      this.worker!.postMessage(request);
    });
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
    void this.stills().then(async (live) => {
      const obj = await live.load(mediaUrl(model));
      const start = performance.now();
      const step = (now: number) => {
        if (this.liveCard !== card) return;
        const t0 = performance.now();
        live.draw(obj, STILL_ANGLE + ((now - start) / 1000) * TURN_PER_SECOND, background);
        this.live.upload(0, 0, live.canvas, STILL_SIZE, STILL_SIZE);
        this.live.generateMipmaps(0);
        this.times.live.push(performance.now() - t0);
        if (this.times.live.length > 600) this.times.live.splice(0, 300);
        this.liveFrame++;
        this.changed();
        requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    });
  }
}
