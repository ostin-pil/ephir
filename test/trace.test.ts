// The trace over the demo project: back to what an entry came from, forward to
// what it led to.

import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildGraph } from "../src/graph.ts";
import { loadManifest } from "../src/manifest.ts";
import { Project } from "../src/project.ts";
import { type Trace, trace } from "../src/trace.ts";

const DEMO = join(import.meta.dirname, "..", "demo");
const graph = buildGraph(new Project(DEMO), loadManifest(DEMO));
const steps = (nodes: Trace["back"]) => Object.fromEntries(nodes.map((n) => [n.id, n.step]));

describe("the trace", () => {
  it("walks an asset back to the inspirations behind it", () => {
    const t = trace(graph, "plate-01")!;
    const back = steps(t.back);
    // plate-01 is derived from its sketch, drawn under D-001, which takes from I-03.
    expect(back).toMatchObject({ "plate-01-sketch": 1, "D-001": 2, "I-03": 3 });
    // It also names D-003 and B1 itself; D-003 takes from I-02.
    expect(back).toMatchObject({ "D-003": 1, B1: 1, "I-02": 2, "maker:inking-desk": 1 });
    expect(t.root).toMatchObject({ id: "plate-01", kind: "asset" });
  });

  it("walks an inspiration forward to the assets it shaped", () => {
    const forward = steps(trace(graph, "I-03")!.forward);
    expect(forward).toMatchObject({ "D-001": 1, "D-002": 1, "D-004": 1, "plate-01-sketch": 2, "plate-01": 3 });
    // D-004 flips I-03, and plate 2 and the fogwing model were made under D-004.
    expect(forward).toMatchObject({ "plate-02": 2, "fogwing-model": 2, B2: 2 });
  });

  it("keeps to the entry's own line, not its siblings", () => {
    // D-001 and D-002 both take from I-03, but neither comes from the other.
    const t = trace(graph, "D-001")!;
    expect(t.back.map((n) => n.id)).toEqual(["I-03"]);
    expect(t.forward.map((n) => n.id)).not.toContain("D-002");
  });

  it("puts the nearest first and leaves the root out", () => {
    const t = trace(graph, "plate-01")!;
    const order = t.back.map((n) => n.step);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(t.back.map((n) => n.id)).not.toContain("plate-01");
    expect(t.forward.map((n) => n.id)).not.toContain("plate-01");
  });

  it("does not follow a section into its page", () => {
    const t = trace(graph, "I-03")!;
    expect(t.back).toEqual([]);
    expect(t.links.some((l) => l.relation === "in")).toBe(false);
  });

  it("goes round a loop once and skips what nothing defines", () => {
    // D-005 mentions the palette section, which mentions D-005 back, and D-009, which nothing defines.
    const t = trace(graph, "D-005")!;
    const back = steps(t.back);
    expect(back).toMatchObject({ "I-04": 1, "docs/style.md#palette": 1 });
    expect(back).not.toHaveProperty("D-009");
    expect(back).not.toHaveProperty("D-005");
    expect(steps(t.forward)).toMatchObject({ "docs/style.md#palette": 1, B3: 1 });
  });

  it("reaches a section by a mention but does not walk on through it", () => {
    // The palette section also mentions D-003, but that is the page's link, not D-005's.
    expect(steps(trace(graph, "D-005")!.back)).not.toHaveProperty("D-003");
    // Lettering mentions plate 2's section, which mentions D-004: too far from D-004 to be its trace.
    expect(steps(trace(graph, "D-004")!.forward)).toMatchObject({ "docs/plates.md#plate-2-the-fogwing": 1 });
    expect(steps(trace(graph, "D-004")!.forward)).not.toHaveProperty("docs/style.md#lettering");
  });

  it("follows a mention between equals only from the root", () => {
    // B4 mentions D-006; D-006 mentions D-003 in passing and leaves I-05 alone by tag.
    const back = steps(trace(graph, "B4")!.back);
    expect(back).toEqual({ "D-006": 1, "I-05": 2 });
    // From D-006 itself, its own mention of D-003 counts.
    expect(steps(trace(graph, "D-006")!.back)).toMatchObject({ "D-003": 1, "I-02": 2, "I-05": 1 });
  });

  it("draws only links between entries on the trace, each once", () => {
    const t = trace(graph, "D-004")!;
    const on = new Set([t.root.id, ...t.back.map((n) => n.id), ...t.forward.map((n) => n.id)]);
    for (const l of t.links) {
      expect(on.has(l.from), l.from).toBe(true);
      expect(on.has(l.to), l.to).toBe(true);
    }
    const keys = t.links.map((l) => `${l.from} ${l.relation} ${l.to}`);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys).toContain("D-004 supersedes D-002");
  });

  it("answers null for an ID nothing defines", () => {
    expect(trace(graph, "D-009")).toBeNull();
  });
});
