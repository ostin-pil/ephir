// The table: the same entries as the canvas, as rows. Sorted by any column,
// filtered by the shared filter, and virtualised so ten thousand rows scroll
// as lightly as ten. Selecting a row selects the card.

import { Virtualizer, elementScroll, observeElementOffset, observeElementRect } from "@tanstack/virtual-core";
import type { CanvasData } from "../src/canvas.ts";
import { h, kindIcon, statusPill } from "./site.ts";
import { store } from "./state.ts";

const ROW = 34;

interface Column {
  key: string;
  label: string;
  width: string;
  value: (i: number) => string | number;
  cell?: (i: number) => Node | string;
}

export interface TableView {
  element: HTMLElement;
  resized(): void;
  reveal(i: number): void;
}

export function createTableView(data: CanvasData, opts: { onOpen: (i: number) => void }): TableView {
  const c = data.cards;
  let linkCount = c.id.map((_, i) => store.linksOf(i).length);
  const frameTitle = (i: number) => data.frames[c.frame[i]!]?.title ?? "";

  const columns: Column[] = [
    { key: "kind", label: "Kind", width: "120px", value: (i) => data.kinds[c.kind[i]!]!, cell: (i) => h("span", { class: "tkind" }, kindIcon(data.kinds[c.kind[i]!]!), data.kinds[c.kind[i]!]!) },
    { key: "id", label: "ID", width: "130px", value: (i) => c.id[i]!, cell: (i) => (c.id[i]!.includes("#") || c.id[i]!.includes("/") ? "" : h("code", {}, c.id[i]!)) },
    { key: "title", label: "Title", width: "minmax(240px, 3fr)", value: (i) => c.title[i]!.toLowerCase(), cell: (i) => c.title[i]! },
    { key: "status", label: "Status", width: "110px", value: (i) => c.status[i] ?? "", cell: (i) => statusPill(c.status[i] ?? undefined) ?? "" },
    { key: "links", label: "Links", width: "70px", value: (i) => linkCount[i]!, cell: (i) => String(linkCount[i]) },
    { key: "frame", label: "Page", width: "minmax(160px, 1.4fr)", value: (i) => frameTitle(i).toLowerCase(), cell: (i) => h("span", { class: "tframe" }, frameTitle(i)) },
  ];
  const template = columns.map((col) => col.width).join(" ");

  let sort = { key: "", dir: 1 };
  let rows: number[] = [];

  const head = h("div", { class: "thead", role: "row", style: `grid-template-columns: ${template}` },
    ...columns.map((col) => {
      const b = h("button", { class: "th", type: "button", role: "columnheader", "data-key": col.key }, col.label);
      b.addEventListener("click", () => {
        sort = sort.key === col.key ? { key: col.key, dir: -sort.dir } : { key: col.key, dir: 1 };
        refresh();
      });
      return b;
    }),
  );
  const count = h("span", { class: "tcount" });
  const spacer = h("div", { class: "tspacer" });
  const scroller = h("div", { class: "tbody", role: "rowgroup", tabindex: "0" }, spacer);
  const element = h("div", { class: "table-view", role: "grid", "aria-label": "Entries" }, h("div", { class: "table-top" }, count), head, scroller);

  const virtualizer = new Virtualizer<HTMLElement, HTMLElement>({
    count: 0,
    getScrollElement: () => scroller,
    estimateSize: () => ROW,
    overscan: 12,
    scrollToFn: elementScroll,
    observeElementRect,
    observeElementOffset,
    onChange: () => paint(),
  });
  virtualizer._didMount();

  function refresh() {
    rows = [];
    for (let i = 0; i < c.id.length; i++) if (store.matches(i)) rows.push(i);
    const col = columns.find((x) => x.key === sort.key);
    if (col) {
      const dir = sort.dir;
      rows.sort((a, b) => {
        const va = col.value(a), vb = col.value(b);
        return (va < vb ? -1 : va > vb ? 1 : 0) * dir || a - b;
      });
    }
    for (const th of head.children) {
      const k = (th as HTMLElement).dataset.key;
      th.setAttribute("aria-sort", k === sort.key ? (sort.dir > 0 ? "ascending" : "descending") : "none");
    }
    count.textContent = `${rows.length.toLocaleString()} of ${c.id.length.toLocaleString()} entries${store.filtering() ? ", filtered" : ""}`;
    virtualizer.setOptions({ ...virtualizer.options, count: rows.length });
    // Attaches to the scroll element (once it is in the page) and re-reads its size.
    virtualizer._willUpdate();
    virtualizer.measure();
    paint();
  }

  function paint() {
    spacer.style.height = `${virtualizer.getTotalSize()}px`;
    const items = virtualizer.getVirtualItems();
    const nodes = items.map((item) => {
      const i = rows[item.index]!;
      const row = h("div", { class: `trow${store.selected === i ? " selected" : ""}`, role: "row", style: `transform: translateY(${item.start}px); grid-template-columns: ${template}`, "data-i": String(i) },
        ...columns.map((col) => h("div", { class: `td td-${col.key}`, role: "gridcell" }, col.cell ? col.cell(i) : String(col.value(i)))),
      );
      return row;
    });
    spacer.replaceChildren(...nodes);
  }

  scroller.addEventListener("click", (e) => {
    const row = (e.target as HTMLElement).closest(".trow") as HTMLElement | null;
    if (row) store.select(Number(row.dataset.i));
  });
  scroller.addEventListener("dblclick", (e) => {
    const row = (e.target as HTMLElement).closest(".trow") as HTMLElement | null;
    if (row) opts.onOpen(Number(row.dataset.i));
  });
  scroller.addEventListener("keydown", (e) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const at = store.selected === null ? -1 : rows.indexOf(store.selected);
    const next = Math.max(0, Math.min(rows.length - 1, at + (e.key === "ArrowDown" ? 1 : -1)));
    if (rows[next] !== undefined) {
      store.select(rows[next]!);
      virtualizer.scrollToIndex(next, { align: "auto" });
    }
  });

  store.on("filter", refresh);
  store.on("selection", paint);
  // The filter's refresh follows, and draws the new titles.
  store.on("data", () => (linkCount = c.id.map((_, i) => store.linksOf(i).length)));
  refresh();

  return {
    element,
    resized: () => {
      virtualizer._willUpdate();
      virtualizer.measure();
      paint();
    },
    reveal(i) {
      const at = rows.indexOf(i);
      if (at >= 0) virtualizer.scrollToIndex(at, { align: "center" });
    },
  };
}
