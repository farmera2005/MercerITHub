import "server-only";
import { toActivityParams, type IAdaptiveCardActionInvokeActivity } from "@microsoft/teams.api";
import type { IAdaptiveCard } from "@microsoft/teams.cards";
import type { IActivityContext } from "@microsoft/teams.apps";
import { z, ZodError } from "zod";
import { textToHtml } from "@/features/tickets/email/parse";
import { LEVELS } from "@/features/tickets/schemas";
import { recordDeflection } from "@/features/tickets/service/portal";
import { decideApproval } from "@/features/tickets/service/catalog";
import { addComment, confirmFixed, createTicket, findTicketId, rateTicket } from "@/features/tickets/service/tickets";
import { parseTicketKey, ticketKey } from "@/features/tickets/state-machines";
import type { Actor } from "@/server/actor";
import { db } from "@/server/db";
import { AppError } from "@/server/errors";
import { loadActor } from "@/server/load-actor";
import { logger } from "@/server/logger";
import { imageAttachments, saveScreenshots } from "./attachments";
import { approvalCardView } from "./approval-cards";
import {
  approvalCard,
  CARD_CONTENT_TYPE,
  cardActivity,
  intakeCard,
  noticeCard,
  plain,
  ticketCard,
  ticketListCard,
  type AdaptiveCardJson,
} from "./cards";
import { helpText, messageText, parseCommand, type Command } from "./commands";
import type { BotEnv, CardActionHandler, MessageHandler } from "./handlers";
import { buildIntake, categoryFields, openTicketsOf } from "./intake";
import { movedCard, ticketOfCard, trackTicketCard } from "./ticket-cards";
import { browserUrl, statusForRequester, ticketCardView } from "./ticket-view";

/**
 * The bot's conversation with a person (PLAN.md §13.1 D). A message (or `new …`) starts a ticket:
 * help articles that match, then a card to check and send. `status KEY` and `mytickets` answer with
 * cards; each ticket has one card in the chat, updated in place. Buttons come back as card actions
 * handled below, as the person, through the ticket service (channel Teams, audited as anywhere).
 *
 * The logic is in botMessage() and botCardAction(), which don't need Teams; the handlers at the
 * end send what they return.
 */

export interface BotPerson {
  userId: string;
  name: string;
}

/** What the bot sends: a line of text, or a card (a ticket's card becomes its card in the chat). */
export type BotOutput = { text: string } | { card: AdaptiveCardJson; ticketId?: string };

const NO_TEXT = "Tell me what's wrong, in a sentence or two. You can paste a screenshot too.";

async function myTicketsCard(actor: Actor): Promise<AdaptiveCardJson> {
  const rows = await openTicketsOf(actor.userId, 10);
  return ticketListCard(
    rows.map((r) => ({
      id: r.id,
      key: r.key,
      title: r.title,
      statusLabel: statusForRequester(r.status, r.pendingReason),
    })),
    await browserUrl("/portal"),
  );
}

export interface BotMessageInput {
  text: string;
  /** Pasted screenshots: Teams' addresses for them (imageAttachments()). */
  images?: Array<{ url: string; name?: string }>;
}

export interface BotDeps {
  /** The bot's own token, to download screenshots from Teams. */
  botToken?: () => Promise<string>;
  fetchFn?: typeof fetch;
}

/** The bot's answer to a message from a person IT Hub knows. */
export async function botMessage(person: BotPerson, input: BotMessageInput, deps: BotDeps = {}): Promise<BotOutput[]> {
  const actor = await loadActor(person.userId);
  if (!actor) return [{ text: "Your IT Hub account is turned off. Please call IT." }];
  const text = input.text.trim();
  const images = input.images ?? [];
  const cmd: Command = images.length ? { kind: "new", text } : parseCommand(text);
  switch (cmd.kind) {
    case "hello":
    case "help":
      return [{ text: helpText(person.name) }];
    case "thanks":
      return [{ text: "You're welcome." }];
    case "mytickets":
      return [{ card: await myTicketsCard(actor) }];
    case "status": {
      const id = parseTicketKey(cmd.key) ? await findTicketId(db, cmd.key.trim()) : null;
      const view = id ? await ticketCardView(id, actor.userId) : null;
      if (!id || !view || view.gone)
        return [
          {
            text: `I couldn't find a ticket of yours called "${plain(cmd.key.slice(0, 40))}". Here are your open ones:`,
          },
          { card: await myTicketsCard(actor) },
        ];
      return [{ card: ticketCard(view), ticketId: id }];
    }
    case "new": {
      let files: Array<{ id: string; name: string }> = [];
      let skipped = 0;
      if (images.length && deps.botToken)
        ({ files, skipped } = await saveScreenshots(actor, images, deps.botToken, deps.fetchFn));
      else skipped = images.length;
      if (!cmd.text && !files.length) return [{ text: skipped ? couldntAttach(skipped) : NO_TEXT }];
      const out: BotOutput[] = [];
      if (skipped) out.push({ text: couldntAttach(skipped) });
      out.push({ card: intakeCard(await buildIntake(actor, { text: cmd.text, files })) });
      return out;
    }
  }
}

const couldntAttach = (n: number) =>
  `I couldn't attach ${n === 1 ? "a picture" : `${n} pictures`} (too big, or not a picture). You can add files to the ticket in IT Hub.`;

// ─────────────────────────────────────────────── Buttons

export interface CardActionInput {
  verb: string;
  /** The button's data and every input on the card. */
  data: Record<string, unknown>;
  /** The message the card is in. */
  activityId?: string;
}

export interface CardActionResult {
  /** Replaces the card that was clicked. */
  card?: AdaptiveCardJson;
  /** Shown on the card instead, which stays as it was (a problem to fix). */
  message?: string;
  /** The clicked card now shows this ticket: it's the ticket's card in the chat. */
  ticketId?: string;
  /** Sent as new messages. */
  send?: BotOutput[];
}

const ids = z.array(z.uuid()).max(20).catch([]);
const text = (max: number) =>
  z
    .string()
    .max(max * 2)
    .catch("")
    .transform((s) => s.trim().slice(0, max));

const IntakeData = z.object({
  query: text(200),
  searched: z.boolean().catch(false),
  fileIds: ids,
  title: text(200),
  category: z.string().catch(""),
  urgency: z.enum(LEVELS).catch("MEDIUM"),
  description: text(4000),
});
const TicketRef = z.object({ ticketId: z.uuid() });

const STALE_BUTTON = "That button doesn't work any more. Message me to start again.";

/** A refusal in words for the card: the service's own message, or a general one. */
function problemText(err: unknown): string | null {
  if (err instanceof ZodError) return err.issues[0]?.message ?? "Check what you entered.";
  if (err instanceof AppError) {
    if (err.status === 403 || err.status === 404) return "You can't do that on this ticket any more.";
    return err.message;
  }
  return null;
}

async function ticketAnswer(ticketId: string, actor: Actor, note: string): Promise<CardActionResult> {
  return { card: ticketCard(await ticketCardView(ticketId, actor.userId, note)), ticketId };
}

/** What a button on one of the bot's cards does, as the person who clicked it. */
export async function botCardAction(person: BotPerson, input: CardActionInput): Promise<CardActionResult> {
  const actor = await loadActor(person.userId);
  if (!actor) return { message: "Your IT Hub account is turned off. Please call IT." };
  try {
    return await act(actor, input);
  } catch (err) {
    const message = problemText(err);
    if (message) return { message };
    logger.error({ err, verb: input.verb }, "Teams: a card button failed");
    return { message: "Something went wrong. Try again, or use IT Hub in your browser." };
  }
}

async function act(actor: Actor, { verb, data, activityId }: CardActionInput): Promise<CardActionResult> {
  switch (verb) {
    case "intake.create": {
      // Clicked twice: the card already became the ticket.
      const done = activityId ? await ticketOfCard(actor.userId, activityId) : null;
      if (done) return ticketAnswer(done, actor, "This ticket is already open.");
      const v = IntakeData.parse(data);
      const t = await createTicket(
        actor,
        {
          type: "INCIDENT",
          title: v.title,
          descriptionHtml: textToHtml(v.description),
          urgency: v.urgency,
          ...categoryFields(v.category),
          attachmentIds: v.fileIds,
        },
        { channel: "TEAMS" },
      );
      if (v.searched && v.query)
        await recordDeflection(actor, { query: v.query, outcome: "TICKET_OPENED", ticketId: t.id }).catch(
          (err: unknown) => logger.warn({ err: (err as Error).message }, "Teams: couldn't count a deflection"),
        );
      return ticketAnswer(t.id, actor, `Sent to IT as ${t.key}. I'll update this card as it moves.`);
    }
    case "intake.cancel":
      return { card: noticeCard(["Cancelled.", "Nothing was sent to IT. Message me any time."]) };
    case "intake.add": {
      const v = TicketRef.extend({ fileIds: ids, description: text(4000) }).parse(data);
      if (!v.description && !v.fileIds.length) return { message: "Write something in Details first." };
      const r = await addComment(
        actor,
        {
          ticketId: v.ticketId,
          bodyHtml: textToHtml(v.description || "Screenshot from Teams."),
          visibility: "PUBLIC",
          attachmentIds: v.fileIds,
        },
        { channel: "TEAMS" },
      );
      if (r.newTicket)
        return ticketAnswer(r.newTicket.id, actor, `That ticket was closed, so I opened ${r.newTicket.key} for this.`);
      return ticketAnswer(r.ticketId, actor, "Added to the ticket.");
    }
    case "deflect.solved": {
      const v = z.object({ pageId: z.uuid(), query: text(200) }).parse(data);
      await recordDeflection(actor, { query: v.query || "(Teams)", outcome: "SOLVED", pageId: v.pageId });
      return { card: noticeCard(["Glad that helped.", "No ticket needed. Message me if anything else comes up."]) };
    }
    case "ticket.reply":
    case "ticket.reopen": {
      const v = TicketRef.extend({
        reply: z.string().trim().min(1, "Write something first.").max(4000, "That's too long for one reply."),
      }).parse(data);
      const r = await addComment(
        actor,
        { ticketId: v.ticketId, bodyHtml: textToHtml(v.reply), visibility: "PUBLIC" },
        { channel: "TEAMS" },
      );
      if (r.newTicket)
        return ticketAnswer(r.newTicket.id, actor, `That ticket was closed, so I opened ${r.newTicket.key} for this.`);
      return ticketAnswer(
        r.ticketId,
        actor,
        verb === "ticket.reopen" ? "Sent. The ticket is open again." : "Your reply was sent.",
      );
    }
    case "ticket.fixed": {
      const { ticketId } = TicketRef.parse(data);
      await confirmFixed(actor, { ticketId });
      return ticketAnswer(ticketId, actor, "Thanks. The ticket is closed.");
    }
    case "ticket.rate": {
      const v = TicketRef.extend({ score: z.coerce.number().int().min(1).max(5).catch(5) }).parse(data);
      await rateTicket(actor, { ticketId: v.ticketId, score: v.score });
      return ticketAnswer(v.ticketId, actor, "Thanks for the rating.");
    }
    case "ticket.show": {
      const { ticketId } = TicketRef.parse(data);
      const view = await ticketCardView(ticketId, actor.userId);
      if (view.gone) return { message: "That ticket isn't available any more." };
      return { card: await myTicketsCard(actor), send: [{ card: ticketCard(view), ticketId }] };
    }
    case "approval.approve":
    case "approval.reject":
      return decideFromCard(actor, verb, data);
    default:
      return { message: STALE_BUTTON };
  }
}

const DECIDED: Record<string, string> = {
  SCHEDULED: "You approved it. The change is scheduled.",
  AWAITING_APPROVAL: "You approved it. It's waiting for the next approval.",
  FULFILLING: "You approved it. IT is on it.",
  REJECTED: "You rejected it. They'll see your note.",
};

/**
 * Approve or Reject on an approval card (proposal F): decided as the person, through the same
 * service as the approval page, recorded as made in Teams. The card then shows the decision; a
 * decision someone else made first (or one they can't make) shows on the card as it is now.
 */
async function decideFromCard(actor: Actor, verb: string, data: Record<string, unknown>): Promise<CardActionResult> {
  const ref = z.object({ approvalId: z.uuid() }).safeParse(data);
  if (!ref.success) return { message: STALE_BUTTON };
  const v = { approvalId: ref.data.approvalId, comment: text(2000).parse(data.comment) };
  let note: string;
  try {
    const r = await decideApproval(actor, {
      approvalId: v.approvalId,
      decision: verb === "approval.approve" ? "APPROVED" : "REJECTED",
      comment: v.comment || null,
      via: "TEAMS",
    });
    note = DECIDED[r.status] ?? "Done.";
  } catch (err) {
    // A note to add (rejecting says why) stays a message on the card as it was.
    if (!(err instanceof AppError) || err.status === 400) throw err;
    note = err.message;
  }
  const view = await approvalCardView(v.approvalId, actor.userId, note);
  if (!view) return { message: "That approval isn't available any more." };
  return { card: approvalCard(view) };
}

// ─────────────────────────────────────────────── Teams

type MessageCtx = Parameters<MessageHandler>[0];
type AnyCtx = MessageCtx | IActivityContext<IAdaptiveCardActionInvokeActivity>;

/** This message now shows the ticket; the ticket's previous card says where it went. */
async function moveTicketCard(ctx: AnyCtx, userId: string, ticketId: string, activityId: string): Promise<void> {
  const previous = await trackTicketCard(userId, ticketId, activityId);
  if (!previous) return;
  const t = await db.ticket.findUnique({ where: { id: ticketId }, select: { type: true, number: true, title: true } });
  if (!t) return;
  await ctx.api.conversations
    .activities(ctx.activity.conversation.id)
    .update(previous.activityId, toActivityParams(cardActivity(movedCard(ticketKey(t), t.title))))
    .catch((err: unknown) => logger.info({ err: (err as Error).message }, "Teams: couldn't mark an old ticket card"));
}

async function sendOutputs(ctx: AnyCtx, userId: string, outs: BotOutput[]): Promise<void> {
  for (const o of outs) {
    if ("text" in o) {
      await ctx.send({ type: "message", text: o.text });
      continue;
    }
    const sent = await ctx.send(cardActivity(o.card));
    if (o.ticketId && sent.id) await moveTicketCard(ctx, userId, o.ticketId, sent.id);
  }
}

export const onTeamsMessage: MessageHandler = async (ctx, person, env: BotEnv) => {
  const a = ctx.activity;
  const images = imageAttachments(a.attachments, a.serviceUrl ?? ctx.ref.serviceUrl);
  const text = messageText(a.text);
  // Searching, Claude and downloads take a moment: show "typing…" for anything but a quick answer.
  if (images.length || parseCommand(text).kind === "new") await ctx.send({ type: "typing" }).catch(() => undefined);
  const outs = await botMessage(person, { text, images }, { botToken: env.botToken });
  await sendOutputs(ctx, person.userId, outs);
};

export const onTeamsCardAction: CardActionHandler = async (ctx, person) => {
  const a = ctx.activity;
  const action = a.value?.action as { verb?: string; data?: unknown } | undefined;
  const data = action?.data && typeof action.data === "object" ? (action.data as Record<string, unknown>) : {};
  const verb = String(action?.verb ?? data.verb ?? "");
  const r = await botCardAction(person, { verb, data, activityId: a.replyToId });
  if (r.ticketId && a.replyToId) await moveTicketCard(ctx, person.userId, r.ticketId, a.replyToId);
  if (r.send) await sendOutputs(ctx, person.userId, r.send);
  if (r.card) return { statusCode: 200, type: CARD_CONTENT_TYPE, value: r.card as unknown as IAdaptiveCard };
  return { statusCode: 200, type: "application/vnd.microsoft.activity.message", value: r.message ?? "Done." };
};

export const teamsBot = { onMessage: onTeamsMessage, onCardAction: onTeamsCardAction };
