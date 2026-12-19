// Thumbnails of a project's media, made once and kept in the store.
//
// A picture's thumbnails are made here with sharp, from one decode, at every
// size the canvas asks for. A model has no GPU to draw it on the server, so the
// page draws a still and sends it; it is checked and kept the same way. A
// picture sharp cannot read is left to the page too.
//
// A thumbnail's key is a hash of the file's path, size and modification time,
// so an edited file gets new thumbnails and a URL with the key in it can be
// cached by the browser for good.

import { statSync } from "node:fs";
import { createHash } from "node:crypto";
import sharp, { type Sharp } from "sharp";
import { mediaType } from "./model.ts";
import type { Project } from "./project.ts";
import type { Store } from "./store/store.ts";

/** The sizes the canvas draws: a small one for every card, a larger one near the camera. */
export const THUMB_SIZES = [64, 256] as const;
/** Bumped when the thumbnails this makes would change, so old ones are not served. */
const PIPELINE = "1";
/** The largest still the page may send, in bytes and pixels. */
const MAX_BODY = 8 * 1024 * 1024;
const MAX_STILL_PIXELS = 4096 * 4096;

export type ThumbResult = { data: Buffer } | { missing: "page" | "failed"; reason?: string };

export class Thumbnails {
  private project: Project;
  private store: Store;
  private making = new Map<string, Promise<void>>();
  /** Keys whose picture sharp could not read, with why: the page makes those. */
  private failed = new Map<string, string>();

  constructor(project: Project, store: Store) {
    this.project = project;
    this.store = store;
  }

  /** The current key of a media file, or null if it is gone. */
  key(path: string): string | null {
    try {
      const st = statSync(this.project.abs(path));
      return createHash("sha256").update(`${PIPELINE}\0${path}\0${st.size}\0${st.mtimeMs}`).digest("hex").slice(0, 24);
    } catch {
      return null;
    }
  }

  /** A thumbnail at one of THUMB_SIZES, making the picture's thumbnails if need be. */
  async get(path: string, size: number): Promise<ThumbResult> {
    const key = this.key(path);
    if (!key) return { missing: "failed", reason: "no such file" };
    const kept = this.store.readThumb(key, size);
    if (kept) return { data: kept };
    if (mediaType(path) !== "image") return { missing: "page" };
    if (this.failed.has(key)) return { missing: "page", reason: this.failed.get(key) };
    await this.once(key, () => this.fromPicture(path, key));
    const made = this.store.readThumb(key, size);
    return made ? { data: made } : { missing: "page", reason: this.failed.get(key) };
  }

  /** Whether the page may send a still for this file: a model, or a picture sharp could not read. */
  wantsStill(path: string): boolean {
    const key = this.key(path);
    return !!key && (mediaType(path) === "model" || this.failed.has(key));
  }

  /** Keeps a still the page drew, after checking it is a small PNG or WebP of the file's current version. */
  async accept(path: string, key: string, body: Buffer): Promise<void> {
    if (key !== this.key(path)) throw new Error("the file has changed since the page asked");
    if (!this.wantsStill(path)) throw new Error("this file's thumbnails are made by the server");
    if (body.length > MAX_BODY) throw new Error("the still is too large");
    const meta = await sharp(body, { limitInputPixels: MAX_STILL_PIXELS }).metadata();
    if (meta.format !== "png" && meta.format !== "webp") throw new Error("a still must be PNG or WebP");
    await this.once(key, () => this.write(key, sharp(body, { limitInputPixels: MAX_STILL_PIXELS })));
  }

  private async once(key: string, make: () => Promise<void>) {
    let p = this.making.get(key);
    if (!p) {
      p = make().finally(() => this.making.delete(key));
      this.making.set(key, p);
    }
    await p;
  }

  private async fromPicture(path: string, key: string) {
    const file = this.project.abs(path);
    try {
      const meta = await sharp(file, { pages: 1 }).metadata();
      // An SVG is drawn at a density that gives the largest thumbnail enough pixels.
      let density: number | undefined;
      if (meta.format === "svg") {
        const longest = Math.max(meta.width ?? 0, meta.height ?? 0) || 300;
        density = Math.min(2400, Math.max(72, (72 * THUMB_SIZES[THUMB_SIZES.length - 1]! * 2) / longest));
      }
      await this.write(key, sharp(file, { pages: 1, density }));
    } catch (err) {
      this.failed.set(key, (err as Error).message);
    }
  }

  private async write(key: string, source: Sharp) {
    for (const size of THUMB_SIZES) {
      const data = await source
        .clone()
        .rotate()
        .resize(size, size, { fit: "inside", withoutEnlargement: true })
        .webp({ quality: 82, alphaQuality: 90 })
        .toBuffer();
      this.store.writeThumb(key, size, data);
    }
  }
}
