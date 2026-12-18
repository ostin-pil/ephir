import { defineConfig } from "vite";

// The page lives in web/ and builds to dist/web, which the server serves.
// In development the server mounts Vite as middleware instead (`npm run dev`).
export default defineConfig({
  root: "web",
  // three.js is its own chunk, loaded only by an entry page that shows a model.
  build: { outDir: "../dist/web", emptyOutDir: true, chunkSizeWarningLimit: 800 },
});
