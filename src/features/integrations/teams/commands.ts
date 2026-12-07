import { parseTicketKey } from "@/features/tickets/state-machines";
import { plain } from "./cards";

/**
 * What a message to the bot asks for (PLAN.md §13.1 D), and the bot's help. Plain functions, so
 * they're unit tested.
 */

const first = (name: string) => name.trim().split(/\s+/)[0] || name;

export function helpText(name: string): string {
  return [
    `Hi ${plain(first(name))}. Tell me what's wrong in a sentence or two (paste a screenshot if it helps). I'll look for a help article and, if that doesn't do it, open a ticket with IT for you.`,
    "",
    "You can also type:",
    "- **status INC-000123**: where a ticket is up to",
    "- **mytickets**: your open tickets",
  ].join("\n");
}

export type Command =
  | { kind: "new"; text: string }
  | { kind: "status"; key: string }
  | { kind: "mytickets" }
  | { kind: "help" }
  | { kind: "hello" }
  | { kind: "thanks" };

/**
 * What a message asks for. The manifest's commands (`new`, `status`, `mytickets`) work with or
 * without a slash; anything else is a new ticket in the person's words (so "new starter needs a
 * laptop" stays whole: only a bare `new` or `/new …` is the command).
 */
export function parseCommand(raw: string): Command {
  const text = raw.trim();
  const slash = /^\/(new|status|mytickets|help)\b[:\s]*/i.exec(text);
  const bare = /^(status|mytickets|my tickets)\b[:\s]*/i.exec(text);
  const m = slash ?? bare;
  if (m) {
    const rest = text.slice(m[0].length).trim();
    switch (m[1]!.toLowerCase()) {
      case "new":
        return { kind: "new", text: rest };
      case "status":
        return rest ? { kind: "status", key: rest } : { kind: "mytickets" };
      case "help":
        return { kind: "help" };
      default:
        return { kind: "mytickets" };
    }
  }
  if (/^(new|help|\?)$/i.test(text)) return text.toLowerCase() === "new" ? { kind: "new", text: "" } : { kind: "help" };
  if (parseTicketKey(text) && /^[a-z]{2,5}-?\d{1,9}$/i.test(text)) return { kind: "status", key: text };
  if (/^(hi|hello|hey|hiya|good (morning|afternoon|evening))[\s!.,]*$/i.test(text)) return { kind: "hello" };
  if (/^(thanks|thank you|thanks a lot|thx|ty|cheers)[\s!.,]*$/i.test(text)) return { kind: "thanks" };
  return { kind: "new", text };
}

/** The message's text: Teams can send HTML (formatting, a pasted picture) and entities. */
export function messageText(text: string | undefined): string {
  let t = text ?? "";
  if (/<[a-z/][^>]*>/i.test(t))
    t = t
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/(p|div|li)>/gi, "\n")
      .replace(/<[^>]+>/g, "");
  return t
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
