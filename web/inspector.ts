// The inspector: one docked panel beside the canvas or table, showing the
// selected entry. It never opens on hover. Links in it go where the palette
// goes: to the target on the board, to the timeline for one kept off the
// board (a commit), and to its page otherwise. Ctrl or Cmd opens the page.

import type { EntryPage, LinkView } from "../src/graph.ts";
import type { TraceNode } from "../src/trace.ts";
import { handLinksBlock, noteBlock } from "./annotate.ts";
import { textBlock } from "./entry-page.ts";
import { RELATIONS, RELATION_ORDER, entryHref, getJson, h, kindIcon, mediaUrl, rank, statusPill, subtitle } from "./site.ts";
import { store } from "./state.ts";

export interface Inspector {
  element: HTMLElement;
  show(id: string | null): void;
  current(): string | null;
}

export function createInspector(opts: { onGo: (id: string) => void; onOpen: (id: string) => void; onTrace: (id: string) => void; onClose: () => void }): Inspector {
  const body = h("div", { class: "inspector-body" });
  const close = h("button", { class: "tool inspector-close", type: "button", title: "Close (Esc)", "aria-label": "Close" }, "×");
  const element = h("aside", { class: "inspector", "aria-label": "Selected entry", hidden: "" }, close, body);
  close.addEventListener("click", () => opts.onClose());
  let shown: string | null = null;
  let ticket = 0;

  // Entry links inside the panel select on the board rather than leave it.
  element.addEventListener("click", (e) => {
    const a = (e.target as HTMLElement).closest("a[href^='#/e/']");
    if (!a || e.ctrlKey || e.metaKey) return;
    e.preventDefault();
    opts.onGo(decodeURIComponent(a.getAttribute("href")!.slice(4)));
  });

  async function render(id: string) {
    const mine = ++ticket;
    const page = await getJson<EntryPage | { error: string }>(`/api/entry?id=${encodeURIComponent(id)}`);
    if (mine !== ticket) return; // a later selection won
    if ("error" in page) {
      body.replaceChildren(h("p", { class: "empty" }, `Nothing defines ${id}.`));
      return;
    }
    const { entry, links } = page;
    const open = h("button", { class: "button primary", type: "button", title: "Open the full page (Enter)" }, "Open page");
    open.addEventListener("click", () => opts.onOpen(entry.id));
    const traced = store.trace?.data.root.id === entry.id;
    const traceButton = h("button", { class: "tool", type: "button", "aria-pressed": String(traced), title: traced ? "Clear the trace (T)" : "Light where it came from and what it led to (T)" }, "Trace");
    traceButton.addEventListener("click", () => opts.onTrace(entry.id));
    const sub = subtitle(entry);
    const image = entry.media.find((m) => m.type === "image");
    const model = entry.media.find((m) => m.type === "model");

    const groups = new Map<string, LinkView[]>();
    for (const l of links) {
      // A frame's contents are on the board; a session's commits are not, so they are listed.
      if (l.relation === "in" && l.direction === "in" && store.index(l.other.id) !== null) continue;
      if (l.origin === "store") continue; // shown apart, below the note
      const key = `${l.direction}:${l.relation}`;
      groups.set(key, [...(groups.get(key) ?? []), l]);
    }
    const order = (key: string) => {
      const [dir, rel] = key.split(":") as [string, string];
      return (dir === "out" ? 0 : 100) + rank(RELATION_ORDER, rel);
    };

    const parts: (Node | string | null)[] = [
      h("div", { class: "insp-tags" }, kindIcon(entry.kind), h("span", { class: "insp-kind" }, entry.kind), statusPill(entry.status), entry.date ? h("span", { class: "date" }, entry.date) : null),
      h("h2", { class: "insp-title" }, entry.title),
      sub ? h("p", { class: "insp-sub" }, h("code", {}, sub)) : null,
      image ? h("img", { class: "insp-image", src: mediaUrl(image.path), alt: image.alt ?? "" }) : null,
      model ? h("p", { class: "insp-note" }, "Has a 3D model: open the page to turn it.") : null,
      entry.text ? h("div", { class: "insp-text" }, textBlock(entry)) : null,
      h("div", { class: "insp-actions" }, open, traceButton),
      noteBlock(entry.id, page.note, { compact: true }),
      ...traceParts(entry.id),
      ...[...groups.keys()]
        .sort((a, b) => order(a) - order(b))
        .map((key) => {
          const list = groups.get(key)!;
          const { direction, relation } = list[0]!;
          const label = RELATIONS[relation]?.[direction === "out" ? 0 : 1] ?? relation;
          return h("section", { class: "insp-rel" },
            h("h3", {}, label, h("span", { class: "count" }, String(list.length))),
            h("ul", {},
              ...list.slice(0, 40).map((l) => {
                const o = l.other;
                if ("missing" in o) return h("li", {}, h("a", { href: entryHref(o.id), class: "unresolved" }, o.id));
                const where = subtitle(o);
                return h("li", {}, h("a", { href: entryHref(o.id), title: o.title }, kindIcon(o.kind), h("span", {}, o.title), where ? h("small", {}, where) : null));
              }),
              list.length > 40 ? h("li", { class: "more-note" }, `and ${list.length - 40} more on the page`) : null,
            ),
          );
        }),
    ];
    parts.push(handLinksBlock(entry.id, links.filter((l) => l.origin === "store"), { compact: true }));
    const keep = id === shown && body.dataset.entry === id ? body.scrollTop : 0;
    body.replaceChildren(...parts.filter((p): p is Node | string => p !== null));
    body.dataset.entry = id;
    body.scrollTop = keep;
  }

  /** The chain, when this is the trace's root; where it sits on the trace, when it is on one. */
  function traceParts(id: string): HTMLElement[] {
    const t = store.trace?.data;
    if (!t) return [];
    if (t.root.id !== id) {
      const node = t.back.find((n) => n.id === id) ?? t.forward.find((n) => n.id === id);
      if (!node) return [];
      const way = t.back.includes(node) ? "back" : "forward";
      const steps = node.step === 1 ? "One step" : `${node.step} steps`;
      return [h("p", { class: "insp-note" }, `${steps} ${way} on the trace of `, h("a", { href: entryHref(t.root.id) }, t.root.title), ".")];
    }
    const list = (label: string, nodes: TraceNode[], none: string) =>
      h("section", { class: "insp-rel insp-trace" },
        h("h3", {}, label, h("span", { class: "count" }, String(nodes.length))),
        nodes.length
          ? h("ul", {},
              ...nodes.slice(0, 60).map((n) => h("li", {},
                h("a", { href: entryHref(n.id), title: n.title }, h("span", { class: "step", title: n.step === 1 ? "one step" : `${n.step} steps` }, String(n.step)), kindIcon(n.kind), h("span", {}, n.title)))),
              nodes.length > 60 ? h("li", { class: "more-note" }, `and ${nodes.length - 60} more, in the table`) : null)
          : h("p", { class: "empty" }, none),
      );
    return [
      list("Trace: comes from", t.back, "Nothing: no link leads back from here."),
      list("Trace: led to", t.forward, "Nothing links to this yet."),
    ];
  }

  return {
    element,
    show(id) {
      shown = id;
      if (!id) {
        element.hidden = true;
        ticket++;
        return;
      }
      element.hidden = false;
      void render(id);
    },
    current: () => shown,
  };
}
