// Hand placement: where the owner has put a frame or a card, kept in ephir's
// store and laid over the automatic layout, which it always beats.
//
// A frame's record is where its top-left anchor sits on the board. A card's
// record is its offset from its frame's anchor, so moving a frame carries the
// cards placed in it, and a card counts as placed only while it is still in
// that frame. A frame's box grows to hold any card dragged outside it.
//
// The page and the server both use this module, so it imports nothing.

export const PAD = 24;
export const HEADER = 44;

export type HandRecord =
  | { kind: "frame"; id: string; x: number; y: number }
  | { kind: "card"; id: string; frame: string; dx: number; dy: number };

/** A change the page asks for: a record to set, or one to remove. */
export type HandChange = HandRecord | { kind: "frame" | "card"; id: string; remove: true };

export interface Hand {
  frames: Map<string, { x: number; y: number }>;
  cards: Map<string, { frame: string; dx: number; dy: number }>;
}

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Coordinates are kept to whole units, and within a board no one could scroll past. */
const LIMIT = 1e7;
export const coordinate = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= LIMIT;
export const name = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= 1000;

/** A record or change read from a file or a request, or null when it is not one. */
export function parseChange(value: unknown): HandChange | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  if ((v.kind !== "frame" && v.kind !== "card") || !name(v.id)) return null;
  if (v.remove === true) return { kind: v.kind, id: v.id, remove: true };
  if (v.kind === "frame" && coordinate(v.x) && coordinate(v.y)) return { kind: "frame", id: v.id, x: Math.round(v.x), y: Math.round(v.y) };
  if (v.kind === "card" && name(v.frame) && coordinate(v.dx) && coordinate(v.dy)) return { kind: "card", id: v.id, frame: v.frame, dx: Math.round(v.dx), dy: Math.round(v.dy) };
  return null;
}

export function parseRecord(value: unknown): HandRecord | null {
  const change = parseChange(value);
  return change && !("remove" in change) ? change : null;
}

/** Applies changes to a list of records: the last word on each frame or card wins. */
export function applyChanges(records: HandRecord[], changes: HandChange[]): HandRecord[] {
  const byKey = new Map(records.map((r) => [`${r.kind}\0${r.id}`, r]));
  for (const c of changes) {
    const key = `${c.kind}\0${c.id}`;
    if ("remove" in c) byKey.delete(key);
    else byKey.set(key, c);
  }
  return sortRecords([...byKey.values()]);
}

/** Frames first, then cards, each by ID: one order, so the file diffs cleanly. */
export function sortRecords<T extends { kind: "frame" | "card"; id: string }>(records: T[]): T[] {
  return records.sort((a, b) => (a.kind === b.kind ? (a.id < b.id ? -1 : a.id > b.id ? 1 : 0) : a.kind === "frame" ? -1 : 1));
}

export function handOf(records: HandRecord[]): Hand {
  const hand: Hand = { frames: new Map(), cards: new Map() };
  for (const r of records) {
    if (r.kind === "frame") hand.frames.set(r.id, { x: r.x, y: r.y });
    else hand.cards.set(r.id, { frame: r.frame, dx: r.dx, dy: r.dy });
  }
  return hand;
}

/**
 * A frame's box: its laid-out box at its anchor, grown to hold its cards with
 * the frame's padding round them and its header above.
 */
export function frameBox(anchor: { ax: number; ay: number; aw: number; ah: number }, cards: Box[]): Box {
  let x0 = anchor.ax, y0 = anchor.ay, x1 = anchor.ax + anchor.aw, y1 = anchor.ay + anchor.ah;
  for (const c of cards) {
    x0 = Math.min(x0, c.x - PAD);
    y0 = Math.min(y0, c.y - PAD - HEADER);
    x1 = Math.max(x1, c.x + c.w + PAD);
    y1 = Math.max(y1, c.y + c.h + PAD);
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}
