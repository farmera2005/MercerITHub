"use server";

import { z } from "zod";
import { serverAction } from "@/server/actions";
import { BadRequestError } from "@/server/errors";
import { rateAnswer } from "./ask";
import { acceptTriage, getTicketAiPanel, rateSuggestion, linkRelatedPage } from "./ticket-panel";
import { draftKbArticle } from "./kb-draft";
import { AiCallError, AiUnavailableError } from "./provider";
import {
  deleteEvalQuestion,
  deleteEvalTicket,
  draftEvalQuestions,
  importEvalTickets,
  saveEvalQuestion,
  setEvalQuestionStatus,
  startEvalRun,
} from "./evaluation";
import {
  AcceptTriageInput,
  DraftQuestionsInput,
  EvalQuestionInput,
  EvalStatusInput,
  ImportTicketsInput,
  KbDraftInput,
} from "./schemas";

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

// ── the evaluation (Knowledge Managers and Admins)

/** Claude's failures (budget, AI off, unreachable) shown as the reason. */
const aiReason = async <T>(fn: () => Promise<T>) => {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof AiUnavailableError || err instanceof AiCallError) throw new BadRequestError(err.message);
    throw err;
  }
};

export const saveEvalQuestionAction = serverAction(EvalQuestionInput, saveEvalQuestion, {
  permission: "ai.evaluation",
});

export const setEvalQuestionStatusAction = serverAction(EvalStatusInput, setEvalQuestionStatus, {
  permission: "ai.evaluation",
});

export const deleteEvalQuestionAction = serverAction(
  z.object({ id: z.uuid() }),
  (actor, { id }) => deleteEvalQuestion(actor, id),
  { permission: "ai.evaluation" },
);

export const draftEvalQuestionsAction = serverAction(
  DraftQuestionsInput,
  (actor, input) => aiReason(() => draftEvalQuestions(actor, input)),
  { permission: "ai.evaluation" },
);

export const importEvalTicketsAction = serverAction(ImportTicketsInput, importEvalTickets, {
  permission: "ai.evaluation",
});

export const deleteEvalTicketAction = serverAction(
  z.object({ id: z.uuid() }),
  (actor, { id }) => deleteEvalTicket(actor, id),
  { permission: "ai.evaluation" },
);

export const startEvalRunAction = serverAction(z.object({}), (actor) => startEvalRun(actor), {
  permission: "ai.evaluation",
});
