// The canvas: every entry on one board, few links at a time.
//
// WebGL draws every frame and card, whatever the zoom. A DOM overlay adds what
// needs real text, chosen by how big a card is on screen: nothing when cards
// are specks, a title line when they are small, the full card when they are
// readable. While the camera moves the overlay only follows by one CSS
// transform; it is rebuilt when the camera settles. Links are drawn for the
// selected or hovered card only, unless all are asked for. A trace lights its
// own links and fades everything off it, until it is cleared.

import Flatbush from "flatbush";
import type { CanvasData } from "../src/canvas.ts";
import { type BoxInstance, type Camera, GLRenderer, type LineInstance, type RGBA, rgba } from "./gl.ts";
import { dark, h, kindColour, kindIcon, mediaUrl, statusPill } from "./site.ts";
import { store } from "./state.ts";

/** On-screen card width at which titles, then full cards, appear. */
const TITLE_AT = 56;
const FULL_AT = 210;
/** The most DOM cards the overlay will hold before it stops adding titles. */
const OVERLAY_BUDGET = 1400;
const SETTLE_MS = 110;
const FLY_MS = 320;

/** How each relation is drawn, in CANVAS_RELATIONS order. */
const LINK_STYLE: { style: number; width: number; alpha: number }[] = [
  { style: 0, width: 2, alpha: 0.9 }, // take
  { style: 1, width: 2, alpha: 0.9 }, // flip
  { style: 2, width: 2, alpha: 0.9 }, // leave-alone
  { style: 0, width: 3, alpha: 0.9 }, // supersedes
  { style: 0, width: 1.5, alpha: 0.8 }, // derived-from
  { style: 2, width: 1.5, alpha: 0.8 }, // made-by
  { style: 1, width: 1.5, alpha: 0.8 }, // shows
  { style: 0, width: 1, alpha: 0.55 }, // mentions
];

export interface CanvasView {
  element: HTMLElement;
  flyTo(card: number, select?: boolean): void;
  fit(): void;
  zoomBy(factor: number): void;
  toggleAllLinks(): void;
  /** Flies to show the whole lit trace. */
  fitTrace(): void;
  allLinks(): boolean;
  resized(): void;
  /** The current camera and view size, for debugging and tests. */
  state(): { camera: Camera; width: number; height: number };
}

export function createCanvasView(data: CanvasData, opts: { onOpen: (id: string) => void; onFrame: (entry: string) => void }): CanvasView {
  const glCanvas = h("canvas", { class: "gl" });
  const overlay = h("div", { class: "overlay" });
  const zoomLabel = h("button", { class: "tool zoom-level", type: "button", title: "Fit the board (0)" }, "100%");
  const linksButton = h("button", { class: "tool", type: "button", title: "Show every link (L)", "aria-pressed": "false" }, "All links");
  const toolbar = h("div", { class: "canvas-toolbar" },
    (() => { const b = h("button", { class: "tool", type: "button", title: "Zoom out (-)" }, "−"); b.addEventListener("click", () => view.zoomBy(1 / 1.4)); return b; })(),
    zoomLabel,
    (() => { const b = h("button", { class: "tool", type: "button", title: "Zoom in (+)" }, "+"); b.addEventListener("click", () => view.zoomBy(1.4)); return b; })(),
    linksButton,
  );
  const element = h("div", { class: "canvas-view" }, glCanvas, overlay, toolbar);
  zoomLabel.addEventListener("click", () => view.fit());
  linksButton.addEventListener("click", () => view.toggleAllLinks());

  const gl = new GLRenderer(glCanvas);
  const c = data.cards;
  const n = c.id.length;

  // Spatial index for hit-testing and for finding what is on screen.
  const frameByEntry = new Map<string, number>();
  data.frames.forEach((f, i) => f.entry && frameByEntry.set(f.entry, i));
  const cardIndex = new Flatbush(Math.max(1, n));
  for (let i = 0; i < n; i++) cardIndex.add(c.x[i]!, c.y[i]!, c.x[i]! + c.w[i]!, c.y[i]! + c.h[i]!);
  if (n === 0) cardIndex.add(0, 0, 0, 0);
  cardIndex.finish();

  let camera: Camera = { x: 0, y: 0, scale: 1 };
  let overlayCamera: Camera = camera;
  let showAll = false;

  // Colours follow the theme.
  let theme = palette();
  function palette() {
    const d = dark();
    return {
      background: rgba(d ? "#17161a" : "#f5f4f0"),
      frameFill: rgba(d ? "#1c1b20" : "#ecebe6"),
      frameBorder: rgba(d ? "#2a2930" : "#dedbd2"),
      card: rgba(d ? "#2e2d35" : "#ffffff"),
      cardBorder: rgba(d ? "#403e48" : "#e1ded6"),
      selected: rgba(d ? "#a597ff" : "#5b4bc4"),
      hover: rgba(d ? "#8c8794" : "#8a8478"),
      faint: rgba(d ? "#77727f" : "#8a8478", d ? 0.14 : 0.12),
    };
  }

  function buildBoxes() {
    gl.background = theme.background;
    gl.setBoxes("frames", data.frames.map((f) => ({ x: f.x, y: f.y, w: f.w, h: f.h, fill: theme.frameFill, border: theme.frameBorder, stripe: [0, 0, 0, 0], radius: 12 })));
    gl.setLines("all", []);
    gl.setBoxes(
      "cards",
      c.id.map((_, i) => ({ x: c.x[i]!, y: c.y[i]!, w: c.w[i]!, h: c.h[i]!, fill: theme.card, border: theme.cardBorder, stripe: rgba(kindColour(data.kinds[c.kind[i]!]!)), radius: 8 })),
    );
    gl.setLines("trace", []);
    gl.setLines("focus", []);
    gl.setBoxes("ring", []);
    gl.setBoxes("trace-ring", []);
    if (showAll) buildAllLinks();
    applyFade();
    updateTrace();
    updateFocus();
  }

  /** Where a link to an entry lands: its card, or its frame for a page. As in data.links. */
  function endOf(id: string): number | null {
    const card = store.index(id);
    if (card !== null) return card;
    const f = frameByEntry.get(id);
    return f === undefined ? null : -(f + 1);
  }

  /** The trace's links in the accent, styled by relation, with rings round its root and its frames. */
  function updateTrace() {
    const t = store.trace;
    const lines: LineInstance[] = [];
    const rings: BoxInstance[] = [];
    if (t) {
      for (const l of t.data.links) {
        const a = endOf(l.from);
        const b = endOf(l.to);
        if (a === null || b === null || a === b) continue;
        const [ax, ay] = end(a);
        const [bx, by] = end(b);
        const r = data.relations.indexOf(l.relation);
        const s = LINK_STYLE[r] ?? LINK_STYLE[7]!;
        lines.push({ ax, ay, bx, by, colour: [theme.selected[0], theme.selected[1], theme.selected[2], s.alpha], style: s.style, width: s.width + 0.5 });
      }
      const ring = (x: number, y: number, w: number, h: number, pad: number, radius: number, alpha: number): BoxInstance =>
        ({ x: x - pad, y: y - pad, w: w + pad * 2, h: h + pad * 2, fill: [0, 0, 0, 0], border: [theme.selected[0], theme.selected[1], theme.selected[2], alpha], stripe: [0, 0, 0, 0], radius });
      for (const node of [t.data.root, ...t.data.back, ...t.data.forward]) {
        const f = store.index(node.id) === null ? frameByEntry.get(node.id) : undefined;
        if (f === undefined) continue;
        const fr = data.frames[f]!;
        rings.push(ring(fr.x, fr.y, fr.w, fr.h, 3, 14, 0.7));
      }
      // The root carries two rings, so it reads as where the trace starts even when not selected.
      const root = t.root;
      if (root !== null) for (const pad of [8, 11]) rings.push(ring(c.x[root]!, c.y[root]!, c.w[root]!, c.h[root]!, pad, 8 + pad, 0.9));
    }
    gl.setLines("trace", lines);
    gl.setBoxes("trace-ring", rings);
    request();
  }

  function traceBox(): { x: number; y: number; w: number; h: number } | null {
    const t = store.trace;
    if (!t) return null;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    const take = (x: number, y: number, w: number, h: number) => {
      x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x + w); y1 = Math.max(y1, y + h);
    };
    for (const i of t.cards) take(c.x[i]!, c.y[i]!, c.w[i]!, c.h[i]!);
    for (const node of [t.data.root, ...t.data.back, ...t.data.forward]) {
      const f = store.index(node.id) === null ? frameByEntry.get(node.id) : undefined;
      if (f !== undefined) take(data.frames[f]!.x, data.frames[f]!.y, 48, 44);
    }
    return x0 === Infinity ? null : { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  }

  function end(v: number): [number, number] {
    if (v >= 0) return [c.x[v]! + c.w[v]! / 2, c.y[v]! + c.h[v]! / 2];
    const f = data.frames[-v - 1]!;
    return [f.x + 24, f.y + 22];
  }

  function line(k: number, colour: RGBA, styled: boolean): LineInstance {
    const [ax, ay] = end(data.links[k]!);
    const [bx, by] = end(data.links[k + 1]!);
    const s = LINK_STYLE[data.links[k + 2]!] ?? LINK_STYLE[7]!;
    return styled
      ? { ax, ay, bx, by, colour: [colour[0], colour[1], colour[2], s.alpha], style: s.style, width: s.width }
      : { ax, ay, bx, by, colour, style: 0, width: 1 };
  }

  function buildAllLinks() {
    const lines: LineInstance[] = [];
    for (let k = 0; k < data.links.length; k += 3) lines.push(line(k, theme.faint, false));
    gl.setLines("all", lines);
  }

  /** Links of the selected card in the accent, styled by relation; the hovered card's in grey. */
  function updateFocus() {
    const lines: LineInstance[] = [];
    const sel = store.selected;
    const hov = store.hovered;
    if (hov !== null && hov !== sel) for (const k of store.linksOf(hov)) lines.push(line(k, theme.hover, true));
    // Under a trace the selection only rings its card: the trace's own links are what is lit.
    if (sel !== null && !store.trace) for (const k of store.linksOf(sel)) lines.push(line(k, theme.selected, true));
    gl.setLines("focus", lines);
    // A ring round the selected card.
    gl.setBoxes(
      "ring",
      sel === null ? [] : [{ x: c.x[sel]! - 4, y: c.y[sel]! - 4, w: c.w[sel]! + 8, h: c.h[sel]! + 8, fill: [0, 0, 0, 0], border: theme.selected, stripe: [0, 0, 0, 0], radius: 11 }],
    );
    request();
  }

  /** Showcase: what is not selected, not a neighbour or not matching the filter fades rather than hides. */
  function applyFade() {
    const sel = store.selected;
    const near = sel === null || store.trace ? null : store.neighbours(sel);
    const filtering = store.filtering();
    gl.setBoxAlpha("cards", (i) => {
      let a = 1;
      if (filtering && !store.matches(i)) a = 0.12;
      if (near && i !== sel && !near.has(i)) a = Math.min(a, 0.22);
      return a;
    });
    request();
    scheduleOverlay(0);
  }

  // Drawing.

  let frameRequested = false;
  function request() {
    if (frameRequested) return;
    frameRequested = true;
    requestAnimationFrame(() => {
      frameRequested = false;
      gl.draw(camera);
      followOverlay();
      zoomLabel.textContent = `${Math.round(camera.scale * 100)}%`;
    });
  }

  function setCamera(next: Camera, settle = true) {
    camera = next;
    request();
    if (settle) scheduleOverlay(SETTLE_MS);
  }

  // The overlay.

  let settleTimer = 0;
  function scheduleOverlay(ms: number) {
    clearTimeout(settleTimer);
    settleTimer = window.setTimeout(buildOverlay, ms);
  }

  /** While moving, the overlay rides on one transform from where it was built. */
  function followOverlay() {
    const k = camera.scale / overlayCamera.scale;
    const tx = (overlayCamera.x - camera.x) * camera.scale;
    const ty = (overlayCamera.y - camera.y) * camera.scale;
    overlay.style.transform = `translate(${tx}px, ${ty}px) scale(${k})`;
  }

  function screen(x: number, y: number): [number, number] {
    return [(x - camera.x) * camera.scale, (y - camera.y) * camera.scale];
  }

  function buildOverlay() {
    overlayCamera = { ...camera };
    near = store.selected === null || store.trace ? null : store.neighbours(store.selected);
    overlay.style.transform = "";
    const { width, height } = viewSize();
    const s = camera.scale;
    const x0 = camera.x, y0 = camera.y, x1 = x0 + width / s, y1 = y0 + height / s;
    const nodes: Node[] = [];

    for (let f = 0; f < data.frames.length; f++) {
      const fr = data.frames[f]!;
      if (fr.x > x1 || fr.y > y1 || fr.x + fr.w < x0 || fr.y + fr.h < y0) continue;
      if (fr.w * s < 90) continue;
      const [sx, sy] = screen(fr.x, fr.y);
      const label = h("button", { class: "frame-label", type: "button", style: `transform: translate(${sx + 6}px, ${44 * s >= 26 ? sy + 10 * s : sy - 26}px); max-width: ${Math.max(60, fr.w * s - 12)}px` },
        h("span", { class: "frame-title" }, fr.title), h("span", { class: "frame-count" }, String(fr.members)));
      if (fr.entry) label.addEventListener("click", () => opts.onFrame(fr.entry!));
      nodes.push(label);
    }

    const cw = 240 * s;
    if (cw >= TITLE_AT) {
      const visible = cardIndex.search(x0, y0, x1, y1);
      const full = cw >= FULL_AT;
      if (visible.length <= OVERLAY_BUDGET) {
        for (const i of visible) nodes.push(full ? fullCard(i) : titleCard(i));
      }
    }
    overlay.replaceChildren(...nodes);
  }

  function boxStyle(i: number) {
    const [sx, sy] = screen(c.x[i]!, c.y[i]!);
    return `transform: translate(${sx}px, ${sy}px); width: ${c.w[i]! * camera.scale}px; height: ${c.h[i]! * camera.scale}px`;
  }

  /** The selection's neighbours, worked out once per overlay build. */
  let near: Set<number> | null = null;
  function dimClass(i: number) {
    const sel = store.selected;
    if (store.filtering() && !store.matches(i)) return " dim";
    if (near && i !== sel && !near.has(i)) return " dim";
    return "";
  }

  function titleCard(i: number): HTMLElement {
    const thumb = c.thumb[i];
    return h("div", { class: `ocard ocard-title${thumb ? " ocard-media" : ""}${dimClass(i)}`, style: boxStyle(i), "data-i": String(i) },
      thumb ? h("img", { src: mediaUrl(thumb), alt: "", loading: "lazy", decoding: "async" }) : null,
      h("span", { class: "otitle" }, c.title[i]!),
    );
  }

  function fullCard(i: number): HTMLElement {
    const kind = data.kinds[c.kind[i]!]!;
    const thumb = c.thumb[i];
    const id = c.id[i]!;
    const showId = !id.includes("#") && !id.includes("/") && id !== c.title[i];
    return h("div", { class: `ocard ocard-full${thumb ? " ocard-media" : ""}${dimClass(i)}`, style: boxStyle(i), "data-i": String(i) },
      thumb ? h("img", { src: mediaUrl(thumb), alt: "", loading: "lazy", decoding: "async" }) : null,
      h("div", { class: "obody" },
        h("div", { class: "ometa" }, kindIcon(kind), showId ? h("code", {}, id) : null, statusPill(c.status[i] ?? undefined)),
        h("div", { class: "otitle" }, c.title[i]!),
      ),
    );
  }

  // Camera helpers.

  function viewSize() {
    return { width: element.clientWidth || innerWidth, height: element.clientHeight || innerHeight };
  }

  const minScale = () => {
    const { width, height } = viewSize();
    return Math.min(width / data.bounds.w, height / data.bounds.h) * 0.4;
  };
  const MAX_SCALE = 3;
  const clampScale = (s: number) => Math.max(minScale(), Math.min(MAX_SCALE, s));

  function zoomAt(px: number, py: number, factor: number) {
    const s = clampScale(camera.scale * factor);
    const wx = camera.x + px / camera.scale;
    const wy = camera.y + py / camera.scale;
    setCamera({ x: wx - px / s, y: wy - py / s, scale: s });
  }

  let flight = 0;
  function cancelFlight() {
    cancelAnimationFrame(flight);
    flight = 0;
  }

  function flyCamera(target: Camera) {
    cancelFlight();
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return setCamera(target);
    const from = { ...camera };
    const start = performance.now();
    // Interpolate the zoom in log space so it feels even.
    const step = (now: number) => {
      const t = Math.min(1, (now - start) / FLY_MS);
      const e = 1 - Math.pow(1 - t, 3);
      const s = Math.exp(Math.log(from.scale) + (Math.log(target.scale) - Math.log(from.scale)) * e);
      const { width, height } = viewSize();
      const cx = from.x + width / 2 / from.scale + (target.x + width / 2 / target.scale - (from.x + width / 2 / from.scale)) * e;
      const cy = from.y + height / 2 / from.scale + (target.y + height / 2 / target.scale - (from.y + height / 2 / from.scale)) * e;
      setCamera({ x: cx - width / 2 / s, y: cy - height / 2 / s, scale: s }, t === 1);
      if (t < 1) flight = requestAnimationFrame(step);
      else flight = 0;
    };
    flight = requestAnimationFrame(step);
  }

  function cameraFor(box: { x: number; y: number; w: number; h: number }, minScale = 0, maxScale = MAX_SCALE): Camera {
    const { width, height } = viewSize();
    const s = clampScale(Math.min(maxScale, Math.max(minScale, Math.min(width / (box.w * 1.15), height / (box.h * 1.15)))));
    return { x: box.x + box.w / 2 - width / 2 / s, y: box.y + box.h / 2 - height / 2 / s, scale: s };
  }

  // Input.

  function hit(px: number, py: number): number | null {
    const wx = camera.x + px / camera.scale;
    const wy = camera.y + py / camera.scale;
    const found = cardIndex.search(wx, wy, wx, wy);
    return found.length ? found[found.length - 1]! : null;
  }

  function local(e: { clientX: number; clientY: number }): [number, number] {
    const r = element.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  }

  let drag: { x: number; y: number; cam: Camera; moved: boolean; id: number } | null = null;

  element.addEventListener("pointerdown", (e) => {
    if ((e.target as HTMLElement).closest(".canvas-toolbar, .frame-label")) return;
    cancelFlight();
    const [x, y] = local(e);
    drag = { x, y, cam: { ...camera }, moved: false, id: e.pointerId };
    element.setPointerCapture(e.pointerId);
  });

  element.addEventListener("pointermove", (e) => {
    const [x, y] = local(e);
    if (drag && drag.id === e.pointerId) {
      if (!drag.moved && Math.hypot(x - drag.x, y - drag.y) > 3) {
        drag.moved = true;
        element.classList.add("panning");
      }
      if (drag.moved) setCamera({ ...drag.cam, x: drag.cam.x - (x - drag.x) / camera.scale, y: drag.cam.y - (y - drag.y) / camera.scale });
      return;
    }
    store.hover(hit(x, y));
  });

  element.addEventListener("pointerup", (e) => {
    if (!drag || drag.id !== e.pointerId) return;
    element.classList.remove("panning");
    if (!drag.moved) {
      const [x, y] = local(e);
      store.select(hit(x, y));
    }
    drag = null;
  });

  element.addEventListener("pointerleave", () => store.hover(null));

  element.addEventListener("dblclick", (e) => {
    const [x, y] = local(e);
    const i = hit(x, y);
    if (i !== null) opts.onOpen(c.id[i]!);
  });

  element.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      cancelFlight();
      const [x, y] = local(e);
      // A pinch arrives as a wheel with ctrlKey. A mouse wheel moves in whole
      // lines or large steps; a trackpad scroll in small fractional ones and pans.
      const mouse = e.deltaMode !== 0 || (e.deltaX === 0 && Math.abs(e.deltaY) >= 50 && Number.isInteger(e.deltaY));
      if (e.ctrlKey || e.metaKey || mouse) {
        const unit = e.deltaMode === 1 ? 16 : 1;
        zoomAt(x, y, Math.exp(-e.deltaY * unit * (e.ctrlKey ? 0.01 : 0.0018)));
      } else {
        setCamera({ ...camera, x: camera.x + e.deltaX / camera.scale, y: camera.y + e.deltaY / camera.scale });
      }
    },
    { passive: false },
  );

  // Changes from the shared state.

  store.on("selection", () => {
    applyFade();
    updateFocus();
  });
  store.on("hover", () => {
    element.style.cursor = store.hovered !== null ? "pointer" : "";
    updateFocus();
  });
  store.on("filter", applyFade);
  store.on("trace", () => {
    applyFade();
    updateTrace();
    updateFocus();
  });
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
    theme = palette();
    buildBoxes();
  });
  new ResizeObserver(() => view.resized()).observe(element);

  const view: CanvasView = {
    element,
    flyTo(card, select = true) {
      if (select) store.select(card);
      const box = { x: c.x[card]!, y: c.y[card]!, w: c.w[card]!, h: c.h[card]! };
      // Close enough to read the card and its neighbours.
      const target = cameraFor({ x: box.x - 600, y: box.y - 300, w: box.w + 1200, h: box.h + 600 }, 0.75);
      flyCamera(target);
    },
    fit() {
      flyCamera(cameraFor(data.bounds));
    },
    zoomBy(factor) {
      const { width, height } = viewSize();
      zoomAt(width / 2, height / 2, factor);
    },
    toggleAllLinks() {
      showAll = !showAll;
      linksButton.setAttribute("aria-pressed", String(showAll));
      if (showAll) buildAllLinks();
      else gl.setLines("all", []);
      request();
    },
    allLinks: () => showAll,
    fitTrace() {
      const box = traceBox();
      // Never closer than reading distance: a short trace should not fill the screen with one card.
      if (box) flyCamera(cameraFor({ x: box.x - 40, y: box.y - 40, w: box.w + 80, h: box.h + 80 }, 0, 0.9));
    },
    state: () => ({ camera: { ...camera }, ...viewSize() }),
    resized() {
      request();
      scheduleOverlay(SETTLE_MS);
    },
  };

  buildBoxes();
  camera = cameraFor(data.bounds);
  setCamera(camera);
  return view;
}
