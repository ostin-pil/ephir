// The local server: answers the page's questions about the graph and hands out
// the project's media. It binds to 127.0.0.1 and refuses any request whose Host
// is not this machine, so a web page elsewhere cannot read a project through a
// rebound DNS name. It has no write routes yet; when the store arrives, every
// write will carry the token the page was served with (docs/design.md).

import { type FSWatcher, existsSync, readFileSync, statSync, watch } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { extname, join, relative, isAbsolute } from "node:path";
import { type CanvasData, canvasData } from "../canvas.ts";
import { type Graph, buildGraph, citations, entryPage, mediaPaths, summary } from "../graph.ts";
import { type Manifest, loadManifest } from "../manifest.ts";
import { Project } from "../project.ts";
import { trace } from "../trace.ts";

export const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".glb": "model/gltf-binary",
  ".gltf": "model/gltf+json",
  ".ico": "image/x-icon",
};

/** Media is project content: served inert, so an SVG cannot run script on this origin. */
const MEDIA_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox";
const PAGE_CSP = "default-src 'self'; img-src 'self' data: blob:; connect-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'";

export interface AppOptions {
  root: string;
  manifestFile?: string;
  /** The built page. Absent in development, where Vite serves it. */
  webDir?: string;
}

/** Holds the graph and rebuilds it from the project when asked. */
export class Index {
  readonly project: Project;
  readonly manifestFile: string | undefined;
  graph: Graph;
  media: Set<string>;
  lastError: string | null = null;
  private watcher: FSWatcher | null = null;
  private timer: NodeJS.Timeout | null = null;

  constructor(root: string, manifestFile?: string) {
    this.project = new Project(root);
    this.manifestFile = manifestFile;
    this.graph = buildGraph(this.project, this.manifest());
    this.media = mediaPaths(this.graph);
  }

  private manifest(): Manifest {
    return loadManifest(this.project.root, this.manifestFile);
  }

  private canvasCache: { graph: Graph; data: string } | null = null;

  /** The canvas payload, laid out once per build of the graph. */
  canvasJson(): string {
    if (this.canvasCache?.graph !== this.graph) {
      const data: CanvasData = canvasData(this.graph);
      this.canvasCache = { graph: this.graph, data: JSON.stringify(data) };
    }
    return this.canvasCache.data;
  }

  rebuild() {
    try {
      this.graph = buildGraph(this.project, this.manifest());
      this.media = mediaPaths(this.graph);
      this.lastError = null;
    } catch (err) {
      // Keep serving the last good graph, and say why it is stale.
      this.lastError = (err as Error).message;
    }
  }

  /** Rebuilds a moment after the project's files change. */
  watch(onRebuild?: () => void) {
    this.watcher = watch(this.project.root, { recursive: true }, (_event, name) => {
      const path = String(name ?? "").replaceAll("\\", "/");
      if (/(^|\/)(\.git|node_modules)(\/|$)/.test(path) || path.startsWith(".claude/worktrees/")) return;
      if (this.timer) clearTimeout(this.timer);
      this.timer = setTimeout(() => {
        this.rebuild();
        onRebuild?.();
      }, 150);
    });
  }

  close() {
    this.watcher?.close();
    if (this.timer) clearTimeout(this.timer);
  }
}

export type Next = () => void;

export function makeHandler(index: Index, options: AppOptions, port: () => number) {
  return (req: IncomingMessage, res: ServerResponse, next?: Next) => {
    const host = req.headers.host ?? "";
    const allowed = [`127.0.0.1:${port()}`, `localhost:${port()}`];
    if (!allowed.includes(host)) return send(res, 403, "text/plain", "ephir answers only on this machine\n");
    if (req.method !== "GET" && req.method !== "HEAD") return send(res, 405, "text/plain", "read-only\n");

    const url = new URL(req.url ?? "/", `http://${host}`);
    const path = decodeURIComponent(url.pathname);

    if (path === "/api/project") return json(res, projectInfo(index));
    if (path === "/api/entries") return json(res, [...index.graph.entries.values()].map(summary));
    if (path === "/api/canvas") return send(res, 200, "application/json; charset=utf-8", index.canvasJson());
    if (path === "/api/entry") {
      const id = url.searchParams.get("id") ?? "";
      const page = entryPage(index.graph, id);
      return page ? json(res, page) : json(res, { error: "no such entry", citedBy: citations(index.graph, id) }, 404);
    }
    if (path === "/api/trace") {
      const found = trace(index.graph, url.searchParams.get("id") ?? "");
      return found ? json(res, found) : json(res, { error: "no such entry" }, 404);
    }
    if (path.startsWith("/media/")) return media(index, path.slice("/media/".length), res);
    if (path.startsWith("/api/")) return json(res, { error: "no such route" }, 404);

    if (next) return next();
    if (options.webDir) return staticFile(options.webDir, path, res);
    return send(res, 404, "text/plain", "not found\n");
  };
}

function projectInfo(index: Index) {
  const counts: Record<string, number> = {};
  for (const e of index.graph.entries.values()) counts[e.kind] = (counts[e.kind] ?? 0) + 1;
  return {
    name: index.graph.name,
    builtAt: index.graph.builtAt,
    counts,
    links: index.graph.links.length,
    unresolved: index.graph.links.filter((l) => !l.resolved).length,
    problems: index.lastError ? [`the last rebuild failed, showing the one before: ${index.lastError}`, ...index.graph.problems] : index.graph.problems,
    idPatterns: index.graph.idPatterns,
  };
}

function media(index: Index, path: string, res: ServerResponse) {
  // Only files an entry shows as media: the rest of the project is not served.
  if (!index.media.has(path) || !index.project.exists(path)) return send(res, 404, "text/plain", "not media\n");
  const type = TYPES[extname(path).toLowerCase()] ?? "application/octet-stream";
  res.writeHead(200, {
    "Content-Type": type,
    "Content-Security-Policy": MEDIA_CSP,
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "no-cache",
  });
  res.end(readFileSync(index.project.abs(path)));
}

function staticFile(webDir: string, path: string, res: ServerResponse) {
  let file = join(webDir, path === "/" ? "index.html" : path);
  const rel = relative(webDir, file);
  if (rel.startsWith("..") || isAbsolute(rel)) return send(res, 404, "text/plain", "not found\n");
  if (!existsSync(file) || !statSync(file).isFile()) file = join(webDir, "index.html");
  const type = TYPES[extname(file).toLowerCase()] ?? "application/octet-stream";
  const headers: Record<string, string> = { "Content-Type": type, "X-Content-Type-Options": "nosniff" };
  if (type.startsWith("text/html")) {
    headers["Content-Security-Policy"] = PAGE_CSP;
    // The page names its hashed bundles, so it must be fetched fresh after a build.
    headers["Cache-Control"] = "no-cache";
  }
  res.writeHead(200, headers);
  res.end(readFileSync(file));
}

function json(res: ServerResponse, body: unknown, status = 200) {
  send(res, status, "application/json; charset=utf-8", JSON.stringify(body));
}

function send(res: ServerResponse, status: number, type: string, body: string) {
  res.writeHead(status, { "Content-Type": type, "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store" });
  res.end(body);
}
