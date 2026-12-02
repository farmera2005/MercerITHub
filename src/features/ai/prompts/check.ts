import type { Prompt } from "../provider";

/** Admin → AI's check: the smallest call that proves a key and a model work. */
export const CHECK_PROMPT: Prompt = {
  id: "check",
  version: "check-1",
  system: "You are part of a connection check. Reply with the single word OK.",
};
