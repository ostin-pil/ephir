// Whether a rebuilt board can be taken in place, and what changed when it
// cannot (live.ts). Kept apart from the page's DOM so tests can run it in Node.

import type { CanvasData } from "../src/canvas.ts";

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
