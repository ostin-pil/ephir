// The canvas: every entry on one board, few links at a time.
//
// WebGL draws every frame and card, whatever the zoom. A DOM overlay adds what
// needs real text, chosen by how big a card is on screen: nothing when cards
// are specks, a title line when they are small, the full card when they are
// readable. Pictures and model stills are drawn by WebGL too (web/media.ts),
// and the model under the pointer turns. While the camera moves the overlay
// only follows by one CSS transform; it is rebuilt when the camera settles. Links are drawn for the
// selected or hovered card only, unless all are asked for. A lit card is filled
// with its kind's full colour and the rest wait in the same hue paled: the
// selection lights its neighbours, a filter what matches it, and a trace every
// card on it, which it also outlines and joins, until it is cleared.
//
// Cards and frames can be dragged. A card moves when it is big enough to grab;
// a frame by its title, or anywhere in it once its cards are specks; empty
// board, Space+drag and the middle button pan. A move is drawn as it happens,
// then sent to the server, which keeps it in the store and answers with the
// frame as it now lays out (src/placement.ts). Every move can be undone.

import Flatbush from "flatbush";
import type { CanvasData } from "../src/canvas.ts";
import { type BoxInstance, type Camera, GLRenderer, type LineInstance, type RGBA, rgba } from "./gl.ts";
import { CanvasMedia, type MediaStats } from "./media.ts";
import { HEADER, type HandChange, frameBox } from "../src/placement.ts";
import type { Placed } from "../src/server/app.ts";
import { cssKind, h, kindFill, kindIcon, kindPale, mediaUrl, site, statusPill } from "./site.ts";
import { type Distance, distanceOf, placesOf, spread } from "./places.ts";
import { store } from "./state.ts";
import { colour, onTheme } from "./theme.ts";

/** On-screen card width at which titles, then full cards, appear. */
const TITLE_AT = 56;
const FULL_AT = 150;
/** The most DOM cards the overlay will hold before it stops adding titles. */
const OVERLAY_BUDGET = 1400;
const SETTLE_MS = 110;
/** On-screen card width from which the model under the pointer turns live. */
const LIVE_AT = 100;
/** On-screen card width from which the cards in view get the larger thumbnails. */
const LARGE_AT = 96;
/** On-screen card width from which a card can be dragged; below it, dragging in a frame moves the frame. */
const MOVE_AT = 40;
const FLY_MS = 320;
/** On-screen card width below which the board is far: lit cards become marks drawn large enough to see. */
const FAR_AT = 18;
/** On-screen card width from which links run behind the cards rather than over them. */
const UNDER_AT = 60;
/** Screen room kept left of the board when it is fitted, for the names of places. */
const GUTTER = 150;
/** On-screen width under which a frame carries no title of its own, and its place is named beside the board. */
const FRAME_LABEL_AT = 90;
/** The scale each distance button flies to, about the selection or the middle of the view. */
const PAGES_SCALE = 0.15;
const ENTRIES_SCALE = 0.9;
/** Least on-screen size of a mark far out, in pixels: a lit card, one on the trace, and the selected one. */
const MARK = { lit: [8, 5], traced: [9, 7], chosen: [13, 11] } as const;
const NONE: RGBA = [0, 0, 0, 0];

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
  /** Flies to a distance: the whole project, its pages, or its entries to read. */
  goTo(distance: Distance): void;
  allLinks(): boolean;
  resized(): void;
  /** The current camera and view size, for debugging and tests. */
  state(): { camera: Camera; width: number; height: number };
  /** Puts the camera where it was, as `state` gave it, after the page was loaded again. */
  look(camera: Camera): void;
  /**
   * Takes a rebuild that left the same cards and frames on the board: new
   * titles, statuses, places and frame titles. The page checks that first
   * (`sameBoard` in board.ts); the links come through the store. `moves` is
   * what `moves()` said before `fresh` was asked for. False, changing
   * nothing, while a card or frame is being dragged or a move is being kept,
   * or when one was made since: `fresh` may not have it, so ask again.
   */
  update(fresh: CanvasData, moves: number): boolean;
  /** Counts the moves sent to the server, so a payload asked for before one is known to be stale. */
  moves(): number;
  /** What the media layer holds and how long it took, for debugging and benches. */
  media(): MediaStats;
  /** Undoes or redoes the last placement; false when there is none. */
  undo(): boolean;
  redo(): boolean;
  /** Returns a card, or its frame, to where the layout puts it. */
  unplaceCard(card: number): void;
  unplaceFrame(card: number): void;
  /** Lays the board out fresh, forgetting where the layout put things; hand placement stays. */
  relayout(): Promise<void>;
  /** Draws the links again after the store's were changed (store.setLinks). */
  linksChanged(): void;
  /** Whether a card, or its frame, was placed by hand. */
  placed(card: number): { card: boolean; frame: boolean };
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
  const distanceButtons = new Map<Distance, HTMLButtonElement>();
  const distances = h("div", { class: "distances", role: "group", "aria-label": "How close to look" },
    ...([["project", "Project", "The whole project (0)"], ["pages", "Pages", "Close enough to read pages"], ["entries", "Entries", "Close enough to read entries"]] as const).map(([d, label, title]) => {
      const b = h("button", { class: "tool", type: "button", title, "aria-pressed": "false" }, label) as HTMLButtonElement;
      b.addEventListener("click", () => view.goTo(d));
      distanceButtons.set(d, b);
      return b;
    }),
  );
  toolbar.prepend(distances);
  const element = h("div", { class: "canvas-view" }, glCanvas, overlay, toolbar);
  zoomLabel.addEventListener("click", () => view.fit());
  linksButton.addEventListener("click", () => view.toggleAllLinks());

  const gl = new GLRenderer(glCanvas);
  const media = new CanvasMedia(gl, data, () => {
    buildPictures();
    request();
  });
  const c = data.cards;
  const n = c.id.length;

  // Spatial index for hit-testing and for finding what is on screen, made
  // again when cards move.
  let cardIndex = indexCards();
  function indexCards() {
    const index = new Flatbush(Math.max(1, n));
    for (let i = 0; i < n; i++) index.add(c.x[i]!, c.y[i]!, c.x[i]! + c.w[i]!, c.y[i]! + c.h[i]!);
    if (n === 0) index.add(0, 0, 0, 0);
    index.finish();
    return index;
  }
  /** Each frame's cards. */
  const members: number[][] = data.frames.map(() => []);
  for (let i = 0; i < n; i++) members[c.frame[i]!]!.push(i);
  const frameIndex = new Map(data.frames.map((f, k) => [f.id, k]));
  const frameByEntry = new Map<string, number>();
  data.frames.forEach((f, i) => f.entry && frameByEntry.set(f.entry, i));

  let camera: Camera = { x: 0, y: 0, scale: 1 };
  let overlayCamera: Camera = camera;
  let showAll = false;

  // Colours follow the theme.
  let theme = palette();
  function palette() {
    return {
      background: rgba(colour("--bg")),
      frameFill: rgba(colour("--frame")),
      selected: rgba(colour("--accent")),
      hover: rgba(colour("--muted")),
      faint: rgba(colour("--muted"), 0.13),
      fill: data.kinds.map((k) => rgba(kindFill(k))),
      pale: data.kinds.map((k) => rgba(kindPale(k))),
    };
  }

  function buildBoxes() {
    gl.background = theme.background;
    gl.setBoxes("frames", data.frames.map((f) => ({ x: f.x, y: f.y, w: f.w, h: f.h, fill: theme.frameFill, border: NONE, stripe: NONE, radius: 16 })));
    gl.setLines("all", []);
    // Close in, links run behind the cards; far out, over them. Both layers exist so the order holds.
    gl.setLines("trace-under", []);
    gl.setLines("focus-under", []);
    gl.setBoxes(
      "cards",
      c.id.map((_, i) => ({ x: c.x[i]!, y: c.y[i]!, w: c.w[i]!, h: c.h[i]!, fill: theme.pale[c.kind[i]!]!, border: NONE, stripe: NONE, radius: 8 })),
    );
    gl.setPictures("pictures", [], media.small.arrays);
    gl.setPictures("pictures-near", [], media.large.arrays);
    gl.setPictures("live", [], null);
    gl.setLines("trace", []);
    gl.setLines("focus", []);
    gl.setBoxes("marks", []);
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

  /** The trace's links in ink, styled by relation, with a ring round every card and frame on it. */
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
      const ring = (x: number, y: number, w: number, h: number, pad: number, radius: number, line: number): BoxInstance =>
        ({ x: x - pad, y: y - pad, w: w + pad * 2, h: h + pad * 2, fill: NONE, border: theme.selected, stripe: NONE, radius, line });
      for (const node of [t.data.root, ...t.data.back, ...t.data.forward]) {
        const f = store.index(node.id) === null ? frameByEntry.get(node.id) : undefined;
        if (f === undefined) continue;
        const fr = data.frames[f]!;
        rings.push(ring(fr.x, fr.y, fr.w, fr.h, 3, 18, 2.5));
      }
      // The root's ring is the heavier, so it reads as where the trace starts even when not selected.
      for (const i of t.cards) rings.push(i === t.root ? ring(c.x[i]!, c.y[i]!, c.w[i]!, c.h[i]!, 5, 12, 5) : ring(c.x[i]!, c.y[i]!, c.w[i]!, c.h[i]!, 2.5, 10, 2.5));
    }
    traceLines = lines;
    traceRings = rings;
    placeLayers();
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

  /** Links of the selected card in ink, styled by relation; the hovered card's in grey. */
  function updateFocus() {
    const lines: LineInstance[] = [];
    const sel = store.selected;
    const hov = store.hovered;
    if (hov !== null && hov !== sel) for (const k of store.linksOf(hov)) lines.push(line(k, theme.hover, true));
    // Under a trace the selection only rings its card: the trace's own links are what is lit.
    if (sel !== null && !store.trace) for (const k of store.linksOf(sel)) lines.push(line(k, theme.selected, true));
    focusLines = lines;
    // A ring round the selected card.
    selRing = sel === null ? [] : [{ x: c.x[sel]! - 4, y: c.y[sel]! - 4, w: c.w[sel]! + 8, h: c.h[sel]! + 8, fill: NONE, border: theme.selected, stripe: NONE, radius: 12, line: 4 }];
    placeLayers();
  }

  // Which distance the board is seen from decides where links and rings go.
  let traceLines: LineInstance[] = [];
  let focusLines: LineInstance[] = [];
  let traceRings: BoxInstance[] = [];
  let selRing: BoxInstance[] = [];
  const farAt = (scale: number) => 240 * scale < FAR_AT;
  const underAt = (scale: number) => 240 * scale >= UNDER_AT;
  let far = farAt(camera.scale);
  /** Below reading size, links run over the cards and the marks carry the rings; from it, links run under and rings are drawn round the cards. */
  let under = underAt(camera.scale);

  /** Puts the links, rings and marks in the layers the distance calls for. */
  function placeLayers() {
    gl.setLines(under ? "trace-under" : "trace", traceLines);
    gl.setLines(under ? "trace" : "trace-under", []);
    gl.setLines(under ? "focus-under" : "focus", focusLines);
    gl.setLines(under ? "focus" : "focus-under", []);
    // On a small card a ring would cover the colour it marks: the marks carry the trace and the selection there.
    gl.setBoxes("trace-ring", under ? traceRings : []);
    gl.setBoxes("ring", under ? selRing : []);
    request();
  }

  /** Called as the camera moves: crossing a distance moves the layers. */
  function checkDistance() {
    const f = farAt(camera.scale);
    const u = underAt(camera.scale);
    if (f === far && u === under) return;
    far = f;
    under = u;
    placeLayers();
    buildMarks();
  }

  /**
   * Below reading size, a card on the trace stands on a halo of the frame's
   * colour with an ink ring outside it, so the ring never covers its colour,
   * and the selected one is ringed the heavier. Far out every lit card is
   * also drawn again no smaller than MARK, so a lit entry is found however
   * far out. A card with a picture keeps its picture until it is far.
   */
  function buildMarks() {
    if (under) return gl.setBoxes("marks", []);
    const lit = lighting();
    const fill = cardFill(lit);
    const traced = store.trace?.cards ?? new Set<number>();
    const sel = store.selected;
    const plain: BoxInstance[] = [];
    const rung: BoxInstance[] = [];
    const box = (i: number, [minW, minH]: readonly [number, number], f: RGBA, border: RGBA, pad = 0, line = 1): BoxInstance =>
      ({ x: c.x[i]!, y: c.y[i]!, w: c.w[i]!, h: c.h[i]!, fill: f, border, stripe: NONE, radius: 2, line, minW, minH, pad });
    const ringed = (i: number) => {
      const size = i === sel ? MARK.chosen : MARK.traced;
      const line = i === sel ? 2.6 : 1.6;
      if (far || !media.has(i)) rung.push(box(i, size, theme.frameFill, NONE, 2.6), box(i, size, fill(i), NONE));
      rung.push(box(i, size, NONE, theme.selected, line, line));
    };
    if (far) {
      for (let i = 0; i < n; i++) {
        if (i === sel || traced.has(i)) continue;
        if (lit(i)) plain.push(box(i, MARK.lit, fill(i), NONE));
      }
    }
    for (const i of traced) if (i !== sel) ringed(i);
    if (sel !== null) ringed(sel);
    gl.setBoxes("marks", [...plain, ...rung]);
    request();
  }

  /**
   * Which cards are lit: what the filter or the trace matches, and of that the
   * selected card and its neighbours. Under a trace the selection lights
   * nothing of its own. With neither, no card is lit.
   */
  function lighting(): (i: number) => boolean {
    const sel = store.selected;
    const around = sel === null || store.trace ? null : store.neighbours(sel);
    const filtering = store.filtering();
    if (!around && !filtering) return () => false;
    return (i) => (!filtering || store.matches(i)) && (!around || i === sel || around.has(i));
  }

  /** What the filter leaves out fades as well as paling, but never hides. */
  const cardAlpha = (i: number) => (store.filtering() && !store.matches(i) ? 0.45 : 1);

  function cardFill(lit: (i: number) => boolean): (i: number) => RGBA {
    // A faded card is mixed with the frame it sits on rather than made see-through,
    // so the links running behind the cards stay behind it.
    const [fr, fg, fb] = theme.frameFill;
    return (i) => {
      const [r, g, b] = (lit(i) ? theme.fill : theme.pale)[c.kind[i]!]!;
      const a = cardAlpha(i);
      return [fr + (r - fr) * a, fg + (g - fg) * a, fb + (b - fb) * a, 1];
    };
  }

  function applyFade() {
    gl.fillBoxes("cards", cardFill(lighting()));
    buildMarks();
    buildPictures();
    request();
    scheduleOverlay(0);
  }

  function buildPictures() {
    // Beside a lit card, a picture that is not lit steps back.
    const lit = lighting();
    const some = store.filtering() || (store.selected !== null && !store.trace);
    const alpha = (i: number) => (some && !lit(i) ? 0.6 : 1) * cardAlpha(i);
    const { small, large } = media.instances(alpha);
    gl.setPictures("pictures", small, media.small.arrays);
    gl.setPictures("pictures-near", large, media.large.arrays);
    const live = media.liveInstance(alpha);
    gl.setPictures("live", live.pictures, live.arrays);
  }

  /** The hovered card's model turns once the card is big enough to see it turn. */
  function updateLive() {
    const hov = store.hovered;
    const big = hov !== null && c.w[hov]! * camera.scale >= LIVE_AT;
    media.setLive(big ? hov : null, hov === null ? "" : (lighting()(hov) ? kindFill : kindPale)(data.kinds[c.kind[hov]!]!));
  }

  // Drawing.

  let frameRequested = false;
  function request() {
    if (frameRequested) return;
    frameRequested = true;
    requestAnimationFrame(() => {
      frameRequested = false;
      checkDistance();
      gl.draw(camera);
      followOverlay();
      zoomLabel.textContent = `${Math.round(camera.scale * 100)}%`;
      const d = distanceOf(240 * camera.scale, FAR_AT, TITLE_AT);
      for (const [k, b] of distanceButtons) b.setAttribute("aria-pressed", String(k === d));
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
    // Not under a card or frame being dragged: the move shifts the nodes it holds.
    if (drag?.moved && drag.mode !== "pan") return scheduleOverlay(SETTLE_MS);
    overlayCamera = { ...camera };
    isLit = lighting();
    overlay.style.transform = "";
    // A tile's words are sized with the board, so a card reads as one object at any distance.
    overlay.style.setProperty("--z", String(camera.scale));
    const { width, height } = viewSize();
    const s = camera.scale;
    const x0 = camera.x, y0 = camera.y, x1 = x0 + width / s, y1 = y0 + height / s;
    const nodes: Node[] = [];

    for (let f = 0; f < data.frames.length; f++) {
      const fr = data.frames[f]!;
      if (fr.x > x1 || fr.y > y1 || fr.x + fr.w < x0 || fr.y + fr.h < y0) continue;
      if (fr.w * s < FRAME_LABEL_AT) continue;
      const [sx, sy] = screen(fr.x, fr.y);
      const label = h("button", { class: "frame-label", type: "button", "data-f": String(f), style: `transform: translate(${sx + 6}px, ${44 * s >= 26 ? sy + 10 * s : sy - 26}px); max-width: ${Math.max(60, fr.w * s - 12)}px` },
        h("span", { class: "frame-title" }, fr.title), h("span", { class: "frame-count" }, String(fr.members)));
      if (fr.entry) label.addEventListener("click", () => opts.onFrame(fr.entry!));
      nodes.push(label);
    }

    nodes.push(...placeNames(x0, x1, y0, y1));

    const cw = 240 * s;
    // Small thumbnails for the cards on screen and a margin round them, large
    // ones for the cards on screen once they are big enough; nearest the centre first.
    const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
    const d = (i: number) => (c.x[i]! + c.w[i]! / 2 - cx) ** 2 + (c.y[i]! + c.h[i]! / 2 - cy) ** 2;
    const around = (x: number, y: number) => cardIndex.search(x0 - x, y0 - y, x1 + x, y1 + y).filter((i) => media.has(i)).sort((a, b) => d(a) - d(b));
    media.small.want(cw >= gl.pictureMinPx ? around((x1 - x0) * 0.5, (y1 - y0) * 0.5) : []);
    media.large.want(cw >= LARGE_AT ? around(0, 0) : []);
    updateLive();
    if (cw >= TITLE_AT) {
      const visible = cardIndex.search(x0, y0, x1, y1);
      const full = cw >= FULL_AT;
      if (visible.length <= OVERLAY_BUDGET) {
        for (const i of visible) nodes.push(full ? fullCard(i) : titleCard(i));
      }
    }
    overlay.replaceChildren(...nodes);
  }

  /**
   * Names of the places whose pages are too small for titles of their own,
   * beside the board at the height of each place's widest row, with how many
   * of its entries are lit. Names that would overlap move down.
   */
  function placeNames(x0: number, x1: number, y0: number, y1: number): HTMLElement[] {
    const s = camera.scale;
    const narrow = (f: number) => data.frames[f]!.w * s < FRAME_LABEL_AT;
    const shown = placesOf(data.frames, narrow).filter((p) => !(p.box.y > y1 || p.box.y + p.box.h < y0 || p.box.x > x1 || p.box.x + p.box.w < x0));
    if (!shown.length) return [];
    let any = false;
    for (let i = 0; i < n && !any; i++) any = isLit(i);
    const ys = spread(shown.map((p) => (p.y - camera.y) * s), 22);
    const edge = (data.bounds.x - camera.x) * s - 12;
    return shown.map((p, k) => {
      let lit = 0;
      if (any) for (const f of p.frames) for (const i of members[f]!) if (isLit(i)) lit++;
      // Right against the board's left edge while there is room, else at the view's own edge.
      const place = edge > 120 ? `translate(${edge}px, ${ys[k]}px) translate(-100%, -50%)` : `translate(10px, ${ys[k]}px) translate(0, -50%)`;
      const label = h("button", { class: `place-label${any && !lit ? " none-lit" : ""}`, type: "button", title: p.folder, style: `transform: ${place}` },
        h("span", {}, p.name), lit ? h("span", { class: "frame-count" }, String(lit)) : null);
      label.addEventListener("click", () => flyCamera(cameraFor(p.box)));
      return label;
    });
  }

  function boxStyle(i: number) {
    const [sx, sy] = screen(c.x[i]!, c.y[i]!);
    return `transform: translate(${sx}px, ${sy}px); width: ${c.w[i]! * camera.scale}px; height: ${c.h[i]! * camera.scale}px`;
  }

  /** Which cards are lit, worked out once per overlay build. */
  let isLit: (i: number) => boolean = () => false;
  function cardClass(i: number) {
    return ` k-${cssKind(data.kinds[c.kind[i]!]!)}${media.has(i) ? " ocard-media" : ""}${isLit(i) ? " lit" : ""}${store.filtering() && !store.matches(i) ? " dim" : ""}`;
  }

  /** A title card leaves its picture to WebGL; only its title is DOM. */
  function titleCard(i: number): HTMLElement {
    return h("div", { class: `ocard ocard-title${cardClass(i)}`, style: boxStyle(i), "data-i": String(i) },
      h("span", { class: "otitle" }, c.title[i]!),
    );
  }

  /**
   * A full tile: its kind's icon, ID and status along the top, and its title
   * large at the foot. One with a picture shows it inset, at full resolution
   * over its thumbnail, with the title on the band of colour below.
   */
  function fullCard(i: number): HTMLElement {
    const kind = data.kinds[c.kind[i]!]!;
    const thumb = c.thumb[i];
    const id = c.id[i]!;
    const showId = !id.includes("#") && !id.includes("/") && id !== c.title[i];
    const status = statusPill(c.status[i] ?? undefined);
    if (media.has(i)) {
      return h("div", { class: `ocard ocard-full${cardClass(i)}`, style: boxStyle(i), "data-i": String(i) },
        thumb ? h("img", { src: mediaUrl(thumb), alt: "", loading: "lazy", decoding: "async" }) : null,
        h("div", { class: "oband" }, h("span", { class: "otitle" }, c.title[i]!), status),
      );
    }
    return h("div", { class: `ocard ocard-full${cardClass(i)}`, style: boxStyle(i), "data-i": String(i) },
      h("div", { class: "ometa" }, kindIcon(kind), showId ? h("code", {}, id) : null, status),
      h("div", { class: "otitle" }, c.title[i]!),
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

  /** The whole board, with room on its left for the names of its places. */
  function fitCamera(): Camera {
    const { width, height } = viewSize();
    const b = data.bounds;
    const at = (room: number) => clampScale(Math.min(room / (b.w * 1.08), height / (b.h * 1.15)));
    // Room is kept only when some page would be too small at that scale for its own title.
    const named = data.frames.some((f) => f.w * at(width) < FRAME_LABEL_AT);
    const gutter = named ? Math.min(GUTTER, width * 0.2) : 0;
    const s = at(width - gutter);
    return { x: b.x - (gutter + (width - gutter - b.w * s) / 2) / s, y: b.y + b.h / 2 - height / 2 / s, scale: s };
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

  /** The frame under a screen point, topmost first. */
  function frameAt(px: number, py: number): number | null {
    const wx = camera.x + px / camera.scale;
    const wy = camera.y + py / camera.scale;
    for (let f = data.frames.length - 1; f >= 0; f--) {
      const fr = data.frames[f]!;
      if (wx >= fr.x && wx <= fr.x + fr.w && wy >= fr.y && wy <= fr.y + fr.h) return f;
    }
    return null;
  }

  /** What a drag starting here would move: a card, a frame, or the board. */
  function grab(px: number, py: number): { card: number } | { frame: number } | null {
    const small = 240 * camera.scale < MOVE_AT;
    const i = hit(px, py);
    if (i !== null && !small) return { card: i };
    const f = frameAt(px, py);
    if (f === null) return null;
    const wy = camera.y + py / camera.scale;
    // The title strip, at least as tall as the label drawn in it.
    const strip = Math.max(HEADER, 30 / camera.scale);
    return small || wy - data.frames[f]!.y <= strip ? { frame: f } : null;
  }

  type Drag = { x: number; y: number; moved: boolean; id: number } & (
    | { mode: "pan"; cam: Camera }
    | { mode: "card"; card: number; from: [number, number]; nodes: HTMLElement[] }
    | { mode: "frame"; frame: number; from: { x: number; y: number; ax: number; ay: number }; cards: [number, number][]; nodes: HTMLElement[] }
  );
  let drag: Drag | null = null;
  let spaceHeld = false;
  /** Set when a drag ends, so the click that follows does nothing. */
  let swallowClick = false;

  element.addEventListener("pointerdown", (e) => {
    if ((e.target as HTMLElement).closest(".canvas-toolbar, .place-label")) return;
    cancelFlight();
    const [x, y] = local(e);
    const base = { x, y, moved: false, id: e.pointerId };
    const label = (e.target as HTMLElement).closest<HTMLElement>(".frame-label");
    const target = e.button === 1 || spaceHeld ? null : label ? { frame: Number(label.dataset.f) } : grab(x, y);
    if (target && "card" in target) {
      const i = target.card;
      drag = { ...base, mode: "card", card: i, from: [c.x[i]!, c.y[i]!], nodes: [...overlay.querySelectorAll<HTMLElement>(`[data-i="${i}"]`)] };
    } else if (target && "frame" in target) {
      const fr = data.frames[target.frame]!;
      const list = members[target.frame]!;
      const own = new Set(list.map(String));
      const nodes = [...overlay.querySelectorAll<HTMLElement>("[data-i], [data-f]")].filter((el) => (el.dataset.i ? own.has(el.dataset.i) : el.dataset.f === String(target.frame)));
      drag = { ...base, mode: "frame", frame: target.frame, from: { x: fr.x, y: fr.y, ax: fr.ax, ay: fr.ay }, cards: list.map((i) => [c.x[i]!, c.y[i]!]), nodes };
    } else {
      drag = { ...base, mode: "pan", cam: { ...camera } };
    }
    if (e.button === 1) e.preventDefault();
  });

  element.addEventListener("pointermove", (e) => {
    const [x, y] = local(e);
    if (drag && drag.id === e.pointerId) {
      if (!drag.moved && Math.hypot(x - drag.x, y - drag.y) > 3) {
        drag.moved = true;
        // Captured only once it is a drag, so a click on a frame's title still reaches it.
        element.setPointerCapture(e.pointerId);
        element.classList.add(drag.mode === "pan" ? "panning" : "moving");
        if (drag.mode === "card") store.select(drag.card);
      }
      if (!drag.moved) return;
      const dx = (x - drag.x) / camera.scale;
      const dy = (y - drag.y) / camera.scale;
      if (drag.mode === "pan") setCamera({ ...drag.cam, x: drag.cam.x - dx, y: drag.cam.y - dy });
      else if (drag.mode === "card") moveCard(drag, Math.round(dx), Math.round(dy));
      else moveFrame(drag, Math.round(dx), Math.round(dy));
      return;
    }
    store.hover(hit(x, y));
    if (store.hovered === null) {
      const g = spaceHeld ? null : grab(x, y);
      element.style.cursor = g && "frame" in g ? "grab" : "";
    }
  });

  element.addEventListener("pointerup", (e) => {
    if (!drag || drag.id !== e.pointerId) return;
    const done = drag;
    drag = null;
    element.classList.remove("panning", "moving");
    if (!done.moved) {
      // A click on a frame's title is the title's own: it opens the frame's entry.
      if (!(e.target as HTMLElement).closest(".frame-label")) {
        const [x, y] = local(e);
        store.select(hit(x, y));
      }
      return;
    }
    swallowClick = true;
    if (done.mode === "card") dropCard(done);
    else if (done.mode === "frame") dropFrame(done);
  });

  element.addEventListener("click", (e) => {
    if (!swallowClick) return;
    swallowClick = false;
    e.stopPropagation();
    e.preventDefault();
  }, true);

  window.addEventListener("keydown", (e) => {
    if (e.key !== " " || (e.target as HTMLElement).closest("input, textarea, select, [contenteditable]")) return;
    if (element.offsetParent === null) return;
    e.preventDefault();
    if (!spaceHeld) {
      spaceHeld = true;
      element.classList.add("space-pan");
    }
  });
  window.addEventListener("keyup", (e) => {
    if (e.key !== " ") return;
    spaceHeld = false;
    element.classList.remove("space-pan");
  });

  // Moving cards and frames.

  type CardDrag = Extract<Drag, { mode: "card" }>;
  type FrameDrag = Extract<Drag, { mode: "frame" }>;

  const rectOf = (i: number) => ({ x: c.x[i]!, y: c.y[i]!, w: c.w[i]!, h: c.h[i]! });

  /** Grows or shrinks a frame round its cards, as the server will. */
  function refit(f: number) {
    const fr = data.frames[f]!;
    Object.assign(fr, frameBox(fr, members[f]!.map(rectOf)));
    gl.moveBoxes("frames", [f], () => fr);
  }

  function shiftNodes(nodes: HTMLElement[], dx: number, dy: number) {
    const s = camera.scale;
    for (const el of nodes) el.style.translate = `${dx * s}px ${dy * s}px`;
  }

  function moved() {
    buildPictures();
    buildMarks();
    if (store.trace) updateTrace();
    updateFocus();
    request();
  }

  function moveCard(d: CardDrag, dx: number, dy: number) {
    const i = d.card;
    c.x[i] = d.from[0] + dx;
    c.y[i] = d.from[1] + dy;
    gl.moveBoxes("cards", [i], rectOf);
    refit(c.frame[i]!);
    shiftNodes(d.nodes, dx, dy);
    moved();
  }

  function moveFrame(d: FrameDrag, dx: number, dy: number) {
    const fr = data.frames[d.frame]!;
    const list = members[d.frame]!;
    list.forEach((i, k) => {
      c.x[i] = d.cards[k]![0] + dx;
      c.y[i] = d.cards[k]![1] + dy;
    });
    Object.assign(fr, { x: d.from.x + dx, y: d.from.y + dy, ax: d.from.ax + dx, ay: d.from.ay + dy });
    gl.moveBoxes("cards", list, rectOf);
    gl.moveBoxes("frames", [d.frame], () => fr);
    shiftNodes(d.nodes, dx, dy);
    moved();
  }

  /** A card's record as it stands, or its removal when it was not placed by hand. */
  function cardRecord(i: number): HandChange {
    const fr = data.frames[c.frame[i]!]!;
    return c.hand[i] ? { kind: "card", id: c.id[i]!, frame: fr.id, dx: c.x[i]! - fr.ax, dy: c.y[i]! - fr.ay } : { kind: "card", id: c.id[i]!, remove: true };
  }

  function frameRecord(f: number): HandChange {
    const fr = data.frames[f]!;
    return fr.hand ? { kind: "frame", id: fr.id, x: fr.ax, y: fr.ay } : { kind: "frame", id: fr.id, remove: true };
  }

  function dropCard(d: CardDrag) {
    const i = d.card;
    const fr = data.frames[c.frame[i]!]!;
    const before = { ...cardRecord(i) };
    // The record as it was before the drag began.
    if (!("remove" in before)) Object.assign(before, { dx: d.from[0] - fr.ax, dy: d.from[1] - fr.ay });
    commit([{ kind: "card", id: c.id[i]!, frame: fr.id, dx: c.x[i]! - fr.ax, dy: c.y[i]! - fr.ay }], [before]);
  }

  function dropFrame(d: FrameDrag) {
    const fr = data.frames[d.frame]!;
    const before: HandChange = fr.hand ? { kind: "frame", id: fr.id, x: d.from.ax, y: d.from.ay } : { kind: "frame", id: fr.id, remove: true };
    commit([{ kind: "frame", id: fr.id, x: fr.ax, y: fr.ay }], [before]);
  }

  // Keeping moves, and undoing them.

  const undoStack: { undo: HandChange[]; redo: HandChange[] }[] = [];
  const redoStack: { undo: HandChange[]; redo: HandChange[] }[] = [];

  function commit(changes: HandChange[], undo: HandChange[]) {
    undoStack.push({ undo, redo: changes });
    if (undoStack.length > 200) undoStack.shift();
    redoStack.length = 0;
    void send(changes);
  }

  /** Sends changes to the server and draws what it answers: the frames as they now lay out. */
  async function send(changes: HandChange[]) {
    moves++;
    keeping++;
    try {
      const res = await fetch("/api/place", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Ephir-Token": site.info.token },
        body: JSON.stringify({ changes }),
      });
      if (!res.ok) throw new Error(((await res.json()) as { error?: string }).error ?? `status ${res.status}`);
      apply((await res.json()) as Placed);
    } catch (err) {
      // The board is no longer what the server keeps: show the server's.
      console.warn(`ephir: a move was not kept: ${(err as Error).message}`);
      applyAll((await (await fetch("/api/canvas")).json()) as CanvasData);
    } finally {
      keeping--;
    }
  }
  /** Moves sent, and those not yet answered. */
  let moves = 0;
  let keeping = 0;

  /** Draws a whole canvas payload over this one: every frame and card where it now is. */
  function applyAll(fresh: CanvasData) {
    apply({ frames: fresh.frames, cards: fresh.cards.id.map((id, i) => ({ id, x: fresh.cards.x[i]!, y: fresh.cards.y[i]!, hand: fresh.cards.hand[i] === 1 })), bounds: fresh.bounds });
  }

  function apply(placed: Placed) {
    const frames: number[] = [];
    for (const f of placed.frames) {
      const k = frameIndex.get(f.id);
      if (k === undefined) continue;
      Object.assign(data.frames[k]!, { x: f.x, y: f.y, w: f.w, h: f.h, ax: f.ax, ay: f.ay, aw: f.aw, ah: f.ah, hand: f.hand });
      frames.push(k);
    }
    const cards: number[] = [];
    for (const p of placed.cards) {
      const i = store.index(p.id);
      if (i === null) continue;
      c.x[i] = p.x;
      c.y[i] = p.y;
      c.hand[i] = p.hand ? 1 : 0;
      cards.push(i);
    }
    data.bounds = placed.bounds;
    gl.moveBoxes("frames", frames, (k) => data.frames[k]!);
    gl.moveBoxes("cards", cards, rectOf);
    cardIndex = indexCards();
    if (showAll) buildAllLinks();
    moved();
    for (const el of overlay.querySelectorAll<HTMLElement>("[style*='translate:']")) el.style.translate = "";
    scheduleOverlay(0);
  }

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

  const unplace = (changes: HandChange[], undo: HandChange[]) => {
    if (changes.length) commit(changes, undo);
  };

  store.on("selection", () => {
    applyFade();
    updateFocus();
  });
  store.on("hover", () => {
    element.style.cursor = store.hovered !== null ? "pointer" : "";
    updateFocus();
    updateLive();
  });
  store.on("filter", applyFade);
  store.on("trace", () => {
    applyFade();
    updateTrace();
    updateFocus();
  });
  onTheme(() => {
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
      flyCamera(fitCamera());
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
    goTo(d) {
      if (d === "project") return view.fit();
      const { width, height } = viewSize();
      const sel = store.selected;
      // About the selection, else about the middle of the view.
      const [cx, cy] = sel !== null ? [c.x[sel]! + c.w[sel]! / 2, c.y[sel]! + c.h[sel]! / 2] : [camera.x + width / 2 / camera.scale, camera.y + height / 2 / camera.scale];
      const s = clampScale(d === "pages" ? PAGES_SCALE : ENTRIES_SCALE);
      flyCamera({ x: cx - width / 2 / s, y: cy - height / 2 / s, scale: s });
    },
    state: () => ({ camera: { ...camera }, ...viewSize() }),
    look(next) {
      if ([next.x, next.y, next.scale].every(Number.isFinite) && next.scale > 0) setCamera({ ...next, scale: clampScale(next.scale) });
    },
    moves: () => moves,
    update(fresh, since) {
      if ((drag && drag.mode !== "pan") || keeping > 0 || since !== moves) return false;
      for (let i = 0; i < n; i++) {
        c.title[i] = fresh.cards.title[i]!;
        c.status[i] = fresh.cards.status[i]!;
      }
      fresh.frames.forEach((f, k) => Object.assign(data.frames[k]!, { title: f.title, members: f.members, entry: f.entry }));
      applyAll(fresh);
      return true;
    },
    media: () => media.report(),
    undo() {
      const step = undoStack.pop();
      if (!step) return false;
      redoStack.push(step);
      void send(step.undo);
      return true;
    },
    redo() {
      const step = redoStack.pop();
      if (!step) return false;
      undoStack.push(step);
      void send(step.redo);
      return true;
    },
    unplaceCard(i) {
      if (c.hand[i]) unplace([{ kind: "card", id: c.id[i]!, remove: true }], [cardRecord(i)]);
    },
    unplaceFrame(i) {
      const f = c.frame[i]!;
      if (data.frames[f]!.hand) unplace([{ kind: "frame", id: data.frames[f]!.id, remove: true }], [frameRecord(f)]);
    },
    async relayout() {
      const res = await fetch("/api/relayout", { method: "POST", headers: { "X-Ephir-Token": site.info.token } });
      if (!res.ok) return console.warn(`ephir: the board was not laid out again: status ${res.status}`);
      applyAll((await res.json()) as CanvasData);
      view.fit();
    },
    linksChanged() {
      if (showAll) buildAllLinks();
      updateFocus();
    },
    placed: (i) => ({ card: c.hand[i] === 1, frame: data.frames[c.frame[i]!]!.hand }),
    resized() {
      request();
      scheduleOverlay(SETTLE_MS);
    },
  };

  buildBoxes();
  camera = fitCamera();
  setCamera(camera);
  return view;
}
