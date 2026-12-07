import { describe, expect, it } from "vitest";
import type { Role } from "@/generated/prisma/enums";
import { principalKeysFor, type Actor } from "../actor";
import { can, ticketScope, type TicketAccess } from "./index";

function actor(id: string, roles: Role[] = [], groupIds: string[] = []): Actor {
  const all: Role[] = ["REQUESTER", ...roles];
  return {
    kind: "user",
    userId: id,
    displayName: id,
    roles: all,
    groupIds,
    principalKeys: principalKeysFor(all, groupIds),
  };
}

const ticket: TicketAccess = {
  type: "TICKET",
  requesterId: "kim",
  onBehalfOfId: "lee",
  participantIds: ["cc-pat"],
  approverIds: ["boss"],
  approverGroupIds: ["g-cab"],
};

describe("can() on tickets", () => {
  it("lets agents and admins do everything", () => {
    for (const a of [actor("agent", ["AGENT"]), actor("admin", ["ADMIN"])]) {
      for (const action of [
        "ticket.view",
        "ticket.reply",
        "ticket.note",
        "ticket.update",
        "ticket.viewInternal",
      ] as const) {
        expect(can(a, action, ticket)).toBe(true);
      }
    }
  });

  it("lets the requester and the person it's for view, reply and rate; not see notes or edit", () => {
    for (const a of [actor("kim"), actor("lee")]) {
      expect(can(a, "ticket.view", ticket)).toBe(true);
      expect(can(a, "ticket.reply", ticket)).toBe(true);
      expect(can(a, "ticket.rate", ticket)).toBe(true);
      expect(can(a, "ticket.confirm", ticket)).toBe(true);
      expect(can(a, "ticket.note", ticket)).toBe(false);
      expect(can(a, "ticket.viewInternal", ticket)).toBe(false);
      expect(can(a, "ticket.update", ticket)).toBe(false);
    }
  });

  it("lets people on CC view and reply, but not rate", () => {
    const pat = actor("cc-pat");
    expect(can(pat, "ticket.view", ticket)).toBe(true);
    expect(can(pat, "ticket.reply", ticket)).toBe(true);
    expect(can(pat, "ticket.rate", ticket)).toBe(false);
    expect(can(pat, "ticket.confirm", ticket)).toBe(false);
  });

  it("lets approvers (named or by group) view, not reply", () => {
    for (const a of [actor("boss"), actor("cab-member", ["APPROVER"], ["g-cab"])]) {
      expect(can(a, "ticket.view", ticket)).toBe(true);
      expect(can(a, "ticket.reply", ticket)).toBe(false);
    }
  });

  it("shows nothing to anyone else, or to nobody signed in", () => {
    expect(can(actor("stranger"), "ticket.view", ticket)).toBe(false);
    expect(can(actor("km", ["KNOWLEDGE_MANAGER"]), "ticket.view", ticket)).toBe(false);
    expect(can(null, "ticket.view", ticket)).toBe(false);
  });

  it("limits lists the same way", () => {
    expect(ticketScope(actor("agent", ["AGENT"]))).toEqual({});
    const scope = ticketScope(actor("kim", [], ["g1"])) as { OR: unknown[] };
    expect(scope.OR).toEqual(
      expect.arrayContaining([
        { requesterId: "kim" },
        { onBehalfOfId: "kim" },
        { approvals: { some: { groupId: { in: ["g1"] } } } },
      ]),
    );
  });

  it("keeps service desk configuration to admins", () => {
    expect(can(actor("agent", ["AGENT"]), "tickets.work")).toBe(true);
    expect(can(actor("agent", ["AGENT"]), "servicedesk.configure")).toBe(false);
    expect(can(actor("approver", ["APPROVER"]), "tickets.work")).toBe(false);
    expect(can(actor("admin", ["ADMIN"]), "catalog.manage")).toBe(true);
  });
});
