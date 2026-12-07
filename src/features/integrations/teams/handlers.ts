import "server-only";
import type {
  Activity,
  AdaptiveCardActionResponse,
  ConversationReference,
  IAdaptiveCardActionInvokeActivity,
  IMessageActivity,
} from "@microsoft/teams.api";
import type { App, IActivityContext } from "@microsoft/teams.apps";
import { db } from "@/server/db";
import { logger } from "@/server/logger";
import { removePersonalRef, removeTeam, saveTeamChannels, savePersonalRef } from "./conversations";
import { noteTeamsUse, resolveTeamsPerson, type TeamsMember, type TeamsPerson } from "./people";
import type { TeamsSettings } from "./settings";

/**
 * What the bot does with each kind of activity (PLAN.md §13.2). Every activity is from Teams
 * (the SDK checked its token) and is then checked here for your tenant. The bot's conversation
 * itself (new tickets, status, cards) is in bot.ts.
 */

/** Where the Admin page's "last message received" comes from: written at most once a minute. */
export const LAST_ACTIVITY_KEY = "teams.lastActivity";
const WRITE_EVERY_MS = 60_000;
let lastWrite = 0;

export function tenantOf(a: Activity): string | undefined {
  const fromChannel = (a.channelData as { tenant?: { id?: string } } | undefined)?.tenant?.id;
  return a.conversation?.tenantId ?? fromChannel;
}

function teamOf(a: Activity): { id: string; name?: string } | undefined {
  const team = (a.channelData as { team?: { id?: string; name?: string } } | undefined)?.team;
  return team?.id ? { id: team.id, name: team.name } : undefined;
}

const isPersonal = (a: Activity) => a.conversation?.conversationType === "personal";

/** A log-style record for Admin → Teams (not a configuration change: not audited, like tunnel visits). */
async function noteActivity(type: string): Promise<void> {
  if (Date.now() - lastWrite < WRITE_EVERY_MS) return;
  lastWrite = Date.now();
  const value = { at: new Date().toISOString(), type };
  await db.systemState
    .upsert({ where: { key: LAST_ACTIVITY_KEY }, create: { key: LAST_ACTIVITY_KEY, value }, update: { value } })
    .catch((err: unknown) => logger.warn({ err }, "couldn't note a Teams activity"));
}

export function resetTeamsActivityNoteForTests(): void {
  lastWrite = 0;
}

type Ctx = IActivityContext<Activity>;

/** The sender as an IT Hub user (added if new), or why not. */
export async function personFor(ctx: Ctx, s: TeamsSettings): Promise<TeamsPerson> {
  const a = ctx.activity;
  return resolveTeamsPerson(
    { tenantId: tenantOf(a), aadObjectId: a.from?.aadObjectId, name: a.from?.name },
    s.tenantId,
    async () => (await ctx.api.conversations.members(a.conversation.id).getById(a.from.id)) as unknown as TeamsMember,
  );
}

/** Saves (or refreshes) the person's chat with the bot. */
export async function rememberChat(ctx: Ctx, userId: string): Promise<void> {
  const a = ctx.activity;
  await savePersonalRef(userId, {
    serviceUrl: a.serviceUrl ?? ctx.ref.serviceUrl,
    conversationId: a.conversation.id,
    tenantId: tenantOf(a) ?? "",
    teamsUserId: a.from.id,
  });
}

/** Reads a team's channels from Teams and saves them; the General channel alone if Teams won't say. */
async function rememberTeam(ctx: Ctx): Promise<void> {
  const a = ctx.activity;
  const team = teamOf(a);
  if (!team) return;
  let channels: Array<{ id: string; name?: string | null }>;
  try {
    channels = (await ctx.api.teams.getConversations(team.id))
      .filter((c): c is typeof c & { id: string } => !!c.id)
      .map((c) => ({ id: c.id, name: c.name }));
  } catch (err) {
    logger.warn({ err: (err as Error).message }, "Teams: couldn't list a team's channels; saving General only");
    channels = [{ id: team.id, name: "General" }];
  }
  let teamName = team.name;
  if (!teamName)
    teamName = await ctx.api.teams.getById(team.id).then(
      (t) => t.name ?? undefined,
      () => undefined,
    );
  await saveTeamChannels(
    {
      teamId: team.id,
      teamName: teamName || "A team",
      serviceUrl: a.serviceUrl ?? ctx.ref.serviceUrl,
      tenantId: tenantOf(a) ?? "",
    },
    channels,
  );
}

export const REFUSALS: Record<Exclude<TeamsPerson, { ok: true }>["reason"], string> = {
  "other-tenant": "Sorry: this app is only for people in our organization.",
  guest: "Sorry: this app is only for people in our organization, not guests.",
  inactive: "Your IT Hub account is turned off. Please call IT.",
  unknown: "Sorry: I couldn't tell who you are. Please try again, or use IT Hub in your browser.",
};

/** What the bot's conversation needs from the app it runs in. */
export interface BotEnv {
  /** The bot's own token for Teams' connector (screenshots are downloaded with it). */
  botToken: () => Promise<string>;
}

type Person = { userId: string; name: string };
type CardCtx = IActivityContext<IAdaptiveCardActionInvokeActivity>;

/** The bot's conversation (bot.ts): a message from a known person, and a button they clicked. */
export type MessageHandler = (ctx: IActivityContext<IMessageActivity>, person: Person, env: BotEnv) => Promise<void>;
export type CardActionHandler = (ctx: CardCtx, person: Person, env: BotEnv) => Promise<AdaptiveCardActionResponse>;
export interface TeamsBot {
  onMessage: MessageHandler;
  onCardAction: CardActionHandler;
}

const cardMessage = (value: string): AdaptiveCardActionResponse => ({
  statusCode: 200,
  type: "application/vnd.microsoft.activity.message",
  value,
});

export function registerTeamsHandlers(app: App, s: TeamsSettings, bot: TeamsBot, env: BotEnv): void {
  // Your tenant only (PLAN.md §13.2 "People"); the SDK has already checked the token is Teams'.
  app.use(async (ctx) => {
    const a = ctx.activity;
    const tenant = tenantOf(a);
    if (a.channelId !== "msteams" || !s.tenantId || tenant?.toLowerCase() !== s.tenantId.toLowerCase()) {
      logger.warn({ type: a.type, channel: a.channelId }, "Teams: refused an activity from another tenant");
      return;
    }
    await noteActivity(a.type);
    return ctx.next();
  });

  app.on("install.add", async (ctx) => {
    if (isPersonal(ctx.activity)) {
      const p = await personFor(ctx, s);
      if (p.ok) await rememberChat(ctx, p.userId);
    } else await rememberTeam(ctx);
  });

  app.on("install.remove", async (ctx) => {
    const a = ctx.activity;
    if (isPersonal(a)) {
      const oid = a.from?.aadObjectId?.toLowerCase();
      const u = oid ? await db.user.findFirst({ where: { entraObjectId: oid }, select: { id: true } }) : null;
      if (u) await removePersonalRef(u.id);
    } else {
      const team = teamOf(a);
      if (team) await removeTeam(team.id);
    }
  });

  app.on("conversationUpdate", async (ctx) => {
    const a = ctx.activity;
    const botId = ctx.ref.bot?.id ?? a.recipient?.id;
    const botAdded = a.membersAdded?.some((m) => m.id === botId);
    const botRemoved = a.membersRemoved?.some((m) => m.id === botId);
    const event = (a.channelData as { eventType?: string } | undefined)?.eventType;
    if (isPersonal(a)) {
      if (botAdded) {
        const p = await personFor(ctx, s);
        if (p.ok) await rememberChat(ctx, p.userId);
      }
      return;
    }
    const team = teamOf(a);
    if (!team) return;
    if (botRemoved || event === "teamDeleted" || event === "teamHardDeleted") return removeTeam(team.id);
    if (
      botAdded ||
      ["channelCreated", "channelDeleted", "channelRenamed", "channelRestored", "teamRenamed", "teamRestored"].includes(
        event ?? "",
      )
    )
      await rememberTeam(ctx);
  });

  app.on("message", async (ctx) => {
    if (!isPersonal(ctx.activity)) return; // in a channel, the bot only posts
    const p = await personFor(ctx, s);
    if (!p.ok) {
      await ctx.send(REFUSALS[p.reason]);
      return;
    }
    await rememberChat(ctx, p.userId);
    await noteTeamsUse(p.userId);
    await bot.onMessage(ctx, p, env);
  });

  // A button on one of the bot's cards (Universal Actions): the person's identity comes with it.
  app.on("card.action", async (ctx) => {
    if (!isPersonal(ctx.activity)) return cardMessage("Open this in your chat with IT Hub.");
    const p = await personFor(ctx, s);
    if (!p.ok) return cardMessage(REFUSALS[p.reason]);
    await rememberChat(ctx, p.userId);
    return bot.onCardAction(ctx, p, env);
  });
}

export type { ConversationReference };
