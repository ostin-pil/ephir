// Times layout engines on a project's graph: ephir's grouped layout (frames
// placed on shelves or by force) against dagre, elkjs and d3-force over every
// entry. Each engine runs in a worker and is stopped at a time limit.
//
//   node scripts/demo-large.ts && node scripts/bench-layout.ts [project] [--limit 90]

import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";

const HERE = import.meta.dirname;

async function graphFor(root: string) {
  const { Project } = await import("../src/project.ts");
  const { loadManifest } = await import("../src/manifest.ts");
  const { buildGraph } = await import("../src/graph.ts");
  return buildGraph(new Project(root), loadManifest(root));
}

async function runEngine(engine: string, root: string): Promise<Record<string, unknown>> {
  const graph = await graphFor(root);
  const ids = [...graph.entries.keys()];
  const links = graph.links.filter((l) => l.resolved && l.from !== l.to);
  const t = performance.now();
  if (engine === "grouped-shelf" || engine === "grouped-force") {
    const { layoutGraph } = await import("../src/layout.ts");
    const layout = layoutGraph(graph, engine === "grouped-shelf" ? "shelf" : "force");
    return { ms: performance.now() - t, cards: layout.cards.length, frames: layout.frames.length, board: `${Math.round(layout.bounds.w)}x${Math.round(layout.bounds.h)}` };
  }
  if (engine === "d3-force") {
    const d3 = await import("d3-force");
    const nodes: { id: string; x?: number; y?: number }[] = ids.map((id) => ({ id }));
    const sim = d3
      .forceSimulation(nodes)
      .force("link", d3.forceLink(links.map((l) => ({ source: l.from, target: l.to }))).id((d) => (d as { id: string }).id))
      .force("charge", d3.forceManyBody())
      .stop();
    for (let i = 0; i < 300; i++) sim.tick();
    return { ms: performance.now() - t, ticks: 300 };
  }
  if (engine === "dagre") {
    const dagre = (await import("@dagrejs/dagre")).default;
    const g = new dagre.graphlib.Graph();
    g.setGraph({ rankdir: "LR" });
    g.setDefaultEdgeLabel(() => ({}));
    for (const id of ids) g.setNode(id, { width: 240, height: 64 });
    for (const l of links) g.setEdge(l.from, l.to);
    dagre.layout(g);
    return { ms: performance.now() - t };
  }
  if (engine === "elkjs") {
    const ELK = (await import("elkjs/lib/elk.bundled.js")).default as unknown as new () => { layout(g: object): Promise<unknown> };
    const elk = new ELK();
    await elk.layout({
      id: "root",
      layoutOptions: { "elk.algorithm": "layered" },
      children: ids.map((id) => ({ id, width: 240, height: 64 })),
      edges: links.map((l, i) => ({ id: `e${i}`, sources: [l.from], targets: [l.to] })),
    });
    return { ms: performance.now() - t };
  }
  throw new Error(`unknown engine ${engine}`);
}

if (!isMainThread) {
  const { engine, root } = workerData as { engine: string; root: string };
  runEngine(engine, root).then(
    (r) => parentPort!.postMessage({ ok: true, ...r }),
    (e: Error) => parentPort!.postMessage({ ok: false, error: e.message }),
  );
} else {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { limit: { type: "string", default: "90" } } });
  const root = resolve(positionals[0] ?? join(HERE, "..", ".cache", "demo-large"));
  const limit = Number(values.limit) * 1000;
  const graph = await graphFor(root);
  console.log(`graph: ${graph.entries.size} entries, ${graph.links.filter((l) => l.resolved).length} resolved links; limit ${limit / 1000}s each\n`);
  for (const engine of ["grouped-shelf", "grouped-force", "d3-force", "dagre", "elkjs"]) {
    const result = await new Promise<Record<string, unknown>>((done) => {
      const worker = new Worker(new URL(import.meta.url), { workerData: { engine, root } });
      const timer = setTimeout(() => {
        void worker.terminate();
        done({ ok: false, error: `did not finish in ${limit / 1000}s` });
      }, limit);
      worker.on("message", (m) => {
        clearTimeout(timer);
        void worker.terminate();
        done(m);
      });
      worker.on("error", (e: Error) => {
        clearTimeout(timer);
        done({ ok: false, error: e.message });
      });
    });
    const { ok, ms, ...rest } = result;
    console.log(`${engine.padEnd(14)} ${ok ? `${Math.round(ms as number).toString().padStart(7)} ms` : "     --   "} ${JSON.stringify(rest)}`);
  }
}
