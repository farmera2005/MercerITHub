import { expect, test, type Page } from "@playwright/test";
import { query, signInAs } from "./helpers";

const PAGE_URL = "/books/remote-access/page/vpn-setup";
/** What tests/fake-clamd.mjs reports as a virus (Playwright can't import that ES module). */
const VIRUS_MARKER = "EICAR-STANDARD-ANTIVIRUS-TEST-FILE";
// 1×1 PNG
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

/** Reloads until the assertion passes (scans finish in the worker, outside the page). */
async function eventually(page: Page, check: () => Promise<void>) {
  await expect(async () => {
    await page.reload();
    await check();
  }).toPass({ timeout: 30_000, intervals: [500, 1000, 2000] });
}

test.describe.serial("page metadata and attachments", () => {
  test("a knowledge manager publishes a page with an image dropped into the editor", async ({ page }) => {
    await signInAs(page, "km@ithub.test");
    await page.goto("/shelves/runbooks-and-dr");
    await page.getByRole("link", { name: "New book" }).click();
    await page.getByLabel("Name").fill("Remote Access");
    await page.getByRole("button", { name: "Create book" }).click();
    await expect(page.getByRole("heading", { name: "Remote Access" })).toBeVisible();
    await page.goto("/books/remote-access/page/new");
    await page.getByLabel("Title").fill("VPN Setup");
    await page.getByRole("button", { name: "Create page" }).click();
    await expect(page).toHaveURL(/\/edit$/);

    const ed = page.getByTestId("editor");
    await ed.click();
    await page.keyboard.type("Install FortiClient, then import the profile.");
    const box = (await ed.boundingBox())!;
    const dataTransfer = await page.evaluateHandle((b64) => {
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const dt = new DataTransfer();
      dt.items.add(new File([bytes], "forticlient.png", { type: "image/png" }));
      return dt;
    }, PNG.toString("base64"));
    await ed.dispatchEvent("drop", {
      dataTransfer,
      clientX: box.x + box.width / 2,
      clientY: box.y + 20,
    });
    // Placeholder while uploading and scanning, then the image itself.
    const img = ed.locator('img[src^="/api/files/"]');
    await expect(img).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("upload-placeholder")).toHaveCount(0);
    await page.getByRole("button", { name: "Publish" }).click();
    await expect(page).toHaveURL(new RegExp(`${PAGE_URL}$`));

    const shown = page.getByTestId("page-content").locator('img[src^="/api/files/"]');
    await expect(shown).toHaveAttribute("alt", "forticlient.png");
    await expect.poll(() => shown.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth)).toBe(1);
  });

  test("attachments: upload, virus scan, permission-checked download, quarantine", async ({ page, browser }) => {
    await signInAs(page, "agent@ithub.test");
    await page.goto(PAGE_URL);
    const attachments = page.getByTestId("attachments");
    await attachments.getByLabel("Upload attachment").setInputFiles({
      name: "vpn-profile.conf",
      mimeType: "text/plain",
      buffer: Buffer.from("remote vpn.example.com 443"),
    });
    await eventually(page, () => expect(attachments.getByRole("link", { name: "vpn-profile.conf" })).toBeVisible());
    const href = (await attachments.getByRole("link", { name: "vpn-profile.conf" }).getAttribute("href"))!;
    const res = await page.request.get(href);
    expect(res.status()).toBe(200);
    expect(res.headers()["content-disposition"]).toMatch(/^attachment;/);
    expect(res.headers()["x-content-type-options"]).toBe("nosniff");
    expect(await res.text()).toBe("remote vpn.example.com 443");

    // An infected upload is quarantined, shown as blocked, and never served.
    await attachments.getByLabel("Upload attachment").setInputFiles({
      name: "invoice.exe",
      mimeType: "application/octet-stream",
      buffer: Buffer.from(`X5O!P%@AP ${VIRUS_MARKER} H+H*`),
    });
    await eventually(page, () =>
      expect(attachments.getByTestId("attachment-row").filter({ hasText: "invoice.exe" })).toContainText(
        "Blocked: virus found",
      ),
    );
    const [bad] = await query<{ id: string; scan_status: string; storage_key: string }>(
      "select id, scan_status, storage_key from attachments where filename = 'invoice.exe'",
    );
    expect(bad).toMatchObject({ scan_status: "INFECTED", storage_key: expect.stringMatching(/^quarantine\//) });
    expect((await page.request.get(`/api/files/${bad!.id}`)).status()).toBe(410);
    expect(await query("select 1 from audit_events where action = 'attachment.scan.infected'")).toHaveLength(1);

    // Requesters can't see the Runbooks shelf, so the file is "not found"; anonymous gets 401.
    const other = await browser.newContext();
    const rp = await other.newPage();
    expect((await rp.request.get(href)).status()).toBe(401);
    await signInAs(rp, "requester@ithub.test");
    await expect(rp.getByTestId("welcome")).toBeVisible();
    expect((await rp.request.get(href)).status()).toBe(404);
    await other.close();

    // Uploads from another origin are refused (CSRF).
    const [pageRow] = await query<{ id: string }>("select id from pages where slug = 'vpn-setup'");
    const forged = await page.request.post("/api/files", {
      headers: { origin: "https://evil.example" },
      multipart: { pageId: pageRow!.id, file: { name: "x.txt", mimeType: "text/plain", buffer: Buffer.from("x") } },
    });
    expect(forged.status()).toBe(403);
  });

  test("details: tags, owner, review date and the Sensitive flag", async ({ page }) => {
    await signInAs(page, "agent@ithub.test");
    await page.goto(PAGE_URL);
    await page.getByRole("link", { name: "Details" }).click();
    await page.getByRole("button", { name: "Add tag" }).click();
    await page.getByLabel("Tag 1 name").fill("system");
    await page.getByLabel("Tag 1 value").fill("FortiClient");
    await page.getByRole("button", { name: "Add tag" }).click();
    await page.getByLabel("Tag 2 name").fill("site");
    await page.getByLabel("Tag 2 value").fill("Celina");
    // The author is the owner until someone changes it.
    await expect(page.getByTestId("owner-current")).toContainText("Kim Knowledge");
    await page.getByTestId("owner-current").getByRole("button", { name: "Change" }).click();
    await page.getByLabel("Owner").fill("alex");
    await page.getByRole("option", { name: /Alex Agent/ }).click();
    await page.getByLabel("Review due").fill("2026-01-15");
    await page.getByRole("checkbox", { name: "Sensitive" }).check();
    await page.getByRole("button", { name: "Save details" }).click();

    await expect(page).toHaveURL(new RegExp(`${PAGE_URL}$`));
    await expect(page.getByTestId("tag-list")).toContainText("system: FortiClient");
    await expect(page.getByTestId("sensitive-banner")).toBeVisible();
    await expect(page.getByTestId("review-due")).toContainText("overdue");
    await expect(page.getByText("Owner: Alex Agent")).toBeVisible();
    expect(
      (await query("select 1 from audit_events where action = 'page.view_sensitive'")).length,
    ).toBeGreaterThanOrEqual(1);

    // Agents can mark Sensitive but not clear it.
    await page.getByRole("link", { name: "Details" }).click();
    await expect(page).toHaveURL(/\/details$/);
    await expect(page.getByRole("checkbox", { name: "Sensitive" })).toBeChecked();
    await expect(page.getByRole("checkbox", { name: "Sensitive" })).toBeDisabled();
  });

  test("feedback: a reader says it wasn't helpful, with a comment", async ({ page }) => {
    await signInAs(page, "agent@ithub.test");
    await page.goto(PAGE_URL);
    const fb = page.getByTestId("feedback");
    await fb.getByRole("button", { name: "No" }).click();
    await fb.getByLabel("Feedback comment").fill("Missing the MFA enrolment step.");
    await fb.getByRole("button", { name: "Send comment" }).click();
    await expect(fb.getByRole("status")).toContainText("Thanks for the feedback");
  });

  test("knowledge managers: tag browser, stale-docs report with CSV, feedback report, clear Sensitive", async ({
    page,
  }) => {
    await signInAs(page, "km@ithub.test");
    await page.goto("/tags");
    await page.getByTestId("tag-index").getByRole("link", { name: "FortiClient" }).click();
    await expect(page.getByRole("heading", { name: /system/ })).toBeVisible();
    await expect(page.getByTestId("tagged-items")).toContainText("VPN Setup");
    await page
      .getByRole("navigation", { name: "Filter by type" })
      .getByRole("link", { name: "Books", exact: true })
      .click();
    await expect(page.getByText("Nothing you can see has this tag.")).toBeVisible();

    await page.goto("/reports/stale-docs");
    const group = page.getByTestId("stale-group").filter({ hasText: "Alex Agent" });
    await expect(group).toContainText("VPN Setup");
    await expect(group).toContainText("Overdue");
    const csv = await page.request.get("/reports/stale-docs/csv");
    expect(csv.headers()["content-type"]).toContain("text/csv");
    const text = await csv.text();
    expect(text.split("\r\n")[0]).toBe(
      '"owner","owner_email","page","book","review_due","last_reviewed","status","url"',
    );
    expect(text).toContain('"Alex Agent","agent@ithub.test","VPN Setup","Remote Access","2026-01-15"');

    await page.goto("/reports/feedback");
    const row = page.getByTestId("feedback-row").filter({ hasText: "VPN Setup" });
    await expect(row).toContainText("Missing the MFA enrolment step.");

    await page.goto(`${PAGE_URL}/details`);
    await page.getByRole("checkbox", { name: "Sensitive" }).uncheck();
    await page.getByRole("button", { name: "Save details" }).click();
    await expect(page).toHaveURL(new RegExp(`${PAGE_URL}$`));
    await expect(page.getByTestId("sensitive-banner")).toHaveCount(0);
    expect(await query("select 1 from audit_events where action = 'page.sensitive.clear'")).toHaveLength(1);
  });
});
