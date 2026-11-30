import type { PMDoc, PMNode } from "./types";

const t = (text: string, marks?: PMNode["marks"]): PMNode => ({ type: "text", text, ...(marks ? { marks } : {}) });
const p = (id: string, ...content: PMNode[]): PMNode => ({ type: "paragraph", attrs: { id }, content });

/** A page using every node type the editor supports (tests and the editor demo). */
export const KITCHEN_SINK: PMDoc = {
  type: "doc",
  content: [
    { type: "heading", attrs: { level: 2, id: "hIntro" }, content: [t("Introduction")] },
    p(
      "pIntro",
      t("Restart the "),
      t("CompuWeigh", [{ type: "bold" }]),
      t(" service, then see "),
      t("the runbook", [
        {
          type: "link",
          attrs: {
            href: "/books/net/page/vpn#bStep1",
            pageId: "0193f3b4-1d2e-7c3a-9b1f-2a3b4c5d6e7f",
            anchor: "bStep1",
          },
        },
      ]),
      t("."),
    ),
    {
      type: "bulletList",
      attrs: { id: "ul1" },
      content: [
        { type: "listItem", attrs: { id: "li1" }, content: [p("pLi1", t("First "), t("item", [{ type: "italic" }]))] },
        { type: "listItem", attrs: { id: "li2" }, content: [p("pLi2", t("Second item"))] },
      ],
    },
    {
      type: "orderedList",
      attrs: { id: "ol1", start: 1 },
      content: [{ type: "listItem", attrs: { id: "li3" }, content: [p("pLi3", t("Step one"))] }],
    },
    {
      type: "taskList",
      attrs: { id: "tl1" },
      content: [
        { type: "taskItem", attrs: { id: "ti1", checked: true }, content: [p("pTi1", t("Backup taken"))] },
        { type: "taskItem", attrs: { id: "ti2", checked: false }, content: [p("pTi2", t("Window approved"))] },
      ],
    },
    { type: "callout", attrs: { id: "c1", variant: "warning" }, content: [p("pC1", t("Do this after hours."))] },
    {
      type: "codeBlock",
      attrs: { id: "code1", language: "bash" },
      content: [t('sudo systemctl restart compuweigh\necho "done"')],
    },
    {
      type: "codeBlock",
      attrs: { id: "mm1", language: "mermaid" },
      content: [t("graph TD\n  A[Scale] --> B[Server]")],
    },
    {
      type: "table",
      attrs: { id: "tbl1" },
      content: [
        {
          type: "tableRow",
          content: [
            { type: "tableHeader", content: [p("th1", t("Site"))] },
            { type: "tableHeader", content: [p("th2", t("IP"))] },
          ],
        },
        {
          type: "tableRow",
          content: [
            { type: "tableCell", content: [p("td1", t("Celina"))] },
            { type: "tableCell", content: [p("td2", t("10.1.0.1"))] },
          ],
        },
      ],
    },
    {
      type: "details",
      attrs: { id: "d1", open: false },
      content: [
        { type: "detailsSummary", attrs: { id: "ds1" }, content: [t("More info")] },
        { type: "detailsContent", content: [p("pD1", t("Hidden by default."))] },
      ],
    },
    { type: "blockquote", attrs: { id: "q1" }, content: [p("pQ1", t("Quoted text"))] },
    { type: "horizontalRule", attrs: { id: "hr1" } },
    {
      type: "include",
      attrs: { id: "inc1", pageId: "0193f3b4-1d2e-7c3a-9b1f-2a3b4c5d6e7f", anchor: "bStep1", label: "VPN › Step 1" },
    },
    p("pEnd", t("The end.")),
  ],
};
