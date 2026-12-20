// Read-only access to a project's git history. Every call runs `git` with
// arguments that only read: `rev-parse`, `log` and `cat-file`. Nothing here
// changes the repository, its index or its working tree.

import { spawnSync } from "node:child_process";

export interface Commit {
  /** The full hash. */
  hash: string;
  /** The short hash git prints, at least seven characters. */
  short: string;
  /** The author date, ISO 8601 with its offset. */
  at: string;
  author: string;
  subject: string;
  /** Project-relative paths the commit touched, with forward slashes. */
  files: string[];
  /** True for a merge, which git lists without files. */
  merge: boolean;
}

export class GitError extends Error {}

const MAX_BUFFER = 256 * 1024 * 1024;

/** Runs a read-only git command in `cwd` and answers its output, or throws. */
function git(cwd: string, args: string[]): string {
  const run = spawnSync("git", ["-c", "core.quotepath=false", ...args], { cwd, encoding: "utf8", maxBuffer: MAX_BUFFER, windowsHide: true });
  if (run.error) throw new GitError(`git could not run: ${run.error.message}`);
  if (run.status !== 0) throw new GitError(run.stderr.trim().split("\n")[0] || `git ${args[0]} failed`);
  return run.stdout;
}

/** Where a project sits in git: its folder inside the repository, and the commit HEAD points at. */
export interface Repository {
  /** The project's folder relative to the top of its repository, with a trailing slash, or "" at the top. */
  prefix: string;
  /** Null in a repository with no commits yet. */
  head: string | null;
}

/**
 * The repository `root` is in, or null when it is in none. One git call
 * answers all of it, since on Windows each call costs tens of milliseconds.
 */
export function repository(root: string): Repository | null {
  const run = spawnSync("git", ["rev-parse", "--is-inside-work-tree", "--show-prefix", "HEAD"], { cwd: root, encoding: "utf8", windowsHide: true });
  if (run.error) throw new GitError(`git could not run: ${run.error.message}`);
  const [inside, prefix = "", head = ""] = run.stdout.split("\n").map((l) => l.trim());
  if (inside !== "true") return null;
  // With no commits, HEAD does not resolve and git answers the word back.
  return { prefix, head: run.status === 0 && /^[0-9a-f]{40,64}$/.test(head) ? head : null };
}

const RS = "\x1e";
const US = "\x1f";

/**
 * The newest `limit` commits reachable from HEAD that touch the project's
 * folder (or `paths` in it), newest first. Paths come back relative to the
 * project, so a project kept in a subfolder of its repository reads the same
 * as one at the top.
 */
export function log(root: string, opts: { limit: number; paths?: string[] }): Commit[] {
  const out = git(root, [
    "log",
    `--max-count=${opts.limit}`,
    "--relative",
    "--name-only",
    "--no-renames",
    `--format=${RS}%H${US}%h${US}%aI${US}%an${US}%P${US}%s`,
    "--",
    ...(opts.paths?.length ? opts.paths : ["."]),
  ]);
  const commits: Commit[] = [];
  for (const block of out.split(RS)) {
    if (!block.trim()) continue;
    const [first = "", ...rest] = block.split("\n");
    const [hash = "", short = "", at = "", author = "", parents = "", subject = ""] = first.split(US);
    commits.push({
      hash,
      short,
      at,
      author,
      subject,
      files: rest.map((l) => l.trim()).filter(Boolean),
      merge: parents.trim().split(/\s+/).length > 1,
    });
  }
  return commits;
}

/**
 * Many project-relative files at many commits, read by one git process. Each
 * answer is the file's text, or null where it did not exist at that commit.
 */
export function showMany(root: string, wanted: { hash: string; file: string }[], prefix: string): (string | null)[] {
  if (wanted.length === 0) return [];
  const input = wanted.map((w) => `${w.hash}:${prefix}${w.file}\n`).join("");
  const run = spawnSync("git", ["cat-file", "--batch"], { cwd: root, input, maxBuffer: MAX_BUFFER, windowsHide: true });
  if (run.error) throw new GitError(`git could not run: ${run.error.message}`);
  if (run.status !== 0) throw new GitError(run.stderr.toString("utf8").trim().split("\n")[0] || "git cat-file failed");
  const out = run.stdout;
  const answers: (string | null)[] = [];
  let at = 0;
  for (let i = 0; i < wanted.length; i++) {
    const eol = out.indexOf(0x0a, at);
    if (eol < 0) throw new GitError("git cat-file answered short");
    const header = out.toString("utf8", at, eol);
    at = eol + 1;
    const m = /^[0-9a-f]+ (\w+) (\d+)$/.exec(header);
    if (!m) {
      answers.push(null); // "<name> missing", or ambiguous
      continue;
    }
    const size = Number(m[2]);
    answers.push(m[1] === "blob" ? out.toString("utf8", at, at + size).replace(/^\uFEFF/, "") : null);
    at += size + 1;
  }
  return answers;
}
