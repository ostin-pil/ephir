import { describe, expect, it } from "vitest";
import { distanceOf, folderOf, placesOf, spread } from "../web/places.ts";

const frame = (id: string, x: number, y: number, w = 100, h = 80, title = id) => ({ id, title, x, y, w, h });

describe("folderOf", () => {
  it("gives the folder a page sits in", () => {
    expect(folderOf("docs/guide/maps/page-1.md")).toBe("docs/guide/maps/");
    expect(folderOf("notes.md")).toBe("");
  });
  it("puts a folder of session logs in its parent", () => {
    expect(folderOf("logs/sessions/")).toBe("logs/");
    expect(folderOf("sessions/")).toBe("");
  });
});

describe("placesOf", () => {
  const frames = [
    frame("guide/maps/a.md", 0, 0),
    frame("guide/maps/b.md", 120, 0),
    frame("guide/maps/c.md", 0, 200, 100, 60),
    frame("guide/inks/a.md", 240, 0),
    frame("guide/inks/b.md", 360, 0),
    frame("briefs.md", 0, 400, 300, 200, "Briefs"),
  ];

  it("names a folder of enough pages once, and the rest page by page", () => {
    const places = placesOf(frames);
    // Top to bottom, then left to right.
    expect(places.map((p) => p.name)).toEqual(["maps", "guide/inks/a.md", "guide/inks/b.md", "Briefs"]);
    const maps = places.find((p) => p.name === "maps")!;
    expect(maps.frames).toEqual([0, 1, 2]);
    expect(maps.box).toEqual({ x: 0, y: 0, w: 220, h: 260 });
    // A folder of two is not a place: its pages are named alone, by title.
    expect(places.filter((p) => p.folder.startsWith("guide/inks/")).map((p) => p.folder)).toEqual(["guide/inks/a.md", "guide/inks/b.md"]);
  });

  it("puts a folder's name at the middle of its widest row", () => {
    const maps = placesOf(frames).find((p) => p.name === "maps")!;
    expect(maps.y).toBe(40);
  });

  it("takes only the frames asked for, so a folder can drop below a place", () => {
    const places = placesOf(frames, (i) => i !== 2);
    expect(places.some((p) => p.name === "maps")).toBe(false);
    expect(places.map((p) => p.folder)).toContain("guide/maps/a.md");
    expect(places.map((p) => p.folder)).not.toContain("guide/maps/c.md");
  });

  it("tells two folders of one name apart by their paths", () => {
    const twin = [0, 1, 2].flatMap((k) => [frame(`a/x/${k}.md`, k * 120, 0), frame(`b/x/${k}.md`, k * 120, 300)]);
    expect(placesOf(twin).map((p) => p.name)).toEqual(["a/x", "b/x"]);
  });
});

describe("spread", () => {
  it("moves names down only as far as they must go", () => {
    expect(spread([0, 10, 100, 5], 20)).toEqual([0, 40, 100, 20]);
  });
});

describe("distanceOf", () => {
  it("reads the distance off how wide a card is on screen", () => {
    expect(distanceOf(10, 18, 56)).toBe("project");
    expect(distanceOf(18, 18, 56)).toBe("pages");
    expect(distanceOf(56, 18, 56)).toBe("entries");
  });
});
