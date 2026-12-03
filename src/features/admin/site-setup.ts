import "server-only";
import { createPrivateKey, X509Certificate } from "node:crypto";
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { isIP } from "node:net";
import { join } from "node:path";
import { connect } from "node:tls";
import type { Actor } from "@/server/actor";
import { config } from "@/server/config";
import { BadRequestError } from "@/server/errors";
import { logger } from "@/server/logger";
import { afterCommit, mutate, unchanged } from "@/server/mutate";
import { clearSettingsCache, writeSetting } from "@/server/settings";
import { invalidateSiteSettings, loadSiteSettings, siteUrl, type TlsMode } from "@/server/site";
import { resolveSecret, setStoredSecret } from "@/server/stored-secrets";
import { renderCaddyfile, ROOT_CA_PATH } from "./caddyfile";
import { SaveSiteInput } from "./schemas";
import { getSetupState } from "./setup";

/** What the Address and HTTPS form shows. Secrets never leave the server. */
export interface SiteSetupView {
  host: string;
  tls: TlsMode;
  url?: string;
  /** APP_URL in .env decides (development, the trial, tests): read-only here. */
  onServer: boolean;
  hasCertificate: boolean;
  /** Caddy runs with the app's config (production); false in development and tests. */
  caddyManaged: boolean;
  rootCaPath: string;
}

export async function getSiteSetup(): Promise<SiteSetupView> {
  invalidateSiteSettings();
  const [s, cert] = await Promise.all([loadSiteSettings(), resolveSecret("tls_cert")]);
  return {
    host: s.host,
    tls: s.tls,
    url: s.url,
    onServer: s.source === "server",
    hasCertificate: !!cert.value,
    caddyManaged: !!config().CADDY_CONFIG_DIR,
    rootCaPath: ROOT_CA_PATH,
  };
}

/** A pasted certificate must parse, match its key and cover the host name. */
function checkCertificate(certPem: string, keyPem: string, host: string): void {
  let cert: X509Certificate;
  try {
    cert = new X509Certificate(certPem);
  } catch {
    throw new BadRequestError("That isn't a PEM certificate.");
  }
  let key;
  try {
    key = createPrivateKey(keyPem);
  } catch {
    throw new BadRequestError("That isn't a PEM private key (or it has a passphrase).");
  }
  if (!cert.checkPrivateKey(key)) {
    throw new BadRequestError("This key doesn't belong to the certificate.");
  }
  const covers = isIP(host) ? cert.checkIP(host) : cert.checkHost(host);
  if (!covers) {
    throw new BadRequestError(`The certificate isn't for ${host} (it's for ${cert.subject}).`);
  }
  if (new Date(cert.validTo) < new Date()) {
    throw new BadRequestError("The certificate has expired.");
  }
}

/**
 * Saves the address and HTTPS choice, then rewrites Caddy's config. A certificate and its private
 * key are stored encrypted (decision 24); empty fields keep the stored ones.
 */
export async function saveSiteSettings(actor: Actor, raw: SaveSiteInput): Promise<SiteSetupView> {
  const input = SaveSiteInput.parse(raw);
  if (config().APP_URL) throw new BadRequestError("APP_URL in .env decides the address on this server.");
  const [cert, key] = await Promise.all([resolveSecret("tls_cert"), resolveSecret("tls_key")]);
  if (input.tls !== "none" && !input.host) {
    throw new BadRequestError("HTTPS needs the address people will use.");
  }
  if (input.tls === "custom") {
    const certPem = input.certificate || cert.value;
    const keyPem = input.privateKey || key.value;
    if (!certPem || !keyPem) {
      throw new BadRequestError("Paste the certificate and its private key.");
    }
    checkCertificate(certPem, keyPem, input.host);
  }
  await mutate(actor, async (tx) => {
    let changed = false;
    changed = (await writeSetting(tx, actor, "site.host", input.host)) || changed;
    changed = (await writeSetting(tx, actor, "site.tls", input.tls)) || changed;
    if (input.certificate) {
      await setStoredSecret(tx, actor, "tls_cert", input.certificate);
      changed = true;
    }
    if (input.privateKey) {
      await setStoredSecret(tx, actor, "tls_key", input.privateKey);
      changed = true;
    }
    if (!changed) unchanged();
    afterCommit(() => {
      clearSettingsCache();
      invalidateSiteSettings();
    });
  });
  await writeCaddyConfig();
  return getSiteSetup();
}

export async function writeAtomically(path: string, content: string): Promise<void> {
  const tmp = `${path}.tmp`;
  await writeFile(tmp, content, { mode: 0o600 });
  await rename(tmp, path);
}

/**
 * Writes Caddy's config (and the certificate files it refers to) from the settings.
 * Caddy watches the folder and reloads; if the new config is invalid it keeps the old one and
 * logs why. No-op where the app doesn't run behind our Caddy (development, tests).
 */
export async function writeCaddyConfig(): Promise<{ written: boolean }> {
  const dir = config().CADDY_CONFIG_DIR;
  if (!dir) return { written: false };
  invalidateSiteSettings();
  const [s, setup, cert, key] = await Promise.all([
    loadSiteSettings(),
    getSetupState(),
    resolveSecret("tls_cert"),
    resolveSecret("tls_key"),
  ]);
  // APP_URL in .env: the address is managed outside the app (the trial's Caddy has its own config).
  if (s.source === "server") return { written: false };
  await mkdir(dir, { recursive: true });
  if (s.tls === "custom" && cert.value && key.value) {
    await writeAtomically(join(dir, "cert.pem"), `${cert.value.trim()}\n`);
    await writeAtomically(join(dir, "key.pem"), `${key.value.trim()}\n`);
  }
  const caddyfile = renderCaddyfile({
    host: s.host,
    tls: s.tls,
    redirectHttp: !!setup.completedAt,
    tunnelHost: s.internetUrl ? new URL(s.internetUrl).host : undefined,
  });
  const path = join(dir, "Caddyfile");
  const current = await readFile(path, "utf8").catch(() => "");
  if (current === caddyfile) return { written: false };
  await writeAtomically(path, caddyfile);
  await chmod(path, 0o644).catch(() => undefined);
  logger.info({ host: s.host, tls: s.tls, tunnel: !!s.internetUrl }, "Caddy config written");
  return { written: true };
}

export interface HttpsCheck {
  ok: boolean;
  detail: string;
}

/**
 * Connects to Caddy as a browser would for the address (TLS with its name), and says what
 * certificate it got.
 */
export async function checkHttps(): Promise<HttpsCheck> {
  const s = await loadSiteSettings();
  if (s.tls === "none" || !s.host) return { ok: false, detail: "HTTPS isn't turned on." };
  const c = config();
  return new Promise((resolve) => {
    const socket = connect({
      host: c.CADDY_HOST,
      port: 443,
      servername: /^\d/.test(s.host) ? undefined : s.host,
      rejectUnauthorized: false,
      timeout: 8_000,
    });
    const done = (r: HttpsCheck) => {
      socket.destroy();
      resolve(r);
    };
    socket.once("secureConnect", () => {
      const cert = socket.getPeerCertificate();
      if (!cert || !cert.subject) return done({ ok: false, detail: "Caddy answered without a certificate." });
      const issuer = cert.issuer?.O ?? cert.issuer?.CN ?? "unknown issuer";
      const until = new Date(cert.valid_to).toLocaleDateString("en-US", { dateStyle: "medium" });
      const trusted = socket.authorized;
      done({
        ok: true,
        detail:
          s.tls === "internal"
            ? `Caddy's own certificate for ${s.host} (short-lived, renewed automatically). PCs trust it once its root certificate is installed.`
            : `Certificate for ${s.host} from ${issuer}, valid until ${until}${trusted ? "" : " (not trusted by this server: check it in a browser)"}.`,
      });
    });
    socket.once("timeout", () => done({ ok: false, detail: "Caddy didn't answer on port 443." }));
    socket.once("error", (err: NodeJS.ErrnoException) =>
      done({
        ok: false,
        detail: `HTTPS didn't work: ${err.code ?? err.message}. Caddy's log says why: docker compose logs caddy.`,
      }),
    );
  });
}

/** At startup: Caddy's config matches the settings (e.g. after a restore). */
export async function ensureCaddyConfig(): Promise<void> {
  try {
    await writeCaddyConfig();
  } catch (err) {
    logger.error({ err }, "couldn't write Caddy's config");
  }
}

/** The address the setup should continue on, once HTTPS works. */
export async function siteAddress(): Promise<string | undefined> {
  const s = await loadSiteSettings();
  return s.host ? siteUrl(s.host, s.tls) : undefined;
}
