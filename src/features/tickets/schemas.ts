import { z } from "zod";
import { FieldDef, ShowIf } from "./catalog/forms";

/**
 * Inputs for the service desk: shared by the Admin pages, their server actions, the ticket UI
 * and (from §10.3.10) the API and its OpenAPI document.
 */

const blankToNull = (v: string | null | undefined) => (v ? v : null);
const optionalId = z
  .union([z.literal(""), z.uuid()])
  .nullish()
  .transform((v) => blankToNull(v));
const name = (what: string) => z.string().trim().min(1, `Give the ${what} a name.`).max(120);
const description = z
  .string()
  .trim()
  .max(1000)
  .nullish()
  .transform((v) => blankToNull(v));

export const LEVELS = ["HIGH", "MEDIUM", "LOW"] as const;
export const PRIORITIES = ["P1", "P2", "P3", "P4", "P5"] as const;
export const TICKET_TYPES_P2 = ["INCIDENT", "SERVICE_REQUEST"] as const;
/** Every record type (Phase 4 adds problems and changes). */
export const TICKET_TYPES = ["INCIDENT", "SERVICE_REQUEST", "PROBLEM", "CHANGE"] as const;

// ── Services and categories

export const ServiceInput = z.object({
  id: z.uuid().optional(),
  name: name("service"),
  description,
  ownerGroupId: optionalId,
  isHarvestCritical: z.boolean().default(false),
  isSiteSystem: z.boolean().default(false),
});
export type ServiceInput = z.input<typeof ServiceInput>;

export const CategoryInput = z.object({
  id: z.uuid().optional(),
  name: name("category"),
  /** Empty for a top-level category; a top-level category's id for a subcategory. */
  parentId: optionalId,
  defaultGroupId: optionalId,
  appliesTo: z
    .array(z.enum(TICKET_TYPES_P2))
    .min(1, "Pick at least one record type.")
    .default([...TICKET_TYPES_P2]),
});
export type CategoryInput = z.input<typeof CategoryInput>;

/** Services, categories, groups, policies, canned responses: turned off rather than deleted. */
export const SetActiveInput = z.object({ id: z.uuid(), isActive: z.boolean() });

// ── Assignment groups

export const AssignmentGroupInput = z.object({
  id: z.uuid().optional(),
  name: name("group"),
  description,
  /** Notified about SLA breaches in the group, with the assignee. */
  teamLeadId: optionalId,
  /** A team mailbox that gets the group's alerts (optional). */
  email: z
    .union([z.literal(""), z.email("Enter a valid email address.")])
    .nullish()
    .transform((v) => blankToNull(v)),
  /** Agents in the group (manual groups; an Entra group's members come from Entra). */
  memberIds: z.array(z.uuid()).max(200).default([]),
});
export type AssignmentGroupInput = z.input<typeof AssignmentGroupInput>;

// ── Priority matrix

export const PriorityMatrixInput = z.object({
  rules: z
    .array(z.object({ impact: z.enum(LEVELS), urgency: z.enum(LEVELS), priority: z.enum(PRIORITIES) }))
    .length(9, "Every impact and urgency pair needs a priority."),
});
export type PriorityMatrixInput = z.input<typeof PriorityMatrixInput>;

// ── SLA policies and calendars

const minutes = z
  .number()
  .int("Whole minutes.")
  .min(1)
  .max(60 * 24 * 365);

export const SlaPolicyInput = z.object({
  id: z.uuid().optional(),
  name: name("policy"),
  priority: z.enum(PRIORITIES),
  ticketTypes: z.array(z.enum(TICKET_TYPES_P2)).min(1, "Pick at least one record type."),
  responseMinutes: minutes,
  /** Empty: best effort (no resolution target). */
  resolutionMinutes: minutes.nullable(),
  calendarId: z.uuid("Pick a calendar."),
  warnAtPercent: z.number().int().min(1).max(99).default(75),
});
export type SlaPolicyInput = z.input<typeof SlaPolicyInput>;

const minuteOfDay = z.number().int().min(0).max(1440);

export const CalendarInput = z
  .object({
    id: z.uuid().optional(),
    name: name("calendar"),
    description,
    timezone: z
      .string()
      .trim()
      .refine((tz) => {
        try {
          new Intl.DateTimeFormat("en-US", { timeZone: tz });
          return true;
        } catch {
          return false;
        }
      }, "Pick a time zone like America/New_York."),
    is24x7: z.boolean().default(false),
    /** Working hours per weekday (0 = Sunday); several spans a day are allowed (e.g. a lunch break). */
    hours: z
      .array(z.object({ weekday: z.number().int().min(0).max(6), startMinute: minuteOfDay, endMinute: minuteOfDay }))
      .max(50)
      .default([]),
  })
  .superRefine((c, ctx) => {
    for (const [i, h] of c.hours.entries()) {
      if (h.startMinute >= h.endMinute) {
        ctx.addIssue({ code: "custom", path: ["hours", i], message: "Each span has to end after it starts." });
      }
    }
    if (!c.is24x7 && c.hours.length === 0) {
      ctx.addIssue({ code: "custom", path: ["hours"], message: "Add working hours, or make it 24x7." });
    }
  });
export type CalendarInput = z.input<typeof CalendarInput>;

/** A fixed date each year (optionally moved off weekends), or the nth weekday of a month. */
export const HolidayRule = z.union([
  z.object({
    month: z.number().int().min(1).max(12),
    day: z.number().int().min(1).max(31),
    /** Saturday → the Friday before, Sunday → the Monday after. */
    observed: z.boolean().default(true),
  }),
  z.object({
    month: z.number().int().min(1).max(12),
    weekday: z.number().int().min(0).max(6),
    /** 1 to 4, or -1 for the last one. */
    nth: z.union([z.literal(-1), z.number().int().min(1).max(4)]),
    /** Days after that weekday, e.g. 1 for "the Friday after Thanksgiving". */
    offsetDays: z.number().int().min(0).max(6).default(0),
  }),
]);
export type HolidayRule = z.output<typeof HolidayRule>;

export const HolidayInput = z
  .object({
    calendarId: z.uuid(),
    name: name("holiday"),
    /** A one-off date (YYYY-MM-DD) ... */
    date: z.iso.date().nullish(),
    /** ... or a rule that repeats every year. */
    rule: HolidayRule.nullish(),
  })
  .refine((h) => !!h.date !== !!h.rule, { message: "Give either a date or a repeating rule.", path: ["date"] });
export type HolidayInput = z.input<typeof HolidayInput>;

export const RemoveHolidayInput = z.object({ calendarId: z.uuid(), name: z.string(), date: z.iso.date().optional() });

export const SeasonalPeriodInput = z.object({
  id: z.uuid().optional(),
  name: name("period"),
  startsOn: z.iso.date(),
  endsOn: z.iso.date(),
  /** Only month and day count; the period comes back every year. */
  repeatsYearly: z.boolean().default(true),
  /** The calendar the clocks use during the period (e.g. longer harvest hours). */
  overrideCalendarId: optionalId,
  /** Raise impact for harvest-critical and site-system services at sites in these divisions. */
  raiseImpactTo: z.enum(LEVELS).nullish(),
  divisionIds: z.array(z.uuid()).max(20).default([]),
});
export type SeasonalPeriodInput = z.input<typeof SeasonalPeriodInput>;

export const DeleteByIdInput = z.object({ id: z.uuid() });

// ── Canned responses and macros

/** What a macro may set on the ticket when it's used. */
export const MacroAction = z.discriminatedUnion("field", [
  z.object({ field: z.literal("status"), value: z.string().min(1).max(40) }),
  z.object({ field: z.literal("pendingReason"), value: z.enum(["USER", "VENDOR", "CHANGE"]) }),
  z.object({ field: z.literal("assignmentGroupId"), value: z.uuid() }),
  z.object({ field: z.literal("urgency"), value: z.enum(LEVELS) }),
  z.object({ field: z.literal("impact"), value: z.enum(LEVELS) }),
  z.object({ field: z.literal("addTag"), value: z.string().trim().min(1).max(60) }),
]);
export type MacroAction = z.output<typeof MacroAction>;

export const CannedResponseInput = z.object({
  id: z.uuid().optional(),
  title: z.string().trim().min(1, "Give it a title.").max(120),
  /** Rich text from the editor; sanitized on the server. */
  bodyHtml: z.string().max(50_000),
  /** Typed after "/" in a reply to insert it, e.g. "/reset". */
  shortcut: z
    .string()
    .trim()
    .max(30)
    .regex(/^$|^[a-z0-9-]+$/, "Lower-case letters, digits and dashes only.")
    .nullish()
    .transform((v) => blankToNull(v)),
  /** Shared with every agent (Admins), or only for the person who wrote it. */
  isShared: z.boolean().default(false),
  groupId: optionalId,
  actions: z.array(MacroAction).max(10).default([]),
});
export type CannedResponseInput = z.input<typeof CannedResponseInput>;

// ── Tickets (§10.3.3)

const richText = z.string().max(200_000);
const ids = (max: number) => z.array(z.uuid()).max(max).default([]);

export const CHANNELS_BY_HAND = ["PORTAL", "PHONE", "WALK_UP", "EMAIL"] as const;

export const CreateTicketInput = z.object({
  /** Problems are IT's (agents only); changes are made with the change form (createChange). */
  type: z.enum(["INCIDENT", "SERVICE_REQUEST", "PROBLEM"]).default("INCIDENT"),
  title: z.string().trim().min(3, "Give it a short title (at least 3 characters).").max(200),
  descriptionHtml: richText.default(""),
  /** The requester's call; agents may change it. */
  urgency: z.enum(LEVELS).default("MEDIUM"),
  /** Agents only; confirms the impact. */
  impact: z.enum(LEVELS).optional(),
  siteId: optionalId,
  serviceId: optionalId,
  categoryId: optionalId,
  subcategoryId: optionalId,
  /** Agents only: the person the ticket is from (default: whoever is logged in). */
  requesterId: z.uuid().optional(),
  /** Someone raising it for another person (a manager for a new hire...). */
  onBehalfOfId: optionalId,
  /** Agents only (quick-create): how it came in. */
  channel: z.enum(CHANNELS_BY_HAND).optional(),
  assignmentGroupId: optionalId,
  assigneeId: optionalId,
  ccUserIds: ids(20),
  /** Files uploaded beforehand (uploadTicketFile without a ticket). */
  attachmentIds: ids(20),
  /** Quick-create: solved while the person was on the phone. */
  resolvedOnFirstContact: z
    .object({ code: z.string().trim().min(1).max(60), notes: z.string().trim().min(1, "Say what fixed it.").max(5000) })
    .optional(),
});
export type CreateTicketInput = z.input<typeof CreateTicketInput>;

/** Agents: fields that can change after creation. Omitted fields stay as they are. */
export const UpdateTicketInput = z.object({
  id: z.uuid(),
  title: z.string().trim().min(3).max(200).optional(),
  urgency: z.enum(LEVELS).optional(),
  impact: z.enum(LEVELS).optional(),
  siteId: optionalId.optional(),
  serviceId: optionalId.optional(),
  categoryId: optionalId.optional(),
  subcategoryId: optionalId.optional(),
  assignmentGroupId: optionalId.optional(),
  assigneeId: optionalId.optional(),
  isMajorIncident: z.boolean().optional(),
});
export type UpdateTicketInput = z.input<typeof UpdateTicketInput>;

export const ChangeStatusInput = z.object({
  id: z.uuid(),
  status: z.enum([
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
    "INVESTIGATING",
    "KNOWN_ERROR",
    "DRAFT",
    "ASSESSMENT",
    "SCHEDULED",
    "IMPLEMENTING",
    "REVIEW",
    "FAILED",
    "BACKED_OUT",
  ]),
  pendingReason: z.enum(["USER", "VENDOR", "CHANGE"]).optional(),
  /** Pending on a change: the change it waits for (its key or id); linked, and its agent is told when it ends. */
  pendingOn: z.string().trim().max(40).optional(),
  /** Required to resolve an incident (spec). */
  resolutionCode: z.string().trim().max(60).optional(),
  resolutionNotes: z.string().trim().max(5000).optional(),
  /** Resolving a problem: also resolve its open incidents, with the same notes (PLAN §13.1 G). */
  resolveIncidents: z.boolean().default(false),
});
export type ChangeStatusInput = z.input<typeof ChangeStatusInput>;

export const AddCommentInput = z.object({
  ticketId: z.uuid(),
  bodyHtml: richText,
  visibility: z.enum(["PUBLIC", "INTERNAL"]).default("PUBLIC"),
  attachmentIds: ids(20),
  /** The canned response used, if any: counted, and its macro steps applied. */
  cannedResponseId: z.uuid().optional(),
  /** Agents: keep this message out of everything sent to AI (spec guardrail). */
  doNotSendToAi: z.boolean().default(false),
});
export type AddCommentInput = z.input<typeof AddCommentInput>;

export const LinkTicketsInput = z.object({
  fromId: z.uuid(),
  /** The other ticket: its id or its key ("INC-000123"). */
  to: z.string().trim().min(1).max(40),
  kind: z.enum(["RELATED", "CAUSED_BY", "DUPLICATE_OF", "PARENT_OF"]),
});
export const UnlinkTicketsInput = z.object({ fromId: z.uuid(), linkId: z.uuid() });

export const PageLinkInput = z.object({ ticketId: z.uuid(), pageId: z.uuid(), anchor: z.string().max(100).nullish() });

export const MergeInput = z.object({
  targetId: z.uuid(),
  sourceIds: z.array(z.uuid()).min(1).max(20),
});

export const SplitInput = z.object({
  commentId: z.uuid(),
  title: z.string().trim().min(3).max(200),
});

export const TimeEntryInput = z.object({
  ticketId: z.uuid(),
  minutes: z.number().int().min(1).max(1440),
  note: z.string().trim().max(500).nullish(),
  workedOn: z.iso.date(),
});

export const RateInput = z.object({
  ticketId: z.uuid(),
  score: z.number().int().min(1).max(5),
  comment: z.string().trim().max(2000).nullish(),
});

// ── Queues and saved filters (§10.3.5)

export const QUEUES = ["mine", "unassigned", "breaching", "group", "all"] as const;

export const TicketFilter = z.object({
  queue: z.enum(QUEUES).default("mine"),
  groupId: z.uuid().optional(),
  /** Open: not resolved or closed. Done: resolved or fulfilled. */
  status: z.enum(["open", "done", "closed", "any"]).default("open"),
  type: z.enum(TICKET_TYPES).optional(),
  priority: z.enum(PRIORITIES).optional(),
  assigneeId: z.uuid().optional(),
  siteId: z.uuid().optional(),
  q: z.string().trim().max(200).optional(),
  sort: z.enum(["due", "priority", "updated", "created"]).default("due"),
  page: z.coerce.number().int().min(1).max(1000).default(1),
});
export type TicketFilter = z.input<typeof TicketFilter>;

export const SavedFilterInput = z.object({
  id: z.uuid().optional(),
  name: z.string().trim().min(1, "Name the queue.").max(60),
  filter: TicketFilter,
  /** Shared with every agent (needs tickets.manageSharedFilters). */
  shared: z.boolean().default(false),
});

export const BulkInput = z.object({
  ids: z.array(z.uuid()).min(1).max(100),
  assigneeId: optionalId.optional(),
  assignmentGroupId: optionalId.optional(),
  status: z.enum(["ASSIGNED", "IN_PROGRESS", "PENDING", "CLOSED"]).optional(),
  urgency: z.enum(LEVELS).optional(),
  impact: z.enum(LEVELS).optional(),
});

/** Admins: the selected tickets into the recycle bin (decision 12d). */
export const BulkDeleteInput = z.object({ ids: z.array(z.uuid()).min(1).max(100) });

// ── The service catalog (§10.3.7): one item, saved whole from Admin → Catalog

export const APPROVER_SOURCES = ["MANAGER", "NAMED_USER", "GROUP"] as const;

export const CatalogItemInput = z
  .object({
    id: z.uuid().optional(),
    slug: z
      .string()
      .trim()
      .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "The web address is lower-case words joined by hyphens (e.g. new-laptop).")
      .max(60),
    name: name("item"),
    description,
    icon: z.string().trim().max(40).nullish(),
    serviceId: optionalId,
    categoryId: optionalId,
    defaultGroupId: optionalId,
    defaultUrgency: z.enum(LEVELS).default("MEDIUM"),
    isActive: z.boolean().default(true),
    sortOrder: z.number().int().min(0).max(1000).default(0),
    fields: z.array(FieldDef).max(40),
    approvals: z
      .array(
        z.object({
          source: z.enum(APPROVER_SOURCES),
          userId: optionalId,
          groupId: optionalId,
        }),
      )
      .max(5),
    tasks: z
      .array(
        z.object({
          id: z.uuid().optional(),
          title: z.string().trim().min(1, "Give each task a title.").max(200),
          description,
          assignmentGroupId: optionalId,
          condition: ShowIf.nullish(),
        }),
      )
      .max(40),
  })
  .superRefine((item, ctx) => {
    const seen = new Set<string>();
    item.fields.forEach((f, i) => {
      if (seen.has(f.key))
        ctx.addIssue({ code: "custom", path: ["fields", i, "key"], message: `Two fields use the key "${f.key}".` });
      if ((f.type === "SELECT" || f.type === "MULTI_SELECT") && !f.options?.length)
        ctx.addIssue({ code: "custom", path: ["fields", i, "options"], message: `"${f.label}" needs some options.` });
      if (f.showIf && !seen.has(f.showIf.field))
        ctx.addIssue({
          code: "custom",
          path: ["fields", i, "showIf"],
          message: `"${f.label}" can only depend on a field above it.`,
        });
      seen.add(f.key);
    });
    item.approvals.forEach((a, i) => {
      if (a.source === "NAMED_USER" && !a.userId)
        ctx.addIssue({
          code: "custom",
          path: ["approvals", i, "userId"],
          message: `Approval step ${i + 1}: pick the person.`,
        });
      if (a.source === "GROUP" && !a.groupId)
        ctx.addIssue({
          code: "custom",
          path: ["approvals", i, "groupId"],
          message: `Approval step ${i + 1}: pick the group.`,
        });
    });
    item.tasks.forEach((t, i) => {
      if (t.condition && !seen.has(t.condition.field))
        ctx.addIssue({
          code: "custom",
          path: ["tasks", i, "condition"],
          message: `Task "${t.title}" depends on a field that isn't on the form.`,
        });
    });
  });
export type CatalogItemInput = z.input<typeof CatalogItemInput>;

// ── The email review queue (§10.3.8): turn a held email into a ticket, add it to one, or discard it

export const ReviewInput = z.discriminatedUnion("action", [
  z.object({ action: z.literal("ticket"), id: z.uuid(), requesterId: z.uuid() }),
  z.object({ action: z.literal("reply"), id: z.uuid(), ticket: z.string().trim().min(1).max(40) }),
  z.object({ action: z.literal("discard"), id: z.uuid() }),
]);
export type ReviewInput = z.input<typeof ReviewInput>;

// ── Admin → Email and the wizard's Email step (§10.3.8)

const domainName = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9.-]+\.[a-z]{2,}$/, "Enter domains like mercerlandmark.com.");

export const EmailSettingsInput = z.object({
  mailbox: z.union([z.literal(""), z.email("Enter the mailbox's email address.").trim().toLowerCase()]),
  /** Empty: the mailbox's own domain. */
  companyDomains: z.array(domainName).max(20).default([]),
});
export type EmailSettingsInput = z.input<typeof EmailSettingsInput>;

const mailServer = z.object({
  host: z.string().trim().max(255),
  port: z.coerce.number().int().min(1, "Enter the port.").max(65535),
  security: z.enum(["tls", "starttls", "none"]),
  username: z.string().trim().max(320),
});

/** How IT Hub reaches the mailbox (decision 42), and the mail server for "imap". */
export const EmailConnectionInput = z.object({
  connection: z.enum(["signin", "app", "imap"]),
  imap: mailServer.optional(),
  smtp: mailServer.optional(),
  /** The IMAP (and SMTP) password; empty keeps the saved one. */
  password: z.string().max(1000).optional(),
  /** Only when SMTP has its own username; empty keeps the saved one. */
  smtpPassword: z.string().max(1000).optional(),
});
export type EmailConnectionInput = z.input<typeof EmailConnectionInput>;

export const EmailSwitchInput = z.object({
  enabled: z.boolean(),
  /** Turning on: the Admin confirms NinjaOne no longer reads the mailbox (proposal B). */
  ninjaOneStopped: z.boolean().optional(),
});
export type EmailSwitchInput = z.input<typeof EmailSwitchInput>;

// ── Notifications (§10.3.9)

export const MarkReadInput = z.union([
  z.object({ ids: z.array(z.uuid()).min(1).max(200) }),
  z.object({ all: z.literal(true) }),
]);
export type MarkReadInput = z.input<typeof MarkReadInput>;

export const NotificationPrefsInput = z.object({
  prefs: z
    .array(z.object({ event: z.string().max(60), channel: z.enum(["IN_APP", "EMAIL", "TEAMS"]), enabled: z.boolean() }))
    .max(100),
});
export type NotificationPrefsInput = z.input<typeof NotificationPrefsInput>;

// ── Problems (PLAN.md §13.1 G)

export const CreateProblemInput = z.object({
  /** The incidents it's raised from (the queue's bulk bar, the digest); none for a blank one. */
  incidentIds: z.array(z.uuid()).max(50).default([]),
  /** Default: the first incident's title. */
  title: z.string().trim().min(3, "Give it a short title (at least 3 characters).").max(200).optional(),
});
export type CreateProblemInput = z.input<typeof CreateProblemInput>;

export const ProblemDetailsInput = z.object({
  id: z.uuid(),
  /** "" clears it. */
  rootCause: z.string().trim().max(10_000),
  workaround: z.string().trim().max(10_000),
});
export type ProblemDetailsInput = z.input<typeof ProblemDetailsInput>;

export const ProblemIncidentInput = z.object({
  problemId: z.uuid(),
  /** The incident's key ("INC-000123") or id. */
  incident: z.string().trim().min(1, "Enter an incident number.").max(40),
});
export const UnlinkIncidentInput = z.object({ problemId: z.uuid(), incidentId: z.uuid() });
export const KnownErrorInput = z.object({ id: z.uuid() });

// ── Changes (PLAN.md §13.1 H–I)

export const CHANGE_TYPES = ["STANDARD", "NORMAL", "EMERGENCY"] as const;

/** A date and time in the business time zone, as a datetime-local input gives it ("2027-01-14T22:00"). */
export const localDateTime = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/, "Pick a date and a time.");
const optionalWhen = z
  .union([z.literal(""), localDateTime])
  .nullish()
  .transform((v) => v || null);
const plan = z.string().trim().max(10_000).default("");

/** The change form: a new change (no id) or the fields of one in Draft or Assessment. */
export const ChangeInput = z.object({
  id: z.uuid().optional(),
  changeType: z.enum(CHANGE_TYPES).default("NORMAL"),
  /** Standard changes: the pre-approved template it comes from. */
  templateId: optionalId,
  title: z.string().trim().min(3, "Give it a short title (at least 3 characters).").max(200),
  reason: z.string().trim().min(1, "Say why it's needed.").max(5000),
  /** Question ID → the position of the answer picked. */
  riskAnswers: z.record(z.string().max(40), z.number().int().min(0).max(9)).default({}),
  impact: plan,
  implementationPlan: plan,
  testPlan: plan,
  backoutPlan: plan,
  plannedStart: optionalWhen,
  plannedEnd: optionalWhen,
  serviceIds: ids(50),
  siteIds: ids(100),
  /** Who implements it (an agent; default: whoever raises it). */
  assigneeId: optionalId,
  assignmentGroupId: optionalId,
});
export type ChangeInput = z.input<typeof ChangeInput>;

/** Admin → Changes: a pre-approved Standard change; its fields fill the change form. */
export const StandardTemplateInput = z.object({
  id: z.uuid().optional(),
  name: name("template"),
  description,
  isActive: z.boolean().default(true),
  title: z.string().trim().max(200).default(""),
  reason: plan,
  impact: plan,
  implementationPlan: plan,
  testPlan: plan,
  backoutPlan: plan,
  serviceIds: ids(50),
  /** The checklist each change from it starts with. */
  tasks: z.array(z.string().trim().min(1).max(200)).max(30).default([]),
});
export type StandardTemplateInput = z.input<typeof StandardTemplateInput>;

/** What a Standard template holds (`standard_change_templates.defaults`). */
export const StandardTemplateDefaults = StandardTemplateInput.pick({
  title: true,
  reason: true,
  impact: true,
  implementationPlan: true,
  testPlan: true,
  backoutPlan: true,
  serviceIds: true,
  tasks: true,
});
export type StandardTemplateDefaults = z.output<typeof StandardTemplateDefaults>;

/** Admin → Changes: a time no change should (warn) or may (block) happen in. */
export const BlackoutWindowInput = z
  .object({
    id: z.uuid().optional(),
    name: name("blackout window"),
    startsAt: localDateTime,
    endsAt: localDateTime,
    blocking: z.boolean().default(false),
    reason: description,
    /** None: every service. */
    serviceIds: ids(50),
  })
  .refine((b) => b.endsAt > b.startsAt, { message: "It has to end after it starts.", path: ["endsAt"] });
export type BlackoutWindowInput = z.input<typeof BlackoutWindowInput>;

/** Admin → Changes: who approves, and where Known error pages go. */
export const ChangeSettingsInput = z.object({
  approvalGroupId: optionalId,
  knownErrorBookId: optionalId,
});
