import { describe, expect, it } from "vitest";
import { readEntryPage, rulesFor } from "../src/adapters/entries.ts";
import { readLedgerFile } from "../src/adapters/ledger.ts";
import { readPage } from "../src/adapters/markdown.ts";
import { DEFAULT_PHRASES, DEFAULT_TAGS } from "../src/manifest.ts";
import { idPattern } from "../src/scan.ts";

const scan = {
  ids: new RegExp(idPattern(["D-\\d{3}", "I-\\d{2}"])!),
  tags: DEFAULT_TAGS,
  phrases: DEFAULT_PHRASES,
  exists: () => false,
};
const lines = (text: string) => text.replace(/^\n/, "").split("\n");

describe("Markdown pages", () => {
  const page = readPage(
    "docs/guide.md",
    lines(`
# Guide

Intro naming I-01.

## Colour

Body of colour, per D-003.

### Washes

![a wash](../img/wash.png)

\`\`\`
## not a heading, and D-999 is not a link
\`\`\`

## Colour

A second heading with the same words.
`),
    [2, 3],
    scan,
  );
  const ids = page.entries.map((e) => e.id);

  it("makes a file entry titled by its first heading", () => {
    const file = page.entries.find((e) => e.id === "docs/guide.md")!;
    expect(file.kind).toBe("file");
    expect(file.title).toBe("Guide");
    expect(file.text).toBe("Intro naming I-01.");
  });

  it("makes one section per heading, with GitHub's anchors for repeats", () => {
    expect(ids).toEqual(expect.arrayContaining(["docs/guide.md#colour", "docs/guide.md#washes", "docs/guide.md#colour-1"]));
    expect(ids.filter((i) => i.includes("not-a-heading"))).toEqual([]);
  });

  it("nests a section in the one above it", () => {
    const ins = page.links.filter((l) => l.relation === "in").map((l) => [l.from, l.to.value]);
    expect(ins).toEqual([
      ["docs/guide.md#colour", "docs/guide.md"],
      ["docs/guide.md#washes", "docs/guide.md#colour"],
      ["docs/guide.md#colour-1", "docs/guide.md"],
    ]);
  });

  it("gives a section its lines, its images and its links, and skips code", () => {
    const colour = page.entries.find((e) => e.id === "docs/guide.md#colour")!;
    // A section spans its subsections; its text is only its own.
    expect(colour.origin.lines).toEqual([5, 16]);
    expect(colour.text).toBe("Body of colour, per D-003.");
    const washes = page.entries.find((e) => e.id === "docs/guide.md#washes")!;
    expect(washes.media).toEqual([{ path: "img/wash.png", type: "image", alt: "a wash" }]);
    const mentions = page.links.filter((l) => l.relation === "mentions").map((l) => [l.from, l.to.value]);
    expect(mentions).toEqual([
      ["docs/guide.md", "I-01"],
      ["docs/guide.md#colour", "D-003"],
    ]);
  });
});

describe("registers", () => {
  const rules = rulesFor({ adapter: "register", kind: "inspiration", id: "I-\\d{2}", paths: [] });
  const page = readEntryPage(
    "docs/inspirations.md",
    lines(`
# Inspirations

## I-01 An Almanac

Text of the almanac.

## Later

| ID | Work | Year | Note |
|---|---|---|---|
| I-02 | A Print Series | 1971 | After I-01. |
`),
    rules,
    scan,
  );

  it("reads an entry from a heading and from a table row", () => {
    const [a, b] = page.entries.filter((e) => e.kind === "inspiration");
    expect(a).toMatchObject({ id: "I-01", title: "An Almanac", text: "Text of the almanac.", origin: { lines: [3, 5] } });
    expect(b).toMatchObject({ id: "I-02", title: "A Print Series", date: "1971", text: "- note: After I-01." });
  });

  it("puts each entry in its page and reads the row's links", () => {
    expect(page.links.map((l) => [l.from, l.relation, l.to.value])).toEqual([
      ["I-01", "in", "docs/inspirations.md"],
      ["I-02", "in", "docs/inspirations.md"],
      ["I-02", "mentions", "I-01"],
    ]);
  });

  it("titles the page from its first heading", () => {
    expect(page.entries.find((e) => e.kind === "file")?.title).toBe("Inspirations");
  });
});

describe("decision logs", () => {
  const rules = rulesFor({ adapter: "decision-log", id: "D-\\d{3}", paths: [], statuses: ["proposed", "accepted", "superseded"] });
  const page = readEntryPage(
    "docs/decisions.md",
    lines(`
# Decisions

### D-001 Plates at life size (accepted, 2026-11-01)

Drawn at life size. (take from I-03, An Atlas)

### D-002 — Flat pinning: superseded

Superseded by D-004.

**D-005 (proposed).** Night plates get a blue ground. See D-001.
Still part of D-005.

## Notes

Not part of any ruling: D-001.
`),
    rules,
    scan,
  );
  const byId = new Map(page.entries.map((e) => [e.id, e]));

  it("reads the status and date from the heading and leaves them out of the title", () => {
    expect(byId.get("D-001")).toMatchObject({ title: "Plates at life size", status: "accepted", date: "2026-11-01" });
    expect(byId.get("D-002")).toMatchObject({ title: "Flat pinning: superseded", status: "superseded" });
  });

  it("reads a bold-lead entry, titled by its first sentence", () => {
    expect(byId.get("D-005")).toMatchObject({
      title: "Night plates get a blue ground",
      status: "proposed",
      text: "Night plates get a blue ground. See D-001.\nStill part of D-005.",
    });
  });

  it("ends an entry at a heading that is not one", () => {
    expect(byId.get("D-005")!.origin.lines).toEqual([11, 12]);
    const fromNotes = page.links.filter((l) => l.evidence.line === 16);
    expect(fromNotes).toEqual([]);
  });

  it("reads tags and reversed phrases", () => {
    const rel = page.links.filter((l) => l.relation !== "in").map((l) => [l.from, l.relation, l.to.value]);
    expect(rel).toEqual([
      ["D-001", "take", "I-03"],
      ["D-004", "supersedes", "D-002"],
      ["D-005", "mentions", "D-001"],
    ]);
  });
});

describe("decision logs grouped by status", () => {
  const rules = rulesFor({ adapter: "decision-log", id: "D-\\d{3}", paths: [], statuses: ["ruled", "open", "rejected"] });
  const page = readEntryPage(
    "docs/decisions.md",
    lines(`
# Decisions

## Open

**D-101.** Lanterns on every plate? Still argued.

**D-102. RULED 2026-12-01 by the studio: the index is set in *small* capitals.** Done.

## Rejected

**D-103. A second wash.** It muddied the line.

## Notes

**D-104. No group above this one.**
`),
    rules,
    scan,
  );
  const byId = new Map(page.entries.map((e) => [e.id, e]));

  it("gives a ruling the status of the heading it sits under, unless its own lead names one", () => {
    expect(byId.get("D-101")?.status).toBe("open");
    expect(byId.get("D-102")?.status).toBe("ruled");
    expect(byId.get("D-103")?.status).toBe("rejected");
    expect(byId.get("D-104")?.status).toBeUndefined();
  });

  it("reads a bold lead with an italic inside it, and drops a status prefix from the title", () => {
    expect(byId.get("D-102")).toMatchObject({ title: "The index is set in small capitals", date: "2026-12-01", text: "Done." });
  });
});

describe("klin ledgers", () => {
  const records = [
    { id: "sketch", kind: "image", paths: ["art/sketch.svg"], source: { retrieved: "2026-11-02T10:00:00Z" }, notes: "Under D-001." },
    { id: "plate", kind: "image", paths: ["art/plate.svg"], source: { derived_from: "sketch" }, produced_by: { tool: "desk", version: "2" }, licence: { id: "CC0-1.0" } },
    { id: "wash", kind: "image", paths: ["art/wash.png"], produced_by: { model_id: "softwash", model_licence: "open" } },
  ];
  const text = `${records.map((r) => JSON.stringify(r)).join("\n")}\nnot json\n{"kind": "image"}\n`;
  const result = readLedgerFile("art/ledger.jsonl", text.split("\n"), scan, () => true);
  const byId = new Map(result.entries.map((e) => [e.id, e]));

  it("makes one asset per record, its paths as media", () => {
    expect(byId.get("sketch")).toMatchObject({ kind: "asset", status: "image", date: "2026-11-02", media: [{ path: "art/sketch.svg", type: "image" }] });
    expect(result.claims.get("art/plate.svg")).toBe("plate");
  });

  it("links derivatives and makers, and makes one entry per maker", () => {
    expect(result.links.map((l) => [l.from, l.relation, l.to.value])).toEqual([
      ["sketch", "mentions", "D-001"],
      ["plate", "derived-from", "sketch"],
      ["plate", "made-by", "maker:desk"],
      ["wash", "made-by", "maker:softwash"],
    ]);
    expect(byId.get("maker:softwash")).toMatchObject({ kind: "maker", title: "softwash", text: "- licence: open" });
    expect(byId.get("plate")!.text).toContain("licence: CC0-1.0");
  });

  it("reports bad lines instead of failing", () => {
    expect(result.problems).toEqual([expect.stringMatching(/:4: not JSON/), "art/ledger.jsonl:5: record has no id"]);
  });
});
