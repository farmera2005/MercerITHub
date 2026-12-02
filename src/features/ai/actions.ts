"use server";

import { z } from "zod";
import { serverAction } from "@/server/actions";
import { rateAnswer } from "./ask";
import { acceptTriage, getTicketAiPanel, rateSuggestion, linkRelatedPage } from "./ticket-panel";
import { AcceptTriageInput } from "./schemas";

/** Helpful / not helpful on an answer from Ask the docs. */
export const rateAnswerAction = serverAction(
  z.object({ questionId: z.uuid(), feedback: z.enum(["HELPFUL", "NOT_HELPFUL"]) }),
  (actor, { questionId, feedback }) => rateAnswer(actor, questionId, feedback),
  { permission: "ai.ask" },
);

/** Accept one or all of the suggested fields on a ticket. */
export const acceptTriageAction = serverAction(AcceptTriageInput, acceptTriage, { permission: "ai.ticketPanel" });

/** Helpful / not helpful on a ticket suggestion (triage, a fix, a reply). */
export const rateSuggestionAction = serverAction(
  z.object({ suggestionId: z.uuid(), feedback: z.enum(["HELPFUL", "NOT_HELPFUL"]) }),
  (actor, { suggestionId, feedback }) => rateSuggestion(actor, suggestionId, feedback),
  { permission: "ai.ticketPanel" },
);

/** "Used this" on a related page: links it to the ticket. */
export const linkRelatedPageAction = serverAction(
  z.object({ ticketId: z.uuid(), pageId: z.uuid(), anchor: z.string().max(80).nullish() }),
  linkRelatedPage,
  { permission: "ai.ticketPanel" },
);

/** The panel's contents, for refreshing it while triage runs and after a draft. */
export const ticketAiPanelAction = serverAction(
  z.object({ ticketId: z.uuid() }),
  (actor, { ticketId }) => getTicketAiPanel(actor, ticketId),
  { permission: "ai.ticketPanel" },
);
