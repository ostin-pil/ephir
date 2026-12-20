import { mkdtempSync, rmSync } from "node:fs";
import { type Server, createServer, request } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { KEEP_GONE_DAYS } from "../src/layout.ts";
import { Index, makeHandler } from "../src/server/app.ts";
import { Store } from "../src/store/store.ts";

const DEMO = join(import.meta.dirname, "..", "demo");
const STORE = mkdtempSync(join(tmpdir(), "ephir-server-store-"));
let server: Server;
let port = 0;
let index: Index;

beforeAll(async () => {
  index = new Index(DEMO, undefined, new Store(DEMO, STORE));
  server = createServer(makeHandler(index, { root: DEMO }, () => port));
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  port = (server.address() as AddressInfo).port;
});
afterAll(async () => {
  await new Promise<void>((done) => server.close(() => done()));
  rmSync(STORE, { recursive: true, force: true });
});

const get = (path: string, init?: RequestInit) => fetch(`http://127.0.0.1:${port}${path}`, init);

describe("the server", () => {
  it("answers the entry page", async () => {
    const res = await get("/api/entry?id=D-004");
    expect(res.status).toBe(200);
    const page = await res.json();
    expect(page.entry).toMatchObject({ id: "D-004", status: "accepted" });
    expect(page.links.some((l: { relation: string }) => l.relation === "supersedes")).toBe(true);
  });

  it("names who cites an ID nothing defines", async () => {
    const res = await get("/api/entry?id=D-009");
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.citedBy.map((l: { other: { id: string } }) => l.other.id)).toEqual(["D-005"]);
  });

  it("serves the canvas: every card placed, links as triples", async () => {
    const res = await get("/api/canvas");
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.name).toBe("Fernhollow");
    expect(data.cards.id.length).toBe(data.cards.x.length);
    expect(data.links.length % 3).toBe(0);
    expect(data.frames.length).toBeGreaterThan(3);
  });

  it("answers the trace, and 404 for an ID nothing defines", async () => {
    const res = await get("/api/trace?id=plate-01");
    expect(res.status).toBe(200);
    const t = await res.json();
    expect(t.root.id).toBe("plate-01");
    expect(t.back.map((n: { id: string }) => n.id)).toContain("I-03");
    expect((await get("/api/trace?id=D-009")).status).toBe(404);
  });

  it("says what the project holds", async () => {
    const info = await (await get("/api/project")).json();
    expect(info).toMatchObject({ name: "Fernhollow", unresolved: 1, problems: [] });
    expect(info.counts.ruling).toBe(6);
  });

  it("serves media inert, and nothing else from the project", async () => {
    const ok = await get("/media/assets/plates/plate-01.svg");
    expect(ok.status).toBe(200);
    expect(ok.headers.get("content-type")).toBe("image/svg+xml");
    expect(ok.headers.get("content-security-policy")).toContain("sandbox");
    const model = await get("/media/assets/models/fogwing.glb");
    expect(model.headers.get("content-type")).toBe("model/gltf-binary");
    expect(new Uint8Array(await model.arrayBuffer()).slice(0, 4)).toEqual(new Uint8Array([0x67, 0x6c, 0x54, 0x46]));
    expect((await get("/media/ephir.json")).status).toBe(404);
    expect((await get("/media/docs/decisions.md")).status).toBe(404);
    expect((await get("/media/../package.json")).status).toBe(404);
    expect((await get("/media/%2e%2e/package.json")).status).toBe(404);
  });

  it("refuses a request addressed to another host", async () => {
    // fetch will not set Host, so this goes through node:http, as a rebound DNS name would arrive.
    const status = await new Promise<number>((done, fail) => {
      const req = request({ host: "127.0.0.1", port, path: "/api/project", headers: { host: `evil.example:${port}` } }, (res) => {
        res.resume();
        done(res.statusCode ?? 0);
      });
      req.on("error", fail);
      req.end();
    });
    expect(status).toBe(403);
  });

  it("refuses writes", async () => {
    expect((await get("/api/entry?id=D-004", { method: "POST" })).status).toBe(405);
  });
});

describe("thumbnails", () => {
  const card = async (id: string) => {
    const data = await (await get("/api/canvas")).json();
    const i = data.cards.id.indexOf(id);
    return { path: (data.cards.thumb[i] ?? data.cards.model[i]) as string, key: data.cards.key[i] as string };
  };

  it("makes a picture's thumbnails once, keeps them in the store and lets the browser keep them too", async () => {
    const { path, key } = await card("plate-01");
    expect(key).toMatch(/^[0-9a-f]{24}$/);
    const res = await get(`/thumb/64/${path}?v=${key}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/webp");
    expect(res.headers.get("cache-control")).toContain("immutable");
    const meta = await sharp(Buffer.from(await res.arrayBuffer())).metadata();
    expect(meta.format).toBe("webp");
    expect(Math.max(meta.width!, meta.height!)).toBe(64);
    // Both sizes came from one decode, and are in the store.
    expect(index.store.readThumb(key, 64)).not.toBeNull();
    expect(index.store.readThumb(key, 256)).not.toBeNull();
    // Without the current key the answer is not kept for good.
    expect((await get(`/thumb/256/${path}`)).headers.get("cache-control")).toBe("no-cache");
  });

  it("asks the page to draw a model, and keeps the still it sends only with the token", async () => {
    const { path, key } = await card("fogwing-model");
    const missing = await get(`/thumb/64/${path}?v=${key}`);
    expect(missing.status).toBe(404);
    expect(await missing.json()).toMatchObject({ make: true });

    const still = await sharp({ create: { width: 512, height: 512, channels: 4, background: { r: 120, g: 130, b: 140, alpha: 1 } } }).png().toBuffer();
    const post = (headers: Record<string, string>, body: Buffer = still, v = key) =>
      get(`/api/thumb?path=${encodeURIComponent(path)}&v=${v}`, { method: "POST", headers: { "content-type": "image/png", ...headers }, body: new Uint8Array(body) });
    expect((await post({})).status).toBe(403);
    expect((await post({ "x-ephir-token": "guess" })).status).toBe(403);

    const { token } = await (await get("/api/project")).json();
    expect((await post({ "x-ephir-token": token }, Buffer.from("not a picture"))).status).toBe(400);
    expect((await post({ "x-ephir-token": token }, still, "0".repeat(24))).status).toBe(400);
    expect((await post({ "x-ephir-token": token })).status).toBe(204);

    const kept = await get(`/thumb/256/${path}?v=${key}`);
    expect(kept.status).toBe(200);
    expect((await sharp(Buffer.from(await kept.arrayBuffer())).metadata()).width).toBe(256);
  });

  it("will not take a still for a picture the server can read, or for anything that is not media", async () => {
    const { token } = await (await get("/api/project")).json();
    const { path, key } = await card("plate-01");
    const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: "#fff" } }).png().toBuffer();
    const post = (p: string) => get(`/api/thumb?path=${encodeURIComponent(p)}&v=${key}`, { method: "POST", headers: { "x-ephir-token": token }, body: new Uint8Array(png) });
    expect((await post(path)).status).toBe(400);
    expect((await post("docs/decisions.md")).status).toBe(404);
  });

  it("serves only the sizes it makes, and only for media", async () => {
    const { path } = await card("plate-01");
    expect((await get(`/thumb/100/${path}`)).status).toBe(404);
    expect((await get("/thumb/64/docs/decisions.md")).status).toBe(404);
    expect((await get("/thumb/64/../package.json")).status).toBe(404);
  });
});

describe("placement", () => {
  const place = async (changes: unknown, token?: string) =>
    get("/api/place", { method: "POST", headers: { "content-type": "application/json", ...(token ? { "x-ephir-token": token } : {}) }, body: JSON.stringify({ changes }) });

  it("keeps a frame where the owner put it, answers what moved, and lays out with it from then on", async () => {
    const { token } = await (await get("/api/project")).json();
    const before = await (await get("/api/canvas")).json();
    const i = before.cards.id.indexOf("D-004");
    const frame = before.frames[before.cards.frame[i]];

    expect((await place([{ kind: "frame", id: frame.id, x: 0, y: 0 }])).status).toBe(403);
    const res = await place([{ kind: "frame", id: frame.id, x: frame.ax - 700, y: frame.ay + 50 }], token);
    expect(res.status).toBe(200);
    const moved = await res.json();
    expect(moved.frames).toHaveLength(1);
    expect(moved.frames[0]).toMatchObject({ id: frame.id, x: frame.x - 700, y: frame.y + 50, hand: true });
    expect(moved.cards.find((c: { id: string }) => c.id === "D-004")).toMatchObject({ x: before.cards.x[i] - 700, y: before.cards.y[i] + 50 });

    const after = await (await get("/api/canvas")).json();
    expect(after.cards.x[after.cards.id.indexOf("D-004")]).toBe(before.cards.x[i] - 700);
    expect(index.store.readPlacement().records).toEqual([{ kind: "frame", id: frame.id, x: frame.ax - 700, y: frame.ay + 50 }]);

    // Taken back, the frame returns to where the layout puts it.
    const back = await (await place([{ kind: "frame", id: frame.id, remove: true }], token)).json();
    expect(back.frames[0]).toMatchObject({ x: frame.x, y: frame.y, hand: false });
  });

  it("places a card in its own frame only, and refuses what it cannot read", async () => {
    const { token } = await (await get("/api/project")).json();
    const data = await (await get("/api/canvas")).json();
    const i = data.cards.id.indexOf("D-004");
    const frame = data.frames[data.cards.frame[i]].id;
    expect((await place([{ kind: "card", id: "D-004", frame: "docs/style.md", dx: 0, dy: 0 }], token)).status).toBe(409);
    expect((await place([{ kind: "frame", id: "no/such.md", x: 0, y: 0 }], token)).status).toBe(409);
    expect((await place([{ kind: "card", id: "D-004" }], token)).status).toBe(400);
    expect((await place([], token)).status).toBe(400);

    const moved = await (await place([{ kind: "card", id: "D-004", frame, dx: 30, dy: 900 }], token)).json();
    const c = moved.cards.find((x: { id: string }) => x.id === "D-004");
    expect(c).toMatchObject({ x: data.frames[data.cards.frame[i]].ax + 30, hand: true });
    await place([{ kind: "card", id: "D-004", remove: true }], token);
  });
});

describe("the layout kept in the store", () => {
  it("keeps where the layout put everything once the canvas is asked for", async () => {
    const data = await (await get("/api/canvas")).json();
    const kept = index.store.readLayout().records;
    expect(kept.filter((r) => r.kind === "frame")).toHaveLength(data.frames.length);
    expect(kept.filter((r) => r.kind === "card")).toHaveLength(data.cards.id.length);
  });

  it("lays out from what it kept, and lays the board out fresh when asked", async () => {
    const store = new Store(DEMO, mkdtempSync(join(tmpdir(), "ephir-laid-")));
    const fresh = new Index(DEMO, undefined, store).canvas();
    const f = fresh.frames.find((x) => x.id === "docs/decisions.md")!;
    store.writeLayout(store.readLayout().records.map((r) => (r.kind === "frame" && r.id === f.id ? { ...r, x: r.x + 5000 } : r)));

    const kept = new Index(DEMO, undefined, store);
    expect(kept.canvas().frames.find((x) => x.id === f.id)!.x).toBe(f.x + 5000);
    const again = kept.relayout();
    expect(again.frames.find((x) => x.id === f.id)!.x).toBe(f.x);
    expect(store.readLayout().records.find((r) => r.id === f.id)).toMatchObject({ x: f.x });
    rmSync(join(store.dir, ".."), { recursive: true, force: true });
  });

  it("dates the places of what has gone, and forgets those gone too long", () => {
    const store = new Store(DEMO, mkdtempSync(join(tmpdir(), "ephir-gone-")));
    new Index(DEMO, undefined, store).canvas();
    const day = (ago: number) => new Date(Date.now() - ago * 86_400_000).toISOString().slice(0, 10);
    const far = (id: string, y: number) => ({ kind: "frame" as const, id, x: 0, y, w: 300, h: 200 });
    store.writeLayout([
      ...store.readLayout().records,
      far("old.md", 90_000),
      { ...far("recent.md", 91_000), gone: day(3) },
      { ...far("stale.md", 92_000), gone: day(KEEP_GONE_DAYS + 5) },
    ]);
    new Index(DEMO, undefined, store).canvas();
    const kept = new Map(store.readLayout().records.map((r) => [r.id, r]));
    expect(kept.get("old.md")?.gone).toBe(day(0));
    expect(kept.get("recent.md")?.gone).toBe(day(3));
    expect(kept.has("stale.md")).toBe(false);
    expect(kept.get("docs/decisions.md")?.gone).toBeUndefined();
    rmSync(join(store.dir, ".."), { recursive: true, force: true });
  });

  it("lays out again only with the token", async () => {
    const { token } = await (await get("/api/project")).json();
    expect((await get("/api/relayout", { method: "POST" })).status).toBe(403);
    const res = await get("/api/relayout", { method: "POST", headers: { "x-ephir-token": token } });
    expect(res.status).toBe(200);
    expect((await res.json()).cards.id.length).toBe(index.canvas().cards.id.length);
  });
  it("keeps a note on an entry, with the token, and hands it back with the entry", async () => {
    const { token } = await (await get("/api/project")).json();
    const post = (body: unknown, headers: Record<string, string> = { "x-ephir-token": token }) =>
      get("/api/note", { method: "POST", headers, body: JSON.stringify(body) });
    expect((await post({ id: "D-001", text: "x" }, {})).status).toBe(403);
    expect((await post({ id: "D-001" })).status).toBe(400);
    expect((await post({ id: "D-009", text: "x" })).status).toBe(409);
    const res = await post({ id: "D-001", text: "Ask about the **fog**." });
    expect(res.status).toBe(200);
    expect((await res.json()).note.text).toBe("Ask about the **fog**.");
    expect((await (await get("/api/entry?id=D-001")).json()).note.text).toBe("Ask about the **fog**.");
    expect((await (await get("/api/entry?id=D-002")).json()).note).toBeUndefined();
    expect(new Index(DEMO, undefined, new Store(DEMO, STORE)).note("D-001")?.text).toBe("Ask about the **fog**.");
    expect((await (await post({ id: "D-001", text: "" })).json()).note).toBeNull();
    expect((await (await get("/api/entry?id=D-001")).json()).note).toBeUndefined();
  });

  it("keeps a hand link, lays it over the graph and the board, and removes it", async () => {
    const { token } = await (await get("/api/project")).json();
    const post = (body: unknown, headers: Record<string, string> = { "x-ephir-token": token }) =>
      get("/api/link", { method: "POST", headers, body: JSON.stringify(body) });
    const link = { from: "B2", to: "I-04", relation: "take", reason: "The wing shape came from here." };
    const before = index.canvas().links.length;
    expect((await post(link, {})).status).toBe(403);
    expect((await post({ ...link, relation: "in" })).status).toBe(400);
    expect((await post({ ...link, to: "I-99" })).status).toBe(409);

    const res = await post(link);
    expect(res.status).toBe(200);
    expect((await res.json()).links.length).toBe(before + 3);
    const page = await (await get("/api/entry?id=B2")).json();
    expect(page.links.find((l: { origin: string }) => l.origin === "store")).toMatchObject({ relation: "take", direction: "out", reason: link.reason });
    const t = await (await get("/api/trace?id=B2")).json();
    expect(t.back.some((n: { id: string }) => n.id === "I-04")).toBe(true);

    index.rebuild();
    expect(index.graph.links.some((l) => l.origin === "store")).toBe(true);

    const gone = await post({ ...link, remove: true });
    expect((await gone.json()).links.length).toBe(before);
    expect(index.graph.links.some((l) => l.origin === "store")).toBe(false);
  });
  it("counts notes and hand links whose entry has gone, and lines it cannot read", () => {
    const store = new Store(DEMO, mkdtempSync(join(tmpdir(), "ephir-annotated-")));
    const at = "2026-12-19T10:00:00.000Z";
    store.writeNotes([{ kind: "note", id: "D-777", text: "Gone.", at }, { kind: "note", id: "D-001", text: "Here.", at }]);
    store.writeHandLinks([{ kind: "link", from: "B2", to: "I-77", relation: "take", reason: "", at }]);
    const kept = new Index(DEMO, undefined, store);
    expect(kept.annotationProblems()).toEqual([
      "1 note is on an entry no longer in the project; kept in case it returns",
      "1 hand link names an entry no longer in the project; kept in case it returns",
    ]);
    expect(kept.graph.links.find((l) => l.origin === "store")).toMatchObject({ to: "I-77", resolved: false });
    expect(() => kept.setNote("D-777", "x")).toThrow();
    kept.changeHandLink({ from: "B2", to: "I-77", relation: "take", remove: true });
    expect(kept.annotationProblems()).toHaveLength(1);
    rmSync(join(store.dir, ".."), { recursive: true, force: true });
  });
});
