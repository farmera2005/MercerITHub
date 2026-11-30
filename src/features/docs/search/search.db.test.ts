import { beforeEach, describe, expect, it } from "vitest";
import { testActor } from "../../../../tests/actors";
import { ensureSystemUsers, resetDb } from "../../../../tests/db";
import { bootstrap } from "../../../../scripts/bootstrap";
import { db } from "@/server/db";
import type { PMDoc } from "../content/types";
import { setOverrides } from "../permissions";
import { setPageMeta, setTags } from "../service/metadata";
import { savePage } from "../service/revisions";
import { createBook, createChapter, createPage, deleteEntity } from "../service/structure";
import { SearchInput } from "./parse";
import { searchDocs } from "./service";

const km = testActor(["KNOWLEDGE_MANAGER"]);
const agent = testActor(["AGENT"]);
const requester = testActor([]);

const doc = (blocks: Array<[string, string, "h" | "p"]>): PMDoc => ({
  type: "doc",
  content: blocks.map(([id, text, kind]) =>
    kind === "h"
      ? { type: "heading", attrs: { level: 2, id }, content: [{ type: "text", text }] }
      : { type: "paragraph", attrs: { id }, content: [{ type: "text", text }] },
  ),
});

async function publish(bookId: string, title: string, content: PMDoc, chapterId?: string) {
  const p = await createPage(agent, { bookId, title, chapterId });
  await savePage(km, { pageId: p.id, title, content, editorMode: "WYSIWYG", submit: false });
  return p;
}

const search = (actor = agent, input: Partial<SearchInput> = {}) => searchDocs(actor, SearchInput.parse(input));

let network: { id: string };
let book: { id: string; slug: string };

beforeEach(async () => {
  await resetDb();
  await ensureSystemUsers();
  await bootstrap();
  network = await db.shelf.findUniqueOrThrow({ where: { slug: "network" } });
  book = await createBook(agent, { name: "Firewalls", shelfIds: [network.id] });
});

describe("keyword search", () => {
  it("returns the best block with its anchor, heading path and a highlighted snippet", async () => {
    await publish(
      book.id,
      "FortiGate basics",
      doc([
        ["hIntro", "Overview", "h"],
        ["pIntro", "The FortiGate sits at the edge of every site.", "p"],
        ["hVpn", "Site to site VPN", "h"],
        ["pVpn", "Renew the IPsec tunnel certificate before it expires, then restart the tunnel.", "p"],
      ]),
    );
    const r = await search(agent, { q: "ipsec certificate" });
    expect(r.total).toBe(1);
    expect(r.results[0]).toMatchObject({
      type: "page",
      title: "FortiGate basics",
      url: "/books/firewalls/page/fortigate-basics#pVpn",
      section: "Site to site VPN",
      context: ["Firewalls"],
    });
    expect(r.results[0]!.snippet.filter((s) => s.hit).map((s) => s.text.toLowerCase())).toEqual([
      "ipsec",
      "certificate",
    ]);
  });

  it("ranks a title match above a passing mention", async () => {
    await publish(book.id, "Printer drivers", doc([["p1", "We also mention the Plex server once.", "p"]]));
    await publish(book.id, "Plex server restart", doc([["p1", "Steps for the scheduling host.", "p"]]));
    const r = await search(agent, { q: "plex" });
    expect(r.results.map((x) => x.title)).toEqual(["Plex server restart", "Printer drivers"]);
    // Title-only hit: links to the page top and shows its first paragraph.
    expect(r.results[0]!.url).toBe("/books/firewalls/page/plex-server-restart");
    expect(r.results[0]!.snippet[0]!.text).toContain("Steps for the scheduling host.");
  });

  it("never returns pages the actor can't view (overrides, role defaults, groups)", async () => {
    const secret = await publish(book.id, "Admin passwords vault", doc([["p1", "Break glass vault procedure.", "p"]]));
    await setOverrides(km, {
      entity: { type: "PAGE", id: secret.id },
      grants: [
        { principalType: "ROLE", role: "KNOWLEDGE_MANAGER", view: true, create: true, update: true, delete: true },
      ],
    });
    expect((await search(agent, { q: "vault" })).total).toBe(0);
    expect((await search(requester, { q: "vault" })).total).toBe(0);
    expect((await search(km, { q: "vault" })).total).toBe(1);

    const group = await db.group.create({ data: { name: "IT-Security", source: "ENTRA" } });
    await setOverrides(km, {
      entity: { type: "PAGE", id: secret.id },
      grants: [{ principalType: "GROUP", groupId: group.id, view: true, create: false, update: false, delete: false }],
    });
    expect((await search(agent, { q: "vault" })).total).toBe(0);
    expect((await search(testActor(["AGENT"], [group.id]), { q: "vault" })).total).toBe(1);
    // Requesters can't see the Network shelf at all.
    await publish(book.id, "Public-ish", doc([["p1", "vault mention", "p"]]));
    expect((await search(requester, { q: "vault" })).total).toBe(0);
  });

  it("skips drafts and deleted pages; finds Sensitive pages for permitted users", async () => {
    const draft = await createPage(agent, { bookId: book.id, title: "Draft switch notes" });
    await savePage(agent, {
      pageId: draft.id,
      title: "Draft switch notes",
      content: doc([["p1", "stacking cables", "p"]]),
      editorMode: "WYSIWYG",
      submit: false,
    });
    const gone = await publish(book.id, "Old switch", doc([["p1", "stacking cables again", "p"]]));
    await deleteEntity(km, { type: "PAGE", id: gone.id });
    expect((await search(agent, { q: "stacking" })).total).toBe(0);

    const s = await publish(book.id, "Domain admin rotation", doc([["p1", "Rotate krbtgt twice.", "p"]]));
    await setPageMeta(agent, { pageId: s.id, isSensitive: true });
    const r = await search(agent, { q: "krbtgt" });
    expect(r.results[0]).toMatchObject({ title: "Domain admin rotation", isSensitive: true });
  });

  it("filters by book, shelf, type, tag (inherited from the book) and updated-after", async () => {
    const other = await createBook(km, { name: "Switching", shelfIds: [] });
    const ch = await createChapter(agent, { bookId: book.id, name: "VLAN design" });
    await publish(book.id, "VLAN on the firewall", doc([["p1", "vlan trunk to core", "p"]]), ch.id);
    await publish(other.id, "VLAN on switches", doc([["p1", "vlan trunk to access", "p"]]));
    await setTags(agent, { entity: { type: "BOOK", id: book.id }, tags: [{ name: "site", value: "Celina" }] });

    const titles = async (input: Partial<SearchInput>) => (await search(agent, input)).results.map((r) => r.title);
    expect((await titles({ q: "vlan" })).sort()).toEqual(["VLAN design", "VLAN on switches", "VLAN on the firewall"]);
    expect(await titles({ q: "vlan", book: "switching" })).toEqual(["VLAN on switches"]);
    expect(await titles({ q: "vlan book:switching" })).toEqual(["VLAN on switches"]);
    expect(await titles({ q: "vlan", shelf: "network", type: "page" })).toEqual(["VLAN on the firewall"]);
    expect(await titles({ q: "vlan type:chapter" })).toEqual(["VLAN design"]);
    expect(await titles({ q: "vlan", tag: "site=celina", type: "page" })).toEqual(["VLAN on the firewall"]);
    expect(await titles({ q: 'vlan tag:"site=Elsewhere"' })).toEqual([]);
    expect(await titles({ q: "vlan", book: "no-such-book" })).toEqual([]);
    // Filters alone (no text) list matching items, newest first.
    expect(await titles({ tag: "site", type: "page" })).toEqual(["VLAN on the firewall"]);
    expect((await titles({ q: "vlan after:2099-01-01" })).length).toBe(0);
    expect((await titles({ q: "vlan", after: "2000-01-01", type: "page" })).length).toBe(2);
  });

  it("treats snippet text as plain text", async () => {
    await publish(book.id, "Escaping", doc([["p1", 'Paste <script>alert("x")</script> into the console', "p"]]));
    const r = await search(agent, { q: "console" });
    const text = r.results[0]!.snippet.map((s) => s.text).join("");
    expect(text).toContain('<script>alert("x")</script>');
  });

  it("indexes placeholders in angle brackets", async () => {
    await publish(book.id, "Ping test", doc([["p1", "Run ping <hostname> -t from the jump box.", "p"]]));
    const r = await search(agent, { q: "hostname" });
    expect(r.total).toBe(1);
    expect(r.results[0]!.snippet.map((s) => s.text).join("")).toContain("ping <hostname> -t");
  });

  it("paginates with a total", async () => {
    for (let i = 1; i <= 25; i++) await publish(book.id, `Runbook ${i}`, doc([["p1", `failover step ${i}`, "p"]]));
    const p1 = await search(agent, { q: "failover", type: "page" });
    const p2 = await search(agent, { q: "failover", type: "page", page: 2 });
    expect(p1.total).toBe(25);
    expect(p1.results).toHaveLength(20);
    expect(p2.results).toHaveLength(5);
    expect(new Set([...p1.results, ...p2.results].map((r) => r.id)).size).toBe(25);
  });
});
