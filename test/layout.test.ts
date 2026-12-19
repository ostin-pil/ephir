import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { canvasData } from "../src/canvas.ts";
import { buildGraph } from "../src/graph.ts";
import { type Box, layoutGraph } from "../src/layout.ts";
import { loadManifest } from "../src/manifest.ts";
import { Project } from "../src/project.ts";

const DEMO = join(import.meta.dirname, "..", "demo");
const build = () => buildGraph(new Project(DEMO), loadManifest(DEMO));
const graph = build();
const layout = layoutGraph(graph);

const overlap = (a: Box, b: Box) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

describe("the grouped layout", () => {
  it("is the same every time, so nothing moves between loads", () => {
    expect(layoutGraph(build())).toEqual(layout);
  });

  it("makes each page a frame and puts every other entry on a card", () => {
    const frames = new Set(layout.frames.map((f) => f.id));
    expect(frames).toContain("docs/decisions.md");
    expect(frames).toContain("docs/style.md");
    const cards = new Set(layout.cards.map((c) => c.id));
    for (const id of graph.entries.keys()) expect(cards.has(id) !== frames.has(id)).toBe(true);
  });

  it("keeps a frame's cards in source order and inside the frame", () => {
    const decisions = layout.cards.filter((c) => c.group === "docs/decisions.md").map((c) => c.id);
    expect(decisions).toEqual(["D-001", "D-002", "D-003", "D-004", "D-005", "D-006"]);
    for (const c of layout.cards) {
      const f = layout.frames.find((x) => x.id === c.group)!;
      expect(c.x >= f.x && c.y >= f.y && c.x + c.w <= f.x + f.w && c.y + c.h <= f.y + f.h).toBe(true);
    }
  });

  it("lets no two frames and no two cards overlap", () => {
    for (const [i, a] of layout.frames.entries()) for (const b of layout.frames.slice(i + 1)) expect(overlap(a, b)).toBe(false);
    for (const [i, a] of layout.cards.entries()) for (const b of layout.cards.slice(i + 1)) expect(overlap(a, b), `${a.id} and ${b.id}`).toBe(false);
  });

  it("gives a card with a picture room for it", () => {
    const plate = layout.cards.find((c) => c.id === "plate-01")!;
    const ruling = layout.cards.find((c) => c.id === "D-001")!;
    expect(plate.h).toBeGreaterThan(ruling.h);
  });
});

describe("the canvas payload", () => {
  const data = canvasData(graph, layout);

  it("lists every card in columns of the same length", () => {
    const n = data.cards.id.length;
    expect(n).toBe(layout.cards.length);
    for (const column of Object.values(data.cards)) expect(column).toHaveLength(n);
    expect(data.kinds).toEqual(expect.arrayContaining(["inspiration", "ruling", "asset"]));
  });

  it("names each card's first picture and first model, so the canvas can draw a still of a model", () => {
    const at = (id: string) => data.cards.id.indexOf(id);
    const model = at("fogwing-model");
    expect(data.cards.model[model]).toBe("assets/models/fogwing.glb");
    expect(data.cards.thumb[model]).toBeNull();
    expect(data.cards.thumb[at("plate-01")]).toMatch(/\.svg$/);
    expect(data.cards.model[at("D-001")]).toBeNull();
  });

  it("encodes links as triples of card or frame and relation, leaving out `in`", () => {
    expect(data.links.length % 3).toBe(0);
    expect(data.relations).not.toContain("in");
    for (let k = 0; k < data.links.length; k += 3) {
      for (const end of [data.links[k]!, data.links[k + 1]!]) {
        if (end >= 0) expect(end).toBeLessThan(data.cards.id.length);
        else expect(-end - 1).toBeLessThan(data.frames.length);
      }
      expect(data.relations[data.links[k + 2]!]).toBeDefined();
    }
    const i = (id: string) => data.cards.id.indexOf(id);
    const has = (a: string, rel: string, b: string) => {
      for (let k = 0; k < data.links.length; k += 3) {
        if (data.links[k] === i(a) && data.links[k + 1] === i(b) && data.relations[data.links[k + 2]!] === rel) return true;
      }
      return false;
    };
    expect(has("D-001", "take", "I-03")).toBe(true);
    expect(has("plate-01", "derived-from", "plate-01-sketch")).toBe(true);
  });

  it("points a link to a page at the page's frame", () => {
    const frame = data.frames.findIndex((f) => f.id === "docs/style.md");
    let found = false;
    for (let k = 0; k < data.links.length; k += 3) if (data.links[k + 1] === -(frame + 1)) found = true;
    expect(found).toBe(true);
  });
});
