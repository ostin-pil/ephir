import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { applyHandLink, parseHandLink, parseHandLinkChange, parseNote, setNote } from "../src/annotations.ts";
import { buildGraph, entryPage, withHandLinks } from "../src/graph.ts";
import { loadManifest } from "../src/manifest.ts";
import { Project } from "../src/project.ts";
import { trace } from "../src/trace.ts";

const DEMO = join(import.meta.dirname, "..", "demo");
const AT = "2026-12-19T10:00:00.000Z";

describe("notes", () => {
  it("reads a note record and refuses anything else", () => {
    expect(parseNote({ kind: "note", id: "D-001", text: "Ask about the fog.", at: AT })).toEqual({ kind: "note", id: "D-001", text: "Ask about the fog.", at: AT });
    expect(parseNote({ kind: "note", id: "D-001", text: "  ", at: AT })).toBeNull();
    expect(parseNote({ kind: "note", id: "", text: "x", at: AT })).toBeNull();
    expect(parseNote({ kind: "note", id: "D-001", text: "x", at: "yesterday" })).toBeNull();
    expect(parseNote({ kind: "link", id: "D-001", text: "x", at: AT })).toBeNull();
  });

  it("keeps one note an entry, sorted, and removes it when it is blanked", () => {
    let notes = setNote([], "I-03", "first", AT);
    notes = setNote(notes, "D-001", "second", AT);
    notes = setNote(notes, "I-03", "again", AT);
    expect(notes.map((n) => [n.id, n.text])).toEqual([["D-001", "second"], ["I-03", "again"]]);
    expect(setNote(notes, "D-001", "\n", AT).map((n) => n.id)).toEqual(["I-03"]);
  });
});

describe("hand links", () => {
  const link = { kind: "link", from: "B2", to: "I-04", relation: "take", reason: "The wing shape came from here.", at: AT };

  it("reads a link record, and refuses a loop, a bad relation or the page structure's `in`", () => {
    expect(parseHandLink(link)).toEqual(link);
    expect(parseHandLink({ ...link, to: "B2" })).toBeNull();
    expect(parseHandLink({ ...link, relation: "Takes From" })).toBeNull();
    expect(parseHandLink({ ...link, relation: "in" })).toBeNull();
    expect(parseHandLink({ ...link, reason: "x".repeat(3000) })).toBeNull();
  });

  it("reads a change from the page, trimming the reason, or a removal", () => {
    expect(parseHandLinkChange({ from: "B2", to: "I-04", relation: "take", reason: "  why  " })).toEqual({ from: "B2", to: "I-04", relation: "take", reason: "why" });
    expect(parseHandLinkChange({ from: "B2", to: "I-04", relation: "take" })).toMatchObject({ reason: "" });
    expect(parseHandLinkChange({ from: "B2", to: "I-04", relation: "take", remove: true })).toEqual({ from: "B2", to: "I-04", relation: "take", remove: true });
    expect(parseHandLinkChange({ from: "B2", relation: "take" })).toBeNull();
  });

  it("sets a link once by its ends and relation, and removes it", () => {
    let links = applyHandLink([], { from: "B2", to: "I-04", relation: "take", reason: "one" }, AT);
    links = applyHandLink(links, { from: "B2", to: "I-04", relation: "take", reason: "two" }, AT);
    links = applyHandLink(links, { from: "B1", to: "I-04", relation: "mentions", reason: "" }, AT);
    expect(links.map((l) => `${l.from} ${l.relation} ${l.to} ${l.reason}`)).toEqual(["B1 mentions I-04 ", "B2 take I-04 two"]);
    expect(applyHandLink(links, { from: "B2", to: "I-04", relation: "take", remove: true }, AT)).toHaveLength(1);
  });

  it("joins the graph as links stored by the app, which the entry page and the trace follow", () => {
    const project = new Project(DEMO);
    const read = buildGraph(project, loadManifest(DEMO));
    const records = [
      { kind: "link" as const, from: "B2", to: "I-04", relation: "take", reason: "The wing shape came from here.", at: AT },
      { kind: "link" as const, from: "B2", to: "I-99", relation: "mentions", reason: "", at: AT },
      { kind: "link" as const, from: "gone", to: "I-04", relation: "take", reason: "", at: AT },
    ];
    const graph = withHandLinks(read, records);
    expect(graph.links.length).toBe(read.links.length + 2);
    expect(read.outgoing.get("B2")!.some((l) => l.origin === "store")).toBe(false);

    const page = entryPage(graph, "B2")!;
    const hand = page.links.filter((l) => l.origin === "store");
    expect(hand.map((l) => [l.relation, l.direction, l.other.id, l.reason])).toEqual([
      ["take", "out", "I-04", "The wing shape came from here."],
      ["mentions", "out", "I-99", ""],
    ]);
    expect("missing" in hand[1]!.other).toBe(true);
    expect(entryPage(graph, "I-04")!.links.some((l) => l.origin === "store" && l.direction === "in" && l.other.id === "B2")).toBe(true);

    expect(trace(read, "B2")!.back.some((n) => n.id === "I-04")).toBe(false);
    expect(trace(graph, "B2")!.back.find((n) => n.id === "I-04")).toMatchObject({ step: 1 });
  });

  it("leaves the graph as it was when there are none", () => {
    const read = buildGraph(new Project(DEMO), loadManifest(DEMO));
    expect(withHandLinks(read, [])).toBe(read);
  });
});
