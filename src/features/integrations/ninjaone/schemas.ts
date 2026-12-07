import { z } from "zod";

/**
 * Admin → NinjaOne (decision 45). Shared by the forms and the server actions.
 * The address may be pasted with a path (a page of NinjaOne's web app); only the origin is kept.
 */
export const SaveNinjaOneConnectionInput = z.object({
  url: z
    .string()
    .trim()
    .toLowerCase()
    .transform((v) => (/^https?:\/\//.test(v) ? v : v ? `https://${v}` : v))
    .transform((v) => v.replace(/^(https?:\/\/[^/?#]+).*$/, "$1"))
    .pipe(
      z
        .string()
        .regex(
          /^(?:https:\/\/(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}|http:\/\/(?:localhost|127\.0\.0\.1))(?::\d{1,5})?$/,
          "Enter the address you sign in to NinjaOne at, like https://app.ninjarmm.com.",
        ),
    ),
  clientId: z.string().trim().min(8, "Copy the client ID from the API app in NinjaOne.").max(200),
  /** Empty keeps the stored secret. */
  clientSecret: z.string().trim().max(500).default(""),
});
export type SaveNinjaOneConnectionInput = z.input<typeof SaveNinjaOneConnectionInput>;

export const SaveNinjaOneScopeInput = z.object({
  boardId: z.coerce.number().int().positive("Pick the board whose tickets come over."),
  /** "" brings everything; otherwise tickets created on or after that day. */
  since: z.union([z.literal(""), z.iso.date("Enter a date, or leave it empty for everything.")]).default(""),
});
export type SaveNinjaOneScopeInput = z.input<typeof SaveNinjaOneScopeInput>;

export const SetNinjaOnePullInput = z.object({
  enabled: z.boolean(),
  minutes: z.coerce.number().int().min(5, "At least every 5 minutes.").max(60, "At most every 60 minutes."),
});
export type SetNinjaOnePullInput = z.input<typeof SetNinjaOnePullInput>;
