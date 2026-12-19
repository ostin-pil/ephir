import { describe, expect, it } from "vitest";
import { DEFAULT_PHRASES, DEFAULT_TAGS } from "../src/manifest.ts";
import { type ScanContext, idPattern, quote, resolvePath, scanLine, slug } from "../src/scan.ts";

const files = new Set(["assets/a.svg", "docs/style.md"]);
const ctx = (from = "D-010", file = "docs/decisions.md"): ScanContext => ({
  from,
  file,
  ids: new RegExp(idPattern(["D-\\d{3}", "I-\\d{2}", "B\\d+"])!),
  tags: DEFAULT_TAGS,
  phrases: DEFAULT_PHRASES,
  exists: (p) => files.has(p),
});

const brief = (line: string, c = ctx()) => scanLine(line, 1, c).map((l) => [l.from, l.relation, l.to.type, l.to.value]);

describe("scanLine", () => {
  it("reads a bare ID as a mention", () => {
    expect(brief("See D-003 and I-02.")).toEqual([
      ["D-010", "mentions", "id", "D-003"],
      ["D-010", "mentions", "id", "I-02"],
    ]);
  });

  it("does not read part of a longer word as an ID", () => {
    expect(brief("XD-003, D-0031, ID-003x, B12a")).toEqual([]);
  });

  it("reads a tag once, as its relation and not also as a mention", () => {
    expect(brief("(take from I-03, Atlas of Pale Wings) and (flip I-01) (leave-alone I-05)")).toEqual([
      ["D-010", "take", "id", "I-03"],
      ["D-010", "flip", "id", "I-01"],
      ["D-010", "leave-alone", "id", "I-05"],
    ]);
  });

  it("reads a tag that wraps onto the next line", () => {
    expect(brief("Colour goes on once. (take from I-02,")).toEqual([["D-010", "take", "id", "I-02"]]);
  });

  it("matches tag words in any case but IDs exactly", () => {
    expect(brief("(Take from I-03) (take from i-03)")).toEqual([["D-010", "take", "id", "I-03"]]);
  });

  it("reads phrases in both directions", () => {
    expect(brief("Supersedes D-002.")).toEqual([["D-010", "supersedes", "id", "D-002"]]);
    expect(brief("Superseded by D-004 once inked.")).toEqual([["D-004", "supersedes", "id", "D-010"]]);
  });

  it("reads wikilinks with and without display text", () => {
    expect(brief("See [[style#Palette]] and [[I-04|the prints]].")).toEqual([
      ["D-010", "mentions", "wiki", "style#Palette"],
      ["D-010", "mentions", "wiki", "I-04"],
    ]);
  });

  it("resolves Markdown links against the file, and skips images and URLs", () => {
    expect(brief("[guide](style.md#palette) ![x](../assets/a.svg) [web](https://example.com)")).toEqual([
      ["D-010", "mentions", "path", "docs/style.md#palette"],
    ]);
  });

  it("reads a path only when the file exists", () => {
    expect(brief("Made into `assets/a.svg`, not assets/missing.svg.")).toEqual([["D-010", "mentions", "path", "assets/a.svg"]]);
  });

  it("drops a link from an entry to itself", () => {
    expect(brief("D-010 stands.", ctx("D-010"))).toEqual([]);
  });

  it("records where each link was read", () => {
    const [link] = scanLine("  See D-003.  ", 7, ctx());
    expect(link!.evidence).toEqual({ file: "docs/decisions.md", line: 7, quote: "See D-003." });
  });
});

describe("helpers", () => {
  it("keeps paths inside the project", () => {
    expect(resolvePath("docs/a.md", "../b.md#x")).toBe("b.md#x");
    expect(resolvePath("docs/a.md", "#x")).toBe("docs/a.md#x");
    expect(resolvePath("docs/a.md", "../../secret.md")).toBeNull();
  });

  it("makes GitHub-style anchors", () => {
    expect(slug("Plate 1, the ember hawk")).toBe("plate-1-the-ember-hawk");
    expect(slug("`Wash` colours (draft)")).toBe("wash-colours-draft");
  });

  it("quotes around the match in a long line", () => {
    const line = `${"a ".repeat(150)}D-003${" b".repeat(150)}`;
    const q = quote(line, line.indexOf("D-003"));
    expect(q).toContain("D-003");
    expect(q.length).toBeLessThanOrEqual(162);
  });
});
