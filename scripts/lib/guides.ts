import { setTags } from "@/features/docs/service/metadata";
import { savePage } from "@/features/docs/service/revisions";
import { createBook, createPage } from "@/features/docs/service/structure";
import { systemActor } from "@/server/actor";
import { audit } from "@/server/audit";
import { can } from "@/server/authz";
import { db } from "@/server/db";
import { logger } from "@/server/logger";
import { mutate } from "@/server/mutate";
import { callout, doc, h, ol, p, table, ul } from "./demo-builders";

/**
 * The short guides to IT Hub itself (PLAN.md §10.3.10): how to get help, and how IT works tickets.
 * Created once by the bootstrap command (every install) in the Employee Help shelf, as a book
 * Knowledge Managers can edit like any other.
 */
const MARKER = "bootstrap.guides";
/** Guides added later: an install from before gets them in its guides book once (one marker per set). */
const PHASE4 = "bootstrap.guides.phase4";
const LATER_SETS = [PHASE4] as const;

export const GUIDES_BOOK = {
  name: "Using IT Hub",
  description: "How to get help from IT, and how IT works tickets.",
};

export const GUIDE_PAGES: Array<{
  title: string;
  /** The later set it came in, if any. */
  set?: (typeof LATER_SETS)[number];
  tags: Array<[string, string]>;
  doc: ReturnType<typeof doc>;
}> = [
  {
    title: "Getting help from IT",
    tags: [
      ["audience", "everyone"],
      ["type", "how-to"],
    ] as Array<[string, string]>,
    doc: doc(
      p(
        "IT Hub is where you ask IT for help and follow what happens with it. Sign in with your Microsoft 365 account.",
      ),
      h(2, "Something isn't working"),
      ol([
        ["Open ", { text: "Get help", href: "/portal" }, " at the top of any page."],
        "Describe the problem in a few words. Help articles that match show first: if one solves it, click This solved it.",
        "Otherwise click Send it to IT, add the details (what you see, since when, what you tried), how urgent it is, your site, and any screenshots.",
        "You get a ticket number like INC-001234 and an email confirming it.",
      ]),
      callout("info", [
        "You can also email the help desk. Your email becomes a ticket; keep the ",
        { text: "[INC-001234]", code: true },
        " in the subject when you reply so it lands on the same ticket.",
      ]),
      h(2, "Asking for something"),
      p([
        "New starters and leavers, software, hardware, access to folders or systems, password and MFA resets: pick the item under ",
        { bold: true, text: "Request something" },
        " in Get help and fill in its form. Requests that need approval go to the manager first; IT starts once it's approved.",
      ]),
      h(2, "Following your tickets"),
      ul([
        "My tickets in Get help lists everything you raised, with where each one is up to.",
        "Replies from IT come by email and in IT Hub (the bell at the top). Answer either way.",
        "If IT is waiting for your answer, the ticket says so; your reply sends it back to IT.",
        "When it's resolved, rate it (1 to 5 stars). Still broken? Reply within 3 working days and it reopens; after that a reply starts a new ticket.",
      ]),
      h(2, "Approving requests"),
      p(
        "If you're a manager, requests that need your approval appear under Approvals at the top, and you get an email with a link. Approve or reject there; a rejection needs a short reason, which the requester sees.",
      ),
      h(2, "Notification settings"),
      p([
        { text: "Notification settings", href: "/notifications/settings" },
        " let you choose what you hear about: in IT Hub, by email, and in Teams if IT Hub's Teams app is on.",
      ]),
    ),
  },
  {
    title: "Working tickets in IT Hub (for IT)",
    tags: [
      ["audience", "IT"],
      ["type", "how-to"],
    ] as Array<[string, string]>,
    doc: doc(
      p("For agents: the day-to-day of the service desk in IT Hub."),
      h(2, "Queues"),
      ul([
        "Tickets shows My tickets, Unassigned, Breaching soon, one queue per team, and your saved filters.",
        "Keyboard: j and k move, x selects, Enter opens, ? lists the shortcuts. Select several to assign, change status or priority in one go.",
        "Email review holds mail the mailbox couldn't place: strangers, replies from people not on the ticket, floods. Make a ticket, add it to one, or discard it.",
      ]),
      h(2, "On a ticket"),
      ul([
        "Reply to requester goes to them by email too; Internal note stays inside IT. @name in a note tells that agent.",
        "Canned responses insert text and can set fields at the same time.",
        "Set impact and urgency: the priority, and the SLA, follow the matrix. Pending (on the requester, a vendor or a change) pauses the clock.",
        "Resolve with a resolution code and notes; the requester is asked to rate it. Resolved tickets close after 3 working days.",
        "Link related tickets, merge duplicates, split a reply into its own ticket, cite the docs page that fixed it, log time.",
        "Someone else has the ticket open? A note at the top says so, and whether they're writing a reply.",
      ]),
      h(2, "New tickets by phone or walk-up"),
      p(
        "New ticket → pick who it's from, how it came in, and the details. Solved while they were on the phone? Tick it, add the code and what fixed it: the ticket is created resolved.",
      ),
      h(2, "Requests"),
      p(
        "Catalog requests arrive after their approval with a checklist. Tick tasks off as you go, then mark the request Fulfilled. Only the approver can approve or reject.",
      ),
      h(2, "SLA targets"),
      table(
        ["Priority", "Respond within", "Resolve within"],
        [
          ["P1 (24x7)", "15 minutes", "4 hours"],
          ["P2", "1 business hour", "8 business hours"],
          ["P3", "4 business hours", "3 business days"],
          ["P4", "1 business day", "5 business days"],
          ["P5", "2 business days", "Best effort"],
        ],
      ),
      callout(
        "warning",
        "Major incidents show a banner to everyone. Tick Major incident on the ticket; untick it (or resolve) when it's over.",
      ),
    ),
  },
  {
    title: "IT Hub in Microsoft Teams",
    set: PHASE4,
    tags: [
      ["audience", "everyone"],
      ["type", "how-to"],
    ] as Array<[string, string]>,
    doc: doc(
      p(
        "If IT has turned on IT Hub's Teams app, you can get help without leaving Teams. Find it under Apps in Teams (search for IT Hub), or in the left rail if IT pinned it there.",
      ),
      h(2, "Chat with the bot"),
      ol([
        "Open IT Hub in Teams and tell the bot what's wrong in a sentence or two. Paste a screenshot if it helps.",
        "It shows help articles that match. If one solves it, you're done.",
        "Otherwise check the ticket it suggests (title, how urgent, the details) and select Open ticket. You get a ticket number like INC-001234.",
        "The ticket's card in the chat updates as IT works on it, and IT's replies arrive as messages. Reply, say it's fixed, or rate it from the card.",
      ]),
      p([
        "You can also type ",
        { text: "status INC-001234", code: true },
        " to see where a ticket is up to, or ",
        { text: "mytickets", code: true },
        " for your open tickets.",
      ]),
      h(2, "The IT Hub tab"),
      p(
        "The IT Hub tab in the app is Get help inside Teams: describe a problem, follow My tickets, reply and add files, and request something from the catalog. Teams signs you in. Open in browser takes you to the same page in IT Hub.",
      ),
      h(2, "Notifications in Teams"),
      p([
        "Once you've used the app, IT's updates come to your chat with the bot too. Choose what you hear about in Teams in ",
        { text: "Notification settings", href: "/notifications/settings" },
        ". A message about your ticket has Open in Teams (the ticket in the tab) and Open in browser.",
      ]),
      h(2, "Approvals in Teams"),
      p(
        "Requests and changes that need your approval arrive as a card in your chat with the bot, with Approve and Reject (a rejection needs a short note, which the requester sees). It's the same decision as on the Approvals page, and the card shows who decided once someone has.",
      ),
      callout("info", "Email still works as before: Teams is one more way, not the only one."),
    ),
  },
  {
    title: "Problems and changes (for IT)",
    set: PHASE4,
    tags: [
      ["audience", "IT"],
      ["type", "how-to"],
    ] as Array<[string, string]>,
    doc: doc(
      p("For agents: finding the cause behind repeated incidents, and making changes safely."),
      h(2, "Problems"),
      ul([
        "Select the incidents in the queue and choose Create problem in the bar at the bottom. They're linked as caused by it, and their agents see the problem on each incident.",
        "Write the root cause and the workaround as you find them. The workaround shows on every linked incident.",
        "Known error makes a page in the Known errors book from the root cause and workaround, so the next person (and AI suggestions) can find it. An agent's page goes to a Knowledge Manager for review first.",
        "Resolve the problem once the cause is fixed, usually by a change. You can resolve its open incidents at the same time, with the same notes.",
      ]),
      h(2, "Changes"),
      ul([
        "Changes → New change. Answer the risk questions (Low, Medium or High), and fill in the plans and the window.",
        "Normal changes go for approval to the change approval group (Send for approval). A High-risk one needs two people from the group. You can't approve a change you raised or implement.",
        "Standard changes come from a pre-approved template (Admin → Changes) and go straight onto the calendar with Schedule.",
        "Emergency changes are approved quickly and reviewed afterwards: after Start implementing, they go to Review before they close.",
        "The change page warns about other changes, and blackout windows, at the same time. A blocking blackout window stops a change from being sent or scheduled then.",
        "An incident can wait on a change (status Pending, Pending on a change). Its agent is told when the change ends.",
      ]),
      p("The Changes page has the calendar: every change with a window, and the blackout windows."),
      h(2, "In Teams"),
      ul([
        "If IT Hub's Teams app is on, approvers get Approve and Reject on a card in Teams.",
        "Every P1 and P2 incident is posted in the IT channel, and updated as it moves.",
        "Ticking Major incident also posts it in the announcements channel; unticking or resolving it updates the post.",
      ]),
    ),
  },
];

/**
 * Creates the guides once, in the Employee Help shelf. While that shelf is deleted (or in the
 * recycle bin), or Admins can't add books to it, they're left out and tried again at the next
 * deploy, so restoring the shelf brings them.
 */
export async function seedGuidesOnce(): Promise<boolean> {
  if (await db.systemState.findUnique({ where: { key: MARKER } })) return addLaterGuides();
  const actor = systemActor();
  const shelf = await db.shelf.findFirst({ where: { slug: "employee-help", deletedAt: null } });
  if (!shelf || !(await can(actor, "create", { type: "SHELF", id: shelf.id }))) {
    logger.info("IT Hub guides not added: the Employee Help shelf is deleted, or Admins can't add books to it");
    return false;
  }
  // A run that stopped part-way left the book behind: keep it rather than add a second one.
  const earlier = await db.book.findFirst({
    where: { name: GUIDES_BOOK.name, createdById: actor.userId, deletedAt: null },
  });
  if (earlier) {
    await markDone(actor, earlier.id, [MARKER]);
    return false;
  }
  const book = await createBook(actor, { ...GUIDES_BOOK, shelfIds: [shelf.id] });
  for (const g of GUIDE_PAGES) await addGuide(actor, book.id, g);
  await markDone(actor, book.id, [MARKER, ...LATER_SETS]);
  logger.info({ book: book.id }, "added the IT Hub guides");
  return true;
}

async function addGuide(actor: ReturnType<typeof systemActor>, bookId: string, g: (typeof GUIDE_PAGES)[number]) {
  const page = await createPage(actor, { bookId, chapterId: null, title: g.title });
  await savePage(actor, { pageId: page.id, title: g.title, content: g.doc, editorMode: "WYSIWYG", submit: false });
  await setTags(actor, {
    entity: { type: "PAGE", id: page.id },
    tags: g.tags.map(([name, value]) => ({ name, value })),
  });
}

/**
 * An install that has the guides gets the ones added since, in its guides book, once. Pages with
 * the same title are left alone (a Knowledge Manager may have written their own). A guides book
 * in the recycle bin waits for its restore; one deleted for good stays gone.
 */
async function addLaterGuides(): Promise<boolean> {
  const pending: string[] = [];
  for (const set of LATER_SETS) if (!(await db.systemState.findUnique({ where: { key: set } }))) pending.push(set);
  if (!pending.length) return false;
  const actor = systemActor();
  const base = await db.systemState.findUniqueOrThrow({ where: { key: MARKER } });
  const bookId = (base.value as { bookId?: string } | null)?.bookId;
  const book = bookId
    ? await db.book.findUnique({ where: { id: bookId }, select: { id: true, deletedAt: true } })
    : null;
  if (book?.deletedAt) return false;
  if (book && !(await can(actor, "create", { type: "BOOK", id: book.id }))) {
    logger.info("New IT Hub guides not added: Admins can't add pages to the guides book");
    return false;
  }
  let added = 0;
  if (book) {
    const titles = new Set(
      (await db.page.findMany({ where: { bookId: book.id, deletedAt: null }, select: { title: true } })).map(
        (x) => x.title,
      ),
    );
    for (const g of GUIDE_PAGES.filter((x) => x.set && pending.includes(x.set) && !titles.has(x.title))) {
      await addGuide(actor, book.id, g);
      added++;
    }
  }
  await markDone(actor, book?.id ?? null, pending);
  if (added) logger.info({ book: book!.id, added }, "added the new IT Hub guides");
  return added > 0;
}

function markDone(actor: ReturnType<typeof systemActor>, bookId: string | null, keys: string[]) {
  return mutate(actor, async (tx) => {
    for (const key of keys)
      await tx.systemState.create({ data: { key, value: { at: new Date().toISOString(), bookId } } });
    await audit(tx, {
      action: "bootstrap.guides",
      entityType: "book",
      entityId: bookId ?? undefined,
      summary: keys.includes(MARKER) ? "Added the IT Hub guides" : "Added the new IT Hub guides",
    });
  });
}
