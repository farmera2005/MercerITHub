/**
 * Masks secrets in text before it goes to an AI provider (PLAN.md §12.1 G, decision 37):
 * passwords given with a label, private keys, API keys and tokens by their shape or label,
 * credentials in URLs, card numbers (Luhn-checked) and SSN-like numbers. Pure; used on doc
 * chunks at indexing time, on ticket text, and on questions.
 *
 * It's the second line of defence: credentials belong on Sensitive pages, which are never sent.
 * It errs towards keeping ordinary IT text readable ("my password is not working" stays).
 */

export type MaskKind = "password" | "private key" | "key" | "card number" | "SSN";

export interface Masked {
  text: string;
  count: number;
  kinds: MaskKind[];
}

const tag = (kind: MaskKind) => `[masked ${kind}]`;

/** Words that follow "password:" in ordinary sentences, not passwords. */
const NOT_A_PASSWORD = new Set([
  "reset",
  "resets",
  "expired",
  "expires",
  "expiring",
  "changed",
  "change",
  "required",
  "needed",
  "incorrect",
  "wrong",
  "invalid",
  "locked",
  "unknown",
  "none",
  "n/a",
  "na",
  "blank",
  "empty",
  "same",
  "see",
  "ask",
  "provided",
  "sent",
  "set",
  "updated",
  "forgotten",
  "forgot",
  "the",
  "a",
  "your",
  "their",
  "his",
  "her",
  "my",
  "our",
  "is",
  "was",
  "in",
  "on",
  "stored",
  "saved",
]);

/** A value that looks like a password when someone writes "password is X" (not "is not working"). */
const passwordLike = (v: string) => v.length >= 6 && /[0-9!@#$%^&*()_+=[\]{}|\\;:'",.<>/?~`-]/.test(v);

function luhn(digits: string): boolean {
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (double) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    double = !double;
  }
  return sum % 10 === 0;
}

const LABEL = String.raw`pass(?:word|wd|phrase|code)?|pwd|pw|psk|pin|wpa2?\s+key|wi-?fi\s+key|secret`;

const RULES: Array<{ kind: MaskKind; re: RegExp; replace: (m: string, ...g: string[]) => string | null }> = [
  // PEM private keys (whole block).
  {
    kind: "private key",
    re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    replace: () => tag("private key"),
  },
  // Credentials in URLs: scheme://user:password@host
  {
    kind: "password",
    re: /\b([a-z][a-z0-9+.-]*:\/\/[^\s:@/]+:)([^\s@/]+)(@)/gi,
    replace: (_m, pre, _pw, at) => `${pre}${tag("password")}${at}`,
  },
  // Known token shapes.
  {
    kind: "key",
    re: /\b(?:sk-ant-[A-Za-z0-9_-]{20,}|sk-[A-Za-z0-9]{32,}|(?:AKIA|ASIA)[0-9A-Z]{16}|gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}|xox[abprs]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{35}|[rs]k_(?:live|test)_[0-9A-Za-z]{16,}|ith_[A-Za-z0-9]+_[A-Za-z0-9_-]{16,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})/g,
    replace: () => tag("key"),
  },
  // Labelled keys and secrets: "api key: …", "client secret = …", "Bearer …", "AccountKey=…".
  {
    kind: "key",
    re: /\b(api[ _-]?key|client[ _-]?secret|access[ _-]?key|secret[ _-]?key|account[ _-]?key|shared[ _-]?access[ _-]?key|auth[ _-]?token|access[ _-]?token|token|bearer|sas)(\s*[:=]\s*|\s+)(["']?)([A-Za-z0-9+/_=.~-]{16,})\3/gi,
    replace: (_m, label, sep, q) => `${label}${sep}${q}${tag("key")}${q}`,
  },
  // Labelled passwords: "password: X", "pwd=X;", "Password is 'X'", "pw - X".
  {
    kind: "password",
    re: new RegExp(String.raw`\b(${LABEL})(\s*(?:[:=]|-|\bis\b|\bwas\b|\bof\b)\s*)(["'\`]?)([^\s;'"\`]+)\3`, "gi"),
    replace: (m, label, sep, q, value) => {
      const v = value.replace(/[.,)]+$/, "");
      const word = /\bis\b|\bwas\b|\bof\b/i.test(sep);
      if (!v || v.startsWith("[masked") || NOT_A_PASSWORD.has(v.toLowerCase())) return null; // already masked
      if (word && !q && !passwordLike(v)) return null; // "password is not working"
      if (!word && !q && /^[a-z]+$/.test(v) && v.length < 4) return null;
      return `${label}${sep}${q}${tag("password")}${q}${value.slice(v.length)}`;
    },
  },
  // SSN-like numbers (dashed form only; bare 9-digit numbers are too often something else).
  {
    kind: "SSN",
    re: /\b(?!000|666|9\d\d)\d{3}-(?!00)\d{2}-(?!0000)\d{4}\b/g,
    replace: () => tag("SSN"),
  },
  // Card numbers: 13 to 19 digits, spaces or dashes allowed, Luhn-valid.
  {
    kind: "card number",
    re: /\b\d(?:[ -]?\d){12,18}\b/g,
    replace: (m) => {
      const digits = m.replace(/[ -]/g, "");
      return digits.length >= 13 && digits.length <= 19 && luhn(digits) ? tag("card number") : null;
    },
  },
];

export function maskSecrets(input: string): Masked {
  let text = input;
  let count = 0;
  const kinds = new Set<MaskKind>();
  for (const rule of RULES) {
    text = text.replace(rule.re, (...args: unknown[]) => {
      // (match, ...groups, offset, input): the rules use no named groups.
      const m = args[0] as string;
      const groups = args.slice(1, -2).map((g) => (typeof g === "string" ? g : ""));
      const out = rule.replace(m, ...groups);
      if (out === null) return m;
      count++;
      kinds.add(rule.kind);
      return out;
    });
  }
  return { text, count, kinds: [...kinds] };
}
