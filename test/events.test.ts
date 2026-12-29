import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { type Server, createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Index, makeHandler } from "../src/server/app.ts";
import { Store } from "../src/store/store.ts";

// A copy of the demo, so the test can change the project under a running server.
const DEMO = join(import.meta.dirname, "..", "demo");
const BASE = mkdtempSync(join(tmpdir(), "ephir-events-"));
const ROOT = join(BASE, "project");
const DECISIONS = join(ROOT, "docs", "decisions.md");
let server: Server;
let port = 0;
let index: Index;

beforeAll(async () => {
  cpSync(DEMO, ROOT, { recursive: true });
  index = new Index(ROOT, undefined, new Store(ROOT, join(BASE, "store")));
  server = createServer(makeHandler(index, { root: ROOT }, () => port));
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  port = (server.address() as AddressInfo).port;
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((done) => server.close(() => done()));
  rmSync(BASE, { recursive: true, force: true });
});

/** Opens /api/events and hands back each event's data as it comes. */
async function listen() {
  const abort = new AbortController();
  const res = await fetch(`http://127.0.0.1:${port}/api/events`, { signal: abort.signal });
  const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  return {
    res,
    async next(): Promise<{ event: string; data: { run: string; version: number } }> {
      for (;;) {
        const end = buffer.indexOf("\n\n");
        if (end >= 0) {
          const block = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          if (block.startsWith(":")) continue;
          const event = /^event: (.*)$/m.exec(block)?.[1] ?? "message";
          return { event, data: JSON.parse(/^data: (.*)$/m.exec(block)![1]!) };
        }
        const { value, done } = await reader.read();
        if (done) throw new Error("the stream ended");
        buffer += value;
      }
    },
    close: () => abort.abort(),
  };
}

describe("the event stream", () => {
  it("tells the page of each rebuild that changed what it shows, and of none that did not", async () => {
    const info = await (await fetch(`http://127.0.0.1:${port}/api/project`)).json();
    const stream = await listen();
    expect(stream.res.headers.get("content-type")).toMatch(/^text\/event-stream/);
    const first = await stream.next();
    expect(first).toEqual({ event: "rebuilt", data: { run: info.run, version: info.version } });

    // Saving a file without changing what it says changes nothing the page shows.
    writeFileSync(DECISIONS, readFileSync(DECISIONS));
    expect(index.rebuild()).toBe(false);
    expect(index.version).toBe(first.data.version);

    writeFileSync(DECISIONS, readFileSync(DECISIONS, "utf8").replace("D-003 One wash of colour per plate (accepted)", "D-003 One wash of colour per plate (superseded)"));
    expect(index.rebuild()).toBe(true);
    const next = await stream.next();
    expect(next).toEqual({ event: "rebuilt", data: { run: info.run, version: first.data.version + 1 } });
    expect(index.graph.entries.get("D-003")?.status).toBe("superseded");

    // A page that connects later is told the version at once.
    const late = await listen();
    expect((await late.next()).data.version).toBe(first.data.version + 1);
    stream.close();
    late.close();
  });

  it("tells the page when a rebuild fails, and again when it recovers", async () => {
    const stream = await listen();
    const at = (await stream.next()).data.version;
    const manifest = join(ROOT, "ephir.json");
    const good = readFileSync(manifest, "utf8");
    writeFileSync(manifest, "{ not json");
    expect(index.rebuild()).toBe(true);
    expect(index.lastError).not.toBeNull();
    expect((await stream.next()).data.version).toBe(at + 1);
    writeFileSync(manifest, good);
    expect(index.rebuild()).toBe(true);
    expect((await stream.next()).data.version).toBe(at + 2);
    stream.close();
  });
});
