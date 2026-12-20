// Session logs, git and the timeline, over the demo built into a repository
// of its own with its made-up November (scripts/demo-history.ts).

import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { type Server, createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildDemoHistory } from "../scripts/demo-history.ts";
import { readGit } from "../src/adapters/git.ts";
import { readSessionLog, sessionId } from "../src/adapters/sessions.ts";
import { canvasData } from "../src/canvas.ts";
import { buildGraph } from "../src/graph.ts";
import { History } from "../src/history.ts";
import { ManifestError, loadManifest, parseManifest } from "../src/manifest.ts";
import { Project } from "../src/project.ts";
import { observe, parseSeen } from "../src/seen.ts";
import { Index, makeHandler } from "../src/server/app.ts";
import { Store } from "../src/store/store.ts";
import { timeline } from "../src/timeline.ts";
import { trace } from "../src/trace.ts";

const DEMO = join(import.meta.dirname, "..", "demo");
const TMP = mkdtempSync(join(tmpdir(), "ephir-timeline-"));
const REPO = join(TMP, "fernhollow");
let commits: { hash: string; subject: string }[] = [];

beforeAll(async () => {
  commits = await buildDemoHistory(REPO);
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

describe("reading git again", () => {
  it("skips the log while HEAD stays put, and reads it again once HEAD moves", () => {
    const root = join(TMP, "moving-head");
    cpSync(join(REPO, "docs"), join(root, "docs"), { recursive: true });
    const git = (...args: string[]) => {
      const run = spawnSync("git", ["-c", "user.name=Ephir Test", "-c", "user.email=test@example.invalid", "-c", "init.defaultBranch=main", ...args], { cwd: root, encoding: "utf8", windowsHide: true });
      expect(run.status, run.stderr).toBe(0);
    };
    git("init", "-q");
    git("add", ".");
    git("commit", "-q", "-m", "the pages");
    const project = new Project(root);
    const first = readGit(project, { adapter: "git" });
    expect(first.commits.map((c) => c.subject)).toEqual(["the pages"]);
    // The same commits, not a second read of them.
    expect(readGit(project, { adapter: "git" }).commits).toBe(first.commits);
    // Another source over the same folder keeps a log of its own.
    expect(readGit(project, { adapter: "git", limit: 5 }).commits).not.toBe(first.commits);

    writeFileSync(join(root, "docs", "added.md"), "# Added\n");
    git("add", ".");
    git("commit", "-q", "-m", "a page added");
    const moved = readGit(project, { adapter: "git" });
    expect(moved.commits.map((c) => c.subject)).toEqual(["a page added", "the pages"]);
    expect(moved.entries.map((e) => e.title)).toEqual(["a page added", "the pages"]);
  });
});

describe("the history of the pages", () => {
  it("finds when each ruling was first seen and every change of its status", () => {
    const project = new Project(REPO);
    const manifest = loadManifest(REPO);
    const { changes, committed, problems } = new History(project).changes(buildGraph(project, manifest), manifest);
    expect(problems).toEqual([]);
    const of = (id: string) => changes.filter((c) => c.id === id).map((c) => [c.at.slice(0, 10), c.change, c.status, c.commit]);
    expect(of("D-002")).toEqual([
      ["2026-11-01", "added", "proposed", short("start the guide: the style, the first works and three rulings")],
      ["2026-11-02", "status", "accepted", short("accept D-001 to D-003; the first sketch")],
      ["2026-11-16", "status", "superseded", short("accept D-004; D-002 is superseded")],
    ]);
    expect(of("D-006").map((c) => c[2])).toEqual(["proposed", "rejected"]);
    expect(of("I-04")).toEqual([["2026-11-20", "added", null, short("plate 2 and the fogwing model; two new works")]]);
    expect(committed.get("docs/decisions.md")?.get("D-005")).toBe("proposed");
  });
});

/** A server's index over a copy of a project, with a store of its own, as a fresh start of ephir would have. */
function indexOver(source: string, name: string) {
  const root = join(TMP, name);
  cpSync(source, root, { recursive: true });
  const index = new Index(root, undefined, new Store(root, join(TMP, `${name}-store`)));
  return { root, index, store: join(TMP, `${name}-store`) };
}

/** Edits the decision log, as the owner would after ephir's first read, and answers when the page was saved. */
const editPage = (root: string, find: string, replace: string): string => {
  const file = join(root, "docs", "decisions.md");
  const text = readFileSync(file, "utf8");
  expect(text).toContain(find);
  writeFileSync(file, text.replace(find, replace));
  return statSync(file).mtime.toISOString();
};

describe("what ephir sees", () => {
  it("notes every entry as present on its first read, and only what changed after that", () => {
    const graph = buildGraph(new Project(DEMO), loadManifest(DEMO));
    const first = observe([], graph, "2026-12-01T09:00:00.000Z", () => null)!;
    expect(first.every((r) => r.change === "present" && r.at === "2026-12-01T09:00:00.000Z")).toBe(true);
    expect(first.find((r) => r.id === "D-005")).toMatchObject({ status: "proposed" });
    expect(first.some((r) => r.id.startsWith("docs/") || r.id.startsWith("maker:"))).toBe(false);
    expect(observe(first, graph, "2026-12-02T09:00:00.000Z", () => null)).toBeNull();

    const d005 = graph.entries.get("D-005")!;
    d005.status = "accepted";
    graph.entries.set("D-099", { ...d005, id: "D-099", status: "proposed" });
    // The page was saved before the server started again: its time is when it changed.
    const next = observe(first, graph, "2026-12-05T09:00:00.000Z", () => "2026-12-03T14:00:00.000Z")!;
    expect(next.filter((r) => r.change !== "present").map((r) => [r.id, r.change, r.status, r.at])).toEqual([
      ["D-005", "status", "accepted", "2026-12-03T14:00:00.000Z"],
      ["D-099", "added", "proposed", "2026-12-03T14:00:00.000Z"],
    ]);
    // A page time before the entry's last record, or after now, is not believed.
    d005.status = "rejected";
    const later = observe(next, graph, "2026-12-06T09:00:00.000Z", () => "2030-01-01T00:00:00.000Z")!;
    expect(later.filter((r) => r.id === "D-005").at(-1)).toMatchObject({ status: "rejected", at: "2026-12-06T09:00:00.000Z" });
  });

  it("reads back only well-formed records", () => {
    expect(parseSeen({ id: "D-001", at: "2026-12-01T09:00:00.000Z", change: "status", status: "accepted" })).not.toBeNull();
    expect(parseSeen({ id: "D-001", at: "yesterday", change: "status", status: "accepted" })).toBeNull();
    expect(parseSeen({ id: "D-001", at: "2026-12-01T09:00:00.000Z", change: "moved", status: null })).toBeNull();
    expect(parseSeen({ id: "", at: "2026-12-01T09:00:00.000Z", change: "added", status: null })).toBeNull();
  });

  it("dates a change made since the last commit by when it was made, and keeps that date", async () => {
    const { root, index } = indexOver(REPO, "uncommitted");
    const saved = editPage(root, "**D-005.**", "**D-005 (accepted).**");
    index.rebuild();
    const change = () => index.timeline().changes.filter((c) => c.id === "D-005").at(-1);
    expect(change()).toMatchObject({ change: "status", status: "accepted", commit: null, at: saved });
    // Another rebuild, later, leaves the date where it was.
    await new Promise((done) => setTimeout(done, 20));
    index.rebuild();
    expect(change()!.at).toBe(saved);
    // The committed history is still git's.
    expect(index.timeline().changes.filter((c) => c.id === "D-005").map((c) => c.commit)).toEqual([short("plate 2 and the fogwing model; two new works"), null]);
  });
});

describe("a project outside git", () => {
  it("is no problem: the timeline goes by the pages' own dates and what ephir has seen", () => {
    const before = process.env.GIT_CEILING_DIRECTORIES;
    process.env.GIT_CEILING_DIRECTORIES = TMP;
    try {
      const { root, index } = indexOver(DEMO, "bare");
      expect(index.graph.problems).toEqual([]);
      expect(index.graph.git).toEqual({ reads: true, repository: null });
      let t = index.timeline();
      expect(t.git).toBe("none");
      expect(t.seenSince).not.toBeNull();
      // What was there on the first read has no date ephir can vouch for.
      expect(t.undated).toMatchObject({ inspiration: 5, brief: 4 });
      expect(t.changes).toEqual([]);

      editPage(root, "**D-005.**", "**D-005 (accepted).**");
      const saved = editPage(root, "## Rejected", "**D-007 (proposed).** Captions are set in small capitals.\n\n## Rejected");
      index.rebuild();
      t = index.timeline();
      expect(t.changes.map((c) => [c.id, c.change, c.status, c.at, c.commit])).toEqual([
        ["D-005", "status", "accepted", saved, null],
        ["D-007", "added", "proposed", saved, null],
      ]);
      expect(t.items.find((i) => i.id === "D-007")).toMatchObject({ at: saved, dated: "seen" });
      // D-005 was there before ephir looked; the change it saw dates it.
      expect(t.items.find((i) => i.id === "D-005")).toMatchObject({ at: saved, dated: "seen" });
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
    const t = timeline(graph, changes);
    expect(t.git).toBe("read");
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
    const t = timeline(graph, []);
    expect(t.git).toBe("off");
    expect(t.lanes).toEqual(["ruling", "asset", "session"]);
    expect(t.undated).toMatchObject({ inspiration: 5, brief: 4 });
    expect(t.items.find((i) => i.id === "session 1")).toMatchObject({ at: "2026-11-02", dated: "own" });
    expect(t.items.find((i) => i.id === "session 1")!.end).toBeUndefined();
  });
});

describe("the demo's history", () => {
  it("is what the demo's session logs name, commit for commit", () => {
    for (const log of ["2026-11-02_session_1.md", "2026-11-16_session_2.md", "2026-11-30_session_3.md"]) {
      const built = readFileSync(join(REPO, "sessions", log), "utf8");
      const kept = readFileSync(join(DEMO, "sessions", log), "utf8").replace(/\r\n/g, "\n");
      expect(built).toBe(kept);
    }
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
    expect(t.git).toBe("read");
    expect(t.items.filter((i: { kind: string }) => i.kind === "commit")).toHaveLength(commits.length);
    expect(t.changes.filter((c: { id: string }) => c.id === "D-004").map((c: { status: string }) => c.status)).toEqual(["proposed", "accepted"]);
  });
});
