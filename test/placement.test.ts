import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildGraph } from "../src/graph.ts";
import { layoutGraph } from "../src/layout.ts";
import { loadManifest } from "../src/manifest.ts";
import { type HandRecord, PAD, applyChanges, handOf, parseChange } from "../src/placement.ts";
import { Project } from "../src/project.ts";

const DEMO = join(import.meta.dirname, "..", "demo");
const graph = buildGraph(new Project(DEMO), loadManifest(DEMO));
const auto = layoutGraph(graph);
const frame = (layout: typeof auto, id: string) => layout.frames.find((f) => f.id === id)!;
const card = (layout: typeof auto, id: string) => layout.cards.find((c) => c.id === id)!;
const DECISIONS = card(auto, "D-004").group;

describe("hand placement", () => {
  it("moves a frame and every card in it by the same amount, and leaves the rest alone", () => {
    const before = frame(auto, DECISIONS);
    const placed = layoutGraph(graph, "shelf", handOf([{ kind: "frame", id: DECISIONS, x: before.x + 500, y: before.y - 300 }]));
    const after = frame(placed, DECISIONS);
    expect([after.x, after.y, after.w, after.h, after.hand]).toEqual([before.x + 500, before.y - 300, before.w, before.h, true]);
    for (const c of placed.cards) {
      const was = card(auto, c.id);
      const shift = c.group === DECISIONS ? [500, -300] : [0, 0];
      expect([c.x - was.x, c.y - was.y], c.id).toEqual(shift);
    }
  });

  it("puts a card at its offset from its frame's anchor, so it follows the frame", () => {
    const f = frame(auto, DECISIONS);
    const records: HandRecord[] = [
      { kind: "card", id: "D-004", frame: DECISIONS, dx: 40, dy: 400 },
      { kind: "frame", id: DECISIONS, x: f.x + 1000, y: f.y },
    ];
    const placed = layoutGraph(graph, "shelf", handOf(records));
    const c = card(placed, "D-004");
    expect([c.x, c.y, c.hand]).toEqual([f.x + 1000 + 40, f.y + 400, true]);
    expect(card(placed, "D-001").hand).toBe(false);
  });

  it("grows a frame to hold a card dragged outside it, keeping its anchor", () => {
    const f = frame(auto, DECISIONS);
    const placed = layoutGraph(graph, "shelf", handOf([{ kind: "card", id: "D-004", frame: DECISIONS, dx: f.w + 300, dy: -200 }]));
    const g = frame(placed, DECISIONS);
    const c = card(placed, "D-004");
    expect([g.ax, g.ay]).toEqual([f.x, f.y]);
    expect(g.x + g.w).toBe(c.x + c.w + PAD);
    expect(g.y).toBeLessThan(c.y);
    expect(placed.bounds.w).toBeGreaterThanOrEqual(auto.bounds.w);
  });

  it("ignores a card's placement once it is in another frame", () => {
    const placed = layoutGraph(graph, "shelf", handOf([{ kind: "card", id: "D-004", frame: "somewhere/else.md", dx: 0, dy: 0 }]));
    expect(card(placed, "D-004")).toEqual(card(auto, "D-004"));
  });

  it("keeps the last word on each frame or card, in one sorted order", () => {
    const records = applyChanges([], [
      { kind: "card", id: "b", frame: "f", dx: 1, dy: 2 },
      { kind: "frame", id: "f", x: 0, y: 0 },
      { kind: "card", id: "a", frame: "f", dx: 3, dy: 4 },
      { kind: "card", id: "b", frame: "f", dx: 5, dy: 6 },
    ]);
    expect(records.map((r) => `${r.kind}:${r.id}`)).toEqual(["frame:f", "card:a", "card:b"]);
    expect(records[2]).toMatchObject({ dx: 5, dy: 6 });
    expect(applyChanges(records, [{ kind: "card", id: "a", remove: true }]).map((r) => r.id)).toEqual(["f", "b"]);
  });

  it("reads only well-formed changes, rounding to whole units", () => {
    expect(parseChange({ kind: "frame", id: "f", x: 1.6, y: -2.2 })).toEqual({ kind: "frame", id: "f", x: 2, y: -2 });
    expect(parseChange({ kind: "card", id: "c", remove: true })).toEqual({ kind: "card", id: "c", remove: true });
    for (const bad of [null, "x", { kind: "frame", id: "f", x: "1", y: 0 }, { kind: "card", id: "c", dx: 1, dy: 1 }, { kind: "frame", id: "", x: 0, y: 0 }, { kind: "frame", id: "f", x: Infinity, y: 0 }, { kind: "group", id: "f", x: 0, y: 0 }]) {
      expect(parseChange(bad), JSON.stringify(bad)).toBeNull();
    }
  });
});
