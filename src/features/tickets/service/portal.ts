import "server-only";
import { z } from "zod";
import type { Actor } from "@/server/actor";
import { audit } from "@/server/audit";
import { can } from "@/server/authz";
import { NotFoundError } from "@/server/errors";
import { mutate } from "@/server/mutate";

/**
 * The portal's "Describe your problem" (PLAN.md §10.2): a deflection is counted when someone
 * clicks "This solved it" on an article and doesn't open a ticket (spec); a search followed by a
 * ticket is recorded too, for the Phase 5 deflection report.
 */
export const DeflectionInput = z.object({
  query: z.string().trim().min(1).max(500),
  outcome: z.enum(["SOLVED", "TICKET_OPENED"]),
  pageId: z.uuid().optional(),
  ticketId: z.uuid().optional(),
});

export async function recordDeflection(actor: Actor, raw: z.input<typeof DeflectionInput>) {
  const input = DeflectionInput.parse(raw);
  if (input.pageId && !(await can(actor, "view", { type: "PAGE", id: input.pageId }))) throw new NotFoundError();
  return mutate(actor, async (tx) => {
    const d = await tx.deflection.create({
      data: {
        userId: actor.userId,
        query: input.query,
        outcome: input.outcome,
        solvedByPageId: input.outcome === "SOLVED" ? (input.pageId ?? null) : null,
        ticketId: input.outcome === "TICKET_OPENED" ? (input.ticketId ?? null) : null,
      },
    });
    await audit(tx, {
      action: `portal.${input.outcome === "SOLVED" ? "solved" : "ticket_after_search"}`,
      entityType: "deflection",
      entityId: d.id,
      summary: input.outcome === "SOLVED" ? "An article solved it" : "Opened a ticket after searching",
    });
  });
}
