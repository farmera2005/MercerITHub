import { expect, type Page } from "@playwright/test";
import pg from "pg";
import { e2eDatabaseUrl } from "./env";

/** Signs in through the Entra stand-in as one of its test users. */
export async function signInAs(page: Page, email: string) {
  await page.goto("/sign-in");
  await page.getByTestId("sign-in-microsoft").click();
  await page.getByTestId(`login-${email}`).click();
}

export async function expectSignedIn(page: Page, name: string) {
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByTestId("welcome")).toHaveText(`Welcome, ${name}`);
}

/** Read-only queries against the e2e database, for asserting audit rows etc. */
export async function query<T extends pg.QueryResultRow>(sql: string, params: unknown[] = []): Promise<T[]> {
  const client = new pg.Client({ connectionString: e2eDatabaseUrl() });
  await client.connect();
  try {
    return (await client.query<T>(sql, params)).rows;
  } finally {
    await client.end();
  }
}
