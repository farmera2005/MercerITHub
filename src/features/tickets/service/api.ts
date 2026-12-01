import "server-only";
import type { z } from "zod";
import type { Actor } from "@/server/actor";
import type { CatalogItemSchema, TicketSchema, TicketSummarySchema } from "../endpoints";
import { fieldDefs, getCatalogItem, listCatalog } from "./catalog";
import { getTicketDetail, type TicketRow } from "./queries";

/** Service results in the API's shapes (features/tickets/endpoints.ts). */

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

export function ticketSummary(t: TicketRow): z.input<typeof TicketSummarySchema> {
  return {
    id: t.id,
    key: t.key,
    type: t.type,
    title: t.title,
    status: t.status,
    priority: t.priority,
    channel: t.channel,
    isMajorIncident: t.isMajorIncident,
    requester: t.requester,
    assignee: t.assignee,
    assignmentGroup: t.assignmentGroup,
    site: t.site,
    responseDueAt: iso(t.responseDueAt),
    resolutionDueAt: iso(t.resolutionDueAt),
    createdAt: t.createdAt.toISOString(),
    updatedAt: t.updatedAt.toISOString(),
    url: `/tickets/${t.key}`,
  };
}

export async function ticketForApi(actor: Actor, key: string): Promise<z.input<typeof TicketSchema>> {
  const t = await getTicketDetail(actor, key);
  return {
    ...ticketSummary(t as unknown as TicketRow),
    descriptionHtml: t.descriptionHtml,
    descriptionText: t.descriptionText,
    urgency: t.urgency,
    impact: t.impact,
    onBehalfOf: t.onBehalfOf ? { id: t.onBehalfOf.id, name: t.onBehalfOf.name, email: t.onBehalfOf.email } : null,
    service: t.service,
    category: t.category,
    resolutionCode: t.resolutionCode,
    resolutionNotes: t.resolutionNotes,
    resolvedAt: iso(t.resolvedAt),
    closedAt: iso(t.closedAt),
    csatScore: t.csatScore,
    formData: (t.formData as Record<string, unknown> | null) ?? null,
    comments: t.comments
      .filter((c) => !c.isSystem)
      .map((c) => ({
        id: c.id,
        visibility: c.visibility,
        author: c.author ? { id: c.author.id, name: c.author.name } : null,
        authorEmail: c.authorEmail,
        channel: c.channel,
        bodyHtml: c.bodyHtml,
        bodyText: c.bodyText,
        createdAt: c.createdAt.toISOString(),
      })),
    approvals: t.approvals.map((a) => ({
      step: a.step,
      status: a.status,
      approver: a.approver ? { id: a.approver.id, name: a.approver.name } : null,
      decidedAt: iso(a.decidedAt),
    })),
    tasks: t.internal ? t.tasks.map((x) => ({ id: x.id, title: x.title, isDone: x.isDone })) : [],
  };
}

export async function catalogForApi(): Promise<Array<z.input<typeof CatalogItemSchema>>> {
  const items = await listCatalog({ activeOnly: true });
  return Promise.all(
    items.map(async (i) => {
      const full = await getCatalogItem(i.id);
      return {
        id: i.id,
        slug: i.slug,
        name: i.name,
        description: i.description,
        needsApproval: i._count.approvalSteps > 0,
        fields: fieldDefs(full).map((f) => ({
          key: f.key,
          label: f.label,
          type: f.type,
          required: !!f.required,
          helpText: f.helpText ?? null,
          options: f.options ?? null,
          showIf: f.showIf ?? null,
        })),
      };
    }),
  );
}
