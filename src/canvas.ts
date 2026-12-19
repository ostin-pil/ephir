// What the canvas needs in one request: every card with its place, every frame,
// and every link as three numbers. Columns rather than objects keep it small
// enough to send ten thousand entries without a pause.

import type { Graph } from "./graph.ts";
import { type Layout, layoutGraph } from "./layout.ts";

/** Links the canvas draws. `in` is left out: a frame already shows what is in it. */
export const CANVAS_RELATIONS = ["take", "flip", "leave-alone", "supersedes", "derived-from", "made-by", "shows", "mentions"];

export interface CanvasData {
  name: string;
  kinds: string[];
  relations: string[];
  cards: {
    id: string[];
    title: string[];
    kind: number[];
    status: (string | null)[];
    thumb: (string | null)[];
    /** The card's first model, drawn as a still where it has no picture. */
    model: (string | null)[];
    /** The key of the media the card shows (its picture, else its model), for thumbnail URLs. */
    key: (string | null)[];
    /** 1 where the owner placed the card by hand. */
    hand: number[];
    frame: number[];
    x: number[];
    y: number[];
    w: number[];
    h: number[];
  };
  /** Each frame's box, and its anchor: where the layout or the owner put it, which a card's placement counts from. */
  frames: { id: string; title: string; entry: string | null; members: number; x: number; y: number; w: number; h: number; ax: number; ay: number; aw: number; ah: number; hand: boolean }[];
  /**
   * Flat triples: from, to, relation. A non-negative end is a card index; a
   * negative one, -(i + 1), is frame i (a link to a page lands on its frame).
   */
  links: number[];
  bounds: Layout["bounds"];
}

/** `keyOf` gives a media file's thumbnail key; without it the page makes its own thumbnails. */
export function canvasData(graph: Graph, layout: Layout = layoutGraph(graph), keyOf: (path: string) => string | null = () => null): CanvasData {
  const kinds: string[] = [];
  const kindIndex = new Map<string, number>();
  const cardIndex = new Map<string, number>();
  const frameIndex = new Map<string, number>();
  layout.frames.forEach((f, i) => frameIndex.set(f.id, i));

  const cards: CanvasData["cards"] = { id: [], title: [], kind: [], status: [], thumb: [], model: [], key: [], hand: [], frame: [], x: [], y: [], w: [], h: [] };
  layout.cards.forEach((c, i) => {
    const e = graph.entries.get(c.id)!;
    let k = kindIndex.get(e.kind);
    if (k === undefined) {
      k = kinds.length;
      kinds.push(e.kind);
      kindIndex.set(e.kind, k);
    }
    cardIndex.set(c.id, i);
    cards.id.push(c.id);
    cards.title.push(e.title);
    cards.kind.push(k);
    cards.status.push(e.status ?? null);
    cards.thumb.push(e.media.find((m) => m.type === "image")?.path ?? null);
    cards.model.push(e.media.find((m) => m.type === "model")?.path ?? null);
    const shown = cards.thumb[i] ?? cards.model[i];
    cards.key.push(shown ? keyOf(shown) : null);
    cards.hand.push(c.hand ? 1 : 0);
    cards.frame.push(frameIndex.get(c.group)!);
    cards.x.push(Math.round(c.x));
    cards.y.push(Math.round(c.y));
    cards.w.push(c.w);
    cards.h.push(c.h);
  });

  const end = (id: string): number | null => {
    const c = cardIndex.get(id);
    if (c !== undefined) return c;
    const f = frameIndex.get(id);
    return f !== undefined ? -(f + 1) : null;
  };
  const relIndex = new Map(CANVAS_RELATIONS.map((r, i) => [r, i]));
  const links: number[] = [];
  for (const l of graph.links) {
    const r = relIndex.get(l.relation);
    if (r === undefined || !l.resolved) continue;
    const a = end(l.from);
    const b = end(l.to);
    if (a === null || b === null || a === b) continue;
    links.push(a, b, r);
  }
  return { name: graph.name, kinds, relations: CANVAS_RELATIONS, cards, frames: layout.frames, links, bounds: layout.bounds };
}
