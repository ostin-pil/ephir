// The index: runs a project's adapters, resolves every reference to an entry,
// and answers what the entry page asks. It reads the project and keeps the
// graph in memory; it writes nothing. Links the owner added by hand are laid
// over the graph read from the project (withHandLinks).

import { posix } from "node:path";
import type { HandLinkRecord } from "./annotations.ts";
import { readEntries } from "./adapters/entries.ts";
import { commitFinder, readGit } from "./adapters/git.ts";
import { readLedger } from "./adapters/ledger.ts";
import { readMarkdown } from "./adapters/markdown.ts";
import { type CommitRef, readSessions } from "./adapters/sessions.ts";
import type { Commit, Repository } from "./git.ts";
import type { Manifest } from "./manifest.ts";
import { type Entry, type Evidence, type Link, type RawLink, type Ref, mediaType } from "./model.ts";
import type { Project } from "./project.ts";
import { idPattern, slug } from "./scan.ts";

export const MAX_EVIDENCE = 12;

export interface Graph {
  name: string;
  entries: Map<string, Entry>;
  links: Link[];
  outgoing: Map<string, Link[]>;
  incoming: Map<string, Link[]>;
  /** Things worth telling the owner: duplicate IDs, bad ledger lines. */
  problems: string[];
  builtAt: string;
  idPatterns: string[];
  /** The commits git read, newest first, when the manifest reads git. */
  commits: Commit[];
  /** Whether the manifest reads git, and the repository it found: null when the project is in none. */
  git: { reads: boolean; repository: Repository | null };
}

export function buildGraph(project: Project, manifest: Manifest): Graph {
  const idPatterns = manifest.sources.flatMap((s) => ("id" in s && s.id ? [s.id] : []));
  const ids = idPattern(idPatterns);
  const scan = {
    ids: ids ? new RegExp(ids) : null,
    tags: manifest.tags,
    phrases: manifest.phrases,
    exists: (p: string) => project.exists(p),
  };

  const entries = new Map<string, Entry>();
  const raw: RawLink[] = [];
  const problems: string[] = [];
  const claims = new Map<string, string>();
  const claimed = new Set<string>();
  const commitRefs: CommitRef[] = [];
  let commits: Commit[] = [];
  const git: Graph["git"] = { reads: false, repository: null };

  const add = (list: Entry[]) => {
    for (const entry of list) {
      const prior = entries.get(entry.id);
      if (prior) {
        problems.push(`${entry.id} is defined twice: ${where(prior)} and ${where(entry)}; the first is kept`);
        continue;
      }
      entries.set(entry.id, entry);
    }
  };

  // Everything but Markdown first, so the Markdown adapter can leave alone the
  // pages another adapter already read.
  for (const source of manifest.sources) {
    if (source.adapter === "markdown") continue;
    if (source.adapter === "git") {
      const r = readGit(project, source);
      add(r.entries);
      problems.push(...r.problems);
      commits = r.commits;
      git.reads = true;
      git.repository = r.repository;
    } else if (source.adapter === "session-log") {
      const r = readSessions(project, source, scan);
      add(r.entries);
      raw.push(...r.links);
      commitRefs.push(...r.commits);
      for (const [path, id] of r.claims) claims.set(path, id);
      r.files.forEach((f) => claimed.add(f));
    } else if (source.adapter === "klin-ledger") {
      const r = readLedger(project, source, scan);
      add(r.entries);
      raw.push(...r.links);
      problems.push(...r.problems);
      for (const [path, id] of r.claims) claims.set(path, id);
      r.files.forEach((f) => claimed.add(f));
    } else {
      const r = readEntries(project, source, scan);
      add(r.entries);
      raw.push(...r.links);
      r.files.forEach((f) => claimed.add(f));
    }
  }
  for (const source of manifest.sources) {
    if (source.adapter !== "markdown") continue;
    const r = readMarkdown(project, source, scan, claimed);
    add(r.entries);
    raw.push(...r.links);
    r.files.forEach((f) => claimed.add(f));
  }

  // A session's commits are `in` it, found among the commits git read; a hash
  // git did not read (a rebased commit, a history cut short) stays in the text.
  const findCommit = commitFinder(commits);
  for (const ref of commitRefs) {
    const c = findCommit(ref.hash);
    if (c && entries.has(c.short)) raw.push({ from: c.short, to: { type: "id", value: ref.session }, relation: "in", evidence: ref.evidence });
  }

  const resolve = makeResolver(project, entries, claims);
  // A commit touches the entries its files already are. It makes none of its own.
  for (const c of commits) {
    if (!entries.has(c.short)) continue;
    for (const file of c.files) {
      const to = claims.get(file) ?? (entries.has(file) ? file : null);
      if (to) raw.push({ from: c.short, to: { type: "id", value: to }, relation: "touches", evidence: { file, quote: c.subject } });
    }
  }
  const merged = new Map<string, Link>();
  for (const link of raw) {
    const to = resolve(link.to);
    const target = to ?? refText(link.to);
    if (target === link.from) continue;
    const key = `${link.from}\u0000${link.relation}\u0000${target}`;
    const prior = merged.get(key);
    if (prior) {
      if (prior.evidence.length < MAX_EVIDENCE && !prior.evidence.some((e) => sameEvidence(e, link.evidence))) {
        prior.evidence.push(link.evidence);
      }
      continue;
    }
    merged.set(key, { from: link.from, to: target, relation: link.relation, evidence: [link.evidence], origin: "source", resolved: to !== null });
  }

  const links = [...merged.values()];
  const outgoing = new Map<string, Link[]>();
  const incoming = new Map<string, Link[]>();
  for (const link of links) {
    push(outgoing, link.from, link);
    if (link.resolved) push(incoming, link.to, link);
  }
  return { name: manifest.name, entries, links, outgoing, incoming, problems, builtAt: new Date().toISOString(), idPatterns, commits, git };
}

/**
 * The graph with the owner's hand links added, as links stored by the app. A
 * hand link whose source entry has gone is left out; one whose target has
 * gone stays, unresolved, as a source link would. The graph given is not
 * changed, so it can be laid over again when the hand links change.
 */
export function withHandLinks(graph: Graph, records: HandLinkRecord[]): Graph {
  if (records.length === 0) return graph;
  const hand: Link[] = [];
  for (const r of records) {
    if (!graph.entries.has(r.from)) continue;
    hand.push({ from: r.from, to: r.to, relation: r.relation, evidence: [], origin: "store", resolved: graph.entries.has(r.to), reason: r.reason, at: r.at });
  }
  const outgoing = new Map(graph.outgoing);
  const incoming = new Map(graph.incoming);
  for (const link of hand) {
    outgoing.set(link.from, [...(outgoing.get(link.from) ?? []), link]);
    if (link.resolved) incoming.set(link.to, [...(incoming.get(link.to) ?? []), link]);
  }
  return { ...graph, links: [...graph.links, ...hand], outgoing, incoming };
}

function where(entry: Entry): string {
  const lines = entry.origin.lines ? `:${entry.origin.lines[0]}` : "";
  return `${entry.origin.file}${lines}`;
}

function push<K, V>(map: Map<K, V[]>, key: K, value: V) {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

function sameEvidence(a: Evidence, b: Evidence): boolean {
  return a.file === b.file && a.line === b.line;
}

function refText(ref: Ref): string {
  return ref.value;
}

/**
 * Turns a reference into an entry ID, or null. A path that exists but has no
 * entry yet gets a file entry, so anything a link names by path can be opened.
 */
function makeResolver(project: Project, entries: Map<string, Entry>, claims: Map<string, string>) {
  const byStem = new Map<string, string>();
  for (const entry of entries.values()) {
    if (entry.kind !== "file") continue;
    byStem.set(posix.basename(entry.id).replace(/\.md$/i, "").toLowerCase(), entry.id);
  }

  const fileEntry = (path: string): string | null => {
    const owner = claims.get(path);
    if (owner) return owner;
    if (entries.has(path)) return path;
    if (!project.exists(path)) return null;
    const type = mediaType(path);
    entries.set(path, {
      id: path,
      kind: "file",
      title: path,
      origin: { file: path },
      text: "",
      media: type === "other" ? [] : [{ path, type }],
    });
    return path;
  };

  const byPath = (value: string): string | null => {
    const [path = "", anchor] = value.split("#", 2);
    if (anchor) {
      const section = `${path}#${slug(decodeURIComponent(anchor))}`;
      if (entries.has(section)) return section;
      if (entries.has(`${path}#${anchor}`)) return `${path}#${anchor}`;
    }
    return fileEntry(path);
  };

  return (ref: Ref): string | null => {
    if (ref.type === "id") return entries.has(ref.value) ? ref.value : null;
    if (ref.type === "path") return byPath(ref.value);
    // A wikilink names an ID, a path, or a page by its name, with an optional #heading.
    const value = ref.value;
    if (entries.has(value)) return value;
    const [page = "", anchor] = value.split("#", 2);
    const candidates = [page, `${page}.md`];
    const stem = byStem.get(page.toLowerCase());
    if (stem) candidates.push(stem);
    for (const c of candidates) {
      const hit = byPath(anchor ? `${c}#${anchor}` : c);
      if (hit) return hit;
    }
    return null;
  };
}

// What the entry page shows.

export interface Summary {
  id: string;
  kind: string;
  title: string;
  status?: string;
  date?: string;
  thumb?: string;
  /** The first model, for an entry with a model and no picture. */
  model?: string;
}

export interface LinkView {
  relation: string;
  /** "out" for a link this entry makes, "in" for one made to it. */
  direction: "out" | "in";
  other: Summary | { id: string; missing: true };
  evidence: Evidence[];
  origin: Link["origin"];
  /** For a link added by hand. */
  reason?: string;
  at?: string;
}

export interface EntryPage {
  entry: Entry;
  links: LinkView[];
  /** The owner's note on this entry, if any. */
  note?: { text: string; at: string };
}

export function summary(entry: Entry): Summary {
  const s: Summary = { id: entry.id, kind: entry.kind, title: entry.title };
  if (entry.status) s.status = entry.status;
  if (entry.date) s.date = entry.date;
  const thumb = entry.media.find((m) => m.type === "image");
  if (thumb) s.thumb = thumb.path;
  const model = entry.media.find((m) => m.type === "model");
  if (model) s.model = model.path;
  return s;
}

export function entryPage(graph: Graph, id: string): EntryPage | null {
  const entry = graph.entries.get(id);
  if (!entry) return null;
  const view = (link: Link, direction: "out" | "in"): LinkView => {
    const otherId = direction === "out" ? link.to : link.from;
    const other = graph.entries.get(otherId);
    return {
      relation: link.relation,
      direction,
      other: other ? summary(other) : { id: otherId, missing: true },
      evidence: link.evidence,
      origin: link.origin,
      ...hand(link),
    };
  };
  return {
    entry,
    links: [
      ...(graph.outgoing.get(id) ?? []).map((l) => view(l, "out")),
      ...(graph.incoming.get(id) ?? []).map((l) => view(l, "in")),
    ],
  };
}

/** The links that name an ID nothing defines, for that ID's "missing" page. */
export function citations(graph: Graph, id: string): LinkView[] {
  return graph.links
    .filter((l) => !l.resolved && l.to === id)
    .map((l) => {
      const from = graph.entries.get(l.from);
      return {
        relation: l.relation,
        direction: "in",
        other: from ? summary(from) : { id: l.from, missing: true },
        evidence: l.evidence,
        origin: l.origin,
        ...hand(l),
      };
    });
}

function hand(link: Link): Pick<LinkView, "reason" | "at"> {
  return link.origin === "store" ? { reason: link.reason ?? "", at: link.at ?? "" } : {};
}

/** Every media path some entry shows: the only project files the server hands out. */
export function mediaPaths(graph: Graph): Set<string> {
  const paths = new Set<string>();
  for (const entry of graph.entries.values()) for (const m of entry.media) paths.add(m.path);
  return paths;
}
