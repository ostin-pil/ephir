// git: one commit entry per commit that touched the project, with its date,
// its author and the files it touched (docs/design.md, "Where entries and
// links come from"). A commit `touches` the entries those files are: a page,
// or the asset whose file it is. It never makes an entry for a file nothing
// else names, so a long history does not fill the board with loose files.

import { type Commit, GitError, type Repository, log, repository } from "../git.ts";
import type { GitSource } from "../manifest.ts";
import type { Entry } from "../model.ts";
import type { Project } from "../project.ts";

export const DEFAULT_COMMIT_LIMIT = 2000;

export interface GitResult {
  entries: Entry[];
  commits: Commit[];
  /** The repository the project is in, or null when it is in none. That is not a problem: the timeline then goes by the pages' own dates and what ephir has seen. */
  repository: Repository | null;
  problems: string[];
}

/**
 * The last log read for each project folder and source, and the HEAD it was
 * read at. A log is fixed by HEAD, so while HEAD stays put a rebuild skips the
 * `log` call and keeps only the `rev-parse` that finds HEAD.
 */
const logs = new Map<string, { head: string; commits: Commit[] }>();

export function readGit(project: Project, source: GitSource): GitResult {
  const result: GitResult = { entries: [], commits: [], repository: null, problems: [] };
  const limit = source.limit ?? DEFAULT_COMMIT_LIMIT;
  const key = JSON.stringify([project.root, limit, source.paths ?? []]);
  try {
    result.repository = repository(project.root);
    const head = result.repository?.head;
    if (!head) {
      logs.delete(key);
      return result;
    }
    const kept = logs.get(key);
    if (kept?.head === head) result.commits = kept.commits;
    else {
      result.commits = log(project.root, { limit, paths: source.paths });
      logs.set(key, { head, commits: result.commits });
    }
  } catch (err) {
    if (!(err instanceof GitError)) throw err;
    result.problems.push(`git could not be read: ${err.message}`);
    return result;
  }
  result.entries = result.commits.map(commitEntry);
  return result;
}

export function commitEntry(c: Commit): Entry {
  const facts = [`- commit: ${c.hash}`, `- author: ${c.author}`, `- date: ${c.at}`];
  if (c.merge) facts.push("- a merge");
  const files = c.files.length ? `\n\nFiles:\n\n${c.files.map((f) => `- \`${f}\``).join("\n")}` : "";
  return {
    id: c.short,
    kind: "commit",
    title: c.subject || c.short,
    origin: { file: "git", record: c.short },
    text: facts.join("\n") + files,
    date: c.at.slice(0, 10),
    media: [],
  };
}

/** Finds a commit by a hash a session log wrote, which may be shorter or longer than git's short hash. */
export function commitFinder(commits: Commit[]): (hash: string) => Commit | null {
  const byPrefix = new Map<string, Commit[]>();
  for (const c of commits) {
    const key = c.hash.slice(0, 7);
    const list = byPrefix.get(key);
    if (list) list.push(c);
    else byPrefix.set(key, [c]);
  }
  return (hash: string) => {
    const h = hash.toLowerCase();
    const found = (byPrefix.get(h.slice(0, 7)) ?? []).filter((c) => c.hash.startsWith(h));
    return found.length === 1 ? found[0]! : null;
  };
}
