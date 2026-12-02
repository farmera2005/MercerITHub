import { z } from "zod";
import { defineEndpoint } from "@/server/api";
import { AskInput } from "./ask";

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
};
