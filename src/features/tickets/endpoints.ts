import { z } from "zod";
import { defineEndpoint } from "@/server/api";
import { FIELD_TYPES } from "./catalog/forms";
import { CreateTicketInput, LEVELS, PRIORITIES, TicketFilter, UpdateTicketInput } from "./schemas";

/**
 * The service desk API (PLAN.md §10.2 "API"): tickets and the catalog, for the Phase 5
 * integrations. Tokens need `tickets:read` or `tickets:write`; people signed in use their session.
 * Every call is checked with can() like the UI: requesters see their own tickets only.
 */

const Ref = z.object({ id: z.uuid(), name: z.string() });
const Person = Ref.extend({ email: z.string() });
const STATUSES = [
  "NEW",
  "ASSIGNED",
  "IN_PROGRESS",
  "PENDING",
  "RESOLVED",
  "CLOSED",
  "AWAITING_APPROVAL",
  "APPROVED",
  "FULFILLING",
  "FULFILLED",
  "REJECTED",
  "CANCELLED",
] as const;

export const TicketSummarySchema = z
  .object({
    id: z.uuid(),
    key: z.string().meta({ example: "INC-000123" }),
    type: z.enum(["INCIDENT", "SERVICE_REQUEST", "PROBLEM", "CHANGE"]),
    title: z.string(),
    status: z.string(),
    priority: z.enum(PRIORITIES),
    channel: z.string(),
    isMajorIncident: z.boolean(),
    requester: Ref,
    assignee: Ref.nullable(),
    assignmentGroup: Ref.nullable(),
    site: Ref.nullable(),
    responseDueAt: z.iso.datetime().nullable(),
    resolutionDueAt: z.iso.datetime().nullable(),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
    url: z.string().meta({ description: "App-relative link to the ticket page" }),
  })
  .meta({ id: "TicketSummary" });

export const TicketListSchema = z
  .object({
    tickets: z.array(TicketSummarySchema),
    total: z.number().int(),
    page: z.number().int(),
    pageSize: z.number().int(),
  })
  .meta({ id: "TicketList" });

export const CommentSchema = z
  .object({
    id: z.uuid(),
    visibility: z.enum(["PUBLIC", "INTERNAL"]),
    author: Ref.nullable(),
    authorEmail: z.string().nullable(),
    channel: z.string(),
    bodyHtml: z.string(),
    bodyText: z.string(),
    createdAt: z.iso.datetime(),
  })
  .meta({ id: "TicketComment" });

export const TicketSchema = TicketSummarySchema.extend({
  descriptionHtml: z.string().nullable(),
  descriptionText: z.string().nullable(),
  urgency: z.enum(LEVELS),
  impact: z.enum(LEVELS),
  onBehalfOf: Person.nullable(),
  service: Ref.nullable(),
  category: Ref.nullable(),
  resolutionCode: z.string().nullable(),
  resolutionNotes: z.string().nullable(),
  resolvedAt: z.iso.datetime().nullable(),
  closedAt: z.iso.datetime().nullable(),
  csatScore: z.number().int().nullable(),
  formData: z.record(z.string(), z.unknown()).nullable().meta({ description: "A catalog request's answers" }),
  comments: z.array(CommentSchema).meta({ description: "Internal notes only for agents" }),
  approvals: z.array(
    z.object({
      step: z.number().int(),
      status: z.string(),
      approver: Ref.nullable(),
      decidedAt: z.iso.datetime().nullable(),
    }),
  ),
  tasks: z.array(z.object({ id: z.uuid(), title: z.string(), isDone: z.boolean() })),
}).meta({ id: "Ticket" });

const KeyParams = z.object({
  key: z.string().min(3).max(40).meta({ description: "INC-000123, REQ-000045 or the id" }),
});

export const ListTicketsQuery = TicketFilter.extend({
  queue: TicketFilter.shape.queue.unwrap().default("all"),
});

export const ApiUpdateTicketInput = UpdateTicketInput.omit({ id: true })
  .extend({
    status: z.enum(STATUSES).optional(),
    resolutionCode: z.string().trim().max(60).optional(),
    resolutionNotes: z.string().trim().max(5000).optional(),
    pendingReason: z.enum(["USER", "VENDOR", "CHANGE"]).optional(),
  })
  .meta({ id: "UpdateTicket" });

export const ApiCommentInput = z
  .object({
    bodyHtml: z.string().min(1).max(200_000),
    visibility: z.enum(["PUBLIC", "INTERNAL"]).default("PUBLIC"),
  })
  .meta({ id: "NewComment" });

export const CatalogItemSchema = z
  .object({
    id: z.uuid(),
    slug: z.string(),
    name: z.string(),
    description: z.string().nullable(),
    needsApproval: z.boolean(),
    fields: z.array(
      z.object({
        key: z.string(),
        label: z.string(),
        type: z.enum(FIELD_TYPES),
        required: z.boolean(),
        helpText: z.string().nullable(),
        options: z.array(z.string()).nullable(),
        showIf: z.object({ field: z.string(), equals: z.union([z.string(), z.boolean()]) }).nullable(),
      }),
    ),
  })
  .meta({ id: "CatalogItem" });

const Created = z
  .object({ id: z.uuid(), key: z.string(), status: z.string(), url: z.string() })
  .meta({ id: "CreatedTicket" });

export const endpoints = {
  listTickets: defineEndpoint({
    method: "GET",
    path: "/api/v1/tickets",
    summary: "Tickets the caller can see (agents: all; others: their own), filtered like the queues",
    tags: ["Tickets"],
    auth: { scope: "tickets:read" },
    query: ListTicketsQuery,
    response: TicketListSchema,
  }),
  createTicket: defineEndpoint({
    method: "POST",
    path: "/api/v1/tickets",
    summary: "Create a ticket (channel API)",
    tags: ["Tickets"],
    auth: { scope: "tickets:write" },
    body: CreateTicketInput.omit({ channel: true, resolvedOnFirstContact: true }).meta({ id: "NewTicket" }),
    response: Created,
    status: 201,
  }),
  getTicket: defineEndpoint({
    method: "GET",
    path: "/api/v1/tickets/{key}",
    summary: "One ticket with its conversation, approvals and checklist",
    tags: ["Tickets"],
    auth: { scope: "tickets:read" },
    params: KeyParams,
    response: TicketSchema,
  }),
  updateTicket: defineEndpoint({
    method: "PATCH",
    path: "/api/v1/tickets/{key}",
    summary: "Change a ticket's fields and/or status (agents)",
    tags: ["Tickets"],
    auth: { scope: "tickets:write" },
    params: KeyParams,
    body: ApiUpdateTicketInput,
    response: TicketSchema,
  }),
  deleteTicket: defineEndpoint({
    method: "DELETE",
    path: "/api/v1/tickets/{key}",
    summary: "Delete a ticket (Admins signed in; tokens work as agents and can't): to the recycle bin for 30 days",
    tags: ["Tickets"],
    auth: { scope: "tickets:write" },
    params: KeyParams,
    response: z.undefined(),
    status: 204,
  }),
  addComment: defineEndpoint({
    method: "POST",
    path: "/api/v1/tickets/{key}/comments",
    summary: "Reply on a ticket (or add an internal note, agents)",
    tags: ["Tickets"],
    auth: { scope: "tickets:write" },
    params: KeyParams,
    body: ApiCommentInput,
    response: z.object({ commentId: z.string(), ticketKey: z.string() }).meta({ id: "CommentCreated" }),
    status: 201,
  }),
  listCatalog: defineEndpoint({
    method: "GET",
    path: "/api/v1/catalog",
    summary: "What can be requested, with each item's form",
    tags: ["Catalog"],
    auth: { scope: "tickets:read" },
    response: z.object({ items: z.array(CatalogItemSchema) }).meta({ id: "Catalog" }),
  }),
  submitRequest: defineEndpoint({
    method: "POST",
    path: "/api/v1/catalog/{slug}/requests",
    summary: "Request a catalog item: its answers, keyed by field",
    tags: ["Catalog"],
    auth: { scope: "tickets:write" },
    params: z.object({ slug: z.string().min(1).max(80) }),
    body: z
      .object({ formData: z.record(z.string(), z.unknown()), onBehalfOfId: z.uuid().nullish() })
      .meta({ id: "NewRequest" }),
    response: Created.extend({ awaitingApproval: z.boolean() }).meta({ id: "CreatedRequest" }),
    status: 201,
  }),
};
