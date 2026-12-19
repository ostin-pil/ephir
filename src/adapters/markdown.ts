// Markdown pages: each page is a file entry, and each heading at a section
// level makes a section `in` the section or page above it. Links come from the
// shared scanner, and images become the section's media.

import type { MarkdownSource } from "../manifest.ts";
import { type AdapterResult, type Entry, type RawLink, mediaType } from "../model.ts";
import type { Project } from "../project.ts";
import { type ScanContext, heading, imagesIn, proseLines, quote, scanLine, slug } from "../scan.ts";

export const DEFAULT_LEVELS = [2, 3];

type Scan = Omit<ScanContext, "from" | "file">;

export function readMarkdown(
  project: Project,
  source: MarkdownSource,
  scan: Scan,
  skip: Set<string>,
): AdapterResult {
  const result: AdapterResult = { entries: [], links: [], files: [] };
  for (const file of project.glob(source.paths)) {
    if (skip.has(file) || !file.toLowerCase().endsWith(".md")) continue;
    const page = readPage(file, project.lines(file), source.headingLevels ?? DEFAULT_LEVELS, scan);
    result.entries.push(...page.entries);
    result.links.push(...page.links);
    result.files.push(file);
  }
  return result;
}

interface Open {
  entry: Entry;
  level: number;
  body: string[];
}

export function readPage(file: string, lines: string[], levels: number[], scan: Scan) {
  const entries: Entry[] = [];
  const links: RawLink[] = [];
  const anchors = new Map<string, number>();

  const page: Open = {
    entry: { id: file, kind: "file", title: file, origin: { file, lines: [1, lines.length] }, text: "", media: [] },
    level: 0,
    body: [],
  };
  const stack: Open[] = [page];
  let titled = false;

  const close = (open: Open, lastLine: number) => {
    open.entry.text = open.body.join("\n").trim();
    if (open.entry.origin.lines) open.entry.origin.lines[1] = lastLine;
    entries.push(open.entry);
  };

  for (const [line, n, inCode] of proseLines(lines)) {
    const h = inCode ? null : heading(line);
    if (h && h.level === 1 && !titled) {
      page.entry.title = h.text;
      titled = true;
      continue;
    }
    if (h && levels.includes(h.level)) {
      while (stack.length > 1 && stack[stack.length - 1]!.level >= h.level) close(stack.pop()!, n - 1);
      const parent = stack[stack.length - 1]!;
      let anchor = slug(h.text);
      const seen = anchors.get(anchor) ?? 0;
      anchors.set(anchor, seen + 1);
      if (seen > 0) anchor = `${anchor}-${seen}`;
      const id = `${file}#${anchor}`;
      const section: Open = {
        entry: { id, kind: "section", title: h.text, origin: { file, lines: [n, n] }, text: "", media: [] },
        level: h.level,
        body: [],
      };
      links.push({ from: id, to: { type: "id", value: parent.entry.id }, relation: "in", evidence: { file, line: n, quote: quote(line) } });
      links.push(...scanLine(h.text, n, { ...scan, from: id, file }));
      stack.push(section);
      continue;
    }
    const current = stack[stack.length - 1]!;
    current.body.push(line);
    if (inCode) continue;
    links.push(...scanLine(line, n, { ...scan, from: current.entry.id, file }));
    for (const image of imagesIn(line, file)) {
      current.entry.media.push({ path: image.path, type: mediaType(image.path), alt: image.alt });
      links.push({ from: current.entry.id, to: { type: "path", value: image.path }, relation: "shows", evidence: { file, line: n, quote: quote(line) } });
    }
  }
  while (stack.length > 0) close(stack.pop()!, lines.length);
  return { entries, links };
}
