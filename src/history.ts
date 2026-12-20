// When each register and decision-log entry first appeared in git, and when
// its status changed there: every committed version of the page, parsed the
// way the index parses it now. The commits come from the list the git
// adapter already read, which names the files each touched, and every
// version of every page comes out of one `git cat-file --batch`, since each
// git call costs tens of milliseconds on Windows. Each version parsed is kept,
// so asking again after a new commit parses only that commit's versions.
// What has not been committed is src/seen.ts's business.

import { readEntryPage, rulesFor } from "./adapters/entries.ts";
import { type Commit, GitError, showMany } from "./git.ts";
import type { Graph } from "./graph.ts";
import type { GitSource, Manifest } from "./manifest.ts";
import type { Project } from "./project.ts";

export const DEFAULT_HISTORY_LIMIT = 500;

export interface StatusChange {
  id: string;
  /** ISO date-time: the commit's author date, or when ephir saw a change no commit has. */
  at: string;
  /** The status from here on, or null for an entry with none. */
  status: string | null;
  /** `added` the first time the entry is seen, `status` when its status changes after that. */
  change: "added" | "status";
  /** The commit's short hash, or null for a change ephir saw that no commit has. */
  commit: string | null;
}

/** A page's entries at one version: each ID and its status. */
export type Statuses = Map<string, string | null>;

const NO_SCAN = { ids: null, tags: [], phrases: [], exists: () => false };

export class History {
  private readonly project: Project;
  /** Parsed versions, by commit and file. A version never changes, so this is kept for good. */
  private readonly versions = new Map<string, Statuses>();

  constructor(project: Project) {
    this.project = project;
  }

  /**
   * Every entry's first appearance and status changes in git, oldest first,
   * and each page's statuses at its latest commit. Empty when the manifest
   * does not read git or the project has no commits.
   */
  changes(graph: Graph, manifest: Manifest): { changes: StatusChange[]; committed: Map<string, Statuses>; problems: string[] } {
    const out = { changes: [] as StatusChange[], committed: new Map<string, Statuses>(), problems: [] as string[] };
    const git = manifest.sources.find((s): s is GitSource => s.adapter === "git");
    const repository = graph.git.repository;
    if (!git || !repository || graph.commits.length === 0) return out;
    const limit = git.historyLimit ?? DEFAULT_HISTORY_LIMIT;

    // Each page and the commits that touched it, oldest first.
    const pages: { file: string; rules: ReturnType<typeof rulesFor>; commits: Commit[] }[] = [];
    for (const source of manifest.sources) {
      if (source.adapter !== "register" && source.adapter !== "decision-log") continue;
      for (const file of this.project.glob(source.paths)) {
        const commits = graph.commits.filter((c) => c.files.includes(file)).slice(0, limit).reverse();
        pages.push({ file, rules: rulesFor(source), commits });
      }
    }

    const missing = pages.flatMap((p) => p.commits.filter((c) => !this.versions.has(`${c.hash}:${p.file}`)).map((c) => ({ hash: c.hash, file: p.file, rules: p.rules })));
    try {
      const texts = showMany(this.project.root, missing, repository.prefix);
      missing.forEach((m, i) => {
        const statuses: Statuses = new Map();
        const text = texts[i];
        if (text != null) {
          for (const e of readEntryPage(m.file, text.split(/\r?\n/), m.rules, NO_SCAN).entries) {
            if (e.kind !== "file") statuses.set(e.id, e.status ?? null);
          }
        }
        this.versions.set(`${m.hash}:${m.file}`, statuses);
      });
    } catch (err) {
      if (!(err instanceof GitError)) throw err;
      out.problems.push(`the history of the pages could not be read: ${err.message}`);
      return out;
    }

    for (const page of pages) {
      let before: Statuses = new Map();
      for (const c of page.commits) {
        const now = this.versions.get(`${c.hash}:${page.file}`)!;
        for (const [id, status] of now) {
          if (!before.has(id)) out.changes.push({ id, at: c.at, status, change: "added", commit: c.short });
          else if (before.get(id) !== status) out.changes.push({ id, at: c.at, status, change: "status", commit: c.short });
        }
        // An entry that leaves the page and comes back is seen again, not added again.
        before = new Map([...before, ...now]);
      }
      if (page.commits.length) out.committed.set(page.file, before);
    }
    out.changes.sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id));
    return out;
  }
}
