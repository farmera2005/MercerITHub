import { systemActor } from "@/server/actor";
import { audit } from "@/server/audit";
import { mutate } from "@/server/mutate";

/**
 * Demo AI data (PLAN.md §12.3.10): an evaluation set over the demo docs, worded the way people
 * ask (not the page titles), a few past tickets with how they were fixed, questions for the Doc
 * gaps report, and a month of call-log history for the usage page. The evaluation also runs in
 * CI on this set against the AI stand-ins, as a regression check.
 */

/** Questions and the page (by title) that answers each. None are about Sensitive pages. */
export const DEMO_EVAL_QUESTIONS: Array<{ question: string; page: string }> = [
  { question: "How do I safely take a VMware host down to patch it?", page: "Put an ESXi host into maintenance mode" },
  {
    question: "vMotion keeps timing out partway through, what do I do?",
    page: "Known error: vMotion fails at 21% with a timeout",
  },
  { question: "When do Windows servers get their updates each month?", page: "Monthly Windows patching" },
  {
    question: "What's the naming convention for a new server and which subnet does it go in?",
    page: "Server naming and IP plan",
  },
  {
    question: "Someone overwrote a spreadsheet on the file server yesterday, can we get it back?",
    page: "Restore a file from a Veeam backup",
  },
  { question: "How often do we prove that backups can actually be restored?", page: "Quarterly restore test" },
  { question: "How do I open a port on the firewall for a vendor?", page: "Add a firewall rule" },
  {
    question: "After updating the FortiGate a branch has no internet at all",
    page: "Known error: branch loses internet after a firmware upgrade",
  },
  {
    question: "How does someone working from home get to the file shares?",
    page: "Set up FortiClient VPN on a laptop",
  },
  {
    question: "The VPN client hangs at 98 percent and then disconnects",
    page: "Known error: FortiClient stuck at 98%",
  },
  { question: "A network switch at a location died, how do we swap it?", page: "Replace a failed Meraki switch" },
  { question: "Which wireless network should a visitor's phone join?", page: "Wi-Fi networks and who uses them" },
  {
    question: "Agvance says it can't reach the database at one branch",
    page: "Known error: 'Unable to connect to database' at a branch",
  },
  { question: "How do I roll out a new version of the ag accounting software?", page: "Install an Agvance update" },
  {
    question: "The truck scale PC stopped reading weights, what's the first thing to try?",
    page: "Restart CompuWeigh",
  },
  { question: "Scale tickets come out with the weight fields empty", page: "Known error: tickets print blank weights" },
  { question: "What should be checked before the grain harvest starts?", page: "Harvest readiness checklist" },
  { question: "The grain sales team wants one inbox they all share", page: "Create a shared mailbox" },
  { question: "I deleted a file from my OneDrive last week, is it gone?", page: "Recover a deleted OneDrive file" },
  { question: "Someone got a new phone and can't approve sign-in prompts anymore", page: "Reset MFA for a user" },
  { question: "What accounts and access does a new hire need on day one?", page: "New employee account setup" },
  { question: "What do I do when a user reports a suspicious email?", page: "Phishing email response" },
  { question: "Who do I call after hours when something big breaks?", page: "IT on-call and escalation" },
  { question: "I forgot my password, how do I change it myself?", page: "Reset your password" },
  { question: "How do I get my laptop on the wireless at another location?", page: "Connect to Wi-Fi at any location" },
  { question: "How do I scan a document and send it to myself?", page: "Scan to email" },
  { question: "C drive almost full alert on a server", page: "Known error: server disk space alert on C:" },
  {
    question: "Nightly backup failed for one VM saying snapshot couldn't be created",
    page: "Known error: Veeam job fails with 'Failed to create VM snapshot'",
  },
  {
    question: "A new accountant needs the ag software, how do I give them access?",
    page: "Give a user access to Agvance",
  },
  {
    question: "Outlook keeps popping up asking me to sign in again",
    page: "Known error: Outlook keeps asking for a password",
  },
  { question: "How do I get work email on my iPhone?", page: "Set up work email on a phone" },
  { question: "Someone is leaving Friday, what do we turn off and when?", page: "Offboard a departing employee" },
];

/** Drafted questions waiting for review (as "Draft questions" leaves them). */
export const DEMO_EVAL_DRAFTS: Array<{ question: string; page: string }> = [
  { question: "How do I add a printer at my desk?", page: "Add a printer" },
  { question: "What's the voicemail PIN setup on the desk phone?", page: "Set up voicemail on your desk phone" },
  { question: "The power went out at a branch, what do I do with the equipment?", page: "Power outage at a branch" },
];

/** Past tickets with how they were fixed (as from the CSV upload). */
export const DEMO_EVAL_TICKETS: Array<{
  title: string;
  description: string;
  resolution: string;
  page?: string;
  ref: string;
}> = [
  {
    title: "Scale house printer prints tickets with no weights",
    description: "Coldwater scale house: tickets come out but gross and tare are blank. Screen shows the weight fine.",
    resolution: "Reselected the CW ticket paper size in the printer driver and reprinted.",
    page: "Known error: tickets print blank weights",
    ref: "T-1042",
  },
  {
    title: "Can't get to Agvance from Bryan branch",
    description: "Agvance opens then says unable to connect to database. Celina users are fine.",
    resolution: "Branch tunnel was down; restarted the IPsec tunnel on the branch FortiGate.",
    page: "Known error: 'Unable to connect to database' at a branch",
    ref: "T-1057",
  },
  {
    title: "VPN stuck connecting from home",
    description: "FortiClient sits at connecting 98% then drops. Works on hotspot.",
    resolution: "Changed the VPN to use TCP 443 on the home network; connected.",
    page: "Known error: FortiClient stuck at 98%",
    ref: "T-1063",
  },
  {
    title: "New phone, can't approve Microsoft sign in",
    description: "User replaced their phone and the Authenticator approvals go to the old one.",
    resolution: "Verified by callback, required re-registration of MFA in Entra, user set up the new phone.",
    page: "Reset MFA for a user",
    ref: "T-1071",
  },
  {
    title: "Outlook asking for password over and over",
    description: "After changing password this morning Outlook keeps showing need password.",
    resolution: "Cleared cached credentials in Credential Manager and signed in again.",
    page: "Known error: Outlook keeps asking for a password",
    ref: "T-1080",
  },
  {
    title: "Grain sales needs a shared inbox",
    description: "Manager asked for grainsales@ for the four people on the desk.",
    resolution: "Created the shared mailbox and added the members.",
    page: "Create a shared mailbox",
    ref: "T-1088",
  },
  {
    title: "File deleted from the S drive",
    description: "Budget workbook on the finance share was overwritten Tuesday afternoon.",
    resolution: "Restored Monday night's copy from the Veeam backup next to the original.",
    page: "Restore a file from a Veeam backup",
    ref: "T-1093",
  },
  {
    title: "Backup failed for AGV01",
    description: "Veeam email: failed to create VM snapshot for AGV01. Other VMs fine.",
    resolution: "Consolidated the VM's disks in vCenter and re-ran the job.",
    page: "Known error: Veeam job fails with 'Failed to create VM snapshot'",
    ref: "T-1101",
  },
  {
    title: "Monitor flickers on the dock",
    description: "Second monitor flickers when docked. Tried another cable.",
    resolution: "Replaced the dock; firmware was too old to update.",
    ref: "T-1110",
  },
];

/** Questions Ask couldn't answer, and one marked not helpful: they show on Doc gaps. */
const DEMO_GAPS = [
  { question: "How do I set up the label printer in the seed warehouse?", lowConfidence: true },
  { question: "label printer seed warehouse setup?", lowConfidence: true },
  { question: "What's the guest Wi-Fi password at the Bryan office?", lowConfidence: true },
  { question: "How do I move a scale ticket to a different customer after it printed?", notHelpful: true },
];

/** Typical daily call-log volume per feature for the usage page (model, calls, cost each). */
const DEMO_USAGE: Array<{
  feature: "ASK" | "TRIAGE" | "EMBEDDING" | "RECOMMENDATION" | "SUMMARY";
  model: string;
  provider: "ANTHROPIC" | "VOYAGE";
  perDay: number;
  cost: number;
  ms: number;
}> = [
  { feature: "ASK", model: "claude-sonnet-5-5", provider: "ANTHROPIC", perDay: 30, cost: 0.012, ms: 4200 },
  { feature: "TRIAGE", model: "claude-haiku-5-5", provider: "ANTHROPIC", perDay: 22, cost: 0.0006, ms: 1900 },
  { feature: "RECOMMENDATION", model: "claude-sonnet-5-5", provider: "ANTHROPIC", perDay: 6, cost: 0.02, ms: 9000 },
  { feature: "SUMMARY", model: "claude-haiku-5-5", provider: "ANTHROPIC", perDay: 3, cost: 0.0008, ms: 2500 },
  { feature: "EMBEDDING", model: "voyage-3.5", provider: "VOYAGE", perDay: 60, cost: 0.00002, ms: 300 },
];

export async function seedDemoAi(
  pageIds: Map<string, string>,
  userIds: { km: string; agent: string },
  now = new Date(),
) {
  const page = (title: string) => {
    const id = pageIds.get(title);
    if (!id) throw new Error(`Demo evaluation: no page "${title}"`);
    return id;
  };
  await mutate(systemActor(), async (tx) => {
    await tx.evalQuestion.createMany({
      data: [
        ...DEMO_EVAL_QUESTIONS.map((q) => ({
          question: q.question,
          expectedPageId: page(q.page),
          status: "KEPT" as const,
          source: "AI" as const,
          createdById: userIds.km,
          reviewedById: userIds.km,
          reviewedAt: now,
        })),
        ...DEMO_EVAL_DRAFTS.map((q) => ({
          question: q.question,
          expectedPageId: page(q.page),
          status: "DRAFT" as const,
          source: "AI" as const,
          createdById: userIds.km,
        })),
      ],
    });
    await tx.evalTicket.createMany({
      data: DEMO_EVAL_TICKETS.map((t) => ({
        title: t.title,
        description: t.description,
        resolution: t.resolution,
        expectedPageId: t.page ? page(t.page) : null,
        externalRef: t.ref,
        status: "KEPT" as const,
        source: "IMPORT" as const,
        createdById: userIds.km,
      })),
    });
    for (const [i, g] of DEMO_GAPS.entries()) {
      await tx.askQuestion.create({
        data: {
          userId: userIds.agent,
          question: g.question,
          answer: g.lowConfidence ? "NOT COVERED: the docs don't say." : "Void the ticket and reprint it.",
          lowConfidence: !!g.lowConfidence,
          feedback: g.notHelpful ? "NOT_HELPFUL" : null,
          createdAt: new Date(now.getTime() - (i + 1) * 86_400_000),
        },
      });
    }
    // The last two weeks of AI calls, so the usage page has something to show.
    const rows = [];
    for (let d = 14; d >= 1; d--) {
      const day = new Date(now.getTime() - d * 86_400_000);
      const weekend = [0, 6].includes(day.getUTCDay());
      for (const u of DEMO_USAGE) {
        const n = Math.round(u.perDay * (weekend ? 0.2 : 1));
        for (let k = 0; k < n; k++)
          rows.push({
            feature: u.feature,
            provider: u.provider,
            model: u.model,
            promptVersion: u.provider === "VOYAGE" ? null : `${u.feature.toLowerCase()}-demo`,
            inputTokens: u.provider === "VOYAGE" ? 120 : 3000,
            outputTokens: u.provider === "VOYAGE" ? 0 : 400,
            costUsd: u.cost,
            latencyMs: Math.round(u.ms * (0.6 + ((k * 37) % 80) / 100)),
            status: "OK" as const,
            createdAt: new Date(day.getTime() + k * 60_000),
          });
      }
    }
    await tx.aiCallLog.createMany({ data: rows });
    await audit(tx, {
      action: "seed.demo_ai",
      entityType: "system",
      after: {
        questions: DEMO_EVAL_QUESTIONS.length,
        drafts: DEMO_EVAL_DRAFTS.length,
        tickets: DEMO_EVAL_TICKETS.length,
        calls: rows.length,
      },
    });
  });
}
