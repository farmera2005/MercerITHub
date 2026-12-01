import "server-only";
import { isIPv6 } from "node:net";
import QRCode from "qrcode";
import { z } from "zod";
import { systemActor } from "@/server/actor";
import { audit } from "@/server/audit";
import { db } from "@/server/db";
import { ForbiddenError } from "@/server/errors";
import { mutate } from "@/server/mutate";
import { writeSetting } from "@/server/settings";
import { provisionBreakGlass } from "./breakglass";

/**
 * First visit to a new install (decision 25): whoever opens it first creates the emergency
 * (break-glass) admin account in the browser. Only possible until someone with admin rights has
 * signed in; the demo and e2e seeds mark their installs as taken ("install.owner": seeded).
 */
const OWNER_KEY = "install.owner";

export async function installClaimable(): Promise<boolean> {
  const marker = await db.systemState.findUnique({ where: { key: OWNER_KEY } });
  if ((marker?.value as { seeded?: boolean } | null)?.seeded) return false;
  const adminsWhoSignedIn = await db.user.count({
    where: { lastLoginAt: { not: null }, OR: [{ kind: "BREAK_GLASS" }, { roles: { has: "ADMIN" } }] },
  });
  return adminsWhoSignedIn === 0;
}

export const ClaimInput = z
  .object({
    username: z
      .string()
      .trim()
      .toLowerCase()
      .regex(/^[a-z0-9._-]{3,64}$/, "Username: 3 to 64 characters (letters, digits, . _ -)."),
    password: z.string().min(14, "Use at least 14 characters for the password.").max(200),
    confirm: z.string(),
  })
  .refine((d) => d.password === d.confirm, { path: ["confirm"], message: "The two passwords don't match." });
export type ClaimInput = z.input<typeof ClaimInput>;

export interface ClaimResult {
  username: string;
  totpSecret: string;
  totpUri: string;
  qrSvg: string;
  backupCodes: string[];
  /** The address the break-glass account may sign in from, to start with. */
  allowedFrom: string;
}

function cidrFor(ip: string): string {
  const normalised = ip.startsWith("::ffff:") ? ip.slice(7) : ip;
  return isIPv6(normalised) ? `${normalised}/128` : `${normalised}/32`;
}

/**
 * Creates the first admin account: the visitor's password plus an authenticator app (TOTP).
 * Break-glass sign-in is then allowed from the visitor's own address (changeable in the wizard).
 * A previous visitor's account that was never used is turned off.
 */
export async function claimInstall(raw: ClaimInput, ip: string | undefined): Promise<ClaimResult> {
  const input = ClaimInput.parse(raw);
  if (!(await installClaimable())) throw new ForbiddenError("This IT Hub is already set up. Sign in instead.");
  if (!ip) throw new ForbiddenError("Couldn't tell which address you're on. Open IT Hub through its usual address.");

  const previous = await db.systemState.findUnique({ where: { key: OWNER_KEY } });
  const previousId = (previous?.value as { userId?: string } | null)?.userId;
  const creds = await provisionBreakGlass(input.username, { password: input.password });
  const actor = systemActor();
  const allowedFrom = cidrFor(ip);
  await mutate(actor, async (tx) => {
    if (previousId && previousId !== creds.userId) {
      await tx.user.updateMany({ where: { id: previousId, lastLoginAt: null }, data: { isActive: false } });
    }
    const value = { userId: creds.userId, at: new Date().toISOString(), from: ip };
    await tx.systemState.upsert({ where: { key: OWNER_KEY }, create: { key: OWNER_KEY, value }, update: { value } });
    await writeSetting(tx, actor, "breakglass.allowedCidrs", [allowedFrom]);
    await audit(tx, {
      action: "setup.claim",
      entityType: "user",
      entityId: creds.userId,
      summary: `First admin account "${creds.username}" created from ${ip}`,
    });
  });
  return {
    username: creds.username,
    totpSecret: creds.totpSecret,
    totpUri: creds.totpURI,
    qrSvg: await QRCode.toString(creds.totpURI, { type: "svg", margin: 1, width: 192, errorCorrectionLevel: "M" }),
    backupCodes: creds.backupCodes,
    allowedFrom,
  };
}
