// ephir's page. The workspace (canvas first, then the table and the pictures)
// shares one selection and one filter, with the inspector docked beside it.
// An entry's full page opens over it; the workspace stays alive underneath, so
// coming back finds the camera where it was.

import type { CanvasData } from "../src/canvas.ts";
import { closeHelp, installKeys, keyLabel, register, toggleHelp } from "./actions.ts";
import { type CanvasView, createCanvasView } from "./canvas-view.ts";
import { disposeViewers, mountModels, renderEntry } from "./entry-page.ts";
import { type GridView, createGridView } from "./grid-view.ts";
import { createInspector } from "./inspector.ts";
import { closePalette, openPalette } from "./palette.ts";
import { KIND_ORDER, getJson, h, kindIcon, loadSite, rank, site } from "./site.ts";
import { store } from "./state.ts";
import { type TableView, createTableView } from "./table-view.ts";
import "./style.css";

type ViewName = "canvas" | "table" | "pictures";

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
(window as unknown as { ephir: unknown }).ephir = { canvas, store };
let table: TableView | null = null;
let grid: GridView | null = null;

const inspector = createInspector({
  onGo: (id) => {
    const i = store.index(id);
    if (i === null) return false;
    reveal(i);
    return true;
  },
  onOpen: openId,
  onClose: () => {
    store.select(null);
    inspector.show(null);
  },
});
workspace.append(inspector.element);

store.on("selection", () => inspector.show(store.selected === null ? null : data.cards.id[store.selected]!));

/** Shows a card in the current view: flies to it on the canvas, scrolls to it in the table. */
function reveal(i: number) {
  store.select(i);
  if (current === "canvas") canvas.flyTo(i);
  else if (current === "table") table?.reveal(i);
}

/** From the palette: an entry on the board is revealed; anything else opens its page. */
function go(id: string) {
  const i = store.index(id);
  if (i === null) return openId(id);
  if (!location.hash.startsWith("#/e/")) return reveal(i);
  location.hash = `#/canvas?focus=${encodeURIComponent(id)}`;
}

function showView(name: ViewName) {
  current = name;
  if (name === "table" && !table) table = createTableView(data, { onOpen: (i) => openId(data.cards.id[i]!) });
  if (name === "pictures" && !grid) grid = createGridView(data, { onOpen: (i) => openId(data.cards.id[i]!) });
  const el = name === "canvas" ? canvas.element : name === "table" ? table!.element : grid!.element;
  if (el.parentElement !== views) views.append(el);
  for (const child of views.children) (child as HTMLElement).hidden = child !== el;
  for (const tab of document.querySelectorAll<HTMLAnchorElement>(".tabs a")) tab.setAttribute("aria-current", String(tab.dataset.view === name));
  if (name === "canvas") canvas.resized();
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
  [...kindsBar.children].forEach((chip, n) => chip.setAttribute("aria-pressed", String(store.filter.kinds.has(kindOrder[n]!))));
});
filterInput.addEventListener("input", () => store.setFilter(filterInput.value));

// Routing: #/canvas (the default), #/table, #/pictures, #/e/<id> for a page.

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
    if (i !== null) {
      const back = h("a", { class: "button", href: `#/canvas?focus=${encodeURIComponent(id)}` }, "Show on the canvas");
      page.querySelector(".entry-head")?.append(h("p", { class: "entry-actions" }, back));
    }
    window.scrollTo(0, 0);
    await mountModels(page);
    return;
  }
  page.hidden = true;
  page.replaceChildren();
  workspace.hidden = false;
  document.body.classList.remove("reading");
  const [path, query = ""] = hash.slice(2).split("?");
  const name: ViewName = path === "table" ? "table" : path === "pictures" ? "pictures" : "canvas";
  showView(name);
  const focus = new URLSearchParams(query).get("focus");
  if (focus) {
    const i = store.index(focus);
    if (i !== null) requestAnimationFrame(() => reveal(i));
    history.replaceState(null, "", `#/${name}`);
  }
}

// Commands.

const onWorkspace = () => !workspace.hidden;
register(
  { id: "palette", label: "Find an entry or a command", keys: ["mod+k", "/"], run: () => openPalette(go), palette: false },
  { id: "help", label: "Show keyboard shortcuts", keys: ["?"], run: toggleHelp },
  { id: "view-canvas", label: "Canvas", keys: ["1"], run: () => (location.hash = "#/canvas") },
  { id: "view-table", label: "Table", keys: ["2"], run: () => (location.hash = "#/table") },
  { id: "view-pictures", label: "Pictures", keys: ["3"], run: () => (location.hash = "#/pictures") },
  { id: "fit", label: "Fit the whole board", keys: ["0"], run: () => canvas.fit(), when: () => onWorkspace() && current === "canvas" },
  { id: "zoom-in", label: "Zoom in", keys: ["+", "="], run: () => canvas.zoomBy(1.4), when: () => onWorkspace() && current === "canvas" },
  { id: "zoom-out", label: "Zoom out", keys: ["-"], run: () => canvas.zoomBy(1 / 1.4), when: () => onWorkspace() && current === "canvas" },
  { id: "links", label: "Show or hide every link", keys: ["l"], run: () => canvas.toggleAllLinks(), when: () => onWorkspace() && current === "canvas" },
  { id: "focus", label: "Fly to the selected entry", keys: ["f"], run: () => store.selected !== null && canvas.flyTo(store.selected), when: () => onWorkspace() && current === "canvas" && store.selected !== null },
  { id: "open", label: "Open the selected entry's page", keys: ["enter"], run: () => openId(data.cards.id[store.selected!]!), when: () => onWorkspace() && store.selected !== null },
  { id: "filter", label: "Filter by title or ID", keys: ["mod+f"], run: () => filterInput.focus(), when: onWorkspace },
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
        inspector.show(null);
        return;
      }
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
