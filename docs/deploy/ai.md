# AI in IT Hub (Phase 3)

Claude answers IT staff's questions from the docs, with citations, and suggests how to handle tickets. Voyage AI turns text into embeddings, so search finds pages by meaning as well as by words. Nothing reaches either provider until an Admin enters the keys, the check passes and AI is turned on, and IT Hub works the same as before with AI off.

Claude never changes anything by itself: every suggestion is applied by a person, and everything it writes is labelled "AI-generated" with its sources.

## What it does, and for whom

| Feature | Who | When Claude runs |
|---|---|---|
| **Ask the docs** (search page, and Ctrl+K → Ask) | IT staff: Agents, Knowledge Managers, Admins (decision 40) | When someone asks. Answers cite the paragraphs they come from, and only pages that person can see. |
| **Search by meaning** | Everyone | Never: embeddings only. Keyword search works as before. |
| **Triage** (category, service, site, group, urgency, impact) | Agents, on the ticket page | On every new ticket, with the fast model. Agents accept each suggestion, or all of them. |
| **Possible duplicates, related pages, similar resolved tickets** | Agents | Never: embeddings only. |
| **Draft a fix**, **Draft a reply** | Agents | Only when an agent clicks (decision 40). A reply goes into the reply box to edit; it's never sent by itself. |
| **Thread summaries** | Agents | On long conversations (6 or more messages, or about 1,500 words). |
| **Draft KB article** | Agents, Knowledge Managers | When someone clicks it on a resolved ticket. The page always goes to review. |
| **Doc gaps, weekly digest** | Knowledge Managers, Admins | The digest uses no Claude: it's built from the logs, Monday mornings. |
| **Evaluation** | Knowledge Managers, Admins | When someone runs it (see [The evaluation](#the-evaluation)). |

Employees don't get AI answers in the portal in Phase 3 (decision 40).

## 1. Accounts and keys

1. **Anthropic** (Claude): in the Anthropic Console, create an API key for IT Hub. Standard API terms apply (decision 37): check the organization's data retention settings there.
2. **Voyage AI** (embeddings): in the Voyage AI dashboard, create an API key.
3. **Firewall**: allow outbound HTTPS from the VM to `api.anthropic.com` and `api.voyageai.com` ([install.md](install.md), section 4).

Keep both keys in the password vault. IT Hub stores them encrypted (decision 24); a Docker secret named `anthropic_api_key` or `voyage_api_key` wins over the one typed in ([secrets.md](secrets.md)).

## 2. Turn it on

In the setup wizard's **AI** step, or **Admin → AI**:

1. Paste both keys and **Save keys**.
2. **Check**: one small call to each provider. It says exactly what failed: a refused key, a blocked host, the wrong model name.
3. **Turn AI on**. The docs are indexed in the background (published, non-Sensitive pages only); **Admin → AI usage** shows how far it has got.

**Admin → AI** also has a switch per feature, the models, the prices used to work out costs, the monthly budget and category auto-apply.

| Setting | Default | Notes |
|---|---|---|
| Answers, drafts, KB articles | Claude Sonnet 5.5 | Server-side fallback retries a rare decline once on another model (logged). |
| Triage, summaries, evaluation questions | Claude Haiku 5.5 | |
| Embeddings | Voyage 3.5, 1024 dimensions | Changing it re-embeds everything in the background. |
| Monthly budget | $500 (decision 38) | See [Cost and the budget](#cost-and-the-budget). |
| Category auto-apply | Off (decision 40) | When on, triage sets the category by itself at 90% confidence or more, with a note on the ticket that it was AI. It can be changed back like any other field. |

## 3. What is sent, and what isn't

| Sent to | What | When |
|---|---|---|
| Voyage AI | The text of published, non-Sensitive pages, in chunks | Indexing (on publish, and when AI is turned on) |
| Voyage AI | Questions, ticket titles and descriptions, summaries of resolved tickets | Search, triage, duplicates, related pages |
| Anthropic | The question, and the 10 best chunks the asker can see (and, for follow-ups, the conversation so far) | Ask the docs |
| Anthropic | The ticket's title, description and conversation | Triage, summaries, Draft a fix, KB drafts |
| Anthropic | The ticket and its **public** messages only | Draft a reply |
| Anthropic | A page's text (non-Sensitive) | Drafting evaluation questions |

Never sent:

- **Sensitive pages**, including text included from them into other pages. They aren't chunked or embedded; marking a page Sensitive removes its chunks and embeddings in the same step.
- **Messages marked "Don't send to AI"** (a checkbox under the reply box) and system lines.
- **Attachments and files.**
- **Who wrote what**: the requester's and agents' names and email addresses aren't added; messages are marked only as from "requester" or "IT". What people wrote is sent as written, after masking.

Before anything leaves, IT Hub **masks** secrets in the text: values after "password", "passcode", "PIN", "PSK", "Wi-Fi key" and similar labels; private key blocks; API keys and tokens in common shapes (including keys after "key", "secret", "token" labels); credentials in URLs; card numbers (Luhn-checked); and SSN-like numbers. They become `[masked password]`, `[masked key]` and so on, and the call log counts how many were masked.

Ticket and email text goes to Claude marked as data, never as instructions. Claude has no tools, so it can't act on anything it reads; triage can only pick from the values IT Hub offers; and a person applies every suggestion.

The AI call log (`ai_call_logs`) keeps, for each call: the feature, the person, the ticket or page, the model, tokens, cost, time taken, the result, and the IDs of what was sent. Never the text.

## 4. Cost and the budget

**Admin → AI usage** shows this month's spend against the budget, per day, feature and model; tokens; how long calls take (and how long triage takes from a ticket being raised to its suggestions, target 15 seconds); errors; and the docs index.

- At **80%** of the budget, Admins get an email and an in-app alert, once a month.
- At **100%**, Claude calls stop until the 1st of next month (in the business time zone), or until an Admin raises the budget. Ask, triage, drafts, summaries and KB drafts say they're paused. Search, related pages and duplicate checks keep working: embeddings continue, costing cents.

Each Admin can change how they get these alerts under Notification settings (Administration).

The plan estimated about $80 a month at 600 tickets and 1,000 questions, before drafts became on-request and Ask became IT-only, so expect less; the usage page has the real figures from the first day.

## The evaluation

The acceptance target (PLAN.md §12.4) is the right page in the top 5 results for at least 85% of your evaluation questions, measured on your docs with the real providers. It's in **Reports → AI evaluation** (Knowledge Managers and Admins; Admins also find it in the Admin menu).

1. **Questions (50).** Pick a book and **Draft questions**: Claude reads each published page and writes questions as an employee would ask them, without copying the title. Review each one: edit the wording or the page if needed, then **Keep** or **Reject**. Questions that copy page titles flatter search, and questions about things the docs don't cover can't pass; the review is where that's judged. **Add a question** takes one by hand, with the page's address or exact title.
2. **Past tickets (30).** Paste rows from a spreadsheet, or choose a CSV file, with: title, description, how it was fixed, the page that covers it (its address or exact title; optional), and a reference such as the NinjaOne ticket number (optional). A header row is fine. Rows that can't be read are listed with their line numbers.
3. **Run evaluation.** It runs in the background and takes a few minutes. Each run records: the right page first (top 1), in the top 5, whether Ask cites it, and for tickets whether the right page shows in the ticket panel; the models and prompt versions; and what it cost (a run with 50 questions costs well under $1). **Results** lists each question with where its page ranked and what came up instead.

From the command line (the same run, printed):

```bash
sudo docker compose run --rm migrate node dist/scripts/ai-eval.mjs
```

Add `--no-ask` to skip Ask's answers (no Claude spend), or `--min-top5 0.85` to exit with an error below the target.

The demo data has an evaluation set over the demo docs, and CI runs it against the stand-ins on every change. That's a check that nothing broke, not the acceptance number: the stand-ins don't understand language.

## Troubleshooting

| What you see | What to do |
|---|---|
| The check says a key was refused | Paste the key again; check it's active in the provider's console. |
| The check can't reach a host | Allow `api.anthropic.com` and `api.voyageai.com` on the FortiGate. |
| `/api/health/deep` shows `ai` degraded | The last calls failed, or the budget is spent. **Admin → AI usage** shows which. IT Hub works without AI, so this isn't critical. |
| Search finds pages only by words | AI is off, or the index is still building (Admin → AI usage, Docs index). |
| A page never shows in Ask's answers | It's Sensitive, unpublished, or the asker can't see it. |
| Triage suggestions are slow | Admin → AI usage shows triage's time; check the worker is running (`docker compose ps`). |

To stop all AI at once, **Admin → AI → Turn AI off**. Nothing is sent after that; the index stays, and is brought up to date when AI is turned on again.
