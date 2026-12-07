import "server-only";
import { createHash } from "node:crypto";
import { queueTicketResolved } from "@/features/ai/tickets";
import { sanitizeHtml } from "@/features/docs/content/sanitize";
import { priorityFor, type Matrix } from "@/features/tickets/sla/seasons";
import { DONE, FINAL, ticketKey } from "@/features/tickets/state-machines";
import { htmlToText } from "@/features/tickets/text";
import type { Prisma } from "@/generated/prisma/client";
import type { CommentVisibility, Level, PendingReason, TicketStatus, TicketType } from "@/generated/prisma/enums";
import { SYSTEM_USERS, systemActor } from "@/server/actor";
import { audit } from "@/server/audit";
import { rolesWith } from "@/server/authz";
import { db, type Tx } from "@/server/db";
import { logger } from "@/server/logger";
import { mutate } from "@/server/mutate";
import {
  NinjaOneError,
  rowTicketId,
  type BoardRow,
  type N1LogEntry,
  type N1Person,
  type N1Status,
  type N1Ticket,
  type NinjaOneApi,
} from "./client";
import {
  impactOf,
  n1Time,
  personEmail,
  personName,
  rowFingerprint,
  sinceStart,
  statusKind,
  ticketStatus,
  ticketType,
  urgencyOf,
  type StatusKind,
} from "./mapping";

/**
 * Brings NinjaOne's tickets into IT Hub (decision 45, PLAN.md §10.9). One engine for both runs:
 * "import" fetches every ticket on the board; "pull" only those that are new, whose board row
 * changed, or that were open last time. Nothing is written to NinjaOne.
 *
 * Tickets are written directly (one transaction per ticket, with its audit event), not through
 * createTicket(): an import sends no notifications, starts no SLA clocks and runs no AI triage.
 */

export const NINJAONE = "ninjaone";
const actor = () => systemActor("ninjaone");

export type SyncMode = "import" | "pull";

export interface SyncCounts {
  /** Tickets on the board. */
  seen: number;
  created: number;
  updated: number;
  unchanged: number;
  /** Not brought over: created before the "since" date, or deleted in IT Hub. */
  skipped: number;
  failed: number;
  /** Comments added. */
  comments: number;
  /** People added to IT Hub (requesters it didn't know). */
  people: number;
  /** Imported before, but gone from NinjaOne since. */
  gone: number;
}

export interface SyncWarning {
  type: "ticket" | "person" | "type";
  sourceId?: string;
  message: string;
}

export interface SyncReport {
  mode: SyncMode;
  counts: SyncCounts;
  warnings: SyncWarning[];
  requests: number;
}

export interface SyncOptions {
  mode: SyncMode;
  boardId: number;
  /** Only tickets created on or after this day (YYYY-MM-DD). */
  since?: string;
  onProgress?: (p: { phase: string; done: number; total: number }) => Promise<void> | void;
}

/** What IT Hub last took from NinjaOne: a field is applied again only when NinjaOne's value moves. */
interface Applied {
  type: TicketType;
  title: string;
  descriptionHtml: string;
  status: TicketStatus;
  pendingReason: PendingReason | null;
  impact: Level;
  urgency: Level;
  assigneeId: string | null;
}

interface TicketRefMeta {
  version?: number;
  /** The board row's fingerprint at the last run. */
  row?: string;
  /** Open in NinjaOne at the last run: a pull looks at it again. */
  open: boolean;
  /** Gone from NinjaOne (404). */
  gone?: boolean;
  descriptionEntryId?: number;
  applied: Applied;
}

interface MappedComment {
  entryId: number;
  visibility: CommentVisibility;
  html: string;
  text: string;
  createdAt: Date;
  authorId: string | null;
  authorEmail: string | null;
}

interface Mapped extends Applied {
  kind: StatusKind;
  descriptionText: string;
  descriptionEntryId?: number;
  requesterId: string;
  createdAt: Date;
  doneAt?: Date;
  firstRespondedAt?: Date;
  resolutionNotes?: string;
  tags: string[];
  ccUserIds: string[];
  comments: MappedComment[];
}

const MAX_WARNINGS = 200;
const ENTRY_TYPES_AS_COMMENTS = new Set(["COMMENT", "DESCRIPTION"]);

const escapeHtml = (s: string) =>
  s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

function entryHtml(e: Pick<N1LogEntry, "htmlBody" | "body">): string {
  if (e.htmlBody?.trim()) return sanitizeHtml(e.htmlBody);
  const text = e.body?.trim();
  return text
    ? text
        .split(/\n{2,}/)
        .map((p) => `<p>${escapeHtml(p).replace(/\n/g, "<br>")}</p>`)
        .join("")
    : "";
}

const hash = (v: unknown) => createHash("sha256").update(JSON.stringify(v)).digest("hex").slice(0, 32);

type UserRow = { id: string; roles: string[]; isActive: boolean; siteId: string | null };

/** The run's lookups: NinjaOne's statuses and people, and IT Hub's users, groups and matrix. */
class Run {
  readonly counts: SyncCounts = {
    seen: 0,
    created: 0,
    updated: 0,
    unchanged: 0,
    skipped: 0,
    failed: 0,
    comments: 0,
    people: 0,
    gone: 0,
  };
  readonly warnings: SyncWarning[] = [];
  private readonly users = new Map<string, UserRow | null>();
  private readonly warned = new Set<string>();
  private readonly divisions = new Map<string, string | null>();
  byUid = new Map<string, N1Person>();
  techById = new Map<number, N1Person>();
  statuses: N1Status[] = [];
  matrix = { HIGH: {}, MEDIUM: {}, LOW: {} } as Matrix;
  groupId: string | null = null;
  since?: Date;

  constructor(readonly api: NinjaOneApi) {}

  warn(w: SyncWarning, onceKey?: string) {
    if (onceKey) {
      if (this.warned.has(onceKey)) return;
      this.warned.add(onceKey);
    }
    if (this.warnings.length < MAX_WARNINGS) this.warnings.push(w);
  }

  async load(since?: string) {
    this.since = sinceStart(since);
    const [statuses, people, rules, group] = await Promise.all([
      this.api.statuses(),
      this.api.people(),
      db.priorityRule.findMany(),
      db.group.findFirst({
        where: { isAssignmentGroup: true, isActive: true },
        orderBy: { createdAt: "asc" },
        select: { id: true },
      }),
    ]);
    this.statuses = statuses;
    for (const p of people) {
      if (p.uid) this.byUid.set(p.uid, p);
      if (p.userType === "TECHNICIAN" && p.id !== undefined) this.techById.set(p.id, p);
    }
    for (const r of rules) this.matrix[r.impact][r.urgency] = r.priority;
    this.groupId = group?.id ?? null;
  }

  async user(email: string | undefined): Promise<UserRow | null> {
    if (!email) return null;
    if (!this.users.has(email)) {
      const u = await db.user.findFirst({
        where: { email: { equals: email, mode: "insensitive" }, kind: { not: "SYSTEM" } },
        select: { id: true, roles: true, isActive: true, siteId: true },
      });
      this.users.set(email, u);
    }
    return this.users.get(email) ?? null;
  }

  /** The requester: someone IT Hub knows by email, else added now (as the directory sync would). */
  async requester(uid: string | undefined): Promise<UserRow | null> {
    const p = uid ? this.byUid.get(uid) : undefined;
    const email = personEmail(p);
    if (!email) return null;
    const known = await this.user(email);
    if (known) return known;
    const created = await mutate(actor(), async (tx) => {
      const u = await tx.user.create({
        data: { kind: "ENTRA", email, name: personName(p) },
        select: { id: true, roles: true, isActive: true, siteId: true },
      });
      await audit(tx, {
        action: "user.create",
        entityType: "user",
        entityId: u.id,
        summary: `Added ${personName(p)} from NinjaOne (the requester of a ticket brought over)`,
      });
      return u;
    });
    this.counts.people++;
    this.users.set(email, created);
    return created;
  }

  /** The assignee: a technician IT Hub knows as an agent; else unassigned, said once. */
  async assignee(technicianId: number | undefined): Promise<string | null> {
    if (technicianId === undefined) return null;
    const p = this.techById.get(technicianId);
    const email = personEmail(p);
    const u = await this.user(email);
    if (u?.isActive && u.roles.some((r) => (rolesWith("tickets.work") as string[]).includes(r))) return u.id;
    this.warn(
      {
        type: "person",
        sourceId: `technician:${technicianId}`,
        message: p
          ? `${personName(p)}${email ? ` (${email})` : ""} isn't an agent in IT Hub, so their tickets come over unassigned.`
          : `Technician ${technicianId} isn't in NinjaOne's user list, so their tickets come over unassigned.`,
      },
      `tech:${technicianId}`,
    );
    return null;
  }

  async author(
    uid: string | undefined,
  ): Promise<{ authorId: string | null; authorEmail: string | null; name?: string }> {
    const p = uid ? this.byUid.get(uid) : undefined;
    const email = personEmail(p);
    const u = await this.user(email);
    return { authorId: u?.id ?? null, authorEmail: u ? null : (email ?? null), name: p ? personName(p) : undefined };
  }

  async divisionOf(siteId: string | null): Promise<string | null> {
    if (!siteId) return null;
    if (!this.divisions.has(siteId)) {
      const s = await db.site.findUnique({ where: { id: siteId }, select: { divisionId: true } });
      this.divisions.set(siteId, s?.divisionId ?? null);
    }
    return this.divisions.get(siteId) ?? null;
  }

  /** NinjaOne's ticket and log, as IT Hub's ticket. */
  async map(t: N1Ticket, entries: N1LogEntry[]): Promise<Mapped> {
    const type = ticketType(t);
    const kind = statusKind(t.status, this.statuses);
    const assigneeId = await this.assignee(t.assignedAppUserId);
    const { status, pendingReason } = ticketStatus(type, kind, !!assigneeId);
    const requester = await this.requester(t.requesterUid);
    const createdAt = n1Time(t.createTime) ?? n1Time(entries[0]?.createTime) ?? new Date();
    const content = entries.filter((e) => ENTRY_TYPES_AS_COMMENTS.has(e.type ?? "") && !e.system);
    const description = content.find((e) => e.type === "DESCRIPTION");
    const descriptionHtml = description ? entryHtml(description) : "";
    const comments: MappedComment[] = [];
    let firstRespondedAt: Date | undefined;
    let lastTech: string | undefined;
    for (const e of content) {
      if (e === description) continue;
      let html = entryHtml(e);
      if (!html) continue;
      const who = await this.author(e.appUserContactUid);
      if (!who.authorId && !who.authorEmail) {
        html = `<p><strong>${escapeHtml(who.name ?? "NinjaOne")}</strong> (in NinjaOne):</p>${html}`;
      }
      const at = n1Time(e.createTime) ?? createdAt;
      const visibility: CommentVisibility = e.publicEntry === true ? "PUBLIC" : "INTERNAL";
      const tech = e.appUserContactType === "TECHNICIAN";
      if (tech && visibility === "PUBLIC" && !firstRespondedAt) firstRespondedAt = at;
      if (tech) lastTech = htmlToText(html);
      comments.push({ entryId: e.id, visibility, html, text: htmlToText(html), createdAt: at, ...who });
    }
    const done = kind === "resolved" || kind === "closed";
    const lastAt = n1Time(entries.filter((e) => !e.system).at(-1)?.createTime ?? entries.at(-1)?.createTime);
    const ccUserIds: string[] = [];
    for (const email of t.ccList?.emails ?? []) {
      const u = await this.user(personEmail({ email }));
      if (u && u.id !== requester?.id && !ccUserIds.includes(u.id)) ccUserIds.push(u.id);
    }
    return {
      type,
      kind,
      title: (t.subject?.trim() || `NinjaOne ticket ${t.id}`).slice(0, 300),
      descriptionHtml,
      descriptionText: htmlToText(descriptionHtml),
      descriptionEntryId: description?.id,
      status,
      pendingReason,
      impact: impactOf(t.severity),
      urgency: urgencyOf(t.priority),
      assigneeId,
      requesterId: requester?.id ?? SYSTEM_USERS.ninjaone.id,
      createdAt,
      doneAt: done ? (lastAt && lastAt > createdAt ? lastAt : createdAt) : undefined,
      firstRespondedAt,
      resolutionNotes: done && lastTech ? lastTech.slice(0, 2000) : undefined,
      tags: [...new Set((t.tags ?? []).map((x) => x.trim()).filter(Boolean))].slice(0, 20),
      ccUserIds,
      comments,
    };
  }
}

const appliedOf = (m: Mapped): Applied => ({
  type: m.type,
  title: m.title,
  descriptionHtml: m.descriptionHtml,
  status: m.status,
  pendingReason: m.pendingReason,
  impact: m.impact,
  urgency: m.urgency,
  assigneeId: m.assigneeId,
});

const isDone = (s: TicketStatus) => DONE.includes(s) || FINAL.includes(s);

/** Resolution and closing times for a status (null when it isn't resolved). */
function doneFields(m: Mapped, status: TicketStatus) {
  if (!isDone(status)) return { resolvedAt: null, closedAt: null };
  const at = m.doneAt ?? m.createdAt;
  return {
    resolvedAt: at,
    resolvedById: m.assigneeId,
    closedAt: status === "CLOSED" ? at : null,
    resolutionNotes: m.resolutionNotes ?? null,
  };
}

async function addTags(tx: Tx, ticketId: string, tags: string[]) {
  for (const name of tags) {
    const tag = await tx.tag.upsert({
      where: { name_value: { name, value: "" } },
      create: { name, value: "" },
      update: {},
    });
    const has = await tx.tagging.findFirst({ where: { tagId: tag.id, ticketId } });
    if (!has) await tx.tagging.create({ data: { tagId: tag.id, ticketId } });
  }
}

async function addComments(tx: Tx, ticketId: string, comments: MappedComment[]) {
  for (const c of comments) {
    const row = await tx.ticketComment.create({
      data: {
        ticketId,
        authorId: c.authorId,
        authorEmail: c.authorEmail,
        visibility: c.visibility,
        channel: "IMPORT",
        bodyHtml: c.html,
        bodyText: c.text,
        createdAt: c.createdAt,
      },
    });
    await tx.externalRef.create({
      data: {
        system: NINJAONE,
        externalType: "log-entry",
        externalId: String(c.entryId),
        entityType: "ticket_comment",
        entityId: row.id,
      },
    });
  }
}

type TicketRef = { id: string; entityId: string; contentHash: string | null; metadata: TicketRefMeta };

async function loadRefs(): Promise<Map<number, TicketRef>> {
  const rows = await db.externalRef.findMany({
    where: { system: NINJAONE, externalType: "ticket" },
    select: { id: true, externalId: true, entityId: true, contentHash: true, metadata: true },
  });
  return new Map(rows.map((r) => [Number(r.externalId), { ...r, metadata: r.metadata as unknown as TicketRefMeta }]));
}

/**
 * Bookkeeping on a ticket's link to NinjaOne (the row fingerprint, open or not): not a change to
 * anything people see, so written without an audit event, like an import's progress.
 */
async function touchRef(ref: TicketRef, meta: Partial<TicketRefMeta>, contentHash?: string) {
  const next = { ...ref.metadata, ...meta };
  if (JSON.stringify(next) === JSON.stringify(ref.metadata) && (contentHash ?? ref.contentHash) === ref.contentHash)
    return;
  await db.externalRef.update({
    where: { id: ref.id },
    data: { metadata: next as unknown as Prisma.InputJsonValue, ...(contentHash ? { contentHash } : {}) },
  });
  ref.metadata = next;
  if (contentHash) ref.contentHash = contentHash;
}

async function createFromNinjaOne(run: Run, t: N1Ticket, m: Mapped, contentHash: string, row?: string) {
  const site = m.requesterId
    ? await db.user.findUnique({ where: { id: m.requesterId }, select: { siteId: true } })
    : null;
  const siteId = site?.siteId ?? null;
  const divisionId = await run.divisionOf(siteId);
  const meta: TicketRefMeta = {
    version: t.version,
    row,
    open: !isDone(m.status),
    descriptionEntryId: m.descriptionEntryId,
    applied: appliedOf(m),
  };
  await mutate(
    actor(),
    async (tx) => {
      const ticket = await tx.ticket.create({
        data: {
          type: m.type,
          number: 0, // next in the type's sequence (trigger)
          title: m.title,
          descriptionHtml: m.descriptionHtml,
          descriptionText: m.descriptionText,
          status: m.status,
          pendingReason: m.pendingReason,
          channel: "IMPORT",
          requesterId: m.requesterId,
          siteId,
          divisionId,
          impact: m.impact,
          impactConfirmed: true,
          urgency: m.urgency,
          priority: priorityFor(run.matrix, m.impact, m.urgency),
          assignmentGroupId: run.groupId,
          assigneeId: m.assigneeId,
          firstRespondedAt: m.firstRespondedAt ?? null,
          ...doneFields(m, m.status),
          createdAt: m.createdAt,
        },
      });
      for (const userId of m.ccUserIds) {
        await tx.ticketParticipant.create({ data: { ticketId: ticket.id, userId, role: "CC" } });
      }
      await addComments(tx, ticket.id, m.comments);
      await addTags(tx, ticket.id, m.tags);
      await tx.externalRef.create({
        data: {
          system: NINJAONE,
          externalType: "ticket",
          externalId: String(t.id),
          entityType: "ticket",
          entityId: ticket.id,
          contentHash,
          metadata: meta as unknown as Prisma.InputJsonValue,
        },
      });
      await audit(tx, {
        action: "ticket.import",
        entityType: "ticket",
        entityId: ticket.id,
        summary: `${ticketKey(ticket)} brought over from NinjaOne #${t.id}: ${ticket.title}`,
        after: { source: `ninjaone:${t.id}`, status: ticket.status, comments: m.comments.length },
      });
      if (isDone(m.status)) queueTicketResolved(ticket.id);
    },
    { timeout: 60_000 },
  );
  run.counts.created++;
  run.counts.comments += m.comments.length;
}

async function updateFromNinjaOne(run: Run, t: N1Ticket, m: Mapped, ref: TicketRef, contentHash: string, row?: string) {
  const current = await db.ticket.findUnique({
    where: { id: ref.entityId },
    select: {
      id: true,
      type: true,
      number: true,
      title: true,
      descriptionHtml: true,
      status: true,
      pendingReason: true,
      impact: true,
      urgency: true,
      assigneeId: true,
      reopenCount: true,
      deletedAt: true,
    },
  });
  const meta: TicketRefMeta = {
    ...ref.metadata,
    version: t.version,
    row,
    open: !isDone(m.status),
    gone: false,
    descriptionEntryId: ref.metadata.descriptionEntryId ?? m.descriptionEntryId,
    applied: appliedOf(m),
  };
  if (!current || current.deletedAt) {
    run.counts.skipped++;
    run.warn({
      type: "ticket",
      sourceId: String(t.id),
      message: `NinjaOne #${t.id} was brought over before but has been deleted in IT Hub since; left deleted.`,
    });
    await touchRef(ref, { ...meta, open: false }, contentHash);
    return;
  }
  const a = ref.metadata.applied;
  const data: Prisma.TicketUncheckedUpdateInput = {};
  const changed: string[] = [];
  // A field moves only when NinjaOne's value moved since the last run, and IT Hub doesn't have it.
  if (m.title !== a.title && m.title !== current.title) {
    data.title = m.title;
    changed.push("title");
  }
  if (m.descriptionHtml !== a.descriptionHtml && m.descriptionHtml !== current.descriptionHtml) {
    data.descriptionHtml = m.descriptionHtml;
    data.descriptionText = m.descriptionText;
    changed.push("description");
  }
  if (
    (m.status !== a.status || m.pendingReason !== a.pendingReason) &&
    (m.status !== current.status || m.pendingReason !== current.pendingReason)
  ) {
    data.status = m.status;
    data.pendingReason = m.pendingReason;
    Object.assign(data, doneFields(m, m.status));
    if (isDone(current.status) && !isDone(m.status)) data.reopenCount = current.reopenCount + 1;
    changed.push("status");
  }
  const impact = m.impact !== a.impact && m.impact !== current.impact ? m.impact : current.impact;
  const urgency = m.urgency !== a.urgency && m.urgency !== current.urgency ? m.urgency : current.urgency;
  if (impact !== current.impact || urgency !== current.urgency) {
    Object.assign(data, { impact, urgency, priority: priorityFor(run.matrix, impact, urgency) });
    changed.push("priority");
  }
  if (m.assigneeId !== a.assigneeId && m.assigneeId !== current.assigneeId) {
    data.assigneeId = m.assigneeId;
    changed.push("assignee");
  }
  if (m.type !== a.type && m.type !== current.type) {
    run.warn({
      type: "type",
      sourceId: String(t.id),
      message: `NinjaOne #${t.id} changed type; ${ticketKey(current)} keeps its type (its number belongs to it).`,
    });
  }
  const known = new Set(
    (
      await db.externalRef.findMany({
        where: {
          system: NINJAONE,
          externalType: "log-entry",
          externalId: { in: m.comments.map((c) => String(c.entryId)) },
        },
        select: { externalId: true },
      })
    ).map((r) => r.externalId),
  );
  const fresh = m.comments.filter((c) => !known.has(String(c.entryId)) && c.entryId !== meta.descriptionEntryId);
  if (!changed.length && !fresh.length) {
    run.counts.unchanged++;
    await touchRef(ref, meta, contentHash);
    return;
  }
  await mutate(
    actor(),
    async (tx) => {
      if (changed.length) await tx.ticket.update({ where: { id: current.id }, data });
      await addComments(tx, current.id, fresh);
      await addTags(tx, current.id, m.tags);
      await tx.externalRef.update({
        where: { id: ref.id },
        data: { contentHash, metadata: meta as unknown as Prisma.InputJsonValue },
      });
      await audit(tx, {
        action: "ticket.import.update",
        entityType: "ticket",
        entityId: current.id,
        summary: `${ticketKey(current)} updated from NinjaOne #${t.id}${changed.length ? ` (${changed.join(", ")})` : ""}${fresh.length ? `, ${fresh.length} new comment(s)` : ""}`,
        after: { source: `ninjaone:${t.id}`, changed, comments: fresh.length },
      });
      if (data.status && isDone(m.status) && !isDone(current.status)) queueTicketResolved(current.id);
    },
    { timeout: 60_000 },
  );
  ref.metadata = meta;
  ref.contentHash = contentHash;
  run.counts.updated++;
  run.counts.comments += fresh.length;
}

/** Errors that stop the whole run (NinjaOne can't be reached or refuses IT Hub). */
const fatal = (err: unknown) =>
  err instanceof NinjaOneError && (err.kind === "auth" || err.kind === "scope" || err.kind === "unreachable");

export async function syncNinjaOne(api: NinjaOneApi, opts: SyncOptions): Promise<SyncReport> {
  const run = new Run(api);
  await opts.onProgress?.({ phase: "Reading NinjaOne's statuses and people", done: 0, total: 0 });
  await run.load(opts.since);
  const refs = await loadRefs();

  // 1. The board: which tickets there are, and whether their rows changed.
  const rows = new Map<number, BoardRow>();
  for await (const page of api.boardRows(opts.boardId)) {
    for (const r of page) {
      const id = rowTicketId(r);
      if (id === undefined) {
        throw new NinjaOneError(
          "NinjaOne's board didn't return ticket IDs (no id column). Pick another board, such as All tickets.",
          "data",
        );
      }
      rows.set(id, r);
    }
    await opts.onProgress?.({ phase: "Reading NinjaOne's board", done: rows.size, total: 0 });
  }
  run.counts.seen = rows.size;

  // 2. Which to fetch: an import fetches all; a pull, the new, the changed and the open ones
  //    (open ones that left the board too: a board of open tickets drops them when they close).
  const todo: Array<{ id: number; row?: string }> = [];
  for (const [id, r] of rows) {
    const ref = refs.get(id);
    const fp = rowFingerprint(r);
    const created = n1Time(typeof r.createTime === "number" ? r.createTime : undefined);
    if (!ref && run.since && created && created < run.since) {
      run.counts.skipped++;
      continue;
    }
    if (opts.mode === "import" || !ref || ref.metadata.row !== fp || ref.metadata.open) todo.push({ id, row: fp });
    else run.counts.unchanged++;
  }
  for (const [id, ref] of refs) {
    if (!rows.has(id) && ref.metadata.open && !ref.metadata.gone) todo.push({ id });
  }

  // 3. Each ticket: fetch, map, create or update.
  let done = 0;
  for (const { id, row } of todo) {
    if (done % 10 === 0) await opts.onProgress?.({ phase: "Bringing tickets over", done, total: todo.length });
    done++;
    const ref = refs.get(id);
    try {
      const t = await api.ticket(id);
      if (!t || t.deleted) {
        if (ref) {
          run.counts.gone++;
          await touchRef(ref, { open: false, gone: true });
        }
        continue;
      }
      const created = n1Time(t.createTime);
      if (!ref && run.since && created && created < run.since) {
        run.counts.skipped++;
        continue;
      }
      const entries = await api.logEntries(id);
      const m = await run.map(t, entries);
      const contentHash = hash({ a: appliedOf(m), c: m.comments.map((c) => c.entryId), t: m.tags, v: t.version });
      if (ref && ref.contentHash === contentHash) {
        run.counts.unchanged++;
        await touchRef(ref, { row: row ?? ref.metadata.row, open: !isDone(m.status), gone: false });
        continue;
      }
      if (ref) await updateFromNinjaOne(run, t, m, ref, contentHash, row ?? ref.metadata.row);
      else await createFromNinjaOne(run, t, m, contentHash, row);
    } catch (err) {
      if (fatal(err)) throw err;
      run.counts.failed++;
      logger.warn({ err, ninjaOneTicket: id }, "NinjaOne ticket couldn't be brought over");
      run.warn({
        type: "ticket",
        sourceId: String(id),
        message: `NinjaOne #${id} couldn't be brought over: ${(err as Error).message}`.slice(0, 400),
      });
    }
  }
  await opts.onProgress?.({ phase: "Done", done: todo.length, total: todo.length });
  return { mode: opts.mode, counts: run.counts, warnings: run.warnings, requests: api.requests };
}
