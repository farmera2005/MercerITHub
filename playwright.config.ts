import { defineConfig, devices } from "@playwright/test";
import {
  AD_HTTP_PORT,
  AD_PORT,
  AI_PORT,
  CLAMD_PORT,
  E2E_BASE_URL,
  E2E_ENV,
  E2E_MAILBOX,
  E2E_PORT,
  GRAPH_PORT,
  NINJAONE_PORT,
  OIDC_PORT,
  TEAMS_PORT,
  e2eDatabaseUrl,
} from "./tests/e2e/env";

/**
 * End-to-end tests against a production build, the Entra stand-in (docker/dev/oidc), the real
 * worker with a fake clamd (tests/fake-clamd.mjs), a dedicated database (<DATABASE_URL db>_e2e,
 * recreated by tests/e2e/global-setup.ts) and Redis database 1.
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
      command: "node docker/dev/ad/server.mjs",
      url: `http://localhost:${AD_HTTP_PORT}/healthz`,
      reuseExistingServer: !process.env.CI,
      env: { AD_PORT: String(AD_PORT), AD_HTTP_PORT: String(AD_HTTP_PORT) },
    },
    {
      command: "node docker/dev/ai/server.mjs",
      url: `http://localhost:${AI_PORT}/healthz`,
      reuseExistingServer: !process.env.CI,
      env: { AI_STANDIN_PORT: String(AI_PORT) },
    },
    {
      command: "node docker/dev/graph/server.mjs",
      url: `http://localhost:${GRAPH_PORT}/healthz`,
      reuseExistingServer: !process.env.CI,
      env: { GRAPH_PORT: String(GRAPH_PORT), GRAPH_MAILBOXES: E2E_MAILBOX },
    },
    {
      command: "node docker/dev/ninjaone/server.mjs",
      url: `http://localhost:${NINJAONE_PORT}/healthz`,
      reuseExistingServer: !process.env.CI,
      env: { NINJAONE_PORT: String(NINJAONE_PORT) },
    },
    {
      command: "node docker/dev/teams/server.mjs",
      url: `http://localhost:${TEAMS_PORT}/healthz`,
      reuseExistingServer: !process.env.CI,
      env: { TEAMS_PORT: String(TEAMS_PORT), TEAMS_BOT_ENDPOINT: `${baseURL}/api/teams/messages` },
    },
    {
      command: `node tests/fake-clamd.mjs ${CLAMD_PORT}`,
      port: CLAMD_PORT,
      reuseExistingServer: !process.env.CI,
    },
    {
      // The real worker (virus scans and other jobs), run from source.
      command: "pnpm exec tsx --conditions=react-server src/worker/index.ts",
      wait: { stdout: /worker started/ },
      stdout: "pipe",
      timeout: 60_000,
      env: {
        ...E2E_ENV,
        DATABASE_URL: e2eDatabaseUrl(),
        LOG_LEVEL: "info",
        WORKER_HEARTBEAT_FILE: ".data/e2e-worker-heartbeat",
      },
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
