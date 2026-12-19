// A project's manifest: which sources to read and the patterns they use. It is
// input like the rest of the project, so ephir reads it and never edits it.

import { readFileSync } from "node:fs";
import { join } from "node:path";

export interface TagRule {
  /** The word that opens the tag, as in `(take from I-03, A Film)`. */
  word: string;
  /** The relation the link gets. Defaults to the word. */
  relation?: string;
}

export interface PhraseRule {
  /** Words that come right before an ID, as in `supersedes D-002`. */
  phrase: string;
  relation: string;
  /** True when the ID named is the link's source, as in `superseded by D-005`. */
  reverse?: boolean;
}

interface SourceBase {
  /** Project-relative globs. `*` matches within a folder, `**` across folders. */
  paths: string[];
}

export interface MarkdownSource extends SourceBase {
  adapter: "markdown";
  /** Heading levels that make a section. Default: 1 to 3. */
  headingLevels?: number[];
}

export interface RegisterSource extends SourceBase {
  adapter: "register";
  /** The kind each entry gets, such as `inspiration` or `brief`. */
  kind: string;
  /** A regular expression for the entry IDs this register defines. */
  id: string;
}

export interface DecisionLogSource extends SourceBase {
  adapter: "decision-log";
  /** Default: `ruling`. */
  kind?: string;
  id: string;
  /** Words that mark a status when they appear in an entry's heading. */
  statuses?: string[];
}

export interface LedgerSource extends SourceBase {
  adapter: "klin-ledger";
}

export interface SessionLogSource extends SourceBase {
  adapter: "session-log";
}

/** git's history of the project. `paths`, when given, narrows it to those folders or files. */
export interface GitSource extends Partial<SourceBase> {
  adapter: "git";
  /** The newest commits read. Default: 2000. */
  limit?: number;
  /** How many commits back the timeline reads each register and decision log, for its status changes. Default: 500. */
  historyLimit?: number;
}

export type SourceConfig = MarkdownSource | RegisterSource | DecisionLogSource | LedgerSource | SessionLogSource | GitSource;

export interface Manifest {
  name: string;
  sources: SourceConfig[];
  tags: TagRule[];
  phrases: PhraseRule[];
}

export const MANIFEST_FILE = "ephir.json";

export const DEFAULT_TAGS: TagRule[] = [
  { word: "take" },
  { word: "flip" },
  { word: "leave-alone" },
];

export const DEFAULT_PHRASES: PhraseRule[] = [
  { phrase: "supersedes", relation: "supersedes" },
  { phrase: "superseded by", relation: "supersedes", reverse: true },
  { phrase: "replaces", relation: "supersedes" },
];

export const DEFAULT_STATUSES = [
  "proposed",
  "accepted",
  "ruled",
  "superseded",
  "rejected",
  "parked",
  "open",
  "done",
];

export class ManifestError extends Error {}

const ADAPTERS = new Set(["markdown", "register", "decision-log", "klin-ledger", "session-log", "git"]);

/** Read `ephir.json` from a project root and fill in the defaults. */
export function loadManifest(root: string, file = join(root, MANIFEST_FILE)): Manifest {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch (err) {
    throw new ManifestError(`cannot read ${file}: ${(err as Error).message}`);
  }
  return parseManifest(raw, file);
}

export function parseManifest(raw: unknown, file = MANIFEST_FILE): Manifest {
  if (!raw || typeof raw !== "object") throw new ManifestError(`${file}: not an object`);
  const obj = raw as Record<string, unknown>;
  const sources = obj.sources;
  if (!Array.isArray(sources) || sources.length === 0) {
    throw new ManifestError(`${file}: "sources" must be a non-empty list`);
  }
  sources.forEach((source: Record<string, unknown>, i) => {
    const where = `${file}: sources[${i}]`;
    if (!ADAPTERS.has(source.adapter as string)) {
      throw new ManifestError(`${where}: unknown adapter ${JSON.stringify(source.adapter)}`);
    }
    const pathsOptional = source.adapter === "git" && source.paths === undefined;
    if (!pathsOptional && (!Array.isArray(source.paths) || source.paths.length === 0)) {
      throw new ManifestError(`${where}: "paths" must be a non-empty list`);
    }
    if (source.adapter === "git") {
      for (const key of ["limit", "historyLimit"]) {
        const v = source[key];
        if (v !== undefined && !(Number.isInteger(v) && (v as number) > 0)) throw new ManifestError(`${where}: "${key}" must be a whole number above 0`);
      }
    }
    if (source.adapter === "register" || source.adapter === "decision-log") {
      if (typeof source.id !== "string") throw new ManifestError(`${where}: "id" pattern is required`);
      try {
        new RegExp(source.id);
      } catch {
        throw new ManifestError(`${where}: "id" is not a valid pattern`);
      }
    }
    if (source.adapter === "register" && typeof source.kind !== "string") {
      throw new ManifestError(`${where}: "kind" is required`);
    }
  });
  return {
    name: typeof obj.name === "string" ? obj.name : "project",
    sources: sources as SourceConfig[],
    tags: Array.isArray(obj.tags) ? (obj.tags as TagRule[]) : DEFAULT_TAGS,
    phrases: Array.isArray(obj.phrases) ? (obj.phrases as PhraseRule[]) : DEFAULT_PHRASES,
  };
}
