import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/** The image downloads pnpm once, in its base layer; that must be the version package.json pins. */
describe("docker/app.Dockerfile", () => {
  it("prepares the pnpm version package.json pins", () => {
    const pkg = JSON.parse(readFileSync("package.json", "utf8")) as { packageManager: string };
    const dockerfile = readFileSync("docker/app.Dockerfile", "utf8");
    const pinned = /^ARG PNPM_VERSION=(\S+)$/m.exec(dockerfile)?.[1];
    expect(`pnpm@${pinned}`).toBe(pkg.packageManager);
  });
});
