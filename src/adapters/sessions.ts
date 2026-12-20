// Session logs: one session entry per file, with its date and the commits it
// lists (docs/design.md, "Where entries and links come from"). The ID comes
// from the file's name, `2026-11-02_session_9.md` making `session 9` and
// `2026-11-02_session_9_audio.md` making `session 9 audio`; a file named
// otherwise takes its number from a first heading such as `# Session 9: ...`.
// Its date is the one the name starts with, or a `Date:` line. Its commits
// are the hashes that open the lines under a heading that says "Commits".
// The text is scanned for IDs and paths, each a mention: a log tells what
// happened, so its "supersedes D-002" reports a ruling rather than making one.

import type { SessionLogSource } from "../manifest.ts";
import { type AdapterResult, type Entry, type Evidence, type RawLink } from "../model.ts";
import type { Project } from "../project.ts";
import { type ScanContext, heading, proseLines, quote, scanLine } from "../scan.ts";

type Scan = Omit<ScanContext, "from" | "file">;

/** A commit a session log names, before the index finds it among the commits git read. */
export interface CommitRef {
  session: string;
  hash: string;
  evidence: Evidence;
}

export interface SessionResult extends AdapterResult {
  commits: CommitRef[];
  /** Each log's path, and the session read from it, so a link to the file lands on the session. */
  claims: Map<string, string>;
}

export function readSessions(project: Project, source: SessionLogSource, scan: Scan): SessionResult {
  const result: SessionResult = { entries: [], links: [], files: [], commits: [], claims: new Map() };
  for (const file of project.glob(source.paths)) {
    if (!file.toLowerCase().endsWith(".md")) continue;
    const log = readSessionLog(file, project.lines(file), scan);
    if (!log) continue;
    result.entries.push(log.entry);
    result.links.push(...log.links);
    result.commits.push(...log.commits);
    result.claims.set(file, log.entry.id);
    result.files.push(file);
  }
  return result;
}

const NAME = /(?:^|[_\-. ])session[_\- ]?(\d+)(?:[_\-]([\w-]+))?$/i;
const TITLE = /^session\s+(\d+)\b/i;
const DATE = /\b(\d{4}-\d{2}-\d{2})\b/;
const DATE_LINE = /^\s*(?:[-*]\s*)?(?:\*\*)?date(?:\*\*)?\s*:\s*(?:\*\*)?\s*(\d{4}-\d{2}-\d{2})/i;
const HASH = /^\s*(?:[-*]\s+)?`?([0-9a-f]{7,40})`?(?![0-9a-z])/i;

/** The session's ID from its file name or its first heading, or null for a file that is not a session log. */
export function sessionId(file: string, title: string | null): string | null {
  const stem = file.slice(file.lastIndexOf("/") + 1).replace(/\.md$/i, "");
  const m = NAME.exec(stem);
  if (m) return m[2] ? `session ${Number(m[1])} ${m[2].replace(/[_-]+/g, " ")}` : `session ${Number(m[1])}`;
  const t = title ? TITLE.exec(title) : null;
  return t ? `session ${Number(t[1])}` : null;
}

export function readSessionLog(file: string, lines: string[], scan: Scan): { entry: Entry; links: RawLink[]; commits: CommitRef[] } | null {
  let title: string | null = null;
  let titleLine = 0;
  for (const [line, n, inCode] of proseLines(lines)) {
    const h = inCode ? null : heading(line);
    if (h?.level === 1) {
      title = h.text;
      titleLine = n;
      break;
    }
  }
  const id = sessionId(file, title);
  if (!id) return null;

  const entry: Entry = { id, kind: "session", title: title ?? id, origin: { file, lines: [1, lines.length] }, text: "", media: [] };
  const stem = file.slice(file.lastIndexOf("/") + 1);
  const named = DATE.exec(stem)?.[1];
  if (named) entry.date = named;

  const links: RawLink[] = [];
  const commits: CommitRef[] = [];
  const body: string[] = [];
  let inCommits = false;
  for (const [line, n, inCode] of proseLines(lines)) {
    if (n === titleLine) continue;
    body.push(line);
    const h = inCode ? null : heading(line);
    if (h) inCommits = /\bcommits?\b/i.test(h.text);
    if (!entry.date) {
      const d = DATE_LINE.exec(line);
      if (d) entry.date = d[1]!;
    }
    // A Commits section may be a fenced block of `git log --oneline`, so code counts there.
    const hash = inCommits && !h ? HASH.exec(line) : null;
    if (hash) {
      commits.push({ session: id, hash: hash[1]!.toLowerCase(), evidence: { file, line: n, quote: quote(line) } });
      continue;
    }
    if (inCode) continue;
    links.push(...scanLine(line, n, { ...scan, tags: [], phrases: [], from: id, file }));
  }
  entry.text = body.join("\n").trim();
  return { entry, links, commits };
}
