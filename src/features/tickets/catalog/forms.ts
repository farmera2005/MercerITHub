import { z } from "zod";

/**
 * Catalog forms (PLAN.md §10.2): an item's form is a list of fields; the zod schema that checks a
 * submission is built from that list. Pure, shared by the form builder, the request form and
 * the service.
 */

export const FIELD_TYPES = [
  "TEXT",
  "TEXTAREA",
  "SELECT",
  "MULTI_SELECT",
  "CHECKBOX",
  "USER",
  "DATE",
  "SITE",
  "ATTACHMENT",
] as const;
export type FieldType = (typeof FIELD_TYPES)[number];

export const FIELD_LABELS: Record<FieldType, string> = {
  TEXT: "Short text",
  TEXTAREA: "Long text",
  SELECT: "Pick one",
  MULTI_SELECT: "Pick several",
  CHECKBOX: "Yes / no",
  USER: "A person",
  DATE: "A date",
  SITE: "A site",
  ATTACHMENT: "Files",
};

/** Show a field only when another field has a value (e.g. "Model" when "Item" is Laptop). */
export const ShowIf = z.object({ field: z.string(), equals: z.union([z.string(), z.boolean()]) });
export type ShowIf = z.infer<typeof ShowIf>;

export const FieldDef = z.object({
  key: z
    .string()
    .trim()
    .regex(
      /^[a-z][a-zA-Z0-9]{0,39}$/,
      "Keys start with a lower-case letter: letters and digits only (e.g. startDate).",
    ),
  label: z.string().trim().min(1, "Give the field a label.").max(120),
  type: z.enum(FIELD_TYPES),
  required: z.boolean().default(false),
  helpText: z.string().trim().max(300).nullish(),
  /** SELECT / MULTI_SELECT. */
  options: z.array(z.string().trim().min(1).max(100)).max(50).nullish(),
  showIf: ShowIf.nullish(),
});
export type FieldDef = z.input<typeof FieldDef>;

/**
 * The person field that names the manager who approves (design D): a USER field with the key
 * "manager". Items without one go to the requester's manager in Entra.
 */
export const MANAGER_FIELD_KEY = "manager";

export function isShown(field: Pick<FieldDef, "showIf">, data: Record<string, unknown>): boolean {
  if (!field.showIf) return true;
  return data[field.showIf.field] === field.showIf.equals;
}

const isEmpty = (v: unknown) =>
  v === undefined || v === null || v === "" || v === false || (Array.isArray(v) && v.length === 0);

/**
 * The zod schema for a submission. Hidden fields (show-if not met) are dropped; required fields
 * must have a value; options must be among the field's options.
 */
export function formSchema(fields: FieldDef[]) {
  return z.record(z.string(), z.unknown()).transform((data, ctx) => {
    const out: Record<string, unknown> = {};
    for (const f of fields) {
      if (!isShown(f, data)) continue;
      const v = data[f.key];
      if (isEmpty(v)) {
        if (f.required && f.type !== "CHECKBOX") {
          ctx.addIssue({ code: "custom", path: [f.key], message: `${f.label}: required.` });
        }
        if (f.type === "CHECKBOX") out[f.key] = false;
        continue;
      }
      const issue = (message: string) =>
        ctx.addIssue({ code: "custom", path: [f.key], message: `${f.label}: ${message}` });
      switch (f.type) {
        case "TEXT":
        case "TEXTAREA":
          if (typeof v !== "string") issue("expected text.");
          else if (v.length > (f.type === "TEXT" ? 300 : 5000)) issue("too long.");
          else out[f.key] = v.trim();
          break;
        case "SELECT":
          if (typeof v !== "string" || !(f.options ?? []).includes(v)) issue("pick one of the options.");
          else out[f.key] = v;
          break;
        case "MULTI_SELECT":
          if (!Array.isArray(v) || v.some((x) => typeof x !== "string" || !(f.options ?? []).includes(x))) {
            issue("pick from the options.");
          } else out[f.key] = [...new Set(v)];
          break;
        case "CHECKBOX":
          out[f.key] = v === true || v === "true" || v === "on";
          break;
        case "DATE":
          if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) issue("pick a date.");
          else out[f.key] = v;
          break;
        case "USER":
        case "SITE":
          if (typeof v !== "string" || !z.uuid().safeParse(v).success)
            issue(f.type === "USER" ? "pick a person." : "pick a site.");
          else out[f.key] = v;
          break;
        case "ATTACHMENT":
          if (!Array.isArray(v) || v.some((x) => !z.uuid().safeParse(x).success)) issue("upload the files again.");
          else out[f.key] = v;
          break;
      }
    }
    return out;
  });
}

/** For conditions on task templates: { field, equals } like show-if. */
export const TaskCondition = ShowIf;
