// The owner's own words on the project: a note on an entry, and links added by
// hand, each with a relation and a reason. Both are kept in ephir's store
// (src/annotations.ts), never in the project. The inspector and the entry page
// show them through the blocks here; links added by hand stay apart from links
// read from a source.

import { MAX_REASON } from "../src/annotations.ts";
import type { LinkView } from "../src/graph.ts";
import { markdownBlock } from "./entry-page.ts";
import { openPalette } from "./palette.ts";
import { RELATIONS, RELATION_ORDER, entryHref, h, kindIcon, site, subtitle } from "./site.ts";

export interface Note {
  text: string;
  at: string;
}

/** What the page does once a hand link changes: redraw the board's links and the open views. */
let linksChanged: (links: number[]) => void = () => {};
export function onHandLinks(fn: (links: number[]) => void) {
  linksChanged = fn;
}

/** The note on an entry: shown, then edited in place. `n` opens the editor where a block is showing. */
export function noteBlock(id: string, note: Note | undefined, opts: { compact?: boolean } = {}): HTMLElement {
  const block = h("section", { class: `note-block${opts.compact ? " compact" : ""}`, "data-note": id });
  let current = note;

  function show() {
    if (!current) {
      const add = h("button", { class: "tool note-add", type: "button", title: "Add a note of your own to this entry (N)" }, "Add a note");
      add.addEventListener("click", edit);
      block.replaceChildren(add);
      return;
    }
    const change = h("button", { class: "tool", type: "button", title: "Edit the note (N)" }, "Edit");
    change.addEventListener("click", edit);
    block.replaceChildren(
      h("header", { class: "note-head" }, h("h3", {}, "Your note"), h("span", { class: "note-at", title: current.at }, day(current.at)), change),
      h("div", { class: "note-text" }, markdownBlock(current.text, "")),
    );
  }

  function edit() {
    const area = h("textarea", { class: "note-input", rows: opts.compact ? "6" : "8", "aria-label": "Your note, in Markdown", placeholder: "Markdown. IDs become links." }) as HTMLTextAreaElement;
    area.value = current?.text ?? "";
    const save = h("button", { class: "button primary", type: "button", title: "Save (Ctrl+Enter)" }, "Save");
    const cancel = h("button", { class: "button", type: "button", title: "Cancel (Esc)" }, "Cancel");
    const status = h("span", { class: "note-status", role: "status" });
    const done = async () => {
      save.setAttribute("disabled", "");
      const res = await post("/api/note", { id, text: area.value });
      save.removeAttribute("disabled");
      if (!res.ok) return void (status.textContent = `Not saved: ${res.error}`);
      current = (res.body as { note: Note | null }).note ?? undefined;
      show();
    };
    save.addEventListener("click", () => void done());
    cancel.addEventListener("click", show);
    area.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        // The page's Escape would close the inspector under the editor.
        e.preventDefault();
        e.stopPropagation();
        show();
      } else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        e.stopPropagation();
        void done();
      }
    });
    block.replaceChildren(
      h("header", { class: "note-head" }, h("h3", {}, current ? "Edit your note" : "Your note")),
      area,
      h("div", { class: "note-actions" }, save, cancel, status),
    );
    area.focus();
  }

  (block as HTMLElement & { edit?: () => void }).edit = edit;
  show();
  return block;
}

/** Opens the note editor in the block showing, if there is one. */
export function editNoteIn(root: ParentNode): boolean {
  const block = root.querySelector<HTMLElement & { edit?: () => void }>(".note-block");
  if (!block?.edit) return false;
  block.edit();
  return true;
}

/** Relations the owner can choose, each readable from this entry's end either way. */
const CHOICES = RELATION_ORDER.filter((r) => r !== "in").flatMap((r) => [
  { value: `out:${r}`, label: RELATIONS[r]?.[0] ?? r },
  { value: `in:${r}`, label: RELATIONS[r]?.[1] ?? `${r} (from)` },
]);

/** The links added by hand to or from an entry, each with its reason, and the way to add one. */
export function handLinksBlock(id: string, links: LinkView[], opts: { compact?: boolean } = {}): HTMLElement {
  const block = h("section", { class: `hand-links${opts.compact ? " compact" : ""}` });
  const list = h("ul", { class: "hand-list" });
  const add = h("button", { class: "tool", type: "button", title: "Link this entry to another, with a reason" }, "Link by hand…");
  const form = h("div", { class: "hand-form", hidden: "" });
  add.addEventListener("click", () => openPalette((other) => compose(other), { pick: "Link to which entry?", skip: id }));

  for (const l of links) {
    const label = RELATIONS[l.relation]?.[l.direction === "out" ? 0 : 1] ?? (l.direction === "out" ? l.relation : `${l.relation} (from)`);
    const remove = h("button", { class: "tool hand-remove", type: "button", title: "Remove this link", "aria-label": `Remove the link: ${label} ${l.other.id}` }, "×");
    remove.addEventListener("click", async () => {
      const [from, to] = l.direction === "out" ? [id, l.other.id] : [l.other.id, id];
      const res = await post("/api/link", { from, to, relation: l.relation, remove: true });
      if (res.ok) linksChanged((res.body as { links: number[] }).links);
      else remove.title = `Not removed: ${res.error}`;
    });
    list.append(
      h("li", {},
        h("div", { class: "hand-line" }, h("span", { class: "hand-rel" }, label), otherEnd(l), remove),
        l.reason ? h("p", { class: "hand-reason" }, l.reason) : null,
        l.at ? h("span", { class: "hand-at", title: l.at }, day(l.at)) : null,
      ),
    );
  }

  function compose(other: string) {
    const target = site.byId.get(other);
    const select = h("select", { class: "hand-relation", "aria-label": "Relation" }) as HTMLSelectElement;
    for (const c of CHOICES) select.append(h("option", { value: c.value }, c.label));
    select.value = "out:mentions";
    const reason = h("input", { class: "hand-reason-input", type: "text", maxlength: String(MAX_REASON), placeholder: "Why? (kept with the link)", "aria-label": "Reason" }) as HTMLInputElement;
    const save = h("button", { class: "button primary", type: "button" }, "Add link");
    const cancel = h("button", { class: "button", type: "button" }, "Cancel");
    const status = h("span", { class: "note-status", role: "status" });
    const close = () => {
      form.hidden = true;
      form.replaceChildren();
      add.focus();
    };
    const done = async () => {
      const [dir, relation] = select.value.split(":") as ["out" | "in", string];
      const [from, to] = dir === "out" ? [id, other] : [other, id];
      save.setAttribute("disabled", "");
      const res = await post("/api/link", { from, to, relation, reason: reason.value });
      save.removeAttribute("disabled");
      if (!res.ok) return void (status.textContent = `Not added: ${res.error}`);
      close();
      linksChanged((res.body as { links: number[] }).links);
    };
    save.addEventListener("click", () => void done());
    cancel.addEventListener("click", close);
    form.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        close();
      } else if (e.key === "Enter" && e.target === reason) {
        e.preventDefault();
        void done();
      }
    });
    form.replaceChildren(
      h("div", { class: "hand-line" }, h("span", { class: "hand-rel" }, "This entry"), select),
      h("div", { class: "hand-line" }, target ? kindIcon(target.kind) : null, h("strong", {}, target?.title ?? other), target && subtitle(target) ? h("code", {}, subtitle(target)!) : null),
      reason,
      h("div", { class: "note-actions" }, save, cancel, status),
    );
    form.hidden = false;
    reason.focus();
  }

  block.append(
    h("h3", {}, "Linked by hand", links.length ? h("span", { class: "count" }, String(links.length)) : null),
    links.length ? list : h("p", { class: "empty" }, "No links of your own yet. They are kept in ephir's store, not in the project."),
    form,
    h("div", { class: "note-actions" }, add),
  );
  return block;
}

function otherEnd(l: LinkView) {
  const o = l.other;
  if ("missing" in o) return h("a", { class: "unresolved", href: entryHref(o.id), title: "No longer in the project" }, h("code", {}, o.id));
  return h("a", { href: entryHref(o.id), title: o.title }, kindIcon(o.kind), h("span", {}, o.title));
}

const day = (at: string) => at.slice(0, 10);

async function post(url: string, body: unknown): Promise<{ ok: true; body: unknown } | { ok: false; error: string }> {
  try {
    const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", "X-Ephir-Token": site.info.token }, body: JSON.stringify(body) });
    const answer = (await res.json()) as { error?: string };
    return res.ok ? { ok: true, body: answer } : { ok: false, error: answer.error ?? `status ${res.status}` };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}
