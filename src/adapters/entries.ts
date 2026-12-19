// Registers and decision logs: pages where each entry carries an ID of a
// shape the manifest names. An entry is a heading that starts with an ID, a
// table row with an ID cell, or (in a decision log) a paragraph that opens
// with the ID in bold, as in `**D-004 (proposed).** ...`.

import type { DecisionLogSource, RegisterSource } from "../manifest.ts";
import { DEFAULT_STATUSES } from "../manifest.ts";
import { type AdapterResult, type Entry, type RawLink, mediaType } from "../model.ts";
import type { Project } from "../project.ts";
import { type ScanContext, heading, imagesIn, proseLines, quote, scanLine } from "../scan.ts";

type Scan = Omit<ScanContext, "from" | "file">;

export interface EntryRules {
  kind: string;
  id: RegExp;
  /** Status words to look for in an entry's heading or bold lead. Empty for a register. */
  statuses: string[];
  /** Whether a paragraph opening with a bold ID starts an entry. */
  boldLead: boolean;
}

export function rulesFor(source: RegisterSource | DecisionLogSource): EntryRules {
  const id = new RegExp(`^(?:${source.id})`);
  if (source.adapter === "register") return { kind: source.kind, id, statuses: [], boldLead: false };
  return { kind: source.kind ?? "ruling", id, statuses: source.statuses ?? DEFAULT_STATUSES, boldLead: true };
}

export function readEntries(project: Project, source: RegisterSource | DecisionLogSource, scan: Scan): AdapterResult {
  const result: AdapterResult = { entries: [], links: [], files: [] };
  const rules = rulesFor(source);
  for (const file of project.glob(source.paths)) {
    const page = readEntryPage(file, project.lines(file), rules, scan);
    result.entries.push(...page.entries);
    result.links.push(...page.links);
    result.files.push(file);
  }
  return result;
}

const DATE = /\b(\d{4}-\d{2}-\d{2})\b/;
const STATUS_LINE = /^\s*(?:[-*]\s*)?(?:\*\*)?status(?:\*\*)?\s*:\s*(?:\*\*)?\s*([\w -]+)/i;

interface Open {
  entry: Entry;
  /** Heading level, or 7 for a bold-lead entry so any heading closes it. */
  level: number;
  body: string[];
  bodyStart: number;
}

/** Splits an entry's lead text into its title, status and date. */
export function parseLead(lead: string, id: string, statuses: string[]) {
  let rest = lead.slice(lead.indexOf(id) + id.length);
  let status: string | undefined;
  for (const word of statuses) {
    const re = new RegExp(`(?<![\\w-])${word}(?![\\w-])`, "i");
    if (re.test(rest)) {
      status = word.toLowerCase();
      break;
    }
  }
  const date = DATE.exec(rest)?.[1];
  // "REJECTED 2026-11-30 by the studio: no cut-gel colour": the words before the colon
  // say who ruled and when, which the status and date already carry.
  const prefix = new RegExp(`^[\\s.:,—–-]*(?:${statuses.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})\\b[^:]{0,60}:\\s*`, "i");
  if (statuses.length && prefix.test(rest)) {
    rest = rest.replace(prefix, "");
    rest = rest.charAt(0).toUpperCase() + rest.slice(1);
  }
  // A parenthesis holding only status words or a date is metadata, not title.
  rest = rest.replace(/\(([^)]*)\)/g, (all, inner: string) => {
    const words = inner.split(/[\s,;]+/).filter(Boolean);
    const meta = words.every((w) => DATE.test(w) || statuses.some((s) => s.toLowerCase() === w.toLowerCase()));
    return meta ? "" : all;
  });
  const title = rest
    .replace(/\*+/g, "")
    .replace(/^[\s.:,—–-]+|[\s.:,—–-]+$/g, "")
    .replace(/\s{2,}/g, " ");
  return { title, status, date };
}

function tableCells(line: string): string[] | null {
  const t = line.trim();
  if (!t.startsWith("|")) return null;
  return t.replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
}

const TITLE_COLUMNS = ["title", "name", "work", "brief", "ruling", "what"];

export function readEntryPage(file: string, lines: string[], rules: EntryRules, scan: Scan) {
  const entries: Entry[] = [];
  const links: RawLink[] = [];
  let open: Open | null = null;
  let header: string[] | null = null;
  // A heading that is only a status word ("## Open") gives the entries under it that status.
  let group: { status: string; level: number } | null = null;
  const page: Entry = { id: file, kind: "file", title: file, origin: { file, lines: [1, lines.length] }, text: "", media: [] };
  const intro: string[] = [];
  let started = false;

  const close = () => {
    if (!open) return;
    const body = open.body;
    while (body.length && body[body.length - 1]!.trim() === "") body.pop();
    open.entry.text = body.join("\n").trim();
    const first = open.entry.origin.lines![0];
    open.entry.origin.lines = [first, body.length ? open.bodyStart + body.length - 1 : first];
    entries.push(open.entry);
    open = null;
  };

  const start = (id: string, lead: string, n: number, level: number, line: string) => {
    close();
    started = true;
    const { title, status, date } = parseLead(lead, id, rules.statuses);
    const entry: Entry = { id, kind: rules.kind, title: title || id, origin: { file, lines: [n, n] }, text: "", media: [] };
    const groupStatus = group && level > group.level ? group.status : undefined;
    if (status ?? groupStatus) entry.status = (status ?? groupStatus)!;
    if (date) entry.date = date;
    links.push({ from: id, to: { type: "path", value: file }, relation: "in", evidence: { file, line: n, quote: quote(line) } });
    links.push(...scanLine(lead, n, { ...scan, from: id, file }));
    open = { entry, level, body: [], bodyStart: n + 1 };
  };

  for (const [line, n, inCode] of proseLines(lines)) {
    const current = open as Open | null;
    if (!inCode) {
      const h = heading(line);
      if (h && h.level === 1 && page.title === file && !started) {
        page.title = h.text;
        continue;
      }
      if (h) {
        const m = rules.id.exec(h.text.replace(/^\*\*/, ""));
        if (m) {
          start(m[0], h.text, n, h.level, line);
          continue;
        }
        if (current && h.level <= current.level) close();
        if (group && h.level <= group.level) group = null;
        const word = h.text.replace(/[*_]/g, "").trim().toLowerCase();
        const status = rules.statuses.find((st) => st.toLowerCase() === word);
        if (status) group = { status: status.toLowerCase(), level: h.level };
        header = null;
        continue;
      }

      const cells = tableCells(line);
      if (cells) {
        const idCell = cells.findIndex((c) => {
          const bare = c.replace(/\*\*/g, "");
          return rules.id.exec(bare)?.[0].length === bare.length;
        });
        if (idCell >= 0) {
          close();
          started = true;
          readRow(cells, idCell, header, file, n, rules, scan, entries, links);
          continue;
        }
        // The first row of a table is its header. Any other row without an
        // ID is part of the open entry's body, like a paragraph.
        if (!header) header = cells.map((c) => c.toLowerCase().replace(/\*\*/g, ""));
      } else {
        header = null;
        // The lead ends at the first `**` not followed by another star, so an
        // italic inside it (`**D-006. ... the *cover*.**`) does not cut it short.
        const bold = rules.boldLead ? /^\*\*(.+?)\*\*(?!\*)/.exec(line.trim()) : null;
        const m = bold ? rules.id.exec(bold[1]!) : null;
        if (bold && m) {
          start(m[0], bold[1]!, n, 7, line);
          const after = line.trim().slice(bold[0].length).trim();
          // `**D-005 (proposed).** Night plates get...`: with nothing but the
          // ID and status in bold, the title is the first sentence after it.
          if (open!.entry.title === m[0] && after) open!.entry.title = firstSentence(after);
          open!.bodyStart = n;
          if (after) {
            open!.body.push(after);
            links.push(...scanLine(after, n, { ...scan, from: m[0], file }));
          }
          continue;
        }
      }
    }
    if (!current) {
      if (!started) intro.push(line);
      continue;
    }
    current.body.push(line);
    if (inCode) continue;
    links.push(...scanLine(line, n, { ...scan, from: current.entry.id, file }));
    const status = STATUS_LINE.exec(line);
    if (status && !current.entry.status) current.entry.status = status[1]!.trim().toLowerCase();
    for (const image of imagesIn(line, file)) {
      current.entry.media.push({ path: image.path, type: mediaType(image.path), alt: image.alt });
      links.push({ from: current.entry.id, to: { type: "path", value: image.path }, relation: "shows", evidence: { file, line: n, quote: quote(line) } });
    }
  }
  close();
  page.text = intro.join("\n").trim();
  entries.push(page);
  return { entries, links };
}

function firstSentence(text: string): string {
  const m = /^(.+?[.!?])(?:\s|$)/.exec(text);
  return (m ? m[1]! : text).replace(/[.!?]$/, "");
}

function readRow(
  cells: string[],
  idCell: number,
  header: string[] | null,
  file: string,
  n: number,
  rules: EntryRules,
  scan: Scan,
  entries: Entry[],
  links: RawLink[],
) {
  const id = cells[idCell]!.replace(/\*\*/g, "");
  const named = (names: string[]) => {
    if (!header) return -1;
    return header.findIndex((h, i) => i !== idCell && names.includes(h));
  };
  let titleCell = named(TITLE_COLUMNS);
  if (titleCell < 0) titleCell = cells.findIndex((_, i) => i !== idCell);
  const statusCell = named(["status", "state"]);
  const dateCell = named(["date", "year", "when"]);

  const entry: Entry = {
    id,
    kind: rules.kind,
    title: titleCell >= 0 ? cells[titleCell]!.replace(/\*\*/g, "") : id,
    origin: { file, lines: [n, n] },
    text: "",
    media: [],
  };
  if (statusCell >= 0 && cells[statusCell]) entry.status = cells[statusCell]!.toLowerCase();
  if (dateCell >= 0 && cells[dateCell]) entry.date = cells[dateCell];
  const rest = cells
    .map((c, i) => ({ c, i }))
    .filter(({ c, i }) => ![idCell, titleCell, statusCell, dateCell].includes(i) && c !== "")
    .map(({ c, i }) => (header?.[i] ? `- ${header[i]}: ${c}` : `- ${c}`));
  entry.text = rest.join("\n");
  entries.push(entry);
  const others = cells.filter((_, i) => i !== idCell).join(" | ");
  // A row reads better as its cells than as Markdown pipes.
  const row = quote(cells.filter(Boolean).join(" · "));
  links.push({ from: id, to: { type: "path", value: file }, relation: "in", evidence: { file, line: n, quote: row } });
  links.push(...scanLine(others, n, { ...scan, from: id, file }).map((l) => ({ ...l, evidence: { ...l.evidence, quote: row } })));
}
