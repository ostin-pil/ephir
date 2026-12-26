// The command palette (Ctrl/Cmd+K): find any entry and fly to it, or run any
// command. It opens instantly and acts on Enter; nothing in it animates. With
// `pick`, it finds entries only, to choose one (the other end of a hand link).

import { allActions, keyLabel } from "./actions.ts";
import { h, kindIcon, site, subtitle } from "./site.ts";

const LIMIT = 40;

interface Result {
  label: string;
  hint?: string;
  icon?: Node;
  keys?: string[];
  run: () => void;
}

let open: HTMLElement | null = null;

/** Whether the palette is open: a rebuild leaves the page under it alone. */
export const paletteOpen = () => open !== null;

export function closePalette(): boolean {
  if (!open) return false;
  open.remove();
  open = null;
  return true;
}

export function openPalette(go: (id: string) => void, opts: { pick?: string; skip?: string } = {}) {
  if (open) return;
  const prompt = opts.pick ?? "Find an entry, or type a command";
  const input = h("input", { class: "palette-input", type: "text", placeholder: prompt, "aria-label": prompt, autocomplete: "off", spellcheck: "false" });
  const list = h("ul", { class: "palette-list", role: "listbox" });
  const panel = h("div", { class: "palette", role: "dialog", "aria-label": "Command palette" }, input, list);
  const scrim = h("div", { class: "scrim" }, panel);
  scrim.addEventListener("pointerdown", (e) => {
    if (e.target === scrim) closePalette();
  });
  open = scrim;
  document.body.append(scrim);
  input.focus();

  let results: Result[] = [];
  let active = 0;

  function search(q: string): Result[] {
    const needle = q.trim().toLowerCase();
    const commands = opts.pick
      ? []
      : allActions()
          .filter((a) => a.palette !== false && (!needle || a.label.toLowerCase().includes(needle)))
          .map((a): Result => ({ label: a.label, keys: a.keys, run: a.run }));
    if (!needle) return commands.slice(0, 8);
    // Entries: an exact ID first, then titles and IDs that start with the query, then any match.
    const scored: [number, Result][] = [];
    for (const e of site.entries) {
      if (e.id === opts.skip) continue;
      const id = e.id.toLowerCase();
      const title = e.title.toLowerCase();
      let score = -1;
      if (id === needle) score = 0;
      else if (title.startsWith(needle) || id.startsWith(needle)) score = 1;
      else if (title.includes(` ${needle}`)) score = 2;
      else if (title.includes(needle) || id.includes(needle)) score = 3;
      if (score < 0) continue;
      scored.push([score * 1000 + Math.min(999, e.title.length), { label: e.title, hint: subtitle(e) ?? undefined, icon: kindIcon(e.kind), run: () => go(e.id) }]);
      if (scored.length > 4000) break;
    }
    scored.sort((a, b) => a[0] - b[0]);
    return [...scored.slice(0, LIMIT).map(([, r]) => r), ...commands.slice(0, 5)];
  }

  function paint() {
    list.replaceChildren(
      ...results.map((r, i) => {
        const li = h("li", { class: `palette-item${i === active ? " active" : ""}`, role: "option", "aria-selected": String(i === active) },
          r.icon ?? h("span", { class: "palette-cmd" }, ">"),
          h("span", { class: "palette-label" }, r.label),
          r.hint ? h("code", { class: "palette-hint" }, r.hint) : null,
          ...(r.keys ?? []).slice(0, 1).map((k) => h("kbd", {}, keyLabel(k))),
        );
        li.addEventListener("pointerdown", (e) => {
          e.preventDefault();
          choose(i);
        });
        return li;
      }),
    );
    list.children[active]?.scrollIntoView({ block: "nearest" });
  }

  function choose(i: number) {
    const r = results[i];
    closePalette();
    r?.run();
  }

  input.addEventListener("input", () => {
    results = search(input.value);
    active = 0;
    paint();
  });
  input.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      active = (active + (e.key === "ArrowDown" ? 1 : -1) + results.length) % Math.max(1, results.length);
      paint();
    } else if (e.key === "Enter") {
      e.preventDefault();
      choose(active);
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      closePalette();
    }
  });
  results = search("");
  paint();
}
