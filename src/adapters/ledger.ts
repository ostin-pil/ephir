// A klin ledger (`ledger.jsonl`): one asset entry per record. Read directly,
// one JSON object a line, with no import of klin. Its paths become media,
// `source.derived_from` a `derived-from` link, and `produced_by` a `made-by`
// link to a maker entry (the model or tool named).

import type { LedgerSource } from "../manifest.ts";
import { type AdapterResult, type Entry, type RawLink, mediaType } from "../model.ts";
import type { Project } from "../project.ts";
import { type ScanContext, quote, scanLine } from "../scan.ts";

type Scan = Omit<ScanContext, "from" | "file">;

export interface LedgerResult extends AdapterResult {
  /** Each media path, and the asset that claims it. */
  claims: Map<string, string>;
  problems: string[];
}

type Rec = Record<string, unknown>;

const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim() !== "" ? v : undefined);
const obj = (v: unknown): Rec => (v && typeof v === "object" && !Array.isArray(v) ? (v as Rec) : {});

export function readLedger(project: Project, source: LedgerSource, scan: Scan): LedgerResult {
  const result: LedgerResult = { entries: [], links: [], files: [], claims: new Map(), problems: [] };
  for (const file of project.glob(source.paths)) {
    const page = readLedgerFile(file, project.lines(file), scan, (p) => project.exists(p));
    result.entries.push(...page.entries);
    result.links.push(...page.links);
    result.problems.push(...page.problems);
    for (const [path, id] of page.claims) result.claims.set(path, id);
    result.files.push(file);
  }
  return result;
}

export function readLedgerFile(file: string, lines: string[], scan: Scan, exists: (path: string) => boolean) {
  const entries: Entry[] = [];
  const links: RawLink[] = [];
  const claims = new Map<string, string>();
  const problems: string[] = [];
  const makers = new Map<string, Entry>();
  const dir = file.includes("/") ? file.slice(0, file.lastIndexOf("/") + 1) : "";

  lines.forEach((line, i) => {
    const n = i + 1;
    if (line.trim() === "") return;
    let record: Rec;
    try {
      record = obj(JSON.parse(line));
    } catch (err) {
      problems.push(`${file}:${n}: not JSON (${(err as Error).message})`);
      return;
    }
    const id = str(record.id);
    if (!id) {
      problems.push(`${file}:${n}: record has no id`);
      return;
    }
    const evidence = (field: string) => ({ file, line: n, quote: `${id}: ${field}` });
    const source = obj(record.source);
    const licence = obj(record.licence);
    const author = obj(record.author);

    const entry: Entry = { id, kind: "asset", title: id, origin: { file, lines: [n, n], record: id }, text: "", media: [] };
    const status = str(record.kind);
    if (status) entry.status = status;
    const date = str(record.reviewed_at) ?? str(source.retrieved);
    if (date) entry.date = date.slice(0, 10);

    for (const raw of Array.isArray(record.paths) ? record.paths : []) {
      const p = str(raw);
      if (!p) continue;
      // klin writes repo-relative paths; a ledger kept in a subfolder may not.
      const path = exists(p) || !exists(dir + p) ? p : dir + p;
      entry.media.push({ path, type: mediaType(path) });
      claims.set(path, id);
    }

    const text: string[] = [];
    const notes = str(record.notes);
    const usedFor = str(record.used_for);
    if (notes) text.push(notes);
    if (usedFor) text.push(`Used for: ${usedFor}`);
    const facts: string[] = [];
    const licenceName = str(licence.id) ?? str(licence.name);
    if (licenceName) facts.push(`- licence: ${licenceName}`);
    const authorName = str(author.name);
    if (authorName) facts.push(`- author: ${authorName}`);
    const url = str(source.url);
    if (url) facts.push(`- source: ${url}`);
    for (const mod of Array.isArray(record.modifications) ? record.modifications : []) {
      if (str(mod)) facts.push(`- modified: ${mod}`);
    }
    if (facts.length) text.push(facts.join("\n"));
    entry.text = text.join("\n\n");

    for (const field of [notes, usedFor]) {
      if (field) links.push(...scanLine(field, n, { ...scan, from: id, file }).map((l) => ({ ...l, evidence: { ...l.evidence, quote: quote(field) } })));
    }

    const derived = str(source.derived_from);
    if (derived) links.push({ from: id, to: { type: "id", value: derived }, relation: "derived-from", evidence: evidence(`derived_from ${derived}`) });

    const produced = obj(record.produced_by);
    const maker = str(produced.model_id) ?? str(produced.tool);
    if (maker) {
      const makerId = `maker:${maker}`;
      if (!makers.has(makerId)) {
        const facts = [str(produced.model_licence) && `- licence: ${produced.model_licence}`, str(produced.version) && `- version: ${produced.version}`];
        makers.set(makerId, {
          id: makerId,
          kind: "maker",
          title: maker,
          origin: { file, lines: [n, n], record: id },
          text: facts.filter(Boolean).join("\n"),
          media: [],
        });
      }
      links.push({ from: id, to: { type: "id", value: makerId }, relation: "made-by", evidence: evidence(`produced_by ${maker}`) });
    }
    entries.push(entry);
  });
  entries.push(...makers.values());
  return { entries, links, claims, problems };
}
