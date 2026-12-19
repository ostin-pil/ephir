// The model: everything is an entry or a link (docs/design.md, "The model").

/** The core kinds. A project's adapters may add more, so a kind is any string. */
export const CORE_KINDS = [
  "inspiration",
  "ruling",
  "section",
  "brief",
  "session",
  "asset",
  "commit",
  "file",
  "maker",
] as const;

export type Kind = string;

/** Where an entry was read from: a file and line range, or a ledger record. */
export interface Origin {
  /** Project-relative path, always with forward slashes. */
  file: string;
  /** First and last line, 1-based and inclusive. */
  lines?: [number, number];
  /** The record ID, for an entry read from a ledger. */
  record?: string;
}

export type MediaType = "image" | "model" | "other";

export interface Media {
  /** Project-relative path. */
  path: string;
  type: MediaType;
  alt?: string;
}

export interface Entry {
  id: string;
  kind: Kind;
  title: string;
  origin: Origin;
  /** Markdown, as read. */
  text: string;
  date?: string;
  status?: string;
  media: Media[];
}

/** One place a link was read: a file, a line and a short quote. */
export interface Evidence {
  file: string;
  line?: number;
  quote: string;
}

export interface Link {
  from: string;
  /** The target entry's ID. When nothing has that ID, `resolved` is false. */
  to: string;
  relation: string;
  evidence: Evidence[];
  /** Read from a source, or added by the owner and kept in the app's store. */
  origin: "source" | "store";
  resolved: boolean;
  /** For a link added by hand: why, and when. Its evidence is empty. */
  reason?: string;
  at?: string;
}

/**
 * What an adapter says a link points at, before the index resolves it. An ID
 * is a bare entry ID, a path is project-relative and may carry a `#heading`,
 * and a wiki target is whatever sat inside `[[ ]]`.
 */
export type Ref =
  | { type: "id"; value: string }
  | { type: "path"; value: string }
  | { type: "wiki"; value: string };

export interface RawLink {
  from: string;
  to: Ref;
  relation: string;
  evidence: Evidence;
}

/** What every adapter returns. */
export interface AdapterResult {
  entries: Entry[];
  links: RawLink[];
  /** Files the adapter read, so the Markdown adapter can leave them alone. */
  files: string[];
}

const IMAGE = new Set(["png", "jpg", "jpeg", "gif", "webp", "svg", "avif"]);
const MODEL = new Set(["glb", "gltf", "obj", "fbx", "stl", "ply"]);

export function mediaType(path: string): MediaType {
  const ext = path.toLowerCase().split(".").pop() ?? "";
  if (IMAGE.has(ext)) return "image";
  if (MODEL.has(ext)) return "model";
  return "other";
}
