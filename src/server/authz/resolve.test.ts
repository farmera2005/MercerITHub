import { describe, expect, it } from "vitest";
import { NONE, resolveAll, type DocTree, type Perm, type ResolvedRow } from "./resolve";

const V: Perm = { view: true, create: false, update: false, delete: false };
const VCU: Perm = { view: true, create: true, update: true, delete: false };
const ALL: Perm = { view: true, create: true, update: true, delete: true };

/** Plan §5.2 defaults (bootstrap). */
const defaults = new Map<string, Perm>([
  ["role:REQUESTER", NONE],
  ["role:AGENT", VCU],
  ["role:APPROVER", NONE],
  ["role:KNOWLEDGE_MANAGER", ALL],
  ["role:ADMIN", ALL],
]);
const SEC = "group:sec";

function perm(rows: ResolvedRow[], type: ResolvedRow["entityType"], id: string, principal: string): Perm {
  const r = rows.find((x) => x.entityType === type && x.entityId === id && x.principalKey === principal);
  return r ? { view: r.view, create: r.create, update: r.update, delete: r.delete } : NONE;
}

/** Can a user with these principal keys view the entity? (OR across principals, as at query time.) */
function userCanView(rows: ResolvedRow[], type: ResolvedRow["entityType"], id: string, principals: string[]) {
  return principals.some((p) => perm(rows, type, id, p).view);
}

const tree: DocTree = {
  shelves: [
    { id: "network", overrides: undefined },
    {
      id: "security",
      overrides: new Map([
        [SEC, ALL],
        ["role:ADMIN", ALL],
      ]),
    },
    {
      id: "help",
      overrides: new Map([
        ["role:REQUESTER", V],
        ["role:AGENT", VCU],
        ["role:KNOWLEDGE_MANAGER", ALL],
        ["role:ADMIN", ALL],
      ]),
    },
  ],
  books: [
    { id: "firewall", shelfIds: ["network", "security"], overrides: undefined }, // on an open and a restricted shelf
    { id: "pentest", shelfIds: ["security"], overrides: undefined },
    { id: "wifi-help", shelfIds: ["help"], overrides: undefined },
    { id: "loose", shelfIds: [], overrides: undefined }, // on no shelf
    { id: "locked", shelfIds: ["network"], overrides: new Map([["role:ADMIN", ALL]]) },
  ],
  chapters: [
    { id: "fw-rules", bookId: "firewall", overrides: undefined },
    { id: "pt-secret", bookId: "pentest", overrides: undefined },
  ],
  pages: [
    { id: "fw-page", bookId: "firewall", chapterId: "fw-rules", overrides: undefined },
    { id: "pt-page", bookId: "pentest", chapterId: "pt-secret", overrides: undefined },
    { id: "help-page", bookId: "wifi-help", chapterId: null, overrides: undefined },
    { id: "help-private", bookId: "wifi-help", chapterId: null, overrides: new Map([["role:AGENT", V]]) },
    { id: "loose-page", bookId: "loose", chapterId: null, overrides: undefined },
  ],
};

const rows = resolveAll(tree, defaults);
const requester = ["role:REQUESTER"];
const agent = ["role:REQUESTER", "role:AGENT"];
const secAgent = ["role:REQUESTER", "role:AGENT", SEC];
const km = ["role:REQUESTER", "role:KNOWLEDGE_MANAGER"];

describe("resolveAll", () => {
  it("rule 4: shelves without overrides use role defaults", () => {
    expect(perm(rows, "SHELF", "network", "role:AGENT")).toEqual(VCU);
    expect(perm(rows, "SHELF", "network", "role:REQUESTER")).toEqual(NONE);
  });

  it("rule 1: overrides grant exactly what they list (no role defaults)", () => {
    expect(userCanView(rows, "SHELF", "security", agent)).toBe(false);
    expect(userCanView(rows, "SHELF", "security", secAgent)).toBe(true);
    expect(perm(rows, "SHELF", "security", "role:KNOWLEDGE_MANAGER")).toEqual(NONE);
    expect(perm(rows, "BOOK", "locked", "role:AGENT")).toEqual(NONE);
  });

  it("rule 3 (decision 14): a book is visible through ANY of its shelves", () => {
    expect(userCanView(rows, "BOOK", "firewall", agent)).toBe(true); // via Network
    expect(userCanView(rows, "BOOK", "pentest", agent)).toBe(false); // only on Security
    expect(userCanView(rows, "BOOK", "pentest", secAgent)).toBe(true);
    expect(perm(rows, "BOOK", "firewall", SEC)).toEqual(ALL); // group gets Security's grant
  });

  it("rule 3: a book on no shelf uses role defaults", () => {
    expect(perm(rows, "BOOK", "loose", "role:AGENT")).toEqual(VCU);
    expect(userCanView(rows, "PAGE", "loose-page", requester)).toBe(false);
  });

  it("rule 2: chapters and pages inherit from their book/chapter", () => {
    expect(userCanView(rows, "PAGE", "fw-page", agent)).toBe(true);
    expect(userCanView(rows, "PAGE", "pt-page", agent)).toBe(false);
    expect(userCanView(rows, "PAGE", "pt-page", secAgent)).toBe(true);
    expect(userCanView(rows, "CHAPTER", "pt-secret", km)).toBe(false);
  });

  it("requesters see Employee Help through its shelf override, but not page-level restrictions", () => {
    expect(userCanView(rows, "SHELF", "help", requester)).toBe(true);
    expect(userCanView(rows, "PAGE", "help-page", requester)).toBe(true);
    expect(perm(rows, "PAGE", "help-page", "role:REQUESTER")).toEqual(V); // read-only
    expect(userCanView(rows, "PAGE", "help-private", requester)).toBe(false);
    expect(userCanView(rows, "PAGE", "help-private", agent)).toBe(true);
  });

  it("only emits rows that grant something", () => {
    expect(rows.every((r) => r.view || r.create || r.update || r.delete)).toBe(true);
    expect(rows.some((r) => r.principalKey === "role:APPROVER")).toBe(false);
  });

  it("ignores shelves that no longer exist", () => {
    const t: DocTree = { ...tree, books: [{ id: "orphan", shelfIds: ["deleted-shelf"], overrides: undefined }] };
    expect(perm(resolveAll(t, defaults), "BOOK", "orphan", "role:AGENT")).toEqual(VCU);
  });
});
