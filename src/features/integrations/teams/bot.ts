import "server-only";
import type { MessageHandler } from "./handlers";

const first = (name: string) => name.split(/\s+/)[0] || name;

/**
 * The bot's conversation with a person (PLAN.md §13.1 D). Until the bot's commands are built
 * (§13.3.5) it only says hello, so a Teams admin can see it's connected.
 */
export const onTeamsMessage: MessageHandler = async (ctx, person) => {
  await ctx.send(`Hi ${first(person.name)}. This is IT Hub: you're connected.`);
};
