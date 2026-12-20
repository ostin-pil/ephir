// Where every entry sits on the canvas. The layout is grouped: each file is a
// frame, the entries read from it are cards packed inside in source order, and
// the frames are arranged on the board. It is deterministic, so the same
// project always lays out the same way (docs/research/canvas-first.md).
//
// What it laid is kept in the store (layout.jsonl) and handed back next time,
// so adding entries never moves what is already on the board: a frame keeps
// its place, a card its column and its order in it. A new card goes to the
// foot of its frame's shortest column, a new frame on a shelf below the rest.
// A frame that has grown makes room: the frames laid below it move down, and
// those to its right move across, so growth never lands on a neighbour.
// A record whose frame or card has gone is kept, so it comes back to its old
// place, for KEEP_GONE_DAYS after the layout first missed it. Hand placement,
// also in the store, comes on top of this and always wins (src/placement.ts).

import { forceCollide, forceLink, forceManyBody, forceSimulation, forceX, forceY } from "d3-force";
import { posix } from "node:path";
import type { Graph } from "./graph.ts";
import type { Entry } from "./model.ts";
import { HEADER, type Hand, PAD, coordinate, frameBox, name, sortRecords } from "./placement.ts";

export { HEADER, PAD };

export const CARD_W = 240;
export const CARD_H = 80;
export const MEDIA_H = 220;
export const GAP = 16;
export const GROUP_GAP = 120;
/** How long the layout keeps the place of a frame or card that has gone, in case it returns. */
export const KEEP_GONE_DAYS = 30;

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
  /** What was laid, to keep for next time: every frame and card now, and the records of those gone. */
  laid: LaidRecord[];
}

/**
 * The automatic layout as it was last laid. A frame's record is where the
 * layout put it, before any hand placement, and its size then; a card's is the
 * column it sits in and its order there, so a card that grows pushes down only
 * the cards below it. A record of something no longer on the board carries
 * the day the layout first missed it.
 */
export type LaidRecord =
  | { kind: "frame"; id: string; x: number; y: number; w: number; h: number; gone?: string }
  | { kind: "card"; id: string; frame: string; col: number; seq: number; gone?: string };

type LaidCard = Extract<LaidRecord, { kind: "card" }>;
type LaidFrame = Extract<LaidRecord, { kind: "frame" }>;

const count = (v: unknown, max: number): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= max;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const day = (v: unknown): v is string => typeof v === "string" && DAY.test(v) && !Number.isNaN(Date.parse(v));

/** A laid record read from the store, or null when it is not one. */
export function parseLaid(value: unknown): LaidRecord | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  if (!name(v.id)) return null;
  if (v.gone !== undefined && !day(v.gone)) return null;
  const gone = v.gone === undefined ? {} : { gone: v.gone };
  if (v.kind === "frame" && coordinate(v.x) && coordinate(v.y) && coordinate(v.w) && coordinate(v.h) && v.w >= 0 && v.h >= 0) {
    return { kind: "frame", id: v.id, x: Math.round(v.x), y: Math.round(v.y), w: Math.round(v.w), h: Math.round(v.h), ...gone };
  }
  if (v.kind === "card" && name(v.frame) && count(v.col, 10_000) && count(v.seq, 1e7)) return { kind: "card", id: v.id, frame: v.frame, col: v.col, seq: v.seq, ...gone };
  return null;
}

/** Whole days from one ISO day to another. */
function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);
}

export type Placement = "shelf" | "force";

const LOOSE = "(loose files)";
const SESSIONS = "(sessions)";

/** Kinds kept off the board. A project's commits number in the thousands; the timeline shows them. */
export const OFF_BOARD = new Set(["commit"]);

/**
 * The frame an entry belongs on: the file it was read from, or for a session
 * its log's folder, since a session log is one entry a file. Null for an
 * entry kept off the board.
 */
export function groupOf(entry: Entry, graph: Graph): string | null {
  if (OFF_BOARD.has(entry.kind)) return null;
  if (entry.kind === "session") return posix.dirname(entry.origin.file) === "." ? SESSIONS : `${posix.dirname(entry.origin.file)}/`;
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
    for (const e of graph.entries.values()) if (e.kind !== "file" && e.kind !== "session" && !OFF_BOARD.has(e.kind)) files.add(e.origin.file);
    memberCache.set(graph, files);
  }
  return files.has(file);
}

function cardHeight(entry: Entry): number {
  return entry.media.some((m) => m.type === "image" || m.type === "model") ? MEDIA_H : CARD_H;
}

interface Packed {
  cards: { id: string; x: number; y: number; h: number; col: number; seq: number }[];
  w: number;
  h: number;
}

/**
 * Packs a frame's cards into columns. A card laid before keeps its column and
 * its order in it; the rest go, in source order, to the foot of the shortest
 * column. With nothing laid before, that is a balanced pack in source order.
 * A frame that has grown enough gains a column, on its right.
 */
function packFrame(entries: Entry[], before: LaidCard[] = []): Packed {
  const total = entries.reduce((sum, e) => sum + cardHeight(e) + GAP, 0);
  // Aim for a frame a little wider than tall.
  let cols = Math.max(1, Math.round(Math.sqrt((total * 1.4) / (CARD_W + GAP))));
  let seq = 0;
  for (const r of before) {
    cols = Math.max(cols, r.col + 1);
    seq = Math.max(seq, r.seq + 1);
  }
  const slots = new Map(before.map((r) => [r.id, r]));
  const kept = entries.filter((e) => slots.has(e.id)).sort((a, b) => slots.get(a.id)!.seq - slots.get(b.id)!.seq || a.id.localeCompare(b.id));
  const heights = new Array<number>(cols).fill(0);
  const placed = new Map<string, Packed["cards"][number]>();
  const put = (e: Entry, col: number, s: number) => {
    const h = cardHeight(e);
    placed.set(e.id, { id: e.id, x: col * (CARD_W + GAP), y: heights[col]!, h, col, seq: s });
    heights[col]! += h + GAP;
  };
  for (const e of kept) put(e, slots.get(e.id)!.col, slots.get(e.id)!.seq);
  for (const e of entries) {
    if (slots.has(e.id)) continue;
    let col = 0;
    for (let c = 1; c < cols; c++) if (heights[c]! < heights[col]! - 1) col = c;
    put(e, col, seq++);
  }
  const cards = entries.map((e) => placed.get(e.id)!);
  const usedCols = Math.max(...cards.map((c) => c.col)) + 1;
  return { cards, w: usedCols * (CARD_W + GAP) - GAP, h: Math.max(...heights) - GAP };
}

function line(e: Entry): number {
  return e.origin.lines?.[0] ?? 0;
}

const NO_HAND: Hand = { frames: new Map(), cards: new Map() };

/**
 * Lays the board out. `before` is what was laid the last time, and `now` dates
 * the records of what has gone since.
 */
export function layoutGraph(graph: Graph, placement: Placement = "shelf", hand: Hand = NO_HAND, before: LaidRecord[] = [], now: Date = new Date()): Layout {
  const groups = new Map<string, Entry[]>();
  for (const entry of graph.entries.values()) {
    const g = groupOf(entry, graph);
    if (g === null || g === entry.id) continue; // off the board, or a page that is its frame and not a card in it
    const list = groups.get(g);
    if (list) list.push(entry);
    else groups.set(g, [entry]);
  }

  // The records of what has gone are kept until they have been gone too long.
  const today = now.toISOString().slice(0, 10);
  const kept = before.filter((r) => r.gone === undefined || daysBetween(r.gone, today) <= KEEP_GONE_DAYS);

  const laidFrames = new Map<string, LaidFrame>();
  const laidCards = new Map<string, LaidCard[]>();
  for (const r of kept) {
    if (r.kind === "frame") laidFrames.set(r.id, r);
    else {
      const list = laidCards.get(r.frame);
      if (list) list.push(r);
      else laidCards.set(r.frame, [r]);
    }
  }

  const frames: Frame[] = [];
  const packed = new Map<string, Packed>();
  for (const [id, list] of groups) {
    list.sort((a, b) => line(a) - line(b) || a.id.localeCompare(b.id));
    const pack = packFrame(list, laidCards.get(id));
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

  // Where the frames that have gone were laid, moved if a frame grew into them.
  const goneFrames = new Map<string, Box>();
  if (laidFrames.size === 0) {
    if (placement === "force") placeByForce(frames, graph);
    else placeOnShelves(frames);
  } else {
    // Frames laid before stay where they were, unless one that grew needs the
    // room; new ones go on shelves below everything on the board, including
    // the places of frames that have gone and frames the owner moved, so
    // nothing new lands on any of them.
    const fresh: Frame[] = [];
    const rooms: Room[] = [];
    const taken: Box[] = [];
    const present = new Set(frames.map((f) => f.id));
    for (const f of frames) {
      const was = laidFrames.get(f.id);
      if (was) {
        f.x = was.x;
        f.y = was.y;
        // A frame the owner moved has its place; the layout's for it is empty board.
        if (hand.frames.has(f.id)) taken.push(was);
        else rooms.push({ box: f, was });
      } else fresh.push(f);
      const put = hand.frames.get(f.id);
      if (put) taken.push({ x: put.x, y: put.y, w: f.w, h: f.h });
    }
    for (const r of laidFrames.values()) {
      if (present.has(r.id)) continue;
      const box = { x: r.x, y: r.y, w: r.w, h: r.h };
      goneFrames.set(r.id, box);
      rooms.push({ box, was: r });
    }
    makeRoom(rooms);
    taken.push(...rooms.map((r) => r.box));
    if (fresh.length) {
      const below = boundsOf(taken);
      placeOnShelves(fresh, below.x, below.y + below.h + GROUP_GAP, below.w);
    }
  }

  // What was laid, kept for next time: the records of what has gone, dated
  // the first day they were missed, then every frame and card on the board
  // now, before any hand placement.
  const laid = new Map<string, LaidRecord>();
  for (const r of kept) {
    const moved = r.kind === "frame" ? goneFrames.get(r.id) : undefined;
    laid.set(`${r.kind}\0${r.id}`, { ...r, ...(moved && { x: moved.x, y: moved.y }), gone: r.gone ?? today });
  }
  for (const f of frames) {
    laid.set(`frame\0${f.id}`, { kind: "frame", id: f.id, x: f.x, y: f.y, w: f.w, h: f.h });
    for (const c of packed.get(f.id)!.cards) laid.set(`card\0${c.id}`, { kind: "card", id: c.id, frame: f.id, col: c.col, seq: c.seq });
  }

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
  return { cards, frames, bounds: boundsOf(frames), laid: sortRecords([...laid.values()]) };
}

interface Room {
  /** Where the frame is now, moved in place. */
  box: Box;
  /** Where it was laid, and its size then. */
  was: Box;
}

/**
 * Makes room for frames that have grown since they were laid. A frame that
 * was below a grown one, across their shared width, moves down to keep the
 * gap it had (up to the layout's own gap), and one that was to its right
 * moves across the same way; a frame that moves makes room in turn. Nothing
 * moves up or left, nothing that has not grown pushes, and a frame that was
 * already overlapping another before stays as it was.
 */
function makeRoom(rooms: Room[]) {
  const changed = ({ box: b, was: w }: Room) => b.x !== w.x || b.y !== w.y || b.w !== w.w || b.h !== w.h;
  const across = (a0: number, a1: number, b0: number, b1: number) => a0 < b1 && b0 < a1;
  // Each pass moves frames only down or right, so it settles; the bound is a guard.
  for (let pass = 0; pass <= rooms.length; pass++) {
    let moved = false;
    for (const a of rooms) {
      if (!changed(a)) continue;
      const aBottom = a.was.y + a.was.h;
      const aRight = a.was.x + a.was.w;
      for (const b of rooms) {
        if (b === a) continue;
        if (b.was.y >= aBottom && across(a.box.x, a.box.x + a.box.w, b.box.x, b.box.x + b.box.w)) {
          const need = a.box.y + a.box.h + Math.min(GROUP_GAP, b.was.y - aBottom);
          if (b.box.y < need) {
            b.box.y = need;
            moved = true;
          }
        }
        if (b.was.x >= aRight && across(a.box.y, a.box.y + a.box.h, b.box.y, b.box.y + b.box.h)) {
          const need = a.box.x + a.box.w + Math.min(GROUP_GAP, b.was.x - aRight);
          if (b.box.x < need) {
            b.box.x = need;
            moved = true;
          }
        }
      }
    }
    if (!moved) return;
  }
}

/**
 * Rows of frames from (left, top), wrapped at a width that keeps the board
 * roughly square, or at least `width` wide.
 */
function placeOnShelves(frames: Frame[], left = 0, top = 0, width = 0) {
  const area = frames.reduce((s, f) => s + (f.w + GROUP_GAP) * (f.h + GROUP_GAP), 0);
  const rowWidth = Math.max(Math.sqrt(area) * 1.5, width, ...frames.map((f) => f.w));
  let x = 0;
  let y = 0;
  let rowH = 0;
  for (const f of frames) {
    if (x > 0 && x + f.w > rowWidth) {
      x = 0;
      y += rowH + GROUP_GAP;
      rowH = 0;
    }
    f.x = left + x;
    f.y = top + y;
    x += f.w + GROUP_GAP;
    rowH = Math.max(rowH, f.h);
  }
}

/** Frames pulled together by the links between their entries, then spread apart. */
function placeByForce(frames: Frame[], graph: Graph) {
  placeOnShelves(frames);
  const index = new Map(frames.map((f, i) => [f.id, i]));
  const groupOfEntry = new Map<string, string>();
  for (const e of graph.entries.values()) {
    const g = groupOf(e, graph);
    if (g !== null) groupOfEntry.set(e.id, g);
  }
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
