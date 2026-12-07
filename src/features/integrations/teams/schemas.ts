import { z } from "zod";

const guid = z
  .string()
  .trim()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, "The app ID is a GUID, like 1a2b3c4d-…")
  .transform((s) => s.toLowerCase());

/** Admin → Teams: the bot's app ID and client secret (blank keeps the saved one). */
export const SaveTeamsBotInput = z.object({
  botAppId: guid,
  secret: z.string().trim().max(500).optional().default(""),
});
export type SaveTeamsBotInput = z.input<typeof SaveTeamsBotInput>;

export const SetTeamsEnabledInput = z.object({ enabled: z.boolean() });

/** The IT and announcements channels: a saved channel's key, or "" for none (proposal F). */
export const SaveTeamsChannelsInput = z.object({
  itChannel: z.string().trim().max(500),
  announcementsChannel: z.string().trim().max(500),
});
export type SaveTeamsChannelsInput = z.input<typeof SaveTeamsChannelsInput>;
