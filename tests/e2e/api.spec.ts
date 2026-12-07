import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { E2E_BASE_URL } from "./env";
import { expectSignedIn, signInAs } from "./helpers";

/**
 * The service desk API (PLAN.md §10.3.10): an Admin creates a scoped token, and an integration
 * uses it to create, read, update and reply on tickets, and to read the catalog.
 */
test.describe.serial("the ticket API with a scoped token", () => {
  let ada: Page;
  let api: APIRequestContext;
  let readOnly = "";
  let token = "";
  let key = "";

  test.beforeAll(async ({ browser, playwright }) => {
    ada = await (await browser.newContext({ baseURL: E2E_BASE_URL })).newPage();
    await signInAs(ada, "admin@ithub.test");
    await expectSignedIn(ada, "Ada Admin");
    api = await playwright.request.newContext({ baseURL: E2E_BASE_URL });
  });

  test.afterAll(async () => {
    await ada.context().close();
    await api.dispose();
  });

  const auth = (t: string) => ({ authorization: `Bearer ${t}` });

  test("an Admin creates tokens; each is shown once", async () => {
    const create = async (name: string, scopes: string[]) => {
      await ada.goto("/admin/api-tokens");
      await ada.getByLabel("What uses it").fill(name);
      for (const box of await ada.getByRole("checkbox").all()) await box.uncheck();
      for (const s of scopes) await ada.getByRole("checkbox", { name: new RegExp(`^${s} `) }).check();
      await ada.getByTestId("create-token").click();
      const value = (await ada.getByTestId("copy-api-token").innerText()).trim();
      expect(value).toMatch(/^ith_[A-Za-z0-9]{8,16}_[A-Za-z0-9_-]{20,}$/);
      return value;
    };
    token = await create(`Monitoring ${Date.now()}`, ["tickets:read", "tickets:write"]);
    readOnly = await create(`Reporting ${Date.now()}`, ["tickets:read"]);
    await ada.reload();
    await expect(ada.getByTestId("new-token")).toHaveCount(0);
    await expect(ada.getByTestId("api-tokens")).toContainText("tickets:read, tickets:write");
  });

  test("create, read, update and reply on a ticket", async () => {
    const created = await api.post("/api/v1/tickets", {
      headers: auth(token),
      data: { title: "Disk 90% full on FS01", descriptionHtml: "<p>C: is at 90%.</p>", urgency: "HIGH" },
    });
    expect(created.status()).toBe(201);
    const c = await created.json();
    key = c.key;
    expect(key).toMatch(/^INC-\d{6}$/);

    const got = await api.get(`/api/v1/tickets/${key}`, { headers: auth(token) });
    expect(got.status()).toBe(200);
    expect(await got.json()).toMatchObject({ key, title: "Disk 90% full on FS01", channel: "API", urgency: "HIGH" });

    const replied = await api.post(`/api/v1/tickets/${key}/comments`, {
      headers: auth(token),
      data: { bodyHtml: "<p>Cleanup job started.</p>", visibility: "INTERNAL" },
    });
    expect(replied.status()).toBe(201);

    const patched = await api.patch(`/api/v1/tickets/${key}`, {
      headers: auth(token),
      data: { impact: "MEDIUM", status: "IN_PROGRESS" },
    });
    expect(patched.status()).toBe(200);
    const body = await patched.json();
    expect(body).toMatchObject({ status: "IN_PROGRESS", impact: "MEDIUM" });
    expect(body.comments.map((x: { bodyText: string }) => x.bodyText)).toContain("Cleanup job started.");

    const list = await api.get(`/api/v1/tickets?q=${encodeURIComponent("Disk 90%")}&status=any`, {
      headers: auth(readOnly),
    });
    expect(list.status()).toBe(200);
    expect((await list.json()).tickets.map((t: { key: string }) => t.key)).toContain(key);
  });

  test("deleting a ticket takes an Admin; a token works tickets as an agent, so it can't", async () => {
    const created = await api.post("/api/v1/tickets", { headers: auth(token), data: { title: "Raised by mistake" } });
    const { key: doomed } = await created.json();
    const refused = await api.delete(`/api/v1/tickets/${doomed}`, { headers: auth(token) });
    expect(refused.status()).toBe(403);

    // Ada, signed in: to the recycle bin (decision 12d), then it's gone.
    const asAda = { headers: { origin: E2E_BASE_URL } };
    expect((await ada.request.delete(`/api/v1/tickets/${doomed}`, asAda)).status()).toBe(204);
    expect((await api.get(`/api/v1/tickets/${doomed}`, { headers: auth(token) })).status()).toBe(404);
    expect((await ada.request.delete(`/api/v1/tickets/${doomed}`, asAda)).status()).toBe(404);
  });

  test("the catalog, and what tokens can't do", async () => {
    const catalog = await api.get("/api/v1/catalog", { headers: auth(readOnly) });
    expect(catalog.status()).toBe(200);
    const items = (await catalog.json()).items as Array<{ slug: string; needsApproval: boolean; fields: unknown[] }>;
    expect(items.find((i) => i.slug === "new-employee")).toMatchObject({ needsApproval: true });

    // A read-only token can't write; no token, no access; a made-up token is refused.
    const denied = await api.post("/api/v1/tickets", { headers: auth(readOnly), data: { title: "Nope nope" } });
    expect(denied.status()).toBe(403);
    expect((await denied.json()).detail).toContain("tickets:write");
    expect((await api.get("/api/v1/tickets")).status()).toBe(401);
    expect(
      (await api.get("/api/v1/tickets", { headers: auth("ith_nottoken_xxxxxxxxxxxxxxxxxxxxxxxx") })).status(),
    ).toBe(401);

    const doc = await (await api.get("/api/v1/openapi.json")).json();
    expect(Object.keys(doc.paths)).toEqual(expect.arrayContaining(["/api/v1/tickets", "/api/v1/catalog"]));
  });

  test("a revoked token stops working", async () => {
    await ada.goto("/admin/api-tokens");
    ada.once("dialog", (d) => d.accept());
    await ada
      .getByTestId("api-tokens")
      .getByRole("listitem")
      .filter({ hasText: "Reporting" })
      .first()
      .getByRole("button", { name: "Revoke" })
      .click();
    await expect(
      ada.getByTestId("api-tokens").getByRole("listitem").filter({ hasText: "Reporting" }).first(),
    ).toContainText("revoked");
    expect((await api.get(`/api/v1/tickets/${key}`, { headers: auth(readOnly) })).status()).toBe(401);
  });
});
