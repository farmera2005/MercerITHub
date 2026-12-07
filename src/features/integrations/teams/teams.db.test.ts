import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ensureSystemUsers, resetDb } from "../../../../tests/db";
import { testActor } from "../../../../tests/actors";
import { SYSTEM_USERS } from "@/server/actor";
import { resetConfigForTests } from "@/server/config";
import { db } from "@/server/db";
import { invalidateEntraSettings } from "@/server/entra";
import { BadRequestError, ConflictError, ForbiddenError } from "@/server/errors";
import { clearSettingsCache, getSettingFresh, setSetting } from "@/server/settings";
import { invalidateSiteSettings } from "@/server/site";
import { resolveSecret } from "@/server/stored-secrets";
import {
  listChannels,
  removePersonalRef,
  removeTeam,
  saveTeamChannels,
  savePersonalRef,
  type PersonalRef,
} from "./conversations";
import { noteTeamsUse, resolveTeamsPerson, type TeamsMember } from "./people";
import { LAST_SEND_ERROR_KEY, LAST_SEND_KEY } from "./send";
import {
  buildTeamsPackage,
  getTeamsAdminView,
  queueTeamsTestMessage,
  saveTeamsBot,
  saveTeamsChannels,
  setTeamsEnabled,
  teamsHealth,
} from "./service";

const enqueued: Array<{ queue: string; job: string; data: unknown }> = [];
vi.mock("@/server/queue", async (orig) => ({
  ...(await orig<typeof import("@/server/queue")>()),
  enqueue: async (queue: string, job: string, data: unknown) => {
    enqueued.push({ queue, job, data });
    return "job-id";
  },
}));

const TENANT = "11111111-2222-4333-8444-555555555555";
const BOT = "b0b0b0b0-0000-4000-8000-000000000001";
const OID = "a0000000-0000-4000-8000-000000000002";
const admin = testActor(["ADMIN"]);
const saved = { ...process.env };

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** Entra's token endpoint: the right secret is "good". */
function entra(calls: string[] = []) {
  return (async (url: RequestInfo | URL, init?: RequestInit) => {
    calls.push(String(url));
    const form = new URLSearchParams(String(init?.body));
    if (form.get("client_secret") !== "good")
      return json(401, {
        error: "invalid_client",
        error_description: "AADSTS7000215: Invalid client secret provided.",
      });
    return json(200, { access_token: "t", expires_in: 3600 });
  }) as typeof fetch;
}

function refresh() {
  resetConfigForTests();
  clearSettingsCache();
  invalidateEntraSettings();
  invalidateSiteSettings();
}

beforeEach(async () => {
  await resetDb();
  await ensureSystemUsers();
  enqueued.length = 0;
  process.env.ENTRA_TENANT_ID = TENANT;
  process.env.ENTRA_CLIENT_ID = "c1c1c1c1-0000-4000-8000-000000000002";
  process.env.TEAMS_CLOUD_URL = "http://teams.test";
  process.env.APP_ENCRYPTION_KEY = "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=";
  process.env.APP_ENCRYPTION_KEY_FILE = "/nonexistent";
  process.env.TEAMS_BOT_CLIENT_SECRET_FILE = "/nonexistent";
  delete process.env.TEAMS_BOT_CLIENT_SECRET;
  refresh();
});

afterEach(() => {
  for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
  Object.assign(process.env, saved);
  refresh();
});

const auditActions = async () =>
  (await db.auditEvent.findMany({ orderBy: { occurredAt: "asc" }, select: { action: true } })).map((a) => a.action);

describe("resolveTeamsPerson", () => {
  const sender = { tenantId: TENANT, aadObjectId: OID, name: "Riley Requester" };
  const member = (m: TeamsMember) => async () => m;
  const none = async () => null;

  it("refuses other tenants", async () => {
    expect(
      await resolveTeamsPerson({ ...sender, tenantId: "99999999-8888-4777-8666-555555555555" }, TENANT, none),
    ).toEqual({
      ok: false,
      reason: "other-tenant",
    });
    expect(await resolveTeamsPerson(sender, undefined, none)).toEqual({ ok: false, reason: "other-tenant" });
  });

  it("knows people by their Entra object ID, and refuses disabled accounts", async () => {
    const u = await db.user.create({
      data: { kind: "ENTRA", email: "riley@example.com", name: "Riley R", entraObjectId: OID },
    });
    const lookup = vi.fn(none);
    expect(await resolveTeamsPerson({ ...sender, aadObjectId: OID.toUpperCase() }, TENANT, lookup)).toEqual({
      ok: true,
      userId: u.id,
      name: "Riley R",
      created: false,
    });
    expect(lookup).not.toHaveBeenCalled();
    await db.user.update({ where: { id: u.id }, data: { isActive: false } });
    expect(await resolveTeamsPerson(sender, TENANT, lookup)).toEqual({ ok: false, reason: "inactive" });
  });

  it("links an existing account by email, case-insensitively", async () => {
    const u = await db.user.create({ data: { kind: "ENTRA", email: "Riley@Example.com", name: "Riley R" } });
    const p = await resolveTeamsPerson(sender, TENANT, member({ email: "riley@example.com", userRole: "user" }));
    expect(p).toEqual({ ok: true, userId: u.id, name: "Riley R", created: false });
    expect((await db.user.findUniqueOrThrow({ where: { id: u.id } })).entraObjectId).toBe(OID);
    expect(await auditActions()).toEqual(["user.update"]);
  });

  it("matches the UPN when Teams gives no email", async () => {
    const u = await db.user.create({ data: { kind: "ENTRA", email: "riley@example.com", name: "Riley R" } });
    const p = await resolveTeamsPerson(sender, TENANT, member({ userPrincipalName: "RILEY@example.com" }));
    expect(p).toMatchObject({ ok: true, userId: u.id });
  });

  it("adds someone new as a requester", async () => {
    const p = await resolveTeamsPerson(
      sender,
      TENANT,
      member({ name: "Riley Requester", email: "riley@example.com", userRole: "user" }),
    );
    expect(p).toMatchObject({ ok: true, name: "Riley Requester", created: true });
    const u = await db.user.findUniqueOrThrow({ where: { id: p.ok ? p.userId : "" } });
    expect(u).toMatchObject({ kind: "ENTRA", email: "riley@example.com", entraObjectId: OID, isActive: true });
    expect(await auditActions()).toEqual(["user.create"]);
    // The next message finds them by object ID.
    expect(await resolveTeamsPerson(sender, TENANT, none)).toMatchObject({ ok: true, created: false });
  });

  it("refuses guests, anonymous people and those it can't identify", async () => {
    expect(await resolveTeamsPerson(sender, TENANT, member({ email: "g@partner.test", userRole: "guest" }))).toEqual({
      ok: false,
      reason: "guest",
    });
    expect(await resolveTeamsPerson(sender, TENANT, member({ userRole: "anonymous" }))).toEqual({
      ok: false,
      reason: "guest",
    });
    expect(
      await resolveTeamsPerson(
        sender,
        TENANT,
        member({ userPrincipalName: "g_partner.test#EXT#@tenant.onmicrosoft.com", userRole: "user" }),
      ),
    ).toEqual({ ok: false, reason: "guest" });
    expect(await resolveTeamsPerson(sender, TENANT, none)).toEqual({ ok: false, reason: "unknown" });
    expect(
      await resolveTeamsPerson(sender, TENANT, async () => {
        throw new Error("member lookup failed");
      }),
    ).toEqual({ ok: false, reason: "unknown" });
    expect(
      await resolveTeamsPerson({ ...sender, aadObjectId: undefined }, TENANT, member({ email: "x@example.com" })),
    ).toEqual({
      ok: false,
      reason: "unknown",
    });
    expect(await db.user.count({ where: { kind: "ENTRA" } })).toBe(0);
  });

  it("refuses a disabled account found by email", async () => {
    await db.user.create({ data: { kind: "ENTRA", email: "riley@example.com", name: "Riley R", isActive: false } });
    expect(await resolveTeamsPerson(sender, TENANT, member({ email: "riley@example.com" }))).toEqual({
      ok: false,
      reason: "inactive",
    });
    expect(await auditActions()).toEqual([]);
  });

  it("notes the first use of Teams once", async () => {
    const u = await db.user.create({ data: { kind: "ENTRA", email: "riley@example.com", name: "Riley R" } });
    await noteTeamsUse(u.id);
    const first = (await db.user.findUniqueOrThrow({ where: { id: u.id } })).teamsUsedAt;
    expect(first).toBeInstanceOf(Date);
    await noteTeamsUse(u.id);
    expect((await db.user.findUniqueOrThrow({ where: { id: u.id } })).teamsUsedAt).toEqual(first);
    expect(await auditActions()).toEqual(["user.update"]);
  });
});

describe("conversation references", () => {
  const ref = (over: Partial<PersonalRef> = {}): PersonalRef => ({
    serviceUrl: "http://teams.test/teams/",
    conversationId: "a:chat-1",
    tenantId: TENANT,
    teamsUserId: "29:1",
    ...over,
  });

  it("keeps one chat per person, refreshed when Teams moves it", async () => {
    const u = await db.user.create({ data: { kind: "ENTRA", email: "riley@example.com", name: "Riley R" } });
    expect(await savePersonalRef(u.id, ref())).toBe("added");
    expect(await savePersonalRef(u.id, ref())).toBe("same");
    expect(await savePersonalRef(u.id, ref({ serviceUrl: "http://teams.test/emea/" }))).toBe("updated");
    const rows = await db.teamsConversationRef.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.reference).toMatchObject({ serviceUrl: "http://teams.test/emea/" });
    await removePersonalRef(u.id);
    await removePersonalRef(u.id);
    expect(await db.teamsConversationRef.count()).toBe(0);
    expect(await auditActions()).toEqual([
      "teams.conversation.add",
      "teams.conversation.update",
      "teams.conversation.remove",
    ]);
  });

  it("keeps each team's channels in step with Teams", async () => {
    const itDept = {
      teamId: "19:it",
      teamName: "IT Department",
      serviceUrl: "http://teams.test/teams/",
      tenantId: TENANT,
    };
    const all = {
      teamId: "19:all",
      teamName: "Mercer Landmark",
      serviceUrl: "http://teams.test/teams/",
      tenantId: TENANT,
    };
    expect(await saveTeamChannels(itDept, [{ id: "19:it" }, { id: "19:alerts", name: "IT alerts" }])).toEqual({
      added: 2,
      updated: 0,
      removed: 0,
    });
    await saveTeamChannels(all, [
      { id: "19:all", name: null },
      { id: "19:ann", name: "Announcements" },
    ]);
    expect(await listChannels()).toEqual([
      { key: "19:it", team: "IT Department", channel: "General" },
      { key: "19:alerts", team: "IT Department", channel: "IT alerts" },
      { key: "19:all", team: "Mercer Landmark", channel: "General" },
      { key: "19:ann", team: "Mercer Landmark", channel: "Announcements" },
    ]);
    // Unchanged: nothing written.
    expect(await saveTeamChannels(itDept, [{ id: "19:it" }, { id: "19:alerts", name: "IT alerts" }])).toEqual({
      added: 0,
      updated: 0,
      removed: 0,
    });
    // Renamed one, deleted the other, added a third.
    expect(await saveTeamChannels(itDept, [{ id: "19:it" }, { id: "19:ops", name: "Ops" }])).toEqual({
      added: 1,
      updated: 0,
      removed: 1,
    });
    expect(await saveTeamChannels(itDept, [{ id: "19:it" }, { id: "19:ops", name: "Operations" }])).toMatchObject({
      updated: 1,
    });
    expect((await listChannels()).filter((c) => c.team === "IT Department").map((c) => c.channel)).toEqual([
      "General",
      "Operations",
    ]);
    await removeTeam("19:it");
    expect((await listChannels()).map((c) => c.team)).toEqual(["Mercer Landmark", "Mercer Landmark"]);
    expect(await auditActions()).toEqual([
      "teams.team.add",
      "teams.team.add",
      "teams.team.update",
      "teams.team.update",
      "teams.team.remove",
    ]);
  });
});

describe("Admin → Teams", () => {
  async function connect() {
    await saveTeamsBot(admin, { botAppId: BOT, secret: "good" }, { fetchFn: entra() });
    refresh();
  }

  it("is for Admins", async () => {
    const agent = testActor(["AGENT"]);
    await expect(getTeamsAdminView(agent)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(saveTeamsBot(agent, { botAppId: BOT, secret: "good" }, { fetchFn: entra() })).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    await expect(buildTeamsPackage(agent)).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("saves the bot only when it can sign in to Microsoft, and turns Teams on", async () => {
    const calls: string[] = [];
    await expect(saveTeamsBot(admin, { botAppId: BOT, secret: "bad" }, { fetchFn: entra(calls) })).rejects.toThrow(
      new BadRequestError("Microsoft says the client secret is wrong. Copy the secret's Value (not its ID) again."),
    );
    expect(calls).toEqual([`http://teams.test/login/${TENANT}/oauth2/v2.0/token`]);
    expect(await getSettingFresh("teams.enabled")).toBe(false);

    await saveTeamsBot(admin, { botAppId: BOT.toUpperCase(), secret: "good" }, { fetchFn: entra() });
    refresh();
    expect(await getSettingFresh("teams.botAppId")).toBe(BOT);
    expect(await getSettingFresh("teams.enabled")).toBe(true);
    expect(await resolveSecret("teams_bot_client_secret")).toEqual({ value: "good", source: "app" });
    const audits = await db.auditEvent.findMany({ select: { action: true, summary: true, after: true } });
    expect(JSON.stringify(audits)).not.toContain('"good"');
    expect(audits.map((a) => a.action)).toContain("secret.set");

    // Saving again without the secret keeps it; a different app ID needs its own.
    await saveTeamsBot(admin, { botAppId: BOT }, { fetchFn: entra() });
    await expect(
      saveTeamsBot(admin, { botAppId: "b0b0b0b0-0000-4000-8000-000000000002" }, { fetchFn: entra() }),
    ).rejects.toThrow("The app ID changed: enter its client secret too.");
  });

  it("needs Microsoft sign-in's tenant first", async () => {
    delete process.env.ENTRA_TENANT_ID;
    refresh();
    await expect(saveTeamsBot(admin, { botAppId: BOT, secret: "good" }, { fetchFn: entra() })).rejects.toThrow(
      "Set up Microsoft sign-in first: the bot is registered in its tenant.",
    );
  });

  it("turns Teams off and on", async () => {
    await expect(setTeamsEnabled(admin, { enabled: true })).rejects.toThrow("Save the bot's app ID and secret first.");
    await connect();
    await setTeamsEnabled(admin, { enabled: false });
    refresh();
    expect((await getTeamsAdminView(admin)).enabled).toBe(false);
    expect(await teamsHealth()).toEqual({ status: "ok", detail: "off" });
    await expect(queueTeamsTestMessage(admin)).rejects.toThrow("Teams is off.");
    await setTeamsEnabled(admin, { enabled: true });
    refresh();
    expect((await getTeamsAdminView(admin)).enabled).toBe(true);
  });

  it("picks channels the app is in", async () => {
    await saveTeamChannels(
      { teamId: "19:it", teamName: "IT Department", serviceUrl: "http://teams.test/teams/", tenantId: TENANT },
      [{ id: "19:it" }, { id: "19:alerts", name: "IT alerts" }],
    );
    await saveTeamsChannels(admin, { itChannel: "19:alerts", announcementsChannel: "19:it" });
    refresh();
    const view = await getTeamsAdminView(admin);
    expect([view.itChannel, view.announcementsChannel]).toEqual(["19:alerts", "19:it"]);
    expect(view.channels).toHaveLength(2);
    expect(view.status.teams).toBe(1);
    await expect(saveTeamsChannels(admin, { itChannel: "19:gone", announcementsChannel: "" })).rejects.toThrow(
      "That channel isn't one the app is in any more. Pick again.",
    );
    await saveTeamsChannels(admin, { itChannel: "", announcementsChannel: "" });
  });

  it("sends the Admin a test message once the bot can reach them", async () => {
    await connect();
    await expect(queueTeamsTestMessage(admin)).rejects.toBeInstanceOf(ConflictError);
    await savePersonalRef(SYSTEM_USERS.system.id, {
      serviceUrl: "http://teams.test/teams/",
      conversationId: "a:chat-admin",
      tenantId: TENANT,
      teamsUserId: "29:admin",
    });
    expect((await getTeamsAdminView(admin)).canTest).toBe(true);
    await queueTeamsTestMessage(admin);
    expect(enqueued).toEqual([{ queue: "teams", job: "test", data: { userId: SYSTEM_USERS.system.id } }]);
  });

  it("says what's needed first, and builds the package once it can", async () => {
    let view = await getTeamsAdminView(admin);
    expect(view.prerequisites).toEqual({ remoteAccess: false, remoteAccessWorks: false, microsoftSignIn: false });
    expect(view.packageBlocked).toMatch(/Turn remote access on first/);
    await expect(buildTeamsPackage(admin)).rejects.toBeInstanceOf(BadRequestError);

    await setSetting(admin, "tunnel.enabled", true);
    await setSetting(admin, "tunnel.host", "help.example.com");
    refresh();
    view = await getTeamsAdminView(admin);
    expect(view.prerequisites.remoteAccess).toBe(true);
    expect(view.messagingEndpoint).toBe("https://help.example.com/api/teams/messages");
    expect(view.signOn).toEqual({
      clientId: "c1c1c1c1-0000-4000-8000-000000000002",
      applicationIdUri: "api://help.example.com/c1c1c1c1-0000-4000-8000-000000000002",
    });
    expect(view.packageBlocked).toBe("Save the bot's app ID first.");

    await connect();
    const first = await buildTeamsPackage(admin);
    expect(first.filename).toMatch(/-teams-1\.0\.1\.zip$/);
    expect((await buildTeamsPackage(admin)).filename).toBe(first.filename);
    // A different internet address is a different manifest: a new version, so Teams takes it.
    await setSetting(admin, "tunnel.host", "it.example.com");
    refresh();
    expect((await buildTeamsPackage(admin)).filename).toMatch(/-teams-1\.0\.2\.zip$/);
  });

  it("reports status and health", async () => {
    await connect();
    expect(await teamsHealth()).toEqual({ status: "ok", detail: "0 people reachable" });
    await savePersonalRef(SYSTEM_USERS.system.id, {
      serviceUrl: "http://teams.test/teams/",
      conversationId: "a:chat-admin",
      tenantId: TENANT,
      teamsUserId: "29:admin",
    });
    await db.systemState.create({ data: { key: LAST_SEND_KEY, value: { at: "2026-12-01T10:00:00.000Z" } } });
    await db.systemState.create({
      data: { key: LAST_SEND_ERROR_KEY, value: { at: "2026-12-01T09:00:00.000Z", error: "HTTP 500" } },
    });
    expect(await teamsHealth()).toEqual({ status: "ok", detail: "1 person reachable" });
    expect((await getTeamsAdminView(admin)).status).toMatchObject({
      people: 1,
      lastSendAt: "2026-12-01T10:00:00.000Z",
    });
    expect((await getTeamsAdminView(admin)).status.lastSendError).toBeUndefined();
    await db.systemState.update({
      where: { key: LAST_SEND_ERROR_KEY },
      data: { value: { at: "2026-12-01T11:00:00.000Z", error: "HTTP 500" } },
    });
    expect(await teamsHealth()).toEqual({ status: "degraded", detail: "HTTP 500" });
    expect((await getTeamsAdminView(admin)).status.lastSendError).toEqual({
      at: "2026-12-01T11:00:00.000Z",
      error: "HTTP 500",
    });
  });
});
