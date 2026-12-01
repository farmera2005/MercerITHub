import { beforeEach, describe, expect, it } from "vitest";
import { ensureSystemUsers, resetDb } from "../../../tests/db";
import { testActor } from "../../../tests/actors";
import { db } from "@/server/db";
import { ConflictError } from "@/server/errors";
import { finishSetup, getSetupState, recordSetupStep, setupNeeded } from "./setup";
import { saveSite, setSiteActive, unmappedOfficeLocations } from "./sites";

beforeEach(async () => {
  await resetDb();
  await ensureSystemUsers();
});

async function person(name: string, officeLocation: string | null) {
  return db.user.create({ data: { name, email: `${name.toLowerCase()}@example.test`, kind: "ENTRA", officeLocation } });
}

describe("sites", () => {
  it("maps people by office location as soon as a site is saved, and unmaps them on deactivation", async () => {
    const admin = testActor(["ADMIN"]);
    const ann = await person("Ann", "Celina HQ");
    const bob = await person("Bob", "celina"); // the site's own name counts, any case
    await person("Cy", "Coldwater");
    expect(await unmappedOfficeLocations()).toEqual(
      expect.arrayContaining([
        { location: "Celina HQ", people: 1 },
        { location: "Coldwater", people: 1 },
      ]),
    );

    const site = await saveSite(admin, { name: "Celina", officeLocationAliases: ["Celina HQ", "celina hq"] });
    expect(site.officeLocationAliases).toEqual(["Celina HQ"]); // duplicates (and the name) dropped
    expect((await db.user.findUniqueOrThrow({ where: { id: ann.id } })).siteId).toBe(site.id);
    expect((await db.user.findUniqueOrThrow({ where: { id: bob.id } })).siteId).toBe(site.id);
    expect(await unmappedOfficeLocations()).toEqual([{ location: "Coldwater", people: 1 }]);

    await expect(saveSite(admin, { name: "Celina" })).rejects.toBeInstanceOf(ConflictError);

    await setSiteActive(admin, { siteId: site.id, isActive: false });
    expect((await db.user.findUniqueOrThrow({ where: { id: ann.id } })).siteId).toBeNull();
    const actions = (await db.auditEvent.findMany({ orderBy: { createdAt: "asc" } })).map((e) => e.action);
    expect(actions).toEqual(["site.create", "site.deactivate"]);
  });
});

describe("setup wizard state", () => {
  it("sends admins to it until finished, and records each step", async () => {
    const admin = testActor(["ADMIN"]);
    const agent = testActor(["AGENT"]);
    expect(await setupNeeded(admin)).toBe(true);
    expect(await setupNeeded(agent)).toBe(false);

    await recordSetupStep(admin, { step: "sites", outcome: "skipped" });
    await recordSetupStep(admin, { step: "sites", outcome: "skipped" }); // no change, no event
    await recordSetupStep(admin, { step: "microsoft", outcome: "done" });
    await finishSetup(admin, {});
    const state = await getSetupState();
    expect(state.steps).toEqual({ sites: "skipped", microsoft: "done" });
    expect(state.completedAt).toBeTruthy();
    expect(await setupNeeded(admin)).toBe(false);
    const actions = (await db.auditEvent.findMany({ orderBy: { createdAt: "asc" } })).map((e) => e.action);
    expect(actions).toEqual(["setup.step", "setup.step", "setup.complete"]);
  });

  it("can turn off the break-glass account when finishing, ending its sessions", async () => {
    const admin = testActor(["ADMIN"]);
    const bg = await db.user.create({
      data: { name: "Break-glass", email: "bg@ithub.invalid", username: "breakglass", kind: "BREAK_GLASS" },
    });
    await db.session.create({
      data: { userId: bg.id, token: "t", expiresAt: new Date(Date.now() + 3600_000) },
    });
    await finishSetup(admin, { disableBreakGlass: true });
    expect((await db.user.findUniqueOrThrow({ where: { id: bg.id } })).isActive).toBe(false);
    expect(await db.session.count({ where: { userId: bg.id } })).toBe(0);
    expect(await db.auditEvent.count({ where: { action: "auth.breakglass.disable", entityId: bg.id } })).toBe(1);
  });
});
