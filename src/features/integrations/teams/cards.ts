/**
 * The bot's Adaptive Cards (PLAN.md §13.2 "Cards"), built as plain JSON so they can be checked in
 * tests. Buttons are Universal Actions (`Action.Execute`): Teams sends the verb, the card's data
 * and every input on the card to the bot with the person's identity, and the bot answers with the
 * card that replaces this one.
 */

export type CardElement = Record<string, unknown>;
export interface AdaptiveCardJson {
  type: "AdaptiveCard";
  $schema: string;
  version: string;
  body: CardElement[];
  actions?: CardElement[];
  msteams?: { width: "Full" };
}

export const CARD_CONTENT_TYPE = "application/vnd.microsoft.card.adaptive";

/** The verbs the bot's cards send (bot.ts handles each). */
export const VERBS = [
  "intake.create",
  "intake.cancel",
  "intake.add",
  "deflect.solved",
  "ticket.reply",
  "ticket.reopen",
  "ticket.fixed",
  "ticket.rate",
  "ticket.show",
] as const;
export type Verb = (typeof VERBS)[number];

const card = (body: CardElement[], actions?: CardElement[]): AdaptiveCardJson => ({
  type: "AdaptiveCard",
  $schema: "http://adaptivecards.io/schemas/adaptive-card.json",
  version: "1.5",
  body,
  ...(actions?.length ? { actions } : {}),
  msteams: { width: "Full" },
});

const text = (t: string, extra: CardElement = {}): CardElement => ({
  type: "TextBlock",
  text: t,
  wrap: true,
  ...extra,
});
const small = (t: string, extra: CardElement = {}) => text(t, { size: "Small", isSubtle: true, ...extra });
const execute = (
  title: string,
  verb: Verb,
  data: Record<string, unknown> = {},
  extra: CardElement = {},
): CardElement => ({
  type: "Action.Execute",
  title,
  verb,
  data: { verb, ...data },
  ...extra,
});
const openUrl = (title: string, url: string): CardElement => ({ type: "Action.OpenUrl", title, url });

/** Adaptive Card text is Markdown-ish: keep people's words from turning into links or formatting. */
export function plain(s: string): string {
  return s.replace(/([\\`*_[\]()#>~|!])/g, "\\$1").replace(/\r\n?/g, "\n");
}

const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

/** A card with a line or two and no buttons: what an answered card turns into. */
export function noticeCard(lines: string[]): AdaptiveCardJson {
  return card(lines.map((l, i) => (i === 0 ? text(l, { weight: "Bolder" }) : text(l))));
}

// ─────────────────────────────────────────────── New ticket

export const URGENCY_CHOICES = [
  { title: "High: I can't work", value: "HIGH" },
  { title: "Medium: it's slowing me down", value: "MEDIUM" },
  { title: "Low: it can wait", value: "LOW" },
] as const;

export interface IntakeView {
  /** What they wrote: the ticket's details. */
  text: string;
  /** What the help articles were searched with (counts deflections). */
  query: string;
  articles: Array<{ pageId: string; title: string; url: string; snippet?: string }>;
  title: string;
  /** "categoryId" or "categoryId/subcategoryId". */
  category: string;
  categories: Array<{ value: string; title: string }>;
  urgency: "HIGH" | "MEDIUM" | "LOW";
  /** Claude made the suggestion (it says so on the card). */
  suggested: boolean;
  files: Array<{ id: string; name: string }>;
  /** Their open tickets, newest first: "Add this to INC-…" instead. */
  openTickets: Array<{ id: string; key: string; title: string }>;
  /** Shown above the form when the last try was refused. */
  error?: string;
}

/** Help articles first, then the ticket to confirm (proposal D), or "add it to a ticket you have". */
export function intakeCard(v: IntakeView): AdaptiveCardJson {
  const body: CardElement[] = [];
  if (v.articles.length) {
    body.push(text("These might help:", { weight: "Bolder" }));
    for (const a of v.articles)
      body.push({
        type: "Container",
        spacing: "Small",
        items: [
          text(`[${plain(a.title)}](${a.url})`),
          ...(a.snippet ? [small(cut(plain(a.snippet), 200))] : []),
          {
            type: "ActionSet",
            actions: [execute("This solved it", "deflect.solved", { pageId: a.pageId, query: v.query })],
          },
        ],
      });
  }
  body.push(
    text(v.articles.length ? "Still need IT? Check this and open a ticket:" : "Check this and open a ticket:", {
      weight: "Bolder",
      spacing: v.articles.length ? "Large" : "Default",
      separator: v.articles.length > 0,
    }),
  );
  if (v.suggested) body.push(small("IT Hub's AI filled this in from your message. Change anything that's wrong."));
  if (v.error) body.push(text(plain(v.error), { color: "Attention" }));
  body.push(
    {
      type: "Input.Text",
      id: "title",
      label: "Title",
      value: v.title,
      maxLength: 200,
      isRequired: true,
      errorMessage: "Give it a short title.",
    },
    {
      type: "Input.ChoiceSet",
      id: "category",
      label: "Category",
      style: "compact",
      value: v.category,
      choices: [{ title: "Not sure", value: "" }, ...v.categories],
    },
    {
      type: "Input.ChoiceSet",
      id: "urgency",
      label: "How urgent is it?",
      style: "compact",
      value: v.urgency,
      choices: URGENCY_CHOICES,
    },
    { type: "Input.Text", id: "description", label: "Details", value: v.text, isMultiline: true, maxLength: 4000 },
  );
  if (v.files.length) body.push(small(`Attached: ${v.files.map((f) => plain(f.name)).join(", ")}`));
  const fileIds = v.files.map((f) => f.id);
  if (v.openTickets.length) {
    body.push(text("Or is it about a ticket you already have?", { spacing: "Large", separator: true }), {
      type: "ActionSet",
      actions: v.openTickets.map((t) =>
        execute(`Add it to ${t.key}`, "intake.add", { ticketId: t.id, fileIds }, { tooltip: cut(t.title, 100) }),
      ),
    });
  }
  return card(body, [
    execute(
      "Open ticket",
      "intake.create",
      { query: v.query, searched: v.articles.length > 0, fileIds },
      { style: "positive" },
    ),
    execute("Cancel", "intake.cancel"),
  ]);
}

// ─────────────────────────────────────────────── The ticket

export interface TicketCardView {
  id: string;
  key: string;
  title: string;
  typeLabel: string;
  /** What the person sees: "In progress", "Waiting for your reply"… */
  statusLabel: string;
  /** "Resolved", "Fulfilled": IT says it's done, waiting for them to agree. */
  done: boolean;
  /** Closed, rejected, cancelled: nothing more happens here. */
  final: boolean;
  /** Who has it: a person in IT, or a team. */
  withIt?: string;
  updatedAt: string;
  /** The latest public message, from IT or from them. */
  last?: { from: string; text: string; at: string };
  /** IT's resolution notes (or the reason it was rejected). */
  resolution?: string;
  url: string;
  canReply: boolean;
  canConfirm: boolean;
  canRate: boolean;
  rating?: number | null;
  /** The ticket was deleted, or they can't see it any more. */
  gone?: boolean;
  /** A line for what just happened ("Your reply was sent."). */
  note?: string;
}

const STARS = [5, 4, 3, 2, 1].map((n) => ({
  title: `${"★".repeat(n)}${"☆".repeat(5 - n)} ${["", "Poor", "Not great", "OK", "Good", "Great"][n]}`,
  value: String(n),
}));

/** Formats an ISO time for the card: Teams shows it in the person's own time zone. */
const when = (iso: string) =>
  `{{DATE(${iso.replace(/\.\d{3}Z$/, "Z")}, SHORT)}} {{TIME(${iso.replace(/\.\d{3}Z$/, "Z")})}}`;

/** The ticket's one card in the chat, updated in place as it moves (proposal D). */
export function ticketCard(v: TicketCardView): AdaptiveCardJson {
  if (v.gone) return noticeCard([`${v.key}: ${plain(v.title)}`, "This ticket isn't available any more."]);
  const body: CardElement[] = [
    small(`${v.key} · ${v.typeLabel}`),
    text(plain(v.title), { size: "Medium", weight: "Bolder", spacing: "None" }),
    {
      type: "FactSet",
      facts: [
        { title: "Status", value: v.statusLabel },
        ...(v.withIt ? [{ title: "With", value: plain(v.withIt) }] : []),
        { title: "Updated", value: when(v.updatedAt) },
      ],
    },
  ];
  if (v.note) body.push(text(plain(v.note), { color: "Good", spacing: "Small" }));
  if (v.resolution && (v.done || v.final))
    body.push({
      type: "Container",
      style: "emphasis",
      items: [small(v.done ? "IT says it's fixed:" : "IT's note:"), text(cut(plain(v.resolution), 600))],
    });
  else if (v.last)
    body.push({
      type: "Container",
      style: "emphasis",
      items: [small(`${plain(v.last.from)}, ${when(v.last.at)}:`), text(cut(plain(v.last.text), 600))],
    });

  const replyCard = (verb: "ticket.reply" | "ticket.reopen", label: string, placeholder: string) => ({
    type: "Action.ShowCard",
    title: label,
    card: {
      type: "AdaptiveCard",
      body: [
        {
          type: "Input.Text",
          id: "reply",
          placeholder,
          isMultiline: true,
          maxLength: 4000,
          isRequired: true,
          errorMessage: "Write something first.",
        },
      ],
      actions: [execute("Send", verb, { ticketId: v.id })],
    },
  });

  const actions: CardElement[] = [];
  if (v.done && v.canConfirm) {
    // Under the question, above the rating: the buttons that answer it.
    body.push(text("Is it working now?", { weight: "Bolder", spacing: "Medium" }), {
      type: "ActionSet",
      actions: [
        execute("It's fixed", "ticket.fixed", { ticketId: v.id }, { style: "positive" }),
        replyCard("ticket.reopen", "Still not working", "What's still wrong?"),
      ],
    });
  } else if (v.canReply && !v.final) {
    actions.push(replyCard("ticket.reply", "Reply", "Your reply to IT"));
  }
  if ((v.done || v.final) && v.canRate) {
    body.push(
      v.rating
        ? small(`You rated it ${v.rating} out of 5. Thanks.`)
        : text("How did we do?", { weight: "Bolder", spacing: "Medium" }),
    );
    if (!v.rating)
      body.push({
        type: "ColumnSet",
        columns: [
          {
            type: "Column",
            width: "stretch",
            items: [{ type: "Input.ChoiceSet", id: "score", style: "compact", value: "5", choices: STARS }],
          },
          {
            type: "Column",
            width: "auto",
            items: [{ type: "ActionSet", actions: [execute("Send rating", "ticket.rate", { ticketId: v.id })] }],
          },
        ],
      });
  }
  if (v.final && !v.canRate) body.push(small("This ticket is closed. Message me to start a new one."));
  actions.push(openUrl("Open in browser", v.url));
  return card(body, actions);
}

/** /mytickets: their open tickets, each with Show (its card, sent again at the bottom). */
export function ticketListCard(
  rows: Array<{ id: string; key: string; title: string; statusLabel: string }>,
  url: string,
): AdaptiveCardJson {
  if (!rows.length)
    return card(
      [text("You have no open tickets."), small("Tell me what's wrong to start one.")],
      [openUrl("All my tickets", url)],
    );
  return card(
    [
      text("Your open tickets", { weight: "Bolder" }),
      ...rows.map((r) => ({
        type: "ColumnSet",
        spacing: "Small",
        separator: true,
        columns: [
          {
            type: "Column",
            width: "stretch",
            items: [text(`**${r.key}** ${plain(cut(r.title, 120))}`), small(r.statusLabel, { spacing: "None" })],
          },
          {
            type: "Column",
            width: "auto",
            verticalContentAlignment: "Center",
            items: [{ type: "ActionSet", actions: [execute("Show", "ticket.show", { ticketId: r.id })] }],
          },
        ],
      })),
    ],
    [openUrl("All my tickets", url)],
  );
}

/** An activity carrying one card. */
export function cardActivity(c: AdaptiveCardJson) {
  return { type: "message" as const, attachments: [{ contentType: CARD_CONTENT_TYPE, content: c }] };
}
