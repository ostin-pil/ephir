// When each register and decision-log entry first appeared, and when its
// status changed, read from git: every committed version of the page, parsed
// the way the index parses it now. This is what gives the timeline a date
// for entries that do not write one, and a ruling's status changes along it.
// It reads git only, and remembers each version it has parsed, so asking
// again after a new commit parses only that commit's version.

import { rulesFor, readEntryPage } from "./adapters/entries.ts";
import { GitError, fileHistory, prefix, showMany } from "./git.ts";
import type { Graph } from "./graph.ts";
import type { DecisionLogSource, GitSource, Manifest, RegisterSource } from "./manifest.ts";
import type { Project } from "./project.ts";

export const DEFAULT_HISTORY_LIMIT = 500;

export interface StatusChange {
  id: string;
  /** ISO date-time: the commit's author date, or when the graph was built for a change not yet committed. */
  at: string;
  /** The status from here on, or null for an entry with none. */
  status: string | null;
  /** `added` the first time the entry is seen, `status` when its status changes after that. */
  change: "added" | "status";
  /** The commit's short hash, or null for a change not yet committed. */
  commit: string | null;
}

/** A page's entries at one version: each ID and its status. */
type Statuses = Map<string, string | null>;

const NO_SCAN = { ids: null, tags: [], phrases: [], exists: () => false };

export class History {
  private readonly project: Project;
  /** Parsed versions, by commit and file. A version never changes, so this is kept for good. */
  private readonly versions = new Map<string, Statuses>();
  /** The project's folder inside its repository, read once. */
  private prefix: string | null = null;

  constructor(project: Project) {
    this.project = project;
  }

  /** Every entry's first appearance and status changes, oldest first. Empty when the manifest does not read git. */
  changes(graph: Graph, manifest: Manifest): { changes: StatusChange[]; problems: string[] } {
    const git = manifest.sources.find((s): s is GitSource => s.adapter === "git");
    if (!git || graph.commits.length === 0) return { changes: [], problems: [] };
    const limit = git.historyLimit ?? DEFAULT_HISTORY_LIMIT;
    const changes: StatusChange[] = [];
    const problems: string[] = [];
    const shortOf = new Map(graph.commits.map((c) => [c.hash, c.short]));
    for (const source of manifest.sources) {
      if (source.adapter !== "register" && source.adapter !== "decision-log") continue;
      for (const file of this.project.glob(source.paths)) {
        try {
          changes.push(...this.fileChanges(graph, source, file, limit, shortOf));
        } catch (err) {
          if (!(err instanceof GitError)) throw err;
          problems.push(`the history of ${file} could not be read: ${err.message}`);
        }
      }
    }
    changes.sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id));
    return { changes, problems };
  }

  private fileChanges(graph: Graph, source: RegisterSource | DecisionLogSource, file: string, limit: number, shortOf: Map<string, string>): StatusChange[] {
    const revisions = fileHistory(this.project.root, file, limit);
    const rules = rulesFor(source);
    const missing = revisions.filter((r) => !this.versions.has(`${r.hash}:${file}`));
    if (missing.length && this.prefix === null) this.prefix = prefix(this.project.root);
    const texts = showMany(this.project.root, missing.map((r) => ({ hash: r.hash, file })), this.prefix ?? "");
    missing.forEach((r, i) => {
      const statuses: Statuses = new Map();
      const text = texts[i];
      if (text != null) {
        for (const e of readEntryPage(file, text.split(/\r?\n/), rules, NO_SCAN).entries) {
          if (e.kind !== "file") statuses.set(e.id, e.status ?? null);
        }
      }
      this.versions.set(`${r.hash}:${file}`, statuses);
    });

    const changes: StatusChange[] = [];
    let before: Statuses = new Map();
    const step = (now: Statuses, at: string, commit: string | null) => {
      for (const [id, status] of now) {
        if (!before.has(id)) changes.push({ id, at, status, change: "added", commit });
        else if (before.get(id) !== status) changes.push({ id, at, status, change: "status", commit });
      }
      // An entry that leaves the page and comes back is seen again, not added again.
      before = new Map([...before, ...now]);
    };
    for (const r of revisions) step(this.versions.get(`${r.hash}:${file}`)!, r.at, shortOf.get(r.hash) ?? r.hash.slice(0, 7));

    // What the page says now and no commit has said yet.
    const current: Statuses = new Map();
    for (const e of graph.entries.values()) {
      if (e.origin.file === file && e.kind !== "file" && e.kind !== "section") current.set(e.id, e.status ?? null);
    }
    step(current, graph.builtAt, null);
    return changes;
  }
}
