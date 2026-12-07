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
  "approval.approve",
  "approval.reject",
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
export const cardTime = (iso: string) =>
  `{{DATE(${iso.replace(/\.\d{3}Z$/, "Z")}, SHORT)}} {{TIME(${iso.replace(/\.\d{3}Z$/, "Z")})}}`;
const when = cardTime;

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

// ─────────────────────────────────────────────── Notifications (§13.1 F)

export interface NotificationCardView {
  title: string;
  body?: string;
  /** "Open in Teams" (the tab, at the ticket) and "Open in browser". */
  links: Array<{ title: string; url: string }>;
}

/** A notification in the person's chat with the bot: what happened, and where to see it. */
export function notificationCard(v: NotificationCardView): AdaptiveCardJson {
  return card(
    [text(plain(cut(v.title, 300)), { weight: "Bolder" }), ...(v.body ? [text(plain(cut(v.body, 500)))] : [])],
    v.links.map((l) => openUrl(l.title, l.url)),
  );
}

// ─────────────────────────────────────────────── Approvals (§13.2 "Cards")

export interface ApprovalCardView {
  /** The approval the card's buttons decide (a High-risk change's two share one card). */
  approvalId: string;
  key: string;
  title: string;
  /** "Software request", "Normal change". */
  typeLabel: string;
  requestedBy: string;
  /** A change's risk, window (ISO times) and implementer. */
  risk?: string;
  window?: { start: string; end: string };
  implementer?: string;
  /** The request's or the change's own words. */
  summary?: string;
  /** "Approved by Avery Approver (1 of 2)". */
  progress?: string;
  state:
    | { kind: "open" }
    | { kind: "waiting"; line: string }
    | { kind: "decided"; decision: "APPROVED" | "REJECTED"; by: string; at: string; comment?: string }
    | { kind: "closed"; line: string };
  /** The approval page in the browser. */
  url: string;
  /** What just happened ("You approved it. The change is scheduled."). */
  note?: string;
}

/**
 * An approval card (proposal F): the request or change, and Approve and Reject for the person it
 * was sent to while it's theirs to decide. Once decided, everyone it was sent to sees who decided.
 */
export function approvalCard(v: ApprovalCardView): AdaptiveCardJson {
  const body: CardElement[] = [
    small(`${v.key} · ${v.typeLabel} · needs approval`),
    text(plain(v.title), { size: "Medium", weight: "Bolder", spacing: "None" }),
    {
      type: "FactSet",
      facts: [
        { title: "Asked by", value: plain(v.requestedBy) },
        ...(v.risk ? [{ title: "Risk", value: v.risk }] : []),
        ...(v.window ? [{ title: "Window", value: `${when(v.window.start)} to ${when(v.window.end)}` }] : []),
        ...(v.implementer ? [{ title: "Implementer", value: plain(v.implementer) }] : []),
      ],
    },
  ];
  if (v.summary) body.push({ type: "Container", style: "emphasis", items: [text(cut(plain(v.summary), 600))] });
  if (v.progress) body.push(text(plain(v.progress), { spacing: "Medium" }));
  const st = v.state;
  if (st.kind === "decided") {
    body.push(
      text(`${st.decision === "APPROVED" ? "Approved" : "Rejected"} by ${plain(st.by)}, ${when(st.at)}`, {
        weight: "Bolder",
        color: st.decision === "APPROVED" ? "Good" : "Attention",
        spacing: "Medium",
      }),
    );
    if (st.comment) body.push(small(`"${cut(plain(st.comment), 400)}"`, { spacing: "None" }));
  } else if (st.kind === "waiting" || st.kind === "closed") {
    body.push(text(plain(st.line), { spacing: "Medium", isSubtle: st.kind === "closed" }));
  }
  if (v.note) body.push(text(plain(v.note), { color: "Good", spacing: "Small" }));
  const actions: CardElement[] = [];
  if (st.kind === "open") {
    body.push({
      type: "Input.Text",
      id: "comment",
      label: "A note (needed if you reject it)",
      placeholder: "Why, or anything they should know",
      isMultiline: true,
      maxLength: 2000,
    });
    actions.push(
      execute("Approve", "approval.approve", { approvalId: v.approvalId }, { style: "positive" }),
      execute("Reject", "approval.reject", { approvalId: v.approvalId }, { style: "destructive" }),
    );
  }
  actions.push(openUrl("Open in browser", v.url));
  return card(body, actions);
}

// ─────────────────────────────────────────────── Channel posts (§13.1 F)

export interface IncidentPostView {
  key: string;
  title: string;
  priority: string;
  statusLabel: string;
  done: boolean;
  major: boolean;
  withIt?: string;
  site?: string;
  service?: string;
  createdAt: string;
  updatedAt: string;
  resolution?: string;
  /** Deleted, or no longer something IT works. */
  gone?: boolean;
  url: string;
}

/** A P1/P2 incident's post in the IT channel, updated as it moves. */
export function itChannelCard(v: IncidentPostView): AdaptiveCardJson {
  if (v.gone) return noticeCard([`${v.key}: ${plain(v.title)}`, "This ticket was deleted."]);
  const body: CardElement[] = [
    small(`${v.priority} incident · ${v.key}${v.major ? " · major incident" : ""}`, {
      color: v.done ? "Default" : "Attention",
      isSubtle: v.done,
    }),
    text(plain(v.title), { size: "Medium", weight: "Bolder", spacing: "None" }),
    {
      type: "FactSet",
      facts: [
        { title: "Status", value: v.statusLabel },
        { title: "With", value: v.withIt ? plain(v.withIt) : "Nobody yet" },
        ...(v.site ? [{ title: "Site", value: plain(v.site) }] : []),
        ...(v.service ? [{ title: "Service", value: plain(v.service) }] : []),
        { title: "Opened", value: when(v.createdAt) },
        { title: "Updated", value: when(v.updatedAt) },
      ],
    },
  ];
  if (v.done && v.resolution)
    body.push({
      type: "Container",
      style: "emphasis",
      items: [small("Resolution:"), text(cut(plain(v.resolution), 600))],
    });
  return card(body, [openUrl("Open in IT Hub", v.url)]);
}

/**
 * The major-incident broadcast in the announcements channel: posted when the flag is set,
 * updated when it's cleared or the incident is resolved. Titles only, as the portal's banner.
 */
export function majorIncidentCard(v: Omit<IncidentPostView, "url"> & { helpUrl: string }): AdaptiveCardJson {
  const live = v.major && !v.done && !v.gone;
  return card(
    live
      ? [
          text("Major incident", { weight: "Bolder", color: "Attention" }),
          text(plain(v.title), { size: "Medium", weight: "Bolder", spacing: "None" }),
          text("IT is working on it. No need to report it again: we'll update this post."),
          small(`Since ${when(v.createdAt)}`),
        ]
      : [
          text(v.done || v.gone ? "Resolved" : "Update", { weight: "Bolder", color: "Good" }),
          text(plain(v.title), { size: "Medium", weight: "Bolder", spacing: "None" }),
          text(
            v.done || v.gone
              ? "IT has fixed this. If something still isn't working for you, tell IT."
              : "IT no longer treats this as a major incident. If it still affects you, tell IT.",
          ),
          small(`Updated ${when(v.updatedAt)}`),
        ],
    [openUrl("Get help from IT", v.helpUrl)],
  );
}

/** An activity carrying one card. */
export function cardActivity(c: AdaptiveCardJson) {
  return { type: "message" as const, attachments: [{ contentType: CARD_CONTENT_TYPE, content: c }] };
}
