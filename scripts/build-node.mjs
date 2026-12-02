// Bundles the Node entry points that run outside Next.js (worker, bootstrap, CLI scripts).
// Our source is bundled; npm packages stay external and come from node_modules at runtime.
import { build } from "esbuild";

await build({
  entryPoints: {
    "worker/index": "src/worker/index.ts",
    "scripts/bootstrap": "scripts/bootstrap.ts",
    "scripts/breakglass": "scripts/breakglass.ts",
    "scripts/import-bookstack": "scripts/import-bookstack.ts",
    "scripts/seed": "scripts/seed.ts",
    "scripts/ai-eval": "scripts/ai-eval.ts",
  },
  outdir: "dist",
  outExtension: { ".js": ".mjs" },
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node24",
  packages: "external",
  alias: { "server-only": "./src/lib/server-only-shim.ts" },
  sourcemap: true,
  logLevel: "info",
  banner: {
    // Some bundled code (Prisma's generated client) expects CommonJS globals.
    js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);",
  },
});
