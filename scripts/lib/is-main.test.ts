import { afterEach, describe, expect, it } from "vitest";
import { isMainScript } from "./is-main";

describe("isMainScript()", () => {
  const argv = process.argv;
  afterEach(() => {
    process.argv = argv;
  });

  it("matches the bundled and the tsx form of the script being run", () => {
    process.argv = ["node", "/app/dist/scripts/seed.mjs"];
    expect(isMainScript("seed")).toBe(true);
    process.argv = ["node", "/repo/scripts/seed.ts"];
    expect(isMainScript("seed")).toBe(true);
  });

  it("is false for a script bundled into another (bootstrap inside seed.mjs)", () => {
    process.argv = ["node", "/app/dist/scripts/seed.mjs"];
    expect(isMainScript("bootstrap")).toBe(false);
    process.argv = ["node", "/app/dist/scripts/seed-perf.mjs"];
    expect(isMainScript("seed")).toBe(false);
  });
});
