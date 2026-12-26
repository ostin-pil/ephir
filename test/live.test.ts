import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { CanvasData } from "../src/canvas.ts";
import { Index } from "../src/server/app.ts";
import { Store } from "../src/store/store.ts";
import { boardChange, sameBoard } from "../web/board.ts";

const DEMO = join(import.meta.dirname, "..", "demo");
const STORE = mkdtempSync(join(tmpdir(), "ephir-live-"));
afterAll(() => rmSync(STORE, { recursive: true, force: true }));

const board = (): CanvasData => structuredClone(new Index(DEMO, undefined, new Store(DEMO, STORE)).canvas());

describe("following a rebuild on the page", () => {
  it("takes new titles, statuses, places and links in place", () => {
    const a = board();
    const b = board();
    expect(sameBoard(a, b)).toBe(true);
    b.cards.title[0] = "A new title";
    b.cards.status[0] = "superseded";
    b.cards.x[0]! += 40;
    b.links = b.links.slice(3);
    b.frames[0]!.title = "Renamed";
    expect(sameBoard(a, b)).toBe(true);
  });

  it("asks for a refresh when cards come or go, and says how many", () => {
    const a = board();
    const b = board();
    const gone = board();
    for (const col of Object.values(gone.cards)) (col as unknown[]).pop();
    expect(sameBoard(a, gone)).toBe(false);
    expect(boardChange(a, gone)).toBe("1 gone");
    expect(boardChange(gone, a)).toBe("1 entry added");
    b.cards.id[0] = "D-998";
    b.cards.id[1] = "D-999";
    expect(boardChange(a, b)).toBe("2 entries added, 2 gone");
  });

  it("asks for a refresh when a picture changes, since its thumbnail is held by card", () => {
    const a = board();
    const b = board();
    const i = b.cards.key.findIndex((k) => k !== null);
    b.cards.key[i] = "another-version";
    expect(sameBoard(a, b)).toBe(false);
    expect(boardChange(a, b)).toBe("pictures changed");
    const c = board();
    c.cards.kind[0] = (c.cards.kind[0]! + 1) % c.kinds.length;
    expect(sameBoard(a, c)).toBe(false);
    expect(boardChange(a, c)).toBe("the board changed");
  });
});
