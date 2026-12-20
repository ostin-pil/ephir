// ephir's store: the only code that writes a file (docs/design.md, "What the
// app writes"; test/readonly.test.ts checks that nothing else does).
//
// It lives outside every project, one folder per project, so a project's
// checkout stays clean:
//
//   Windows   %LOCALAPPDATA%\ephir\<project>-<hash>\
//   macOS     ~/Library/Application Support/ephir/<project>-<hash>/
//   others    $XDG_DATA_HOME/ephir/<project>-<hash>/ (~/.local/share)
//
// EPHIR_STORE, or the server's --store option, puts it elsewhere. <hash> is of
// the project's absolute path, so two checkouts of one project keep apart.
//
// It holds the owner's own data, one record a line, in files sorted so they
// diff cleanly: placement.jsonl, where frames and cards were put by hand
// (src/placement.ts), and notes.jsonl and links.jsonl, the owner's notes on
// entries and the links they added by hand (src/annotations.ts). Next to
// those is layout.jsonl, where the automatic layout put everything the last
// time, so it stays put as the project grows (src/layout.ts), and seen.jsonl,
// when ephir first saw each entry and each change of its status, which dates
// what git cannot (src/seen.ts). It also holds a
// cache: thumbnails of the project's media, made once and kept by key
// (cache/thumbs/), which can be deleted at any time and is made again on demand.

import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { type HandLinkRecord, type NoteRecord, parseHandLink, parseNote, sortHandLinks, sortNotes } from "../annotations.ts";
import { type LaidRecord, parseLaid } from "../layout.ts";
import { type HandRecord, parseRecord, sortRecords } from "../placement.ts";
import { type SeenRecord, parseSeen, sortSeen } from "../seen.ts";

/** The folder that holds every project's store. */
export function storeBase(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  if (env.EPHIR_STORE) return resolve(env.EPHIR_STORE);
  if (platform === "win32") return join(env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local"), "ephir");
  if (platform === "darwin") return join(homedir(), "Library", "Application Support", "ephir");
  return join(env.XDG_DATA_HOME ?? join(homedir(), ".local", "share"), "ephir");
}

/** The folder name for one project: its folder's name, made safe, and a hash of its path. */
export function projectFolder(root: string): string {
  const abs = resolve(root);
  const name = basename(abs).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "project";
  const hash = createHash("sha256").update(abs.toLowerCase()).digest("hex").slice(0, 10);
  return `${name}-${hash}`;
}

/** Keys are hex, made by the server; anything else never reaches a path. */
const KEY = /^[0-9a-f]{8,64}$/;

export class Store {
  /** This project's folder in the store. */
  readonly dir: string;
  readonly root: string;

  constructor(projectRoot: string, base = storeBase()) {
    this.root = resolve(projectRoot);
    this.dir = join(base, projectFolder(this.root));
  }

  private thumbFile(key: string, size: number): string {
    if (!KEY.test(key) || !Number.isInteger(size) || size <= 0) throw new Error(`not a thumbnail key: ${key} at ${size}`);
    return join(this.dir, "cache", "thumbs", key.slice(0, 2), `${key}-${size}.webp`);
  }

  readThumb(key: string, size: number): Buffer | null {
    const file = this.thumbFile(key, size);
    return existsSync(file) ? readFileSync(file) : null;
  }

  /** Writes a thumbnail whole or not at all: to a temporary file, then renamed into place. */
  writeThumb(key: string, size: number, data: Buffer) {
    const file = this.thumbFile(key, size);
    this.ensure(join(file, ".."));
    try {
      this.writeWhole(file, data);
    } catch (err) {
      // Another request made the same thumbnail first; theirs is as good.
      if (!existsSync(file)) throw err;
    }
  }

  /** Writes a file whole or not at all: to a temporary file, then renamed into place. */
  private writeWhole(file: string, data: string | Buffer) {
    const tmp = `${file}.${randomBytes(4).toString("hex")}.tmp`;
    writeFileSync(tmp, data);
    try {
      renameSync(tmp, file);
    } catch (err) {
      rmSync(tmp, { force: true });
      throw err;
    }
  }

  /** Where frames and cards were put by hand, and how many lines could not be read. */
  readPlacement(): { records: HandRecord[]; unreadable: number } {
    return this.readRecords("placement.jsonl", parseRecord, sortRecords);
  }

  /** Replaces the placement file whole, sorted, one record a line. */
  writePlacement(records: HandRecord[]) {
    this.writeRecords("placement.jsonl", sortRecords([...records]));
  }

  /** Where the automatic layout put frames and cards the last time, and how many lines could not be read. */
  readLayout(): { records: LaidRecord[]; unreadable: number } {
    return this.readRecords("layout.jsonl", parseLaid, sortRecords);
  }

  /** Replaces the layout file whole, sorted, one record a line. */
  writeLayout(records: LaidRecord[]) {
    this.writeRecords("layout.jsonl", sortRecords([...records]));
  }

  /** The owner's notes, one per entry, and how many lines could not be read. */
  readNotes(): { records: NoteRecord[]; unreadable: number } {
    return this.readRecords("notes.jsonl", parseNote, sortNotes);
  }

  writeNotes(records: NoteRecord[]) {
    this.writeRecords("notes.jsonl", sortNotes([...records]));
  }

  /** The links the owner added by hand, and how many lines could not be read. */
  readHandLinks(): { records: HandLinkRecord[]; unreadable: number } {
    return this.readRecords("links.jsonl", parseHandLink, sortHandLinks);
  }

  writeHandLinks(records: HandLinkRecord[]) {
    this.writeRecords("links.jsonl", sortHandLinks([...records]));
  }

  /** What ephir has seen of the project's entries: when each came, and when its status changed. */
  readSeen(): { records: SeenRecord[]; unreadable: number } {
    return this.readRecords("seen.jsonl", parseSeen, sortSeen);
  }

  writeSeen(records: SeenRecord[]) {
    this.writeRecords("seen.jsonl", sortSeen([...records]));
  }

  private readRecords<T>(name: string, parse: (value: unknown) => T | null, sort: (records: T[]) => T[]): { records: T[]; unreadable: number } {
    const file = join(this.dir, name);
    if (!existsSync(file)) return { records: [], unreadable: 0 };
    const records: T[] = [];
    let unreadable = 0;
    for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
      if (!line.trim()) continue;
      let record: T | null = null;
      try {
        record = parse(JSON.parse(line));
      } catch {
        // counted below
      }
      if (record) records.push(record);
      else unreadable++;
    }
    return { records: sort(records), unreadable };
  }

  /** Replaces a record file whole, one record a line, in the order given. */
  private writeRecords(name: string, records: unknown[]) {
    this.ensure(this.dir);
    const text = records.map((r) => JSON.stringify(r)).join("\n");
    this.writeWhole(join(this.dir, name), text ? `${text}\n` : "");
  }

  /** Deletes the cache; it is made again on demand. */
  clearCache() {
    rmSync(join(this.dir, "cache"), { recursive: true, force: true });
  }

  private ensure(dir: string) {
    if (existsSync(dir)) return;
    mkdirSync(dir, { recursive: true });
    // Say what the folder is, once, for anyone who finds it.
    const about = join(this.dir, "project.json");
    if (!existsSync(about)) writeFileSync(about, `${JSON.stringify({ project: this.root, made: new Date().toISOString() }, null, 2)}\n`);
  }
}
