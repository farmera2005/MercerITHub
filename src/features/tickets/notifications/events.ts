/**
 * What IT Hub tells people about (PLAN.md §10.2 "Notifications", proposal H), and how by default.
 * Each person can change the channels per event (Notification settings). Teams comes in Phase 4.
 * Shared by notify() on the server and the settings page.
 */

export type NotifyChannel = "IN_APP" | "EMAIL";

export interface EventDef {
  label: string;
  /** Who it's for: shown as the settings page's sections. */
  audience: "requester" | "approver" | "agent" | "docs" | "admin";
  defaults: Record<NotifyChannel, boolean>;
}

export const NOTIFICATION_EVENTS = {
  // People who ask IT for help (requesters get email for their tickets).
  "ticket.received": {
    label: "IT received a ticket I raised",
    audience: "requester",
    defaults: { IN_APP: false, EMAIL: true },
  },
  "ticket.created_for_you": {
    label: "IT logged a ticket for me",
    audience: "requester",
    defaults: { IN_APP: true, EMAIL: true },
  },
  "ticket.replied": {
    label: "IT replied on my ticket",
    audience: "requester",
    defaults: { IN_APP: true, EMAIL: true },
  },
  "ticket.waiting_for_you": {
    label: "My ticket is waiting for my answer",
    audience: "requester",
    defaults: { IN_APP: true, EMAIL: true },
  },
  "ticket.resolved": {
    label: "My ticket was resolved or my request done",
    audience: "requester",
    defaults: { IN_APP: true, EMAIL: true },
  },
  "ticket.rejected": {
    label: "My request was rejected",
    audience: "requester",
    defaults: { IN_APP: true, EMAIL: true },
  },
  "approval.approved": {
    label: "My request was approved",
    audience: "requester",
    defaults: { IN_APP: true, EMAIL: true },
  },
  "ticket.merged": {
    label: "My ticket was merged into another",
    audience: "requester",
    defaults: { IN_APP: true, EMAIL: false },
  },
  // Approvers
  "approval.needed": {
    label: "A request or a change needs my approval",
    audience: "approver",
    defaults: { IN_APP: true, EMAIL: true },
  },
  // IT (agents get in-app plus email for assignments and breaches)
  "ticket.assigned": {
    label: "A ticket was assigned to me",
    audience: "agent",
    defaults: { IN_APP: true, EMAIL: true },
  },
  "ticket.created": {
    label: "A new ticket arrived for my team (unassigned)",
    audience: "agent",
    defaults: { IN_APP: true, EMAIL: false },
  },
  "ticket.requester_replied": {
    label: "The requester replied on a ticket I work",
    audience: "agent",
    defaults: { IN_APP: true, EMAIL: false },
  },
  "ticket.mentioned": {
    label: "Someone mentioned me in a note",
    audience: "agent",
    defaults: { IN_APP: true, EMAIL: true },
  },
  "ticket.sla.warning": {
    label: "A ticket's SLA is about to breach",
    audience: "agent",
    defaults: { IN_APP: true, EMAIL: false },
  },
  "ticket.sla.breached": {
    label: "A ticket's SLA breached",
    audience: "agent",
    defaults: { IN_APP: true, EMAIL: true },
  },
  "change.approved": {
    label: "A change I raised or implement was approved",
    audience: "agent",
    defaults: { IN_APP: true, EMAIL: true },
  },
  "change.rejected": {
    label: "A change I raised or implement was rejected",
    audience: "agent",
    defaults: { IN_APP: true, EMAIL: true },
  },
  "change.moved": {
    label: "A change I raised or implement moved on (scheduled, implementing, closed…)",
    audience: "agent",
    defaults: { IN_APP: true, EMAIL: false },
  },
  "change.finished": {
    label: "A change an incident I work is waiting on ended",
    audience: "agent",
    defaults: { IN_APP: true, EMAIL: true },
  },
  // Docs
  "page.review_due": {
    label: "A page I own is due for review",
    audience: "docs",
    defaults: { IN_APP: true, EMAIL: true },
  },
  "ai.digest": {
    label: "Weekly docs digest: unanswered questions, recurring incidents, pages past review (Knowledge Managers)",
    audience: "docs",
    defaults: { IN_APP: true, EMAIL: true },
  },
  // Admins
  "email.signin_expired": {
    label: "The help desk mailbox needs signing in to again",
    audience: "admin",
    defaults: { IN_APP: true, EMAIL: true },
  },
  "ai.budget": {
    label: "AI spend reached 80% of the monthly budget, or the budget ran out",
    audience: "admin",
    defaults: { IN_APP: true, EMAIL: true },
  },
} as const satisfies Record<string, EventDef>;

export type NotificationEvent = keyof typeof NOTIFICATION_EVENTS;

export const AUDIENCES: Array<{ id: EventDef["audience"]; title: string }> = [
  { id: "requester", title: "My tickets and requests" },
  { id: "approver", title: "Approvals" },
  { id: "agent", title: "Working tickets" },
  { id: "docs", title: "Docs" },
  { id: "admin", title: "Administration" },
];

export const isNotificationEvent = (e: string): e is NotificationEvent => e in NOTIFICATION_EVENTS;
