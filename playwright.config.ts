import { defineConfig, devices } from "@playwright/test";
import { E2E_BASE_URL, E2E_ENV, E2E_PORT, OIDC_PORT, e2eDatabaseUrl } from "./tests/e2e/env";

/**
 * End-to-end tests against a production build, the Entra stand-in (docker/dev/oidc) and a
 * dedicated database (<DATABASE_URL db>_e2e), recreated by tests/e2e/global-setup.ts.
 *   pnpm build && pnpm test:e2e
 * Locally, PW_CHROMIUM_PATH can point at a preinstalled Chromium.
 */
const PORT = E2E_PORT;
const baseURL = E2E_BASE_URL;

export default defineConfig({
  testDir: "tests/e2e",
  globalSetup: "./tests/e2e/global-setup.ts",
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["github"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL,
    trace: "off",
    screenshot: "only-on-failure",
  },
  projects: [
    {
      name: "chromium",
      use: {
        ...devices["Desktop Chrome"],
        launchOptions: process.env.PW_CHROMIUM_PATH ? { executablePath: process.env.PW_CHROMIUM_PATH } : {},
      },
    },
  ],
  webServer: [
    {
      command: "node docker/dev/oidc/server.mjs",
      url: `http://localhost:${OIDC_PORT}/healthz`,
      reuseExistingServer: !process.env.CI,
      env: { OIDC_PORT: String(OIDC_PORT), OIDC_REDIRECT_URIS: `${baseURL}/api/auth/callback/entra` },
    },
    {
      command: "pnpm start",
      stdout: "pipe",
      url: `${baseURL}/api/health`,
      reuseExistingServer: false,
      timeout: 120_000,
      env: { ...E2E_ENV, PORT: String(PORT), DATABASE_URL: e2eDatabaseUrl() },
    },
  ],
});
