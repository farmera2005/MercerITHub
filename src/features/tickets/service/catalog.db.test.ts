import { beforeEach, describe, expect, it } from "vitest";
import { ensureSystemUsers, resetDb } from "../../../../tests/db";
import { bootstrap } from "../../../../scripts/bootstrap";
import type { Role } from "@/generated/prisma/enums";
import { principalKeysFor, type Actor } from "@/server/actor";
import { db } from "@/server/db";
import { BadRequestError, ConflictError, ForbiddenError } from "@/server/errors";
import { saveAssignmentGroup } from "./config";
import { changeStatus } from "./tickets";
import {
  decideApproval,
  deleteCatalogItem,
  getCatalogItem,
  myPendingApprovals,
  saveCatalogItem,
  setTaskDone,
  submitRequest,
} from "./catalog";
import { getTicketDetail } from "./queries";

async function person(name: string, roles: Role[] = [], extra: { managerId?: string } = {}): Promise<Actor> {
  const u = await db.user.create({ data: { email: `${name}@example.com`, name, roles, ...extra } });
  const all: Role[] = ["REQUESTER", ...roles];
  return {
    kind: "user",
    userId: u.id,
    displayName: name,
    roles: all,
    groupIds: [],
    principalKeys: principalKeysFor(all, []),
  };
}

const admin: Actor = {
  kind: "user",
  userId: "00000000-0000-7000-8000-000000000001",
  displayName: "admin",
  roles: ["REQUESTER", "ADMIN"],
  groupIds: [],
  principalKeys: principalKeysFor(["REQUESTER", "ADMIN"], []),
};

let hr: Actor; // raises the request
let maria: Actor; // the new hire's manager
let alex: Actor; // agent
let siteId: string;

beforeEach(async () => {
  await resetDb();
  await ensureSystemUsers();
  await bootstrap();
  hr = await person("hr");
  maria = await person("maria");
  alex = await person("alex", ["AGENT"]);
  siteId = (await db.site.create({ data: { name: "Celina" } })).id;
});

const newHire = (manager: string, extra: Record<string, unknown> = {}) => ({
  item: "new-employee",
  formData: {
    employeeName: "Jo Smith",
    jobTitle: "Grain merchandiser",
    manager,
    site: siteId,
    startDate: "2027-01-04",
    needsComputer: true,
    computer: "Laptop",
    needsAgVantage: false,
    ...extra,
  },
});

describe("the catalog's starting items", () => {
  it("has the spec's seven items, with forms, approvals and checklists", async () => {
    const items = await db.catalogItem.findMany({ orderBy: { sortOrder: "asc" } });
    expect(items.map((i) => i.name)).toEqual([
      "New employee setup",
      "Employee departure",
      "Password or MFA reset",
      "Software request",
      "Hardware request",
      "Folder or system access",
      "New site network setup",
    ]);
    const ne = await getCatalogItem("new-employee");
    expect(ne.fields.map((f) => f.key)).toContain("manager");
    expect(ne.approvalSteps.map((s) => s.source)).toEqual(["MANAGER"]);
    expect(ne.taskTemplates.map((t) => t.title)).toEqual(
      expect.arrayContaining(["Create the AD account", "Set up AgVantage access"]),
    );
  });
});

describe("New employee setup (acceptance criterion 3)", () => {
  it("routes to the manager on the form, then creates its checklist", async () => {
    const r = await submitRequest(hr, newHire(maria.userId));
    expect(r).toMatchObject({ key: "REQ-000001", awaitingApproval: true });
    let t = await db.ticket.findUniqueOrThrow({
      where: { id: r.id },
      include: { approvals: true, tasks: true, catalogItem: true },
    });
    expect(t).toMatchObject({
      status: "AWAITING_APPROVAL",
      title: "New employee setup: Jo Smith",
      type: "SERVICE_REQUEST",
    });
    expect(t.catalogItem?.slug).toBe("new-employee");
    expect(t.siteId).toBe(siteId);
    expect(t.descriptionText).toContain("Their manager: maria");
    expect(t.approvals).toMatchObject([{ approverId: maria.userId, status: "PENDING", step: 1 }]);
    expect(t.tasks).toEqual([]);
    // The clock waits while it waits for approval.
    expect((await db.ticketSla.findMany({ where: { ticketId: r.id } })).every((c) => c.pausedAt)).toBe(true);
    expect(await db.notification.count({ where: { userId: maria.userId, event: "approval.needed" } })).toBe(1);
    expect((await myPendingApprovals(maria)).map((a) => a.key)).toEqual(["REQ-000001"]);

    // Only Maria may decide.
    await expect(decideApproval(alex, { approvalId: t.approvals[0]!.id, decision: "APPROVED" })).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    await decideApproval(maria, { approvalId: t.approvals[0]!.id, decision: "APPROVED", via: "EMAIL" });

    t = await db.ticket.findUniqueOrThrow({
      where: { id: r.id },
      include: { approvals: true, tasks: { orderBy: { sortOrder: "asc" } }, catalogItem: true },
    });
    expect(t.status).toBe("FULFILLING");
    expect(t.approvals[0]).toMatchObject({ status: "APPROVED", decidedById: maria.userId, decidedVia: "EMAIL" });
    // AgVantage wasn't asked for, so that task isn't there.
    expect(t.tasks.map((x) => x.title)).toEqual([
      "Create the AD account",
      "Assign a Microsoft 365 license",
      "Add to groups and distribution lists",
      "Prepare the computer",
      "Send the welcome details to the manager",
    ]);
    expect((await db.ticketSla.findMany({ where: { ticketId: r.id } })).every((c) => !c.pausedAt)).toBe(true);
    await expect(
      decideApproval(maria, { approvalId: t.approvals[0]!.id, decision: "APPROVED" }),
    ).rejects.toBeInstanceOf(ConflictError);

    // Agents tick the checklist off.
    for (const task of t.tasks) await setTaskDone(alex, { taskId: task.id, done: true });
    expect(await db.ticketTask.count({ where: { ticketId: r.id, isDone: false } })).toBe(0);
    const detail = await getTicketDetail(alex, r.key);
    expect(detail.tasks.every((x) => x.isDone && x.doneBy?.name === "alex")).toBe(true);
  });

  it("a rejection closes the request with the reason, and the requester is told", async () => {
    const r = await submitRequest(hr, newHire(maria.userId));
    const a = await db.approval.findFirstOrThrow({ where: { ticketId: r.id } });
    await expect(decideApproval(maria, { approvalId: a.id, decision: "REJECTED" })).rejects.toBeInstanceOf(
      BadRequestError,
    );
    await decideApproval(maria, { approvalId: a.id, decision: "REJECTED", comment: "The role isn't approved yet." });
    const t = await db.ticket.findUniqueOrThrow({ where: { id: r.id } });
    expect(t).toMatchObject({ status: "REJECTED", resolutionNotes: "The role isn't approved yet." });
    expect(await db.notification.count({ where: { userId: hr.userId, event: "ticket.rejected" } })).toBe(1);
  });

  it("an agent can't approve or reject in the approver's place; cancelling ends the approval", async () => {
    const r = await submitRequest(hr, newHire(maria.userId));
    await expect(changeStatus(alex, { id: r.id, status: "APPROVED" })).rejects.toThrow(/approval page/);
    await expect(changeStatus(alex, { id: r.id, status: "REJECTED", resolutionNotes: "No" })).rejects.toThrow(
      /approval page/,
    );
    await changeStatus(alex, { id: r.id, status: "CANCELLED", resolutionNotes: "Duplicate of REQ-000009" });
    expect(await db.approval.findFirstOrThrow({ where: { ticketId: r.id } })).toMatchObject({ status: "CANCELLED" });
    expect(await myPendingApprovals(maria)).toEqual([]);
  });

  it("a manager asking for their own new hire doesn't approve twice", async () => {
    const r = await submitRequest(maria, newHire(maria.userId));
    expect(r.awaitingApproval).toBe(false);
    const t = await db.ticket.findUniqueOrThrow({ where: { id: r.id }, include: { approvals: true } });
    expect(t.status).toBe("FULFILLING");
    expect(t.approvals[0]).toMatchObject({ status: "APPROVED", comment: "Requested by the approver." });
  });

  it("checks the answers, field by field", async () => {
    await expect(submitRequest(hr, { item: "new-employee", formData: { employeeName: "Jo" } })).rejects.toThrow(
      /Their manager: required/,
    );
    await expect(submitRequest(hr, newHire("0193c5a1-0000-7000-8000-00000000dead"))).rejects.toThrow(/pick a person/);
  });
});

describe("who approves when there's no manager on the form (design D)", () => {
  it("the requester's manager in Entra, else the group's team lead, else anyone in the group", async () => {
    const boss = await person("boss");
    const kim = await person("kim", [], { managerId: boss.userId });
    const software = { item: "software", formData: { software: "Visio", reason: "Floor plans" } };

    const viaEntra = await submitRequest(kim, software);
    expect((await db.approval.findFirstOrThrow({ where: { ticketId: viaEntra.id } })).approverId).toBe(boss.userId);

    const sd = await db.group.findFirstOrThrow({ where: { name: "Service Desk" } });
    const noManager = await person("noboss");
    const anyone = await submitRequest(noManager, software);
    expect(await db.approval.findFirstOrThrow({ where: { ticketId: anyone.id } })).toMatchObject({
      approverId: null,
      groupId: sd.id,
    });

    await saveAssignmentGroup(admin, { id: sd.id, name: "Service Desk", teamLeadId: alex.userId });
    const lead = await submitRequest(noManager, software);
    expect((await db.approval.findFirstOrThrow({ where: { ticketId: lead.id } })).approverId).toBe(alex.userId);
  });

  it("items without approvals go straight to fulfilment", async () => {
    const r = await submitRequest(hr, {
      item: "password-reset",
      formData: { what: "Password", phone: "419-555-0100" },
    });
    const t = await db.ticket.findUniqueOrThrow({ where: { id: r.id }, include: { tasks: true } });
    expect(t.status).toBe("FULFILLING");
    expect(t.tasks).toHaveLength(2);
  });
});

describe("Admin → Catalog", () => {
  const phone = (approverId: string) => ({
    slug: "mobile-phone",
    name: "Mobile phone",
    description: "A company phone.",
    icon: "smartphone",
    fields: [
      { key: "model", label: "Model", type: "SELECT" as const, options: ["iPhone", "Android"], required: true },
      { key: "port", label: "Keep my number", type: "CHECKBOX" as const },
      { key: "oldNumber", label: "The number", type: "TEXT" as const, showIf: { field: "port", equals: true } },
    ],
    approvals: [{ source: "NAMED_USER" as const, userId: approverId }],
    tasks: [{ title: "Order the phone" }, { title: "Port the number", condition: { field: "port", equals: true } }],
  });

  it("adds an item with its form, named approver and checklist; only catalog managers may", async () => {
    await expect(saveCatalogItem(alex, phone(maria.userId))).rejects.toBeInstanceOf(ForbiddenError);
    const item = await saveCatalogItem(admin, phone(maria.userId));
    const r = await submitRequest(hr, { item: "mobile-phone", formData: { model: "iPhone", port: false } });
    expect((await db.approval.findFirstOrThrow({ where: { ticketId: r.id } })).approverId).toBe(maria.userId);
    const a = await db.approval.findFirstOrThrow({ where: { ticketId: r.id } });
    await decideApproval(maria, { approvalId: a.id, decision: "APPROVED" });
    const tasks = await db.ticketTask.findMany({ where: { ticketId: r.id } });
    expect(tasks.map((t) => t.title)).toEqual(["Order the phone"]);
    expect(await db.auditEvent.count({ where: { entityId: item.id, action: "catalog.create" } })).toBe(1);

    // Saving again rewrites the form and keeps the task templates' ids for the open requests.
    const detail = await getCatalogItem(item.id);
    const order = detail.taskTemplates[0]!;
    await saveCatalogItem(admin, {
      ...phone(maria.userId),
      id: item.id,
      fields: phone(maria.userId).fields.slice(0, 1),
      tasks: [{ id: order.id, title: "Order the phone (from the carrier)" }],
      approvals: [],
    });
    const after = await getCatalogItem(item.id);
    expect(after.fields.map((f) => f.key)).toEqual(["model"]);
    expect(after.approvalSteps).toEqual([]);
    expect(after.taskTemplates).toMatchObject([{ id: order.id, title: "Order the phone (from the carrier)" }]);
    expect((await db.ticketTask.findFirstOrThrow({ where: { ticketId: r.id } })).templateId).toBe(order.id);

    // Requested, so it can only be turned off.
    await expect(deleteCatalogItem(admin, item.id)).rejects.toBeInstanceOf(ConflictError);
  });

  it("checks the form: unique keys and web addresses, choices, conditions on earlier questions", async () => {
    const base = phone(maria.userId);
    await expect(saveCatalogItem(admin, { ...base, slug: "new-employee" })).rejects.toBeInstanceOf(ConflictError);
    await expect(
      saveCatalogItem(admin, { ...base, fields: [base.fields[0]!, { ...base.fields[1]!, key: "model" }] }),
    ).rejects.toThrow(/Two fields use the key/);
    await expect(saveCatalogItem(admin, { ...base, fields: [{ ...base.fields[0]!, options: [] }] })).rejects.toThrow(
      /needs some options/,
    );
    await expect(saveCatalogItem(admin, { ...base, fields: [base.fields[2]!, base.fields[1]!] })).rejects.toThrow(
      /only depend on a field above it/,
    );
    await expect(saveCatalogItem(admin, { ...base, approvals: [{ source: "GROUP" }] })).rejects.toThrow(
      /pick the group/,
    );
    await expect(
      saveCatalogItem(admin, { ...base, tasks: [{ title: "x", condition: { field: "nope", equals: true } }] }),
    ).rejects.toThrow(/isn't on the form/);
  });

  it("deletes an item nobody has requested", async () => {
    const item = await saveCatalogItem(admin, phone(maria.userId));
    await deleteCatalogItem(admin, item.id);
    expect(await db.catalogItem.findUnique({ where: { id: item.id } })).toBeNull();
    expect(await db.auditEvent.count({ where: { entityId: item.id, action: "catalog.delete" } })).toBe(1);
  });
});
