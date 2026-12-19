import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { Store, projectFolder, storeBase } from "../src/store/store.ts";

const base = mkdtempSync(join(tmpdir(), "ephir-store-"));
afterAll(() => rmSync(base, { recursive: true, force: true }));

describe("the store", () => {
  it("lives outside the project, in the user's local app data unless told otherwise", () => {
    expect(storeBase({ LOCALAPPDATA: "C:\\Users\\a\\AppData\\Local" }, "win32")).toBe(join("C:\\Users\\a\\AppData\\Local", "ephir"));
    expect(storeBase({ XDG_DATA_HOME: "/data" }, "linux")).toBe(join("/data", "ephir"));
    expect(storeBase({ EPHIR_STORE: base }, "linux")).toBe(base);
  });

  it("gives each project a folder named after it, kept apart by a hash of its path", () => {
    const a = projectFolder("/work/Fernhollow Guide");
    expect(a).toMatch(/^fernhollow-guide-[0-9a-f]{10}$/);
    expect(projectFolder("/work/Fernhollow Guide")).toBe(a);
    expect(projectFolder("/other/Fernhollow Guide")).not.toBe(a);
  });

  it("keeps a thumbnail by key and size, and says what its folder is", () => {
    const store = new Store("/work/fernhollow", base);
    expect(store.readThumb("abcdef0123456789", 64)).toBeNull();
    store.writeThumb("abcdef0123456789", 64, Buffer.from("webp bytes"));
    expect(store.readThumb("abcdef0123456789", 64)?.toString()).toBe("webp bytes");
    expect(store.readThumb("abcdef0123456789", 256)).toBeNull();
    expect(JSON.parse(readFileSync(join(store.dir, "project.json"), "utf8")).project).toContain("fernhollow");
  });

  it("refuses a key that is not plain hex, so no name can climb out of the cache", () => {
    const store = new Store("/work/fernhollow", base);
    expect(() => store.writeThumb("../../etc", 64, Buffer.from("x"))).toThrow();
    expect(() => store.readThumb("abc/def0123", 64)).toThrow();
    expect(() => store.writeThumb("abcdef0123456789", -1, Buffer.from("x"))).toThrow();
  });

  it("keeps placement as sorted JSONL, skipping and counting lines it cannot read", () => {
    const store = new Store("/work/placed", base);
    expect(store.readPlacement()).toEqual({ records: [], unreadable: 0 });
    store.writePlacement([
      { kind: "card", id: "D-2", frame: "docs/decisions.md", dx: 10, dy: 20 },
      { kind: "frame", id: "docs/decisions.md", x: -40, y: 80 },
    ]);
    const text = readFileSync(join(store.dir, "placement.jsonl"), "utf8");
    expect(text.split("\n")[0]).toBe('{"kind":"frame","id":"docs/decisions.md","x":-40,"y":80}');
    expect(store.readPlacement().records).toHaveLength(2);
    writeFileSync(join(store.dir, "placement.jsonl"), `${text}not json\n{"kind":"frame","id":"x"}\n`);
    expect(store.readPlacement()).toMatchObject({ unreadable: 2 });
  });

  it("keeps the layout beside placement, sorted the same way", () => {
    const store = new Store("/work/laid", base);
    expect(store.readLayout()).toEqual({ records: [], unreadable: 0 });
    store.writeLayout([
      { kind: "card", id: "D-2", frame: "docs/decisions.md", col: 1, seq: 0 },
      { kind: "frame", id: "docs/decisions.md", x: 0, y: 120, w: 544, h: 364 },
    ]);
    const text = readFileSync(join(store.dir, "layout.jsonl"), "utf8");
    expect(text.split("\n")[0]).toBe('{"kind":"frame","id":"docs/decisions.md","x":0,"y":120,"w":544,"h":364}');
    writeFileSync(join(store.dir, "layout.jsonl"), `${text}{"kind":"card","id":"x","frame":"f","col":-1,"seq":0}\n`);
    expect(store.readLayout()).toMatchObject({ records: [{ kind: "frame" }, { kind: "card" }], unreadable: 1 });
    expect(store.readPlacement()).toEqual({ records: [], unreadable: 0 });
  });

  it("keeps notes and hand links in files of their own, sorted", () => {
    const store = new Store("/work/noted", base);
    expect(store.readNotes()).toEqual({ records: [], unreadable: 0 });
    expect(store.readHandLinks()).toEqual({ records: [], unreadable: 0 });
    const at = "2026-12-19T10:00:00.000Z";
    store.writeNotes([
      { kind: "note", id: "I-03", text: "Line one.\nLine two.", at },
      { kind: "note", id: "D-001", text: "Ask about the fog.", at },
    ]);
    store.writeHandLinks([
      { kind: "link", from: "B2", to: "I-04", relation: "take", reason: "The wing shape.", at },
      { kind: "link", from: "B1", to: "I-04", relation: "mentions", reason: "", at },
    ]);
    const notes = readFileSync(join(store.dir, "notes.jsonl"), "utf8");
    expect(notes.split("\n")[0]).toBe(`{"kind":"note","id":"D-001","text":"Ask about the fog.","at":"${at}"}`);
    expect(store.readNotes().records.map((n) => n.id)).toEqual(["D-001", "I-03"]);
    expect(store.readHandLinks().records.map((l) => l.from)).toEqual(["B1", "B2"]);
    writeFileSync(join(store.dir, "links.jsonl"), `${readFileSync(join(store.dir, "links.jsonl"), "utf8")}{"kind":"link","from":"a","to":"a","relation":"take","reason":"","at":"${at}"}\n`);
    expect(store.readHandLinks()).toMatchObject({ unreadable: 1 });
    expect(store.readPlacement()).toEqual({ records: [], unreadable: 0 });
  });

  it("can drop its cache, which is made again on demand", () => {
    const store = new Store("/work/fernhollow", base);
    store.writeThumb("0123456789abcdef", 64, Buffer.from("x"));
    store.clearCache();
    expect(store.readThumb("0123456789abcdef", 64)).toBeNull();
    expect(existsSync(join(store.dir, "project.json"))).toBe(true);
  });
});
