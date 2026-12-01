import { spawn, type ChildProcess } from "node:child_process";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildMime } from "@/features/tickets/email/parse";
import type { EntraSettings } from "@/server/entra";
import { graphHttp } from "./graph";
import { graphMailClient, type GraphMailClient } from "./mail";

/** The mail client against the Graph stand-in (docker/dev/graph), as the e2e tests and dev use it. */
const PORT = 4590;
const BASE = `http://localhost:${PORT}`;
const MAILBOX = "helpdesk@ithub.test";
const settings: EntraSettings = {
  tenantId: "11111111-2222-4333-8444-555555555555",
  clientId: "ithub-dev",
  clientSecret: "ithub-dev-secret",
  source: { tenantId: "server", clientId: "server", clientSecret: "server" },
};
// The client talks to Microsoft's URLs; send them to the stand-in.
const toStandIn: typeof fetch = (input, init) =>
  fetch(
    String(input).replace("https://graph.microsoft.com", BASE).replace("https://login.microsoftonline.com", BASE),
    init,
  );

let proc: ChildProcess;
let client: GraphMailClient;

beforeAll(async () => {
  proc = spawn(process.execPath, ["docker/dev/graph/server.mjs"], {
    env: { ...process.env, GRAPH_PORT: String(PORT), GRAPH_MAILBOXES: MAILBOX },
    stdio: "ignore",
  });
  for (let i = 0; i < 50; i++) {
    if (
      await fetch(`${BASE}/healthz`).then(
        (r) => r.ok,
        () => false,
      )
    )
      break;
    await new Promise((r) => setTimeout(r, 100));
  }
  client = graphMailClient(await graphHttp(toStandIn, settings));
});
afterAll(() => proc?.kill());
beforeEach(() => fetch(`${BASE}/_test/reset`, { method: "POST" }));

const deliver = (body: Record<string, unknown>) =>
  fetch(`${BASE}/_test/deliver`, { method: "POST", body: JSON.stringify(body) }).then((r) => r.json());

describe("the Graph mail client", () => {
  it("reads new mail with a delta query, with its headers and attachments, then files it", async () => {
    const since = new Date(Date.now() - 1000);
    const sent = await deliver({
      from: { name: "Riley Requester", address: "requester@ithub.test" },
      subject: "Printer jammed",
      html: "<p>Floor 2</p>",
      attachments: [{ name: "jam.png", contentType: "image/png", contentBytes: "iVBORw0KGgo=", isInline: false }],
    });
    const page = await client.inboxDelta(MAILBOX, null, since);
    expect(page.ids).toEqual([sent.id]);
    expect(page.deltaLink).toBeTruthy();

    const m = await client.getMessage(MAILBOX, sent.id);
    expect(m).toMatchObject({
      subject: "Printer jammed",
      from: { emailAddress: { address: "requester@ithub.test" } },
      body: { contentType: "html", content: "<p>Floor 2</p>" },
      internetMessageId: sent.internetMessageId,
    });
    expect(m!.internetMessageHeaders).toContainEqual({ name: "Message-ID", value: sent.internetMessageId });
    const files = await client.listAttachments(MAILBOX, sent.id);
    expect(files).toMatchObject([{ name: "jam.png", contentType: "image/png", contentBytes: "iVBORw0KGgo=" }]);

    const folder = await client.ensureFolder(MAILBOX, "IT Hub");
    expect(await client.ensureFolder(MAILBOX, "IT Hub")).toBe(folder);
    await client.moveMessage(MAILBOX, sent.id, folder);
    // The next poll sees only what arrived since.
    expect((await client.inboxDelta(MAILBOX, page.deltaLink!, since)).ids).toEqual([]);
    const later = await deliver({ from: { address: "agent@ithub.test" }, subject: "Second", text: "x" });
    expect((await client.inboxDelta(MAILBOX, page.deltaLink!, since)).ids).toEqual([later.id]);
  });

  it("doesn't read mail from before intake was turned on", async () => {
    await deliver({ from: { address: "requester@ithub.test" }, subject: "Old", text: "x" });
    expect((await client.inboxDelta(MAILBOX, null, new Date(Date.now() + 60_000))).ids).toEqual([]);
  });

  it("sends MIME as the mailbox, keeping our Message-ID", async () => {
    await client.sendMime(
      MAILBOX,
      buildMime({
        from: { name: "IT Help Desk", address: MAILBOX },
        to: [{ address: "requester@ithub.test" }],
        subject: "[INC-000001] Printer jammed",
        html: "<p>On it.</p>",
        text: "On it.",
        messageId: "<abc@ithub.test>",
      }),
    );
    const sent = await fetch(`${BASE}/_test/sent`).then((r) => r.json());
    expect(sent).toMatchObject([
      {
        subject: "[INC-000001] Printer jammed",
        messageId: "<abc@ithub.test>",
        to: ["requester@ithub.test"],
        html: "<p>On it.</p>",
      },
    ]);
  });

  it("finds people in the directory, and is refused other mailboxes", async () => {
    expect(await client.findUser("nina@ithub.test")).toMatchObject({ displayName: "Nina Newhire" });
    expect(await client.findUser("nobody@ithub.test")).toBeNull();
    expect(await client.inboxAccess(MAILBOX)).toBe("ok");
    const others = await client.otherMailboxes(MAILBOX);
    expect(others.length).toBeGreaterThan(0);
    expect(others).not.toContain(MAILBOX);
    expect(await client.inboxAccess(others[0]!)).toBe("denied");
    expect(await client.inboxAccess("ghost@ithub.test")).toBe("missing");
  });
});
