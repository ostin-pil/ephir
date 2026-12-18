// The page: an index of every entry, and the entry page, the view the others
// will open. Everything on an entry page that names another entry is a link.

import DOMPurify from "dompurify";
import { marked } from "marked";
import type { EntryPage, LinkView, Summary } from "../src/graph.ts";
import type { Entry, Evidence } from "../src/model.ts";
import { slug } from "../src/slug.ts";
import "./style.css";

interface ProjectInfo {
  name: string;
  builtAt: string;
  counts: Record<string, number>;
  links: number;
  unresolved: number;
  problems: string[];
  idPatterns: string[];
}

/** How a relation reads from each end. Unknown relations fall back to their own name. */
const RELATIONS: Record<string, [string, string]> = {
  take: ["Takes from", "Taken up by"],
  flip: ["Flips", "Flipped by"],
  "leave-alone": ["Leaves alone", "Left alone by"],
  supersedes: ["Supersedes", "Superseded by"],
  shows: ["Shows", "Shown in"],
  "derived-from": ["Derived from", "Source of"],
  "made-by": ["Made by", "Made"],
  mentions: ["Mentions", "Mentioned by"],
  in: ["Part of", "Contains"],
};
const RELATION_ORDER = ["take", "flip", "leave-alone", "supersedes", "derived-from", "made-by", "shows", "mentions", "in"];
const KIND_ORDER = ["inspiration", "ruling", "brief", "section", "asset", "maker", "session", "commit", "file"];
const KIND_LABEL: Record<string, string> = {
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

const view = document.getElementById("view")!;
const q = document.getElementById("q") as HTMLInputElement;

let info: ProjectInfo;
let entries: Summary[] = [];
let byId = new Map<string, Summary>();
let idRegex: RegExp | null = null;

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url);
  if (!res.ok && res.status !== 404) throw new Error(`${url}: ${res.status}`);
  return (await res.json()) as T;
}

async function load() {
  [info, entries] = await Promise.all([getJson<ProjectInfo>("/api/project"), getJson<Summary[]>("/api/entries")]);
  byId = new Map(entries.map((e) => [e.id, e]));
  idRegex = info.idPatterns.length
    ? new RegExp(`(?<![\\w-])(?:${info.idPatterns.map((p) => `(?:${p})`).join("|")})(?![\\w-])`, "g")
    : null;
  document.getElementById("project-name")!.textContent = info.name;
  document.title = `${info.name} · ephir`;
}

// Tiny DOM helper: h("a", { href }, "text", child).
type Child = Node | string | null | undefined | false;
function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, ...children: Child[]) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  for (const c of children) if (c) el.append(c);
  return el;
}

export const entryHref = (id: string) => `#/e/${encodeURIComponent(id)}`;
const mediaUrl = (path: string) => `/media/${path.split("/").map(encodeURIComponent).join("/")}`;

function kindChip(kind: string) {
  return h("span", { class: `kind k-${cssKind(kind)}` }, kind);
}

function cssKind(kind: string) {
  return KIND_ORDER.includes(kind) ? kind : "other";
}

function statusPill(status?: string) {
  return status ? h("span", { class: `status s-${status.replace(/\W+/g, "-")}` }, status) : null;
}

/** What to show under a title: a section's page, a file's path, or an ID that says more than the title. */
function subtitle(s: { id: string; kind: string; title: string }): string | null {
  if (s.kind === "section") return s.id.split("#")[0]!;
  if (s.id === s.title || s.id.endsWith(`:${s.title}`)) return null;
  return s.id;
}

function entryCard(s: Summary) {
  const sub = subtitle(s);
  return h(
    "a",
    { class: `card k-${cssKind(s.kind)}`, href: entryHref(s.id) },
    s.thumb
      ? h("img", { class: "thumb", src: mediaUrl(s.thumb), alt: "", loading: "lazy" })
      : s.model ? h("span", { class: "thumb thumb-model", "aria-hidden": "true" }, "3D") : null,
    h("span", { class: "card-body" },
      h("span", { class: "card-title" }, s.title),
      h("span", { class: "card-meta" }, sub ? h("code", {}, sub) : null, statusPill(s.status), s.date ? h("span", { class: "date" }, s.date) : null),
    ),
  );
}

// The index.

function renderHome(filter: string) {
  const needle = filter.trim().toLowerCase();
  const shown = needle
    ? entries.filter((e) => e.title.toLowerCase().includes(needle) || e.id.toLowerCase().includes(needle))
    : entries;
  const kinds = [...new Set(shown.map((e) => e.kind))].sort((a, b) => rank(KIND_ORDER, a) - rank(KIND_ORDER, b));

  const stats = Object.entries(info.counts)
    .sort(([a], [b]) => rank(KIND_ORDER, a) - rank(KIND_ORDER, b))
    .map(([kind, n]) => h("li", {}, h("strong", {}, String(n)), ` ${n === 1 ? kind : (KIND_LABEL[kind] ?? kind).toLowerCase()}`));

  const parts: Child[] = [
    h("section", { class: "home-head" },
      h("h1", {}, info.name),
      h("ul", { class: "stats" }, ...stats, h("li", {}, h("strong", {}, String(info.links)), " links")),
      info.unresolved ? h("p", { class: "note" }, `${info.unresolved} ${info.unresolved === 1 ? "link points" : "links point"} at an ID nothing defines. They show on their entry's page.`) : null,
      info.problems.length ? h("ul", { class: "problems" }, ...info.problems.map((p) => h("li", {}, p))) : null,
    ),
    needle && shown.length === 0 ? h("p", { class: "empty" }, `Nothing matches “${filter}”.`) : null,
    ...kinds.map((kind) => group(kind, shown.filter((e) => e.kind === kind), expanded.has(kind) || needle !== "")),
  ];
  view.replaceChildren(...parts.filter((p): p is Node | string => !!p));
}

/** A real project has thousands of sections, so a group shows its first few until asked. */
const GROUP_LIMIT = 48;
const expanded = new Set<string>();

function group(kind: string, list: Summary[], all: boolean) {
  const cards = h("div", { class: `cards${kind === "asset" ? " cards-media" : ""}` }, ...(all ? list : list.slice(0, GROUP_LIMIT)).map(entryCard));
  const more =
    !all && list.length > GROUP_LIMIT
      ? h("button", { class: "more", type: "button" }, `Show all ${list.length}`)
      : null;
  more?.addEventListener("click", () => {
    expanded.add(kind);
    cards.replaceChildren(...list.map(entryCard));
    more.remove();
  });
  return h("section", { class: "group" },
    h("h2", {}, KIND_LABEL[kind] ?? kind, h("span", { class: "count" }, String(list.length))),
    cards,
    more,
  );
}

function rank(order: string[], key: string) {
  const i = order.indexOf(key);
  return i < 0 ? order.length : i;
}

// The entry page.

async function renderEntry(id: string) {
  const page = await getJson<EntryPage | { error: string; citedBy: LinkView[] }>(`/api/entry?id=${encodeURIComponent(id)}`);
  if ("error" in page) {
    const cited = page.citedBy.length > 0;
    view.replaceChildren(
      h("article", { class: "missing" },
        h("header", { class: "entry-head" }, h("h1", {}, id)),
        h("p", {}, cited ? "Nothing in the project defines this ID, but these entries name it." : "Nothing in the project defines this ID, and nothing names it."),
        cited ? linksBlock(page.citedBy, id) : h("p", {}, h("a", { href: "#/" }, "Back to the index")),
      ),
    );
    return;
  }
  const { entry, links } = page;
  const parents = links.filter((l) => l.relation === "in" && l.direction === "out");
  const rest = links.filter((l) => !(l.relation === "in" && l.direction === "out"));
  const text = entry.text ? textBlock(entry) : null;

  view.replaceChildren(
    h("article", { class: `entry k-${cssKind(entry.kind)}` },
      parents.length ? h("nav", { class: "crumbs", "aria-label": "Part of" }, ...parents.flatMap((p) => [otherLink(p), " "])) : null,
      h("header", { class: "entry-head" },
        h("div", { class: "entry-tags" }, kindChip(entry.kind), statusPill(entry.status), entry.date ? h("span", { class: "date" }, entry.date) : null),
        h("h1", {}, entry.title),
        h("p", { class: "origin" }, subtitle(entry) && entry.kind !== "section" && entry.kind !== "file" ? h("code", { class: "id" }, entry.id) : null, " ", originText(entry)),
      ),
      mediaBlock(entry, text),
      text,
      linksBlock(rest, entry.id),
    ),
  );
}

function originText(entry: Entry) {
  const o = entry.origin;
  if (o.record) return h("span", {}, "record ", h("code", {}, o.record), " in ", h("code", {}, o.file), o.lines ? `, line ${o.lines[0]}` : "");
  if (!o.lines) return h("span", {}, "from ", h("code", {}, o.file));
  const [a, b] = o.lines;
  return h("span", {}, "from ", h("code", {}, o.file), a === b ? `, line ${a}` : `, lines ${a}–${b}`);
}

/** The entry's media, less any picture its text already shows inline. */
function mediaBlock(entry: Entry, text: HTMLElement | null) {
  const inline = new Set([...(text?.querySelectorAll("img") ?? [])].map((img) => img.getAttribute("src")));
  const media = entry.media.filter((m) => !inline.has(mediaUrl(m.path)));
  if (media.length === 0) return null;
  return h("section", { class: "media" },
    ...media.map((m) =>
      m.type === "image"
        ? h("figure", {}, h("img", { src: mediaUrl(m.path), alt: m.alt ?? "" }), h("figcaption", {}, h("code", {}, m.path)))
        : m.type === "model"
          ? h("figure", { class: "model" },
              h("div", { class: "viewer", "data-model": mediaUrl(m.path), role: "img", "aria-label": `3D model ${m.path}` }, h("span", { class: "loading" }, "Loading the model…")),
              h("figcaption", {}, h("code", {}, m.path), h("span", { class: "hint" }, "drag to turn, scroll to zoom")))
          : h("figure", { class: "file" }, h("span", { class: "file-kind" }, "file"), h("figcaption", {}, h("code", {}, m.path))),
    ),
  );
}

function textBlock(entry: Entry) {
  const html = DOMPurify.sanitize(marked.parse(entry.text, { async: false, gfm: true }));
  const body = h("div", { class: "text" });
  body.innerHTML = html;
  rewriteRefs(body, entry.origin.file);
  linkifyIds(body);
  return h("section", { class: "prose" }, body);
}

/** Points Markdown links at entry pages and images at the media route. */
function rewriteRefs(root: HTMLElement, file: string) {
  for (const a of root.querySelectorAll("a[href]")) {
    const href = a.getAttribute("href")!;
    if (/^[a-z][a-z0-9+.-]*:/i.test(href)) {
      a.setAttribute("rel", "noreferrer");
      a.setAttribute("target", "_blank");
      continue;
    }
    const target = resolveRef(file, href);
    if (target) a.setAttribute("href", entryHref(target));
    else a.replaceWith(...a.childNodes);
  }
  for (const img of root.querySelectorAll("img[src]")) {
    const src = img.getAttribute("src")!;
    if (/^[a-z][a-z0-9+.-]*:/i.test(src)) img.remove();
    else img.setAttribute("src", mediaUrl(joinPath(file, src)));
  }
}

function resolveRef(file: string, href: string): string | null {
  const [path = "", anchor] = href.split("#", 2);
  const target = path ? joinPath(file, decodeURI(path)) : file;
  if (anchor) {
    const section = `${target}#${slug(decodeURIComponent(anchor))}`;
    if (byId.has(section)) return section;
  }
  return byId.has(target) ? target : null;
}

function joinPath(file: string, rel: string): string {
  const parts = rel.startsWith("/") ? [] : file.split("/").slice(0, -1);
  for (const part of rel.replace(/^\//, "").split("/")) {
    if (part === "..") parts.pop();
    else if (part !== "." && part !== "") parts.push(part);
  }
  return parts.join("/");
}

/** Turns every known ID in the text, and every code span naming an entry, into a link. */
function linkifyIds(root: HTMLElement) {
  for (const code of root.querySelectorAll("code")) {
    const text = code.textContent ?? "";
    if (byId.has(text) && !code.closest("a")) code.replaceWith(h("a", { href: entryHref(text), class: "ref" }, code.cloneNode(true)));
  }
  if (!idRegex) return;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    if (!node.parentElement?.closest("a, code, pre")) nodes.push(node);
  }
  for (const node of nodes) {
    const text = node.data;
    const parts: Child[] = [];
    let last = 0;
    for (const m of text.matchAll(idRegex)) {
      parts.push(text.slice(last, m.index));
      const known = byId.get(m[0]);
      parts.push(
        known
          ? h("a", { href: entryHref(m[0]), class: `ref k-${cssKind(known.kind)}`, title: known.title }, m[0])
          : h("a", { href: entryHref(m[0]), class: "ref unresolved", title: "Nothing defines this ID" }, m[0]),
      );
      last = m.index + m[0].length;
    }
    if (last === 0) continue;
    parts.push(text.slice(last));
    node.replaceWith(...parts.filter((p): p is Node | string => !!p));
  }
}

function otherLink(link: LinkView) {
  const o = link.other;
  if ("missing" in o) return h("a", { class: "other unresolved", href: entryHref(o.id), title: "Nothing defines this ID" }, h("code", {}, o.id), h("span", { class: "why" }, "not defined"));
  const sub = subtitle(o);
  return h("a", { class: `other k-${cssKind(o.kind)}`, href: entryHref(o.id) },
    o.thumb ? h("img", { class: "mini", src: mediaUrl(o.thumb), alt: "" }) : h("span", { class: "dot", "aria-hidden": "true" }),
    h("span", { class: "other-title" }, o.title),
    sub ? h("code", {}, sub) : null,
    statusPill(o.status),
  );
}

function evidenceList(evidence: Evidence[], ids: string[]) {
  return h("ul", { class: "evidence" },
    ...evidence.map((e) =>
      h("li", {}, h("span", { class: "where" }, `${e.file}${e.line ? `:${e.line}` : ""}`), " ", h("q", {}, ...highlight(e.quote, ids))),
    ),
  );
}

function highlight(quote: string, ids: string[]): Child[] {
  const needles = ids.filter((id) => id && quote.includes(id));
  if (!needles.length) return [quote];
  // Whole IDs only, so plate-01 does not light up inside plate-01-sketch.
  const alt = needles.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  const re = new RegExp(`(?<![\\w-])(?:${alt})(?![\\w-])`, "g");
  const out: Child[] = [];
  let last = 0;
  for (const m of quote.matchAll(re)) {
    out.push(quote.slice(last, m.index), h("mark", {}, m[0]));
    last = m.index + m[0].length;
  }
  out.push(quote.slice(last));
  return out;
}

function linksBlock(links: LinkView[], self: string) {
  if (links.length === 0) return h("section", { class: "links" }, h("p", { class: "empty" }, "Nothing links here, and this entry links nowhere."));
  const groups = new Map<string, LinkView[]>();
  for (const l of links) {
    const key = `${l.direction}:${l.relation}`;
    groups.set(key, [...(groups.get(key) ?? []), l]);
  }
  const order = (key: string) => {
    const [dir, rel] = key.split(":") as [string, string];
    return (dir === "out" ? 0 : 100) + rank(RELATION_ORDER, rel);
  };
  const columns = { out: [] as HTMLElement[], in: [] as HTMLElement[] };
  for (const key of [...groups.keys()].sort((a, b) => order(a) - order(b))) {
    const list = groups.get(key)!;
    const { direction, relation } = list[0]!;
    const label = RELATIONS[relation]?.[direction === "out" ? 0 : 1] ?? (direction === "out" ? relation : `${relation} (from)`);
    columns[direction].push(
      h("section", { class: `rel r-${relation.replace(/\W+/g, "-")}` },
        h("h3", {}, label, h("span", { class: "count" }, String(list.length))),
        h("ul", {},
          ...list.map((l) =>
            h("li", {},
              otherLink(l),
              evidenceList(l.evidence, [self, l.other.id]),
            ),
          ),
        ),
      ),
    );
  }
  return h("section", { class: "links" },
    h("div", { class: "col" }, h("h2", {}, "Leads to"), ...(columns.out.length ? columns.out : [h("p", { class: "empty" }, "This entry links nowhere.")])),
    h("div", { class: "col" }, h("h2", {}, "Comes up in"), ...(columns.in.length ? columns.in : [h("p", { class: "empty" }, "Nothing links here.")])),
  );
}

// Models load three.js on first use, and each viewer stops when its page goes.

let viewers: { dispose(): void }[] = [];

async function mountModels() {
  const hosts = [...view.querySelectorAll<HTMLElement>(".viewer[data-model]")];
  if (hosts.length === 0) return;
  const { mountModel } = await import("./model.ts");
  for (const host of hosts) {
    try {
      viewers.push(await mountModel(host, host.dataset.model!));
    } catch (err) {
      host.replaceChildren(h("span", { class: "loading" }, `Could not show this model: ${(err as Error).message}`));
    }
  }
}

// Routing: #/ is the index, #/e/<id> an entry, and ?q= a search.

async function route() {
  viewers.forEach((v) => v.dispose());
  viewers = [];
  const hash = location.hash || "#/";
  try {
    if (hash.startsWith("#/e/")) {
      await renderEntry(decodeURIComponent(hash.slice(4)));
      window.scrollTo(0, 0);
      await mountModels();
    } else {
      const query = new URLSearchParams(hash.split("?")[1] ?? "").get("q") ?? "";
      q.value = query;
      renderHome(query);
    }
  } catch (err) {
    view.replaceChildren(h("p", { class: "problems" }, `Could not load: ${(err as Error).message}`));
  }
}

document.getElementById("search")!.addEventListener("submit", (e) => e.preventDefault());
q.addEventListener("input", () => {
  const value = q.value;
  if (location.hash.startsWith("#/e/")) location.hash = `#/?q=${encodeURIComponent(value)}`;
  else {
    history.replaceState(null, "", value ? `#/?q=${encodeURIComponent(value)}` : "#/");
    renderHome(value);
  }
});
window.addEventListener("hashchange", route);

await load();
await route();
