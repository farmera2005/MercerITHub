import { describe, expect, it } from "vitest";
import { KITCHEN_SINK } from "./fixtures";
import { docToMarkdown, markdownToDoc } from "./markdown";
import { parseDoc, renderDocHtml } from "./render";

describe("renderDocHtml", () => {
  it("renders every node with its anchor id, sanitized", async () => {
    const html = await renderDocHtml(KITCHEN_SINK);
    for (const id of ["hIntro", "pIntro", "li1", "pTi1", "c1", "code1", "mm1", "tbl1", "d1", "q1", "inc1", "pEnd"]) {
      expect(html, id).toContain(`id="${id}"`);
    }
    expect(html).toContain('<h2 id="hIntro">Introduction</h2>');
    const link = /<a [^>]*>/.exec(html)?.[0] ?? "";
    expect(link).toContain('href="/books/net/page/vpn#bStep1"');
    expect(link).toContain('data-page-id="0193f3b4-1d2e-7c3a-9b1f-2a3b4c5d6e7f"');
    expect(link).not.toContain("target="); // internal links open in place
    expect(html).toContain('data-callout="warning"');
    expect(html).toMatch(/<code class="language-bash hljs">.*<span class="hljs-built_in">echo<\/span>/s);
    expect(html).toMatch(/<div data-mermaid="" id="mm1">graph TD/);
    expect(html).toMatch(/data-type="taskItem"|data-checked="true"/);
    expect(html).toContain("<details");
    expect(html).toContain('data-include="0193f3b4-1d2e-7c3a-9b1f-2a3b4c5d6e7f#bStep1"');
    expect(html).not.toMatch(/style=|<script/);
  });

  it("rejects documents with unknown nodes", () => {
    expect(() => parseDoc({ type: "doc", content: [{ type: "iframe" }] })).toThrow(/isn't valid/);
  });
});

describe("Markdown round trip", () => {
  it("keeps content and anchors through Markdown and back", async () => {
    const md = docToMarkdown(KITCHEN_SINK);
    expect(md).toContain("## Introduction");
    expect(md).toContain("**CompuWeigh**");
    expect(md).toContain("- [x] Backup taken");
    expect(md).toContain("```bash");
    expect(md).toContain("```mermaid");
    expect(md).toMatch(/\| Site\s*\| IP\s*\|/);
    expect(md).toContain(":::callout");
    expect(md).toContain(":::include");

    const back = markdownToDoc(md, KITCHEN_SINK);
    const html = await renderDocHtml(back);
    // Unchanged blocks keep their anchors
    for (const id of ["hIntro", "pIntro", "pTi1", "c1", "code1", "mm1", "tbl1", "pEnd", "inc1"]) {
      expect(html, id).toContain(`id="${id}"`);
    }
    expect(docToMarkdown(back)).toBe(md); // stable
  });

  it("an edited paragraph keeps its anchor by position; new blocks get new ids", () => {
    const md = docToMarkdown(KITCHEN_SINK).replace("The end.", "The very end.") + "\n\nA brand new paragraph.\n";
    const back = markdownToDoc(md, KITCHEN_SINK);
    const paras = back.content.filter((n) => n.type === "paragraph");
    expect(paras.find((p) => JSON.stringify(p).includes("very end"))!.attrs!.id).toBe("pEnd");
    const fresh = paras.find((p) => JSON.stringify(p).includes("brand new"))!.attrs!.id as string;
    expect(fresh).toMatch(/^b[a-z0-9]{8}$/);
  });
});
