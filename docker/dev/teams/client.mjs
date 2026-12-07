// The Teams stand-in's chat page (docker/dev/teams/server.mjs): a person's chat with the bot, with
// the bot's Adaptive Cards drawn simply (text, facts, inputs, buttons). Development only.

export function homePage(users) {
  const rows = Object.entries(users)
    .map(
      ([email, u]) =>
        `<li><a href="/chat?user=${encodeURIComponent(email)}">${esc(u.name)}</a> <small>${esc(email)}</small></li>`,
    )
    .join("");
  return page(
    "Teams stand-in",
    `<h1>Teams stand-in</h1><p>Open a person's chat with the IT Hub bot:</p><ul>${rows}</ul>`,
  );
}

export function chatPage(email, name) {
  return page(
    `${name}: IT Hub chat`,
    `<header><a href="/">People</a> · <b>${esc(name)}</b>'s chat with IT Hub
      <button id="install">Install the app</button></header>
    <main id="chat"></main>
    <form id="say"><input id="text" placeholder="Message IT Hub" autocomplete="off">
      <label><input type="checkbox" id="shot"> with a screenshot</label><button>Send</button></form>
    <script type="module">${script(email)}</script>`,
  );
}

const esc = (s) =>
  String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

function page(title, body) {
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>${esc(title)}</title><style>
body{font:14px system-ui,sans-serif;margin:0;background:#f5f5f5;color:#222}
header{padding:10px 16px;background:#464775;color:#fff}header a{color:#fff}header button{float:right}
main{padding:16px;display:grid;gap:10px;max-width:760px;margin:0 auto 90px}
.me{justify-self:end;background:#e2e3f5;padding:8px 12px;border-radius:8px;max-width:70%;white-space:pre-wrap}
.bot{background:#fff;padding:12px;border-radius:8px;box-shadow:0 1px 2px #0002;max-width:90%;white-space:pre-wrap}
.card>*{margin:4px 0}.sub{color:#666;font-size:12px}.facts td{padding:0 12px 0 0}.emph{background:#f3f3f3;padding:6px 8px}
.row{display:flex;gap:8px;align-items:center}.row>.stretch{flex:1}label{display:block;font-size:12px;color:#555}
input,select,textarea{font:inherit;width:100%;box-sizing:border-box}button{font:inherit;margin:2px 4px 2px 0}
form#say{position:fixed;bottom:0;left:0;right:0;display:flex;gap:8px;padding:12px;background:#fff;box-shadow:0 -1px 3px #0002}
form#say label{display:flex;gap:4px;align-items:center;white-space:nowrap;width:auto}form#say input[type=checkbox]{width:auto}
.notice{color:#a00;font-size:12px}
</style></head><body>${body}</body></html>`;
}

function script(email) {
  return `
const user = ${JSON.stringify(email)};
const chat = document.getElementById("chat");
const post = (path, body) => fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ user, ...body }) }).then((r) => r.json());
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const md = (s) => esc(String(s).replace(/\\{\\{(DATE|TIME)\\(([^,)]+)(?:, ?\\w+)?\\)\\}\\}/g, (_, f, iso) => f === "DATE" ? new Date(iso).toLocaleDateString() : new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })))
  .replace(/\\\\([\\\\\`*_[\\]()#>~|!])/g, "$1").replace(/\\*\\*(.+?)\\*\\*/g, "<b>$1</b>").replace(/\\[([^\\]]+)\\]\\(([^)]+)\\)/g, '<a href="$2" target="_blank">$1</a>');

function el(e, msgId) {
  switch (e.type) {
    case "TextBlock": return '<div class="' + (e.isSubtle ? "sub" : "") + '" style="' + (e.weight === "Bolder" ? "font-weight:600;" : "") + (e.color === "Attention" ? "color:#a00;" : e.color === "Good" ? "color:#060;" : "") + '">' + md(e.text) + "</div>";
    case "FactSet": return '<table class="facts">' + e.facts.map((f) => "<tr><td><b>" + esc(f.title) + "</b></td><td>" + md(f.value) + "</td></tr>").join("") + "</table>";
    case "Container": return '<div class="' + (e.style === "emphasis" ? "emph" : "") + '">' + e.items.map((x) => el(x, msgId)).join("") + "</div>";
    case "ColumnSet": return '<div class="row">' + e.columns.map((c) => '<div class="' + (c.width === "stretch" ? "stretch" : "") + '">' + c.items.map((x) => el(x, msgId)).join("") + "</div>").join("") + "</div>";
    case "ActionSet": return "<div>" + e.actions.map((a) => action(a, msgId)).join("") + "</div>";
    case "Input.Text": return "<label>" + esc(e.label ?? "") + (e.isMultiline ? '<textarea data-input="' + e.id + '" rows="3" placeholder="' + esc(e.placeholder ?? "") + '">' + esc(e.value ?? "") + "</textarea>" : '<input data-input="' + e.id + '" value="' + esc(e.value ?? "") + '" placeholder="' + esc(e.placeholder ?? "") + '">') + "</label>";
    case "Input.ChoiceSet": return "<label>" + esc(e.label ?? "") + '<select data-input="' + e.id + '">' + e.choices.map((c) => '<option value="' + esc(c.value) + '"' + (c.value === e.value ? " selected" : "") + ">" + esc(c.title) + "</option>").join("") + "</select></label>";
    default: return "";
  }
}

function action(a, msgId) {
  if (a.type === "Action.OpenUrl") return '<a href="' + esc(a.url) + '" target="_blank">' + esc(a.title) + "</a> ";
  if (a.type === "Action.ShowCard") return "<details><summary>" + esc(a.title) + "</summary>" + card(a.card, msgId) + "</details>";
  if (a.type === "Action.Execute") return '<button data-msg="' + msgId + '" data-verb="' + esc(a.verb) + '" data-title="' + esc(a.title) + '">' + esc(a.title) + "</button>";
  return "";
}

const card = (c, msgId) => '<div class="card">' + (c.body ?? []).map((x) => el(x, msgId)).join("") + "<div>" + (c.actions ?? []).map((a) => action(a, msgId)).join("") + "</div></div>";

async function draw() {
  const msgs = await fetch("/_test/sent?all=1&user=" + encodeURIComponent(user)).then((r) => r.json());
  const html = msgs.map((m) => {
    const v = m.versions.at(-1);
    if (m.from === "person") return '<div class="me">' + esc(v.text) + (v.attachments?.some((a) => a.contentType === "image/*") ? " 📎" : "") + "</div>";
    const c = v.attachments?.find((a) => a.contentType === "application/vnd.microsoft.card.adaptive")?.content;
    return '<div class="bot" data-id="' + m.id + '">' + (c ? card(c, m.id) : md(v.text ?? "")) + "</div>";
  }).join("");
  if (html !== chat.dataset.html) { chat.dataset.html = html; chat.innerHTML = html; window.scrollTo(0, document.body.scrollHeight); }
}

chat.addEventListener("click", async (ev) => {
  const b = ev.target.closest("button[data-verb]");
  if (!b) return;
  const box = b.closest(".bot");
  const inputs = {};
  box.querySelectorAll("[data-input]").forEach((i) => (inputs[i.dataset.input] = i.value));
  b.disabled = true;
  const r = await post("/_test/press", { messageId: b.dataset.msg, verb: b.dataset.verb, title: b.dataset.title, inputs });
  if (r.body?.type === "application/vnd.microsoft.activity.message") box.insertAdjacentHTML("beforeend", '<div class="notice">' + esc(r.body.value) + "</div>");
  b.disabled = false;
  chat.dataset.html = "";
  draw();
});
document.getElementById("say").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const text = document.getElementById("text");
  const shot = document.getElementById("shot");
  const body = { text: text.value, images: shot.checked ? ["png"] : [] };
  text.value = ""; shot.checked = false;
  await post("/_test/message", body);
  draw();
});
document.getElementById("install").addEventListener("click", () => post("/_test/install", {}).then(draw));
draw();
setInterval(draw, 2000);
`;
}

/**
 * Teams' host page for IT Hub's personal tab: the tab in a frame, answering TeamsJS as Teams does
 * (postMessage): initialize, getContext and single sign-on (getAuthToken) with `token`, a token the
 * stand-in signed for the person. `sub` is the deep link's sub-page (a ticket key).
 */
export function tabPage(email, name, { contentUrl, token, sub, context }) {
  return page(
    `${name}: IT Hub tab`,
    `<header><a href="/">People</a> · <b>${esc(name)}</b> · IT Hub (tab)</header>
    <iframe id="tab" title="IT Hub" src="${esc(contentUrl)}" style="border:0;width:100%;height:calc(100vh - 40px);background:#fff"></iframe>
    <script type="module">
const frame = document.getElementById("tab");
const TOKEN = ${JSON.stringify(token ?? null)};
const CONTEXT = ${JSON.stringify({ ...context, subEntityId: sub ?? undefined })};
const RUNTIME = { apiVersion: 4, isLegacyTeams: false, supports: { app: {}, appEntity: {}, pages: { appButton: {}, tabs: {}, config: {}, backStack: {}, fullTrust: {} }, teams: { fullTrust: {} } } };
window.calls = [];
window.addEventListener("message", (ev) => {
  if (ev.source !== frame.contentWindow) return;
  const m = ev.data;
  if (!m || typeof m.func !== "string") return;
  window.calls.push(m.func);
  const reply = (args) => frame.contentWindow.postMessage({ id: m.id, uuidAsString: m.uuidAsString, args }, ev.origin);
  if (m.func === "initialize") reply(["content", "web", JSON.stringify(RUNTIME), "2.59.0"]);
  else if (m.func === "getContext") reply([CONTEXT]);
  else if (m.func === "authentication.getAuthToken") reply(TOKEN ? [true, TOKEN] : [false, "resourceDisabled"]);
});
    </script>`,
  );
}
