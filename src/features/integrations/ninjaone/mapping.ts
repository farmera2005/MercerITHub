import { createHash } from "node:crypto";
import type { Level, PendingReason, TicketStatus, TicketType } from "@/generated/prisma/enums";
import type { BoardRow, N1Person, N1Status, N1Ticket } from "./client";

/**
 * How NinjaOne's tickets become IT Hub's (decision 45, PLAN.md §10.9). Pure functions, so the
 * rules are unit tested on their own.
 */

/** NinjaOne's times are seconds since 1970 (with a fraction); milliseconds are tolerated. */
export function n1Time(v: number | undefined): Date | undefined {
  if (v === undefined || !Number.isFinite(v) || v <= 0) return undefined;
  return new Date(v > 1e12 ? v : Math.round(v * 1000));
}

/** What a NinjaOne status means, whatever it's called: custom statuses sit under a built-in one. */
export type StatusKind = "new" | "open" | "waiting" | "paused" | "resolved" | "closed";

/** NinjaOne's built-in status IDs. */
const BUILT_IN: Record<number, StatusKind> = {
  1000: "new",
  2000: "open",
  3000: "waiting",
  4000: "paused",
  5000: "resolved",
  6000: "closed",
};

export function statusKindByName(name: string | undefined): StatusKind | undefined {
  const n = (name ?? "").toLowerCase();
  if (!n) return undefined;
  if (/clos/.test(n)) return "closed";
  if (/resolv|complet|done/.test(n)) return "resolved";
  if (/wait|pending|customer/.test(n)) return "waiting";
  if (/pause|hold/.test(n)) return "paused";
  if (/\bnew\b/.test(n)) return "new";
  if (/open|progress/.test(n)) return "open";
  return undefined;
}

type StatusLike = { statusId?: number; name?: string; displayName?: string; parentId?: number };

/**
 * The kind of a ticket's status: from the built-in status it falls under (by its ID, then its
 * name), else from its own name; "open" when nothing says otherwise.
 */
export function statusKind(status: StatusLike | undefined, all: readonly N1Status[]): StatusKind {
  if (!status) return "new";
  const byId = new Map(all.map((s) => [s.statusId, s]));
  let root: StatusLike = (status.statusId !== undefined && byId.get(status.statusId)) || status;
  for (let i = 0; i < 10 && root.parentId && byId.has(root.parentId); i++) root = byId.get(root.parentId)!;
  if (root.parentId && BUILT_IN[root.parentId]) return BUILT_IN[root.parentId]!;
  return (
    (root.statusId !== undefined ? BUILT_IN[root.statusId] : undefined) ??
    statusKindByName(root.name) ??
    statusKindByName(root.displayName) ??
    statusKindByName(status.displayName ?? status.name) ??
    "open"
  );
}

/** Incidents and NinjaOne's problems (something broken) are incidents; the rest are requests. */
export function ticketType(t: Pick<N1Ticket, "type">): TicketType {
  return !t.type || t.type === "INCIDENT" || t.type === "PROBLEM" ? "INCIDENT" : "SERVICE_REQUEST";
}

export function ticketStatus(
  type: TicketType,
  kind: StatusKind,
  assigned: boolean,
): { status: TicketStatus; pendingReason: PendingReason | null } {
  const request = type === "SERVICE_REQUEST";
  switch (kind) {
    case "new":
      return { status: !request && assigned ? "ASSIGNED" : "NEW", pendingReason: null };
    case "open":
      return { status: request ? "FULFILLING" : "IN_PROGRESS", pendingReason: null };
    case "waiting":
      return { status: "PENDING", pendingReason: "USER" };
    case "paused":
      return { status: "PENDING", pendingReason: "VENDOR" };
    case "resolved":
      return { status: request ? "FULFILLED" : "RESOLVED", pendingReason: null };
    case "closed":
      return { status: "CLOSED", pendingReason: null };
  }
}

/** NinjaOne's severity is how much is affected: IT Hub's impact. */
export function impactOf(severity: string | undefined): Level {
  if (severity === "CRITICAL" || severity === "MAJOR") return "HIGH";
  if (severity === "MODERATE") return "MEDIUM";
  return "LOW";
}

/** NinjaOne's priority is how soon: IT Hub's urgency ("None" is IT Hub's default, medium). */
export function urgencyOf(priority: string | undefined): Level {
  if (priority === "HIGH" || priority === "CRITICAL" || priority === "URGENT") return "HIGH";
  if (priority === "LOW") return "LOW";
  return "MEDIUM";
}

export function personName(p: Pick<N1Person, "firstName" | "lastName" | "email"> | undefined): string {
  const name = [p?.firstName, p?.lastName].filter(Boolean).join(" ").trim();
  return name || p?.email?.trim() || "Someone in NinjaOne";
}

export function personEmail(p: Pick<N1Person, "email"> | undefined): string | undefined {
  const e = p?.email?.trim().toLowerCase();
  return e && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e) ? e : undefined;
}

/** A board row's fingerprint: when it changes, something on the ticket changed. */
export function rowFingerprint(row: BoardRow): string {
  const sorted = Object.fromEntries(Object.entries(row).sort(([a], [b]) => a.localeCompare(b)));
  return createHash("sha256").update(JSON.stringify(sorted)).digest("hex").slice(0, 32);
}

/** The day a "since" date starts (UTC), for comparing with NinjaOne's created time. */
export function sinceStart(since: string | undefined): Date | undefined {
  return since ? new Date(`${since}T00:00:00Z`) : undefined;
}

/** NinjaOne's ticket in its web app (where the "NinjaOne #1234" link on a ticket goes). */
export function ninjaOneTicketUrl(baseUrl: string, id: number | string): string {
  return `${baseUrl.replace(/\/+$/, "")}/#/ticketing/ticket/${id}`;
}
