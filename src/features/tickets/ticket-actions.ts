"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { serverAction } from "@/server/actions";
import {
  AddCommentInput,
  BulkDeleteInput,
  BulkInput,
  ChangeStatusInput,
  CreateProblemInput,
  CreateTicketInput,
  DeleteByIdInput,
  LinkTicketsInput,
  MergeInput,
  PageLinkInput,
  RateInput,
  SavedFilterInput,
  SplitInput,
  TimeEntryInput,
  UnlinkTicketsInput,
  UpdateTicketInput,
  ReviewInput,
  ProblemDetailsInput,
  ProblemIncidentInput,
  UnlinkIncidentInput,
} from "./schemas";
import { DecideInput, decideApproval, setTaskDone, submitRequest, SubmitRequestInput } from "./service/catalog";
import { DeflectionInput, recordDeflection } from "./service/portal";
import { pingPresence, searchPeople } from "./service/queries";
import {
  addComment,
  addTimeEntry,
  changeStatus,
  createTicket,
  deleteTimeEntry,
  linkPage,
  linkTickets,
  mergeTickets,
  rateTicket,
  splitComment,
  unlinkPage,
  unlinkTickets,
  updateTicket,
} from "./service/tickets";
import { deleteTicket, deleteTickets, restoreTicket } from "./service/recycle";
import { createProblem, linkIncident, unlinkIncident, updateProblemDetails } from "./service/problems";
import { bulkUpdate, deleteFilter, saveFilter } from "./service/workspace";
import { reviewEmail } from "./email/review";

/**
 * Server actions for the agent workspace and the portal. Permissions are checked in the services
 * with can() on each ticket; `tickets.work` here only gates agent-only actions early.
 */
const agent = { permission: "tickets.work" } as const;
const refresh = (key?: string) => {
  revalidatePath("/tickets");
  revalidatePath("/portal");
  if (key) revalidatePath(`/tickets/${key}`);
};

export const createTicketAction = serverAction(CreateTicketInput, async (actor, input) => {
  const t = await createTicket(actor, input);
  refresh(t.key);
  return t;
});

export const updateTicketAction = serverAction(
  UpdateTicketInput,
  async (actor, input) => {
    const r = await updateTicket(actor, input);
    refresh();
    return r;
  },
  agent,
);

export const changeStatusAction = serverAction(
  ChangeStatusInput,
  async (actor, input) => {
    const r = await changeStatus(actor, input);
    refresh();
    return r;
  },
  agent,
);

export const addCommentAction = serverAction(
  AddCommentInput.extend({ mentionIds: z.array(z.uuid()).max(20).default([]) }),
  async (actor, input) => {
    const r = await addComment(actor, input);
    refresh();
    return r;
  },
);

export const rateTicketAction = serverAction(RateInput, async (actor, input) => {
  await rateTicket(actor, input);
  refresh();
});

export const linkTicketsAction = serverAction(
  LinkTicketsInput,
  async (actor, input) => {
    await linkTickets(actor, input);
    refresh();
  },
  agent,
);

export const unlinkTicketsAction = serverAction(
  UnlinkTicketsInput,
  async (actor, input) => {
    await unlinkTickets(actor, input);
    refresh();
  },
  agent,
);

export const linkPageAction = serverAction(
  PageLinkInput,
  async (actor, input) => {
    await linkPage(actor, input);
    refresh();
  },
  agent,
);

export const unlinkPageAction = serverAction(
  z.object({ ticketId: z.uuid(), linkId: z.uuid() }),
  async (actor, input) => {
    await unlinkPage(actor, input);
    refresh();
  },
  agent,
);

export const mergeTicketsAction = serverAction(
  MergeInput,
  async (actor, input) => {
    const r = await mergeTickets(actor, input);
    refresh();
    return r;
  },
  agent,
);

export const splitCommentAction = serverAction(
  SplitInput,
  async (actor, input) => {
    const r = await splitComment(actor, input);
    refresh();
    return r;
  },
  agent,
);

export const addTimeEntryAction = serverAction(
  TimeEntryInput,
  async (actor, input) => {
    await addTimeEntry(actor, input);
    refresh();
  },
  agent,
);

export const deleteTimeEntryAction = serverAction(
  DeleteByIdInput,
  async (actor, { id }) => {
    await deleteTimeEntry(actor, id);
    refresh();
  },
  agent,
);

/** Admins (decision 12d): into the recycle bin, restorable for 30 days. */
const admin = { permission: "tickets.delete" } as const;

export const deleteTicketAction = serverAction(
  DeleteByIdInput,
  async (actor, { id }) => {
    const key = await deleteTicket(actor, id);
    refresh(key);
    revalidatePath("/admin/recycle-bin");
    return { key, url: "/tickets" };
  },
  admin,
);

export const deleteTicketsAction = serverAction(
  BulkDeleteInput,
  async (actor, { ids }) => {
    const keys = await deleteTickets(actor, ids);
    refresh();
    revalidatePath("/admin/recycle-bin");
    return { deleted: keys.length };
  },
  admin,
);

export const restoreTicketAction = serverAction(
  DeleteByIdInput,
  async (actor, { id }) => {
    const key = await restoreTicket(actor, id);
    refresh(key);
    revalidatePath("/admin/recycle-bin");
    return { key, url: `/tickets/${key}` };
  },
  admin,
);

export const bulkUpdateAction = serverAction(
  BulkInput,
  async (actor, input) => {
    const r = await bulkUpdate(actor, input);
    refresh();
    return r;
  },
  agent,
);

export const saveFilterAction = serverAction(
  SavedFilterInput,
  async (actor, input) => {
    const r = await saveFilter(actor, input);
    refresh();
    return { id: r.id };
  },
  agent,
);

export const deleteFilterAction = serverAction(
  DeleteByIdInput,
  async (actor, { id }) => {
    await deleteFilter(actor, id);
    refresh();
  },
  agent,
);

/** Agents: the full people search. Everyone else: a directory lookup (see searchPeople). */
export const searchPeopleAction = serverAction(
  z.object({ q: z.string().max(100), agentsOnly: z.boolean().default(false) }),
  (actor, { q, agentsOnly }) => searchPeople(actor, q, { agentsOnly }),
);

export const presenceAction = serverAction(
  z.object({ ticketId: z.uuid(), replying: z.boolean().default(false) }),
  (actor, { ticketId, replying }) => pingPresence(actor, ticketId, replying),
  agent,
);

export const recordDeflectionAction = serverAction(DeflectionInput, (actor, input) => recordDeflection(actor, input));

export const submitRequestAction = serverAction(SubmitRequestInput, async (actor, input) => {
  const r = await submitRequest(actor, input);
  refresh(r.key);
  return r;
});

/** From the browser: the portal or the email's link (only the bot records a decision as made in Teams). */
const BrowserDecideInput = DecideInput.extend({ via: z.enum(["PORTAL", "EMAIL"]).default("PORTAL") });

export const decideApprovalAction = serverAction(BrowserDecideInput, async (actor, input) => {
  const r = await decideApproval(actor, input);
  refresh();
  revalidatePath("/approvals");
  return r;
});

export const setTaskDoneAction = serverAction(
  z.object({ taskId: z.uuid(), done: z.boolean() }),
  async (actor, input) => {
    const r = await setTaskDone(actor, input);
    refresh();
    return r;
  },
  agent,
);

// ── The email review queue (§10.3.8)

export const reviewEmailAction = serverAction(
  ReviewInput,
  async (actor, input) => {
    const r = await reviewEmail(actor, input);
    revalidatePath("/tickets/email-review");
    return r;
  },
  { permission: "tickets.reviewEmail" },
);

// ── Problems (PLAN.md §13.1 G)

/** From incidents (the queue's bulk bar, the digest) or blank. Returns where to go. */
export const createProblemAction = serverAction(
  CreateProblemInput,
  async (actor, input) => {
    const p = await createProblem(actor, input);
    refresh(p.key);
    revalidatePath("/reports/digest");
    return { key: p.key, url: `/tickets/${p.key}` };
  },
  agent,
);

export const updateProblemAction = serverAction(
  ProblemDetailsInput,
  async (actor, input) => {
    await updateProblemDetails(actor, input);
    refresh();
  },
  agent,
);

export const linkIncidentAction = serverAction(
  ProblemIncidentInput,
  async (actor, input) => {
    const r = await linkIncident(actor, input);
    refresh();
    return r;
  },
  agent,
);

export const unlinkIncidentAction = serverAction(
  UnlinkIncidentInput,
  async (actor, input) => {
    await unlinkIncident(actor, input);
    refresh();
  },
  agent,
);
