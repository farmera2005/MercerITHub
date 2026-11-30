import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { PMDoc, PMNode } from "@/features/docs/content/types";
import { convertBookStackPage, replaceImagePlaceholders, type ConvertContext } from "./convert";

/** Real BookStack v22.11 output (docker/test/bookstack): export/html (styles trimmed), page 2's Markdown. */
const exportOf = (id: number) => readFileSync(join(__dirname, "fixtures", `page-${id}.export.html`), "utf8");
const MARKDOWN_2 = readFileSync(join(__dirname, "fixtures", "page-2.md"), "utf8");

const PAGES: Record<string, { id: string; url: string }> = {
  "networking/vpn-setup": { id: "00000000-0000-7000-8000-00000000000a", url: "/books/networking/page/vpn-setup" },
  "networking/fortigate-basics": {
    id: "00000000-0000-7000-8000-00000000000b",
    url: "/books/networking/page/fortigate-basics",
  },
  "servers/restore-test": { id: "00000000-0000-7000-8000-00000000000c", url: "/books/servers/page/restore-test" },
};
const ctx: ConvertContext = {
  baseUrl: "http://localhost:6875",
  resolveLink(path, anchor) {
    let m = /^\/books\/([^/]+)\/page\/([^/]+)$/.exec(path);
    if (m) {
      const p = PAGES[`${m[1]}/${m[2]}`];
      return p ? { href: `${p.url}${anchor ? `#${anchor}` : ""}`, pageId: p.id, anchor } : null;
    }
    if (path === "/link/5")
      return { href: PAGES["servers/restore-test"]!.url, pageId: PAGES["servers/restore-test"]!.id };
    m = /^\/books\/([^/]+)\/chapter\/([^/]+)$/.exec(path);
    if (m) return { href: `/books/${m[1]}/chapter/${m[2]}` };
    m = /^\/books\/([^/]+)$/.exec(path);
    return m ? { href: `/books/${m[1]}` } : null;
  },
  resolveInclude: (bsId) => (bsId === 1 ? PAGES["networking/fortigate-basics"]!.id : null),
  includeSourceText: (bsId, anchor) =>
    bsId === 1 && anchor === "bkmrk-admin-steps" ? "Log in from the jump box only." : null,
};

const all = (doc: PMDoc) => {
  const out: PMNode[] = [];
  const walk = (n: PMNode) => {
    out.push(n);
    n.content?.forEach(walk);
  };
  doc.content.forEach(walk);
  return out;
};
const ids = (doc: PMDoc) =>
  all(doc)
    .map((n) => n.attrs?.id)
    .filter(Boolean);
const links = (doc: PMDoc) =>
  all(doc).flatMap((n) => (n.marks ?? []).filter((m) => m.type === "link").map((m) => ({ text: n.text, ...m.attrs })));

describe("convertBookStackPage (WYSIWYG page)", () => {
  const r = convertBookStackPage(exportOf(1), null, ctx);

  it("keeps bkmrk anchors, drops the export's title and footer", () => {
    expect(ids(r.doc)).toEqual(
      expect.arrayContaining(["bkmrk-overview", "bkmrk-admin-access", "bkmrk-admin-steps", "bkmrk-cli", "bkmrk-table"]),
    );
    expect(JSON.stringify(r.doc)).not.toContain("bkmrk-page-title");
    expect(JSON.stringify(r.doc)).not.toContain("Revision #");
  });

  it("converts callouts, code with language, details and tables", () => {
    const callouts = all(r.doc).filter((n) => n.type === "callout");
    expect(callouts.map((c) => c.attrs?.variant)).toEqual(["info", "warning", "danger"]);
    expect(all(r.doc).find((n) => n.type === "codeBlock")).toMatchObject({ attrs: { language: "bash" } });
    const details = all(r.doc).find((n) => n.type === "details")!;
    expect(JSON.stringify(details)).toContain("Why the jump box?");
    expect(JSON.stringify(details)).toContain("So every admin session is logged.");
    expect(all(r.doc).filter((n) => n.type === "tableCell" || n.type === "tableHeader")).toHaveLength(4);
  });

  it("extracts embedded images as placeholders", () => {
    expect(r.images).toHaveLength(1);
    expect(r.images[0]).toMatchObject({
      placeholder: "bsimg:0",
      contentType: "image/png",
      filename: "Rack-diagram.png",
    });
    expect(r.images[0]!.data.subarray(1, 4).toString()).toBe("PNG");
    const swapped = replaceImagePlaceholders(r.doc, new Map([["bsimg:0", "/api/files/abc"]]));
    expect(all(swapped).find((n) => n.type === "image")?.attrs).toMatchObject({
      src: "/api/files/abc",
      alt: "Rack diagram",
    });
    expect(all(replaceImagePlaceholders(r.doc, new Map())).some((n) => n.type === "image")).toBe(false);
  });

  it("rewrites BookStack links (absolute, /link/<id>) and keeps same-page anchors", () => {
    expect(links(r.doc)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          text: "client install",
          href: "/books/networking/page/vpn-setup#bkmrk-client-install",
          pageId: PAGES["networking/vpn-setup"]!.id,
          anchor: "bkmrk-client-install",
        }),
        expect.objectContaining({ text: "the restore test", pageId: PAGES["servers/restore-test"]!.id }),
        expect.objectContaining({ text: "admin access", href: "#bkmrk-admin-access" }),
      ]),
    );
    expect(r.unresolvedLinks).toEqual([]);
  });
});

describe("convertBookStackPage (Markdown page)", () => {
  const r = convertBookStackPage(exportOf(2), MARKDOWN_2, ctx);
  it("converts the rendered Markdown: list, code, image, link with anchor", () => {
    expect(all(r.doc).some((n) => n.type === "orderedList")).toBe(true);
    expect(all(r.doc).find((n) => n.type === "codeBlock")).toMatchObject({ attrs: { language: "powershell" } });
    expect(r.images).toHaveLength(1);
    expect(links(r.doc)[0]).toMatchObject({
      pageId: PAGES["networking/fortigate-basics"]!.id,
      anchor: "bkmrk-admin-access",
    });
  });
});

describe("convertBookStackPage (includes)", () => {
  it("restores includes in Markdown pages from the include tags in the source", () => {
    const r = convertBookStackPage(exportOf(2), MARKDOWN_2, ctx);
    const inc = all(r.doc).find((n) => n.type === "include");
    expect(inc?.attrs).toMatchObject({ pageId: PAGES["networking/fortigate-basics"]!.id, anchor: "bkmrk-admin-steps" });
    expect(JSON.stringify(r.doc)).not.toContain("Log in from the jump box only.");
    expect(r.warnings).toEqual([]);
  });

  it("keeps the included text as a copy in WYSIWYG pages (pre-v23 API expands includes)", () => {
    const r = convertBookStackPage(exportOf(3), null, ctx);
    expect(all(r.doc).some((n) => n.type === "include")).toBe(false);
    expect(JSON.stringify(r.doc)).toContain("Log in from the jump box only.");
    expect(links(r.doc).map((l) => (l as { href?: string }).href)).toEqual([
      "/books/networking/chapter/firewalls",
      "/books/servers",
    ]);
  });

  it("reports includes and links it can't resolve", () => {
    const r = convertBookStackPage(exportOf(2), MARKDOWN_2, {
      ...ctx,
      resolveInclude: () => null,
      resolveLink: () => null,
    });
    expect(r.warnings[0]).toMatch(/Include of BookStack page 1#bkmrk-admin-steps couldn't be restored/);
    expect(r.unresolvedLinks).toHaveLength(1);
    expect(JSON.stringify(r.doc)).toContain("Log in from the jump box only.");
  });
});

describe("convertBookStackPage (callout variants)", () => {
  it("maps BookStack's success callout to info", () => {
    const r = convertBookStackPage(exportOf(6), null, ctx);
    expect(all(r.doc).find((n) => n.type === "callout")?.attrs?.variant).toBe("info");
  });

  it("converts task lists", () => {
    const html = `<div class="page-content"><div dir="auto"><ul class="contains-task-list"><li class="task-list-item"><input type="checkbox" checked> Done</li><li class="task-list-item"><input type="checkbox"> Todo</li></ul></div></div>`;
    const r = convertBookStackPage(html, null, ctx);
    const items = all(r.doc).filter((n) => n.type === "taskItem");
    expect(items.map((i) => i.attrs?.checked)).toEqual([true, false]);
  });
});
