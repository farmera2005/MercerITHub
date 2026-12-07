import { z } from "zod";

/** Inputs for Admin → AI and the wizard's AI step (PLAN.md §12.2); shared with the forms. */

export const AiKeysInput = z.object({
  /** Empty keeps the saved key. */
  anthropicKey: z.string().trim().max(500).default(""),
  voyageKey: z.string().trim().max(500).default(""),
});
export type AiKeysInput = z.input<typeof AiKeysInput>;

const modelId = z
  .string()
  .trim()
  .min(1, "Enter a model ID.")
  .max(100)
  .regex(/^[a-z0-9][a-z0-9.-]*$/, "Model IDs look like claude-sonnet-5-5 or voyage-3.5.");

const price = z.object({
  input: z.number().min(0).max(1000),
  output: z.number().min(0).max(1000),
  cacheRead: z.number().min(0).max(1000).default(0),
  cacheWrite: z.number().min(0).max(1000).default(0),
});

export const AiSettingsInput = z.object({
  features: z.object({
    ask: z.boolean(),
    triage: z.boolean(),
    duplicates: z.boolean(),
    summaries: z.boolean(),
    ticketPanel: z.boolean(),
    kbDrafts: z.boolean(),
    digest: z.boolean(),
    teamsIntake: z.boolean().default(true),
  }),
  models: z.object({ answer: modelId, fast: modelId, embedding: modelId }),
  prices: z.record(modelId, price),
  budgetUsd: z.number().min(1, "The budget must be at least $1.").max(100_000),
  autoApplyCategory: z.boolean(),
  autoApplyThreshold: z.number().min(0.5).max(1),
});
export type AiSettingsInput = z.input<typeof AiSettingsInput>;

export const AiSwitchInput = z.object({ enabled: z.boolean() });

/** Names people know the default models by. */
export const MODEL_NAMES: Record<string, string> = {
  "claude-sonnet-5-5": "Claude Sonnet 5.5",
  "claude-haiku-5-5": "Claude Haiku 5.5",
  "claude-opus-5-5": "Claude Opus 5.5",
  "voyage-3.5": "Voyage 3.5",
};
export const modelName = (id: string) => MODEL_NAMES[id] ?? id;

/** Draft a fix / Draft a reply on a ticket (PLAN.md §12.2). */
export const DraftInput = z.object({
  kind: z.enum(["fix", "reply"]),
  /** "Re-run with my notes". */
  notes: z.string().trim().max(2000).optional(),
});

/** Accepting suggested fields on a ticket. */
export const AcceptTriageInput = z.object({
  suggestionId: z.uuid(),
  fields: z.array(z.enum(["category", "subcategory", "service", "site", "group", "urgency", "impact"])).min(1),
});

/** "Draft KB article" on a resolved ticket: into the book the person picks. */
export const KbDraftInput = z.object({ ticketId: z.uuid(), bookId: z.uuid({ message: "Pick a book." }) });

// ── the evaluation (PLAN.md §12.1 J)

export const EvalQuestionInput = z.object({
  id: z.uuid().optional(),
  question: z.string().trim().min(5, "Write the question.").max(300),
  page: z.string().trim().min(1, "Name the page that answers it.").max(500),
});

export const EvalStatusInput = z.object({
  ids: z.array(z.uuid()).min(1).max(200),
  status: z.enum(["KEPT", "REJECTED", "DRAFT"]),
});

export const DraftQuestionsInput = z.object({
  bookId: z.uuid({ message: "Pick a book." }),
  perPage: z.coerce.number().int().min(1).max(3).default(2),
  /** Skip pages that already have a question. */
  onlyNew: z.boolean().default(true),
});

export const ImportTicketsInput = z.object({
  csv: z.string().min(1, "Paste the tickets or choose a file.").max(2_000_000),
});
