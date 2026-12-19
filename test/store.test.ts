import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { Store, projectFolder, storeBase } from "../src/store/store.ts";

const base = mkdtempSync(join(tmpdir(), "ephir-store-"));
afterAll(() => rmSync(base, { recursive: true, force: true }));

describe("the store", () => {
  it("lives outside the project, in the user's local app data unless told otherwise", () => {
    expect(storeBase({ LOCALAPPDATA: "C:\\Users\\a\\AppData\\Local" }, "win32")).toBe(join("C:\\Users\\a\\AppData\\Local", "ephir"));
    expect(storeBase({ XDG_DATA_HOME: "/data" }, "linux")).toBe(join("/data", "ephir"));
    expect(storeBase({ EPHIR_STORE: base }, "linux")).toBe(base);
  });

  it("gives each project a folder named after it, kept apart by a hash of its path", () => {
    const a = projectFolder("/work/Fernhollow Guide");
    expect(a).toMatch(/^fernhollow-guide-[0-9a-f]{10}$/);
    expect(projectFolder("/work/Fernhollow Guide")).toBe(a);
    expect(projectFolder("/other/Fernhollow Guide")).not.toBe(a);
  });

  it("keeps a thumbnail by key and size, and says what its folder is", () => {
    const store = new Store("/work/fernhollow", base);
    expect(store.readThumb("abcdef0123456789", 64)).toBeNull();
    store.writeThumb("abcdef0123456789", 64, Buffer.from("webp bytes"));
    expect(store.readThumb("abcdef0123456789", 64)?.toString()).toBe("webp bytes");
    expect(store.readThumb("abcdef0123456789", 256)).toBeNull();
    expect(JSON.parse(readFileSync(join(store.dir, "project.json"), "utf8")).project).toContain("fernhollow");
  });

  it("refuses a key that is not plain hex, so no name can climb out of the cache", () => {
    const store = new Store("/work/fernhollow", base);
    expect(() => store.writeThumb("../../etc", 64, Buffer.from("x"))).toThrow();
    expect(() => store.readThumb("abc/def0123", 64)).toThrow();
    expect(() => store.writeThumb("abcdef0123456789", -1, Buffer.from("x"))).toThrow();
  });

  it("can drop its cache, which is made again on demand", () => {
    const store = new Store("/work/fernhollow", base);
    store.writeThumb("0123456789abcdef", 64, Buffer.from("x"));
    store.clearCache();
    expect(store.readThumb("0123456789abcdef", 64)).toBeNull();
    expect(existsSync(join(store.dir, "project.json"))).toBe(true);
  });
});
