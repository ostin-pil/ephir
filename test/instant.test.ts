import { describe, expect, it } from "vitest";
import { instant } from "../src/timeline.ts";

describe("instant", () => {
  it("reads a day, a month or a year alone as its midday in UTC", () => {
    expect(instant("1894-03-07")).toBe(Date.UTC(1894, 2, 7, 12));
    expect(instant("1894-03")).toBe(Date.UTC(1894, 2, 1, 12));
    expect(instant("1894")).toBe(Date.UTC(1894, 0, 1, 12));
  });
  it("keeps a full time as written", () => {
    expect(instant("2026-12-25T21:36:00Z")).toBe(Date.UTC(2026, 11, 25, 21, 36));
  });
});
