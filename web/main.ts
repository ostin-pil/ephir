// ephir's page. The workspace (canvas first, then the table and the pictures)
// shares one selection and one filter, with the inspector docked beside it.
// An entry's full page opens over it; the workspace stays alive underneath, so
// coming back finds the camera where it was.

import type { CanvasData } from "../src/canvas.ts";
import type { Trace } from "../src/trace.ts";
import { closeHelp, installKeys, keyLabel, register, toggleHelp } from "./actions.ts";
import { editNoteIn, onHandLinks } from "./annotate.ts";
import { type CanvasView, createCanvasView } from "./canvas-view.ts";
import { disposeViewers, mountModels, renderEntry } from "./entry-page.ts";
import { type GridView, createGridView } from "./grid-view.ts";
import { createInspector } from "./inspector.ts";
import { type Place, boardChange, followRebuilds, hideNotice, noticeShown, refreshKeepingPlace, sameBoard, showNotice, takePlace } from "./live.ts";
import { closePalette, openPalette, paletteOpen } from "./palette.ts";
import { KIND_ORDER, getJson, h, kindIcon, loadSite, rank, site } from "./site.ts";
import { store } from "./state.ts";
import { type TableView, createTableView } from "./table-view.ts";
import { onTheme, setTheme, theme, themeChosen } from "./theme.ts";
import { type TimelineView, createTimelineView } from "./timeline-view.ts";
import "@fontsource-variable/bricolage-grotesque/opsz.css";
import "./style.css";

type ViewName = "canvas" | "table" | "pictures" | "timeline";

const page = document.getElementById("view")!;
const workspace = document.getElementById("workspace")!;
const views = document.getElementById("views")!;
const filterInput = document.getElementById("q") as HTMLInputElement;
const kindsBar = document.getElementById("kinds")!;

await loadSite();
const data = await getJson<CanvasData>("/api/canvas");
store.load(data);
document.getElementById("project-name")!.textContent = site.info.name;
document.title = `${site.info.name} · ephir`;

let current: ViewName = "canvas";
const openId = (id: string) => (location.hash = `#/e/${encodeURIComponent(id)}`);

const canvas: CanvasView = createCanvasView(data, { onOpen: openId, onFrame: (id) => inspector.show(id) });
let table: TableView | null = null;
let grid: GridView | null = null;
let timeline: TimelineView | null = null;
// For the browser's console, and for checks that drive the page: the views
// and the shared state. The timeline is made the first time it is opened.
(window as unknown as { ephir: unknown }).ephir = { canvas, store, get timeline() { return timeline; } };

const inspector = createInspector({
  onGo: (id) => void go(id),
  onOpen: openId,
  onTrace: (id) => void toggleTrace(id),
  onClose: () => {
    store.select(null);
    timeline?.deselect();
    inspector.show(null);
  },
});
workspace.append(inspector.element);

store.on("selection", () => inspector.show(store.selected === null ? null : data.cards.id[store.selected]!));
store.on("trace", () => inspector.current() && inspector.show(inspector.current()));

// A hand link added or removed: the board takes the server's new links, a lit
// trace is walked again, and the view showing the entry draws it again.
onHandLinks(async (links) => {
  store.setLinks(links);
  canvas.linksChanged();
  const lit = store.trace?.data.root.id;
  if (lit) {
    const t = await getJson<Trace | { error: string }>(`/api/trace?id=${encodeURIComponent(lit)}`);
    store.setTrace("error" in t ? null : t);
  } else if (inspector.current()) inspector.show(inspector.current());
  if (location.hash.startsWith("#/e/")) {
    const y = window.scrollY;
    await route();
    window.scrollTo(0, y);
  }
});

// A rebuild of the project while the page is open (live.ts): the board is
// taken in place when it has the same cards, else a refresh is offered; the
// trace, the inspector, the timeline and an open entry page are read again,
// unless the owner is writing in them.

/** Whether the owner is writing in an element: a note, or a hand link being made. */
const writingIn = (el: Element) => !!el.querySelector(".note-input, .hand-form:not([hidden])");

async function rebuilt() {
  await loadSite();
  await takeBoard();
  const lit = store.trace?.data.root.id;
  if (lit) {
    const t = await getJson<Trace | { error: string }>(`/api/trace?id=${encodeURIComponent(lit)}`);
    store.setTrace("error" in t ? null : t);
  } else if (inspector.current() && !writingIn(inspector.element)) inspector.show(inspector.current());
  void timeline?.reload();
  if (location.hash.startsWith("#/e/") && !writingIn(page) && !paletteOpen()) {
    const y = window.scrollY;
    await route();
    window.scrollTo(0, y);
  }
}

/** Takes the board in place if it has the same cards, else offers a refresh. Asks again while a move is being made or kept. */
async function takeBoard() {
  for (;;) {
    const moves = canvas.moves();
    const fresh = await getJson<CanvasData>("/api/canvas");
    if (!sameBoard(data, fresh)) return showNotice(`The project changed: ${boardChange(data, fresh)}.`, refresh);
    if (canvas.update(fresh, moves)) {
      store.updated(fresh.links);
      canvas.linksChanged();
      // A change that needed a refresh may have been undone since.
      hideNotice();
      return;
    }
    await new Promise((done) => setTimeout(done, 300));
  }
}

/** Where the owner is, to keep across a refresh. */
function place(): Place {
  return {
    camera: canvas.state().camera,
    selected: inspector.current(),
    trace: store.trace?.data.root.id ?? null,
    filter: filterInput.value,
    kinds: [...store.filter.kinds].map((k) => data.kinds[k]!),
  };
}

const refresh = () => refreshKeepingPlace(place());

/** Puts the owner back where a refresh found them. An entry that has gone is left unselected. */
async function restore(kept: Place) {
  filterInput.value = kept.filter;
  store.setFilter(kept.filter, new Set(kept.kinds.map((k) => data.kinds.indexOf(k)).filter((k) => k >= 0)));
  if (kept.trace) await toggleTrace(kept.trace);
  const id = kept.selected;
  if (id !== null) {
    const i = store.index(id);
    if (i !== null) store.select(i);
    else if (current === "timeline") void timeline!.ready.then(() => timeline!.select(id));
  }
  canvas.look(kept.camera);
}

/** Lights the trace of an entry, or clears it when that entry's trace is already lit. */
async function toggleTrace(id: string) {
  if (store.trace?.data.root.id === id) return store.setTrace(null);
  const t = await getJson<Trace | { error: string }>(`/api/trace?id=${encodeURIComponent(id)}`);
  if ("error" in t) return;
  store.setTrace(t);
  if (current === "canvas") canvas.fitTrace();
}

/** Shows a card in the current view: flies to it on the canvas, scrolls to it in the table or the timeline. */
function reveal(i: number) {
  store.select(i);
  if (current === "canvas") canvas.flyTo(i);
  else if (current === "table") table?.reveal(i);
  else if (current === "timeline") timeline?.reveal(data.cards.id[i]!);
}

/** The timeline, made the first time anything asks for it; it reads its history in the background until shown. */
function ensureTimeline(): TimelineView {
  timeline ??= createTimelineView(data, { onSelect: (id) => inspector.show(id), onOpen: openId });
  return timeline;
}

/** Whether an entry is on the timeline, once the timeline's history is read. */
async function onTimeline(id: string): Promise<boolean> {
  const t = ensureTimeline();
  await t.ready;
  return t.has(id);
}

/**
 * From the palette or the inspector: an entry on the board is revealed in the
 * current view; one kept off the board but on the timeline (a commit) is
 * selected there; anything else opens its page.
 */
async function go(id: string) {
  const i = store.index(id);
  if (i !== null) {
    if (!location.hash.startsWith("#/e/")) return reveal(i);
    location.hash = `#/canvas?focus=${encodeURIComponent(id)}`;
    return;
  }
  if (await onTimeline(id)) location.hash = `#/timeline?focus=${encodeURIComponent(id)}`;
  else openId(id);
}

function showView(name: ViewName) {
  current = name;
  if (name === "table" && !table) table = createTableView(data, { onOpen: (i) => openId(data.cards.id[i]!) });
  if (name === "pictures" && !grid) grid = createGridView(data, { onOpen: (i) => openId(data.cards.id[i]!) });
  if (name === "timeline") ensureTimeline();
  const el = name === "canvas" ? canvas.element : name === "table" ? table!.element : name === "timeline" ? timeline!.element : grid!.element;
  if (el.parentElement !== views) views.append(el);
  for (const child of views.children) (child as HTMLElement).hidden = child !== el;
  for (const tab of document.querySelectorAll<HTMLAnchorElement>(".tabs a")) tab.setAttribute("aria-current", String(tab.dataset.view === name));
  if (name === "canvas") canvas.resized();
  if (name === "timeline") {
    timeline!.resized();
    if (store.selected !== null) timeline!.reveal(data.cards.id[store.selected]!);
  }
  if (name === "table") {
    table!.resized();
    if (store.selected !== null) table!.reveal(store.selected);
  }
}

// Kinds double as the legend and the filter.
const kindCounts = data.kinds.map((_, k) => data.cards.kind.filter((x) => x === k).length);
const kindOrder = data.kinds.map((_, k) => k).sort((a, b) => rank(KIND_ORDER, data.kinds[a]!) - rank(KIND_ORDER, data.kinds[b]!));
kindsBar.replaceChildren(
  ...kindOrder.map((k) => {
    const kind = data.kinds[k]!;
    const chip = h("button", { class: "chip", type: "button", "aria-pressed": "false", title: `Show only ${kind} entries (click again to clear)` },
      kindIcon(kind), h("span", {}, kind), h("span", { class: "count" }, kindCounts[k]!.toLocaleString()));
    chip.addEventListener("click", () => store.toggleKind(k));
    return chip;
  }),
);
store.on("filter", () => {
  [...kindsBar.children].slice(0, kindOrder.length).forEach((chip, n) => chip.setAttribute("aria-pressed", String(store.filter.kinds.has(kindOrder[n]!))));
});
filterInput.addEventListener("input", () => store.setFilter(filterInput.value));

// The lit trace shows as one more chip in the filter bar, since it narrows every view as a filter does.
const traceChip = h("span", { class: "trace-chip", hidden: "" });
kindsBar.append(traceChip);
store.on("trace", () => {
  const t = store.trace;
  traceChip.hidden = !t;
  if (!t) return traceChip.replaceChildren();
  const fly = h("button", { class: "chip trace-name", type: "button", title: "Show the whole trace" },
    kindIcon(t.data.root.kind), h("span", {}, "Trace of ", h("strong", {}, t.data.root.title)),
    h("span", { class: "count" }, `${t.data.back.length} back, ${t.data.forward.length} forward`));
  fly.addEventListener("click", () => {
    location.hash = "#/canvas";
    requestAnimationFrame(() => canvas.fitTrace());
  });
  const clear = h("button", { class: "tool trace-clear", type: "button", title: "Clear the trace (Esc)", "aria-label": "Clear the trace" }, "×");
  clear.addEventListener("click", () => store.setTrace(null));
  traceChip.replaceChildren(fly, clear);
});

// Routing: #/canvas (the default), #/table, #/pictures, #/timeline, #/e/<id> for a page.

async function route() {
  closePalette();
  disposeViewers();
  const hash = location.hash || "#/canvas";
  if (hash.startsWith("#/e/")) {
    workspace.hidden = true;
    page.hidden = false;
    document.body.classList.add("reading");
    const id = decodeURIComponent(hash.slice(4));
    await renderEntry(page, id);
    const i = store.index(id);
    const actions = h("p", { class: "entry-actions" });
    if (i !== null) {
      const back = h("a", { class: "button", href: `#/canvas?focus=${encodeURIComponent(id)}` }, "Show on the canvas");
      const lit = h("a", { class: "button", href: `#/canvas?trace=${encodeURIComponent(id)}`, title: "Light where it came from and what it led to" }, "Trace on the canvas");
      actions.append(back, " ", lit);
    }
    const head = page.querySelector(".entry-head");
    if (head && i !== null) head.append(actions);
    // The timeline's button comes once its history is read, if the page is still open.
    void onTimeline(id).then((on) => {
      if (!on || location.hash !== hash || !head?.isConnected) return;
      if (actions.childNodes.length) actions.append(" ");
      actions.append(h("a", { class: "button", href: `#/timeline?focus=${encodeURIComponent(id)}` }, "Show on the timeline"));
      if (!actions.isConnected) head.append(actions);
    });
    window.scrollTo(0, 0);
    await mountModels(page);
    return;
  }
  page.hidden = true;
  page.replaceChildren();
  workspace.hidden = false;
  document.body.classList.remove("reading");
  const [path, query = ""] = hash.slice(2).split("?");
  const name: ViewName = path === "table" || path === "pictures" || path === "timeline" ? path : "canvas";
  showView(name);
  const params = new URLSearchParams(query);
  const focus = params.get("focus");
  if (focus) {
    const i = store.index(focus);
    if (i !== null) requestAnimationFrame(() => reveal(i));
    else if (name === "timeline") void timeline!.ready.then(() => timeline!.select(focus));
  }
  const traced = params.get("trace");
  if (traced) {
    const i = store.index(traced);
    if (i !== null) store.select(i);
    if (store.trace?.data.root.id !== traced) await toggleTrace(traced);
    else canvas.fitTrace();
  }
  if (focus || traced) history.replaceState(null, "", `#/${name}`);
}

// Light and dark: the button names what a press would give.

const themeButton = document.getElementById("theme")!;
function switchTheme() {
  setTheme(theme() === "dark" ? "light" : "dark");
}
function nameTheme() {
  const next = theme() === "dark" ? "Light" : "Dark";
  themeButton.textContent = next;
  themeButton.title = `Switch to ${next.toLowerCase()} (D)`;
}
themeButton.addEventListener("click", switchTheme);
onTheme(nameTheme);
nameTheme();

// Commands.

const onWorkspace = () => !workspace.hidden;
register(
  { id: "palette", label: "Find an entry or a command", keys: ["mod+k", "/"], run: () => openPalette(go), palette: false },
  { id: "help", label: "Show keyboard shortcuts", keys: ["?"], run: toggleHelp },
  { id: "view-canvas", label: "Canvas", keys: ["1"], run: () => (location.hash = "#/canvas") },
  { id: "view-table", label: "Table", keys: ["2"], run: () => (location.hash = "#/table") },
  { id: "view-pictures", label: "Pictures", keys: ["3"], run: () => (location.hash = "#/pictures") },
  { id: "view-timeline", label: "Timeline", keys: ["4"], run: () => (location.hash = "#/timeline") },
  { id: "fit", label: "Fit the whole board", keys: ["0"], run: () => canvas.fit(), when: () => onWorkspace() && current === "canvas" },
  { id: "distance-pages", label: "Show the pages, about the selection", keys: [], run: () => canvas.goTo("pages"), when: () => onWorkspace() && current === "canvas" },
  { id: "distance-entries", label: "Show the entries close enough to read, about the selection", keys: [], run: () => canvas.goTo("entries"), when: () => onWorkspace() && current === "canvas" },
  { id: "fit-timeline", label: "Fit the whole timeline", keys: ["0"], run: () => timeline?.fit(), when: () => onWorkspace() && current === "timeline" },
  { id: "zoom-in", label: "Zoom in", keys: ["+", "="], run: () => (current === "timeline" ? timeline?.zoomBy(1.4) : canvas.zoomBy(1.4)), when: () => onWorkspace() && (current === "canvas" || current === "timeline") },
  { id: "zoom-out", label: "Zoom out", keys: ["-"], run: () => (current === "timeline" ? timeline?.zoomBy(1 / 1.4) : canvas.zoomBy(1 / 1.4)), when: () => onWorkspace() && (current === "canvas" || current === "timeline") },
  { id: "links", label: "Show or hide every link", keys: ["l"], run: () => canvas.toggleAllLinks(), when: () => onWorkspace() && current === "canvas" },
  { id: "focus", label: "Fly to the selected entry", keys: ["f"], run: () => store.selected !== null && canvas.flyTo(store.selected), when: () => onWorkspace() && current === "canvas" && store.selected !== null },
  {
    id: "trace",
    label: "Trace the selected entry, or clear its trace",
    keys: ["t"],
    run: () => void toggleTrace(data.cards.id[store.selected!]!),
    when: () => onWorkspace() && store.selected !== null,
  },
  { id: "trace-clear", label: "Clear the trace", keys: [], run: () => store.setTrace(null), when: () => store.trace !== null },
  { id: "refresh", label: "Refresh to see the project's changes (keeps the view)", keys: [], run: refresh, when: noticeShown },
  {
    id: "note",
    label: "Write a note on this entry",
    keys: ["n"],
    run: () => void (onWorkspace() ? editNoteIn(inspector.element) : editNoteIn(page)),
    when: () => (onWorkspace() ? inspector.current() !== null : !!page.querySelector(".note-block")),
  },
  { id: "open", label: "Open the selected entry's page", keys: ["enter"], run: () => openId(data.cards.id[store.selected!]!), when: () => onWorkspace() && store.selected !== null },
  { id: "filter", label: "Filter by title or ID", keys: ["mod+f"], run: () => filterInput.focus(), when: onWorkspace },
  { id: "theme", label: "Switch between light and dark", keys: ["d"], run: switchTheme },
  { id: "theme-system", label: "Follow the system's light or dark", keys: [], run: () => setTheme(null), when: themeChosen },
  { id: "undo", label: "Undo the last move", keys: ["mod+z"], run: () => canvas.undo(), when: () => onWorkspace() && current === "canvas" },
  { id: "redo", label: "Redo the move undone", keys: ["mod+shift+z", "mod+y"], run: () => canvas.redo(), when: () => onWorkspace() && current === "canvas" },
  {
    id: "unplace-card",
    label: "Put the selected card back where the layout puts it",
    keys: [],
    run: () => canvas.unplaceCard(store.selected!),
    when: () => onWorkspace() && store.selected !== null && canvas.placed(store.selected).card,
  },
  {
    id: "unplace-frame",
    label: "Put the selected card's frame back where the layout puts it",
    keys: [],
    run: () => canvas.unplaceFrame(store.selected!),
    when: () => onWorkspace() && store.selected !== null && canvas.placed(store.selected).frame,
  },
  {
    id: "relayout",
    label: "Lay the board out again (keeps what you placed by hand)",
    keys: [],
    run: () => void canvas.relayout(),
    when: () => onWorkspace() && current === "canvas",
  },
  {
    id: "escape",
    label: "Close, or clear the selection",
    keys: ["escape"],
    palette: false,
    run: () => {
      if (closePalette() || closeHelp()) return;
      if (document.activeElement === filterInput) return filterInput.blur();
      if (inspector.current()) {
        store.select(null);
        timeline?.deselect();
        inspector.show(null);
        return;
      }
      if (store.trace && onWorkspace()) return store.setTrace(null);
      if (location.hash.startsWith("#/e/")) history.back();
    },
  },
);
installKeys();
document.getElementById("find")!.addEventListener("click", () => openPalette(go));
document.querySelector("#find kbd")!.textContent = keyLabel("mod+k");
document.getElementById("help")!.addEventListener("click", toggleHelp);

window.addEventListener("hashchange", () => void route());
await route();
const kept = takePlace();
if (kept) await restore(kept);
followRebuilds(rebuilt);
