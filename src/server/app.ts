// The local server: answers the page's questions about the graph and hands out
// the project's media and their thumbnails. It binds to 127.0.0.1 and refuses
// any request whose Host is not this machine, so a web page elsewhere cannot
// read a project through a rebound DNS name. It never writes the project. Its
// write routes keep the owner's placement and the thumbnails the page drew in
// ephir's own store, and each must carry the token /api/project hands the
// page: a page on another origin cannot read that answer, and a custom header
// cannot be sent across origins without a preflight this server never grants.
// Laying out the board also writes to the store: where the layout put things,
// so they stay there as the project grows. The owner's notes and hand links
// are kept there too, and hand links are laid over the graph read from the
// project.

import { createHash, randomBytes } from "node:crypto";
import { type FSWatcher, existsSync, readFileSync, statSync, watch } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { extname, join, relative, isAbsolute } from "node:path";
import { type HandLinkChange, type HandLinkRecord, MAX_NOTE, type NoteRecord, applyHandLink, parseHandLinkChange, setNote } from "../annotations.ts";
import { type CanvasData, canvasData } from "../canvas.ts";
import { type LaidRecord, layoutGraph } from "../layout.ts";
import { type HandChange, type HandRecord, applyChanges, handOf, parseChange } from "../placement.ts";
import { type Graph, buildGraph, citations, entryPage, mediaPaths, summary, withHandLinks } from "../graph.ts";
import { History } from "../history.ts";
import { type SeenRecord, combine, observe, seenSince } from "../seen.ts";
import { type Manifest, loadManifest } from "../manifest.ts";
import { Project } from "../project.ts";
import { Store } from "../store/store.ts";
import { THUMB_SIZES, Thumbnails } from "../thumbs.ts";
import { type TimelineData, timeline } from "../timeline.ts";
import { trace } from "../trace.ts";

export const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".glb": "model/gltf-binary",
  ".gltf": "model/gltf+json",
  ".ico": "image/x-icon",
};

/** Media is project content: served inert, so an SVG cannot run script on this origin. */
const MEDIA_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox";
const PAGE_CSP = "default-src 'self'; img-src 'self' data: blob:; connect-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'";

export interface AppOptions {
  root: string;
  manifestFile?: string;
  /** The built page. Absent in development, where Vite serves it. */
  webDir?: string;
}

/** The largest request bodies the server reads: a model still, and a batch of placement changes. */
const MAX_BODY = 8 * 1024 * 1024;
const MAX_PLACE_BODY = 1024 * 1024;
const MAX_CHANGES = 5000;
const MAX_NOTE_BODY = MAX_NOTE * 4 + 4096;

/** What a placement change moved: the frames it touched, every card in them, and the board's new bounds. */
export interface Placed {
  frames: CanvasData["frames"];
  cards: { id: string; x: number; y: number; hand: boolean }[];
  bounds: CanvasData["bounds"];
}

/** Holds the graph and rebuilds it from the project when asked. */
export class Index {
  readonly project: Project;
  readonly manifestFile: string | undefined;
  readonly store: Store;
  readonly thumbs: Thumbnails;
  /** Handed to the page by /api/project; every write must carry it. */
  readonly token = randomBytes(18).toString("base64url");
  /** The graph read from the project, and the same with the owner's hand links laid over it. */
  private read: Graph;
  graph: Graph;
  media: Set<string>;
  lastError: string | null = null;
  private watcher: FSWatcher | null = null;
  private timer: NodeJS.Timeout | null = null;
  /** Where frames and cards were put by hand, as the store holds it. */
  private hand: HandRecord[];
  private handUnreadable: number;
  /** Where the automatic layout put them the last time, as the store holds it. */
  private laid: LaidRecord[];
  private laidText: string;
  private laidUnreadable: number;
  /** Why the layout could not be kept, when it could not. */
  private laidError: string | null = null;
  /** The owner's notes and hand links, as the store holds them. */
  private notes: NoteRecord[];
  private notesUnreadable: number;
  private handLinks: HandLinkRecord[];
  private handLinksUnreadable: number;
  /** Each register and decision log's versions in git, parsed once. */
  private readonly history: History;
  /** What ephir has seen of the entries, as the store holds it. */
  private seen: SeenRecord[];
  private seenUnreadable: number;
  private seenError: string | null = null;
  private timelineCache: { graph: Graph; seen: SeenRecord[]; json: string } | null = null;
  /** Counts the reads of the project that changed what the page shows; /api/events tells the page of each. */
  version = 0;
  /** Names this run of the server, so a page that outlives it knows its version and token are of another run. */
  readonly run = randomBytes(9).toString("base64url");
  /** What the last read showed, so a rebuild that changed nothing tells the page nothing. */
  private shown: string;
  private listeners = new Set<(version: number) => void>();

  constructor(root: string, manifestFile?: string, store = new Store(root)) {
    this.project = new Project(root);
    this.manifestFile = manifestFile;
    this.store = store;
    this.thumbs = new Thumbnails(this.project, store);
    this.history = new History(this.project);
    ({ records: this.hand, unreadable: this.handUnreadable } = store.readPlacement());
    ({ records: this.laid, unreadable: this.laidUnreadable } = store.readLayout());
    this.laidText = JSON.stringify(this.laid);
    ({ records: this.notes, unreadable: this.notesUnreadable } = store.readNotes());
    ({ records: this.handLinks, unreadable: this.handLinksUnreadable } = store.readHandLinks());
    ({ records: this.seen, unreadable: this.seenUnreadable } = store.readSeen());
    this.read = buildGraph(this.project, this.manifest());
    this.graph = withHandLinks(this.read, this.handLinks);
    this.media = mediaPaths(this.graph);
    this.shown = this.fingerprint();
    this.witness();
  }

  /**
   * What the page shows of a read: the entries and links read from the
   * project, its problems, the version of each media file, and why the last
   * rebuild failed, if it did. Hand links are left out: the page made them.
   */
  private fingerprint(): string {
    const media = [...this.media].sort().map((path) => [path, this.thumbs.key(path)]);
    const body = JSON.stringify([[...this.read.entries.values()], this.read.links, this.read.problems, media, this.lastError]);
    return createHash("sha256").update(body).digest("base64url");
  }

  /** Calls `fn` with the new version each time a rebuild changes what the page shows. */
  onChange(fn: (version: number) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** Notes in the store what this read of the project shows that ephir had not seen: new entries, changed statuses. */
  private witness() {
    const next = observe(this.seen, this.read, new Date().toISOString(), (file) => this.project.modified(file));
    if (!next) return;
    this.seen = next;
    try {
      this.store.writeSeen(next);
      this.seenError = null;
    } catch (err) {
      // Kept in memory until the server stops; the timeline still has it.
      this.seenError = (err as Error).message;
    }
  }

  private manifest(): Manifest {
    return loadManifest(this.project.root, this.manifestFile);
  }

  private canvasCache: { graph: Graph; hand: HandRecord[]; laid: LaidRecord[]; data: CanvasData; json: string } | null = null;

  /**
   * The canvas payload, laid out once per build of the graph and per change of
   * placement. The layout starts from what it laid the last time, and what it
   * lays now is kept in the store whenever that changes, so a new entry never
   * moves the ones already on the board.
   */
  canvas(): CanvasData {
    const cache = this.canvasCache;
    if (cache?.graph !== this.graph || cache.hand !== this.hand || cache.laid !== this.laid) {
      const layout = layoutGraph(this.graph, "shelf", handOf(this.hand), this.laid);
      const text = JSON.stringify(layout.laid);
      if (text !== this.laidText) {
        try {
          this.store.writeLayout(layout.laid);
          this.laidError = null;
        } catch (err) {
          // Lay out as if it were kept; the board holds still until the server stops.
          this.laidError = (err as Error).message;
        }
        this.laid = layout.laid;
        this.laidText = text;
      }
      const data = canvasData(this.graph, layout, (path) => this.thumbs.key(path));
      this.canvasCache = { graph: this.graph, hand: this.hand, laid: this.laid, data, json: JSON.stringify(data) };
    }
    return this.canvasCache!.data;
  }

  /** The timeline, worked out once per read of the project. Reading the pages' history is the slow part, and it is kept. */
  timeline(): TimelineData {
    return JSON.parse(this.timelineJson()) as TimelineData;
  }

  timelineJson(): string {
    // Built from the graph read from the project: a hand link changes nothing on the timeline.
    if (this.timelineCache?.graph !== this.read || this.timelineCache.seen !== this.seen) {
      const git = this.history.changes(this.read, this.manifest());
      const changes = combine(this.read, git.changes, git.committed, this.seen);
      const data = timeline(this.read, changes, { seenSince: seenSince(this.seen), problems: git.problems });
      this.timelineCache = { graph: this.read, seen: this.seen, json: JSON.stringify(data) };
    }
    return this.timelineCache.json;
  }

  /** Forgets where the layout put things and lays the board out fresh. Hand placement stays. */
  relayout(): CanvasData {
    this.laid = [];
    this.laidText = "";
    return this.canvas();
  }

  canvasJson(): string {
    this.canvas();
    return this.canvasCache!.json;
  }

  /**
   * Keeps the owner's placement changes and lays the board out again. A frame
   * must be on the board, and a card placed in the frame it is in.
   */
  place(changes: HandChange[]): Placed {
    const before = this.canvas();
    const frameIds = new Set(before.frames.map((f) => f.id));
    const frameOf = new Map(before.cards.id.map((id, i) => [id, before.frames[before.cards.frame[i]!]!.id]));
    const touched = new Set<string>();
    for (const c of changes) {
      if (c.kind === "frame") {
        if (!("remove" in c) && !frameIds.has(c.id)) throw new Error(`no frame ${c.id} on the board`);
        touched.add(c.id);
      } else {
        const frame = frameOf.get(c.id);
        if (!("remove" in c) && frame !== c.frame) throw new Error(`${c.id} is not in ${c.frame}`);
        if (frame) touched.add(frame);
      }
    }
    this.hand = applyChanges([...this.hand], changes);
    this.store.writePlacement(this.hand);
    const after = this.canvas();
    const c = after.cards;
    const cards: Placed["cards"] = [];
    for (let i = 0; i < c.id.length; i++) {
      if (touched.has(after.frames[c.frame[i]!]!.id)) cards.push({ id: c.id[i]!, x: c.x[i]!, y: c.y[i]!, hand: c.hand[i] === 1 });
    }
    return { frames: after.frames.filter((f) => touched.has(f.id)), cards, bounds: after.bounds };
  }

  /** The owner's note on an entry. */
  note(id: string): { text: string; at: string } | undefined {
    const n = this.notes.find((x) => x.id === id);
    return n ? { text: n.text, at: n.at } : undefined;
  }

  /** Keeps a note on an entry the project defines; blank text removes it. */
  setNote(id: string, text: string, now = new Date()): { text: string; at: string } | null {
    if (!this.graph.entries.has(id)) throw new Error(`no entry ${id}`);
    if (text.length > MAX_NOTE) throw new Error(`a note holds at most ${MAX_NOTE} characters`);
    const notes = setNote([...this.notes], id, text, now.toISOString());
    this.store.writeNotes(notes);
    this.notes = notes;
    return this.note(id) ?? null;
  }

  /**
   * Keeps a hand link, or removes one, and lays it over the graph. A new link
   * must join two entries the project defines; a kept one may be removed
   * whatever has become of its ends.
   */
  changeHandLink(change: HandLinkChange, now = new Date()) {
    if (!("remove" in change)) {
      for (const end of [change.from, change.to]) if (!this.read.entries.has(end)) throw new Error(`no entry ${end}`);
    }
    const links = applyHandLink([...this.handLinks], change, now.toISOString());
    this.store.writeHandLinks(links);
    this.handLinks = links;
    this.graph = withHandLinks(this.read, links);
  }

  /** Placement records that no longer find their frame or card, and lines the store could not read. */
  placementProblems(): string[] {
    const data = this.canvas();
    const frames = new Set(data.frames.map((f) => f.id));
    const cards = new Set(data.cards.id.filter((_, i) => data.cards.hand[i] === 1));
    const lost = this.hand.filter((r) => (r.kind === "frame" ? !frames.has(r.id) : !cards.has(r.id))).length;
    const problems: string[] = [];
    if (lost) problems.push(`${lost} hand placement${lost === 1 ? "" : "s"} name a frame or card no longer where it was placed; kept in case it returns`);
    if (this.handUnreadable) problems.push(`${this.handUnreadable} line${this.handUnreadable === 1 ? "" : "s"} of the store's placement.jsonl could not be read and ${this.handUnreadable === 1 ? "was" : "were"} left out`);
    if (this.laidUnreadable) problems.push(`${this.laidUnreadable} line${this.laidUnreadable === 1 ? "" : "s"} of the store's layout.jsonl could not be read; what ${this.laidUnreadable === 1 ? "it" : "they"} placed was laid out again`);
    if (this.laidError) problems.push(`the layout could not be kept in the store, so the board may shift on the next start: ${this.laidError}`);
    return problems;
  }

  /** Notes and hand links that name an entry no longer in the project, and lines the store could not read. */
  annotationProblems(): string[] {
    const has = (id: string) => this.read.entries.has(id);
    const lostNotes = this.notes.filter((n) => !has(n.id)).length;
    const lostLinks = this.handLinks.filter((l) => !has(l.from) || !has(l.to)).length;
    const lines = (n: number) => `${n} line${n === 1 ? "" : "s"}`;
    const problems: string[] = [];
    if (lostNotes) problems.push(`${lostNotes} note${lostNotes === 1 ? " is" : "s are"} on an entry no longer in the project; kept in case it returns`);
    if (lostLinks) problems.push(`${lostLinks} hand link${lostLinks === 1 ? " names" : "s name"} an entry no longer in the project; kept in case it returns`);
    if (this.notesUnreadable) problems.push(`${lines(this.notesUnreadable)} of the store's notes.jsonl could not be read and ${this.notesUnreadable === 1 ? "was" : "were"} left out`);
    if (this.handLinksUnreadable) problems.push(`${lines(this.handLinksUnreadable)} of the store's links.jsonl could not be read and ${this.handLinksUnreadable === 1 ? "was" : "were"} left out`);
    if (this.seenUnreadable) problems.push(`${lines(this.seenUnreadable)} of the store's seen.jsonl could not be read and ${this.seenUnreadable === 1 ? "was" : "were"} left out`);
    if (this.seenError) problems.push(`what ephir has seen could not be kept in the store, so changes it noticed lose their dates when the server stops: ${this.seenError}`);
    return problems;
  }

  /** Reads the project again; true when what the page shows changed, and the page has been told. */
  rebuild(): boolean {
    try {
      this.read = buildGraph(this.project, this.manifest());
      this.graph = withHandLinks(this.read, this.handLinks);
      this.media = mediaPaths(this.graph);
      this.lastError = null;
      this.witness();
    } catch (err) {
      // Keep serving the last good graph, and say why it is stale.
      this.lastError = (err as Error).message;
    }
    const shown = this.fingerprint();
    if (shown === this.shown) return false;
    this.shown = shown;
    this.version++;
    for (const fn of this.listeners) fn(this.version);
    return true;
  }

  /** Rebuilds a moment after the project's files change. */
  watch(onRebuild?: () => void) {
    this.watcher = watch(this.project.root, { recursive: true }, (_event, name) => {
      const path = String(name ?? "").replaceAll("\\", "/");
      // A commit or a checkout writes .git/logs/HEAD; the rest of .git is git's business.
      const commit = path === ".git/logs/HEAD";
      if (!commit && (/(^|\/)(\.git|node_modules)(\/|$)/.test(path) || path.startsWith(".claude/worktrees/"))) return;
      if (this.timer) clearTimeout(this.timer);
      this.timer = setTimeout(() => {
        if (this.rebuild()) onRebuild?.();
      }, 150);
    });
  }

  close() {
    this.watcher?.close();
    if (this.timer) clearTimeout(this.timer);
  }
}

export type Next = () => void;

export function makeHandler(index: Index, options: AppOptions, port: () => number) {
  return (req: IncomingMessage, res: ServerResponse, next?: Next) => {
    const host = req.headers.host ?? "";
    const allowed = [`127.0.0.1:${port()}`, `localhost:${port()}`];
    if (!allowed.includes(host)) return send(res, 403, "text/plain", "ephir answers only on this machine\n");
    const url = new URL(req.url ?? "/", `http://${host}`);
    const path = decodeURIComponent(url.pathname);
    if (req.method === "POST" && path === "/api/thumb") return void keepStill(index, url, req, res);
    if (req.method === "POST" && path === "/api/place") return void place(index, req, res);
    if (req.method === "POST" && path === "/api/relayout") return relayout(index, req, res);
    if (req.method === "POST" && path === "/api/note") return void keepNote(index, req, res);
    if (req.method === "POST" && path === "/api/link") return void keepHandLink(index, req, res);
    if (req.method !== "GET" && req.method !== "HEAD") return send(res, 405, "text/plain", "read-only\n");

    if (path === "/api/project") return json(res, projectInfo(index));
    if (path === "/api/events") return events(index, req, res);
    if (path === "/api/entries") return json(res, [...index.graph.entries.values()].map(summary));
    if (path === "/api/canvas") return send(res, 200, "application/json; charset=utf-8", index.canvasJson());
    if (path === "/api/timeline") return send(res, 200, "application/json; charset=utf-8", index.timelineJson());
    if (path === "/api/entry") {
      const id = url.searchParams.get("id") ?? "";
      const page = entryPage(index.graph, id);
      const note = index.note(id);
      if (page && note) page.note = note;
      return page ? json(res, page) : json(res, { error: "no such entry", citedBy: citations(index.graph, id) }, 404);
    }
    if (path === "/api/trace") {
      const found = trace(index.graph, url.searchParams.get("id") ?? "");
      return found ? json(res, found) : json(res, { error: "no such entry" }, 404);
    }
    if (path.startsWith("/media/")) return media(index, path.slice("/media/".length), res);
    if (path.startsWith("/thumb/")) return void thumb(index, path.slice("/thumb/".length), url.searchParams.get("v"), res);
    if (path.startsWith("/api/")) return json(res, { error: "no such route" }, 404);

    if (next) return next();
    if (options.webDir) return staticFile(options.webDir, path, res);
    return send(res, 404, "text/plain", "not found\n");
  };
}

function projectInfo(index: Index) {
  const counts: Record<string, number> = {};
  for (const e of index.graph.entries.values()) counts[e.kind] = (counts[e.kind] ?? 0) + 1;
  return {
    name: index.graph.name,
    builtAt: index.graph.builtAt,
    counts,
    links: index.graph.links.length,
    unresolved: index.graph.links.filter((l) => !l.resolved).length,
    problems: [
      ...(index.lastError ? [`the last rebuild failed, showing the one before: ${index.lastError}`] : []),
      ...index.graph.problems,
      ...index.placementProblems(),
      ...index.annotationProblems(),
    ],
    idPatterns: index.graph.idPatterns,
    token: index.token,
    run: index.run,
    version: index.version,
  };
}

/** How often an open event stream is sent a comment, so nothing between drops it as idle. */
export const EVENTS_KEEPALIVE_MS = 25_000;

/**
 * `/api/events`: a stream of server-sent events. Each rebuild that changes
 * what the page shows sends `rebuilt` with the server's run and the new
 * version; the first event is the version now, so a page that reconnects,
 * to this run or a later one, learns what it missed.
 */
function events(index: Index, req: IncomingMessage, res: ServerResponse) {
  res.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  if (req.method === "HEAD") return void res.end();
  const tell = (version: number) => res.write(`event: rebuilt\ndata: ${JSON.stringify({ run: index.run, version })}\n\n`);
  tell(index.version);
  const stop = index.onChange(tell);
  const alive = setInterval(() => res.write(": alive\n\n"), EVENTS_KEEPALIVE_MS);
  res.on("close", () => {
    stop();
    clearInterval(alive);
  });
}

/** `/thumb/<size>/<path>?v=<key>`: a thumbnail of a media file, kept for good when the key is current. */
async function thumb(index: Index, rest: string, v: string | null, res: ServerResponse) {
  const slash = rest.indexOf("/");
  const size = Number(rest.slice(0, slash));
  const path = rest.slice(slash + 1);
  if (!(THUMB_SIZES as readonly number[]).includes(size)) return json(res, { error: `sizes are ${THUMB_SIZES.join(", ")}` }, 404);
  if (!index.media.has(path)) return json(res, { error: "not media" }, 404);
  try {
    const got = await index.thumbs.get(path, size);
    // Not made yet, and the page should draw it: a model, or a picture sharp cannot read.
    if ("missing" in got) return json(res, { make: got.missing === "page", reason: got.reason ?? null }, 404);
    const current = v !== null && v === index.thumbs.key(path);
    res.writeHead(200, {
      "Content-Type": "image/webp",
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": current ? "public, max-age=31536000, immutable" : "no-cache",
    });
    res.end(got.data);
  } catch (err) {
    json(res, { error: (err as Error).message }, 500);
  }
}

/** `POST /api/place` with `{ changes: [...] }`: keeps placement changes and answers what moved. */
async function place(index: Index, req: IncomingMessage, res: ServerResponse) {
  if (req.headers["x-ephir-token"] !== index.token) return json(res, { error: "no token" }, 403);
  let changes: HandChange[];
  try {
    const body = JSON.parse((await readBody(req, MAX_PLACE_BODY)).toString("utf8")) as { changes?: unknown };
    if (!Array.isArray(body.changes) || body.changes.length === 0 || body.changes.length > MAX_CHANGES) throw new Error(`changes must be a list of 1 to ${MAX_CHANGES}`);
    changes = body.changes.map((c, i) => {
      const change = parseChange(c);
      if (!change) throw new Error(`change ${i + 1} is not a frame or card placement`);
      return change;
    });
  } catch (err) {
    return json(res, { error: (err as Error).message }, 400);
  }
  try {
    json(res, index.place(changes));
  } catch (err) {
    json(res, { error: (err as Error).message }, 409);
  }
}

/** `POST /api/relayout`: lays the board out fresh, keeping hand placement, and answers the whole canvas. */
function relayout(index: Index, req: IncomingMessage, res: ServerResponse) {
  if (req.headers["x-ephir-token"] !== index.token) return json(res, { error: "no token" }, 403);
  // The request has no body; drain anything sent so the socket is freed.
  req.resume();
  index.relayout();
  send(res, 200, "application/json; charset=utf-8", index.canvasJson());
}

/** `POST /api/note` with `{ id, text }`: keeps the owner's note on an entry; blank text removes it. */
async function keepNote(index: Index, req: IncomingMessage, res: ServerResponse) {
  if (req.headers["x-ephir-token"] !== index.token) return json(res, { error: "no token" }, 403);
  let id: string, text: string;
  try {
    const body = JSON.parse((await readBody(req, MAX_NOTE_BODY)).toString("utf8")) as { id?: unknown; text?: unknown };
    if (typeof body.id !== "string" || typeof body.text !== "string") throw new Error("a note needs an id and a text");
    ({ id, text } = body as { id: string; text: string });
  } catch (err) {
    return json(res, { error: (err as Error).message }, 400);
  }
  try {
    json(res, { note: index.setNote(id, text) });
  } catch (err) {
    json(res, { error: (err as Error).message }, 409);
  }
}

/**
 * `POST /api/link` with `{ from, to, relation, reason }`, or `remove: true`:
 * keeps or removes a hand link, and answers the canvas's links, so the board
 * draws it without loading everything again.
 */
async function keepHandLink(index: Index, req: IncomingMessage, res: ServerResponse) {
  if (req.headers["x-ephir-token"] !== index.token) return json(res, { error: "no token" }, 403);
  let change: HandLinkChange;
  try {
    const parsed = parseHandLinkChange(JSON.parse((await readBody(req, MAX_PLACE_BODY)).toString("utf8")));
    if (!parsed) throw new Error("a hand link needs a from, a to, a relation of lower-case letters other than `in`, and a short reason");
    change = parsed;
  } catch (err) {
    return json(res, { error: (err as Error).message }, 400);
  }
  try {
    index.changeHandLink(change);
    json(res, { links: index.canvas().links });
  } catch (err) {
    json(res, { error: (err as Error).message }, 409);
  }
}

/** `POST /api/thumb?path=<path>&v=<key>`: keeps a still the page drew of a model. */
async function keepStill(index: Index, url: URL, req: IncomingMessage, res: ServerResponse) {
  if (req.headers["x-ephir-token"] !== index.token) return json(res, { error: "no token" }, 403);
  const path = url.searchParams.get("path") ?? "";
  const key = url.searchParams.get("v") ?? "";
  if (!index.media.has(path)) return json(res, { error: "not media" }, 404);
  try {
    const body = await readBody(req, MAX_BODY);
    await index.thumbs.accept(path, key, body);
    res.writeHead(204, { "Cache-Control": "no-store" });
    res.end();
  } catch (err) {
    json(res, { error: (err as Error).message }, 400);
  }
}

function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  return new Promise((done, fail) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) {
        fail(new Error("the body is too large"));
        req.destroy();
      } else chunks.push(chunk);
    });
    req.on("end", () => done(Buffer.concat(chunks)));
    req.on("error", fail);
  });
}

function media(index: Index, path: string, res: ServerResponse) {
  // Only files an entry shows as media: the rest of the project is not served.
  if (!index.media.has(path) || !index.project.exists(path)) return send(res, 404, "text/plain", "not media\n");
  const type = TYPES[extname(path).toLowerCase()] ?? "application/octet-stream";
  res.writeHead(200, {
    "Content-Type": type,
    "Content-Security-Policy": MEDIA_CSP,
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "no-cache",
  });
  res.end(readFileSync(index.project.abs(path)));
}

function staticFile(webDir: string, path: string, res: ServerResponse) {
  let file = join(webDir, path === "/" ? "index.html" : path);
  const rel = relative(webDir, file);
  if (rel.startsWith("..") || isAbsolute(rel)) return send(res, 404, "text/plain", "not found\n");
  if (!existsSync(file) || !statSync(file).isFile()) file = join(webDir, "index.html");
  const type = TYPES[extname(file).toLowerCase()] ?? "application/octet-stream";
  const headers: Record<string, string> = { "Content-Type": type, "X-Content-Type-Options": "nosniff" };
  if (type.startsWith("text/html")) {
    headers["Content-Security-Policy"] = PAGE_CSP;
    // The page names its hashed bundles, so it must be fetched fresh after a build.
    headers["Cache-Control"] = "no-cache";
  }
  res.writeHead(200, headers);
  res.end(readFileSync(file));
}

function json(res: ServerResponse, body: unknown, status = 200) {
  send(res, status, "application/json; charset=utf-8", JSON.stringify(body));
}

function send(res: ServerResponse, status: number, type: string, body: string) {
  res.writeHead(status, { "Content-Type": type, "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store" });
  res.end(body);
}
