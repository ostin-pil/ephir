// Generates a large made-up project, "Fernhollow at scale", for benchmarks and
// for seeing how the canvas holds up: about 10,000 entries and 30,000 links,
// every word invented. It is written to .cache/demo-large (ignored by git), and
// the same seed always gives the same project.
//
//   node scripts/demo-large.ts [--out .cache/demo-large] [--scale 1]

import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { mothGlb } from "./moth-glb.ts";

const { values } = parseArgs({
  options: { out: { type: "string", default: ".cache/demo-large" }, scale: { type: "string", default: "1" }, seed: { type: "string", default: "7" } },
});
const OUT = resolve(values.out!);
const SCALE = Number(values.scale);

// mulberry32: small, fast and deterministic.
let state = Number(values.seed) >>> 0;
function random(): number {
  state = (state + 0x6d2b79f5) >>> 0;
  let t = state;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const int = (n: number) => Math.floor(random() * n);
const pick = <T>(list: readonly T[]): T => list[int(list.length)]!;
const chance = (p: number) => random() < p;
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

const COLOURS = ["ember", "moss", "fog", "lantern", "ash", "tide", "rust", "dusk", "pollen", "slate", "heather", "brine"];
const CREATURES = ["hawk", "wing", "tussock", "lappet", "carpet", "prominent", "footman", "pug", "underwing", "emerald", "thorn", "quaker"];
const PLANTS = ["sorrel", "meadowsweet", "bramble", "willowherb", "sedge", "alder", "ragwort", "teasel", "yarrow", "dock", "rush", "bracken"];
const PLACES = ["Fernhollow", "the Weir", "Low Copse", "the Salt Flats", "Brackenside", "the Old Orchard", "Millrace", "the Upper Fen"];
const AREAS = ["plates", "captions", "lettering", "printing", "binding", "fieldwork", "colour", "layout", "index", "maps"];
const VERBS = ["keeps", "drops", "softens", "sharpens", "moves", "narrows", "widens", "repeats", "frames", "quiets"];
const THINGS = ["the wash", "the ink line", "the caption", "the plant", "the ground", "the inset", "the ruler", "the margin", "the border", "the title"];
const WORKS = ["almanac", "notebooks", "atlas", "print series", "toy theatre", "herbarium", "sampler", "lantern slides", "field cards", "wallpaper book"];
const MAKERS = ["inking-desk", "softwash-v1", "softwash-v2", "scan-bench", "plate-press", "colour-sorter"];

const moth = () => `${pick(COLOURS)} ${pick(CREATURES)}`;
const sentence = () => `${cap(pick(THINGS))} ${pick(VERBS)} on the ${moth()} plates, as at ${pick(PLACES)}.`;

const n = (x: number) => Math.max(1, Math.round(x * SCALE));
const COUNT = { inspirations: n(240), rulings: n(1600), briefs: n(320), pages: n(280), sectionsPerPage: 26, assets: n(400) };

const pad = (v: number, w: number) => String(v).padStart(w, "0");
const I = (i: number) => `I-${pad(i, 3)}`;
const D = (i: number) => `D-${pad(i, 4)}`;
const B = (i: number) => `B${i}`;
const anyI = () => I(1 + int(COUNT.inspirations));
const anyD = () => D(1 + int(COUNT.rulings));
const anyB = () => B(1 + int(COUNT.briefs));

const files = new Map<string, string | Buffer>();
const put = (path: string, text: string | Buffer) => files.set(path, text);

// Inspirations: one register table.
{
  const rows = Array.from({ length: COUNT.inspirations }, (_, k) => {
    const i = k + 1;
    return `| ${I(i)} | The ${cap(pick(COLOURS))} ${cap(pick(WORKS))} | ${1890 + int(120)} | ${cap(pick(THINGS))} done ${pick(["sparely", "boldly", "twice", "in one colour", "at life size"])}. |`;
  });
  put("docs/inspirations.md", `# Inspirations\n\nEvery work here is invented.\n\n| ID | Work | Year | Note |\n|---|---|---|---|\n${rows.join("\n")}\n`);
}

// Rulings: a decision log grouped by status, bold leads.
{
  const groups: Record<string, string[]> = { Accepted: [], Open: [], Proposed: [], Rejected: [] };
  for (let i = 1; i <= COUNT.rulings; i++) {
    const group = pick(["Accepted", "Accepted", "Accepted", "Open", "Proposed", "Rejected"] as const);
    const refs: string[] = [];
    if (chance(0.7)) refs.push(`(${pick(["take from", "flip", "leave-alone"])} ${anyI()})`);
    for (let r = 0; r < 1 + int(3); r++) refs.push(pick([`See ${anyD()}.`, `Brief ${anyB()} waits on it.`, `After ${anyI()}.`]));
    if (i > 20 && chance(0.06)) refs.push(`Supersedes ${D(1 + int(i - 1))}.`);
    const date = `2026-${pad(1 + int(12), 2)}-${pad(1 + int(28), 2)}`;
    const lead = group === "Accepted" && chance(0.5) ? `**${D(i)}. ACCEPTED ${date} by the studio: ${pick(THINGS)} ${pick(VERBS)} for the ${moth()}.**` : `**${D(i)}.** ${cap(pick(THINGS))} ${pick(VERBS)} for the ${moth()}.`;
    groups[group]!.push(`${lead} ${sentence()} ${refs.join(" ")}`);
  }
  const body = Object.entries(groups).map(([g, list]) => `## ${g}\n\n${list.join("\n\n")}`).join("\n\n");
  put("docs/decisions.md", `# Decisions\n\n${body}\n`);
}

// Briefs: a queue table.
{
  const rows = Array.from({ length: COUNT.briefs }, (_, k) => `| ${B(k + 1)} | Plate of the ${moth()} | ${pick(["open", "done", "done", "parked"])} | Under ${anyD()}; see ${anyI()}. |`);
  put("docs/briefs.md", `# Briefs\n\n| ID | Brief | Status | Note |\n|---|---|---|---|\n${rows.join("\n")}\n`);
}

// Assets: SVG plates and their ledger, and every tenth plate a model as well,
// so the canvas has models to show at scale.
const assetPaths: string[] = [];
{
  const records: string[] = [];
  for (let i = 1; i <= COUNT.assets; i++) {
    const id = `plate-${pad(i, 4)}`;
    const path = `assets/plates/${id}.svg`;
    assetPaths.push(path);
    const hue = int(360);
    const wing = `hsl(${hue} 55% 58%)`;
    const hind = `hsl(${(hue + 25) % 360} 45% 48%)`;
    const leaf = `hsl(${90 + int(50)} 25% 62%)`;
    const spread = 40 + int(40);
    put(
      path,
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 240" width="320" height="240"><rect width="320" height="240" fill="#f6f3ec"/><path d="M60 200 Q160 ${150 + int(30)} 270 196 Q170 222 60 200 Z" fill="${leaf}"/><path d="M160 100 C${160 - spread} 60 ${100 - spread} 70 78 108 C84 134 130 132 158 118 Z" fill="${wing}"/><path d="M160 100 C${160 + spread} 60 ${220 + spread} 70 242 108 C236 134 190 132 162 118 Z" fill="${wing}"/><path d="M158 122 C130 140 104 156 116 172 C130 184 152 158 159 132 Z" fill="${hind}"/><path d="M162 122 C190 140 216 156 204 172 C190 184 168 158 161 132 Z" fill="${hind}"/><ellipse cx="160" cy="122" rx="5" ry="30" fill="#3a2a22"/></svg>\n`,
    );
    const paths = [path];
    if (i % 10 === 0) {
      const hsl = (h: number, s: number, l: number): [number, number, number] => {
        const k = (n: number) => (n + h / 30) % 12;
        const a = s * Math.min(l, 1 - l);
        const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1));
        return [f(0), f(8), f(4)];
      };
      const model = `assets/models/${id}.glb`;
      put(model, mothGlb({ name: id, forewing: hsl(hue, 0.55, 0.58), hindwing: hsl((hue + 25) % 360, 0.45, 0.48), span: 0.8 + spread / 200 }));
      // Half of them are models alone, so a card has no picture to show.
      if (i % 20 === 0) paths[0] = model;
      else paths.push(model);
    }
    const record: Record<string, unknown> = {
      id,
      kind: paths[0]!.endsWith(".glb") ? "model" : "image",
      paths,
      licence: { id: "CC0-1.0" },
      source: { adapter: "manual", derived_from: i > 1 && chance(0.3) ? `plate-${pad(1 + int(i - 1), 4)}` : null, retrieved: `2026-${pad(1 + int(12), 2)}-${pad(1 + int(28), 2)}` },
      produced_by: { tool: pick(MAKERS) },
      notes: `Plate of the ${moth()}, under ${anyD()}.`,
      used_for: `brief ${anyB()}`,
    };
    records.push(JSON.stringify(record));
  }
  put("assets/ledger.jsonl", `${records.join("\n")}\n`);
}

// Pages: guide pages in areas, each with many sections that cite things.
for (let p = 1; p <= COUNT.pages; p++) {
  const area = AREAS[(p - 1) % AREAS.length]!;
  const title = `${cap(area)}: the ${moth()}`;
  const sections: string[] = [];
  for (let s = 1; s <= COUNT.sectionsPerPage; s++) {
    const level = s === 1 || chance(0.7) ? "##" : "###";
    const refs: string[] = [];
    for (let r = 0; r < 1 + int(3); r++) refs.push(pick([`per ${anyD()}`, `after ${anyI()}`, `for ${anyB()}`, `as ${anyD()} has it`]));
    if (chance(0.12)) refs.push(`drawn as \`${pick(assetPaths)}\``);
    sections.push(`${level} ${cap(pick(THINGS).replace("the ", ""))} ${s}\n\n${sentence()} ${cap(refs.join(", "))}.`);
  }
  put(`docs/guide/${area}/page-${pad(p, 3)}.md`, `# ${title}\n\nA page of the guide about ${area}.\n\n${sections.join("\n\n")}\n`);
}

put(
  "ephir.json",
  `${JSON.stringify(
    {
      name: "Fernhollow at scale",
      sources: [
        { adapter: "register", kind: "inspiration", id: "I-\\d{3}", paths: ["docs/inspirations.md"] },
        { adapter: "decision-log", id: "D-\\d{4}", paths: ["docs/decisions.md"], statuses: ["accepted", "open", "proposed", "rejected", "superseded"] },
        { adapter: "register", kind: "brief", id: "B\\d+", paths: ["docs/briefs.md"] },
        { adapter: "klin-ledger", paths: ["assets/ledger.jsonl"] },
        { adapter: "markdown", paths: ["docs/**/*.md"] },
      ],
    },
    null,
    2,
  )}\n`,
);

rmSync(OUT, { recursive: true, force: true });
for (const [path, text] of files) {
  const abs = join(OUT, path);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, text);
}
console.log(`wrote ${files.size} files to ${OUT}`);
