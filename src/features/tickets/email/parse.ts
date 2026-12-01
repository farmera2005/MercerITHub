import { JSDOM } from "jsdom";
import { TYPE_PREFIX } from "../state-machines";

/**
 * Email intake and outgoing mail, the pure parts (PLAN.md §10.2 "Email intake"): the ticket key in
 * a subject, Message-ID lists, which messages to skip, cutting quoted history and signatures,
 * and the MIME for outgoing mail. No database, no Graph: unit tested against real samples.
 */

export interface Header {
  name: string;
  value: string;
}

// ─────────────────────────────────────────────── Subjects and Message-IDs

const PREFIXES = Object.values(TYPE_PREFIX).join("|");
const KEY_IN_SUBJECT = new RegExp(`\\[(${PREFIXES})-(\\d{1,9})\\]`, "i");

/** "[INC-000123]" in a subject → "INC-000123". */
export function ticketKeyInSubject(subject: string): string | null {
  const m = KEY_IN_SUBJECT.exec(subject);
  return m ? `${m[1]!.toUpperCase()}-${m[2]!.padStart(6, "0")}` : null;
}

/** The subject of mail about a ticket: the key in brackets, once ("Re: [INC-000123] Printer jammed"). */
export function subjectFor(key: string, title: string, opts: { reply?: boolean } = {}): string {
  const clean = title.replace(KEY_IN_SUBJECT, "").replace(/\s+/g, " ").trim();
  return `${opts.reply ? "Re: " : ""}[${key}] ${clean}`.slice(0, 250);
}

/** The subject without "Re:", "FW:" and the key, for a new ticket's title. */
export function titleFromSubject(subject: string): string {
  let s = subject.replace(KEY_IN_SUBJECT, " ");
  for (;;) {
    const next = s.replace(/^\s*(re|fw|fwd|aw|sv|wg|tr|rv)\s*(\[\d+\])?\s*:\s*/i, "");
    if (next === s) break;
    s = next;
  }
  return s.replace(/\s+/g, " ").trim().slice(0, 200) || "(no subject)";
}

/** The `<id>` tokens of an In-Reply-To or References header. */
export function messageIds(value: string | null | undefined): string[] {
  return [...(value ?? "").matchAll(/<[^<>\s]+>/g)].map((m) => m[0]);
}

export function header(headers: readonly Header[], name: string): string | null {
  const lower = name.toLowerCase();
  return headers.find((h) => h.name.toLowerCase() === lower)?.value ?? null;
}

/** The domain part of an address, lower-case. */
export const domainOf = (address: string) => address.split("@").pop()!.trim().toLowerCase();

// ─────────────────────────────────────────────── What to skip

/** Our outgoing mail carries this header, so a copy coming back is never a new ticket. */
export const OWN_HEADER = "X-ITHub";

export type SkipStatus = "IGNORED_AUTO_REPLY" | "IGNORED_BOUNCE" | "IGNORED_LOOP";

const AUTO_SUBJECT =
  /^\s*(automatic reply|auto(matic)?[- ]?(reply|response)|out of (the )?office|autosvar|abwesenheitsnotiz|r[ée]ponse automatique|respuesta autom[áa]tica)\b/i;
const BOUNCE_SUBJECT =
  /^\s*(undeliverable|undelivered mail|delivery status notification|delivery has failed|mail delivery (failed|subsystem)|returned mail|failure notice|non[- ]?delivery)/i;

/**
 * Why a message must not become a ticket or a reply, or null. Auto-replies, bounces, mail from
 * the help desk mailbox itself and our own mail coming back (decision: loop protection).
 */
export function skipReason(
  msg: { from: string; subject: string; headers: readonly Header[] },
  mailbox: string,
): { status: SkipStatus; reason: string } | null {
  const from = msg.from.toLowerCase();
  if (from === mailbox.toLowerCase())
    return { status: "IGNORED_LOOP", reason: "Sent by the help desk mailbox itself." };
  if (header(msg.headers, OWN_HEADER)) return { status: "IGNORED_LOOP", reason: "One of IT Hub's own emails." };

  const contentType = header(msg.headers, "Content-Type") ?? "";
  if (
    /^(mailer-daemon|postmaster|microsoftexchange[0-9a-f]*)@/i.test(from) ||
    /report-type\s*=\s*"?delivery-status/i.test(contentType) ||
    BOUNCE_SUBJECT.test(msg.subject)
  ) {
    return { status: "IGNORED_BOUNCE", reason: "A delivery failure report." };
  }

  const autoSubmitted = header(msg.headers, "Auto-Submitted");
  const suppress = header(msg.headers, "X-Auto-Response-Suppress") ?? "";
  const precedence = (header(msg.headers, "Precedence") ?? "").toLowerCase();
  if (
    (autoSubmitted && autoSubmitted.toLowerCase() !== "no") ||
    /\b(all|oof|autoreply)\b/i.test(suppress) ||
    header(msg.headers, "X-Autoreply") ||
    header(msg.headers, "X-Autorespond") ||
    precedence === "auto_reply" ||
    precedence === "junk" ||
    AUTO_SUBJECT.test(msg.subject)
  ) {
    return { status: "IGNORED_AUTO_REPLY", reason: "An automatic reply (out of office or similar)." };
  }
  return null;
}

// ─────────────────────────────────────────────── Cutting quoted history and signatures

/** "On Mon, Dec 1, 2026 at 9:14 AM IT Help Desk <helpdesk@…> wrote:" (Gmail, Apple Mail, Thunderbird). */
const ON_WROTE = /^\s*On\s[\s\S]{5,300}?\swrote:\s*$/;
const ORIGINAL_MESSAGE = /^\s*-{2,}\s*(Original Message|Forwarded message)\s*-{2,}\s*$/i;
const MOBILE_FOOTER =
  /^\s*(Sent from my (iPhone|iPad|Android|mobile device|Samsung|Galaxy)|Sent from Outlook for (iOS|Android)|Get Outlook for (iOS|Android))\b.{0,40}$/i;

/** Elements that start quoted history: everything from them on is cut. */
const QUOTE_SELECTORS = [
  "#appendonsend", // Outlook on the web / new Outlook
  "#divRplyFwdMsg",
  "#x_divRplyFwdMsg",
  "div.gmail_quote", // Gmail
  "blockquote.gmail_quote",
  "blockquote[type=cite]", // Apple Mail, Thunderbird
  "div.moz-cite-prefix",
  "div.yahoo_quoted",
];

/** Signatures: removed where they are. */
const SIGNATURE_SELECTORS = [
  "#Signature",
  "#x_Signature",
  "[id^=ms-outlook-mobile-signature]",
  ".gmail_signature",
  ".gmail_signature_prefix",
  "div.moz-signature",
];

function cutFrom(start: Node, body: Node) {
  let n: Node = start;
  let first = true;
  while (n !== body && n.parentNode) {
    const parent: Node = n.parentNode;
    let next = n.nextSibling;
    while (next) {
      const after = next.nextSibling;
      parent.removeChild(next);
      next = after;
    }
    if (first) parent.removeChild(n);
    first = false;
    n = parent;
  }
}

/** The Outlook desktop reply header: a bordered block whose text starts "From: … Sent: …". */
function isOutlookHeaderBlock(el: Element): boolean {
  const style = (el.getAttribute("style") ?? "").replace(/\s+/g, "").toLowerCase();
  if (!/border-top:solid#(e1e1e1|b5c4df)/.test(style)) return false;
  return /^\s*From:/.test(el.textContent ?? "");
}

/** A block that is just an Outlook-style "From: … Sent:/Date: … Subject: …" header. */
function isFromSentBlock(el: Element): boolean {
  const t = el.textContent ?? "";
  return t.length < 1500 && /^\s*From:\s/.test(t) && /\b(Sent|Date):\s/.test(t) && /\bSubject:\s/.test(t);
}

function trimTrailingEmpties(el: Element) {
  for (let last = el.lastChild; last; last = el.lastChild) {
    if (last.nodeType === 3 && !(last.textContent ?? "").replace(/\u00a0/g, " ").trim()) {
      last.remove();
    } else if (last.nodeType === 1) {
      const child = last as Element;
      if (child.tagName === "BR" || child.tagName === "HR") child.remove();
      else if (
        child.tagName !== "IMG" &&
        !child.querySelector("img") &&
        !(child.textContent ?? "").replace(/\u00a0/g, " ").trim()
      )
        child.remove();
      else {
        trimTrailingEmpties(child);
        break;
      }
    } else break;
  }
}

/**
 * The new part of an email: quoted history (Outlook, Gmail, Apple Mail, plain "On … wrote:" and
 * "-----Original Message-----" lines, a trailing run of "> " lines) and signatures cut off.
 * `cut` says whether anything was removed, so the ticket can offer the full original.
 */
export function cleanEmailHtml(html: string): { html: string; cut: boolean } {
  const dom = new JSDOM(`<body>${html}</body>`);
  const doc = dom.window.document;
  const body = doc.body;
  const before = body.innerHTML;

  for (const el of body.querySelectorAll(SIGNATURE_SELECTORS.join(","))) el.remove();

  // The earliest start of quoted history, in document order.
  const candidates: Node[] = [...body.querySelectorAll(QUOTE_SELECTORS.join(","))];
  for (const el of body.querySelectorAll("div, p, span, font")) {
    if (isOutlookHeaderBlock(el)) candidates.push(el);
    else if ((el.textContent ?? "").length < 400 && ON_WROTE.test(el.textContent ?? "")) candidates.push(el);
    else if (el.children.length === 0 && isFromSentBlock(el)) candidates.push(el);
  }
  const walker = doc.createTreeWalker(body, dom.window.NodeFilter.SHOW_TEXT);
  const texts: Text[] = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) texts.push(n as Text);
  texts.forEach((t, i) => {
    const s = t.textContent ?? "";
    if (ORIGINAL_MESSAGE.test(s) || ON_WROTE.test(s)) candidates.push(t);
    // Plain text quoting: from the first "> " line, if every later line is quoted too.
    else if (
      /^\s*>/.test(s) &&
      texts.slice(i + 1).every((x) => !(x.textContent ?? "").trim() || /^\s*>/.test(x.textContent!))
    )
      candidates.push(t);
    // Plain "From: …" then "Sent:" on the next lines (Outlook in plain text).
    else if (
      /^\s*From:\s\S/.test(s) &&
      texts.slice(i + 1, i + 4).some((x) => /^\s*(Sent|Date):\s/.test(x.textContent ?? ""))
    )
      candidates.push(t);
    // The RFC 3676 signature delimiter, "-- " on a line of its own.
    else if (s === "-- " || s === "--\u00a0") candidates.push(t);
  });
  const first = candidates
    .filter((n) => body.contains(n))
    .sort((a, b) => (a.compareDocumentPosition(b) & dom.window.Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1))[0];
  if (first) cutFrom(first, body);

  // "Sent from my iPhone" and similar.
  for (const el of [...body.querySelectorAll("div, p, span")].reverse()) {
    if (el.children.length === 0 && MOBILE_FOOTER.test(el.textContent ?? "")) el.remove();
  }
  for (const t of texts) if (body.contains(t) && MOBILE_FOOTER.test(t.textContent ?? "")) t.remove();

  trimTrailingEmpties(body);
  const out = body.innerHTML.trim();
  // Never cut everything: a reply that is only a quote (a forward) keeps its full text.
  if (!body.textContent?.trim() && !body.querySelector("img")) return { html: before.trim(), cut: false };
  return { html: out, cut: out !== before.trim() };
}

/** Plain text (a text-only email) as HTML paragraphs. */
export function textToHtml(text: string): string {
  const esc = (s: string) =>
    s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
  return text
    .replace(/\r\n/g, "\n")
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => `<p>${esc(p).replace(/\n/g, "<br>")}</p>`)
    .join("");
}

// ─────────────────────────────────────────────── Outgoing mail (MIME)

export interface OutgoingMail {
  from: { name: string; address: string };
  to: Array<{ name?: string | null; address: string }>;
  cc?: Array<{ name?: string | null; address: string }>;
  subject: string;
  html: string;
  text: string;
  /** Our own Message-ID, "<…@…>", stored so replies thread back. */
  messageId: string;
  inReplyTo?: string | null;
  references?: string[];
  date?: Date;
}

const needsEncoding = (s: string) => /[^\x20-\x7e]/.test(s);
/** RFC 2047 encoded-word for non-ASCII header text. */
const encodeWord = (s: string) => (needsEncoding(s) ? `=?UTF-8?B?${Buffer.from(s, "utf8").toString("base64")}?=` : s);
const address = (a: { name?: string | null; address: string }) => {
  if (!a.name) return a.address;
  const name = needsEncoding(a.name) ? encodeWord(a.name) : `"${a.name.replace(/["\\]/g, "")}"`;
  return `${name} <${a.address}>`;
};
const base64Lines = (s: string) =>
  Buffer.from(s, "utf8")
    .toString("base64")
    .replace(/.{1,76}/g, "$&\r\n")
    .trimEnd();

/**
 * The MIME message for Graph's sendMail (sent as base64 MIME, so our own Message-ID,
 * In-Reply-To and References go out as written). Marked with our header and as automatic, so
 * out-of-office replies aren't sent back and our copy is never taken in again.
 */
export function buildMime(m: OutgoingMail): string {
  const boundary = `ithub-${m.messageId.replace(/[^a-zA-Z0-9]/g, "").slice(0, 40)}`;
  const lines = [
    `From: ${address(m.from)}`,
    `To: ${m.to.map(address).join(", ")}`,
    ...(m.cc?.length ? [`Cc: ${m.cc.map(address).join(", ")}`] : []),
    `Subject: ${encodeWord(m.subject)}`,
    `Date: ${(m.date ?? new Date()).toUTCString().replace("GMT", "+0000")}`,
    `Message-ID: ${m.messageId}`,
    ...(m.inReplyTo ? [`In-Reply-To: ${m.inReplyTo}`] : []),
    ...(m.references?.length ? [`References: ${m.references.join(" ")}`] : []),
    `${OWN_HEADER}: 1`,
    "X-Auto-Response-Suppress: All",
    "MIME-Version: 1.0",
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    "",
    `--${boundary}`,
    "Content-Type: text/plain; charset=utf-8",
    "Content-Transfer-Encoding: base64",
    "",
    base64Lines(m.text),
    `--${boundary}`,
    "Content-Type: text/html; charset=utf-8",
    "Content-Transfer-Encoding: base64",
    "",
    base64Lines(m.html),
    `--${boundary}--`,
    "",
  ];
  return lines.join("\r\n");
}
