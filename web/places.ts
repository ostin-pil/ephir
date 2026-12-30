// Places: what far out is named beside the board. A page too small on screen
// to carry its own title is named there instead, and the pages of one folder
// that are too small, once there are a few of them, share one name: the
// folder's, at the height of their widest row.

export interface PlaceFrame {
  id: string;
  title: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Place {
  /** What the name beside the board says: a folder's last part (or its path where two would read the same), or a page's title. */
  name: string;
  /** The folder, ending in "/", or the page's own ID when it is named alone. */
  folder: string;
  /** Indices of its frames. */
  frames: number[];
  /** The box round all its frames. */
  box: { x: number; y: number; w: number; h: number };
  /** The world height its name stands at: the middle of its widest row of frames. */
  y: number;
}

/** How many pages a folder holds before it is named as a place. */
export const PLACE_MIN = 3;

/** The folder a frame's page sits in. A frame of session logs is a folder already, and sits in its parent. */
export function folderOf(id: string): string {
  const path = id.endsWith("/") ? id.slice(0, -1) : id;
  const cut = path.lastIndexOf("/");
  return cut < 0 ? "" : path.slice(0, cut + 1);
}

/** The places for the frames `include` picks: by folder where a folder has `min` of them, else one a page. */
export function placesOf(frames: readonly PlaceFrame[], include: (i: number) => boolean = () => true, min = PLACE_MIN): Place[] {
  const groups = new Map<string, number[]>();
  const alone: number[] = [];
  frames.forEach((f, i) => {
    if (!include(i)) return;
    const folder = folderOf(f.id);
    if (!folder) return void alone.push(i);
    const list = groups.get(folder);
    if (list) list.push(i);
    else groups.set(folder, [i]);
  });
  const places: Place[] = [];
  for (const [folder, list] of groups) {
    if (list.length < min) {
      alone.push(...list);
      continue;
    }
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    // Rows are the frames that share a top edge, as the shelves lay them.
    const rows = new Map<number, { width: number; bottom: number }>();
    for (const i of list) {
      const f = frames[i]!;
      x0 = Math.min(x0, f.x); y0 = Math.min(y0, f.y); x1 = Math.max(x1, f.x + f.w); y1 = Math.max(y1, f.y + f.h);
      const row = rows.get(f.y) ?? { width: 0, bottom: f.y };
      row.width += f.w;
      row.bottom = Math.max(row.bottom, f.y + f.h);
      rows.set(f.y, row);
    }
    let best = -Infinity, y = 0;
    for (const [top, row] of rows) {
      if (row.width > best || (row.width === best && top < y)) {
        best = row.width;
        y = (top + row.bottom) / 2;
      }
    }
    const parts = folder.slice(0, -1).split("/");
    places.push({ name: parts[parts.length - 1]!, folder, frames: list, box: { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }, y });
  }
  // Two folders of the same name are told apart by their paths.
  const counts = new Map<string, number>();
  for (const p of places) counts.set(p.name, (counts.get(p.name) ?? 0) + 1);
  for (const p of places) if (counts.get(p.name)! > 1) p.name = p.folder.slice(0, -1);
  for (const i of alone) {
    const f = frames[i]!;
    places.push({ name: f.title, folder: f.id, frames: [i], box: { x: f.x, y: f.y, w: f.w, h: f.h }, y: f.y + f.h / 2 });
  }
  return places.sort((a, b) => a.y - b.y || a.box.x - b.box.x);
}

/**
 * Screen heights for names that would overlap, top to bottom: each name keeps
 * its height unless that is closer than `gap` to the one above, and then
 * moves down just far enough.
 */
export function spread(ys: readonly number[], gap: number): number[] {
  const order = ys.map((y, i) => [y, i] as const).sort((a, b) => a[0] - b[0]);
  const out = new Array<number>(ys.length);
  let last = -Infinity;
  for (const [y, i] of order) {
    last = Math.max(y, last + gap);
    out[i] = last;
  }
  return out;
}

/** How far the board is seen from, by how wide a card is on screen. */
export type Distance = "project" | "pages" | "entries";
export function distanceOf(cardPx: number, farAt: number, titleAt: number): Distance {
  return cardPx < farAt ? "project" : cardPx < titleAt ? "pages" : "entries";
}
