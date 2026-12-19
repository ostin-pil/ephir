// Where every entry sits on the canvas. The layout is grouped: each file is a
// frame, the entries read from it are cards packed inside in source order, and
// the frames are arranged on the board. It is deterministic, so the same
// project always lays out the same way and nothing moves between loads
// (docs/research/canvas-first.md). Hand placement, kept in the store, comes on
// top of this and always wins (src/placement.ts).

import { forceCollide, forceLink, forceManyBody, forceSimulation, forceX, forceY } from "d3-force";
import type { Graph } from "./graph.ts";
import type { Entry } from "./model.ts";
import { HEADER, type Hand, PAD, frameBox } from "./placement.ts";

export { HEADER, PAD };

export const CARD_W = 240;
export const CARD_H = 80;
export const MEDIA_H = 220;
export const GAP = 16;
export const GROUP_GAP = 120;

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Card extends Box {
  id: string;
  group: string;
  /** Placed by hand. */
  hand: boolean;
}

export interface Frame extends Box {
  /** The group's ID: the file its entries were read from. */
  id: string;
  title: string;
  /** The file entry this frame stands for, when there is one. */
  entry: string | null;
  members: number;
  /** The anchor: where the layout, or the owner, put the frame's top-left, and its size there. */
  ax: number;
  ay: number;
  aw: number;
  ah: number;
  /** Placed by hand. */
  hand: boolean;
}

export interface Layout {
  cards: Card[];
  frames: Frame[];
  bounds: Box;
}

export type Placement = "shelf" | "force";

const LOOSE = "(loose files)";

/** The frame an entry belongs on: the file it was read from. */
export function groupOf(entry: Entry, graph: Graph): string {
  if (entry.kind === "file") {
    // A page is its own frame; a file nothing was read from is loose.
    return graph.entries.has(entry.id) && hasMembers(entry.id, graph) ? entry.id : LOOSE;
  }
  return entry.origin.file;
}

const memberCache = new WeakMap<Graph, Set<string>>();
function hasMembers(file: string, graph: Graph): boolean {
  let files = memberCache.get(graph);
  if (!files) {
    files = new Set();
    for (const e of graph.entries.values()) if (e.kind !== "file") files.add(e.origin.file);
    memberCache.set(graph, files);
  }
  return files.has(file);
}

function cardHeight(entry: Entry): number {
  return entry.media.some((m) => m.type === "image" || m.type === "model") ? MEDIA_H : CARD_H;
}

/** Packs a frame's cards into balanced columns, in source order. */
function packFrame(entries: Entry[]): { cards: { id: string; x: number; y: number; h: number }[]; w: number; h: number } {
  const total = entries.reduce((sum, e) => sum + cardHeight(e) + GAP, 0);
  // Aim for a frame a little wider than tall.
  const cols = Math.max(1, Math.round(Math.sqrt((total * 1.4) / (CARD_W + GAP))));
  const heights = new Array<number>(cols).fill(0);
  const cards = entries.map((e) => {
    let col = 0;
    for (let c = 1; c < cols; c++) if (heights[c]! < heights[col]! - 1) col = c;
    const h = cardHeight(e);
    const card = { id: e.id, x: col * (CARD_W + GAP), y: heights[col]!, h };
    heights[col]! += h + GAP;
    return card;
  });
  const usedCols = Math.min(cols, entries.length);
  return { cards, w: usedCols * (CARD_W + GAP) - GAP, h: Math.max(...heights) - GAP };
}

function line(e: Entry): number {
  return e.origin.lines?.[0] ?? 0;
}

const NO_HAND: Hand = { frames: new Map(), cards: new Map() };

export function layoutGraph(graph: Graph, placement: Placement = "shelf", hand: Hand = NO_HAND): Layout {
  const groups = new Map<string, Entry[]>();
  for (const entry of graph.entries.values()) {
    const g = groupOf(entry, graph);
    if (g === entry.id) continue; // a page is its frame, not a card in it
    const list = groups.get(g);
    if (list) list.push(entry);
    else groups.set(g, [entry]);
  }

  const frames: Frame[] = [];
  const packed = new Map<string, ReturnType<typeof packFrame>>();
  for (const [id, list] of groups) {
    list.sort((a, b) => line(a) - line(b) || a.id.localeCompare(b.id));
    const pack = packFrame(list);
    packed.set(id, pack);
    const fileEntry = graph.entries.get(id);
    frames.push({
      id,
      title: fileEntry?.title ?? id,
      entry: fileEntry ? id : null,
      members: list.length,
      x: 0,
      y: 0,
      w: Math.max(pack.w, CARD_W) + PAD * 2,
      h: pack.h + PAD * 2 + HEADER,
      ax: 0,
      ay: 0,
      aw: 0,
      ah: 0,
      hand: false,
    });
  }
  // Folders together, then by name, so neighbours on disk are neighbours here.
  frames.sort((a, b) => a.id.localeCompare(b.id));

  if (placement === "force") placeByForce(frames, graph);
  else placeOnShelves(frames);

  // The owner's word beats the layout's: a frame where it was put, then each
  // card at its offset in it, then the frame grown to hold its cards.
  const cards: Card[] = [];
  for (const frame of frames) {
    const put = hand.frames.get(frame.id);
    if (put) {
      frame.x = put.x;
      frame.y = put.y;
      frame.hand = true;
    }
    Object.assign(frame, { ax: frame.x, ay: frame.y, aw: frame.w, ah: frame.h });
    const members: Card[] = [];
    for (const c of packed.get(frame.id)!.cards) {
      const placed = hand.cards.get(c.id);
      const mine = placed?.frame === frame.id;
      members.push({
        id: c.id,
        group: frame.id,
        x: mine ? frame.ax + placed.dx : frame.x + PAD + c.x,
        y: mine ? frame.ay + placed.dy : frame.y + PAD + HEADER + c.y,
        w: CARD_W,
        h: c.h,
        hand: mine,
      });
    }
    Object.assign(frame, frameBox(frame, members));
    cards.push(...members);
  }
  return { cards, frames, bounds: boundsOf(frames) };
}

/** Rows of frames, wrapped at a width that keeps the board roughly square. */
function placeOnShelves(frames: Frame[]) {
  const area = frames.reduce((s, f) => s + (f.w + GROUP_GAP) * (f.h + GROUP_GAP), 0);
  const rowWidth = Math.max(Math.sqrt(area) * 1.5, ...frames.map((f) => f.w));
  let x = 0;
  let y = 0;
  let rowH = 0;
  for (const f of frames) {
    if (x > 0 && x + f.w > rowWidth) {
      x = 0;
      y += rowH + GROUP_GAP;
      rowH = 0;
    }
    f.x = x;
    f.y = y;
    x += f.w + GROUP_GAP;
    rowH = Math.max(rowH, f.h);
  }
}

/** Frames pulled together by the links between their entries, then spread apart. */
function placeByForce(frames: Frame[], graph: Graph) {
  placeOnShelves(frames);
  const index = new Map(frames.map((f, i) => [f.id, i]));
  const groupOfEntry = new Map<string, string>();
  for (const e of graph.entries.values()) groupOfEntry.set(e.id, groupOf(e, graph));
  const weights = new Map<string, number>();
  for (const l of graph.links) {
    if (!l.resolved) continue;
    const a = index.get(groupOfEntry.get(l.from) ?? "");
    const b = index.get(groupOfEntry.get(l.to) ?? "");
    if (a === undefined || b === undefined || a === b) continue;
    const key = a < b ? `${a}:${b}` : `${b}:${a}`;
    weights.set(key, (weights.get(key) ?? 0) + 1);
  }
  type N = { x: number; y: number; r: number; i: number };
  const nodes: N[] = frames.map((f, i) => ({ x: f.x + f.w / 2, y: f.y + f.h / 2, r: Math.hypot(f.w, f.h) / 2 + GROUP_GAP / 2, i }));
  const links = [...weights].map(([k, w]) => {
    const [a, b] = k.split(":").map(Number) as [number, number];
    return { source: a, target: b, w };
  });
  const sim = forceSimulation(nodes)
    .randomSource(() => 0.5)
    .force("link", forceLink(links).strength((l) => Math.min(1, Math.log2(1 + (l as { w: number }).w) / 8)).distance((l) => (l.source as unknown as N).r + (l.target as unknown as N).r))
    .force("charge", forceManyBody().strength(-30))
    .force("collide", forceCollide<N>((d) => d.r).iterations(3))
    .force("x", forceX(0).strength(0.02))
    .force("y", forceY(0).strength(0.02))
    .stop();
  for (let t = 0; t < 300; t++) sim.tick();
  nodes.forEach((n, i) => {
    frames[i]!.x = Math.round(n.x - frames[i]!.w / 2);
    frames[i]!.y = Math.round(n.y - frames[i]!.h / 2);
  });
}

function boundsOf(boxes: Box[]): Box {
  if (boxes.length === 0) return { x: 0, y: 0, w: 0, h: 0 };
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const b of boxes) {
    x0 = Math.min(x0, b.x);
    y0 = Math.min(y0, b.y);
    x1 = Math.max(x1, b.x + b.w);
    y1 = Math.max(y1, b.y + b.h);
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}
