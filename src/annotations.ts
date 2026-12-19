// What the owner writes about the project, kept in ephir's store beside the
// placement: a note on any entry, in Markdown, and links added by hand, each
// with a relation and a reason (docs/design.md, "What the app writes").
//
// Hand links join the graph as links stored by the app, so the trace and the
// canvas follow them, and every view shows them apart from links read from a
// source. Records whose entry has gone are kept, in case it returns.
//
// The page and the server both use this module, so it imports nothing.

export interface NoteRecord {
  kind: "note";
  /** The entry the note is on. */
  id: string;
  /** Markdown, as the owner wrote it. */
  text: string;
  /** When it was last written, as an ISO time. */
  at: string;
}

export interface HandLinkRecord {
  kind: "link";
  from: string;
  to: string;
  relation: string;
  /** Why the owner made it; may be empty. */
  reason: string;
  at: string;
}

/** A hand link the page asks for: one to set, or one to remove. */
export type HandLinkChange =
  | { from: string; to: string; relation: string; reason: string }
  | { from: string; to: string; relation: string; remove: true };

export const MAX_NOTE = 100_000;
export const MAX_REASON = 2_000;
/** A relation is a short lower-case word; `in` is the page structure's, not the owner's. */
export const RELATION = /^[a-z][a-z0-9-]{0,39}$/;

const name = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= 1000;
const time = (v: unknown): v is string => typeof v === "string" && v.length <= 40 && !Number.isNaN(Date.parse(v));
export const relationOk = (v: unknown): v is string => typeof v === "string" && RELATION.test(v) && v !== "in";

export function parseNote(value: unknown): NoteRecord | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  if (v.kind !== "note" || !name(v.id) || typeof v.text !== "string" || !v.text.trim() || v.text.length > MAX_NOTE || !time(v.at)) return null;
  return { kind: "note", id: v.id, text: v.text, at: v.at };
}

export function parseHandLink(value: unknown): HandLinkRecord | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  if (v.kind !== "link" || !name(v.from) || !name(v.to) || v.from === v.to || !relationOk(v.relation)) return null;
  if (typeof v.reason !== "string" || v.reason.length > MAX_REASON || !time(v.at)) return null;
  return { kind: "link", from: v.from, to: v.to, relation: v.relation, reason: v.reason, at: v.at };
}

/** A change sent by the page, or null when it is not one. */
export function parseHandLinkChange(value: unknown): HandLinkChange | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  if (!name(v.from) || !name(v.to) || v.from === v.to || !relationOk(v.relation)) return null;
  if (v.remove === true) return { from: v.from, to: v.to, relation: v.relation, remove: true };
  const reason = v.reason ?? "";
  if (typeof reason !== "string" || reason.length > MAX_REASON) return null;
  return { from: v.from, to: v.to, relation: v.relation, reason: reason.trim() };
}

export const linkKey = (l: { from: string; relation: string; to: string }) => `${l.from}\u0000${l.relation}\u0000${l.to}`;

/** Notes by entry, links by their ends and relation: one order, so the files diff cleanly. */
export function sortNotes(notes: NoteRecord[]): NoteRecord[] {
  return notes.sort((a, b) => compare(a.id, b.id));
}

export function sortHandLinks(links: HandLinkRecord[]): HandLinkRecord[] {
  return links.sort((a, b) => compare(a.from, b.from) || compare(a.to, b.to) || compare(a.relation, b.relation));
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Sets or clears one entry's note: blank text removes it. */
export function setNote(notes: NoteRecord[], id: string, text: string, at: string): NoteRecord[] {
  const rest = notes.filter((n) => n.id !== id);
  if (text.trim()) rest.push({ kind: "note", id, text, at });
  return sortNotes(rest);
}

/** Applies one change: a link set again keeps its place and takes the new reason. */
export function applyHandLink(links: HandLinkRecord[], change: HandLinkChange, at: string): HandLinkRecord[] {
  const key = linkKey(change);
  const rest = links.filter((l) => linkKey(l) !== key);
  if (!("remove" in change)) rest.push({ kind: "link", from: change.from, to: change.to, relation: change.relation, reason: change.reason, at });
  return sortHandLinks(rest);
}
