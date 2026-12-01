import { basename } from "node:path";

/**
 * True when `name` is the script being run: `node dist/scripts/<name>.mjs` or
 * `tsx scripts/<name>.ts`. Deliberately not `import.meta.url === argv[1]`: once esbuild bundles a
 * script into another (bootstrap into seed), every module's import.meta.url is the bundle's, so
 * the imported script would run its own main too, and its db.$disconnect() would race the caller.
 */
export function isMainScript(name: string): boolean {
  const file = basename(process.argv[1] ?? "");
  return file === `${name}.mjs` || file === `${name}.ts`;
}
