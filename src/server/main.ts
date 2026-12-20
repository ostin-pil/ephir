// ephir's command line: `node src/server/main.ts <project> [--port N] [--dev]`.

import { createServer } from "node:http";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { type AppOptions, Index, makeHandler } from "./app.ts";
import { Store, storeBase } from "../store/store.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..", "..");
export const DEFAULT_PORT = 4870;

const USAGE = `usage: npm start -- <project> [--port ${DEFAULT_PORT}] [--manifest <file>] [--store <dir>]
       npm run dev -- <project>

Reads <project> (default: the demo project in demo/) and serves its graph at
http://127.0.0.1:<port>/. The project is read, never written: what ephir keeps
(placement, the layout, notes, hand links, what it has seen change and thumbnails) goes in its store, outside the project. --store, or the
EPHIR_STORE variable, says where; the default is in the user's local app data.`;

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      port: { type: "string", default: String(DEFAULT_PORT) },
      manifest: { type: "string" },
      store: { type: "string" },
      dev: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  if (values.help) {
    console.log(USAGE);
    return;
  }
  const root = resolve(positionals[0] ?? join(REPO, "demo"));
  const port = Number(values.port);
  const options: AppOptions = { root, webDir: join(REPO, "dist", "web") };
  if (values.manifest) options.manifestFile = resolve(values.manifest);

  const index = new Index(root, options.manifestFile, new Store(root, values.store ? resolve(values.store) : storeBase()));
  index.watch(() => console.log(`rebuilt: ${index.graph.entries.size} entries, ${index.graph.links.length} links`));

  let vite: import("vite").ViteDevServer | null = null;
  if (values.dev) {
    const { createServer: createVite } = await import("vite");
    vite = await createVite({ configFile: join(REPO, "vite.config.ts"), server: { middlewareMode: true } });
  } else if (!existsSync(join(REPO, "dist", "web", "index.html"))) {
    console.error("The page is not built yet: run `npm run build` first, or use `npm run dev`.");
    process.exit(1);
  }

  const handler = makeHandler(index, options, () => port);
  const server = createServer((req, res) => {
    if (vite) handler(req, res, () => vite!.middlewares(req, res, () => res.end()));
    else handler(req, res);
  });
  server.listen(port, "127.0.0.1", () => {
    const g = index.graph;
    console.log(`ephir: ${g.name}, ${g.entries.size} entries, ${g.links.length} links`);
    for (const problem of g.problems) console.log(`  ! ${problem}`);
    console.log(`store: ${index.store.dir}`);
    console.log(`http://127.0.0.1:${port}/`);
  });
}

main().catch((err: Error) => {
  console.error(`ephir: ${err.message}`);
  process.exit(1);
});
