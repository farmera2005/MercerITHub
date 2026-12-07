import { beforeEach, describe, expect, it } from "vitest";
import { ensureSystemUsers, resetDb } from "../../../../tests/db";
import { bootstrap } from "../../../../scripts/bootstrap";
import type { Role } from "@/generated/prisma/enums";
import { principalKeysFor, type Actor } from "@/server/actor";
import { db } from "@/server/db";
import { BadRequestError, ConflictError, ForbiddenError } from "@/server/errors";
import { mutate } from "@/server/mutate";
import { clearSettingsCache, writeSetting } from "@/server/settings";
import type { ChangeInput } from "../schemas";
import { decideApproval, getApproval, myPendingApprovals } from "./catalog";
import { changeCalendar, saveBlackoutWindow, saveChangeSettings, saveStandardTemplate } from "./change-config";
import { saveChange } from "./changes";
import { changeStatus, createTicket } from "./tickets";

/** Changes (PLAN.md §13.1 H–J): the form, risk, approval by the group, the window, the outcome. */

async function person(name: string, roles: Role[] = [], groupIds: string[] = []): Promise<Actor> {
  const u = await db.user.create({ data: { email: `${name}@example.com`, name, roles } });
  for (const groupId of groupIds) await db.groupMember.create({ data: { groupId, userId: u.id } });
  const all: Role[] = ["REQUESTER", ...roles];
  return {
    kind: "user",
    userId: u.id,
    displayName: name,
    roles: all,
    groupIds,
    principalKeys: principalKeysFor(all, groupIds),
  };
}

let cab: string; // the change approval group (an Entra group)
let alex: Actor; // agent, raises changes
let sam: Actor; // agent, implements
let lee: Actor; // approver (in the group)
let kai: Actor; // approver (in the group)
let ada: Actor; // Admin
let kim: Actor; // employee
let payroll: string;
let email: string;

beforeEach(async () => {
  await resetDb();
  await ensureSystemUsers();
  await bootstrap();
  clearSettingsCache();
  cab = (await db.group.create({ data: { name: "Change approvers", source: "ENTRA" } })).id;
  alex = await person("alex", ["AGENT"], [cab]);
  sam = await person("sam", ["AGENT"]);
  lee = await person("lee", ["APPROVER"], [cab]);
  kai = await person("kai", ["APPROVER"], [cab]);
  ada = await person("ada", ["ADMIN"]);
  kim = await person("kim");
  payroll = (await db.service.create({ data: { name: "Payroll" } })).id;
  email = (await db.service.create({ data: { name: "Email" } })).id;
});

const LOW = { reach: 0, service: 0, familiar: 0, tested: 0, backout: 0 };
const HIGH = { reach: 3, service: 2, familiar: 2, tested: 2, backout: 2 };

const normal = (over: Partial<ChangeInput> = {}): ChangeInput => ({
  title: "Patch the payroll server",
  reason: "Security update from the vendor.",
  riskAnswers: LOW,
  implementationPlan: "Snapshot, install the update, reboot.",
  backoutPlan: "Restore the snapshot.",
  plannedStart: "2027-01-14T22:00",
  plannedEnd: "2027-01-14T23:30",
  serviceIds: [payroll],
  assigneeId: sam.userId,
  ...over,
});

async function useGroup() {
  await saveChangeSettings(ada, { approvalGroupId: cab });
  clearSettingsCache();
}

const approvalsOf = (ticketId: string) => db.approval.findMany({ where: { ticketId }, orderBy: { createdAt: "asc" } });
const statusOf = async (id: string) => (await db.ticket.findUniqueOrThrow({ where: { id } })).status;

describe("the change form", () => {
  it("a Normal change starts as a draft, scored, with its window in the business time zone", async () => {
    const c = await saveChange(alex, normal({ riskAnswers: { ...LOW, reach: 2 } }));
    expect(c.key).toMatch(/^CHG-\d{6}$/);
    const t = await db.ticket.findUniqueOrThrow({ where: { id: c.id }, include: { changeDetails: true } });
    expect(t).toMatchObject({ type: "CHANGE", status: "DRAFT", requesterId: alex.userId, assigneeId: sam.userId });
    expect(t.changeDetails).toMatchObject({ changeType: "NORMAL", riskScore: 4, riskLevel: "LOW", pirRequired: false });
    // 10 pm in New York (EST) is 3 am UTC the next day.
    expect(t.changeDetails!.plannedStart!.toISOString()).toBe("2027-01-15T03:00:00.000Z");
    expect(await db.ticketSla.count({ where: { ticketId: c.id } })).toBe(0);
  });

  it("agents only; the window must make sense", async () => {
    await expect(saveChange(kim, normal())).rejects.toBeInstanceOf(ForbiddenError);
    await expect(saveChange(lee, normal())).rejects.toBeInstanceOf(ForbiddenError);
    await expect(saveChange(alex, normal({ plannedEnd: "2027-01-14T21:00" }))).rejects.toBeInstanceOf(BadRequestError);
    await expect(saveChange(alex, normal({ plannedEnd: "" }))).rejects.toBeInstanceOf(BadRequestError);
  });

  it("editing in Draft is audited; the same again writes nothing; after approval it's locked", async () => {
    await useGroup();
    const c = await saveChange(alex, normal());
    await saveChange(alex, normal({ id: c.id, backoutPlan: "Restore the snapshot, then tell payroll." }));
    await saveChange(alex, normal({ id: c.id, backoutPlan: "Restore the snapshot, then tell payroll." }));
    expect(await db.auditEvent.count({ where: { action: "change.update", entityId: c.id } })).toBe(1);
    await changeStatus(alex, { id: c.id, status: "AWAITING_APPROVAL" });
    await expect(saveChange(alex, normal({ id: c.id, title: "Something else" }))).rejects.toBeInstanceOf(ConflictError);
  });
});

describe("approval by the group", () => {
  it("needs the plans, the window and every risk answer; and an approval group", async () => {
    const c = await saveChange(alex, normal({ backoutPlan: "", riskAnswers: { reach: 0 } }));
    await expect(changeStatus(alex, { id: c.id, status: "AWAITING_APPROVAL" })).rejects.toThrow(
      /the backout plan and every risk question answered/,
    );
    const d = await saveChange(alex, normal());
    await expect(changeStatus(alex, { id: d.id, status: "AWAITING_APPROVAL" })).rejects.toThrow(
      /picks the change approval group/,
    );
    await expect(
      saveChangeSettings(ada, { approvalGroupId: (await db.group.create({ data: { name: "Manual" } })).id }),
    ).rejects.toBeInstanceOf(BadRequestError);
  });

  it("Low risk: one member approves (not the raiser, not the implementer) and it's Scheduled", async () => {
    await useGroup();
    const c = await saveChange(alex, normal());
    await changeStatus(alex, { id: c.id, status: "AWAITING_APPROVAL" });
    const [a, ...more] = await approvalsOf(c.id);
    expect(more).toHaveLength(0);
    expect(a).toMatchObject({ source: "GROUP", groupId: cab, status: "PENDING", step: 1 });
    // The group hears about it, except alex, who raised it.
    const told = await db.notification.findMany({ where: { event: "approval.needed", ticketId: c.id } });
    expect(told.map((n) => n.userId).sort()).toEqual([lee.userId, kai.userId].sort());

    await expect(decideApproval(alex, { approvalId: a!.id, decision: "APPROVED" })).rejects.toThrow(
      /raised or implement/,
    );
    expect((await myPendingApprovals(alex)).map((x) => x.ticketId)).not.toContain(c.id);
    expect((await myPendingApprovals(lee)).map((x) => x.ticketId)).toContain(c.id);
    expect((await getApproval(lee, a!.id)).canDecide).toBe(true);
    expect((await getApproval(alex, a!.id)).canDecide).toBe(false);

    const r = await decideApproval(lee, { approvalId: a!.id, decision: "APPROVED", via: "EMAIL" });
    expect(r.status).toBe("SCHEDULED");
    expect(await statusOf(c.id)).toBe("SCHEDULED");
    expect(await db.approval.findUniqueOrThrow({ where: { id: a!.id } })).toMatchObject({
      status: "APPROVED",
      decidedById: lee.userId,
      decidedVia: "EMAIL",
    });
    expect(
      await db.notification.count({ where: { event: "change.approved", ticketId: c.id, userId: sam.userId } }),
    ).toBe(1);
  });

  it("High risk needs two different members; one rejection rejects", async () => {
    await useGroup();
    const c = await saveChange(alex, normal({ riskAnswers: HIGH }));
    expect((await db.changeDetails.findUniqueOrThrow({ where: { ticketId: c.id } })).riskLevel).toBe("HIGH");
    await changeStatus(alex, { id: c.id, status: "AWAITING_APPROVAL" });
    const rows = await approvalsOf(c.id);
    expect(rows).toHaveLength(2);
    // One link for both: lee approves the first, then the same link offers kai the second.
    expect((await decideApproval(lee, { approvalId: rows[0]!.id, decision: "APPROVED" })).status).toBe(
      "AWAITING_APPROVAL",
    );
    await expect(decideApproval(lee, { approvalId: rows[0]!.id, decision: "APPROVED" })).rejects.toThrow(
      /approved it already/,
    );
    expect((await myPendingApprovals(lee)).map((x) => x.ticketId)).not.toContain(c.id);
    const view = await getApproval(kai, rows[0]!.id);
    expect(view.id).toBe(rows[1]!.id);
    expect(view.canDecide).toBe(true);
    expect((await decideApproval(kai, { approvalId: rows[0]!.id, decision: "APPROVED" })).status).toBe("SCHEDULED");

    const d = await saveChange(alex, normal({ title: "Move payroll to the new SAN", riskAnswers: HIGH }));
    await changeStatus(alex, { id: d.id, status: "AWAITING_APPROVAL" });
    const [first] = await approvalsOf(d.id);
    await expect(decideApproval(kai, { approvalId: first!.id, decision: "REJECTED" })).rejects.toBeInstanceOf(
      BadRequestError,
    ); // needs a reason
    await decideApproval(kai, { approvalId: first!.id, decision: "REJECTED", comment: "Not in month end." });
    expect(await statusOf(d.id)).toBe("REJECTED");
    expect((await approvalsOf(d.id)).map((x) => x.status).sort()).toEqual(["CANCELLED", "REJECTED"]);
  });

  it("withdrawn from approval and sent again: a new round", async () => {
    await useGroup();
    const c = await saveChange(alex, normal());
    await changeStatus(alex, { id: c.id, status: "AWAITING_APPROVAL" });
    await changeStatus(alex, { id: c.id, status: "ASSESSMENT" });
    expect((await approvalsOf(c.id)).map((a) => a.status)).toEqual(["CANCELLED"]);
    await saveChange(alex, normal({ id: c.id, plannedStart: "2027-01-21T22:00", plannedEnd: "2027-01-21T23:00" }));
    await changeStatus(alex, { id: c.id, status: "AWAITING_APPROVAL" });
    expect((await approvalsOf(c.id)).map((a) => [a.step, a.status])).toEqual([
      [1, "CANCELLED"],
      [2, "PENDING"],
    ]);
    // Approval is the group's: the status buttons can't schedule or reject it.
    await expect(changeStatus(alex, { id: c.id, status: "SCHEDULED" })).rejects.toThrow(/approval moves it/i);
  });
});

describe("Standard and Emergency changes", () => {
  it("a Standard change comes from a template: its checklist, no approval, straight to Scheduled", async () => {
    const { id: templateId } = await saveStandardTemplate(ada, {
      name: "Add a printer to a site",
      title: "Add a printer",
      reason: "A site needs a new printer.",
      implementationPlan: "Install the driver; add the queue.",
      backoutPlan: "Remove the queue.",
      tasks: ["Add the print queue", "Test print"],
    });
    expect(await db.auditEvent.count({ where: { action: "change_template.create" } })).toBe(1);
    const c = await saveChange(
      alex,
      normal({ changeType: "STANDARD", templateId, riskAnswers: {}, title: "Add a printer at Celina" }),
    );
    expect(
      (await db.ticketTask.findMany({ where: { ticketId: c.id }, orderBy: { sortOrder: "asc" } })).map((t) => t.title),
    ).toEqual(["Add the print queue", "Test print"]);
    expect((await db.changeDetails.findUniqueOrThrow({ where: { ticketId: c.id } })).riskLevel).toBe("LOW");
    await expect(changeStatus(alex, { id: c.id, status: "AWAITING_APPROVAL" })).rejects.toThrow(/pre-approved/);
    await changeStatus(alex, { id: c.id, status: "SCHEDULED" });
    expect(await statusOf(c.id)).toBe("SCHEDULED");
    expect(await db.approval.count({ where: { ticketId: c.id } })).toBe(0);
  });

  it("an Emergency change: one approval even at High risk, then a review before it closes", async () => {
    await useGroup();
    const c = await saveChange(alex, normal({ changeType: "EMERGENCY", riskAnswers: HIGH }));
    await changeStatus(alex, { id: c.id, status: "AWAITING_APPROVAL" });
    const rows = await approvalsOf(c.id);
    expect(rows).toHaveLength(1);
    await decideApproval(kai, { approvalId: rows[0]!.id, decision: "APPROVED" });
    await changeStatus(sam, { id: c.id, status: "IMPLEMENTING" });
    await expect(changeStatus(sam, { id: c.id, status: "CLOSED" })).rejects.toThrow(/needs a review first/);
    await changeStatus(sam, { id: c.id, status: "REVIEW" });
    await expect(changeStatus(sam, { id: c.id, status: "CLOSED" })).rejects.toThrow(/Write up the review/);
    await changeStatus(sam, { id: c.id, status: "CLOSED", resolutionNotes: "Went fine; patch earlier next time." });
    const d = await db.changeDetails.findUniqueOrThrow({ where: { ticketId: c.id } });
    expect(d).toMatchObject({
      outcome: "SUCCESSFUL",
      pirRequired: true,
      pirNotes: "Went fine; patch earlier next time.",
    });
    expect(d.actualStart).toBeInstanceOf(Date);
    expect(d.pirCompletedAt).toBeInstanceOf(Date);
  });

  it("a failed change needs to say what went wrong", async () => {
    await useGroup();
    const c = await saveChange(alex, normal());
    await changeStatus(alex, { id: c.id, status: "AWAITING_APPROVAL" });
    await decideApproval(lee, { approvalId: (await approvalsOf(c.id))[0]!.id, decision: "APPROVED" });
    await changeStatus(sam, { id: c.id, status: "IMPLEMENTING" });
    await expect(changeStatus(sam, { id: c.id, status: "BACKED_OUT" })).rejects.toBeInstanceOf(BadRequestError);
    await changeStatus(sam, { id: c.id, status: "BACKED_OUT", resolutionNotes: "The update broke printing." });
    expect((await db.changeDetails.findUniqueOrThrow({ where: { ticketId: c.id } })).outcome).toBe("BACKED_OUT");
    expect((await db.ticket.findUniqueOrThrow({ where: { id: c.id } })).resolutionCode).toBe("Backed out");
  });
});

describe("conflicts and blackout windows", () => {
  it("warns about overlapping changes on the same service; a blocking window stops all but Emergency", async () => {
    await useGroup();
    const first = await saveChange(alex, normal());
    await changeStatus(alex, { id: first.id, status: "AWAITING_APPROVAL" });
    const second = await saveChange(
      alex,
      normal({ title: "Payroll report fix", plannedStart: "2027-01-14T23:00", plannedEnd: "2027-01-15T01:00" }),
    );
    expect(second.conflicts).toEqual([
      expect.objectContaining({ kind: "change", key: first.key, blocking: false, detail: "same service: Payroll" }),
    ]);
    const elsewhere = await saveChange(alex, normal({ title: "Mail relay", serviceIds: [email] }));
    expect(elsewhere.conflicts).toEqual([]);

    await saveBlackoutWindow(ada, {
      name: "Month-end close",
      startsAt: "2027-01-30T00:00",
      endsAt: "2027-02-02T00:00",
      blocking: true,
      serviceIds: [payroll],
    });
    await saveBlackoutWindow(ada, { name: "Holidays", startsAt: "2027-01-31T00:00", endsAt: "2027-02-01T00:00" });
    const late = await saveChange(alex, normal({ plannedStart: "2027-01-31T22:00", plannedEnd: "2027-01-31T23:00" }));
    expect(late.conflicts.map((x) => [x.title, x.blocking])).toEqual([
      ["Month-end close", true],
      ["Holidays", false],
    ]);
    await expect(changeStatus(alex, { id: late.id, status: "AWAITING_APPROVAL" })).rejects.toThrow(
      /blackout window "Month-end close"/,
    );
    const urgent = await saveChange(
      alex,
      normal({ changeType: "EMERGENCY", plannedStart: "2027-01-31T22:00", plannedEnd: "2027-01-31T23:00" }),
    );
    expect(urgent.conflicts.every((x) => !x.blocking)).toBe(true);
    await changeStatus(alex, { id: urgent.id, status: "AWAITING_APPROVAL" });
    expect(await statusOf(urgent.id)).toBe("AWAITING_APPROVAL");
  });
});

describe("incidents waiting on a change", () => {
  it("pending on a change links it; its agent is told when the change ends", async () => {
    await useGroup();
    const c = await saveChange(alex, normal());
    const inc = await createTicket(kim, { title: "Payslips are blank" });
    await db.ticket.update({ where: { id: inc.id }, data: { assigneeId: sam.userId, status: "ASSIGNED" } });
    await changeStatus(sam, { id: inc.id, status: "PENDING", pendingReason: "CHANGE", pendingOn: c.key });
    expect(await db.ticketLink.count({ where: { fromTicketId: inc.id, toTicketId: c.id } })).toBe(1);
    await expect(
      changeStatus(sam, { id: inc.id, status: "PENDING", pendingReason: "CHANGE", pendingOn: inc.key }),
    ).rejects.toThrow(/no change/);

    await changeStatus(alex, { id: c.id, status: "AWAITING_APPROVAL" });
    await decideApproval(lee, { approvalId: (await approvalsOf(c.id))[0]!.id, decision: "APPROVED" });
    await changeStatus(alex, { id: c.id, status: "IMPLEMENTING" });
    await changeStatus(alex, { id: c.id, status: "CLOSED" });
    const n = await db.notification.findFirstOrThrow({ where: { event: "change.finished", userId: sam.userId } });
    expect(n.title).toContain(`${c.key} is closed: ${inc.key} was waiting on it`);
  });
});

describe("the calendar", () => {
  it("agents and the approval group see it; it shows changes, blackout windows and seasons", async () => {
    await useGroup();
    const c = await saveChange(alex, normal());
    await changeStatus(alex, { id: c.id, status: "AWAITING_APPROVAL" });
    await saveChange(alex, normal({ title: "Still a draft" }));
    await saveBlackoutWindow(ada, {
      name: "Month-end close",
      startsAt: "2027-01-30T00:00",
      endsAt: "2027-02-02T00:00",
    });
    await db.seasonalPeriod.create({
      data: { name: "Harvest", startsOn: new Date("2026-09-15"), endsOn: new Date("2026-11-30"), repeatsYearly: true },
    });
    const range = { start: new Date("2027-01-01T00:00:00Z"), end: new Date("2027-02-01T00:00:00Z") };
    const cal = await changeCalendar(lee, range);
    expect(cal.changes.map((x) => x.key)).toEqual([c.key]);
    expect(cal.blackouts.map((b) => b.name)).toEqual(["Month-end close"]);
    expect(cal.canOpen).toBe(false);
    const autumn = await changeCalendar(alex, {
      start: new Date("2027-10-01T00:00:00Z"),
      end: new Date("2027-11-01T00:00:00Z"),
    });
    expect(autumn.seasons.map((s) => s.name)).toEqual(["Harvest"]);
    await expect(changeCalendar(kim, range)).rejects.toThrow();
  });

  it("settings are audited; saving them unchanged writes nothing", async () => {
    await useGroup();
    await saveChangeSettings(ada, { approvalGroupId: cab });
    expect(
      await db.auditEvent.count({ where: { action: "setting.update", entityId: "changes.approvalGroupId" } }),
    ).toBe(1);
    await expect(saveChangeSettings(alex, { approvalGroupId: cab })).rejects.toBeInstanceOf(ForbiddenError);
    await mutate(ada, (tx) => writeSetting(tx, ada, "changes.approvalGroupId", ""));
  });
});
