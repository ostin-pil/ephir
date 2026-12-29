// Shared by every view: the project's summary, the entry list, and the small
// helpers that draw kinds, statuses and links the same way everywhere.

import type { Summary } from "../src/graph.ts";
import { KIND_ORDER } from "./kinds.ts";
import { colour } from "./theme.ts";

export { KIND_ORDER };

export interface ProjectInfo {
  name: string;
  builtAt: string;
  counts: Record<string, number>;
  links: number;
  unresolved: number;
  problems: string[];
  idPatterns: string[];
  /** Carried by every write, so only this page can write. */
  token: string;
  /** This run of the server, and how many of its rebuilds changed what the page shows (live.ts). */
  run: string;
  version: number;
}

/** What every view reads: loaded once, then shared. */
export const site = {
  info: null as unknown as ProjectInfo,
  entries: [] as Summary[],
  byId: new Map<string, Summary>(),
  idRegex: null as RegExp | null,
};

export async function loadSite() {
  const [info, entries] = await Promise.all([getJson<ProjectInfo>("/api/project"), getJson<Summary[]>("/api/entries")]);
  site.info = info;
  site.entries = entries;
  site.byId = new Map(entries.map((e) => [e.id, e]));
  site.idRegex = info.idPatterns.length
    ? new RegExp(`(?<![\\w-])(?:${info.idPatterns.map((p) => `(?:${p})`).join("|")})(?![\\w-])`, "g")
    : null;
}

/** How a relation reads from each end. Unknown relations fall back to their own name. */
export const RELATIONS: Record<string, [string, string]> = {
  take: ["Takes from", "Taken up by"],
  flip: ["Flips", "Flipped by"],
  "leave-alone": ["Leaves alone", "Left alone by"],
  supersedes: ["Supersedes", "Superseded by"],
  shows: ["Shows", "Shown in"],
  "derived-from": ["Derived from", "Source of"],
  "made-by": ["Made by", "Made"],
  mentions: ["Mentions", "Mentioned by"],
  in: ["Part of", "Contains"],
  touches: ["Touches", "Touched by"],
};
export const RELATION_ORDER = ["take", "flip", "leave-alone", "supersedes", "derived-from", "made-by", "shows", "mentions", "in", "touches"];
export const KIND_LABEL: Record<string, string> = {
  inspiration: "Inspirations",
  ruling: "Rulings",
  brief: "Briefs",
  section: "Sections",
  asset: "Assets",
  maker: "Makers",
  session: "Sessions",
  commit: "Commits",
  file: "Files",
};

export async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url);
  if (!res.ok && res.status !== 404) throw new Error(`${url}: ${res.status}`);
  return (await res.json()) as T;
}

// Tiny DOM helper: h("a", { href }, "text", child).
export type Child = Node | string | null | undefined | false;
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, ...children: Child[]) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  for (const c of children) if (c) el.append(c);
  return el;
}

export const entryHref = (id: string) => `#/e/${encodeURIComponent(id)}`;
export const mediaUrl = (path: string) => `/media/${path.split("/").map(encodeURIComponent).join("/")}`;

export function kindChip(kind: string) {
  return h("span", { class: `kind k-${cssKind(kind)}` }, kind);
}

export function cssKind(kind: string) {
  return KIND_ORDER.includes(kind) ? kind : "other";
}

export function statusPill(status?: string) {
  return status ? h("span", { class: `status s-${status.replace(/\W+/g, "-")}` }, status) : null;
}

/** What to show under a title: a section's page, a file's path, or an ID that says more than the title. */
export function subtitle(s: { id: string; kind: string; title: string }): string | null {
  if (s.kind === "section") return s.id.split("#")[0]!;
  if (s.id === s.title || s.id.endsWith(`:${s.title}`)) return null;
  return s.id;
}

export function rank(order: string[], key: string) {
  const i = order.indexOf(key);
  return i < 0 ? order.length : i;
}

/** A kind's colours, all from style.css: its fill when lit, the fill paled when not, and the hue as a line or text. */
export const kindFill = (kind: string) => colour(`--k-${cssKind(kind)}`);
export const kindPale = (kind: string) => colour(`--p-${cssKind(kind)}`);
export const kindTone = (kind: string) => colour(`--t-${cssKind(kind)}`);

const ICONS: Record<string, string> = {
  inspiration: "M7 1.5 8.4 5.6 12.5 7 8.4 8.4 7 12.5 5.6 8.4 1.5 7 5.6 5.6Z",
  ruling: "M2.5 2.5h9v9h-9zM4.8 7.2l1.6 1.6 3-3.3",
  brief: "M3 2.5h8v10H3zM5 1.5h4v2H5zM5 6.5h4M5 9h3",
  section: "M2.5 3.5h9M2.5 6h9M2.5 8.5h9M2.5 11h5",
  asset: "M1.5 2.5h11v9h-11zM1.5 9.5l3-3 3 3 2-2 3 3",
  session: "M7 1.8a5.2 5.2 0 1 0 0 10.4A5.2 5.2 0 0 0 7 1.8zM7 4v3.2l2 1.3",
  maker: "M7 4.6a2.4 2.4 0 1 0 0 4.8 2.4 2.4 0 0 0 0-4.8zM7 1.5v2M7 10.5v2M1.5 7h2M10.5 7h2M3.1 3.1l1.4 1.4M9.5 9.5l1.4 1.4M3.1 10.9l1.4-1.4M9.5 4.5l1.4-1.4",
  commit: "M1.5 7h3M9.5 7h3M7 4.8a2.2 2.2 0 1 0 0 4.4 2.2 2.2 0 0 0 0-4.4z",
  file: "M3 1.5h5l3 3v8H3zM8 1.5v3h3",
};

/** The kind's icon as an SVG path on a 14 by 14 box, for drawing on a canvas. */
export function kindIconPath(kind: string): string {
  return ICONS[kind] ?? ICONS.file!;
}

/** The kind's icon as inline SVG, in the kind's own tone, or in --icon where one is set round it. */
export function kindIcon(kind: string): SVGSVGElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 14 14");
  svg.setAttribute("width", "14");
  svg.setAttribute("height", "14");
  svg.setAttribute("aria-hidden", "true");
  svg.classList.add("icon");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", ICONS[kind] ?? ICONS.file!);
  path.setAttribute("fill", "none");
  path.style.stroke = `var(--icon, var(--t-${cssKind(kind)}))`;
  path.setAttribute("stroke-width", "1.4");
  path.setAttribute("stroke-linecap", "round");
  path.setAttribute("stroke-linejoin", "round");
  svg.append(path);
  return svg;
}
