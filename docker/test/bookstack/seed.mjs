// Seeds the pre-v23 BookStack fixture (docker/test/bookstack/compose.yaml) for the import tests:
// an API token (via artisan) and content covering everything the importer must handle:
//   2 shelves, 3 books, chapters; a Markdown page and WYSIWYG pages; images and attachments;
//   cross-page links (path, /link/<id>, absolute) and anchor links; an include; tags; callouts;
//   a page whose author's account was deleted (BookStack then sends created_by/updated_by null).
// Idempotent: does nothing if the content is already there. Prints the token and ids as JSON.
//   node docker/test/bookstack/seed.mjs [container]
import { execFileSync } from "node:child_process";

export const BOOKSTACK_URL = process.env.BOOKSTACK_URL ?? "http://localhost:6875";
export const TOKEN_ID = "ithubfixturetokenid0000000000000";
export const TOKEN_SECRET = "ithubfixturesecret00000000000000";
const container = process.argv[2] ?? "ithub-bookstack-fixture-bookstack-1";
// 2×2 PNGs (red, blue)
const RED_PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP8z8DAwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg==";
const BLUE_PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGNkYPjPwMDAwMDAwMDAAAAOHgEDf2l5QgAAAABJRU5ErkJggg==";

function tinker(php) {
  execFileSync("docker", ["exec", container, "php", "/app/www/artisan", "tinker", `--execute=${php}`], {
    stdio: "pipe",
  });
}

/** As if the page's author had left and their BookStack account was deleted. */
function orphanAuthor(pageId) {
  tinker(
    `\\Illuminate\\Support\\Facades\\DB::table('pages')->where('id', ${pageId})->update(['created_by' => 99999, 'updated_by' => 99999, 'owned_by' => 99999]); echo 'ok';`,
  );
}

function createToken() {
  const php = [
    "\\BookStack\\Api\\ApiToken::where('token_id', '" + TOKEN_ID + "')->delete();",
    "$u = \\BookStack\\Auth\\User::where('email', 'admin@admin.com')->first();",
    "$t = new \\BookStack\\Api\\ApiToken();",
    "$t->token_id = '" + TOKEN_ID + "'; $t->name = 'ithub fixture';",
    "$t->secret = \\Illuminate\\Support\\Facades\\Hash::make('" + TOKEN_SECRET + "');",
    "$t->user_id = $u->id; $t->expires_at = '2099-01-01'; $t->save(); echo 'ok';",
  ].join(" ");
  execFileSync("docker", ["exec", container, "php", "/app/www/artisan", "tinker", `--execute=${php}`], {
    stdio: "pipe",
  });
}

async function api(method, path, body) {
  const res = await fetch(`${BOOKSTACK_URL}/api/${path}`, {
    method,
    headers: {
      authorization: `Token ${TOKEN_ID}:${TOKEN_SECRET}`,
      ...(body instanceof FormData ? {} : { "content-type": "application/json" }),
    },
    body: body instanceof FormData ? body : body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
  return res.json();
}

const tag = (name, value = "") => ({ name, value });

async function seed() {
  const existing = await api("GET", "books?count=1");
  if (existing.total > 0) {
    const books = await api("GET", "books?count=100");
    return { seeded: false, books: books.data.map((b) => b.slug) };
  }

  // Books
  const networking = await api("POST", "books", {
    name: "Networking",
    description: "Firewalls, VPN and switching at every site.",
    tags: [tag("system", "FortiGate"), tag("owner", "Infrastructure")],
  });
  const servers = await api("POST", "books", {
    name: "Servers",
    description: "Windows servers, virtualization and backups.",
    tags: [tag("system", "Windows Server")],
  });
  const guides = await api("POST", "books", {
    name: "Employee Guides",
    description: "How-to guides for everyone.",
    tags: [tag("audience", "everyone")],
  });

  // Shelves (Networking is on both)
  await api("POST", "shelves", {
    name: "IT Infrastructure",
    description: "Everything the IT team runs.",
    books: [networking.id, servers.id],
    tags: [tag("team", "IT")],
  });
  await api("POST", "shelves", {
    name: "Help Desk",
    description: "Guides the help desk sends to employees.",
    books: [guides.id, networking.id],
  });

  // Chapters
  const firewalls = await api("POST", "chapters", {
    book_id: networking.id,
    name: "Firewalls",
    description: "FortiGate configuration and policies.",
    tags: [tag("vendor", "Fortinet")],
  });
  const backups = await api("POST", "chapters", { book_id: servers.id, name: "Backups" });

  // Pages: created first, then filled in once every id and slug is known.
  const fortigate = await api("POST", "pages", {
    chapter_id: firewalls.id,
    name: "FortiGate basics",
    html: "<p>tmp</p>",
  });
  const vpn = await api("POST", "pages", {
    chapter_id: firewalls.id,
    name: "VPN setup",
    markdown: "tmp",
    tags: [tag("system", "FortiClient")],
  });
  const overview = await api("POST", "pages", { book_id: networking.id, name: "Network overview", html: "<p>tmp</p>" });
  const veeam = await api("POST", "pages", {
    chapter_id: backups.id,
    name: "Veeam jobs",
    html: "<p>tmp</p>",
    tags: [tag("system", "Veeam"), tag("criticality", "high")],
  });
  const restore = await api("POST", "pages", { chapter_id: backups.id, name: "Restore test", html: "<p>tmp</p>" });
  const password = await api("POST", "pages", {
    book_id: guides.id,
    name: "Reset your password",
    html: "<p>tmp</p>",
    tags: [tag("audience", "everyone")],
  });

  await api("PUT", `pages/${fortigate.id}`, {
    html: [
      `<h2 id="bkmrk-overview">Overview</h2>`,
      `<p id="bkmrk-the-fortigate">The FortiGate sits at the edge of every site. See <a href="${BOOKSTACK_URL}/books/networking/page/vpn-setup#bkmrk-client-install">client install</a> and <a href="/link/${restore.id}">the restore test</a>.</p>`,
      `<p class="callout info" id="bkmrk-info">Policies are reviewed every quarter.</p>`,
      `<p class="callout warning" id="bkmrk-warn">Never push config during business hours.</p>`,
      `<p class="callout danger" id="bkmrk-danger">Do not disable the WAN failover.</p>`,
      `<h2 id="bkmrk-admin-access">Admin access</h2>`,
      `<p id="bkmrk-admin-steps">Log in from the jump box only.</p>`,
      `<pre id="bkmrk-cli"><code class="language-bash">diagnose vpn tunnel list\nget system status</code></pre>`,
      `<details id="bkmrk-details"><summary>Why the jump box?</summary><p>So every admin session is logged.</p></details>`,
      `<table id="bkmrk-table"><tbody><tr><td>Site</td><td>Model</td></tr><tr><td>Celina</td><td>FG-100F</td></tr></tbody></table>`,
      `<p id="bkmrk-diagram"><img src="data:image/png;base64,${RED_PNG}" alt="Rack diagram"></p>`,
      `<p id="bkmrk-self">Jump to <a href="#bkmrk-admin-access">admin access</a>.</p>`,
    ].join("\n"),
  });

  await api("PUT", `pages/${vpn.id}`, {
    markdown: [
      "Set up FortiClient for remote staff.",
      "",
      "## Client install",
      "",
      "1. Download FortiClient VPN.",
      "2. Import the profile from the [FortiGate page](/books/networking/page/fortigate-basics#bkmrk-admin-access).",
      "",
      "```powershell",
      "Get-Service FortiClient*",
      "```",
      "",
      `{{@${fortigate.id}#bkmrk-admin-steps}}`,
      "",
      `![Profile screenshot](data:image/png;base64,${BLUE_PNG})`,
    ].join("\n"),
  });

  await api("PUT", `pages/${overview.id}`, {
    html: [
      `<p id="bkmrk-intro">Every site has a FortiGate and a core switch.</p>`,
      `<p id="bkmrk-include">{{@${fortigate.id}#bkmrk-admin-steps}}</p>`,
      `<p id="bkmrk-more">More in <a href="/books/networking/chapter/firewalls">the Firewalls chapter</a> and <a href="/books/servers">the Servers book</a>.</p>`,
    ].join("\n"),
  });

  await api("PUT", `pages/${veeam.id}`, {
    html: [
      `<h2 id="bkmrk-jobs">Jobs</h2>`,
      `<ul id="bkmrk-list"><li>Nightly VM backup</li><li>Weekly offsite copy</li></ul>`,
      `<p id="bkmrk-see">After a failure, run the <a href="/books/servers/page/restore-test">restore test</a>.</p>`,
    ].join("\n"),
  });

  await api("PUT", `pages/${restore.id}`, {
    html: [
      `<p id="bkmrk-steps">Restore one VM to the lab host every month.</p>`,
      `<p id="bkmrk-ext">Vendor docs: <a href="https://helpcenter.veeam.com/">Veeam help center</a>.</p>`,
      `<p id="bkmrk-back">Back to <a href="${BOOKSTACK_URL}/books/networking/page/fortigate-basics">FortiGate basics</a>.</p>`,
    ].join("\n"),
  });

  await api("PUT", `pages/${password.id}`, {
    html: `<p class="callout success" id="bkmrk-tip">Use the self-service portal first.</p><p id="bkmrk-call">Call the help desk if it fails.</p>`,
  });

  // Attachments: a file and a link on "Veeam jobs"
  const form = new FormData();
  form.set("name", "Backup schedule");
  form.set("uploaded_to", String(veeam.id));
  form.set("file", new Blob(["job,time\nnightly,01:00\n"], { type: "text/csv" }), "schedule.csv");
  await api("POST", "attachments", form);
  await api("POST", "attachments", { name: "Veeam portal", uploaded_to: veeam.id, link: "https://veeam.example.com/" });

  orphanAuthor(password.id);

  return { seeded: true, pages: { fortigate: fortigate.id, vpn: vpn.id, overview: overview.id, veeam: veeam.id } };
}

createToken();
const result = await seed();
process.stdout.write(
  `${JSON.stringify({ url: BOOKSTACK_URL, tokenId: TOKEN_ID, tokenSecret: TOKEN_SECRET, ...result })}\n`,
);
