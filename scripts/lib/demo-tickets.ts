import { decideApproval, setTaskDone, submitRequest } from "@/features/tickets/service/catalog";
import { saveAssignmentGroup } from "@/features/tickets/service/config";
import { sweepSlaClocks } from "@/features/tickets/service/sla";
import {
  addComment,
  addTimeEntry,
  changeStatus,
  createTicket,
  linkPage,
  mergeTickets,
  rateTicket,
  updateTicket,
} from "@/features/tickets/service/tickets";
import { systemActor, type Actor } from "@/server/actor";
import { audit } from "@/server/audit";
import { db } from "@/server/db";
import { loadActor } from "@/server/load-actor";
import { logger } from "@/server/logger";
import { mutate } from "@/server/mutate";

/**
 * Demo tickets (PLAN.md §10.3.10): every status and channel, with SLA history, approvals and
 * checklists, spread over the last two weeks. Built through the services (as people would),
 * with the clock set back, so the history, SLA clocks and audit log are real. Loaded once.
 */
const MARKER = "seed.demo.tickets";
const DAY = 24 * 3600_000;

export async function seedDemoTickets(now = new Date()): Promise<number> {
  if (await db.systemState.findUnique({ where: { key: MARKER } })) return 0;

  const person = async (email: string): Promise<Actor> => {
    const u = await db.user.findUnique({ where: { email } });
    const a = u ? await loadActor(u.id) : null;
    if (!a) throw new Error(`Demo user ${email} is missing (run the docs seed first).`);
    return a;
  };
  const riley = await person("requester@ithub.test");
  const alex = await person("agent@ithub.test");
  const morgan = await person("multi@ithub.test");
  const kim = await person("km@ithub.test");
  const avery = await person("approver@ithub.test");
  const ada = await person("admin@ithub.test");
  const site = async (name: string) => (await db.site.findUnique({ where: { name } }))?.id ?? null;
  const page = async (title: string) => (await db.page.findFirst({ where: { title } }))?.id ?? null;

  // A point in time `days` ago at `hour` Eastern (13:00 UTC is 8:00 EST).
  const at = (days: number, hour: number, minute = 0) => {
    const d = new Date(now.getTime() - days * DAY);
    d.setUTCHours(hour + 5, minute, 0, 0);
    return d < now ? d : new Date(now.getTime() - 60_000);
  };

  // The Service Desk team: Morgan leads it, Alex works in it. Riley's manager is Avery.
  const desk = await db.group.findFirstOrThrow({ where: { name: "Service Desk" } });
  await saveAssignmentGroup(ada, {
    id: desk.id,
    name: desk.name,
    teamLeadId: morgan.userId,
    memberIds: [alex.userId, morgan.userId],
  });
  await mutate(systemActor(), async (tx) => {
    await tx.user.update({ where: { id: riley.userId }, data: { managerId: avery.userId } });
    await audit(tx, { action: "seed.manager", entityType: "user", entityId: riley.userId });
  });
  const celina = await site("Celina");
  const coldwater = await site("Coldwater");
  const stHenry = await site("St. Henry");
  let n = 0;

  // 1. In progress, from the portal, with a reply, an internal note, a cited KB page and time.
  {
    const t = await createTicket(
      riley,
      {
        title: "Scale ticket printer prints blank weights",
        descriptionHtml:
          "<p>The scale house printer at Celina prints tickets with the weight field blank since this morning.</p>",
        urgency: "HIGH",
        siteId: celina,
      },
      { now: at(2, 8, 12) },
    );
    await updateTicket(alex, { id: t.id, assigneeId: alex.userId, impact: "MEDIUM" }, at(2, 8, 30));
    await addComment(
      alex,
      { ticketId: t.id, bodyHtml: "<p>Looking at it now. Does it happen on every ticket, or only some?</p>" },
      { now: at(2, 8, 41) },
    );
    await addComment(
      riley,
      { ticketId: t.id, bodyHtml: "<p>Every ticket since about 7:30.</p>" },
      { now: at(2, 9, 5) },
    );
    await addComment(
      alex,
      {
        ticketId: t.id,
        bodyHtml: "<p>Matches the known error: the indicator lost its print format after the power blip.</p>",
        visibility: "INTERNAL",
      },
      { now: at(2, 9, 20) },
    );
    const kb = await page("Known error: tickets print blank weights");
    if (kb) await linkPage(alex, { ticketId: t.id, pageId: kb });
    await addTimeEntry(alex, {
      ticketId: t.id,
      minutes: 35,
      note: "Remote session to the scale PC",
      workedOn: at(2, 9).toISOString().slice(0, 10),
    });
    n++;

    // 2. A duplicate of it, merged.
    const dup = await createTicket(
      riley,
      { title: "Scale tickets have no weight on them", urgency: "HIGH", siteId: celina },
      { now: at(2, 9, 2) },
    );
    await mergeTickets(alex, { targetId: t.id, sourceIds: [dup.id] }, at(2, 9, 25));
    n++;
  }

  // 3. By email, pending on the requester (the SLA clock paused).
  {
    const t = await createTicket(
      systemActor(),
      {
        title: "VPN drops every few minutes from home",
        descriptionHtml: "<p>FortiClient connects, then drops after 3–5 minutes. Started this week.</p>",
        requesterId: riley.userId,
      },
      { channel: "EMAIL", requesterId: riley.userId, now: at(3, 19, 40) },
    );
    await updateTicket(alex, { id: t.id, assigneeId: alex.userId }, at(2, 8, 5));
    await addComment(
      alex,
      { ticketId: t.id, bodyHtml: "<p>Which FortiClient version is it, and are you on Wi-Fi or cable at home?</p>" },
      { now: at(2, 8, 10) },
    );
    await changeStatus(alex, { id: t.id, status: "PENDING", pendingReason: "USER" }, at(2, 8, 11));
    n++;
  }

  // 4. A phone call solved on the spot (quick-create, resolved on first contact).
  await createTicket(
    alex,
    {
      title: "Outlook asks for the password again and again",
      requesterId: kim.userId,
      channel: "PHONE",
      urgency: "MEDIUM",
      resolvedOnFirstContact: {
        code: "Configuration change",
        notes: "Cleared the cached credentials in Credential Manager; signed in again.",
      },
    },
    { now: at(1, 10, 15) },
  );
  n++;

  // 5. P2 that breached its response SLA (nobody picked it up).
  {
    const t = await createTicket(
      riley,
      {
        title: "AgVantage very slow at Coldwater",
        descriptionHtml: "<p>Every screen takes 30+ seconds. Others at the site too.</p>",
        urgency: "HIGH",
        siteId: coldwater,
      },
      { now: at(4, 9) },
    );
    await updateTicket(morgan, { id: t.id, impact: "HIGH" }, at(4, 9, 5));
    n++;
  }

  // 6. A major incident, resolved by the vendor, rated.
  {
    const t = await createTicket(
      alex,
      {
        title: "Email is down for everyone",
        requesterId: alex.userId,
        channel: "PHONE",
        urgency: "HIGH",
        impact: "HIGH",
      },
      { now: at(6, 7, 50) },
    );
    await updateTicket(alex, { id: t.id, isMajorIncident: true, assigneeId: morgan.userId }, at(6, 7, 52));
    await addComment(
      morgan,
      {
        ticketId: t.id,
        bodyHtml: "<p>Microsoft confirms an Exchange Online outage (EX1234567). Following it.</p>",
        visibility: "INTERNAL",
      },
      { now: at(6, 8, 10) },
    );
    await changeStatus(
      morgan,
      {
        id: t.id,
        status: "RESOLVED",
        resolutionCode: "Fixed by vendor",
        resolutionNotes: "Microsoft fixed the Exchange Online outage at 9:40.",
      },
      at(6, 9, 45),
    );
    await changeStatus(morgan, { id: t.id, status: "CLOSED" }, at(3, 9));
    n++;
  }

  // 7. Resolved, closed and rated 5 stars.
  {
    const t = await createTicket(
      riley,
      { title: "Printer on floor 2 jams on every job", urgency: "MEDIUM", siteId: celina },
      { now: at(9, 13) },
    );
    await updateTicket(alex, { id: t.id, assigneeId: alex.userId }, at(9, 13, 20));
    await addComment(
      alex,
      { ticketId: t.id, bodyHtml: "<p>On my way with a new pickup roller.</p>" },
      { now: at(9, 13, 25) },
    );
    await changeStatus(
      alex,
      {
        id: t.id,
        status: "RESOLVED",
        resolutionCode: "Hardware replaced",
        resolutionNotes: "Replaced the tray 2 pickup roller.",
      },
      at(9, 14, 30),
    );
    await rateTicket(riley, { ticketId: t.id, score: 5, comment: "Quick, thanks!" }, at(9, 15));
    await changeStatus(alex, { id: t.id, status: "CLOSED" }, at(5, 9));
    n++;
  }

  // 8. New today, unassigned, from the portal.
  await createTicket(
    riley,
    {
      title: "Second monitor flickers",
      descriptionHtml: "<p>The left monitor flickers when the dock wakes up.</p>",
      urgency: "LOW",
      siteId: celina,
    },
    { now: at(0, 7, 45) },
  );
  n++;

  // 9. Walk-up, in progress with Morgan.
  {
    const t = await createTicket(
      morgan,
      {
        title: "Wi-Fi drops in the St. Henry mill office",
        requesterId: riley.userId,
        channel: "WALK_UP",
        urgency: "MEDIUM",
        siteId: stHenry,
      },
      { now: at(1, 11) },
    );
    await updateTicket(morgan, { id: t.id, assigneeId: morgan.userId }, at(1, 11, 1));
    await changeStatus(morgan, { id: t.id, status: "IN_PROGRESS" }, at(1, 11, 2));
    n++;
  }

  // 10. Resolved, then the requester said it's back: reopened.
  {
    const t = await createTicket(
      riley,
      { title: "Laptop battery drains overnight", urgency: "LOW" },
      { now: at(8, 10) },
    );
    await updateTicket(alex, { id: t.id, assigneeId: alex.userId }, at(8, 10, 30));
    await changeStatus(
      alex,
      {
        id: t.id,
        status: "RESOLVED",
        resolutionCode: "Configuration change",
        resolutionNotes: "Turned off Modern Standby network access.",
      },
      at(7, 9),
    );
    await addComment(
      riley,
      { ticketId: t.id, bodyHtml: "<p>It happened again last night, 100% to 12%.</p>" },
      { now: at(5, 8) },
    );
    n++;
  }

  // Catalog requests: waiting for approval, being fulfilled, done, rejected.
  const newHire = (name: string, extra: Record<string, unknown> = {}) => ({
    item: "new-employee",
    formData: {
      employeeName: name,
      jobTitle: "Grain merchandiser",
      manager: avery.userId,
      site: coldwater,
      startDate: new Date(now.getTime() + 14 * DAY).toISOString().slice(0, 10),
      needsComputer: true,
      computer: "Laptop",
      needsAgVantage: true,
      ...extra,
    },
  });

  // 11. Waiting for the manager.
  await submitRequest(riley, newHire("Jo Smith"), at(1, 14));
  n++;

  // 12. Approved, checklist half done.
  {
    const r = await submitRequest(riley, newHire("Pat Lee", { needsAgVantage: false }), at(5, 10));
    const a = await db.approval.findFirstOrThrow({ where: { ticketId: r.id } });
    await decideApproval(
      avery,
      { approvalId: a.id, decision: "APPROVED", comment: "Starts Monday.", via: "EMAIL" },
      at(5, 13),
    );
    await updateTicket(alex, { id: r.id, assigneeId: alex.userId }, at(5, 13, 30));
    const tasks = await db.ticketTask.findMany({ where: { ticketId: r.id }, orderBy: { sortOrder: "asc" } });
    for (const task of tasks.slice(0, 2)) await setTaskDone(alex, { taskId: task.id, done: true }, at(4, 9));
    n++;
  }

  // 13. A password reset, fulfilled (no approval needed).
  {
    const r = await submitRequest(
      kim,
      { item: "password-reset", formData: { what: "Authenticator (MFA)", phone: "419-555-0142" } },
      at(3, 8, 5),
    );
    for (const task of await db.ticketTask.findMany({ where: { ticketId: r.id } }))
      await setTaskDone(alex, { taskId: task.id, done: true }, at(3, 8, 20));
    await changeStatus(
      alex,
      { id: r.id, status: "FULFILLED", resolutionNotes: "New phone registered in the Authenticator app." },
      at(3, 8, 25),
    );
    n++;
  }

  // 14. A software request the manager turned down.
  {
    const r = await submitRequest(
      riley,
      { item: "software", formData: { software: "Adobe Acrobat Pro", reason: "Editing contract PDFs" } },
      at(6, 15),
    );
    const a = await db.approval.findFirstOrThrow({ where: { ticketId: r.id } });
    await decideApproval(
      avery,
      { approvalId: a.id, decision: "REJECTED", comment: "Use the shared Acrobat on the contracts PC instead." },
      at(5, 9),
    );
    n++;
  }

  // SLA warnings and breaches as the worker would have found them.
  await sweepSlaClocks(now);

  await mutate(systemActor(), async (tx) => {
    await tx.systemState.create({ data: { key: MARKER, value: { at: now.toISOString(), tickets: n } } });
    await audit(tx, { action: "seed.tickets", entityType: "system", after: { tickets: n } });
  });
  logger.info({ tickets: n }, "demo tickets loaded");
  return n;
}
