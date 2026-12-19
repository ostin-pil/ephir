// Renderer bench: the same scene (every frame, every card, every link) drawn by
// ephir's raw WebGL2 renderer or by PixiJS v8, along one scripted camera path
// of zooming and panning. Reports p50/p90/p99 of frame interval and of the
// time spent drawing, as Atlassian's whiteboard benchmark did.
//
//   npm run dev -- .cache/demo-large   then open /bench.html?r=webgl or ?r=pixi
//   add &links=0 to leave the links out.

import type { CanvasData } from "../src/canvas.ts";
import { type Camera, GLRenderer, type LineInstance, rgba } from "./gl.ts";

const params = new URLSearchParams(location.search);
const which = params.get("r") === "pixi" ? "pixi" : "webgl";
const withLinks = params.get("links") !== "0";
const FRAMES = Number(params.get("frames") ?? 600);
const out = document.getElementById("out")!;
const canvas = document.getElementById("stage") as HTMLCanvasElement;

const KIND = ["#6d5bd0", "#b7791f", "#2f6fb8", "#1f8a80", "#c2456b", "#5f6b7a", "#3c8f3c", "#8a8478"];

interface Scene {
  draw(camera: Camera): void;
}

function linkEnds(data: CanvasData, i: number): [number, number, number, number] {
  const end = (v: number): [number, number] => {
    if (v >= 0) return [data.cards.x[v]! + data.cards.w[v]! / 2, data.cards.y[v]! + data.cards.h[v]! / 2];
    const f = data.frames[-v - 1]!;
    return [f.x + f.w / 2, f.y + 20];
  };
  return [...end(data.links[i]!), ...end(data.links[i + 1]!)];
}

function webglScene(data: CanvasData): Scene {
  const r = new GLRenderer(canvas);
  r.setBoxes("frames", data.frames.map((f) => ({ ...f, fill: rgba("#efece4"), border: rgba("#ddd8cc"), stripe: [0, 0, 0, 0], radius: 10 })));
  if (withLinks) {
    const lines: LineInstance[] = [];
    for (let i = 0; i < data.links.length; i += 3) {
      const [ax, ay, bx, by] = linkEnds(data, i);
      lines.push({ ax, ay, bx, by, colour: rgba("#8a8478", 0.18), style: data.links[i + 2]! === 1 ? 1 : 0, width: 1 });
    }
    r.setLines("links", lines);
  }
  const c = data.cards;
  r.setBoxes(
    "cards",
    c.id.map((_, i) => ({ x: c.x[i]!, y: c.y[i]!, w: c.w[i]!, h: c.h[i]!, fill: rgba("#ffffff"), border: rgba("#e3dfd6"), stripe: rgba(KIND[c.kind[i]! % KIND.length]!), radius: 6 })),
  );
  return { draw: (cam) => r.draw(cam) };
}

async function pixiScene(data: CanvasData): Promise<Scene> {
  const PIXI = await import("pixi.js");
  const app = new PIXI.Application();
  await app.init({ canvas, antialias: false, background: "#f7f6f2", autoStart: false, resizeTo: window, resolution: Math.min(devicePixelRatio, 2), autoDensity: true });
  const world = new PIXI.Container();
  app.stage.addChild(world);
  const frames = new PIXI.Graphics();
  for (const f of data.frames) frames.roundRect(f.x, f.y, f.w, f.h, 10).fill(0xefece4).stroke({ color: 0xddd8cc, width: 1, pixelLine: true });
  world.addChild(frames);
  if (withLinks) {
    const links = new PIXI.Graphics();
    for (let i = 0; i < data.links.length; i += 3) {
      const [ax, ay, bx, by] = linkEnds(data, i);
      links.moveTo(ax, ay).lineTo(bx, by);
    }
    links.stroke({ color: 0x8a8478, alpha: 0.18, width: 1, pixelLine: true });
    world.addChild(links);
  }
  const cards = new PIXI.Graphics();
  const c = data.cards;
  for (let i = 0; i < c.id.length; i++) {
    cards.roundRect(c.x[i]!, c.y[i]!, c.w[i]!, c.h[i]!, 6).fill(0xffffff).stroke({ color: 0xe3dfd6, width: 1, pixelLine: true });
    cards.rect(c.x[i]!, c.y[i]!, 4, c.h[i]!).fill(parseInt(KIND[c.kind[i]! % KIND.length]!.slice(1), 16));
  }
  world.addChild(cards);
  return {
    draw(cam) {
      world.scale.set(cam.scale);
      world.position.set(-cam.x * cam.scale, -cam.y * cam.scale);
      app.renderer.render(app.stage);
    },
  };
}

function pct(values: number[], p: number) {
  const s = [...values].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]!;
}

async function run() {
  const t0 = performance.now();
  const data = (await (await fetch("/api/canvas")).json()) as CanvasData;
  const t1 = performance.now();
  const scene = which === "pixi" ? await pixiScene(data) : webglScene(data);
  const t2 = performance.now();

  const b = data.bounds;
  const fit = Math.min(innerWidth / b.w, innerHeight / b.h) * 0.95;
  const draws: number[] = [];
  const intervals: number[] = [];
  let last = 0;
  let frame = 0;

  await new Promise<void>((done) => {
    const step = (now: number) => {
      // Zoom between the whole board and 1:1, panning around it.
      const t = frame / FRAMES;
      const scale = fit * Math.pow(1 / fit, (1 - Math.cos(t * Math.PI * 4)) / 2);
      const cx = b.x + b.w * (0.5 + 0.4 * Math.sin(t * Math.PI * 2));
      const cy = b.y + b.h * (0.5 + 0.4 * Math.cos(t * Math.PI * 3));
      const cam = { x: cx - innerWidth / 2 / scale, y: cy - innerHeight / 2 / scale, scale };
      const s = performance.now();
      scene.draw(cam);
      draws.push(performance.now() - s);
      if (last) intervals.push(now - last);
      last = now;
      if (++frame < FRAMES) requestAnimationFrame(step);
      else done();
    };
    requestAnimationFrame(step);
  });

  const result = {
    renderer: which,
    links: withLinks ? data.links.length / 3 : 0,
    cards: data.cards.id.length,
    frames: data.frames.length,
    fetchMs: Math.round(t1 - t0),
    buildMs: Math.round(t2 - t1),
    interval: [50, 90, 99].map((p) => +pct(intervals, p).toFixed(2)),
    draw: [50, 90, 99].map((p) => +pct(draws, p).toFixed(2)),
    gpu: (() => {
      const gl = document.createElement("canvas").getContext("webgl2");
      const info = gl?.getExtension("WEBGL_debug_renderer_info");
      return info ? String(gl!.getParameter(info.UNMASKED_RENDERER_WEBGL)) : "unknown";
    })(),
  };
  (window as unknown as { __bench: unknown }).__bench = result;
  out.textContent = `${which}: ${result.cards} cards, ${result.frames} frames, ${result.links} links
fetch ${result.fetchMs} ms, build ${result.buildMs} ms
frame interval p50/p90/p99: ${result.interval.join(" / ")} ms
draw call time p50/p90/p99: ${result.draw.join(" / ")} ms
GPU: ${result.gpu}`;
}

run().catch((err: Error) => (out.textContent = `failed: ${err.message}`));
