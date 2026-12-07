import { TENANT_ID, USERS } from "../../docker/dev/oidc/users.mjs";
import { defaultServiceUrl } from "@/features/integrations/teams/cloud";
import { savePersonalRef, saveTeamChannels } from "@/features/integrations/teams/conversations";
import { noteTeamsUse } from "@/features/integrations/teams/people";
import { BUSINESS_TZ } from "@/lib/format";
import { toLocalInput } from "@/features/tickets/change-rules";
import { decideApproval } from "@/features/tickets/service/catalog";
import { saveBlackoutWindow, saveChangeSettings, saveStandardTemplate } from "@/features/tickets/service/change-config";
import { saveChange } from "@/features/tickets/service/changes";
import { createProblem, markKnownError, updateProblemDetails } from "@/features/tickets/service/problems";
import { ticketKey } from "@/features/tickets/state-machines";
import { addComment, changeStatus, linkTickets } from "@/features/tickets/service/tickets";
import type { ChangeInput } from "@/features/tickets/schemas";
import type { Actor } from "@/server/actor";
import { systemActor } from "@/server/actor";
import { audit } from "@/server/audit";
import { db } from "@/server/db";
import { loadActor } from "@/server/load-actor";
import { logger } from "@/server/logger";
import { mutate } from "@/server/mutate";
import { setSetting } from "@/server/settings";

/**
 * Phase 4 demo data (PLAN.md §13.3.8): problems (one a known error with its KB page), changes
 * across the calendar (closed, backed out, in review, scheduled, waiting for approval, a draft),
 * Standard templates, a blocking blackout window, and the Teams stand-in's people and channels.
 * Built through the services, as people would, with the clock set back where it matters. Loaded once.
 *
 * Teams stays off: an Admin turns it on in Admin → Teams with the stand-in's bot (see README),
 * and then the seeded people and channels are already there.
 */
const MARKER = "seed.demo.itil";
const DAY = 24 * 3600_000;

/** "YYYY-MM-DDTHH:MM" in the business time zone, `days` from `now` at `hour`:`minute` local time. */
function localAt(now: Date, days: number, hour: number, minute = 0): string {
  const date = toLocalInput(new Date(now.getTime() + days * DAY), BUSINESS_TZ).slice(0, 10);
  return `${date}T${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

const LOW = { reach: 0, service: 0, familiar: 0, tested: 0, backout: 0 };
const MEDIUM = { reach: 1, service: 1, familiar: 1, tested: 1, backout: 1 };

export async function seedDemoItil(now = new Date()): Promise<{ problems: number; changes: number }> {
  if (await db.systemState.findUnique({ where: { key: MARKER } })) return { problems: 0, changes: 0 };

  const person = async (email: string): Promise<Actor> => {
    const u = await db.user.findUnique({ where: { email } });
    const a = u ? await loadActor(u.id) : null;
    if (!a) throw new Error(`Demo user ${email} is missing (run the docs seed first).`);
    return a;
  };
  const alex = await person("agent@ithub.test");
  const morgan = await person("multi@ithub.test");
  const sam = await person("secagent@ithub.test");
  const ada = await person("admin@ithub.test");
  const incident = async (title: string) =>
    db.ticket.findFirst({ where: { title, type: "INCIDENT", deletedAt: null }, orderBy: { createdAt: "asc" } });
  const service = async (name: string) => (await db.service.findUnique({ where: { name } }))?.id;
  const site = async (name: string) => (await db.site.findUnique({ where: { name } }))?.id;
  const ids = (...xs: Array<string | undefined>) => xs.filter((x): x is string => !!x);
  const at = (days: number, hour: number, minute = 0) => {
    const d = new Date(now.getTime() - days * DAY);
    d.setUTCHours(hour + 5, minute, 0, 0); // Eastern, near enough for a demo
    return d < now ? d : new Date(now.getTime() - 60_000);
  };

  // ── Change settings: IT-Security approves; the Standard changes; the month-end close.
  const security = await db.group.findFirst({ where: { name: "IT-Security" } });
  await saveChangeSettings(ada, { approvalGroupId: security?.id ?? "" });
  const [printers, email, network, agvantage, computers, accounts] = await Promise.all(
    ["Printers", "Email/M365", "Network/Internet", "AgVantage", "Computers", "Accounts and access"].map(service),
  );
  const spooler = await saveStandardTemplate(ada, {
    name: "Restart a print spooler",
    description: "When print jobs are stuck on a site's print server.",
    title: "Restart the print spooler",
    reason: "Print jobs are stuck in the queue.",
    impact: "Printing at the site pauses for a minute or two.",
    implementationPlan: "Restart the Print Spooler service on the print server, then clear stuck jobs.",
    testPlan: "Print a test page from a PC at the site.",
    backoutPlan: "Nothing to undo: the service comes back on its own.",
    serviceIds: ids(printers),
    tasks: ["Tell the site lead", "Restart the spooler", "Print a test page"],
  });
  await saveStandardTemplate(ada, {
    name: "Add someone to a shared mailbox",
    description: "Full access and send-as, after the mailbox owner agrees.",
    title: "Add a person to a shared mailbox",
    reason: "The mailbox owner asked for them to be added.",
    implementationPlan: "Add Full Access and Send As in Exchange admin; it shows in Outlook within an hour.",
    testPlan: "They open the mailbox in Outlook.",
    backoutPlan: "Remove the permissions.",
    serviceIds: ids(email),
    tasks: ["Owner's OK in the ticket", "Add the permissions", "Confirm with the person"],
  });
  await saveStandardTemplate(ada, {
    name: "Replace a desk phone",
    title: "Replace a desk phone",
    reason: "The phone is broken.",
    implementationPlan: "Swap the handset, move the extension to the new MAC address.",
    testPlan: "Call in and out.",
    backoutPlan: "Put the old phone back.",
    serviceIds: ids(await service("Phones")),
    tasks: ["Move the extension", "Swap the phone", "Test call"],
  });
  await saveBlackoutWindow(ada, {
    name: "Month-end close",
    startsAt: localAt(now, 20, 0),
    endsAt: localAt(now, 22, 23, 59),
    blocking: true,
    reason: "Finance closes the books: no changes to AgVantage, email or the network.",
    serviceIds: ids(agvantage, email, network),
  });

  // ── Changes, from last week to next month. Alex raises and implements; Sam approves.
  let changes = 0;
  const raise = async (by: Actor, input: ChangeInput) => {
    changes++;
    return saveChange(by, { assigneeId: by.userId, ...input });
  };
  const approve = async (changeId: string, when: Date, comment?: string) => {
    const a = await db.approval.findFirstOrThrow({ where: { ticketId: changeId, status: "PENDING" } });
    await decideApproval(sam, { approvalId: a.id, decision: "APPROVED", comment: comment ?? null }, when);
  };
  const celina = await site("Celina");
  const coldwater = await site("Coldwater");
  const stHenry = await site("St. Henry");

  // 1. Done: a firewall update last week.
  {
    const c = await raise(alex, {
      title: "Update the Celina firewall firmware",
      reason: "The vendor fixed a VPN memory leak in the new firmware.",
      riskAnswers: LOW,
      impact: "Celina's internet and VPN drop for about five minutes during the reboot.",
      implementationPlan: "Back up the config, upload the firmware, reboot in the window.",
      testPlan: "Browse from a Celina PC and connect to the VPN from outside.",
      backoutPlan: "Boot the previous firmware image from the second partition.",
      plannedStart: localAt(now, -9, 21),
      plannedEnd: localAt(now, -9, 22),
      serviceIds: ids(network),
      siteIds: ids(celina),
    });
    await changeStatus(alex, { id: c.id, status: "AWAITING_APPROVAL" }, at(12, 10));
    await approve(c.id, at(11, 9), "Fine for the evening.");
    await changeStatus(alex, { id: c.id, status: "IMPLEMENTING" }, at(9, 21, 4));
    await changeStatus(alex, { id: c.id, status: "CLOSED" }, at(9, 21, 48));
  }

  // 2. Backed out: AgVantage reports on the new SQL server.
  {
    const c = await raise(alex, {
      title: "Move AgVantage reports to the new SQL server",
      reason: "The old server is out of support, and month-end reports take an hour.",
      riskAnswers: MEDIUM,
      impact: "AgVantage reports are unavailable for the evening.",
      implementationPlan: "Restore the reports database on the new server, repoint the report service.",
      testPlan: "Run the daily grain position report at two sites.",
      backoutPlan: "Point the report service back at the old server.",
      plannedStart: localAt(now, -5, 19),
      plannedEnd: localAt(now, -5, 21),
      serviceIds: ids(agvantage),
    });
    await changeStatus(alex, { id: c.id, status: "AWAITING_APPROVAL" }, at(7, 11));
    await approve(c.id, at(6, 14));
    await changeStatus(alex, { id: c.id, status: "IMPLEMENTING" }, at(5, 19, 2));
    await changeStatus(
      alex,
      {
        id: c.id,
        status: "BACKED_OUT",
        resolutionNotes:
          "Reports timed out on the new server (a missing index). Pointed them back; trying again next week.",
      },
      at(5, 20, 35),
    );
  }

  // 3. An emergency change yesterday, waiting for its review.
  {
    const c = await raise(morgan, {
      changeType: "EMERGENCY",
      title: "Replace the failed Coldwater core switch",
      reason: "The core switch failed; Coldwater is offline.",
      riskAnswers: MEDIUM,
      impact: "Coldwater is already down.",
      implementationPlan: "Install the spare switch from Celina and restore the saved config.",
      testPlan: "Scale house, office PCs and Wi-Fi at Coldwater.",
      backoutPlan: "None needed: the site is down without it.",
      plannedStart: localAt(now, -1, 7),
      plannedEnd: localAt(now, -1, 10),
      serviceIds: ids(network),
      siteIds: ids(coldwater),
    });
    await changeStatus(morgan, { id: c.id, status: "AWAITING_APPROVAL" }, at(1, 6, 40));
    await approve(c.id, at(1, 6, 52), "Go.");
    await changeStatus(morgan, { id: c.id, status: "IMPLEMENTING" }, at(1, 7, 5));
    await changeStatus(morgan, { id: c.id, status: "REVIEW" }, at(1, 9, 40));
  }

  // 4. A Standard change in two days, straight onto the calendar.
  {
    const c = await raise(alex, {
      changeType: "STANDARD",
      templateId: spooler.id,
      title: "Restart the print spooler at Celina",
      reason: "Print jobs are stuck in the queue at the Celina office.",
      // The change form fills these from the template.
      impact: "Printing at the site pauses for a minute or two.",
      implementationPlan: "Restart the Print Spooler service on the print server, then clear stuck jobs.",
      testPlan: "Print a test page from a PC at the site.",
      backoutPlan: "Nothing to undo: the service comes back on its own.",
      plannedStart: localAt(now, 2, 7),
      plannedEnd: localAt(now, 2, 7, 30),
      serviceIds: ids(printers),
      siteIds: ids(celina),
    });
    await changeStatus(alex, { id: c.id, status: "SCHEDULED" });
  }

  // 5. Approved and scheduled for next week.
  {
    const c = await raise(alex, {
      title: "Install the monthly Windows updates on the file servers",
      reason: "This month's security updates.",
      riskAnswers: LOW,
      impact: "The S: drive is unavailable for 15 minutes per server.",
      implementationPlan: "Snapshot, install the updates, reboot one server at a time.",
      testPlan: "Open a file on the S: drive from each site.",
      backoutPlan: "Restore the snapshot.",
      plannedStart: localAt(now, 7, 22),
      plannedEnd: localAt(now, 7, 23, 30),
      serviceIds: ids(computers),
    });
    await changeStatus(alex, { id: c.id, status: "AWAITING_APPROVAL" }, at(1, 10));
    await approve(c.id, at(0, 8, 15));
  }

  // 6. Waiting for approval (Sam's, in the browser or in Teams); an incident waits on it.
  {
    const c = await raise(alex, {
      title: "Replace the Wi-Fi access points in the St. Henry mill office",
      reason: "The old access points drop clients when the mill is running.",
      riskAnswers: MEDIUM,
      impact: "Wi-Fi in the mill office is off for about an hour.",
      implementationPlan: "Mount the new access points, adopt them in the controller, remove the old ones.",
      testPlan: "Walk the office with a laptop and a scanner gun.",
      backoutPlan: "Remount the old access points.",
      plannedStart: localAt(now, 10, 18),
      plannedEnd: localAt(now, 10, 20),
      serviceIds: ids(network),
      siteIds: ids(stHenry),
    });
    await changeStatus(alex, { id: c.id, status: "AWAITING_APPROVAL" });
    const wifi = await incident("Wi-Fi drops in the St. Henry mill office");
    if (wifi && !["RESOLVED", "CLOSED"].includes(wifi.status)) {
      const key = ticketKey(await db.ticket.findUniqueOrThrow({ where: { id: c.id } }));
      await changeStatus(morgan, { id: wifi.id, status: "PENDING", pendingReason: "CHANGE", pendingOn: key });
    }
  }

  // 7. A draft, not ready to send.
  await raise(alex, {
    title: "Retire the old fax server",
    reason: "Everyone has moved to the e-fax service.",
    riskAnswers: LOW,
    implementationPlan: "Turn it off for two weeks, then remove it.",
    serviceIds: ids(accounts),
  });

  // ── Problems.
  let problems = 0;
  // 1. A known error, with its page in the Known errors book.
  const vpn = await incident("VPN drops every few minutes from home");
  if (vpn) {
    const p = await createProblem(alex, {
      incidentIds: [vpn.id],
      title: "VPN drops for people on the old VPN client",
    });
    await updateProblemDetails(alex, {
      id: p.id,
      rootCause:
        "The old VPN client (version 9.x) renegotiates every 10 minutes, and home routers with SIP ALG turned on drop the tunnel when it does.",
      workaround: "Update the VPN client to version 10 from Software Center, or turn off SIP ALG on the home router.",
    });
    await changeStatus(alex, { id: p.id, status: "INVESTIGATING" });
    // Morgan is also a Knowledge Manager: the page is published (an agent's would go to review).
    await markKnownError(morgan, { id: p.id });
    problems++;
  }

  // 2. Under investigation, linked to the scale printer incidents.
  const scale = await incident("Scale ticket printer prints blank weights");
  if (scale) {
    const p = await createProblem(morgan, {
      incidentIds: [scale.id],
      title: "Scale printers lose their print format after a power blip",
    });
    await changeStatus(morgan, { id: p.id, status: "INVESTIGATING" });
    await updateProblemDetails(morgan, {
      id: p.id,
      rootCause: "",
      workaround: "Reload the print format from the indicator's setup menu (see the scale house runbook).",
    });
    await addComment(morgan, {
      ticketId: p.id,
      bodyHtml: "<p>Asked the scale vendor whether a UPS on the indicator would stop it. Waiting to hear back.</p>",
      visibility: "INTERNAL",
    });
    problems++;
  }

  // 3. Resolved: the email outage, fixed for good by a change.
  const outage = await incident("Email is down for everyone");
  if (outage) {
    const p = await createProblem(alex, {
      incidentIds: [outage.id],
      title: "Email outage: the mail relay's certificate expired",
    });
    await updateProblemDetails(alex, {
      id: p.id,
      rootCause: "The relay's TLS certificate expired; Microsoft 365 refused its connections.",
      workaround: "",
    });
    await changeStatus(alex, { id: p.id, status: "INVESTIGATING" });
    // The fix: a Normal change, done two days ago.
    const fix = await raise(alex, {
      title: "Renew the mail relay's certificate automatically",
      reason: "So the relay's certificate can't expire again (the email outage's root cause).",
      riskAnswers: LOW,
      impact: "Outgoing mail from scanners and line-of-business systems queues for a few minutes.",
      implementationPlan:
        "Install the ACME client on the relay, issue the certificate, add the renewal job and the alert.",
      testPlan: "Send a test message from a scanner; check the certificate's dates.",
      backoutPlan: "Put the previous certificate back.",
      plannedStart: localAt(now, -2, 17),
      plannedEnd: localAt(now, -2, 18),
      serviceIds: ids(email),
    });
    await changeStatus(alex, { id: fix.id, status: "AWAITING_APPROVAL" }, at(3, 11));
    await approve(fix.id, at(3, 13));
    await changeStatus(alex, { id: fix.id, status: "IMPLEMENTING" }, at(2, 17, 1));
    await changeStatus(alex, { id: fix.id, status: "CLOSED" }, at(2, 17, 40));
    await linkTickets(alex, { fromId: p.id, to: fix.id, kind: "RELATED" });
    await changeStatus(alex, {
      id: p.id,
      status: "RESOLVED",
      resolutionCode: "Fixed",
      resolutionNotes: "The relay now renews its certificate automatically, with an alert 21 days before it expires.",
    });
    problems++;
  }
  // ── Teams: the stand-in's people and teams, as if the app were installed (Teams stays off).
  const serviceUrl = defaultServiceUrl(process.env.TEAMS_CLOUD_URL || "http://localhost:4900");
  for (const email of ["requester@ithub.test", "approver@ithub.test", "secagent@ithub.test", "agent@ithub.test"]) {
    const u = await db.user.findUnique({ where: { email }, select: { id: true } });
    const oid = USERS[email as keyof typeof USERS].oid;
    if (!u) continue;
    await savePersonalRef(u.id, {
      serviceUrl,
      conversationId: `a:chat-${oid}`,
      tenantId: TENANT_ID,
      teamsUserId: `29:${oid}`,
    });
  }
  const riley = await db.user.findUnique({ where: { email: "requester@ithub.test" }, select: { id: true } });
  if (riley) await noteTeamsUse(riley.id);
  await saveTeamChannels(
    { teamId: "19:it-department@thread.tacv2", teamName: "IT Department", serviceUrl, tenantId: TENANT_ID },
    [{ id: "19:it-department@thread.tacv2" }, { id: "19:it-alerts@thread.tacv2", name: "IT alerts" }],
  );
  await saveTeamChannels(
    { teamId: "19:mercer-landmark@thread.tacv2", teamName: "Mercer Landmark", serviceUrl, tenantId: TENANT_ID },
    [{ id: "19:mercer-landmark@thread.tacv2" }, { id: "19:announcements@thread.tacv2", name: "Announcements" }],
  );
  await setSetting(ada, "teams.itChannel", "19:it-alerts@thread.tacv2");
  await setSetting(ada, "teams.announcementsChannel", "19:announcements@thread.tacv2");

  await mutate(systemActor(), async (tx) => {
    await tx.systemState.create({ data: { key: MARKER, value: { at: now.toISOString(), problems, changes } } });
    await audit(tx, { action: "seed.demo.itil", entityType: "system", after: { problems, changes } });
  });
  logger.info({ problems, changes }, "demo problems, changes and Teams data loaded");
  return { problems, changes };
}
