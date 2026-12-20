// What ephir has seen: each time the server reads the project, it notes in
// its store any entry it has not seen before and any status that changed
// since it last looked. That gives a project with no git a history from the
// day ephir first opened it, and gives a change no commit has yet a date that
// holds still across rebuilds.
//
// The first read of a project notes every entry as `present`: it was there
// before ephir looked, so that read says nothing about when it came. After
// that, an entry is `added` and a change of status is `status`, dated by its
// page's modification time, which is when the change was made if the server
// was running and the best evidence there is if it was not. A date never
// goes before the entry's previous record, nor after now.

import type { Graph } from "./graph.ts";
import type { StatusChange, Statuses } from "./history.ts";
import { UNTIMED } from "./timeline.ts";

export interface SeenRecord {
  id: string;
  /** ISO date-time. */
  at: string;
  change: "present" | "added" | "status";
  status: string | null;
}

const CHANGES = new Set(["present", "added", "status"]);
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

/** A record read back from the store, or null if it is not one. */
export function parseSeen(value: unknown): SeenRecord | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  if (typeof v.id !== "string" || v.id === "" || v.id.length > 512) return null;
  if (typeof v.at !== "string" || !ISO.test(v.at) || Number.isNaN(Date.parse(v.at))) return null;
  if (typeof v.change !== "string" || !CHANGES.has(v.change)) return null;
  if (v.status !== null && (typeof v.status !== "string" || v.status.length > 64)) return null;
  return { id: v.id, at: v.at, change: v.change as SeenRecord["change"], status: v.status as string | null };
}

/** By entry, then by time: each entry's records read in the order they happened. */
export function sortSeen(records: SeenRecord[]): SeenRecord[] {
  return records.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : Date.parse(a.at) - Date.parse(b.at)));
}

/** The entries ephir watches: those that can go on the timeline, less commits, which git dates. */
export function watched(graph: Graph): Map<string, { status: string | null; file: string }> {
  const out = new Map<string, { status: string | null; file: string }>();
  for (const e of graph.entries.values()) {
    if (UNTIMED.has(e.kind) || e.kind === "commit") continue;
    out.set(e.id, { status: e.status ?? null, file: e.origin.file });
  }
  return out;
}

/**
 * The records with what this read of the project adds, or null when it adds
 * nothing. `modified` gives a page's modification time, or null.
 */
export function observe(records: SeenRecord[], graph: Graph, now: string, modified: (file: string) => string | null): SeenRecord[] | null {
  const current = watched(graph);
  if (records.length === 0) {
    if (current.size === 0) return null;
    return sortSeen([...current].map(([id, e]) => ({ id, at: now, change: "present" as const, status: e.status })));
  }
  const last = new Map<string, SeenRecord>();
  for (const r of records) last.set(r.id, r);
  const added: SeenRecord[] = [];
  const nowMs = Date.parse(now);
  for (const [id, e] of current) {
    const before = last.get(id);
    if (before && before.status === e.status) continue;
    const m = modified(e.file);
    let at = m && Date.parse(m) <= nowMs ? m : now;
    if (before && Date.parse(at) < Date.parse(before.at)) at = before.at;
    added.push({ id, at, change: before ? "status" : "added", status: e.status });
  }
  return added.length ? sortSeen([...records, ...added]) : null;
}

/** When ephir first read the project, or null if it never has. */
export function seenSince(records: SeenRecord[]): string | null {
  let first: string | null = null;
  for (const r of records) if (r.change === "present" && (!first || Date.parse(r.at) < Date.parse(first))) first = r.at;
  return first;
}

/**
 * The status changes the timeline draws: git's, where git knows the entry,
 * with what ephir saw for anything since the last commit; and what ephir saw
 * alone, for an entry git does not know (no repository, a page not yet
 * committed, a kind git's history does not read).
 */
export function combine(graph: Graph, git: StatusChange[], committed: Map<string, Statuses>, records: SeenRecord[]): StatusChange[] {
  const atCommit = new Map<string, string | null>();
  for (const statuses of committed.values()) for (const [id, status] of statuses) atCommit.set(id, status);
  const byId = new Map<string, SeenRecord[]>();
  for (const r of records) {
    const list = byId.get(r.id);
    if (list) list.push(r);
    else byId.set(r.id, [r]);
  }

  const out = [...git];
  for (const [id, e] of watched(graph)) {
    const seen = byId.get(id) ?? [];
    if (atCommit.has(id)) {
      if (atCommit.get(id) === e.status) continue;
      // Changed since the last commit: dated by when ephir saw it become what it is.
      const when = seen.filter((r) => r.status === e.status).at(-1)?.at ?? graph.builtAt;
      out.push({ id, at: when, status: e.status, change: "status", commit: null });
      continue;
    }
    for (const r of seen) {
      if (r.change === "present") continue;
      out.push({ id, at: r.at, status: r.status, change: r.change, commit: null });
    }
  }
  return out.sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || a.id.localeCompare(b.id));
}
