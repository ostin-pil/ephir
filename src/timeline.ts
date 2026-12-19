// The timeline: every dated entry by date, in lanes by kind, with each
// register and decision-log entry's status changes along it (docs/design.md,
// "The core views"). An entry's date is the one the project writes, or else
// the date git first saw it on its page. A session spans the commits it
// lists, and a commit sits at its own time.

import type { Graph } from "./graph.ts";
import type { StatusChange } from "./history.ts";

/** Kinds that never go on the timeline: they have no date of their own to put there. */
export const UNTIMED = new Set(["section", "file", "maker"]);

/** The lanes, top to bottom, for the kinds the core knows. Others follow in name order. */
export const LANE_ORDER = ["inspiration", "ruling", "brief", "asset", "session", "commit"];

export interface TimelineItem {
  id: string;
  kind: string;
  title: string;
  status?: string;
  /** ISO date or date-time: where the item starts. */
  at: string;
  /** Where a span ends: a session that ran over several commits. */
  end?: string;
  /** `own` for a date the project writes, `seen` for the first commit that has the entry, `git` for a commit's own time. */
  dated: "own" | "seen" | "git";
}

export interface TimelineData {
  lanes: string[];
  items: TimelineItem[];
  /** First appearances and status changes, oldest first, for entries on the timeline. */
  changes: StatusChange[];
  /** Entries of a timed kind that have no date at all, by kind. */
  undated: Record<string, number>;
  /** Whether the manifest reads git, so the page can say why rulings have no history. */
  git: boolean;
  /** Pages whose history could not be read. */
  problems: string[];
}

/** A date with no time is read as noon UTC, so it sits in the middle of its day. */
export function instant(at: string): number {
  return Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(at) ? `${at}T12:00:00Z` : at);
}

export function timeline(graph: Graph, changes: StatusChange[], git: boolean, problems: string[] = []): TimelineData {
  const firstSeen = new Map<string, string>();
  for (const c of changes) if (c.change === "added" && !firstSeen.has(c.id)) firstSeen.set(c.id, c.at);
  const commitTime = new Map(graph.commits.map((c) => [c.short, c.at]));

  const items: TimelineItem[] = [];
  const undated: Record<string, number> = {};
  for (const e of graph.entries.values()) {
    if (UNTIMED.has(e.kind)) continue;
    const item: TimelineItem = { id: e.id, kind: e.kind, title: e.title, at: "", dated: "own" };
    if (e.status) item.status = e.status;
    const own = commitTime.get(e.id);
    if (e.kind === "commit" && own) {
      item.at = own;
      item.dated = "git";
    } else if (e.date && !Number.isNaN(instant(e.date))) {
      item.at = e.date;
    } else if (firstSeen.has(e.id)) {
      item.at = firstSeen.get(e.id)!;
      item.dated = "seen";
    } else {
      undated[e.kind] = (undated[e.kind] ?? 0) + 1;
      continue;
    }
    if (e.kind === "session") {
      // A session runs from its first commit to its last, or to its own date if that is later.
      const times = (graph.incoming.get(e.id) ?? [])
        .filter((l) => l.relation === "in" && commitTime.has(l.from))
        .map((l) => commitTime.get(l.from)!);
      if (times.length) {
        const all = [...times, item.at].sort((a, b) => instant(a) - instant(b));
        item.at = all[0]!;
        if (instant(all[all.length - 1]!) > instant(item.at)) item.end = all[all.length - 1]!;
      }
    }
    items.push(item);
  }
  items.sort((a, b) => instant(a.at) - instant(b.at) || a.id.localeCompare(b.id));

  const kinds = new Set(items.map((i) => i.kind));
  const lanes = [...LANE_ORDER.filter((k) => kinds.has(k)), ...[...kinds].filter((k) => !LANE_ORDER.includes(k)).sort()];
  const onTimeline = new Set(items.map((i) => i.id));
  return { lanes, items, changes: changes.filter((c) => onTimeline.has(c.id)), undated, git, problems };
}
