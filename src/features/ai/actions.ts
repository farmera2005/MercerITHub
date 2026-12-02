"use server";

import { z } from "zod";
import { serverAction } from "@/server/actions";
import { rateAnswer } from "./ask";

/** Helpful / not helpful on an answer from Ask the docs. */
export const rateAnswerAction = serverAction(
  z.object({ questionId: z.uuid(), feedback: z.enum(["HELPFUL", "NOT_HELPFUL"]) }),
  (actor, { questionId, feedback }) => rateAnswer(actor, questionId, feedback),
  { permission: "ai.ask" },
);
