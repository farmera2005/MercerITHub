import type { TemplateKind } from "@/generated/prisma/enums";
import type { PMDoc, PMNode } from "../content/types";

/** The five built-in templates from the spec (seeded by bootstrap; Knowledge Managers can edit them). */

const t = (text: string): PMNode => ({ type: "text", text });
const h = (level: number, text: string): PMNode => ({ type: "heading", attrs: { level }, content: [t(text)] });
const p = (text = ""): PMNode => ({ type: "paragraph", content: text ? [t(text)] : undefined });
const ph = (hint: string): PMNode => ({
  type: "paragraph",
  content: [{ type: "text", text: hint, marks: [{ type: "italic" }] }],
});
const bullets = (...items: string[]): PMNode => ({
  type: "bulletList",
  content: items.map((i) => ({ type: "listItem", content: [p(i)] })),
});
const steps = (...items: string[]): PMNode => ({
  type: "orderedList",
  attrs: { start: 1 },
  content: items.map((i) => ({ type: "listItem", content: [p(i)] })),
});
const tasks = (...items: string[]): PMNode => ({
  type: "taskList",
  content: items.map((i) => ({ type: "taskItem", attrs: { checked: false }, content: [p(i)] })),
});
const callout = (variant: "info" | "warning" | "danger", text: string): PMNode => ({
  type: "callout",
  attrs: { variant },
  content: [p(text)],
});
const table = (header: string[], rows: string[][]): PMNode => ({
  type: "table",
  content: [
    { type: "tableRow", content: header.map((c) => ({ type: "tableHeader", content: [p(c)] })) },
    ...rows.map((r) => ({ type: "tableRow", content: r.map((c) => ({ type: "tableCell", content: [p(c)] })) })),
  ],
});
const doc = (...content: PMNode[]): PMDoc => ({ type: "doc", content });

export interface BuiltinTemplate {
  kind: TemplateKind;
  name: string;
  description: string;
  content: PMDoc;
}

export const BUILTIN_TEMPLATES: BuiltinTemplate[] = [
  {
    kind: "RUNBOOK",
    name: "Runbook",
    description: "Step-by-step procedure for an operational task or incident.",
    content: doc(
      callout("info", "When to use this runbook: describe the trigger (alert, request, schedule)."),
      h(2, "Summary"),
      ph("One or two sentences: what this procedure does and the expected result."),
      h(2, "Before you start"),
      tasks(
        "Access/permissions needed",
        "Maintenance window or approval (change ticket) if required",
        "Backup or snapshot taken",
      ),
      h(2, "Steps"),
      steps("First step", "Second step", "Third step"),
      h(2, "Verify"),
      bullets("How to confirm it worked (what you should see)"),
      h(2, "Roll back"),
      callout("warning", "How to undo the change if something goes wrong."),
      steps("Rollback step"),
      h(2, "Escalation"),
      table(["Who", "When", "How"], [["Vendor support", "If …", "Phone / portal"]]),
    ),
  },
  {
    kind: "HOW_TO",
    name: "How-to",
    description: "Short task guide, e.g. for the Employee Help shelf.",
    content: doc(
      h(2, "What you'll do"),
      ph("One sentence describing the outcome."),
      h(2, "Steps"),
      steps("Step one", "Step two", "Step three"),
      h(2, "If it didn't work"),
      bullets("Common problem and fix", "Still stuck? Open a ticket on the IT portal."),
    ),
  },
  {
    kind: "VENDOR_PROFILE",
    name: "Vendor profile",
    description: "Vendor contacts, contract, support process and systems covered.",
    content: doc(
      h(2, "Overview"),
      table(
        ["Field", "Value"],
        [
          ["Vendor", ""],
          ["Products / services", ""],
          ["Account number", ""],
          ["Contract term / renewal date", ""],
          ["Internal owner", ""],
        ],
      ),
      h(2, "Support"),
      table(
        ["Channel", "Details", "Hours"],
        [
          ["Phone", "", ""],
          ["Portal", "", ""],
          ["Email", "", ""],
        ],
      ),
      callout("info", "Store credentials in the password vault, not on this page."),
      h(2, "Escalation path"),
      steps("Level 1", "Account manager"),
      h(2, "Notes"),
      p(),
    ),
  },
  {
    kind: "SYSTEM_OVERVIEW",
    name: "System overview",
    description: "What a system is, who uses it, how it's built and how to support it.",
    content: doc(
      h(2, "Purpose"),
      ph("What the system does and who relies on it (divisions, sites)."),
      h(2, "Key facts"),
      table(
        ["Field", "Value"],
        [
          ["System owner", ""],
          ["Vendor", ""],
          ["Sites", ""],
          ["Harvest-critical?", ""],
          ["Hosting", ""],
        ],
      ),
      h(2, "Architecture"),
      ph("Servers, integrations and data flows. Add a Mermaid diagram if it helps."),
      h(2, "Access"),
      bullets("How users get access", "Admin access"),
      h(2, "Backups and recovery"),
      p(),
      h(2, "Related runbooks"),
      bullets(""),
    ),
  },
  {
    kind: "KNOWN_ERROR",
    name: "Known error",
    description: "A known problem with its cause and workaround (ITIL known error record).",
    content: doc(
      h(2, "Symptoms"),
      ph("What users see: error messages, behaviour."),
      h(2, "Cause"),
      p(),
      h(2, "Workaround"),
      steps("Workaround step"),
      h(2, "Resolution"),
      ph("The permanent fix, or the problem ticket tracking it."),
      h(2, "Applies to"),
      table(["Service", "Sites", "Versions"], [["", "", ""]]),
    ),
  },
];
