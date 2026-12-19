// One model, one selection, one filter: the canvas, the table and the grid
// are all projections of this, so a card and a row are the same thing
// (docs/research/canvas-first.md, "Canvas and table views").

import type { CanvasData } from "../src/canvas.ts";

export type Change = "selection" | "filter" | "hover";

class Store {
  data: CanvasData = null as unknown as CanvasData;
  /** Card index, or null. */
  selected: number | null = null;
  hovered: number | null = null;
  filter = { text: "", kinds: new Set<number>() };
  /** For each card, the link triples (as offsets into data.links) that touch it. */
  private touching: number[][] = [];
  private cardById = new Map<string, number>();
  private listeners = new Map<Change, Set<() => void>>();
  /** Lower-cased titles and IDs, for the filter and the palette. */
  haystack: string[] = [];

  load(data: CanvasData) {
    this.data = data;
    this.cardById = new Map(data.cards.id.map((id, i) => [id, i]));
    this.haystack = data.cards.id.map((id, i) => `${data.cards.title[i]!} ${id}`.toLowerCase());
    this.touching = data.cards.id.map(() => []);
    for (let k = 0; k < data.links.length; k += 3) {
      const a = data.links[k]!;
      const b = data.links[k + 1]!;
      if (a >= 0) this.touching[a]!.push(k);
      if (b >= 0) this.touching[b]!.push(k);
    }
  }

  index(id: string): number | null {
    return this.cardById.get(id) ?? null;
  }

  linksOf(card: number): number[] {
    return this.touching[card] ?? [];
  }

  /** The cards one link away, both directions. */
  neighbours(card: number): Set<number> {
    const out = new Set<number>();
    for (const k of this.linksOf(card)) {
      const a = this.data.links[k]!;
      const b = this.data.links[k + 1]!;
      const other = a === card ? b : a;
      if (other >= 0) out.add(other);
    }
    return out;
  }

  /** Whether a card passes the filter. */
  matches(i: number): boolean {
    const f = this.filter;
    if (f.kinds.size && !f.kinds.has(this.data.cards.kind[i]!)) return false;
    if (f.text && !this.haystack[i]!.includes(f.text)) return false;
    return true;
  }

  filtering(): boolean {
    return this.filter.text !== "" || this.filter.kinds.size > 0;
  }

  select(i: number | null) {
    if (i === this.selected) return;
    this.selected = i;
    this.emit("selection");
  }

  hover(i: number | null) {
    if (i === this.hovered) return;
    this.hovered = i;
    this.emit("hover");
  }

  setFilter(text: string, kinds = this.filter.kinds) {
    this.filter = { text: text.trim().toLowerCase(), kinds };
    this.emit("filter");
  }

  toggleKind(k: number) {
    const kinds = new Set(this.filter.kinds);
    if (kinds.has(k)) kinds.delete(k);
    else kinds.add(k);
    this.setFilter(this.filter.text, kinds);
  }

  on(change: Change, fn: () => void): () => void {
    let set = this.listeners.get(change);
    if (!set) this.listeners.set(change, (set = new Set()));
    set.add(fn);
    return () => set.delete(fn);
  }

  private emit(change: Change) {
    for (const fn of this.listeners.get(change) ?? []) fn();
  }
}

export const store = new Store();
