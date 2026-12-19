// Session logs, git and the timeline, over the demo built into a repository
// of its own with its made-up November (scripts/demo-history.ts).

import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { type Server, createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildDemoHistory } from "../scripts/demo-history.ts";
import { readSessionLog, sessionId } from "../src/adapters/sessions.ts";
import { canvasData } from "../src/canvas.ts";
import { buildGraph } from "../src/graph.ts";
import { History } from "../src/history.ts";
import { ManifestError, loadManifest, parseManifest } from "../src/manifest.ts";
import { Project } from "../src/project.ts";
import { Index, makeHandler } from "../src/server/app.ts";
import { Store } from "../src/store/store.ts";
import { timeline } from "../src/timeline.ts";
import { trace } from "../src/trace.ts";

const DEMO = join(import.meta.dirname, "..", "demo");
const TMP = mkdtempSync(join(tmpdir(), "ephir-timeline-"));
const REPO = join(TMP, "fernhollow");
let commits: { hash: string; subject: string }[] = [];

beforeAll(() => {
  commits = buildDemoHistory(REPO);
});
afterAll(() => rmSync(TMP, { recursive: true, force: true }));

const scan = { ids: /(?<![\w-])(?:D-\d{3}|I-\d{2}|B\d+)(?![\w-])/, tags: [], phrases: [], exists: () => false };
const short = (subject: string) => commits.find((c) => c.subject === subject)!.hash.slice(0, 7);

describe("session logs", () => {
  it("take their ID from the file name, or from the first heading", () => {
    expect(sessionId("sessions/2026-11-02_session_9.md", null)).toBe("session 9");
    expect(sessionId("sessions/2026-11-02_session_9_night-plates.md", null)).toBe("session 9 night plates");
    expect(sessionId("logs/notes.md", "Session 12: the cover")).toBe("session 12");
    expect(sessionId("logs/notes.md", "Notes")).toBeNull();
  });

  it("read the date, the commits listed, and the links in the text", () => {
    const lines = [
      "# Session 4: night plates",
      "**Date**: 2026-11-20",
      "",
      "Proposed D-005 after I-04.",
      "",
      "## Commits",
      "",
      "```",
      "abc1234 propose D-005",
      "```",
      "- `def5678` a second one",
      "",
      "## After",
      "",
      "0123456 is not a commit here",
    ];
    const log = readSessionLog("logs/night.md", lines, scan)!;
    expect(log.entry).toMatchObject({ id: "session 4", kind: "session", title: "Session 4: night plates", date: "2026-11-20" });
    expect(log.commits.map((c) => c.hash)).toEqual(["abc1234", "def5678"]);
    expect(log.links.map((l) => l.to.value)).toEqual(["D-005", "I-04"]);
  });
});

describe("git and the session logs, over the demo's history", () => {
  const graph = () => buildGraph(new Project(REPO), loadManifest(REPO));

  it("reads one commit entry a commit, off the board", () => {
    const g = graph();
    expect(g.problems).toEqual([]);
    expect(g.commits).toHaveLength(commits.length);
    const ink = g.entries.get(short("ink plate 1"))!;
    expect(ink).toMatchObject({ kind: "commit", title: "ink plate 1", date: "2026-11-09" });
    expect(canvasData(g).cards.id.some((id) => g.entries.get(id)!.kind === "commit")).toBe(false);
  });

  it("puts each commit a log lists in its session, and the sessions in one frame", () => {
    const g = graph();
    const inSession = g.links.filter((l) => l.relation === "in" && g.entries.get(l.from)?.kind === "commit");
    expect(inSession.filter((l) => l.to === "session 2").map((l) => g.entries.get(l.from)!.title)).toEqual([
      "ink plate 1",
      "propose D-004: moths at rest on their food plant",
      "accept D-004; D-002 is superseded",
    ]);
    const data = canvasData(g);
    const frames = data.cards.id.filter((id) => id.startsWith("session ")).map((id) => data.frames[data.cards.frame[data.cards.id.indexOf(id)]!]!.id);
    expect(new Set(frames)).toEqual(new Set(["sessions/"]));
  });

  it("joins a commit to the pages and assets it touched, and the trace leaves them out", () => {
    const g = graph();
    const ink = short("ink plate 1");
    const touched = g.links.filter((l) => l.from === ink && l.relation === "touches").map((l) => l.to).sort();
    // The ledger file is no entry of its own, so touching it links nothing.
    expect(touched).toEqual(["docs/briefs.md", "docs/plates.md", "plate-01"]);
    const t = trace(g, "plate-01")!;
    expect([...t.back, ...t.forward].some((n) => n.kind === "commit")).toBe(false);
  });
});

describe("the history of the pages", () => {
  it("finds when each ruling was first seen and every change of its status", () => {
    const project = new Project(REPO);
    const manifest = loadManifest(REPO);
    const { changes, problems } = new History(project).changes(buildGraph(project, manifest), manifest);
    expect(problems).toEqual([]);
    const of = (id: string) => changes.filter((c) => c.id === id).map((c) => [c.at.slice(0, 10), c.change, c.status, c.commit]);
    expect(of("D-002")).toEqual([
      ["2026-11-01", "added", "proposed", short("start the guide: the style, the first works and three rulings")],
      ["2026-11-02", "status", "accepted", short("accept D-001 to D-003; the first sketch")],
      ["2026-11-16", "status", "superseded", short("accept D-004; D-002 is superseded")],
    ]);
    expect(of("D-006").map((c) => c[2])).toEqual(["proposed", "rejected"]);
    expect(of("I-04")).toEqual([["2026-11-20", "added", null, short("plate 2 and the fogwing model; two new works")]]);
  });

  it("shows a change made since the last commit, with no commit", () => {
    const copy = join(TMP, "uncommitted");
    cpSync(REPO, copy, { recursive: true });
    const file = join(copy, "docs", "decisions.md");
    writeFileSync(file, readFileSync(file, "utf8").replace("**D-005.**", "**D-005 (accepted).**"));
    const project = new Project(copy);
    const manifest = loadManifest(copy);
    const graph = buildGraph(project, manifest);
    const { changes } = new History(project).changes(graph, manifest);
    expect(changes.filter((c) => c.id === "D-005").at(-1)).toMatchObject({ change: "status", status: "accepted", commit: null, at: graph.builtAt });
  });

  it("says when the project is not in git, and has no history then", () => {
    const bare = join(TMP, "bare");
    cpSync(DEMO, bare, { recursive: true });
    const before = process.env.GIT_CEILING_DIRECTORIES;
    process.env.GIT_CEILING_DIRECTORIES = TMP;
    try {
      const project = new Project(bare);
      const manifest = loadManifest(bare);
      const graph = buildGraph(project, manifest);
      expect(graph.problems).toEqual(["the manifest reads git, but the project is not in a git repository"]);
      expect(new History(project).changes(graph, manifest).changes).toEqual([]);
    } finally {
      if (before === undefined) delete process.env.GIT_CEILING_DIRECTORIES;
      else process.env.GIT_CEILING_DIRECTORIES = before;
    }
  });
});

describe("the timeline", () => {
  it("puts every dated entry in a lane by kind, dating the rest by when git first saw them", () => {
    const project = new Project(REPO);
    const manifest = loadManifest(REPO);
    const graph = buildGraph(project, manifest);
    const { changes } = new History(project).changes(graph, manifest);
    const t = timeline(graph, changes, true);
    expect(t.lanes).toEqual(["inspiration", "ruling", "brief", "asset", "session", "commit"]);
    expect(t.undated).toEqual({});
    const item = (id: string) => t.items.find((i) => i.id === id)!;
    expect(item("I-01")).toMatchObject({ at: "2026-11-01T10:12:00Z", dated: "seen" });
    // D-006 writes the date it was rejected, which the timeline keeps.
    expect(item("D-006")).toMatchObject({ at: "2026-11-30", dated: "own", status: "rejected" });
    expect(item(short("reject D-006"))).toMatchObject({ kind: "commit", dated: "git" });
    // Session 2 ran from its first commit to its last.
    expect(item("session 2")).toMatchObject({ at: "2026-11-09T11:05:00Z", end: "2026-11-16T16:20:00Z" });
    expect(t.items.some((i) => i.kind === "section" || i.kind === "file" || i.kind === "maker")).toBe(false);
  });

  it("works without git, from the dates the project writes", () => {
    const graph = buildGraph(new Project(DEMO), parseManifest({ ...loadManifest(DEMO), sources: loadManifest(DEMO).sources.filter((s) => s.adapter !== "git") }));
    const t = timeline(graph, [], false);
    expect(t.lanes).toEqual(["ruling", "asset", "session"]);
    expect(t.undated).toMatchObject({ inspiration: 5, brief: 4 });
    expect(t.items.find((i) => i.id === "session 1")).toMatchObject({ at: "2026-11-02", dated: "own" });
    expect(t.items.find((i) => i.id === "session 1")!.end).toBeUndefined();
  });
});

describe("the manifest's git source", () => {
  it("needs no paths, and takes whole-number limits", () => {
    const base = { sources: [{ adapter: "git" }] };
    expect(parseManifest(base).sources[0]).toEqual({ adapter: "git" });
    expect(() => parseManifest({ sources: [{ adapter: "git", limit: 0 }] })).toThrow(ManifestError);
    expect(() => parseManifest({ sources: [{ adapter: "git", historyLimit: 2.5 }] })).toThrow(ManifestError);
    expect(() => parseManifest({ sources: [{ adapter: "session-log" }] })).toThrow(ManifestError);
  });
});

describe("GET /api/timeline", () => {
  let server: Server;
  let port = 0;
  const store = join(TMP, "store");
  beforeAll(async () => {
    const index = new Index(REPO, undefined, new Store(REPO, store));
    server = createServer(makeHandler(index, { root: REPO }, () => port));
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    port = (server.address() as AddressInfo).port;
  });
  afterAll(async () => {
    await new Promise<void>((done) => server.close(() => done()));
  });

  it("answers the lanes, the items and the status changes", async () => {
    const res = await fetch(`http://127.0.0.1:${port}/api/timeline`);
    expect(res.status).toBe(200);
    const t = await res.json();
    expect(t.git).toBe(true);
    expect(t.items.filter((i: { kind: string }) => i.kind === "commit")).toHaveLength(commits.length);
    expect(t.changes.filter((c: { id: string }) => c.id === "D-004").map((c: { status: string }) => c.status)).toEqual(["proposed", "accepted"]);
  });
});
