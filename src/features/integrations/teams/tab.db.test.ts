import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWTPayload, type JWTVerifyGetKey } from "jose";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { testActor } from "../../../../tests/actors";
import { ensureSystemUsers, resetDb } from "../../../../tests/db";
import { bootstrap } from "../../../../scripts/bootstrap";
import { createTicket, addComment } from "@/features/tickets/service/tickets";
import { can } from "@/server/authz";
import { resetConfigForTests } from "@/server/config";
import { db } from "@/server/db";
import { clearSettingsCache, setSetting } from "@/server/settings";
import {
  readTeamsSession,
  TEAMS_SESSION_SECONDS,
  teamsActor,
  teamsActorFromCookie,
  teamsSessionCookie,
  teamsSessionToken,
} from "@/server/teams-session";
import {
  LAST_TAB_ERROR_KEY,
  LAST_TAB_SIGN_IN_KEY,
  signInToTab,
  TabSignInError,
  type TabTokenTrust,
} from "./tab-sign-in";

/** The Teams tab's single sign-on and session (PLAN.md §13.2 "The tab"). */
const TENANT = "11111111-2222-4333-8444-555555555555";
const OID = "a0000000-0000-4000-8000-0000000000aa";
const trust: TabTokenTrust = {
  tenantId: TENANT,
  clientId: "c1c1c1c1-0000-4000-8000-000000000001",
  appIdUri: "api://hub.example.net/c1c1c1c1-0000-4000-8000-000000000001",
  loginEndpoint: "https://login.microsoftonline.com",
  microsoft: true,
};

let keys: JWTVerifyGetKey;
let sign: (claims: JWTPayload, opts?: { exp?: string }) => Promise<string>;
let otherSign: typeof sign;

async function signer() {
  const { privateKey, publicKey } = await generateKeyPair("RS256");
  const jwk = { ...(await exportJWK(publicKey)), kid: crypto.randomUUID(), alg: "RS256" };
  const fn = (claims: JWTPayload, opts: { exp?: string } = {}) =>
    new SignJWT(claims)
      .setProtectedHeader({ alg: "RS256", kid: jwk.kid })
      .setIssuedAt()
      .setExpirationTime(opts.exp ?? "1h")
      .sign(privateKey);
  return { jwk, fn };
}

/** A v2 token as Teams gets it for the person: Microsoft sign-in's app, the tab's scope. */
const v2 = (over: JWTPayload = {}) => ({
  iss: `https://login.microsoftonline.com/${TENANT}/v2.0`,
  aud: trust.clientId,
  tid: TENANT,
  oid: OID,
  name: "Taylor Teams",
  preferred_username: "taylor@mercer.example",
  scp: "access_as_user",
  ver: "2.0",
  ...over,
});

async function refused(token: string): Promise<TabSignInError> {
  const err = await signInToTab(token, { trust, keys }).catch((e: unknown) => e);
  expect(err).toBeInstanceOf(TabSignInError);
  return err as TabSignInError;
}

beforeAll(async () => {
  process.env.APP_ENCRYPTION_KEY = "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=";
  process.env.APP_ENCRYPTION_KEY_FILE = "/nonexistent";
  resetConfigForTests();
  const ours = await signer();
  const theirs = await signer();
  keys = createLocalJWKSet({ keys: [ours.jwk] });
  sign = ours.fn;
  otherSign = theirs.fn;
});

beforeEach(async () => {
  await resetDb();
  await ensureSystemUsers();
  await bootstrap();
  clearSettingsCache();
  await setSetting(testActor(["ADMIN"]), "teams.enabled", true);
});

describe("the tab's single sign-on", () => {
  it("a v2 token for the sign-in app: someone new is added as a requester, and noted as a Teams user", async () => {
    const { userId } = await signInToTab(await sign(v2()), { trust, keys });
    const u = await db.user.findUniqueOrThrow({ where: { id: userId } });
    expect(u).toMatchObject({ email: "taylor@mercer.example", name: "Taylor Teams", entraObjectId: OID, roles: [] });
    expect(u.teamsUsedAt).not.toBeNull();
    // The same person next time, found by their object ID.
    expect((await signInToTab(await sign(v2({ name: "Renamed" })), { trust, keys })).userId).toBe(userId);
    expect(await db.systemState.findUnique({ where: { key: LAST_TAB_SIGN_IN_KEY } })).not.toBeNull();
  });

  it("a v1 token (Microsoft's other issuer, the Application ID URI as audience) works too", async () => {
    const token = await sign(
      v2({ iss: `https://sts.windows.net/${TENANT}/`, aud: trust.appIdUri, ver: "1.0", upn: "taylor@mercer.example" }),
    );
    await expect(signInToTab(token, { trust, keys })).resolves.toMatchObject({ userId: expect.any(String) });
  });

  it("refuses tokens that aren't Microsoft's for IT Hub's app and the tab, saying why in Admin → Teams", async () => {
    expect((await refused(await sign(v2({ aud: "someone-else" })))).detail).toMatch(/aud/);
    expect((await refused(await sign(v2({ scp: "User.Read" })))).detail).toMatch(/access_as_user/);
    expect((await refused(await otherSign(v2()))).detail).toMatch(/isn't signed by Microsoft/);
    expect((await refused(await sign(v2(), { exp: "-10m" }))).detail).toMatch(/expired/);
    const other = "99999999-8888-4777-8666-555555555555";
    expect(
      (await refused(await sign(v2({ iss: `https://login.microsoftonline.com/${other}/v2.0`, tid: other })))).status,
    ).toBe(401);
    expect((await refused(await sign(v2({ tid: other })))).status).toBe(403);
    const noted = await db.systemState.findUniqueOrThrow({ where: { key: LAST_TAB_ERROR_KEY } });
    expect(JSON.stringify(noted.value)).not.toContain("eyJ"); // never the token
    expect(await db.user.count({ where: { entraObjectId: OID } })).toBe(0);
  });

  it("guests and turned-off accounts are told no, in the bot's words", async () => {
    const guest = await refused(
      await sign(v2({ acct: 1, idp: "https://sts.windows.net/99999999-8888-4777-8666-555555555555/" })),
    );
    expect(guest).toMatchObject({ status: 403, message: expect.stringContaining("not guests") });
    expect((await refused(await sign(v2({ preferred_username: "x_partner.test#EXT#@mercer.example" })))).status).toBe(
      403,
    );
    await db.user.create({ data: { email: "off@mercer.example", name: "Off", entraObjectId: OID, isActive: false } });
    expect((await refused(await sign(v2()))).message).toBe("Your IT Hub account is turned off. Please call IT.");
  });

  it("nothing while Teams is off in IT Hub", async () => {
    await setSetting(testActor(["ADMIN"]), "teams.enabled", false);
    clearSettingsCache();
    const err = await signInToTab(await sign(v2()), { keys }).catch((e: unknown) => e);
    expect(err).toMatchObject({ status: 503, message: "IT Hub's Teams app is turned off." });
  });
});

describe("the tab's session", () => {
  it("is signed, ends after 8 hours, and can't be altered", () => {
    const now = Date.now();
    const token = teamsSessionToken("u-1", now);
    expect(readTeamsSession(token, now)).toEqual({ userId: "u-1" });
    expect(readTeamsSession(token, now + TEAMS_SESSION_SECONDS * 1000 + 1)).toBeNull();
    const [payload, sig] = token.split(".");
    const forged = Buffer.from(JSON.stringify({ u: "someone-else", exp: 9e9 })).toString("base64url");
    expect(readTeamsSession(`${forged}.${sig}`, now)).toBeNull();
    expect(readTeamsSession(`${payload}.x${sig}`, now)).toBeNull();
    expect(readTeamsSession(undefined)).toBeNull();
  });

  it("is a partitioned third-party cookie for /teams only", () => {
    expect(teamsSessionCookie("abc")).toBe(
      "ith_teams=abc; Path=/teams; Max-Age=28800; HttpOnly; Secure; SameSite=None; Partitioned",
    );
    expect(teamsSessionCookie(null)).toContain("Max-Age=0");
  });

  it("acts as a requester whatever roles the person has, and what they write comes in through Teams", async () => {
    const agent = await db.user.create({ data: { email: "alex@mercer.example", name: "Alex", roles: ["AGENT"] } });
    const actor = (await teamsActor(agent.id))!;
    expect(actor).toMatchObject({ roles: ["REQUESTER"], principalKeys: ["role:REQUESTER"], via: "teams" });
    expect(can(actor, "tickets.work")).toBe(false);
    const t = await createTicket(actor, { title: "Monitor flickers" });
    expect(await db.ticket.findUniqueOrThrow({ where: { id: t.id } })).toMatchObject({ channel: "TEAMS" });
    const c = await addComment(actor, { ticketId: t.id, bodyHtml: "<p>Still flickering</p>" });
    expect(await db.ticketComment.findUniqueOrThrow({ where: { id: c.commentId } })).toMatchObject({
      channel: "TEAMS",
      visibility: "PUBLIC",
    });
  });

  it("ends with the account, and while Teams is off", async () => {
    const u = await db.user.create({ data: { email: "pat@mercer.example", name: "Pat" } });
    const token = teamsSessionToken(u.id);
    expect(await teamsActorFromCookie(token)).toMatchObject({ userId: u.id });
    await setSetting(testActor(["ADMIN"]), "teams.enabled", false);
    clearSettingsCache();
    expect(await teamsActorFromCookie(token)).toBeNull();
    await setSetting(testActor(["ADMIN"]), "teams.enabled", true);
    clearSettingsCache();
    await db.user.update({ where: { id: u.id }, data: { isActive: false } });
    expect(await teamsActorFromCookie(token)).toBeNull();
  });
});
