import type { PMDoc, PMNode } from "@/features/docs/content/types";

/** Small builders for the demo pages (scripts/seed.ts). Contact details are fictitious. */

type Inline = string | { text: string; href?: string; code?: boolean; bold?: boolean };
const inline = (parts: Inline | Inline[]): PMNode[] =>
  (Array.isArray(parts) ? parts : [parts])
    .filter((p) => (typeof p === "string" ? p : p.text).length > 0) // the schema has no empty text nodes
    .map((p) => {
      if (typeof p === "string") return { type: "text", text: p };
      const marks = [
        ...(p.href ? [{ type: "link", attrs: { href: p.href } }] : []),
        ...(p.code ? [{ type: "code" }] : []),
        ...(p.bold ? [{ type: "bold" }] : []),
      ];
      return { type: "text", text: p.text, ...(marks.length ? { marks } : {}) };
    });

export const p = (parts: Inline | Inline[]): PMNode => ({ type: "paragraph", content: inline(parts) });
export const h = (level: 2 | 3, text: string): PMNode => ({ type: "heading", attrs: { level }, content: inline(text) });
export const ul = (items: Array<Inline | Inline[]>): PMNode => ({
  type: "bulletList",
  content: items.map((i) => ({ type: "listItem", content: [p(i)] })),
});
export const ol = (items: Array<Inline | Inline[]>): PMNode => ({
  type: "orderedList",
  content: items.map((i) => ({ type: "listItem", content: [p(i)] })),
});
export const tasks = (items: string[]): PMNode => ({
  type: "taskList",
  content: items.map((t) => ({ type: "taskItem", attrs: { checked: false }, content: [p(t)] })),
});
export const code = (language: string, text: string): PMNode => ({
  type: "codeBlock",
  attrs: { language },
  content: [{ type: "text", text }],
});
export const callout = (variant: "info" | "warning" | "danger", text: Inline | Inline[]): PMNode => ({
  type: "callout",
  attrs: { variant },
  content: [p(text)],
});
export const table = (head: string[], rows: string[][]): PMNode => ({
  type: "table",
  content: [
    { type: "tableRow", content: head.map((c) => ({ type: "tableHeader", content: [p(c)] })) },
    ...rows.map((r) => ({ type: "tableRow", content: r.map((c) => ({ type: "tableCell", content: [p(c || " ")] })) })),
  ],
});
export const details = (summary: string, body: PMNode[]): PMNode => ({
  type: "details",
  content: [
    { type: "detailsSummary", content: inline(summary) },
    { type: "detailsContent", content: body },
  ],
});
export const doc = (...nodes: Array<PMNode | PMNode[] | false | "" | null | undefined>): PMDoc => ({
  type: "doc",
  content: nodes.flat().filter((n): n is PMNode => !!n),
});

// ── page shapes

export interface Runbook {
  purpose: string;
  when?: string;
  prerequisites: string[];
  steps: Array<Inline | Inline[]>;
  command?: { language: string; text: string };
  warning?: string;
  verify: string[];
  rollback?: string[];
  escalation: string;
}
export const runbook = (r: Runbook) =>
  doc(
    p(r.purpose),
    r.when && callout("info", `Use this when: ${r.when}`),
    h(2, "Prerequisites"),
    ul(r.prerequisites),
    h(2, "Steps"),
    r.warning && callout("warning", r.warning),
    ol(r.steps),
    r.command && code(r.command.language, r.command.text),
    h(2, "Verify"),
    tasks(r.verify),
    r.rollback && [h(2, "Roll back"), ol(r.rollback)],
    h(2, "Escalation"),
    p(r.escalation),
  );

export interface HowTo {
  intro: string;
  steps: Array<Inline | Inline[]>;
  tip?: string;
  trouble?: Array<[string, string]>;
}
export const howTo = (x: HowTo) =>
  doc(
    p(x.intro),
    h(2, "Steps"),
    ol(x.steps),
    x.tip && callout("info", x.tip),
    x.trouble && [
      h(2, "If it doesn't work"),
      table(
        ["Problem", "Try this"],
        x.trouble.map(([a, b]) => [a, b]),
      ),
    ],
    h(2, "Still stuck?"),
    p([
      "Open a ticket from the ",
      { text: "IT Help portal", href: "/shelves/employee-help" },
      " or call the help desk at extension 4357 (HELP).",
    ]),
  );

export interface Vendor {
  what: string;
  contract: Array<[string, string]>;
  contacts: Array<[string, string, string, string]>;
  support: string;
  notes?: string[];
}
export const vendor = (v: Vendor) =>
  doc(
    p(v.what),
    h(2, "Contract"),
    table(
      ["Item", "Details"],
      v.contract.map(([a, b]) => [a, b]),
    ),
    h(2, "Contacts"),
    table(
      ["Name", "Role", "Phone", "Email"],
      v.contacts.map((c) => [...c]),
    ),
    h(2, "Getting support"),
    p(v.support),
    v.notes && [h(2, "Notes"), ul(v.notes)],
  );

export interface Overview {
  summary: string;
  components: Array<[string, string, string]>;
  dependsOn: string[];
  owner: string;
  hours?: string;
  diagram?: string;
}
export const overview = (o: Overview) =>
  doc(
    p(o.summary),
    h(2, "Components"),
    table(
      ["Component", "What it does", "Where it runs"],
      o.components.map((c) => [...c]),
    ),
    o.diagram && [h(2, "How the pieces connect"), code("mermaid", o.diagram)],
    h(2, "Depends on"),
    ul(o.dependsOn),
    h(2, "Ownership"),
    p(o.owner),
    o.hours && p(`Support hours: ${o.hours}`),
  );

export interface KnownError {
  symptoms: string[];
  cause: string;
  workaround: string;
  fix: Array<Inline | Inline[]>;
  command?: { language: string; text: string };
  related?: Inline[];
}
export const knownError = (k: KnownError) =>
  doc(
    h(2, "Symptoms"),
    ul(k.symptoms),
    h(2, "Cause"),
    p(k.cause),
    h(2, "Workaround"),
    callout("info", k.workaround),
    h(2, "Fix"),
    ol(k.fix),
    k.command && code(k.command.language, k.command.text),
    k.related && [h(2, "Related"), p(k.related)],
  );
