// The index over the demo project, end to end.

import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildGraph, entryPage } from "../src/graph.ts";
import { loadManifest } from "../src/manifest.ts";
import { Project } from "../src/project.ts";

export const DEMO = join(import.meta.dirname, "..", "demo");
const graph = buildGraph(new Project(DEMO), loadManifest(DEMO));
const has = (from: string, relation: string, to: string) =>
  graph.links.some((l) => l.from === from && l.relation === relation && l.to === to && l.resolved);

describe("the demo project", () => {
  it("reads every kind the first adapters make", () => {
    const counts: Record<string, number> = {};
    for (const e of graph.entries.values()) counts[e.kind] = (counts[e.kind] ?? 0) + 1;
    expect(counts).toMatchObject({ inspiration: 5, ruling: 6, brief: 4, asset: 4, maker: 3 });
    expect(counts.section).toBeGreaterThanOrEqual(8);
    expect(graph.problems).toEqual([]);
  });

  it("can walk from an asset back to the inspiration behind it", () => {
    // plate-01 was derived from its sketch, which was drawn under D-001,
    // which takes from I-03.
    expect(has("plate-01", "derived-from", "plate-01-sketch")).toBe(true);
    expect(has("plate-01-sketch", "mentions", "D-001")).toBe(true);
    expect(has("D-001", "take", "I-03")).toBe(true);
  });

  it("joins a ruling to the one it replaces, from either page", () => {
    const supersedes = graph.links.filter((l) => l.relation === "supersedes");
    expect(supersedes).toHaveLength(1);
    expect(supersedes[0]).toMatchObject({ from: "D-004", to: "D-002" });
    expect(supersedes[0]!.evidence.map((e) => e.file + ":" + e.line)).toEqual(["docs/decisions.md:15", "docs/decisions.md:24"]);
  });

  it("resolves a path to the asset that claims it, and a wikilink to a section", () => {
    expect(has("docs/plates.md#plate-1-the-ember-hawk", "mentions", "plate-01-sketch")).toBe(true);
    expect(has("D-005", "mentions", "docs/style.md#palette")).toBe(true);
    expect(has("docs/style.md#lettering", "mentions", "docs/plates.md#plate-2-the-fogwing")).toBe(true);
    expect(has("docs/style.md#pose", "shows", "plate-01")).toBe(true);
    expect(has("docs/plates.md#plate-2-the-fogwing", "mentions", "fogwing-model")).toBe(true);
  });

  it("keeps a link to an ID nothing defines, marked unresolved", () => {
    const dangling = graph.links.filter((l) => !l.resolved);
    expect(dangling.map((l) => [l.from, l.to])).toEqual([["D-005", "D-009"]]);
  });

  it("builds an entry page from both directions", () => {
    const page = entryPage(graph, "I-03")!;
    expect(page.entry.title).toBe("Atlas of Pale Wings");
    const incoming = page.links.filter((l) => l.direction === "in").map((l) => `${l.relation} ${l.other.id}`);
    expect(incoming).toEqual(expect.arrayContaining(["take D-001", "take D-002", "flip D-004"]));
    expect(page.links.find((l) => l.direction === "out")).toMatchObject({ relation: "in", other: { id: "docs/inspirations.md" } });
    expect(entryPage(graph, "D-999")).toBeNull();
  });
});
