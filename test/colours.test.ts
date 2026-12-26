import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { KIND_ORDER } from "../web/kinds.ts";

// The palette lives in style.css alone, one light-dark() pair a line. These
// checks keep it readable, and keep the kinds apart for colour-blind readers,
// since far out on the canvas a kind's colour is all that tells it.

const css = readFileSync(join(import.meta.dirname, "..", "web", "style.css"), "utf8");
const pairs = new Map([...css.matchAll(/^\s*(--[\w-]+): light-dark\((#[0-9a-f]{6}), (#[0-9a-f]{6})\);/gm)].map((m) => [m[1]!, [m[2]!, m[3]!] as const]));
const THEMES = ["light", "dark"] as const;
const hex = (name: string, theme: (typeof THEMES)[number]) => {
  const pair = pairs.get(name);
  if (!pair) throw new Error(`style.css has no light-dark() pair for ${name}`);
  return pair[theme === "light" ? 0 : 1];
};

type RGB = [number, number, number];
const linear = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)) as RGB;
const luminance = (h: string) => { const [r, g, b] = linear(h); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const contrast = (a: string, b: string) => { const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p) as [number, number]; return (x + 0.05) / (y + 0.05); };

/** Machado, Oliveira and Fernandes (2009), at full severity, on linear RGB. */
const SIGHT: Record<string, number[][]> = {
  full: [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
  protanopia: [[0.152286, 1.052583, -0.204868], [0.114503, 0.786281, 0.099216], [-0.003882, -0.048116, 1.051998]],
  deuteranopia: [[0.367322, 0.860646, -0.227968], [0.280085, 0.672501, 0.047413], [-0.01182, 0.04294, 0.968881]],
  tritanopia: [[1.255528, -0.076749, -0.178779], [-0.078411, 0.930809, 0.147602], [0.004733, 0.691367, 0.3039]],
};
function oklab(rgb: number[]): RGB {
  const [r, g, b] = rgb.map((v) => Math.min(1, Math.max(0, v))) as RGB;
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}
const seen = (h: string, matrix: number[][]) => oklab(matrix.map((row) => row.reduce((sum, k, i) => sum + k * linear(h)[i]!, 0)));

describe("the palette", () => {
  it("gives every kind a fill, a pale and a tone", () => {
    for (const kind of [...KIND_ORDER, "other"]) for (const part of ["k", "p", "t"]) expect(pairs.has(`--${part}-${kind}`), `--${part}-${kind}`).toBe(true);
  });

  it.each(THEMES)("keeps text readable in the %s theme", (theme) => {
    const low: string[] = [];
    const check = (text: string, ground: string) => {
      const c = contrast(hex(text, theme), hex(ground, theme));
      if (c < 4.5) low.push(`${text} on ${ground}: ${c.toFixed(2)}`);
    };
    for (const ground of ["--bg", "--frame", "--panel", "--panel-2"]) for (const text of ["--ink", "--muted", "--bad"]) check(text, ground);
    check("--on-pill", "--pill");
    check("--on-fill", "--on-pill");
    for (const kind of [...KIND_ORDER, "other"]) {
      check("--on-fill", `--k-${kind}`);
      check("--ink", `--p-${kind}`);
      check("--muted", `--p-${kind}`);
      check(`--t-${kind}`, "--panel");
      check(`--t-${kind}`, `--p-${kind}`);
    }
    expect(low).toEqual([]);
  });

  it.each(Object.keys(SIGHT))("keeps the kinds on the canvas apart with %s sight", (sight) => {
    // Commits and files are greys by choice; a commit is never on the canvas.
    const kinds = KIND_ORDER.filter((k) => k !== "commit" && k !== "file");
    const close: string[] = [];
    kinds.forEach((a, i) => kinds.slice(i + 1).forEach((b) => {
      const [x, y] = [seen(hex(`--k-${a}`, "light"), SIGHT[sight]!), seen(hex(`--k-${b}`, "light"), SIGHT[sight]!)];
      const d = 100 * Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]);
      if (d < 8) close.push(`${a} and ${b}: ${d.toFixed(1)}`);
    }));
    expect(close).toEqual([]);
  });

  it("is the only place a colour is written, but for the renderer bench", () => {
    const stray = ["site", "canvas-view", "timeline-view", "model", "main", "grid-view", "table-view", "inspector", "entry-page"].filter((f) => /#[0-9a-f]{6}\b/i.test(readFileSync(join(import.meta.dirname, "..", "web", `${f}.ts`), "utf8")));
    expect(stray).toEqual([]);
  });
});
