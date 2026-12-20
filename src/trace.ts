// The trace: from one entry, the chain back to what it came from and forward
// to what it led to (docs/design.md, "The core views").
//
// Every relation points from the later thing to the earlier one: a ruling
// takes from an inspiration, an asset mentions its ruling and is derived from
// its sketch, a ruling supersedes the one before. So "back" follows links out
// of an entry and "forward" follows links into it, each step by step until
// nothing new turns up. The two walks never change direction, which keeps a
// trace to the entry's own line rather than everything near it: a sibling
// that cites the same inspiration is not on the trace.
//
// A bare mention is weaker than a tag. Rulings mention rulings and pages
// mention pages, and following every mention lights most of a large project
// from any entry. So a mention is followed only from the root, or when it
// moves along the order of provenance (an asset back to its brief, a brief
// back to its ruling, a ruling back to its inspiration, and the reverse going
// forward). Kinds outside that order, such as sections and sessions, are
// reached by a mention but not walked through by one. Every other relation
// names its lineage outright and is always followed.

import { type Graph, type Summary, summary } from "./graph.ts";

/**
 * Relations a trace does not follow. `in` is structure (a section in its
 * page), not lineage, and a commit that `touches` a file changed it without
 * being what it came from or led to.
 */
export const TRACE_SKIPS = new Set(["in", "touches"]);

/** The order of provenance, earliest first, that a mention must follow. */
export const TRACE_ORDER = ["inspiration", "ruling", "brief", "asset"];

export interface TraceNode extends Summary {
  /** How many links from the root, along the shortest way. */
  step: number;
}

export interface TraceLink {
  from: string;
  to: string;
  relation: string;
}

export interface Trace {
  root: Summary;
  /** What the root comes from, nearest first. */
  back: TraceNode[];
  /** What the root led to, nearest first. */
  forward: TraceNode[];
  /** Every link the two walks crossed, each once. */
  links: TraceLink[];
}

export function trace(graph: Graph, id: string, order: string[] = TRACE_ORDER): Trace | null {
  const root = graph.entries.get(id);
  if (!root) return null;
  const rank = new Map(order.map((kind, i) => [kind, i]));
  const rankOf = (entry: string) => rank.get(graph.entries.get(entry)!.kind);

  /** Whether a mention from `at` to `other` is followed, walking in `direction`. */
  const follows = (at: string, other: string, direction: "back" | "forward") => {
    if (at === id) return true;
    const a = rankOf(at);
    if (a === undefined) return false;
    const b = rankOf(other);
    if (b === undefined) return true;
    return direction === "back" ? b < a : b > a;
  };

  const links: TraceLink[] = [];
  const crossed = new Set<string>();

  const walk = (direction: "back" | "forward"): TraceNode[] => {
    const steps = new Map<string, number>([[id, 0]]);
    let frontier = [id];
    for (let step = 1; frontier.length; step++) {
      const next: string[] = [];
      for (const at of frontier) {
        const list = direction === "back" ? graph.outgoing.get(at) : graph.incoming.get(at);
        for (const link of list ?? []) {
          if (!link.resolved || TRACE_SKIPS.has(link.relation)) continue;
          const other = direction === "back" ? link.to : link.from;
          if (!graph.entries.has(other)) continue;
          if (link.relation === "mentions" && !follows(at, other, direction)) continue;
          const key = `${link.from}\u0000${link.relation}\u0000${link.to}`;
          if (!crossed.has(key)) {
            crossed.add(key);
            links.push({ from: link.from, to: link.to, relation: link.relation });
          }
          if (steps.has(other)) continue;
          steps.set(other, step);
          next.push(other);
        }
      }
      frontier = next;
    }
    steps.delete(id);
    return [...steps]
      .map(([other, step]) => ({ ...summary(graph.entries.get(other)!), step }))
      .sort((a, b) => a.step - b.step || a.id.localeCompare(b.id));
  };

  return { root: summary(root), back: walk("back"), forward: walk("forward"), links };
}
