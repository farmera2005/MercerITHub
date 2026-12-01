/* eslint-disable @typescript-eslint/no-require-imports, no-console -- a standalone CI script, run with plain node */
// CI (install job): the first visit to a new install, in a real browser, by the server's network
// address over plain HTTP, as people do it. Browsers treat localhost specially, so this catches what
// tests on localhost can't: anything sent to https://, a script or stylesheet that doesn't load, a
// form the browser submits by itself (which would put the password in the address).
//   IP=10.0.0.5 node .github/scripts/first-visit.cjs   (NODE_PATH: where playwright is installed)
const { chromium } = (() => {
  try {
    return require("playwright"); // CI installs it next to the script's run
  } catch {
    return require("@playwright/test"); // a checkout with dependencies installed
  }
})();
const { createHmac } = require("node:crypto");

function totp(secret) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const ch of secret.replace(/\s+|=+$/g, "").toUpperCase())
    bits += alphabet.indexOf(ch).toString(2).padStart(5, "0");
  const key = Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)));
  const h = createHmac("sha1", key).update(counter).digest();
  const o = h[h.length - 1] & 0x0f;
  return ((h.readUInt32BE(o) & 0x7fffffff) % 1e6).toString().padStart(6, "0");
}

(async () => {
  const base = `http://${process.env.IP}`;
  const shots = process.env.SHOTS;
  const problems = [];
  const browser = await chromium.launch({
    executablePath: process.env.PW_CHROMIUM_PATH || undefined,
    args: ["--no-proxy-server"],
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.on("request", (r) => {
    if (r.url().startsWith("https:")) problems.push(`request over https: ${r.url()}`);
    if (/[?&](password|confirm)=/.test(r.url())) problems.push(`password in an address: ${r.url().split("?")[0]}`);
  });
  page.on("requestfailed", (r) => problems.push(`failed: ${r.url()} (${r.failure()?.errorText})`));
  const step = (s) => console.log(`✓ ${s}`);
  const shot = (name) => shots && page.screenshot({ path: `${shots}/${name}.png`, fullPage: true });

  await page.goto(`${base}/`);
  if (!page.url().endsWith("/welcome")) throw new Error(`expected /welcome, got ${page.url()}`);
  const create = page.getByRole("button", { name: "Create the admin account" });
  await create.waitFor();
  // Enabled only once the page's JavaScript runs (useHydrated): proof the scripts loaded.
  await page.waitForFunction(() => !document.querySelector("form button[type=submit]")?.disabled, null, {
    timeout: 15000,
  });
  step(`${base}/ opens the welcome page, scripts and styles loaded`);
  await shot("1-welcome");

  const password = "ci-First-Visit-Password-1";
  await page.getByLabel("Username").fill("admin");
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByLabel("Password again").fill(password);
  await create.click();
  const secret = (await page.getByTestId("copy-totp-secret").innerText()).trim();
  step("admin account created; authenticator key shown");
  await shot("2-authenticator");

  await page.getByTestId("codes-saved").check();
  await page.getByTestId("claim-continue").click();
  await page.waitForURL(/\/sign-in\/break-glass/);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByLabel("Authenticator code").waitFor();
  step("password accepted; asks for the authenticator code");
  await shot("3-code");

  await page.getByLabel("Authenticator code").fill(totp(secret));
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL(/\/setup\/welcome$/);
  step("signed in; the setup wizard opens");
  await shot("4-wizard");

  await browser.close();
  if (problems.length) {
    console.error(`Problems:\n  ${[...new Set(problems)].join("\n  ")}`);
    process.exit(1);
  }
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
