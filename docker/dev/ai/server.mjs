// Local stand-in for the AI providers, for development and automated tests ONLY (PLAN.md §12.1 K).
// Never deployed. One port answers like both:
//   - Anthropic's Messages API:  POST /v1/messages (plain, structured output, streamed, with
//     citations from search_result blocks), key in x-api-key or Authorization: Bearer.
//   - Voyage AI's embeddings:     POST /v1/embeddings (deterministic vectors built from the words,
//     so related text lands close), Bearer auth.
//
//   node docker/dev/ai/server.mjs      (AI_STANDIN_PORT, default 4700)
//   AI_ANTHROPIC_URL=http://localhost:4700  AI_VOYAGE_URL=http://localhost:4700
//
// Test controls: GET /_test/requests (what was received, keys removed), POST /_test/reset,
// POST /_test/fail {"path": "/v1/messages", "status": 500, "times": 1}, GET /healthz.
// In a request: "[[refuse]]" in the user text makes Claude refuse; the key "bad-key" is refused.
import { createHash, randomUUID } from "node:crypto";
import { createServer } from "node:http";

const PORT = Number(process.env.AI_STANDIN_PORT ?? 4700);
const DIMS = 1024;

let received = [];
let failures = [];

// ── text helpers
const STOP = new Set(
  "a an the and or of to in on for with is are was be by at as it this that from how do does i my our your we you can not no what when where which who why will".split(
    " ",
  ),
);
const stem = (w) => w.replace(/(ing|ed|es|s)$/, "");
const words = (t) =>
  (
    String(t)
      .toLowerCase()
      .match(/[a-z0-9]{2,}/g) ?? []
  )
    .filter((w) => !STOP.has(w))
    .map(stem);
const tokens = (t) => Math.max(1, Math.ceil(String(t).length / 4));

function hash(s) {
  return createHash("sha256").update(s).digest();
}

/** Feature hashing: each word adds ±1 to two dimensions; L2-normalized. */
function embedText(text, dims = DIMS) {
  const v = new Array(dims).fill(0);
  const ws = words(text);
  for (const w of ws) {
    const h = hash(w);
    for (let k = 0; k < 2; k++) {
      const i = h.readUInt32BE(k * 4) % dims;
      v[i] += h[8 + k] & 1 ? 1 : -1;
    }
  }
  if (!ws.length) v[0] = 1;
  const norm = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1;
  return v.map((x) => x / norm);
}

const overlap = (a, b) => {
  const B = new Set(words(b));
  return words(a).filter((w) => B.has(w)).length;
};

// ── request parsing
function userParts(body) {
  const msgs = (body.messages ?? []).filter((m) => m.role === "user");
  const last = msgs[msgs.length - 1];
  const texts = [];
  const results = [];
  const content = typeof last?.content === "string" ? [{ type: "text", text: last.content }] : (last?.content ?? []);
  for (const b of content) {
    if (b.type === "text") texts.push(b.text);
    if (b.type === "search_result") results.push(b);
  }
  return { text: texts.join("\n"), results };
}

// ── structured output: a value that fits the JSON schema, chosen from the text where it can be
function fromSchema(schema, text, defs) {
  if (!schema) return null;
  if (schema.$ref) return fromSchema(defs?.[schema.$ref.split("/").pop()], text, defs);
  if ("const" in schema) return schema.const;
  if (schema.enum) {
    let best = schema.enum[0];
    let score = -1;
    for (const e of schema.enum) {
      const s = typeof e === "string" ? overlap(e, text) : 0;
      if (s > score) [best, score] = [e, s];
    }
    return best;
  }
  const options = schema.anyOf ?? schema.oneOf;
  if (options) return fromSchema(options.find((o) => o.type !== "null") ?? options[0], text, defs);
  const type = Array.isArray(schema.type) ? schema.type.find((t) => t !== "null") : schema.type;
  if (type === "object") {
    const out = {};
    for (const [k, sub] of Object.entries(schema.properties ?? {})) out[k] = fromSchema(sub, `${k} ${text}`, defs);
    return out;
  }
  if (type === "array") {
    const n = Math.max(1, schema.minItems ?? 1);
    return Array.from({ length: n }, () => fromSchema(schema.items, text, defs));
  }
  if (type === "number" || type === "integer") {
    const lo = schema.minimum ?? 0;
    const hi = schema.maximum ?? 1;
    const v = Math.min(hi, Math.max(lo, 0.8));
    return type === "integer" ? Math.round(v) : v;
  }
  if (type === "boolean") return false;
  const first =
    String(text)
      .split(/(?<=[.!?])\s|\n/)[0]
      ?.trim() || "Stand-in text";
  const s = `Stand-in: ${first}`;
  return schema.maxLength ? s.slice(0, schema.maxLength) : s;
}

// ── answers
/** Text blocks for the reply: cited ones when search results were given. */
function answerBlocks(body) {
  const { text, results } = userParts(body);
  if (results.length) {
    const ranked = results
      .map((r, i) => ({ r, i, score: overlap(text, r.title + " " + r.content.map((c) => c.text).join(" ")) }))
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 2);
    if (!ranked.length) return [{ type: "text", text: "NOT COVERED: the sources don't answer this." }];
    const blocks = [{ type: "text", text: "Here's what the docs say:\n\n" }];
    ranked.forEach(({ r, i }, n) => {
      const cited = r.content[0]?.text ?? "";
      blocks.push({
        type: "text",
        text: `${n + 1}. ${cited.split(/(?<=[.!?])\s/)[0]}\n`,
        citations: [
          {
            type: "search_result_location",
            search_result_index: i,
            source: r.source,
            title: r.title,
            cited_text: cited,
            start_block_index: 0,
            end_block_index: 1,
          },
        ],
      });
    });
    return blocks;
  }
  const format = body.output_config?.format;
  if (format?.type === "json_schema")
    return [{ type: "text", text: JSON.stringify(fromSchema(format.schema, text, format.schema.$defs)) }];
  return [{ type: "text", text: `Stand-in reply: ${text.slice(0, 300)}` }];
}

function message(body) {
  const { text } = userParts(body);
  const refused = text.includes("[[refuse]]");
  const content = refused ? [] : answerBlocks(body);
  const inChars = JSON.stringify(body.messages ?? "").length + JSON.stringify(body.system ?? "").length;
  const outChars = content.reduce((n, b) => n + b.text.length, 0);
  return {
    id: `msg_standin_${randomUUID().slice(0, 8)}`,
    type: "message",
    role: "assistant",
    model: body.model,
    content,
    stop_reason: refused ? "refusal" : "end_turn",
    stop_sequence: null,
    usage: {
      input_tokens: tokens("x".repeat(inChars)),
      output_tokens: refused ? 0 : tokens("x".repeat(outChars)),
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 0,
    },
  };
}

// ── HTTP
function send(res, status, body, headers = {}) {
  res.writeHead(status, { "content-type": "application/json", "request-id": `req_standin_${Date.now()}`, ...headers });
  res.end(JSON.stringify(body));
}
const anthropicError = (res, status, type, msg) => send(res, status, { type: "error", error: { type, message: msg } });

function stream(res, msg) {
  res.writeHead(200, {
    "content-type": "text/event-stream",
    "cache-control": "no-cache",
    "request-id": `req_standin_${Date.now()}`,
  });
  const ev = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  ev("message_start", { message: { ...msg, content: [], usage: { ...msg.usage, output_tokens: 1 } } });
  msg.content.forEach((b, index) => {
    ev("content_block_start", {
      index,
      content_block: { type: "text", text: "", ...(b.citations ? { citations: [] } : {}) },
    });
    for (const citation of b.citations ?? [])
      ev("content_block_delta", { index, delta: { type: "citations_delta", citation } });
    for (let i = 0; i < b.text.length; i += 24)
      ev("content_block_delta", { index, delta: { type: "text_delta", text: b.text.slice(i, i + 24) } });
    ev("content_block_stop", { index });
  });
  ev("message_delta", {
    delta: { stop_reason: msg.stop_reason, stop_sequence: null },
    usage: { output_tokens: msg.usage.output_tokens },
  });
  ev("message_stop", {});
  res.end();
}

createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  let raw = "";
  for await (const c of req) raw += c;
  const body = raw ? JSON.parse(raw) : {};

  if (url.pathname === "/healthz") return send(res, 200, { ok: true });
  if (url.pathname === "/_test/requests") return send(res, 200, received);
  if (url.pathname === "/_test/reset") {
    received = [];
    failures = [];
    return send(res, 200, { ok: true });
  }
  if (url.pathname === "/_test/fail") {
    failures.push({ path: body.path, status: body.status ?? 500, times: body.times ?? 1 });
    return send(res, 200, { ok: true });
  }

  const fail = failures.find((f) => f.path === url.pathname && f.times > 0);
  if (fail) {
    fail.times--;
    received.push({ path: url.pathname, body, failed: fail.status });
    return url.pathname === "/v1/messages"
      ? anthropicError(res, fail.status, "api_error", "Injected failure")
      : send(res, fail.status, { detail: "Injected failure" });
  }

  if (url.pathname === "/v1/messages" && req.method === "POST") {
    // The SDK sends the key as "Authorization: Bearer …" (older clients: x-api-key).
    const bearer = (req.headers.authorization ?? "").replace(/^Bearer\s+/i, "");
    const key = req.headers["x-api-key"] ?? (bearer || undefined);
    received.push({ path: url.pathname, beta: req.headers["anthropic-beta"] ?? null, body });
    if (!key) return anthropicError(res, 401, "authentication_error", "an API key is required");
    if (key === "bad-key") return anthropicError(res, 401, "authentication_error", "invalid x-api-key");
    const msg = message(body);
    return body.stream ? stream(res, msg) : send(res, 200, msg);
  }

  if (url.pathname === "/v1/embeddings" && req.method === "POST") {
    const auth = req.headers.authorization ?? "";
    received.push({ path: url.pathname, body });
    if (!auth.startsWith("Bearer ") || auth === "Bearer bad-key")
      return send(res, 401, { detail: "Provided API key is invalid." });
    const input = Array.isArray(body.input) ? body.input : [body.input];
    const dims = body.output_dimension ?? DIMS;
    return send(
      res,
      200,
      {
        object: "list",
        data: input.map((t, index) => ({ object: "embedding", embedding: embedText(t, dims), index })),
        model: body.model,
        usage: { total_tokens: input.reduce((n, t) => n + tokens(t), 0) },
      },
      { "x-request-id": `voy_standin_${Date.now()}` },
    );
  }

  send(res, 404, { error: "not found" });
}).listen(PORT, () => console.log(`AI stand-in (Anthropic + Voyage) on http://localhost:${PORT}`));
