// Pictures: every entry with an image, as a wall. The same filter and the same
// selection as the canvas and the table.

import type { CanvasData } from "../src/canvas.ts";
import { h, kindIcon, mediaUrl } from "./site.ts";
import { store } from "./state.ts";

export interface GridView {
  element: HTMLElement;
}

export function createGridView(data: CanvasData, opts: { onOpen: (i: number) => void }): GridView {
  const c = data.cards;
  const withImage = c.id.map((_, i) => i).filter((i) => c.thumb[i]);
  const wall = h("div", { class: "wall" });
  const count = h("span", { class: "tcount" });
  const element = h("div", { class: "grid-view" }, h("div", { class: "table-top" }, count), wall);

  const tiles = new Map<number, HTMLElement>();
  for (const i of withImage) {
    const tile = h("button", { class: "tile", type: "button", "data-i": String(i), title: c.title[i]! },
      h("img", { src: mediaUrl(c.thumb[i]!), alt: "", loading: "lazy", decoding: "async" }),
      h("span", { class: "tile-title" }, kindIcon(data.kinds[c.kind[i]!]!), h("span", {}, c.title[i]!)),
    );
    tile.addEventListener("click", () => store.select(i));
    tile.addEventListener("dblclick", () => opts.onOpen(i));
    tiles.set(i, tile);
  }

  function refresh() {
    const shown = withImage.filter((i) => store.matches(i));
    count.textContent = withImage.length
      ? `${shown.length.toLocaleString()} of ${withImage.length.toLocaleString()} pictures${store.filtering() ? ", filtered" : ""}`
      : "No entry here has a picture.";
    wall.replaceChildren(...shown.map((i) => tiles.get(i)!));
    if (withImage.length && shown.length === 0) wall.append(h("p", { class: "empty" }, "No picture's title or ID matches the filter."));
    mark();
  }

  function mark() {
    for (const [i, tile] of tiles) tile.classList.toggle("selected", store.selected === i);
  }

  store.on("filter", refresh);
  store.on("selection", mark);
  store.on("data", () => {
    for (const [i, tile] of tiles) {
      tile.title = c.title[i]!;
      tile.querySelector(".tile-title > span:last-child")!.textContent = c.title[i]!;
    }
  });
  refresh();
  return { element };
}
