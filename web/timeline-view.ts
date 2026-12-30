// The timeline: every dated entry by date, in lanes by kind, drawn on one 2D
// canvas so a few thousand commits pan and zoom as lightly as a dozen. A
// register or decision-log entry is a line from when it was first seen to
// its last status change, with a mark at each change: filled once settled,
// hollow while open, struck through once superseded or rejected. Status is
// weight, fill and strike, never hue; hue is the kind (docs/design.md, "Rules
// the views keep"). A session is a bar over the commits it lists. The same
// filter, trace and selection as every other view: what does not match fades.

import type { CanvasData } from "../src/canvas.ts";
import type { EntryPage } from "../src/graph.ts";
import type { StatusChange } from "../src/history.ts";
import { type TimelineData, type TimelineItem, instant } from "../src/timeline.ts";
import { KIND_LABEL, getJson, h, kindIcon, kindIconPath, kindTone } from "./site.ts";
import { store } from "./state.ts";
import { colour as css, onTheme } from "./theme.ts";

const LABEL_W = 168;
const AXIS_H = 34;
const ROW_H = 22;
const LANE_PAD = 8;
const MAX_ROWS = 14;
/**
 * How far apart, at the whole-range zoom, two items must be to share a row:
 * room for a short label, except among commits, which are many and terse.
 */
const GAP_PX = 90;
const COMMIT_GAP_PX = 14;
const PACK_WIDTH = 1200;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** The closest zoom: a minute takes a pixel. */
const MAX_SCALE = 1 / 60_000;

const SETTLED = new Set(["accepted", "ruled", "done"]);
const ENDED = new Set(["superseded", "rejected"]);
const OPEN = new Set(["proposed", "open", "parked"]);
type Weight = "settled" | "ended" | "open" | "none";
const weightOf = (status: string | null | undefined): Weight =>
  !status ? "none" : SETTLED.has(status) ? "settled" : ENDED.has(status) ? "ended" : OPEN.has(status) ? "open" : "none";

interface Placed {
  item: TimelineItem;
  lane: number;
  row: number;
  t0: number;
  t1: number;
  changes: StatusChange[];
  /** The item's card on the board, or null for one kept off it (a commit). */
  card: number | null;
  hay: string;
}

interface Lane {
  kind: string;
  top: number;
  height: number;
  rows: Placed[][];
  count: number;
}

export interface TimelineView {
  element: HTMLElement;
  resized(): void;
  fit(): void;
  zoomBy(factor: number): void;
  /** Scrolls to an entry, once the history is read if it is not yet. */
  reveal(id: string): void;
  /** Selects an entry, on the board or off it (a commit), and scrolls to it. */
  select(id: string): void;
  /** Whether an entry is on the timeline; false until the history is read. */
  has(id: string): boolean;
  /** Settles once the history is read, or could not be. */
  ready: Promise<void>;
  /** Reads the history again after a rebuild, keeping the zoom, the scroll and the selection. */
  reload(): Promise<void>;
  deselect(): void;
}

export function createTimelineView(data: CanvasData, opts: { onSelect: (id: string) => void; onOpen: (id: string) => void }): TimelineView {
  const info = h("span", { class: "tcount" }, "Reading the history…");
  const canvas = h("canvas", { class: "tl-canvas" });
  const tip = h("div", { class: "tl-tip", hidden: "" });
  const element = h("div", { class: "timeline-view" }, h("div", { class: "table-top" }, info), h("div", { class: "tl-plot" }, canvas, tip));
  const plot = element.lastElementChild as HTMLElement;
  const ctx = canvas.getContext("2d")!;

  let lanes: Lane[] = [];
  let placed: Placed[] = [];
  const byId = new Map<string, Placed>();
  let range = { t0: 0, t1: 0 };
  let contentH = 0;
  const view = { t0: 0, scale: 1, y: 0, fitted: false };
  let width = 0;
  let height = 0;
  let selected: string | null = null;
  let related = new Set<string>();
  let hovered: Placed | null = null;
  let frame = 0;
  let gitRead = false;
  let loaded = false;
  /** What to scroll to once the history is read. */
  let pending: string | null = null;

  const ready = getJson<TimelineData>("/api/timeline").then(load, (err: Error) => {
    info.textContent = `The timeline could not be read: ${err.message}`;
  });

  /** A later read of the history; the view stays where the owner left it, unless it was never moved from the fit. */
  async function reload() {
    await ready;
    let t: TimelineData;
    try {
      t = await getJson<TimelineData>("/api/timeline");
    } catch (err) {
      info.textContent = `The timeline could not be read again: ${(err as Error).message}`;
      return;
    }
    const kept = { ...view };
    const wasFitted = isFitted();
    load(t);
    if (!wasFitted) Object.assign(view, kept, { fitted: true });
    resized();
    if (selected && !byId.has(selected)) setSelected(null);
    else if (selected) setSelected(selected);
  }

  function load(t: TimelineData) {
    byId.clear();
    const changesOf = new Map<string, StatusChange[]>();
    for (const c of t.changes) {
      const list = changesOf.get(c.id);
      if (list) list.push(c);
      else changesOf.set(c.id, [c]);
    }
    placed = t.items.map((item) => {
      const changes = changesOf.get(item.id) ?? [];
      const times = [instant(item.at), ...(item.end ? [instant(item.end)] : []), ...changes.map((c) => instant(c.at))];
      return {
        item,
        lane: t.lanes.indexOf(item.kind),
        row: 0,
        t0: Math.min(...times),
        t1: Math.max(...times),
        changes,
        card: store.index(item.id),
        hay: `${item.title} ${item.id}`.toLowerCase(),
      };
    });
    for (const p of placed) byId.set(p.item.id, p);
    range = placed.length
      ? { t0: Math.min(...placed.map((p) => p.t0)), t1: Math.max(...placed.map((p) => p.t1)) }
      : { t0: Date.now() - 30 * DAY, t1: Date.now() };
    pack(t.lanes);
    gitRead = t.git === "read";
    info.replaceChildren(summaryText(t));
    view.fitted = false;
    loaded = true;
    resized();
  }

  /** Rows are packed once, at the whole-range zoom, so zooming in never shuffles them. */
  function pack(kinds: string[]) {
    const perPx = Math.max(range.t1 - range.t0, DAY) / PACK_WIDTH;
    let top = 0;
    lanes = kinds.map((kind, k) => {
      const gap = (kind === "commit" ? COMMIT_GAP_PX : GAP_PX) * perPx;
      const items = placed.filter((p) => p.lane === k).sort((a, b) => a.t0 - b.t0);
      const ends: number[] = [];
      const rows: Placed[][] = [];
      for (const p of items) {
        let r = ends.findIndex((end) => end + gap <= p.t0);
        if (r < 0 && ends.length < MAX_ROWS) {
          r = ends.length;
          ends.push(-Infinity);
          rows.push([]);
        }
        if (r < 0) r = ends.indexOf(Math.min(...ends));
        p.row = r;
        ends[r] = Math.max(ends[r]!, p.t1);
        rows[r]!.push(p);
      }
      const lane: Lane = { kind, top, height: Math.max(1, rows.length) * ROW_H + LANE_PAD * 2, rows, count: items.length };
      top += lane.height;
      return lane;
    });
    contentH = top;
  }

  function summaryText(t: TimelineData): string {
    const parts = [`${t.items.length.toLocaleString()} dated entries`];
    const undated = Object.entries(t.undated);
    if (undated.length) parts.push(`no date for ${undated.map(([k, n]) => `${n} ${n === 1 ? k : (KIND_LABEL[k] ?? k).toLowerCase()}`).join(", ")}`);
    if (t.git === "off") parts.push("the manifest does not read git, so there are no commits");
    if (t.git === "none") parts.push("the project has no git history, so dates come from its pages and from what ephir has seen");
    if (t.seenSince && t.git !== "read") parts.push(`ephir has noted changes since ${fmt(t.seenSince)}`);
    for (const p of t.problems) parts.push(p);
    return parts.join(" · ");
  }

  // The view.

  const plotW = () => Math.max(1, width - LABEL_W);
  const x = (t: number) => LABEL_W + (t - view.t0) * view.scale;
  const tAt = (px: number) => view.t0 + (px - LABEL_W) / view.scale;
  const minScale = () => plotW() / (Math.max(range.t1 - range.t0, DAY) * 8);

  /** The view the fit gives now; a reload refits a view still there, so the new history shows whole. */
  function fitted() {
    const span = Math.max(range.t1 - range.t0, DAY);
    // More room on the right, where the last items' labels go.
    const pad = Math.max(span * 0.03, 12 * HOUR);
    return { scale: plotW() / (span + pad * 5), t0: range.t0 - pad, y: 0 };
  }

  function isFitted() {
    if (!view.fitted) return true;
    const f = fitted();
    return view.scale === f.scale && view.t0 === f.t0 && view.y === f.y;
  }

  function fit() {
    Object.assign(view, fitted(), { fitted: true });
    draw();
  }

  function zoomAt(px: number, factor: number) {
    const t = tAt(px);
    view.scale = Math.min(MAX_SCALE, Math.max(minScale(), view.scale * factor));
    view.t0 = t - (px - LABEL_W) / view.scale;
    draw();
  }

  function scrollTo(y: number) {
    view.y = Math.max(0, Math.min(y, contentH - (height - AXIS_H)));
  }

  function resized() {
    const rect = plot.getBoundingClientRect();
    if (rect.width === 0) return;
    width = rect.width;
    height = rect.height;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (!view.fitted && placed.length) fit();
    else {
      scrollTo(view.y);
      draw();
    }
    if (pending && loaded) reveal(pending);
  }

  // Text is cut to fit by measuring it, so paint again once the bundled face has loaded.
  void document.fonts?.ready.then(() => draw());

  function draw() {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      paint();
    });
  }

  // Painting.

  const matches = (p: Placed) => {
    if (p.card !== null) return store.matches(p.card);
    if (store.trace || store.filter.kinds.size) return false;
    return !store.filter.text || p.hay.includes(store.filter.text);
  };
  const rowY = (p: Placed) => AXIS_H + lanes[p.lane]!.top - view.y + LANE_PAD + p.row * ROW_H + ROW_H / 2;

  function paint() {
    const bg = css("--panel");
    const band = css("--panel-2");
    const ink = css("--ink");
    const muted = css("--muted");
    const line = css("--line");
    const accent = css("--accent");
    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, width, height);

    // Lane bands.
    lanes.forEach((lane, k) => {
      const y = AXIS_H + lane.top - view.y;
      if (y > height || y + lane.height < AXIS_H) return;
      ctx.fillStyle = k % 2 ? band : bg;
      ctx.fillRect(LABEL_W, y, width - LABEL_W, lane.height);
      ctx.fillStyle = line;
      ctx.fillRect(0, y + lane.height - 1, width, 1);
    });

    const ticks = axisTicks();
    ctx.fillStyle = line;
    for (const t of ticks) ctx.fillRect(Math.round(x(t.t)), AXIS_H, 1, height - AXIS_H);

    const now = Date.now();
    if (x(now) > LABEL_W && x(now) < width) {
      ctx.save();
      ctx.strokeStyle = muted;
      ctx.setLineDash([3, 4]);
      ctx.beginPath();
      ctx.moveTo(Math.round(x(now)) + 0.5, AXIS_H);
      ctx.lineTo(Math.round(x(now)) + 0.5, height);
      ctx.stroke();
      ctx.restore();
    }

    // Items, row by row, so a label knows where the next item in its row starts.
    ctx.save();
    ctx.beginPath();
    ctx.rect(LABEL_W, AXIS_H, width - LABEL_W, height - AXIS_H);
    ctx.clip();
    ctx.font = "12px 'Bricolage Grotesque Variable', Inter, 'Segoe UI Variable Text', system-ui, sans-serif";
    ctx.textBaseline = "middle";
    labelEnds.clear();
    const left = tAt(LABEL_W - 400);
    const right = tAt(width);
    for (const lane of lanes) {
      const laneY = AXIS_H + lane.top - view.y;
      if (laneY > height || laneY + lane.height < AXIS_H) continue;
      const colour = kindTone(lane.kind);
      for (const row of lane.rows) {
        for (let n = 0; n < row.length; n++) {
          const p = row[n]!;
          if (p.t1 < left || p.t0 > right) continue;
          const y = rowY(p);
          const on = matches(p);
          ctx.globalAlpha = on ? 1 : 0.15;
          const end = mark(p, y, colour, bg);
          if (on) {
            const next = row[n + 1];
            const room = (next ? x(next.t0) - 10 : width) - end - 6;
            const drawn = label(p, end + 6, y, room, p.item.id === selected ? ink : muted);
            if (drawn) labelEnds.set(p, end + 6 + drawn);
          }
          ctx.globalAlpha = 1;
          if (p.item.id === selected || related.has(p.item.id) || p === hovered) {
            ctx.strokeStyle = p.item.id === selected ? accent : p === hovered ? ink : accent;
            ctx.lineWidth = p.item.id === selected ? 2 : 1;
            ctx.globalAlpha = p.item.id === selected || p === hovered ? 1 : 0.6;
            roundRect(x(p.t0) - 7, y - 8, Math.max(14, x(p.t1) - x(p.t0) + 14), 16, 8);
            ctx.stroke();
            ctx.globalAlpha = 1;
          }
        }
      }
    }
    ctx.restore();

    // The axis, over everything.
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, width, AXIS_H);
    ctx.fillStyle = line;
    ctx.fillRect(0, AXIS_H - 1, width, 1);
    ctx.font = "12px 'Bricolage Grotesque Variable', Inter, 'Segoe UI Variable Text', system-ui, sans-serif";
    ctx.textBaseline = "middle";
    for (const t of ticks) {
      const tx = x(t.t);
      if (tx < LABEL_W - 1) continue;
      ctx.fillStyle = t.major ? ink : muted;
      ctx.fillText(t.label, tx + 4, AXIS_H / 2);
      ctx.fillStyle = line;
      ctx.fillRect(Math.round(tx), AXIS_H - 8, 1, 8);
    }

    // The lane labels, in a gutter of their own.
    ctx.fillStyle = bg;
    ctx.fillRect(0, AXIS_H, LABEL_W, height - AXIS_H);
    ctx.fillRect(0, 0, LABEL_W, AXIS_H);
    ctx.fillStyle = line;
    ctx.fillRect(LABEL_W - 1, 0, 1, height);
    for (const lane of lanes) {
      const y = AXIS_H + lane.top - view.y;
      if (y > height || y + lane.height < AXIS_H) continue;
      ctx.fillStyle = line;
      ctx.fillRect(0, y + lane.height - 1, LABEL_W, 1);
      const cy = Math.max(AXIS_H + 14, y + LANE_PAD + ROW_H / 2);
      ctx.save();
      ctx.translate(14, cy - 7);
      ctx.strokeStyle = kindTone(lane.kind);
      ctx.lineWidth = 1.4;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.stroke(new Path2D(kindIconPath(lane.kind)));
      ctx.restore();
      ctx.fillStyle = ink;
      ctx.font = "600 12.5px 'Bricolage Grotesque Variable', Inter, 'Segoe UI Variable Text', system-ui, sans-serif";
      const name = KIND_LABEL[lane.kind] ?? lane.kind;
      ctx.fillText(name, 34, cy);
      ctx.fillStyle = muted;
      ctx.font = "12px 'Bricolage Grotesque Variable', Inter, 'Segoe UI Variable Text', system-ui, sans-serif";
      ctx.fillText(lane.count.toLocaleString(), 34 + ctx.measureText(name).width + 8 + 2, cy);
    }
  }

  function roundRect(rx: number, ry: number, w: number, hh: number, r: number) {
    ctx.beginPath();
    ctx.roundRect(rx, ry, w, hh, r);
  }

  /** Draws an item's mark and answers where it ends on the right. */
  function mark(p: Placed, y: number, colour: string, bg: string): number {
    const x0 = x(p.t0);
    const x1 = x(p.t1);
    ctx.strokeStyle = colour;
    ctx.fillStyle = colour;
    if (p.changes.length) {
      // The line between two changes is drawn in the weight of the status it held.
      for (let i = 0; i + 1 < p.changes.length; i++) {
        const a = x(instant(p.changes[i]!.at));
        const b = x(instant(p.changes[i + 1]!.at));
        segment(a, b, y, weightOf(p.changes[i]!.status));
      }
      for (const c of p.changes) dot(x(instant(c.at)), y, weightOf(c.status), colour, bg, c.commit === null);
      return x1 + 5;
    }
    if (p.item.kind === "commit") {
      ctx.fillRect(Math.round(x0) - 1, y - 6, 2, 12);
      return x0 + 2;
    }
    if (p.item.end && x1 - x0 > 2) {
      ctx.globalAlpha *= 0.35;
      roundRect(x0, y - 5, x1 - x0, 10, 5);
      ctx.fill();
      ctx.globalAlpha /= 0.35;
      ctx.lineWidth = 1.5;
      roundRect(x0, y - 5, x1 - x0, 10, 5);
      ctx.stroke();
      return x1;
    }
    dot(x0, y, weightOf(p.item.status) === "none" ? "settled" : weightOf(p.item.status), colour, bg, false);
    return x0 + 5;
  }

  function segment(a: number, b: number, y: number, weight: Weight) {
    ctx.save();
    ctx.lineWidth = weight === "settled" ? 3 : weight === "ended" ? 1 : 1.5;
    if (weight === "open" || weight === "none") ctx.setLineDash([4, 3]);
    if (weight === "ended") ctx.setLineDash([1, 3]);
    ctx.beginPath();
    ctx.moveTo(a, y);
    ctx.lineTo(b, y);
    ctx.stroke();
    ctx.restore();
  }

  function dot(cx: number, y: number, weight: Weight, colour: string, bg: string, uncommitted: boolean) {
    ctx.save();
    if (uncommitted) ctx.setLineDash([2, 2]);
    ctx.beginPath();
    ctx.arc(cx, y, 4.5, 0, Math.PI * 2);
    ctx.lineWidth = 1.6;
    if (weight === "settled" || (weight === "none" && !uncommitted)) {
      ctx.fillStyle = colour;
      ctx.fill();
    } else {
      ctx.fillStyle = bg;
      ctx.fill();
      ctx.strokeStyle = colour;
      ctx.stroke();
    }
    if (weight === "ended") {
      ctx.beginPath();
      ctx.moveTo(cx - 5, y + 5);
      ctx.lineTo(cx + 5, y - 5);
      ctx.stroke();
    }
    ctx.restore();
  }

  /** Where each item's label ends on screen, as last painted, so a click on the label is a click on the item. */
  const labelEnds = new Map<Placed, number>();

  /** Writes an item's label in the room it has; gives the width written, 0 for none. */
  function label(p: Placed, lx: number, y: number, room: number, colour: string): number {
    if (room < 26) return 0;
    const it = p.item;
    let text = it.kind === "commit" || it.kind === "session" || it.title === it.id ? it.title : `${it.id} ${it.title}`;
    if (ctx.measureText(text).width > room) {
      let lo = 0;
      let hi = text.length;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (ctx.measureText(`${text.slice(0, mid)}…`).width <= room) lo = mid;
        else hi = mid - 1;
      }
      if (lo < 2) return 0;
      text = `${text.slice(0, lo).trimEnd()}…`;
    }
    ctx.fillStyle = colour;
    ctx.fillText(text, lx, y);
    return ctx.measureText(text).width;
  }

  // The axis: the finest step that keeps its labels apart.

  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  function axisTicks(): { t: number; label: string; major: boolean }[] {
    const from = tAt(LABEL_W);
    const to = tAt(width);
    const steps: [number, "hour" | "day" | "month" | "year", number][] = [
      [HOUR, "hour", 1], [3 * HOUR, "hour", 3], [6 * HOUR, "hour", 6], [12 * HOUR, "hour", 12],
      [DAY, "day", 1], [2 * DAY, "day", 2], [7 * DAY, "day", 7], [14 * DAY, "day", 14],
      [30 * DAY, "month", 1], [91 * DAY, "month", 3], [182 * DAY, "month", 6],
      [365 * DAY, "year", 1], [5 * 365 * DAY, "year", 5], [10 * 365 * DAY, "year", 10], [25 * 365 * DAY, "year", 25],
      [50 * 365 * DAY, "year", 50], [100 * 365 * DAY, "year", 100], [250 * 365 * DAY, "year", 250], [500 * 365 * DAY, "year", 500],
      [1000 * 365 * DAY, "year", 1000],
    ];
    const [, unit, n] = steps.find(([ms]) => ms * view.scale >= 76) ?? steps[steps.length - 1]!;
    const out: { t: number; label: string; major: boolean }[] = [];
    const d = new Date(from);
    if (unit === "hour") d.setMinutes(0, 0, 0);
    else d.setHours(0, 0, 0, 0);
    if (unit === "month" || unit === "year") d.setDate(1);
    // Years step by their own count, so a coarse step costs one tick a label.
    if (unit === "year") d.setFullYear(Math.floor(d.getFullYear() / n) * n, 0);
    for (let guard = 0; guard < 400 && d.getTime() <= to; guard++) {
      const t = d.getTime();
      const ok =
        unit === "hour" ? d.getHours() % n === 0 :
        unit === "day" ? (n === 1 || n === 2 ? (d.getDate() - 1) % n === 0 : n === 7 ? d.getDay() === 1 : d.getDate() === 1 || d.getDate() === 15) :
        unit === "month" ? d.getMonth() % n === 0 :
        d.getFullYear() % n === 0;
      if (ok && t >= from - 1) {
        const major = unit === "hour" ? d.getHours() === 0 : unit === "day" ? d.getDate() === 1 : unit === "month" ? d.getMonth() === 0 : true;
        const label =
          unit === "hour" ? (d.getHours() === 0 ? `${d.getDate()} ${MONTHS[d.getMonth()]}` : `${String(d.getHours()).padStart(2, "0")}:00`) :
          unit === "day" ? `${d.getDate()} ${MONTHS[d.getMonth()]}${d.getDate() === 1 && d.getMonth() === 0 ? ` ${d.getFullYear()}` : ""}` :
          unit === "month" ? `${MONTHS[d.getMonth()]}${d.getMonth() === 0 ? ` ${d.getFullYear()}` : ""}` :
          String(d.getFullYear());
        out.push({ t, label, major });
      }
      if (unit === "hour") d.setHours(d.getHours() + 1);
      else if (unit === "day") d.setDate(d.getDate() + 1);
      else if (unit === "month") d.setMonth(d.getMonth() + 1);
      else d.setFullYear(d.getFullYear() + n);
    }
    return out;
  }

  // Finding what is under the pointer.

  function hit(px: number, py: number): Placed | null {
    if (px < LABEL_W || py < AXIS_H) return null;
    const cy = py - AXIS_H + view.y;
    const lane = lanes.find((l) => cy >= l.top && cy < l.top + l.height);
    if (!lane) return null;
    const row = lane.rows[Math.floor((cy - lane.top - LANE_PAD) / ROW_H)];
    if (!row) return null;
    let best: Placed | null = null;
    let bestD = 9;
    for (const p of row) {
      const right = Math.max(x(p.t1), labelEnds.get(p) ?? -Infinity);
      const d = px < x(p.t0) ? x(p.t0) - px : px > right ? px - right : 0;
      if (d < bestD) {
        best = p;
        bestD = d;
      }
    }
    return best;
  }

  const fmt = (at: string) => {
    const d = new Date(instant(at));
    const day = `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
    if (/^\d{4}$/.test(at)) return String(d.getFullYear());
    if (/^\d{4}-\d{2}$/.test(at)) return `${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
    return /^\d{4}-\d{2}-\d{2}$/.test(at) ? day : `${day}, ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  };

  function showTip(p: Placed | null, px: number, py: number) {
    if (!p) {
      tip.hidden = true;
      return;
    }
    const it = p.item;
    const when = it.end ? `${fmt(it.at)} to ${fmt(it.end)}` : it.dated === "seen" ? `first seen ${fmt(it.at)}` : fmt(it.at);
    const changes = p.changes.length
      ? h("ol", { class: "tl-changes" }, ...p.changes.map((c) => h("li", {}, h("strong", {}, c.change === "added" ? (c.status ? `${c.status}` : "added") : c.status ?? "no status"), ` ${fmt(c.at)}`, c.commit ? h("code", {}, ` ${c.commit}`) : h("em", {}, gitRead ? " not committed yet, seen by ephir" : " seen by ephir"))))
      : null;
    tip.replaceChildren(
      h("div", { class: "tl-tip-head" }, kindIcon(it.kind), h("code", {}, it.id), it.status ? h("span", { class: "muted" }, ` ${it.status}`) : null),
      h("div", { class: "tl-tip-title" }, it.title),
      h("div", { class: "muted" }, when),
      ...(changes ? [changes] : []),
    );
    tip.hidden = false;
    const r = plot.getBoundingClientRect();
    const w = tip.offsetWidth;
    const hh = tip.offsetHeight;
    tip.style.left = `${Math.min(px + 14, r.width - w - 8)}px`;
    tip.style.top = `${py + 16 + hh > r.height ? py - hh - 10 : py + 16}px`;
  }

  // Input: drag to pan, wheel to zoom (a trackpad pans), click to select.

  let drag: { x: number; y: number; t0: number; vy: number; moved: boolean; id: number } | null = null;
  canvas.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    canvas.setPointerCapture(e.pointerId);
    drag = { x: e.clientX, y: e.clientY, t0: view.t0, vy: view.y, moved: false, id: e.pointerId };
  });
  canvas.addEventListener("pointermove", (e) => {
    const r = canvas.getBoundingClientRect();
    const px = e.clientX - r.left;
    const py = e.clientY - r.top;
    if (drag) {
      const dx = e.clientX - drag.x;
      const dy = e.clientY - drag.y;
      if (!drag.moved && Math.hypot(dx, dy) < 4) return;
      drag.moved = true;
      element.classList.add("panning");
      view.t0 = drag.t0 - dx / view.scale;
      scrollTo(drag.vy - dy);
      showTip(null, 0, 0);
      draw();
      return;
    }
    const p = hit(px, py);
    if (p !== hovered) {
      hovered = p;
      canvas.style.cursor = p ? "pointer" : "";
      draw();
    }
    showTip(p, px, py);
  });
  canvas.addEventListener("pointerleave", () => {
    hovered = null;
    showTip(null, 0, 0);
    draw();
  });
  canvas.addEventListener("pointerup", (e) => {
    const was = drag;
    drag = null;
    element.classList.remove("panning");
    if (!was || was.moved) return;
    const r = canvas.getBoundingClientRect();
    const p = hit(e.clientX - r.left, e.clientY - r.top);
    choose(p);
  });
  canvas.addEventListener("dblclick", (e) => {
    const r = canvas.getBoundingClientRect();
    const p = hit(e.clientX - r.left, e.clientY - r.top);
    if (p) opts.onOpen(p.item.id);
  });
  canvas.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      const r = canvas.getBoundingClientRect();
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? height : 1;
      // A pinch arrives as a wheel with ctrlKey; a mouse wheel moves in whole notches.
      const mouse = e.deltaMode !== 0 || (e.deltaX === 0 && Math.abs(e.deltaY) >= 50 && Number.isInteger(e.deltaY));
      if (e.shiftKey && !e.ctrlKey) {
        view.t0 += (e.deltaY || e.deltaX) * unit / view.scale;
        draw();
      } else if (e.ctrlKey || e.metaKey || mouse) {
        zoomAt(Math.max(LABEL_W, e.clientX - r.left), Math.exp(-e.deltaY * unit * (e.ctrlKey ? 0.01 : 0.0018)));
      } else {
        view.t0 += (e.deltaX * unit) / view.scale;
        scrollTo(view.y + e.deltaY * unit);
        draw();
      }
    },
    { passive: false },
  );

  function choose(p: Placed | null) {
    if (!p) {
      store.select(null);
      setSelected(null);
      return;
    }
    if (p.card !== null) {
      store.select(p.card);
      return;
    }
    store.select(null);
    setSelected(p.item.id);
    opts.onSelect(p.item.id);
  }

  let ticket = 0;
  function setSelected(id: string | null) {
    selected = id;
    related = new Set();
    draw();
    if (!id) return;
    const mine = ++ticket;
    // What the selected entry links to, either way, is marked where it is on the timeline.
    void getJson<EntryPage | { error: string }>(`/api/entry?id=${encodeURIComponent(id)}`).then((page) => {
      if (mine !== ticket || "error" in page) return;
      related = new Set(page.links.map((l) => l.other.id).filter((o) => byId.has(o)));
      draw();
    });
  }

  store.on("selection", () => {
    if (store.selected !== null) setSelected(data.cards.id[store.selected]!);
    else if (selected && store.index(selected) !== null) setSelected(null);
  });
  store.on("filter", draw);
  store.on("trace", draw);
  new ResizeObserver(() => resized()).observe(plot);
  onTheme(draw);

  function reveal(id: string) {
    if (!loaded || width === 0) {
      pending = id;
      return;
    }
    pending = null;
    const p = byId.get(id);
    if (!p) return;
    // Selecting can open the inspector beside the plot, which narrows it before the resize is observed.
    if (plot.getBoundingClientRect().width !== width) resized();
    const lane = lanes[p.lane]!;
    const span = Math.max(p.t1 - p.t0, 0);
    // Room on the right for the item's label.
    if (x(p.t0) < LABEL_W + 20 || x(p.t1) > width - 140) view.t0 = p.t0 + span / 2 - plotW() / 2 / view.scale;
    const y = lane.top + LANE_PAD + p.row * ROW_H;
    if (y < view.y || y + ROW_H > view.y + height - AXIS_H) scrollTo(y - (height - AXIS_H) / 2);
    draw();
  }

  return {
    element,
    resized,
    fit,
    zoomBy: (factor: number) => zoomAt(LABEL_W + plotW() / 2, factor),
    reveal,
    select(id) {
      const p = byId.get(id);
      if (!p) return;
      choose(p);
      reveal(id);
    },
    has: (id) => byId.has(id),
    ready,
    reload,
    deselect: () => {
      if (selected && store.index(selected) === null) setSelected(null);
    },
  };
}
