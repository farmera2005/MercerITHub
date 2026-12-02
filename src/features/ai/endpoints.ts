import { z } from "zod";
import { defineEndpoint } from "@/server/api";
import { AskInput } from "./ask";
import { DraftInput } from "./schemas";

/** The AI layer's API (PLAN.md §12.2). Signed-in IT staff only (decision 40); no API tokens. */
export const endpoints = {
  ask: defineEndpoint({
    method: "POST",
    path: "/api/v1/ai/ask",
    summary:
      "Ask the docs: a streamed answer (text/event-stream) with citations to the pages and paragraphs it comes from",
    tags: ["AI"],
    auth: "user",
    body: AskInput,
    response: z.string().meta({
      description:
        "Server-sent events: `sources` (the closest pages), `text` (answer text as it arrives), `citation` (numbered link to a page paragraph), then `done` or `error`.",
    }),
  }),
  draft: defineEndpoint({
    method: "POST",
    path: "/api/v1/ai/tickets/{key}/draft",
    summary:
      "Draft a fix (steps for the agent, citing pages and resolved tickets) or a reply to the requester, streamed (text/event-stream)",
    tags: ["AI"],
    auth: "user",
    params: z.object({ key: z.string().min(3).max(40).meta({ description: "INC-000123, REQ-000045 or the id" }) }),
    body: DraftInput,
    response: z.string().meta({
      description:
        "Server-sent events: `text` (draft text as it arrives), `citation` (numbered link to a page paragraph or a resolved ticket), then `done` (with the saved suggestion's id) or `error`.",
    }),
  }),
};
