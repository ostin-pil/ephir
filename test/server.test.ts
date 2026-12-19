import { type Server, createServer, request } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Index, makeHandler } from "../src/server/app.ts";

const DEMO = join(import.meta.dirname, "..", "demo");
let server: Server;
let port = 0;

beforeAll(async () => {
  const index = new Index(DEMO);
  server = createServer(makeHandler(index, { root: DEMO }, () => port));
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  port = (server.address() as AddressInfo).port;
});
afterAll(() => new Promise<void>((done) => server.close(() => done())));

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
