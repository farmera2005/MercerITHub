import "server-only";
import type { Actor } from "./actor";
import { audit } from "./audit";
import { readSecret } from "./config";
import { decrypt, encrypt } from "./crypto";
import { db, type Tx } from "./db";
import { logger } from "./logger";

/**
 * Secrets an admin may enter in the app (setup wizard, Admin pages) instead of on the server.
 * Each one stands in for the Docker secret of the same name, which wins when it's set
 * (decision 24). Values are encrypted with app_encryption_key and never logged or audited.
 */
export const STORED_SECRET_NAMES = [
  "entra_client_secret",
  "tls_cert",
  "tls_key",
  "ad_bind_password",
  "anthropic_api_key",
  "voyage_api_key",
  // The help desk mailbox (decision 42): the IMAP (and SMTP) password, a separate SMTP password if
  // the server needs one, and the Microsoft refresh token from "Sign in to the mailbox".
  "email_password",
  "email_smtp_password",
  "email_refresh_token",
  // The Cloudflare Tunnel token (decision 44): the connector container runs the tunnel with it.
  "cloudflare_tunnel_token",
  // NinjaOne's API app (decision 45): the client secret of the machine-to-machine app.
  "ninjaone_client_secret",
  // The Teams bot's client secret (PLAN.md §13.1 A), from its registration in the Developer Portal or Azure.
  "teams_bot_client_secret",
] as const;
export type StoredSecretName = (typeof STORED_SECRET_NAMES)[number];

/** "server": a Docker secret file (or variable) from the installer; "app": entered in the app. */
export type SecretSource = "server" | "app" | "none";

export interface ResolvedSecret {
  value?: string;
  source: SecretSource;
}

export async function resolveSecret(name: StoredSecretName): Promise<ResolvedSecret> {
  const fromServer = readSecret(name);
  if (fromServer) return { value: fromServer, source: "server" };
  const row = await db.storedSecret.findUnique({ where: { name } });
  if (!row) return { source: "none" };
  try {
    return { value: decrypt(row.valueEncrypted), source: "app" };
  } catch (err) {
    // Usually app_encryption_key was replaced: the stored value is unreadable, so treat it as unset.
    logger.error({ err, secret: name }, "a stored secret can't be decrypted; enter it again");
    return { source: "none" };
  }
}

/**
 * Stores a secret inside the caller's mutate() transaction, or removes it when `value` is empty.
 * The audit event records that it changed, never the value.
 */
export async function setStoredSecret(tx: Tx, actor: Actor, name: StoredSecretName, value: string): Promise<void> {
  if (value === "") {
    const { count } = await tx.storedSecret.deleteMany({ where: { name } });
    if (count > 0) await audit(tx, { action: "secret.clear", entityType: "secret", entityId: name });
    return;
  }
  await tx.storedSecret.upsert({
    where: { name },
    create: { name, valueEncrypted: encrypt(value), updatedById: actor.userId },
    update: { valueEncrypted: encrypt(value), updatedById: actor.userId },
  });
  await audit(tx, { action: "secret.set", entityType: "secret", entityId: name, summary: `Secret ${name} set` });
}

/**
 * Replaces a stored secret that rotates by itself (the mailbox's Microsoft refresh token, renewed
 * on every token refresh). Not a configuration change, so not audited; the value is never logged.
 */
export async function rotateStoredSecret(name: StoredSecretName, value: string): Promise<void> {
  await db.storedSecret.update({ where: { name }, data: { valueEncrypted: encrypt(value) } });
}
