// Reads links out of one line of text. Every text adapter shares it, so a
// tag means the same thing in a decision log as on any other page.
//
// Order matters: wikilinks, tags and phrases are read first and their spans
// blanked out, so the ID inside `(take from I-03)` becomes one `take` link and
// not a `take` and a `mentions`. A tag may wrap onto the next line, so one
// that reaches the end of its line unclosed still counts.

import { posix } from "node:path";
import type { PhraseRule, TagRule } from "./manifest.ts";
import type { RawLink } from "./model.ts";

export interface ScanContext {
  /** The entry the links come from. */
  from: string;
  /** Project-relative path of the file being read. */
  file: string;
  /** One alternation of every ID pattern the project defines. */
  ids: RegExp | null;
  tags: TagRule[];
  phrases: PhraseRule[];
  /** Whether a project-relative path exists, to tell a path from a word. */
  exists: (path: string) => boolean;
}

export const QUOTE_MAX = 160;

/** Joins the project's ID patterns into one pattern that matches a whole ID. */
export function idPattern(patterns: string[]): string | null {
  if (patterns.length === 0) return null;
  return `(?<![\\w-])(?:${patterns.map((p) => `(?:${p})`).join("|")})(?![\\w-])`;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function blank(text: string, start: number, end: number): string {
  return text.slice(0, start) + " ".repeat(end - start) + text.slice(end);
}

/** A short quote of the line around a match, for a link's evidence. */
export function quote(line: string, at = 0): string {
  const text = line.trim();
  if (text.length <= QUOTE_MAX) return text;
  const offset = line.indexOf(text);
  const centre = Math.max(0, at - offset);
  const start = Math.max(0, Math.min(centre - QUOTE_MAX / 2, text.length - QUOTE_MAX));
  const cut = text.slice(start, start + QUOTE_MAX);
  return `${start > 0 ? "…" : ""}${cut}${start + QUOTE_MAX < text.length ? "…" : ""}`;
}

/** Resolves a link written in `file` to a project-relative path, or null if it leaves the project. */
export function resolvePath(file: string, target: string): string | null {
  const [path = "", anchor] = target.split("#", 2);
  let resolved: string;
  if (path === "") resolved = file;
  else if (path.startsWith("/")) resolved = posix.normalize(path.slice(1));
  else resolved = posix.normalize(posix.join(posix.dirname(file), path));
  if (resolved.startsWith("..") || posix.isAbsolute(resolved)) return null;
  return anchor ? `${resolved}#${anchor}` : resolved;
}

const WIKI = /\[\[([^\]|]+)(?:\|[^\]]*)?\]\]/g;
const MD_LINK = /(!?)\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
const PATH = /(?<![\w./-])((?:\.{1,2}\/)?[\w.-]+(?:\/[\w.-]+)*\.[A-Za-z0-9]{1,8})(?![\w/-])/g;

export function scanLine(line: string, lineNo: number, ctx: ScanContext): RawLink[] {
  const links: RawLink[] = [];
  const add = (from: string, to: RawLink["to"], relation: string, at: number) => {
    links.push({ from, to, relation, evidence: { file: ctx.file, line: lineNo, quote: quote(line, at) } });
  };
  let text = line;

  for (const m of line.matchAll(WIKI)) {
    add(ctx.from, { type: "wiki", value: m[1]!.trim() }, "mentions", m.index);
    text = blank(text, m.index, m.index + m[0].length);
  }

  if (ctx.ids) {
    const id = ctx.ids.source;
    for (const tag of ctx.tags) {
      const re = new RegExp(`\\(\\s*(?i:${escapeRegExp(tag.word)})(?:\\s+from)?\\s+(${id})[^)]*(?:\\)|$)`, "g");
      for (const m of text.matchAll(re)) {
        add(ctx.from, { type: "id", value: m[1]! }, tag.relation ?? tag.word, m.index);
        text = blank(text, m.index, m.index + m[0].length);
      }
    }
    for (const phrase of ctx.phrases) {
      const words = phrase.phrase.trim().split(/\s+/).map(escapeRegExp).join("\\s+");
      const re = new RegExp(`(?<![\\w-])(?i:${words})\\s+(${id})`, "g");
      for (const m of text.matchAll(re)) {
        const target = m[1]!;
        if (phrase.reverse) add(target, { type: "id", value: ctx.from }, phrase.relation, m.index);
        else add(ctx.from, { type: "id", value: target }, phrase.relation, m.index);
        text = blank(text, m.index, m.index + m[0].length);
      }
    }
  }

  for (const m of text.matchAll(MD_LINK)) {
    const target = m[2]!;
    const isImage = m[1] === "!";
    text = blank(text, m.index, m.index + m[0].length);
    if (isImage || /^[a-z][a-z0-9+.-]*:/i.test(target)) continue;
    const resolved = resolvePath(ctx.file, decodeURI(target));
    if (resolved) add(ctx.from, { type: "path", value: resolved }, "mentions", m.index);
  }

  if (ctx.ids) {
    for (const m of text.matchAll(new RegExp(ctx.ids.source, "g"))) {
      add(ctx.from, { type: "id", value: m[0] }, "mentions", m.index);
      text = blank(text, m.index, m.index + m[0].length);
    }
  }

  for (const m of text.matchAll(PATH)) {
    const raw = m[1]!;
    if (!raw.includes("/") && !raw.startsWith(".")) continue;
    const candidates = [posix.normalize(raw), resolvePath(ctx.file, raw)];
    const hit = candidates.find((c): c is string => !!c && !c.startsWith("..") && ctx.exists(c));
    if (hit) add(ctx.from, { type: "path", value: hit }, "mentions", m.index);
  }

  return links.filter((l) => !(l.to.type === "id" && l.to.value === l.from));
}

/** Markdown images on a line, as project-relative paths. */
export function imagesIn(line: string, file: string): { path: string; alt: string }[] {
  const out: { path: string; alt: string }[] = [];
  for (const m of line.matchAll(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
    const target = m[2]!;
    if (/^[a-z][a-z0-9+.-]*:/i.test(target)) continue;
    const path = resolvePath(file, decodeURI(target));
    if (path) out.push({ path: path.split("#")[0]!, alt: m[1] ?? "" });
  }
  return out;
}

/** Yields each line with its 1-based number, skipping fenced code blocks. */
export function* proseLines(lines: string[]): Generator<[string, number, boolean]> {
  let fence: string | null = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const open = /^\s*(```+|~~~+)/.exec(line);
    if (fence) {
      if (open && open[1]!.startsWith(fence)) fence = null;
      yield [line, i + 1, true];
      continue;
    }
    if (open) {
      fence = open[1]!;
      yield [line, i + 1, true];
      continue;
    }
    yield [line, i + 1, false];
  }
}

export interface Heading {
  level: number;
  text: string;
}

export function heading(line: string): Heading | null {
  const m = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
  return m ? { level: m[1]!.length, text: m[2]! } : null;
}

export { slug } from "./slug.ts";
