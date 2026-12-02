"use server";

import { z } from "zod";
import { serverAction } from "@/server/actions";
import { BadRequestError } from "@/server/errors";
import { rateAnswer } from "./ask";
import { acceptTriage, getTicketAiPanel, rateSuggestion, linkRelatedPage } from "./ticket-panel";
import { draftKbArticle } from "./kb-draft";
import { AiCallError, AiUnavailableError } from "./provider";
import { AcceptTriageInput, KbDraftInput } from "./schemas";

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

/** "Draft KB article": the page is created for review; its address comes back. */
export const draftKbArticleAction = serverAction(
  KbDraftInput,
  async (actor, input) => {
    try {
      return await draftKbArticle(actor, input);
    } catch (err) {
      // The person sees why (budget spent, AI off, Claude unreachable).
      if (err instanceof AiUnavailableError || err instanceof AiCallError) throw new BadRequestError(err.message);
      throw err;
    }
  },
  { permission: "ai.kbDraft" },
);
