import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { canvasData } from "../src/canvas.ts";
import { type Graph, buildGraph } from "../src/graph.ts";
import { type Box, GROUP_GAP, KEEP_GONE_DAYS, type LaidRecord, type Layout, OFF_BOARD, layoutGraph, parseLaid } from "../src/layout.ts";
import { loadManifest } from "../src/manifest.ts";
import { handOf } from "../src/placement.ts";
import { Project } from "../src/project.ts";

const DEMO = join(import.meta.dirname, "..", "demo");
const build = () => buildGraph(new Project(DEMO), loadManifest(DEMO));
const graph = build();
const layout = layoutGraph(graph);

/** The graph as it was before some entries were written. */
const without = (g: Graph, gone: (id: string) => boolean): Graph => ({ ...g, entries: new Map([...g.entries].filter(([id]) => !gone(id))) });

const overlap = (a: Box, b: Box) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

describe("the grouped layout", () => {
  it("is the same every time, so nothing moves between loads", () => {
    expect(layoutGraph(build())).toEqual(layout);
  });

  it("makes each page a frame and puts every other entry on a card, but commits", () => {
    const frames = new Set(layout.frames.map((f) => f.id));
    expect(frames).toContain("docs/decisions.md");
    expect(frames).toContain("docs/style.md");
    const cards = new Set(layout.cards.map((c) => c.id));
    for (const [id, e] of graph.entries) {
      if (OFF_BOARD.has(e.kind)) expect(cards.has(id) || frames.has(id)).toBe(false);
      else expect(cards.has(id) !== frames.has(id)).toBe(true);
    }
  });

  it("puts a folder's session logs in one frame of their own", () => {
    const frame = layout.frames.find((f) => f.id === "sessions/")!;
    expect(frame.members).toBe(3);
    expect(frame.entry).toBeNull();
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

describe("the layout kept from last time", () => {
  const at = (l: Layout) => new Map([...l.cards, ...l.frames].map((b) => [b.id, [b.x, b.y]]));

  it("lays the same board from what it kept", () => {
    expect(layout.laid.length).toBe(layout.cards.length + layout.frames.length);
    expect(layoutGraph(graph, "shelf", undefined, layout.laid)).toEqual(layout);
  });

  it("puts a new card at the foot of a column and moves nothing else", () => {
    const before = layoutGraph(without(graph, (id) => id === "D-003"));
    const after = layoutGraph(graph, "shelf", undefined, before.laid);
    const now = at(after);
    for (const [id, xy] of at(before)) if (id !== "docs/decisions.md") expect(now.get(id), id).toEqual(xy);
    expect(now.get("docs/decisions.md")).toEqual(at(before).get("docs/decisions.md"));
    const added = after.cards.find((c) => c.id === "D-003")!;
    const column = after.cards.filter((c) => c.group === added.group && c.x === added.x && c.id !== added.id);
    for (const c of column) expect(added.y).toBeGreaterThan(c.y);
    for (const c of after.cards) if (c.id !== added.id) expect(overlap(c, added), c.id).toBe(false);
  });

  it("puts a new frame on a shelf below the board, clear of every other", () => {
    const style = (id: string) => id === "docs/style.md" || graph.entries.get(id)?.origin.file === "docs/style.md";
    const before = layoutGraph(without(graph, style));
    const after = layoutGraph(graph, "shelf", undefined, before.laid);
    const now = at(after);
    for (const [id, xy] of at(before)) expect(now.get(id), id).toEqual(xy);
    const added = after.frames.find((f) => f.id === "docs/style.md")!;
    for (const f of before.frames) expect(added.y).toBeGreaterThanOrEqual(f.y + f.h + GROUP_GAP);
    for (const [i, a] of after.frames.entries()) for (const b of after.frames.slice(i + 1)) expect(overlap(a, b)).toBe(false);
  });

  const DAY = 86_400_000;
  const today = new Date("2026-12-20T12:00:00Z");
  const later = (days: number) => new Date(today.getTime() + days * DAY);
  const inBriefs = (id: string) => id === "docs/briefs.md" || graph.entries.get(id)?.origin.file === "docs/briefs.md";
  const undated = (records: LaidRecord[]) => records.map(({ gone: _, ...r }) => r);

  it("keeps the place of a frame that has gone, and gives it back when it returns", () => {
    const gone = layoutGraph(without(graph, inBriefs), "shelf", undefined, layout.laid, today);
    expect(gone.frames.some((f) => f.id === "docs/briefs.md")).toBe(false);
    expect(undated(gone.laid)).toEqual(layout.laid);
    expect(layoutGraph(graph, "shelf", undefined, gone.laid, later(10))).toEqual(layout);
  });

  it("dates what has gone the first day it is missed, and forgets it after a while", () => {
    const gone = layoutGraph(without(graph, inBriefs), "shelf", undefined, layout.laid, today);
    const dated = gone.laid.filter((r) => r.gone);
    expect(dated.map((r) => r.id).sort()).toEqual(["B1", "B2", "B3", "B4", "docs/briefs.md"]);
    for (const r of dated) expect(r.gone).toBe("2026-12-20");
    // Missed again later, it keeps the day it was first missed.
    const still = layoutGraph(without(graph, inBriefs), "shelf", undefined, gone.laid, later(KEEP_GONE_DAYS));
    expect(still.laid).toEqual(gone.laid);
    const forgotten = layoutGraph(without(graph, inBriefs), "shelf", undefined, still.laid, later(KEEP_GONE_DAYS + 1));
    expect(forgotten.laid.some((r) => r.gone)).toBe(false);
    expect(forgotten.laid.length).toBe(layout.laid.length - dated.length);
    // Back after that, it is laid out as new: on a shelf below the board.
    const back = layoutGraph(graph, "shelf", undefined, forgotten.laid, later(KEEP_GONE_DAYS + 2));
    const briefs = back.frames.find((f) => f.id === "docs/briefs.md")!;
    for (const f of back.frames) if (f !== briefs) expect(briefs.y).toBeGreaterThan(f.y + f.h);
  });


  it("keeps where the layout put a frame, not where the owner moved it", () => {
    const f = layout.frames.find((x) => x.id === "docs/decisions.md")!;
    const moved = layoutGraph(graph, "shelf", handOf([{ kind: "frame", id: f.id, x: f.x + 900, y: f.y }]), layout.laid);
    expect(moved.frames.find((x) => x.id === f.id)!.x).toBe(f.x + 900);
    expect(moved.laid).toEqual(layout.laid);
  });

  it("reads only records it understands", () => {
    expect(parseLaid({ kind: "frame", id: "a.md", x: 1.4, y: -2, w: 300, h: 200 })).toEqual({ kind: "frame", id: "a.md", x: 1, y: -2, w: 300, h: 200 });
    expect(parseLaid({ kind: "card", id: "A-1", frame: "a.md", col: 1, seq: 4 })).toEqual({ kind: "card", id: "A-1", frame: "a.md", col: 1, seq: 4 });
    expect(parseLaid({ kind: "card", id: "A-1", frame: "a.md", col: -1, seq: 4 })).toBeNull();
    expect(parseLaid({ kind: "card", id: "A-1", frame: "a.md", col: 0.5, seq: 4 })).toBeNull();
    expect(parseLaid({ kind: "frame", id: "a.md", x: 0, y: 0 })).toBeNull();
    expect(parseLaid({ kind: "note", id: "a.md" })).toBeNull();
    expect(parseLaid({ kind: "card", id: "A-1", frame: "a.md", col: 0, seq: 0, gone: "2026-12-20" })).toEqual({ kind: "card", id: "A-1", frame: "a.md", col: 0, seq: 0, gone: "2026-12-20" });
    expect(parseLaid({ kind: "card", id: "A-1", frame: "a.md", col: 0, seq: 0, gone: "last week" })).toBeNull();
  });
});

describe("a frame that has grown", () => {
  const at = (l: Layout) => new Map(l.frames.map((f) => [f.id, { x: f.x, y: f.y }]));
  const original = at(layout);
  const LEDGER = "assets/ledger.jsonl";
  const ledger = layout.frames.find((f) => f.id === LEDGER)!;
  const isFrame = (r: LaidRecord): r is Extract<LaidRecord, { kind: "frame" }> => r.kind === "frame";

  /** The board as it was laid when the ledger was `by` shorter and every frame below its row sat `by` higher. */
  const shorter = (by: number): LaidRecord[] =>
    layout.laid.map((r) => {
      if (!isFrame(r)) return r;
      if (r.id === LEDGER) return { ...r, h: r.h - by };
      return r.y > ledger.y ? { ...r, y: r.y - by } : r;
    });

  const noOverlaps = (l: Layout) => {
    for (const [i, a] of l.frames.entries()) for (const b of l.frames.slice(i + 1)) expect(overlap(a, b), `${a.id} and ${b.id}`).toBe(false);
  };

  it("moves the frames below it down, keeping the gap they had", () => {
    const grown = layoutGraph(graph, "shelf", undefined, shorter(200));
    const now = at(grown);
    expect(now.get(LEDGER)).toEqual(original.get(LEDGER));
    // Under the ledger: moved down to the layout's gap below it.
    expect(now.get("docs/inspirations.md")!.y).toBe(ledger.y + ledger.h + GROUP_GAP);
    expect(now.get("docs/plates.md")!.y).toBe(ledger.y + ledger.h + GROUP_GAP);
    // Below a frame that moved: moved in turn, keeping its own gap.
    const inspirations = grown.frames.find((f) => f.id === "docs/inspirations.md")!;
    const sessionsBefore = shorter(200).find((r) => r.id === "sessions/" && isFrame(r)) as Box;
    const inspirationsBefore = shorter(200).find((r) => r.id === "docs/inspirations.md" && isFrame(r)) as Box;
    const gap = Math.min(GROUP_GAP, sessionsBefore.y - (inspirationsBefore.y + inspirationsBefore.h));
    expect(now.get("sessions/")!.y).toBe(inspirations.y + inspirations.h + gap);
    // Clear of the ledger's width: where they were.
    expect(now.get("docs/style.md")!.y).toBe(original.get("docs/style.md")!.y - 200);
    expect(now.get("README.md")!.y).toBe(original.get("README.md")!.y - 200);
    for (const id of ["docs/briefs.md", "docs/decisions.md"]) expect(now.get(id)).toEqual(original.get(id));
    noOverlaps(grown);
    // And what moved is kept, so it moves no further next time.
    expect(layoutGraph(graph, "shelf", undefined, grown.laid)).toEqual(grown);
  });

  it("moves nothing while the room below it is enough", () => {
    expect(at(layoutGraph(graph, "shelf", undefined, layout.laid.map((r) => (r.id === LEDGER && isFrame(r) ? { ...r, h: r.h - 60 } : r))))).toEqual(original);
  });

  it("moves the frames to its right across, keeping a narrower gap than the layout's", () => {
    const briefs = layout.frames.find((f) => f.id === "docs/briefs.md")!;
    const decisions = layout.frames.find((f) => f.id === "docs/decisions.md")!;
    const before = layout.laid.map((r) => {
      if (!isFrame(r)) return r;
      if (r.id === briefs.id) return { ...r, w: r.w - 100 };
      if (r.id === decisions.id) return { ...r, x: briefs.x + briefs.w - 100 + 20 };
      return r;
    });
    const grown = layoutGraph(graph, "shelf", undefined, before);
    expect(at(grown).get(decisions.id)).toEqual({ x: briefs.x + briefs.w + 20, y: decisions.y });
    noOverlaps(grown);
  });

  it("leaves a frame placed by hand where the owner put it", () => {
    const put = { x: 0, y: ledger.y + ledger.h - 200 + GROUP_GAP };
    const grown = layoutGraph(graph, "shelf", handOf([{ kind: "frame", id: "docs/inspirations.md", ...put }]), shorter(200));
    expect(at(grown).get("docs/inspirations.md")).toEqual(put);
    expect(at(grown).get("docs/plates.md")!.y).toBe(ledger.y + ledger.h + GROUP_GAP);
  });

  it("moves the place of a frame that has gone, so it comes back clear", () => {
    const inSessions = (id: string) => graph.entries.get(id)?.kind === "session";
    const grown = layoutGraph(without(graph, inSessions), "shelf", undefined, shorter(200));
    const kept = grown.laid.find((r) => r.id === "sessions/" && isFrame(r)) as Box & { gone: string };
    expect(kept.gone).toBeDefined();
    const was = shorter(200).find((r) => r.id === "sessions/" && isFrame(r)) as Box;
    expect(kept.y).toBeGreaterThan(was.y);
    const back = layoutGraph(graph, "shelf", undefined, grown.laid);
    expect(at(back).get("sessions/")).toEqual({ x: kept.x, y: kept.y });
    noOverlaps(back);
  });
});
