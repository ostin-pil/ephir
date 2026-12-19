// "Every write goes through one store module, which is the only code that
// opens a file for writing. A test walks every other module and fails if one
// does." (docs/design.md, "What the app writes")

import { globSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(import.meta.dirname, "..");
const WRITES =
  /\b(?:writeFile|writeFileSync|appendFile|appendFileSync|createWriteStream|mkdir|mkdirSync|mkdtemp|rm|rmSync|rmdir|unlink|unlinkSync|rename|renameSync|copyFile|copyFileSync|cp|cpSync|truncate|truncateSync|symlink|link|chmod|utimes)\(|\bopen(?:Sync)?\s*\([^)]*["'`](?:w|a|r\+)/;

describe("read-only", () => {
  const modules = globSync(["src/**/*.ts", "web/**/*.ts"], { cwd: ROOT }).map((p) => p.replaceAll("\\", "/"));

  it("finds the modules it checks", () => {
    expect(modules.length).toBeGreaterThan(5);
  });

  it("has no module outside src/store/ that writes a file", () => {
    const offenders = modules
      .filter((p) => !p.startsWith("src/store/"))
      .flatMap((p) =>
        readFileSync(join(ROOT, p), "utf8")
          .split(/\r?\n/)
          .map((line, i) => ({ line, at: `${p}:${i + 1}` }))
          .filter(({ line }) => !/^\s*(\/\/|\*)/.test(line) && WRITES.test(line))
          .map(({ at, line }) => `${at}: ${line.trim()}`),
      );
    expect(offenders).toEqual([]);
  });

  it("would catch a write", () => {
    expect(WRITES.test(`fs.writeFileSync("x", data)`)).toBe(true);
    expect(WRITES.test(`openSync(path, "w")`)).toBe(true);
    expect(WRITES.test(`readFileSync(path, "utf8")`)).toBe(false);
    // Prose that happens to contain a name is not a call.
    expect(WRITES.test(`title: "Show every link (L)"`)).toBe(false);
  });
});
