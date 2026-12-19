// Writes the demo project's one 3D model, demo/assets/models/fogwing.glb: a
// low-poly moth invented for ephir, so the entry page has a model to turn.
// Run with `node scripts/demo-model.ts`.

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { mothGlb } from "./moth-glb.ts";

const glb = mothGlb({ name: "fogwing", forewing: [0.66, 0.68, 0.7], hindwing: [0.56, 0.6, 0.52] });
const out = join(import.meta.dirname, "..", "demo", "assets", "models", "fogwing.glb");
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, glb);
console.log(`wrote ${out} (${glb.length} bytes)`);
