// The entry page: one entry's text, its media, and what it links to and what
// links to it, each link with the line it was read from. Below the text sit
// the owner's note and the links they added by hand (web/annotate.ts).

import DOMPurify from "dompurify";
import { marked } from "marked";
import type { EntryPage, LinkView } from "../src/graph.ts";
import type { Entry, Evidence } from "../src/model.ts";
import { slug } from "../src/slug.ts";
import { handLinksBlock, noteBlock } from "./annotate.ts";
import {
  type Child,
  RELATIONS,
  RELATION_ORDER,
  cssKind,
  entryHref,
  getJson,
  h,
  kindChip,
  mediaUrl,
  rank,
  site,
  statusPill,
  subtitle,
} from "./site.ts";

export async function renderEntry(view: HTMLElement, id: string) {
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
  const rest = links.filter((l) => !(l.relation === "in" && l.direction === "out") && l.origin === "source");
  const hand = links.filter((l) => l.origin === "store");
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
      h("section", { class: "own" }, noteBlock(entry.id, page.note), handLinksBlock(entry.id, hand)),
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

export function textBlock(entry: Entry) {
  return markdownBlock(entry.text, entry.origin.file);
}

/** Markdown made safe, its links pointed at entries and its IDs linked. `file` is where relative paths start. */
export function markdownBlock(text: string, file: string) {
  const html = DOMPurify.sanitize(marked.parse(text, { async: false, gfm: true }));
  const body = h("div", { class: "text" });
  body.innerHTML = html;
  rewriteRefs(body, file);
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
    if (site.byId.has(section)) return section;
  }
  return site.byId.has(target) ? target : null;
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
    if (site.byId.has(text) && !code.closest("a")) code.replaceWith(h("a", { href: entryHref(text), class: "ref" }, code.cloneNode(true)));
  }
  if (!site.idRegex) return;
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
    for (const m of text.matchAll(site.idRegex)) {
      parts.push(text.slice(last, m.index));
      const known = site.byId.get(m[0]);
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

export function otherLink(link: LinkView) {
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

export function evidenceList(evidence: Evidence[], ids: string[]) {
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

export function linksBlock(links: LinkView[], self: string) {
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

export function disposeViewers() {
  viewers.forEach((v) => v.dispose());
  viewers = [];
}

export async function mountModels(view: HTMLElement) {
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
