import { beforeEach, describe, expect, it, vi } from "vitest";
import { ensureSystemUsers, resetDb } from "../../tests/db";
import { systemActor } from "./actor";
import { audit, changedFields } from "./audit";
import { db } from "./db";
import { AuditMissingError } from "./errors";
import { afterCommit, mutate, unchanged } from "./mutate";
import { getSetting, setSetting, clearSettingsCache } from "./settings";

const actor = systemActor();

beforeEach(async () => {
  await resetDb();
  await ensureSystemUsers();
  clearSettingsCache();
});

describe("mutate() + audit()", () => {
  it("commits the change and its audit event together", async () => {
    await mutate(actor, async (tx) => {
      const tag = await tx.tag.create({ data: { name: "system", value: "CompuWeigh" } });
      await audit(tx, { action: "tag.create", entityType: "tag", entityId: tag.id, after: tag });
    });
    expect(await db.tag.count()).toBe(1);
    const event = await db.auditEvent.findFirstOrThrow();
    expect(event).toMatchObject({ action: "tag.create", actorType: "SYSTEM", actorId: actor.userId });
  });

  it("rolls back a write that has no audit event", async () => {
    await expect(
      mutate(actor, async (tx) => {
        await tx.tag.create({ data: { name: "unaudited" } });
      }),
    ).rejects.toBeInstanceOf(AuditMissingError);
    expect(await db.tag.count()).toBe(0);
  });

  it("allows a no-op mutation without an audit event only when it says unchanged()", async () => {
    await expect(mutate(actor, async () => unchanged())).resolves.toBeUndefined();
    expect(await db.auditEvent.count()).toBe(0);
    expect(() => unchanged()).toThrow(/inside mutate/);
  });

  it("rolls back the audit event when the change fails", async () => {
    await expect(
      mutate(actor, async (tx) => {
        await audit(tx, { action: "tag.create", entityType: "tag" });
        await tx.tag.create({ data: { name: "dup" } });
        await tx.tag.create({ data: { name: "dup" } }); // unique (name, value) violation
      }),
    ).rejects.toThrow();
    expect(await db.auditEvent.count()).toBe(0);
    expect(await db.tag.count()).toBe(0);
  });

  it("refuses audit() outside mutate() or with another transaction", async () => {
    await expect(db.$transaction((tx) => audit(tx, { action: "x", entityType: "x" }))).rejects.toThrow(/inside mutate/);
    await expect(
      mutate(actor, async () => {
        await db.$transaction((other) => audit(other, { action: "x", entityType: "x" }));
      }),
    ).rejects.toThrow(/transaction mutate\(\) provided/);
  });

  it("runs afterCommit callbacks only after a successful commit", async () => {
    const ok = vi.fn();
    const never = vi.fn();
    await mutate(actor, async (tx) => {
      afterCommit(ok);
      expect(ok).not.toHaveBeenCalled();
      await audit(tx, { action: "noop", entityType: "test" });
    });
    expect(ok).toHaveBeenCalledOnce();

    await expect(
      mutate(actor, async () => {
        afterCommit(never);
        throw new Error("fail");
      }),
    ).rejects.toThrow("fail");
    expect(never).not.toHaveBeenCalled();
  });

  it("keeps only changed fields", () => {
    expect(changedFields({ a: 1, b: "x", c: true }, { a: 1, b: "y" })).toEqual({
      before: { b: "x" },
      after: { b: "y" },
    });
  });
});

describe("settings", () => {
  it("returns defaults, then audited updates", async () => {
    expect(await getSetting("files.maxUploadMb")).toBe(50);
    await setSetting(actor, "files.maxUploadMb", 100);
    expect(await getSetting("files.maxUploadMb")).toBe(100);
    const event = await db.auditEvent.findFirstOrThrow({ where: { action: "setting.update" } });
    expect(event).toMatchObject({ entityId: "files.maxUploadMb", before: 50, after: 100 });
  });

  it("rejects invalid values", async () => {
    await expect(setSetting(actor, "files.maxUploadMb", 0)).rejects.toThrow();
  });
});
