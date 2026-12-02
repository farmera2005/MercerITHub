import "server-only";
import { rootCertificates } from "node:tls";
import { ImapFlow, type ImapFlowOptions } from "imapflow";
import { simpleParser, type AddressObject, type ParsedMail } from "mailparser";
import nodemailer from "nodemailer";
import type { DeltaPage, GraphAttachment, GraphMessage, MailClient } from "@/features/integrations/entra/mail";
import { config } from "@/server/config";
import { logger } from "@/server/logger";
import { getSetting } from "@/server/settings";
import { resolveSecret } from "@/server/stored-secrets";

/**
 * The help desk mailbox on a mail server outside Microsoft 365 (decision 42): IMAP to read and
 * file, SMTP to send, with a username and password. It answers the same interface as the Graph
 * client, in Graph's shapes, so intake and sending don't care which one they have.
 *
 * - Message ids are "imap:<UIDVALIDITY>:<UID>" (stored where Graph's ids go).
 * - The delta link is "imap:<UIDVALIDITY>:<last UID>"; if the server renumbers the Inbox (a new
 *   UIDVALIDITY), reading starts again from the intake's start date, and messages already taken in
 *   are recognised by their id or Message-ID.
 * - Sent mail goes through SMTP, then a copy is put in the Sent folder (best effort).
 */

export interface ImapSettings {
  host: string;
  port: number;
  security: "tls" | "starttls" | "none";
  username: string;
  password: string;
  /**
   * The internal root CA pasted for Active Directory (decision 34), trusted for the mail server
   * too (an on-premises server usually has a certificate from it), next to the public roots.
   */
  ca?: string[];
}
export type SmtpSettings = ImapSettings;

export async function loadImapSettings(): Promise<{ imap: ImapSettings; smtp: SmtpSettings }> {
  const [imap, smtp, password, smtpPassword, internalCa] = await Promise.all([
    getSetting("email.imap"),
    getSetting("email.smtp"),
    resolveSecret("email_password"),
    resolveSecret("email_smtp_password"),
    getSetting("ad.caCertificate"),
  ]);
  const pw = password.value ?? "";
  const ca = internalCa ? [...rootCertificates, internalCa] : undefined;
  return {
    imap: { ...imap, password: pw, ca },
    smtp: {
      ...smtp,
      ca,
      // An empty SMTP login means the IMAP one.
      username: smtp.username || imap.username,
      password: smtp.username ? (smtpPassword.value ?? pw) : pw,
    },
  };
}

/** Errors people can act on, instead of protocol messages. */
export function imapErrorMessage(err: unknown, what: "IMAP" | "SMTP"): string {
  const e = err as { authenticationFailed?: boolean; code?: string; responseCode?: number; message?: string };
  if (e.authenticationFailed || e.code === "EAUTH" || e.responseCode === 535)
    return `The ${what} server refused the username or password.`;
  if (e.code === "ENOTFOUND") return `The ${what} server's name can't be found. Check the server address.`;
  if (e.code === "ECONNREFUSED") return `The ${what} server refused the connection. Check the port.`;
  if (e.code === "ETIMEDOUT" || e.code === "ETIMEOUT" || e.code === "CONNECT_TIMEOUT")
    return `The ${what} server didn't answer. Check the address, the port and the firewall.`;
  if (/certificate|self[- ]signed|CERT_/i.test(e.message ?? "") || /CERT/.test(e.code ?? ""))
    return `The ${what} server's certificate isn't trusted.`;
  return `${what}: ${e.message ?? String(err)}`;
}

const idOf = (validity: bigint | string, uid: number) => `imap:${validity}:${uid}`;
const parseId = (id: string) => {
  const m = /^imap:(\d+):(\d+)$/.exec(id);
  if (!m) throw new Error(`Not an IMAP message id: ${id}`);
  return { validity: m[1]!, uid: Number(m[2]) };
};

const recipients = (a: AddressObject | AddressObject[] | undefined) =>
  (Array.isArray(a) ? a : a ? [a] : []).flatMap((o) =>
    o.value.map((v) => ({ emailAddress: { name: v.name || null, address: v.address ?? null } })),
  );

/** A parsed message in Graph's shape. */
export function toGraphMessage(id: string, p: ParsedMail, receivedAt: Date | undefined): GraphMessage {
  const from = recipients(p.from)[0] ?? null;
  return {
    id,
    subject: p.subject ?? "",
    from,
    sender: from,
    toRecipients: recipients(p.to),
    ccRecipients: recipients(p.cc),
    body: p.html ? { contentType: "html", content: p.html } : { contentType: "text", content: p.text ?? "" },
    internetMessageId: p.messageId ?? null,
    internetMessageHeaders: p.headerLines.map((h) => ({
      name: h.key.replace(/(^|-)([a-z])/g, (_m, d: string, c: string) => d + c.toUpperCase()),
      value: h.line.slice(h.line.indexOf(":") + 1).trim(),
    })),
    conversationId: null,
    receivedDateTime: (receivedAt ?? p.date ?? new Date()).toISOString(),
    hasAttachments: p.attachments.length > 0,
  };
}

/** Attachments in Graph's shape; attached emails are item attachments (intake leaves them out, as with Graph). */
export function toGraphAttachments(p: ParsedMail): GraphAttachment[] {
  return p.attachments.map((a, i) => ({
    "@odata.type":
      a.contentType === "message/rfc822" ? "#microsoft.graph.itemAttachment" : "#microsoft.graph.fileAttachment",
    id: String(i),
    name: a.filename ?? null,
    contentType: a.contentType,
    size: a.size,
    isInline: a.contentDisposition === "inline" || !!a.related,
    contentId: a.cid ?? null,
    contentBytes: a.content.toString("base64"),
  }));
}

function imapOptions(s: ImapSettings): ImapFlowOptions {
  return {
    host: s.host,
    port: s.port,
    secure: s.security === "tls",
    doSTARTTLS: s.security === "starttls" ? true : s.security === "none" ? false : undefined,
    auth: { user: s.username, pass: s.password },
    logger: false,
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 60_000,
    disableAutoIdle: true,
    clientInfo: { name: config().APP_NAME },
    ...(s.ca ? { tls: { ca: s.ca, minVersion: "TLSv1.2" as const } } : {}),
  };
}

export function smtpTransport(s: SmtpSettings) {
  return nodemailer.createTransport({
    host: s.host,
    port: s.port,
    secure: s.security === "tls",
    requireTLS: s.security === "starttls",
    ignoreTLS: s.security === "none",
    auth: { user: s.username, pass: s.password },
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 60_000,
    ...(s.ca ? { tls: { ca: s.ca, minVersion: "TLSv1.2" as const } } : {}),
  });
}

/** The IMAP/SMTP mail client, from Admin → Email's settings (or `settings` for the check). */
export async function createImapMailClient(settings?: { imap: ImapSettings; smtp: SmtpSettings }): Promise<MailClient> {
  const s = settings ?? (await loadImapSettings());
  if (!s.imap.host || !s.imap.username || !s.imap.password)
    throw new Error("The mail server isn't set up: enter the IMAP server, username and password in Admin → Email.");
  let conn: ImapFlow | null = null;
  const parsed = new Map<string, ParsedMail>();

  async function client(): Promise<ImapFlow> {
    if (conn?.usable) return conn;
    const c = new ImapFlow(imapOptions(s.imap));
    c.on("error", (err: unknown) => logger.warn({ err: (err as Error).message }, "IMAP connection error"));
    try {
      await c.connect();
    } catch (err) {
      throw new Error(imapErrorMessage(err, "IMAP"), { cause: err });
    }
    conn = c;
    return c;
  }

  /** The Inbox, selected; its UIDVALIDITY. */
  async function inbox() {
    const c = await client();
    const box = c.mailbox && c.mailbox.path === "INBOX" ? c.mailbox : await c.mailboxOpen("INBOX");
    return { c, validity: String(box.uidValidity) };
  }

  async function parse(id: string): Promise<ParsedMail | null> {
    const hit = parsed.get(id);
    if (hit) return hit;
    const { validity, uid } = parseId(id);
    const { c, validity: now } = await inbox();
    if (validity !== now) return null; // renumbered since: it will come round again with a new id
    const msg = await c.fetchOne(String(uid), { source: true, internalDate: true }, { uid: true });
    if (!msg || !msg.source) return null;
    const p = await simpleParser(msg.source);
    // When the server received it (as Graph's receivedDateTime), not the sender's Date header.
    (p as ParsedMail & { receivedAt?: Date }).receivedAt =
      msg.internalDate instanceof Date ? msg.internalDate : undefined;
    parsed.set(id, p);
    return p;
  }

  async function sentFolder(c: ImapFlow): Promise<string | null> {
    const list = await c.list();
    return (
      list.find((f) => f.specialUse === "\\Sent")?.path ??
      list.find((f) => /^(inbox[./])?sent( items| messages)?$/i.test(f.path))?.path ??
      null
    );
  }

  return {
    async inboxDelta(_mailbox, link, since): Promise<DeltaPage> {
      const { c, validity } = await inbox();
      const last = link && link.startsWith(`imap:${validity}:`) ? Number(link.split(":")[2]) : null;
      let uids: number[];
      if (last === null) {
        // First read (or the Inbox was renumbered): what arrived since intake was turned on.
        const day = new Date(since.getTime() - 86_400_000); // SINCE is by date only
        const found = (await c.search({ since: day }, { uid: true })) || [];
        uids = [];
        if (found.length) {
          for await (const m of c.fetch(found.join(","), { internalDate: true }, { uid: true })) {
            const at = m.internalDate instanceof Date ? m.internalDate : null;
            if (!at || at >= since) uids.push(m.uid);
          }
        }
      } else {
        uids = ((await c.search({ uid: `${last + 1}:*` }, { uid: true })) || []).filter((u) => u > last);
      }
      uids.sort((a, b) => a - b);
      const top = uids.length ? uids[uids.length - 1]! : (last ?? Math.max(0, (c.mailbox ? c.mailbox.uidNext : 1) - 1));
      return { ids: uids.map((u) => idOf(validity, u)), deltaLink: idOf(validity, top) };
    },

    async getMessage(_mailbox, id) {
      const p = await parse(id);
      return p ? toGraphMessage(id, p, (p as ParsedMail & { receivedAt?: Date }).receivedAt) : null;
    },

    async listAttachments(_mailbox, id) {
      const p = await parse(id);
      return p ? toGraphAttachments(p) : [];
    },

    async ensureFolder(_mailbox, name) {
      const c = await client();
      const list = await c.list();
      const prefix = c.namespace?.prefix ?? "";
      const path = `${prefix}${name}`;
      const found = list.find((f) => f.path.toLowerCase() === path.toLowerCase() || f.name === name);
      if (found) return found.path;
      await c.mailboxCreate(path);
      return path;
    },

    async moveMessage(_mailbox, id, folderId) {
      const { validity, uid } = parseId(id);
      const { c, validity: now } = await inbox();
      if (validity !== now) return;
      await c.messageMove(String(uid), folderId, { uid: true });
      parsed.delete(id);
    },

    async sendMime(_mailbox, mime) {
      const p = await simpleParser(mime);
      const to = [p.to, p.cc, p.bcc]
        .flatMap((a) => recipients(a))
        .map((r) => r.emailAddress.address)
        .filter((a): a is string => !!a);
      const from = recipients(p.from)[0]?.emailAddress.address ?? s.smtp.username;
      const transport = smtpTransport(s.smtp);
      try {
        await transport.sendMail({ envelope: { from, to }, raw: mime });
      } catch (err) {
        throw new Error(imapErrorMessage(err, "SMTP"), { cause: err });
      } finally {
        transport.close();
      }
      // A copy in Sent, as Outlook would keep (some servers do it themselves; best effort).
      try {
        const c = await client();
        const sent = await sentFolder(c);
        if (sent) await c.append(sent, mime, ["\\Seen"]);
      } catch (err) {
        logger.warn({ err: (err as Error).message }, "couldn't put a copy of sent mail in the Sent folder");
      }
    },

    // No directory on a plain mail server: senders are found in IT Hub's own (the AD sync).
    findUser: async () => null,

    async inboxAccess() {
      try {
        await inbox();
        return "ok";
      } catch (err) {
        if ((err as Error).message.includes("refused the username or password")) return "denied";
        throw err;
      }
    },

    otherMailboxes: async () => [],

    async close() {
      const c = conn;
      conn = null;
      parsed.clear();
      if (c?.usable) await c.logout().catch(() => c.close());
    },
  };
}

/** Whether SMTP accepts the login (the Email step's check). */
export async function verifySmtp(s: SmtpSettings): Promise<void> {
  const transport = smtpTransport(s);
  try {
    await transport.verify();
  } catch (err) {
    throw new Error(imapErrorMessage(err, "SMTP"), { cause: err });
  } finally {
    transport.close();
  }
}
