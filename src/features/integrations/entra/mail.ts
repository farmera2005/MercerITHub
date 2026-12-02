import "server-only";
import { z } from "zod";
import type { EntraSettings } from "@/server/entra";
import { GraphError, GraphUser, graphHttp, USER_SELECT, type GraphHttp } from "./graph";

/**
 * The help desk mailbox through Microsoft Graph (PLAN.md §10.1 proposal A): read new mail with a
 * delta query, file it into the "IT Hub" folder, and send as the mailbox. Exchange limits the app
 * to this one mailbox (RBAC for Applications); `inboxAccess` is how the Email step checks that.
 */

const Recipient = z.object({
  emailAddress: z.object({ name: z.string().nullish(), address: z.string().nullish() }),
});

export const GraphMessage = z.object({
  id: z.string(),
  subject: z.string().nullish(),
  from: Recipient.nullish(),
  sender: Recipient.nullish(),
  toRecipients: z.array(Recipient).nullish(),
  ccRecipients: z.array(Recipient).nullish(),
  body: z.object({ contentType: z.string(), content: z.string() }).nullish(),
  internetMessageId: z.string().nullish(),
  internetMessageHeaders: z.array(z.object({ name: z.string(), value: z.string() })).nullish(),
  conversationId: z.string().nullish(),
  receivedDateTime: z.string().nullish(),
  hasAttachments: z.boolean().nullish(),
});
export type GraphMessage = z.infer<typeof GraphMessage>;

export const GraphAttachment = z.object({
  "@odata.type": z.string(),
  id: z.string(),
  name: z.string().nullish(),
  contentType: z.string().nullish(),
  size: z.number().nullish(),
  isInline: z.boolean().nullish(),
  contentId: z.string().nullish(),
  contentBytes: z.string().nullish(),
});
export type GraphAttachment = z.infer<typeof GraphAttachment>;

export interface DeltaPage {
  /** New or changed messages in the Inbox (ids only; removed ones are left out). */
  ids: string[];
  /** Where to continue: the next page, or (when done) the delta link for the next poll. */
  nextLink?: string;
  deltaLink?: string;
}

export type InboxAccess = "ok" | "denied" | "missing";

export interface GraphMailClient {
  /** The Inbox's changes since `link`; the first call starts from `since` (no backlog, proposal B). */
  inboxDelta(mailbox: string, link: string | null, since: Date): Promise<DeltaPage>;
  getMessage(mailbox: string, id: string): Promise<GraphMessage | null>;
  /** File attachments with their bytes (attached emails and links are left out). */
  listAttachments(mailbox: string, id: string): Promise<GraphAttachment[]>;
  /** The folder's id, created under the mailbox's top level if it isn't there. */
  ensureFolder(mailbox: string, name: string): Promise<string>;
  moveMessage(mailbox: string, id: string, folderId: string): Promise<void>;
  /** Sends a whole MIME message as the mailbox (keeps our Message-ID and threading headers). */
  sendMime(mailbox: string, mime: string): Promise<void>;
  /** A person in the directory by email address, for senders not yet in IT Hub. */
  findUser(address: string): Promise<GraphUser | null>;
  /** Whether the app may read a mailbox's Inbox (the Email step's check). */
  inboxAccess(mailbox: string): Promise<InboxAccess>;
  /** A few other mailboxes in the directory, to check the app can't read them. */
  otherMailboxes(except: string, max?: number): Promise<string[]>;
  /** Ends the connection, for clients that keep one open (IMAP). */
  close?(): Promise<void>;
}

/** Any way of reaching the help desk mailbox (decision 42): Graph or IMAP/SMTP. */
export type MailClient = GraphMailClient;

const box = (mailbox: string) => `/users/${encodeURIComponent(mailbox)}`;

export async function createGraphMailClient(fetchFn: typeof fetch = fetch, settings?: EntraSettings) {
  return graphMailClient(await graphHttp(fetchFn, settings));
}

export function graphMailClient(http: GraphHttp): GraphMailClient {
  return {
    async inboxDelta(mailbox, link, since) {
      const first =
        `${box(mailbox)}/mailFolders('inbox')/messages/delta?$select=id,receivedDateTime` +
        `&$filter=${encodeURIComponent(`receivedDateTime ge ${since.toISOString().replace(/\.\d{3}Z$/, "Z")}`)}`;
      const page = z
        .object({
          value: z.array(z.object({ id: z.string(), "@removed": z.unknown().optional() })),
          "@odata.nextLink": z.string().optional(),
          "@odata.deltaLink": z.string().optional(),
        })
        .parse(await http.get(link ?? first, { Prefer: "odata.maxpagesize=50" }));
      return {
        ids: page.value.filter((m) => !m["@removed"]).map((m) => m.id),
        nextLink: page["@odata.nextLink"],
        deltaLink: page["@odata.deltaLink"],
      };
    },

    async getMessage(mailbox, id) {
      const select = [
        "id",
        "subject",
        "from",
        "sender",
        "toRecipients",
        "ccRecipients",
        "body",
        "internetMessageId",
        "internetMessageHeaders",
        "conversationId",
        "receivedDateTime",
        "hasAttachments",
      ].join(",");
      const m = await http.get(`${box(mailbox)}/messages/${encodeURIComponent(id)}?$select=${select}`, {
        Prefer: 'outlook.body-content-type="html"',
      });
      return m ? GraphMessage.parse(m) : null;
    },

    async listAttachments(mailbox, id) {
      const page = z
        .object({ value: z.array(GraphAttachment) })
        .parse(await http.get(`${box(mailbox)}/messages/${encodeURIComponent(id)}/attachments`));
      return page.value.filter((a) => a["@odata.type"] === "#microsoft.graph.fileAttachment" && a.contentBytes);
    },

    async ensureFolder(mailbox, name) {
      const filter = encodeURIComponent(`displayName eq '${name.replace(/'/g, "''")}'`);
      const found = z
        .object({ value: z.array(z.object({ id: z.string() })) })
        .parse(await http.get(`${box(mailbox)}/mailFolders?$filter=${filter}&$select=id,displayName`));
      if (found.value[0]) return found.value[0].id;
      const res = await http.request("POST", `${box(mailbox)}/mailFolders`, {
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ displayName: name }),
      });
      return z.object({ id: z.string() }).parse(await res.json()).id;
    },

    async moveMessage(mailbox, id, folderId) {
      await http.request("POST", `${box(mailbox)}/messages/${encodeURIComponent(id)}/move`, {
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ destinationId: folderId }),
      });
    },

    async sendMime(mailbox, mime) {
      await http.request("POST", `${box(mailbox)}/sendMail`, {
        headers: { "content-type": "text/plain" },
        body: Buffer.from(mime, "utf8").toString("base64"),
      });
    },

    async findUser(address) {
      const u = await http.get(`/users/${encodeURIComponent(address)}?$select=${USER_SELECT}`);
      return u ? GraphUser.parse(u) : null;
    },

    async inboxAccess(mailbox) {
      try {
        const res = await http.request("GET", `${box(mailbox)}/mailFolders('inbox')?$select=id`, {
          okStatuses: [401, 403, 404],
        });
        if (res.status === 404) return "missing";
        return res.ok ? "ok" : "denied";
      } catch (err) {
        // Exchange answers a mailbox outside the app's scope with an error, not always 403.
        if (err instanceof GraphError && err.status >= 400 && err.status < 500) return "denied";
        throw err;
      }
    },

    async otherMailboxes(except, max = 3) {
      const page = z
        .object({ value: z.array(z.object({ mail: z.string().nullish() })) })
        .parse(await http.get(`/users?$select=mail&$filter=${encodeURIComponent("accountEnabled eq true")}&$top=25`));
      return page.value
        .map((u) => u.mail)
        .filter((m): m is string => !!m && m.toLowerCase() !== except.toLowerCase())
        .slice(0, max);
    },
  };
}
