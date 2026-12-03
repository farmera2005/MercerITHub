import { describe, expect, it } from "vitest";
import { testActor } from "../../../tests/actors";
import { mainNav, type MainNavData } from "./main-nav";
import { currentHref } from "./nav-match";
import { isHeading, type NavSection } from "./nav-types";

/** The main menu on the left (owner, 2026-12-03): ticketing under Tickets, the docs under Documentation. */
const none: MainNavData = { reviewCount: 0, approvalCount: 0, showDocGaps: false };
const agentData: MainNavData = {
  ...none,
  queues: { mine: 3, unassigned: 5, breaching: 1, groups: [{ id: "g1", name: "Service Desk", open: 12 }] },
  savedFilters: [{ name: "P1 open", ownerId: null, filter: { queue: "all", priority: "P1", q: "" } }],
  emailReviewCount: 2,
};

/** Each top-level entry, with its items' labels ("# Heading" for headings). */
const outline = (sections: NavSection[]) =>
  sections.map((s) =>
    s.kind === "link"
      ? s.link.label
      : {
          [s.label]: s.items.map((e) =>
            isHeading(e) ? `# ${e.heading}` : `${e.label}${e.count != null ? ` (${e.count})` : ""}`,
          ),
        },
  );

describe("the main menu", () => {
  it("gives a requester Get help under Tickets, and the docs under Documentation", () => {
    expect(outline(mainNav(testActor([]), none))).toEqual([
      "Home",
      { Tickets: ["Get help"] },
      { Documentation: ["Shelves", "Books", "Favorites", "Tags"] },
    ]);
  });

  it("gives IT staff every queue under Tickets, with the counts", () => {
    expect(outline(mainNav(testActor(["AGENT"]), { ...agentData, approvalCount: 1 }))).toEqual([
      "Home",
      {
        Tickets: [
          "New ticket",
          "My tickets (3)",
          "Unassigned (5)",
          "Breaching soon (1)",
          "All open",
          "Email review (2)",
          "# Groups",
          "Service Desk (12)",
          "# Saved",
          "P1 open (shared)",
          "# Requests",
          "Get help",
          "Approvals (1)",
        ],
      },
      { Documentation: ["Shelves", "Books", "Favorites", "Tags", "# Reports", "Stale docs"] },
    ]);
  });

  it("gives Knowledge Managers reviews, templates and the reports under Documentation", () => {
    const nav = mainNav(testActor(["KNOWLEDGE_MANAGER"]), { ...none, reviewCount: 2, showDocGaps: true });
    expect(outline(nav)[2]).toEqual({
      Documentation: [
        "Shelves",
        "Books",
        "Favorites",
        "Tags",
        "Reviews (2)",
        "Templates",
        "# Reports",
        "Stale docs",
        "Feedback",
        "Doc gaps",
        "Weekly digest",
        "AI evaluation",
      ],
    });
  });

  it("ends with Admin for Admins only", () => {
    expect(outline(mainNav(testActor(["ADMIN"]), none)).at(-1)).toBe("Admin");
    expect(outline(mainNav(testActor(["AGENT"]), agentData))).not.toContain("Admin");
  });
});

describe("the current item", () => {
  const nav = mainNav(testActor(["AGENT", "KNOWLEDGE_MANAGER"]), agentData);
  const at = (url: string) => {
    const u = new URL(url, "http://x");
    return currentHref(nav, u.pathname, u.searchParams);
  };

  it("is the queue the address names, the most specific one", () => {
    expect(at("/tickets")).toBe("/tickets?queue=mine"); // the default queue
    expect(at("/tickets?status=done")).toBe("/tickets?queue=mine");
    expect(at("/tickets?queue=unassigned&sort=updated")).toBe("/tickets?queue=unassigned");
    expect(at("/tickets?queue=group&groupId=g1")).toBe("/tickets?queue=group&groupId=g1");
    expect(at("/tickets?queue=all")).toBe("/tickets?queue=all");
    expect(at("/tickets?queue=all&priority=P1")).toBe("/tickets?queue=all&priority=P1"); // the saved filter
    expect(at("/tickets/new")).toBe("/tickets/new");
    expect(at("/tickets/INC-12")).toBeUndefined();
  });

  it("is the section a page is in, and Home only on the home page", () => {
    expect(at("/")).toBe("/");
    expect(at("/books/network/page/vpn")).toBe("/books");
    expect(at("/shelves/infrastructure")).toBe("/shelves");
    expect(at("/reports/evaluation/run-1")).toBe(undefined); // AI evaluation isn't shown without AI on
    expect(at("/reviews/abc")).toBe("/reviews");
    expect(at("/notifications")).toBeUndefined();
  });
});
