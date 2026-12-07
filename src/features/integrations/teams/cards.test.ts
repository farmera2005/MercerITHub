import { describe, expect, it } from "vitest";
import {
  intakeCard,
  noticeCard,
  plain,
  ticketCard,
  ticketListCard,
  VERBS,
  type AdaptiveCardJson,
  type CardElement,
  type IntakeView,
  type TicketCardView,
} from "./cards";

/** Every element in a card, nested containers, columns and ShowCards included. */
function all(card: AdaptiveCardJson | CardElement): CardElement[] {
  const out: CardElement[] = [];
  const visit = (x: unknown) => {
    if (Array.isArray(x)) return x.forEach(visit);
    if (!x || typeof x !== "object") return;
    const el = x as CardElement;
    out.push(el);
    for (const k of ["body", "actions", "items", "columns", "card"]) if (el[k]) visit(el[k]);
  };
  visit(card);
  return out;
}
const executes = (c: AdaptiveCardJson) => all(c).filter((e) => e.type === "Action.Execute");
const inputs = (c: AdaptiveCardJson) => all(c).filter((e) => String(e.type).startsWith("Input."));
const texts = (c: AdaptiveCardJson) =>
  all(c)
    .filter((e) => e.type === "TextBlock")
    .map((e) => String(e.text));

const intake = (over: Partial<IntakeView> = {}): IntakeView => ({
  text: "The printer on the 2nd floor jams on every page",
  query: "The printer on the 2nd floor jams on every page",
  articles: [],
  title: "Printer jams on every page",
  category: "",
  categories: [{ value: "c1/c2", title: "Hardware > Printer" }],
  urgency: "MEDIUM",
  suggested: false,
  files: [],
  openTickets: [],
  ...over,
});

const ticket = (over: Partial<TicketCardView> = {}): TicketCardView => ({
  id: "0190a000-0000-7000-8000-000000000001",
  key: "INC-000042",
  title: "Printer jams",
  typeLabel: "Incident",
  statusLabel: "In progress",
  done: false,
  final: false,
  withIt: "Service Desk",
  updatedAt: "2026-12-07T15:04:05.123Z",
  url: "https://ithub.example.com/tickets/INC-000042",
  canReply: true,
  canConfirm: false,
  canRate: false,
  ...over,
});

describe("plain", () => {
  it("keeps people's words from becoming Markdown", () => {
    expect(plain("**bold** [link](http://evil) _x_ #1")).toBe(
      "\\*\\*bold\\*\\* \\[link\\]\\(http://evil\\) \\_x\\_ \\#1",
    );
    expect(plain("a\r\nb")).toBe("a\nb");
  });
});

describe("every card", () => {
  const cards = [
    intakeCard(
      intake({
        articles: [{ pageId: "p1", title: "Clearing a jam", url: "https://x/p", snippet: "Open tray 2" }],
        openTickets: [{ id: "t1", key: "INC-000001", title: "Printer" }],
        files: [{ id: "f1", name: "Screenshot 1.png" }],
      }),
    ),
    ticketCard(ticket()),
    ticketCard(
      ticket({
        done: true,
        canConfirm: true,
        canRate: true,
        statusLabel: "Resolved",
        resolution: "Replaced the roller",
      }),
    ),
    ticketListCard([{ id: "t1", key: "INC-000001", title: "Printer", statusLabel: "Received" }], "https://x/portal"),
  ];
  it("is an Adaptive Card 1.5, full width", () => {
    for (const c of cards) {
      expect(c).toMatchObject({ type: "AdaptiveCard", version: "1.5", msteams: { width: "Full" } });
    }
  });
  it("sends a known verb with every button, in its data too", () => {
    for (const c of cards)
      for (const a of executes(c)) {
        expect(VERBS).toContain(a.verb);
        expect((a.data as { verb: string }).verb).toBe(a.verb);
      }
  });
  it("gives every input an id", () => {
    for (const c of cards) for (const i of inputs(c)) expect(i.id).toEqual(expect.any(String));
  });
});

describe("intakeCard", () => {
  it("is the ticket to check: title, category, urgency and details, then Open ticket and Cancel", () => {
    const c = intakeCard(intake());
    expect(inputs(c).map((i) => i.id)).toEqual(["title", "category", "urgency", "description"]);
    const [title, category, urgency, details] = inputs(c);
    expect(title).toMatchObject({ value: "Printer jams on every page", isRequired: true, maxLength: 200 });
    expect(category).toMatchObject({ value: "" });
    expect((category!.choices as Array<{ value: string }>).map((x) => x.value)).toEqual(["", "c1/c2"]);
    expect(urgency).toMatchObject({ value: "MEDIUM" });
    expect(details).toMatchObject({ value: "The printer on the 2nd floor jams on every page", isMultiline: true });
    expect(c.actions!.map((a) => a.verb)).toEqual(["intake.create", "intake.cancel"]);
    expect(c.actions![0]!.data).toEqual({
      verb: "intake.create",
      query: "The printer on the 2nd floor jams on every page",
      searched: false,
      fileIds: [],
    });
    expect(texts(c)).not.toContain("These might help:");
  });

  it("lists help articles first, each with This solved it", () => {
    const c = intakeCard(intake({ articles: [{ pageId: "p1", title: "Clear a [jam]", url: "https://x/p" }] }));
    expect(texts(c)[0]).toBe("These might help:");
    expect(texts(c)).toContain("[Clear a \\[jam\\]](https://x/p)");
    const solved = executes(c).find((a) => a.verb === "deflect.solved");
    expect(solved!.data).toEqual({ verb: "deflect.solved", pageId: "p1", query: intake().query });
    expect(c.actions![0]!.data).toMatchObject({ searched: true });
  });

  it("says when AI filled it in, shows the problem and the files", () => {
    const c = intakeCard(
      intake({ suggested: true, error: "Give it a short title.", files: [{ id: "f1", name: "a_b.png" }] }),
    );
    expect(texts(c).join("\n")).toContain("IT Hub's AI filled this in");
    expect(texts(c)).toContain("Give it a short title.");
    expect(texts(c)).toContain("Attached: a\\_b.png");
    expect(c.actions![0]!.data).toMatchObject({ fileIds: ["f1"] });
  });

  it("offers their open tickets, carrying the files", () => {
    const c = intakeCard(
      intake({
        files: [{ id: "f1", name: "x.png" }],
        openTickets: [{ id: "t1", key: "INC-000001", title: "Printer" }],
      }),
    );
    const add = executes(c).find((a) => a.verb === "intake.add");
    expect(add).toMatchObject({
      title: "Add it to INC-000001",
      data: { verb: "intake.add", ticketId: "t1", fileIds: ["f1"] },
    });
  });
});

describe("ticketCard", () => {
  it("shows the status, who has it and when, with Reply while it's open", () => {
    const c = ticketCard(
      ticket({ last: { from: "Sam Agent (IT)", text: "On my way", at: "2026-12-07T15:00:00.000Z" } }),
    );
    const facts = all(c).find((e) => e.type === "FactSet")!.facts as Array<{ title: string; value: string }>;
    expect(facts.map((f) => f.title)).toEqual(["Status", "With", "Updated"]);
    expect(facts[2]!.value).toBe("{{DATE(2026-12-07T15:04:05Z, SHORT)}} {{TIME(2026-12-07T15:04:05Z)}}");
    expect(texts(c)).toContain("On my way");
    expect(texts(c).some((t) => t.startsWith("Sam Agent \\(IT\\),"))).toBe(true);
    const reply = c.actions!.find((a) => a.type === "Action.ShowCard")!;
    expect(reply.title).toBe("Reply");
    expect(executes(c).map((a) => a.verb)).toEqual(["ticket.reply"]);
    expect(c.actions!.at(-1)).toMatchObject({ type: "Action.OpenUrl", url: ticket().url });
  });

  it("asks whether it's fixed once resolved, with the resolution and the rating", () => {
    const c = ticketCard(
      ticket({
        done: true,
        canConfirm: true,
        canRate: true,
        statusLabel: "Resolved",
        resolution: "Replaced the roller",
      }),
    );
    expect(texts(c)).toContain("Replaced the roller");
    expect(texts(c)).toContain("Is it working now?");
    expect(executes(c).map((a) => a.verb)).toEqual(["ticket.fixed", "ticket.reopen", "ticket.rate"]);
    expect(inputs(c).map((i) => i.id)).toEqual(["reply", "score"]);
  });

  it("after rating, thanks them instead of asking again", () => {
    const c = ticketCard(
      ticket({ done: false, final: true, statusLabel: "Closed", canRate: true, canReply: false, rating: 4 }),
    );
    expect(texts(c)).toContain("You rated it 4 out of 5. Thanks.");
    expect(executes(c)).toEqual([]);
  });

  it("closed without a rating to give: says so, no buttons but the link", () => {
    const c = ticketCard(ticket({ final: true, statusLabel: "Closed", canReply: false }));
    expect(texts(c)).toContain("This ticket is closed. Message me to start a new one.");
    expect(c.actions).toEqual([expect.objectContaining({ type: "Action.OpenUrl" })]);
  });

  it("a ticket that's gone is a notice", () => {
    const c = ticketCard(ticket({ gone: true }));
    expect(c).toEqual(noticeCard(["INC-000042: Printer jams", "This ticket isn't available any more."]));
  });

  it("shows a note about what just happened", () => {
    expect(texts(ticketCard(ticket({ note: "Your reply was sent." })))).toContain("Your reply was sent.");
  });
});

describe("ticketListCard", () => {
  it("lists tickets with Show", () => {
    const c = ticketListCard(
      [{ id: "t1", key: "INC-000001", title: "Printer", statusLabel: "Received" }],
      "https://x/portal",
    );
    expect(texts(c)).toContain("**INC-000001** Printer");
    expect(executes(c)[0]!.data).toEqual({ verb: "ticket.show", ticketId: "t1" });
  });
  it("says when there are none", () => {
    expect(texts(ticketListCard([], "https://x/portal"))).toContain("You have no open tickets.");
  });
});
