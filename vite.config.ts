import { defineConfig } from "vite";

// The page lives in web/ and builds to dist/web, which the server serves.
// In development the server mounts Vite as middleware instead (`npm run dev`).
export default defineConfig({
  root: "web",
  build: { outDir: "../dist/web", emptyOutDir: true },
});
