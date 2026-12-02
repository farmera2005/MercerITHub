import { expect, test, type Browser, type Page } from "@playwright/test";
import { stepOf, totpAt } from "@/features/integrations/ad/totp";
import { AD_HTTP_PORT, AD_PORT, E2E_BASE_URL } from "./env";
import { expectSignedIn, query, signInAs } from "./helpers";

/**
 * Sign-in with Active Directory (decision 34), against the AD stand-in (docker/dev/ad): an Admin
 * connects AD and maps groups to roles; a requester signs in with the network password; an
 * agent sets up IT Hub's authenticator, then signs in with a code; a disabled account and a
 * wrong password are refused. AD is turned off again at the end, for the other specs.
 */
const PASSWORD = "ithub-test-password";

async function networkSignIn(browser: Browser, username: string, password = PASSWORD): Promise<Page> {
  const page = await (await browser.newContext({ baseURL: E2E_BASE_URL })).newPage();
  await page.goto("/sign-in");
  await page.getByLabel("Network account", { exact: true }).fill(username);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByTestId("network-sign-in").click();
  return page;
}

test.describe.serial("sign-in with Active Directory", () => {
  let ada: Page;
  let secret = "";

  test.beforeAll(async ({ browser }) => {
    ada = await (await browser.newContext({ baseURL: E2E_BASE_URL })).newPage();
    await signInAs(ada, "admin@ithub.test");
    await expectSignedIn(ada, "Ada Admin");
  });

  test.afterAll(async () => {
    await ada.goto("/admin/active-directory");
    const off = ada.getByRole("button", { name: "Turn network sign-in off" });
    if (await off.isVisible()) await off.click();
    await expect(ada.getByTestId("ad-status")).toContainText("Network sign-in is off");
    await ada.context().close();
  });

  test("an Admin connects AD over LDAPS, maps groups to roles and turns it on", async () => {
    const ca = await (await fetch(`http://localhost:${AD_HTTP_PORT}/ca.pem`)).text();
    await ada.goto("/admin/active-directory");
    await ada.getByLabel("Domain controllers").fill(`ldaps://localhost:${AD_PORT}`);
    await ada.getByLabel("Base DN").fill("DC=ithub,DC=test");
    await ada.getByLabel("Service account", { exact: true }).fill("CN=svc-ithub,OU=Service Accounts,DC=ithub,DC=test");
    await ada.getByLabel("Service account password").fill("svc-password");
    await ada.getByLabel("Internal root CA certificate").fill(ca);
    await ada.getByTestId("save-ad").click();
    await expect(ada.getByText(/IT Hub test root CA, valid until/)).toBeVisible();
    await ada.getByTestId("check-ad").click();
    await expect(ada.getByTestId("ad-checks")).toContainText("over LDAPS as the service account");
    await expect(ada.getByTestId("ad-checks")).toContainText("An AD group gives the Admin role");

    const pick = async (q: string, role: string) => {
      await ada.getByLabel("Find a group").fill(q);
      await ada.getByRole("region", { name: "Roles" }).getByRole("button", { name: "Search", exact: true }).click();
      await ada
        .getByTestId("ad-group-results")
        .getByRole("listitem")
        .filter({ hasText: q })
        .getByRole("button", { name: role, exact: true })
        .click();
    };
    await pick("IT Admins", "Admin");
    await pick("IT Staff", "Agent");
    await pick("Managers", "Approver");
    await expect(ada.getByTestId("ad-role-AGENT")).toContainText("IT Staff");
    await ada.getByTestId("save-ad-roles").click();
    await ada.getByTestId("ad-on").click();
    await expect(ada.getByTestId("ad-status")).toContainText("Network sign-in is on");
  });

  test("a requester signs in with the network password; Microsoft is still offered", async ({ browser }) => {
    const probe = await (await browser.newContext({ baseURL: E2E_BASE_URL })).newPage();
    await probe.goto("/sign-in");
    await expect(probe.getByLabel("Network account", { exact: true })).toBeVisible();
    await expect(probe.getByTestId("sign-in-microsoft")).toBeVisible();
    await probe.screenshot({ path: "test-results/ad-sign-in.png", fullPage: true });
    await probe.context().close();

    const riley = await networkSignIn(browser, "requester");
    await expectSignedIn(riley, "Riley Requester");
    const [u] = await query<{ ad_object_guid: string | null; roles: string[] }>(
      "select ad_object_guid, roles from users where email = 'requester@ithub.test'",
    );
    expect(u!.ad_object_guid).toMatch(/^[0-9a-f-]{36}$/);
    await riley.context().close();
  });

  test("an agent sets up the authenticator, then signs in with a code", async ({ browser }) => {
    const first = await networkSignIn(browser, "agent");
    await expect(first.getByTestId("enroll-authenticator")).toBeVisible();
    await expect(first.getByTestId("authenticator-qr").locator("svg")).toBeVisible();
    await first.screenshot({ path: "test-results/ad-enroll.png", fullPage: true });
    secret = (await first.getByTestId("authenticator-secret").innerText()).replace(/\s/g, "");
    await first.getByLabel("6-digit code").fill("000000");
    await first.getByTestId("network-code-submit").click();
    await expect(first.getByTestId("network-sign-in-error")).toContainText("isn't right");
    await first.getByLabel("6-digit code").fill(totpAt(secret, stepOf(new Date())));
    await first.getByTestId("network-code-submit").click();
    await expectSignedIn(first, "Alex Agent");
    await first.context().close();

    // Next time: just the code (the next step's, since a code works once).
    const again = await networkSignIn(browser, "agent@ithub.test");
    await expect(again.getByRole("form", { name: "Enter your code" })).toBeVisible();
    await again.getByLabel("6-digit code").fill(totpAt(secret, stepOf(new Date()) + 1));
    await again.getByTestId("network-code-submit").click();
    await expectSignedIn(again, "Alex Agent");
    await again.context().close();
  });

  test("plain LDAP, for testing: confirmed by the Admin, flagged, and sign-in still works", async ({ browser }) => {
    await ada.goto("/admin/active-directory");
    await ada.getByLabel("Domain controllers").fill(`ldap://localhost:${AD_PORT + 2}`);
    await expect(ada.getByRole("note")).toContainText("Plain LDAP is unencrypted");
    await ada.getByTestId("save-ad").click();
    await expect(ada.getByText(/Tick the box to confirm/)).toBeVisible();
    await ada.getByTestId("ad-plain-ok").check();
    await ada.screenshot({ path: "test-results/ad-plain.png", fullPage: true });
    await ada.getByTestId("save-ad").click();
    await expect(ada.getByTestId("ad-plain")).toContainText("Plain LDAP");
    await ada.getByTestId("check-ad").click();
    await expect(ada.getByTestId("ad-checks")).toContainText("over plain LDAP as the service account");

    const riley = await networkSignIn(browser, "requester");
    await expectSignedIn(riley, "Riley Requester");
    await riley.context().close();

    // Back to LDAPS for the rest.
    await ada.getByLabel("Domain controllers").fill(`ldaps://localhost:${AD_PORT}`);
    await ada.getByTestId("save-ad").click();
    await expect(ada.getByTestId("ad-plain")).toBeHidden();
  });

  test("a disabled account and a wrong password get the same refusal", async ({ browser }) => {
    for (const [user, pw] of [
      ["former", PASSWORD],
      ["requester", "wrong-password"],
    ]) {
      const page = await networkSignIn(browser, user!, pw);
      await expect(page.getByTestId("network-sign-in-error")).toHaveText("That account name or password isn't right.");
      await page.context().close();
    }
  });
});
