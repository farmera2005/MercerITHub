import { z } from "zod";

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
