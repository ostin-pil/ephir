// Follows the server's rebuilds while the page is open (session 9). The
// server sends `rebuilt` on /api/events whenever a read of the project changed
// what the page shows; the page then asks again for what it shows. A rebuild
// that leaves the same cards on the board is taken in place. One that adds or
// removes cards asks the owner to refresh, since every view counts cards by
// their place in the board's columns, and a refresh keeps the view, the camera,
// the selection, the trace and the filter.

import type { CanvasData } from "../src/canvas.ts";
import type { Camera } from "./gl.ts";
import { h, site } from "./site.ts";

interface Rebuilt {
  run: string;
  version: number;
}

/**
 * Calls `changed` when the server reports a version the page has not loaded,
 * one call at a time; it should load the site again, which moves
 * `site.info` on to the version it read.
 */
export function followRebuilds(changed: () => Promise<void>): EventSource {
  let latest: Rebuilt | null = null;
  let busy = false;
  const loaded = (r: Rebuilt) => r.run === site.info.run && r.version <= site.info.version;
  async function run() {
    if (busy) return;
    busy = true;
    try {
      // Another rebuild may land while this one is taken; take that too.
      while (latest && !loaded(latest)) {
        const before = { run: site.info.run, version: site.info.version };
        await changed();
        // The site did not move on, so asking again would only repeat this.
        if (site.info.version === before.version && site.info.run === before.run) break;
      }
    } catch (err) {
      console.warn(`ephir: the page did not follow a rebuild: ${(err as Error).message}`);
    } finally {
      busy = false;
    }
  }
  // EventSource reconnects by itself when the server goes and comes back.
  const source = new EventSource("/api/events");
  source.addEventListener("rebuilt", (e) => {
    latest = JSON.parse((e as MessageEvent<string>).data) as Rebuilt;
    if (!loaded(latest)) void run();
  });
  return source;
}

/**
 * Whether a fresh canvas payload has the same cards and frames in the same
 * places of its columns, so the views can take it in place. Titles, statuses,
 * places on the board and links may differ; kinds, frames, sizes and media
 * may not.
 */
export function sameBoard(a: CanvasData, b: CanvasData): boolean {
  const same = <T>(x: readonly T[], y: readonly T[]) => x.length === y.length && x.every((v, i) => v === y[i]);
  const ac = a.cards, bc = b.cards;
  return same(a.kinds, b.kinds) && same(a.relations, b.relations)
    && same(ac.id, bc.id) && same(ac.kind, bc.kind) && same(ac.frame, bc.frame)
    && same(ac.w, bc.w) && same(ac.h, bc.h)
    && same(ac.thumb, bc.thumb) && same(ac.model, bc.model) && same(ac.key, bc.key)
    && same(a.frames.map((f) => f.id), b.frames.map((f) => f.id));
}

/** What changed on the board, in a few words: "2 entries added, 1 gone", or what else did. */
export function boardChange(a: CanvasData, b: CanvasData): string {
  const before = new Set(a.cards.id);
  const after = new Set(b.cards.id);
  const added = b.cards.id.filter((id) => !before.has(id)).length;
  const gone = a.cards.id.filter((id) => !after.has(id)).length;
  const parts: string[] = [];
  if (added) parts.push(`${added} ${added === 1 ? "entry" : "entries"} added`);
  if (gone) parts.push(`${gone} gone`);
  if (parts.length) return parts.join(", ");
  const keys = (d: CanvasData) => d.cards.id.map((_, i) => `${d.cards.key[i]}\0${d.cards.thumb[i]}\0${d.cards.model[i]}`);
  const ka = keys(a), kb = keys(b);
  if (ka.some((k, i) => k !== kb[i])) return "pictures changed";
  return "the board changed";
}

/** Where the owner was, kept across a refresh. */
export interface Place {
  camera: Camera;
  selected: string | null;
  trace: string | null;
  filter: string;
  kinds: string[];
}

const PLACE_KEY = "ephir.place";
/** A place older than this is from another visit, not the refresh that kept it. */
const PLACE_FRESH_MS = 60_000;

/** Keeps where the owner is and loads the page again. The hash, and so the view, survives a reload by itself. */
export function refreshKeepingPlace(place: Place) {
  sessionStorage.setItem(PLACE_KEY, JSON.stringify({ ...place, at: Date.now() }));
  location.reload();
}

/** The place kept by the refresh that loaded this page, if it did; read once. */
export function takePlace(): Place | null {
  const text = sessionStorage.getItem(PLACE_KEY);
  sessionStorage.removeItem(PLACE_KEY);
  if (!text) return null;
  try {
    const kept = JSON.parse(text) as Place & { at: number };
    return Date.now() - kept.at < PLACE_FRESH_MS ? kept : null;
  } catch {
    return null;
  }
}

let notice: HTMLElement | null = null;

/** Says what changed and offers to refresh; one notice at a time, its text replaced by the latest. */
export function showNotice(text: string, refresh: () => void) {
  const button = h("button", { class: "button primary", type: "button" }, "Refresh");
  button.addEventListener("click", refresh);
  const close = h("button", { class: "tool", type: "button", title: "Not now", "aria-label": "Not now" }, "×");
  close.addEventListener("click", hideNotice);
  notice ??= h("div", { class: "live-notice", role: "status" });
  notice.replaceChildren(h("span", {}, text, " Refresh to see it; the view stays where it is."), button, close);
  if (!notice.isConnected) document.body.append(notice);
}

export function hideNotice() {
  notice?.remove();
}

export function noticeShown(): boolean {
  return !!notice?.isConnected;
}
