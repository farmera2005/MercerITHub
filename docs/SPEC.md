# Mercer Landmark IT Hub — Product Specification

> Original spec from the project owner, saved verbatim on 2026-11-30. Only Markdown headings and blank lines were added.
> Do not edit the requirements here. Later decisions and answers to the open items are in `docs/DECISIONS.md`, which wins where the two differ.

You are building "Mercer Landmark IT Hub": a self-hosted IT documentation wiki (BookStack-style) plus an ITIL 4-aligned service desk in one app. Claude answers questions from the docs and recommends fixes on tickets. The full spec is below.

## HOW TO WORK

1. Read the whole spec first. Before writing code, ask me any clarifying questions, especially about the OPEN ITEMS at the end.
2. Save this spec as docs/SPEC.md in the repo so later sessions can refer to it.
3. Write PLAN.md: repo layout, full Prisma schema, and a checklist for Phase 1 only. Wait for my approval.
4. Create CLAUDE.md with the CONVENTIONS section.
5. Build one phase at a time. Before saying a phase is done, run the tests and docker compose up, and check every acceptance criterion. Do not start the next phase until I confirm.

## DECISIONS ALREADY MADE

- Intake: employee self-service portal, email-to-ticket (M365 help desk mailbox), Microsoft Teams app, and IT-logged tickets (phone/walk-up). SolarWinds alerts also create incidents.
- ITSM scope v1: incidents, service requests, problems, changes. No asset/CMDB module in v1.
- Integrations v1: SolarWinds alerts to incidents, ADP onboarding/offboarding requests via API, BookStack import, CSV ticket import.
- AI: Claude API (Anthropic TypeScript SDK) for answers and recommendations; Voyage AI embeddings (Anthropic has no embedding model and recommends Voyage).
- Hosting: on-prem, Docker Compose, Node/TypeScript, Next.js, PostgreSQL with pgvector.
- Sign-in: Microsoft Entra ID (OIDC) SSO for everyone; one local break-glass admin.

## GOALS

1. IT staff find the right runbook in under 30 seconds, by keyword or plain-English question.
2. Every new ticket gets AI-suggested KB articles, similar past tickets and a draft fix within seconds.
3. Employees submit and track tickets from the portal, email or Teams.
4. Follow ITIL 4 practices without feeling heavy for a 3-5 person IT team.
5. Resolved tickets become KB articles in one click.

Non-goals v1: asset/CMDB, customer/member support, billing, native mobile apps (web UI must be responsive), multi-tenancy.

## ROLES (mapped from Entra ID security groups)

- Requester: every employee. Submit, view and comment on own tickets; read the Employee Help shelf; AI help limited to content they can see.
- Agent: IT staff. Work all tickets, internal notes, edit permitted docs, all AI features.
- Approver: approve/reject service requests and changes (from Teams, email link or portal).
- Knowledge Manager: approve KB drafts; manage shelves, books, templates, tags.
- Admin: settings, SLAs, categories, priority matrix, integrations, roles, AI settings, audit log.

## ARCHITECTURE AND STACK

One Next.js web app and one background worker sharing PostgreSQL, deployed with Docker Compose on an HQ Linux VM (start at 4 vCPU, 16 GB RAM, 200 GB disk). Email uses outbound polling, so only the Teams bot endpoint is reachable from the internet. Outbound HTTPS goes to Entra/Graph, the Claude API and Voyage AI.

- TypeScript strict, Node 22 LTS.
- Next.js App Router, React, Tailwind, shadcn/ui. Server components for reads; route handlers for the API.
- REST API at /api/v1 with an OpenAPI spec generated from zod schemas; scoped API tokens for integrations.
- PostgreSQL 16+ with pgvector and built-in full-text search (tsvector).
- Prisma for schema and migrations; raw SQL allowed for search and vector indexes.
- Worker container: BullMQ + Redis for email polling, embeddings, SLA timers, AI triage, notifications, imports.
- Editor: Tiptap (ProseMirror) WYSIWYG with a Markdown mode. Store ProseMirror JSON, rendered HTML and plain text.
- Files: MinIO (S3-compatible) on a Docker volume; ClamAV scanning.
- Auth: Auth.js with the Microsoft Entra ID provider; roles from group claims.
- Microsoft Graph app registration with Mail.ReadWrite and Mail.Send, restricted to the help desk mailbox by an Exchange application access policy.
- Teams: Microsoft Teams SDK for TypeScript (formerly Teams AI Library). Bot, Adaptive Cards and a personal tab.
- AI: provider wrapper so models are Admin settings, not hard-coded.
- Caddy reverse proxy for TLS; only /api/teams/messages is published publicly.

## CONVENTIONS (put in CLAUDE.md)

- Validate every input with zod; share schemas between UI, API and OpenAPI.
- All permission checks go through one can(user, action, resource) helper; never check roles inline.
- Every create/update/delete writes an audit event in the same transaction.
- Feature folders: /features/docs, /features/tickets, /features/ai, /features/integrations.
- Vitest for unit tests, Playwright for main flows. Seed script with realistic demo data (sites, docs, tickets).
- No secrets in the repo: .env.example only; production secrets via Docker secrets.

## DOCUMENTATION MODULE (BookStack model)

Structure: Shelf > Book > optional Chapter > Page. A book can sit on several shelves. Content lives only on pages.

- Drag-and-drop sorting; move chapters/pages across books. Left sidebar book tree; right sidebar TOC from headings.
- A stable anchor on every heading and paragraph, with a copy-link icon on hover.
- Breadcrumbs, recently viewed, recently updated, favorites.
- Seed shelves: Infrastructure, Network, Applications, Security, Runbooks & DR, Vendors & Contracts, Employee Help (visible to all staff).

Editing:

- WYSIWYG plus Markdown mode with live preview; paste images; drag-drop attachments.
- Headings, tables, code blocks with highlighting, callouts (info/warning/danger), checklists, collapsible sections, Mermaid diagrams.
- Page templates: runbook, how-to, vendor profile, system overview, known error.
- Page includes: embed a section of another page by reference.
- Draft autosave every 10 seconds; warn when someone else is editing.

Revisions: every save is a revision (author, time, optional summary); side-by-side diff of any two revisions; restore creates a new revision.

Permissions: global role permissions (view/create/edit/delete), overridable per shelf/book/chapter/page and inherited downward. Search and AI must apply the same filter. Pages can be marked Sensitive: never chunked, embedded or sent to any AI API, but keyword-searchable by permitted users.

Extras:

- Name/value tags (e.g. system: CompuWeigh, site: Celina) with tag browsing and filters.
- Owner and review date per page; stale-docs report and reminders to owners.
- Page status Draft > In review > Published.
- "Was this helpful?" feedback.
- Export page/chapter/book to PDF, Markdown or HTML; print view.
- Pages and tickets link both ways.

## TICKETING MODULE (ITIL 4)

Record types:

- Incident (INC): New > Assigned > In progress > Pending (user/vendor/change) > Resolved > Closed. Pending pauses the SLA. Auto-close 3 business days after Resolved; a reply in that window reopens it. A "Major incident" flag shows a portal banner and sends a Teams broadcast.
- Service request (REQ): New > Awaiting approval > Approved > Fulfilling > Fulfilled > Closed (or Rejected). Created from catalog items.
- Problem (PRB): New > Investigating > Known error > Resolved > Closed. Links many incidents; root cause and workaround fields; Known error publishes a KB page.
- Change (CHG): Draft > Assessment > Awaiting approval > Scheduled > Implementing > Review > Closed (or Rejected/Failed/Backed out). Types: Standard (pre-approved template), Normal, Emergency (post-implementation review required).

Priority = impact x urgency, editable in Admin. The requester sets urgency; the agent confirms impact.

- High impact (site, division or company-wide; harvest-critical system): urgency High=P1, Medium=P2, Low=P3
- Medium impact (department or several users): High=P2, Medium=P3, Low=P4
- Low impact (one user): High=P3, Medium=P4, Low=P5

Default SLAs (editable):

- P1: response 15 min, resolution 4 h, 24x7
- P2: 1 h / 8 business h
- P3: 4 business h / 3 business days
- P4: 1 business day / 5 business days
- P5: 2 business days / best effort

SLA engine:

- Business-hours calendars with holidays.
- A seasonal calendar (e.g. harvest) that extends hours and can raise impact for grain/agronomy site systems in defined date ranges.
- Warnings at 75%; breach alerts to the assignee and team lead; full SLA event history.

Ticket fields: number, type, title, description, requester, on-behalf-of, channel, division (Grain, Agronomy, Feed, Energy, Corporate), site, affected service (admin list: AgVantage, Email/M365, Network/Internet, Phones, Printers, site systems...), category > subcategory, impact, urgency, priority, assignment group, assignee, status, SLA due times, tags, links (parent/child, related, caused-by, duplicate-of, cites-KB), attachments, resolution code and notes (required to resolve), CSAT.

Agent experience:

- Queues (My tickets, Unassigned, Breaching soon, by group) with saved filters, bulk actions and keyboard shortcuts.
- Ticket page: conversation on the left with public replies and internal notes clearly colored; properties and the AI panel on the right.
- Canned responses and macros; @mentions; collision warning; optional time tracking.
- Merge duplicates; split a reply into a new ticket; create a problem from selected incidents.

Service catalog v1: new employee setup, employee departure, password/MFA reset, software request, hardware request, folder/system access, new site network setup.

- Each item has a form builder (text, select, user picker, date, site picker, attachment).
- Approval chain: manager from Entra, a named approver, or none.
- Fulfillment task checklists.

Change management:

- Fields: reason, risk (from a short questionnaire), impact, affected services/sites, implementation/test/backout plans, window.
- Change calendar with conflict warnings and blackout windows (e.g. harvest).
- CAB-lite approver group; approve/reject from Teams or email.

Requester portal: one "Describe your problem" search that shows AI answers and KB articles before the form; a simple form (what's wrong, urgency, site, attachments); My tickets with a status timeline; one-click CSAT on close.

Reports: backlog by age; volume by type/category/site/division; SLA compliance; mean time to respond and resolve; first-contact resolution; reopen rate; CSAT; top recurring issues; AI deflection and suggestion acceptance. CSV export on all reports; read-only Postgres views for Tableau.

## INTAKE CHANNELS

All create the same ticket record; updates go back on the channel used, plus the portal.

- Portal: Entra SSO. Count a deflection when a user clicks "This solved it" and doesn't open a ticket.
- Email:
  - The worker polls the mailbox via Graph delta query every 60 s. A new thread is a new ticket.
  - Match replies by [INC-001234] in the subject or by thread headers.
  - Strip signatures and quoted history; keep attachments; ignore auto-replies and bounces; prevent loops.
  - Unknown senders from outside the company domain go to a review queue.
- Teams:
  - The bot takes /new or plain chat; AI fills title, category and urgency for the user to confirm. Also /status and /mytickets.
  - Proactive Adaptive Card updates; approve/reject cards for approvers.
  - A personal tab embeds the portal.
- IT-logged: quick-create form with Entra requester lookup and a "resolved on first contact" checkbox.
- Notifications: email for all events; Teams chat for users who used Teams; Teams channel posts for P1/P2 and major incidents; in-app notification center; per-user preferences.

## AI FEATURES

Claude answers only from our docs and past tickets, cites the exact paragraph, and never acts on its own.

1. Indexing:
   - Chunk published pages at headings (about 300-800 tokens). Prefix each chunk with Shelf > Book > Chapter > Page > Heading and its tags.
   - Embed with Voyage voyage-3.5 (input_type document; query for searches). Store in pgvector with an HNSW index. Re-embed only changed chunks on publish (debounced).
   - Second corpus: resolved tickets (title, AI summary, resolution, category, service), indexed on close.
   - Sensitive pages are excluded.
2. Hybrid search:
   - Run Postgres full-text (websearch_to_tsquery; weights title > headings > body) and vector similarity in parallel. Merge with reciprocal rank fusion.
   - Apply the user's permission filter before anything is shown or sent to Claude.
   - Filters: shelf/book, tags, content type, date. Results show a snippet and jump to the paragraph anchor.
3. Ask the docs:
   - Top 8-12 permitted chunks go to Claude, which streams a short step-by-step answer with numbered citations linking to anchors.
   - If confidence is low, say the docs don't cover it and log the question to a Doc gaps report.
   - Requesters are limited to what they can see, plus a "Still need help?" button that opens a ticket pre-filled with the conversation.
4. Ticket triage (worker, on create):
   - Suggest category, subcategory, service, site, urgency/impact and assignment group, each with a confidence score. Agent accepts in one click; Admin may enable auto-apply for category only.
   - Flag likely duplicates and related open incidents (similar tickets in the last 24 h, same site or service).
   - One-paragraph summary of long threads.
5. Recommendations panel on every ticket:
   - Top KB pages and similar resolved tickets with how they were fixed.
   - A drafted fix with citations that states what it is unsure of.
   - A draft reply for the agent to edit. Never send automatically.
   - Helpful / Not helpful and "Used this" buttons.
   - "Re-run with my notes."
6. Knowledge from tickets:
   - "Draft KB article" on a resolved ticket or problem fills the Known Error template (Symptoms, Cause, Workaround, Resolution, Applies to) as a Draft for Knowledge Manager review.
   - Weekly digest: unanswered questions, recurring incidents without a problem record, often-cited pages past their review date.

Models and cost:

- Models are Admin settings. Defaults: claude-sonnet-5-5 for answers and recommendations, claude-haiku-5-5 for triage and summaries.
- Log every AI call (feature, user, ticket/page, model, tokens, cost, latency).
- Cost dashboard; a monthly budget cap that alerts, then falls back to search-only.

Guardrails:

- Ticket and email text is untrusted: wrap it as data in prompts and give the model no tools that change anything.
- Mask secrets before sending (passwords, keys, card and SSN-like numbers). Agents can mark a reply "do not send to AI".
- Label all AI output as AI-generated, with its sources.
- Evaluation set: 50 question-to-expected-page pairs plus 30 historical tickets with known fixes. A script measures retrieval hit rate and citation accuracy; run it before any prompt or model change.

## INTEGRATIONS (one versioned REST API, scoped tokens)

- Entra ID / Graph (in): nightly and on-login user sync (name, email, department, title, manager, office location mapped to site). Group-to-role mapping. Manager used for approvals.
- SolarWinds Orion/NPM (in):
  - The alert action "send HTTP POST" goes to /api/v1/integrations/solarwinds with a token.
  - One open incident per node + alert. Repeats add a note and a count. An alert reset adds a note and can optionally auto-resolve.
  - Map node custom properties to site and service.
  - A separate SolarWinds AI alerting tool I'm building may call the same endpoint with already-correlated alerts.
- ADP onboarding/offboarding (in): a separate ADP Identity Sync app (or HR, manually) creates "New employee setup" and "Employee departure" requests via the API. Payload: start/end date, site, title, manager. Checklists cover AD account, M365 license, groups, hardware and AgVantage access. Store the external job ID.
- BookStack import: pull shelves, books, chapters, pages (HTML + Markdown), images, attachments and tags via the BookStack REST API. Keep the hierarchy, rewrite internal links, and store source IDs so a re-run updates instead of duplicating.
- Markdown/HTML zip import: folders become books/chapters.
- Ticket history import: CSV with a field-mapping screen (plus JSON). Imported closed tickets are indexed for AI.
- Outbound webhooks (HMAC-signed): ticket created/updated/resolved, change approved, page published.
- Tableau: read-only reporting views for Tableau Cloud via Tableau Bridge.
- Optional later: an MCP server exposing docs search and ticket lookup, with the same permission checks.

## DATA MODEL (starting point; propose the full schema in PLAN.md)

UUID primary keys, created_at/updated_at everywhere, soft delete for content and tickets.

User, Group (role or assignment group), Site, Service, Shelf, Book (many-to-many with Shelf), Chapter, Page, PageRevision (content_json/html/text, summary, version), PermissionOverride, Tag, Attachment, DocChunk (page, revision, anchor, text, tsvector, embedding vector(1024)), Ticket, TicketComment (visibility, channel, email message id), TicketLink, CatalogItem, FormField, Approval, ChangeDetails, SlaPolicy, Calendar, SlaEvent, AiSuggestion (feature, model, output, sources, accepted/dismissed, feedback), AiCallLog, AuditEvent (actor, action, entity, before/after JSON), ApiToken, Webhook.

## SECURITY, BACKUP, OPERATIONS

Security:

- Entra SSO only (MFA via Conditional Access). The break-glass admin triggers login alerts.
- Internal/VPN access only, except the Teams bot path (Bot Framework token validation plus rate limiting).
- CSRF protection, strict CSP, server-side DOMPurify sanitization of page and email HTML, upload limits plus ClamAV.
- Secrets in Docker secrets; API tokens hashed; database volume encrypted at rest; TLS everywhere.
- Audit log of edits, permission changes, sensitive-page views and AI calls, kept 1 year.

Backup and DR:

- Nightly pg_dump plus WAL archiving for point-in-time recovery; include the files volume. Captured by our existing Veeam jobs.
- Nightly offline static HTML/PDF export of the Runbooks & DR shelf to a location off this server, so runbooks are readable when HQ is down.
- Documented restore procedure, tested quarterly.

Operations:

- /api/health and /api/health/deep (DB, Redis, Graph, AI providers), monitored by SolarWinds.
- Structured JSON logs.
- Admin page for job queues, email poller status and failed-job retry.
- Upgrades via docker compose pull && up -d with automatic migrations and a documented rollback.

## BUILD PHASES AND ACCEPTANCE CRITERIA

### Phase 1 - Foundation + docs

Scaffold, Docker Compose, Entra SSO, roles, audit log, shelves/books/chapters/pages, editor, templates, revisions with diff/restore, permissions, tags, keyword search, BookStack import, nightly backup.

- An agent signs in with Entra and sees only the shelves their role allows.
- A BookStack export imports with hierarchy, images and internal links intact.
- Two revisions diff side by side and restore correctly.
- Keyword search returns a paragraph-level link in under 300 ms on 2,000 pages.

### Phase 2 - Ticketing core

Incidents and requests, queues, portal, quick-create, priority matrix, SLAs with calendars, email-to-ticket, email notifications, catalog with forms and approvals, canned responses.

- An email becomes a ticket within 2 minutes, and a reply threads onto it.
- Priority calculates from impact x urgency; the SLA pauses on Pending; breaches alert.
- "New employee setup" routes to the manager for approval, then creates its task checklist.

### Phase 3 - AI layer

Chunking and embeddings, hybrid search, Ask with citations, triage, recommendations panel, draft replies, KB drafts, AI logging and budget cap, evaluation script.

- Answers cite only pages the user can see; Sensitive pages never appear in AI request logs.
- The right page is in the top 5 for at least 85% of the evaluation set.
- Triage suggestions appear within 15 seconds of ticket creation.

### Phase 4 - Teams + problem/change

Bot and tab, card updates and approvals, problems and known errors, changes with risk, calendar, CAB approvals, blackout windows.

- An employee opens and tracks a ticket entirely in Teams.
- An approver approves a change from a Teams card, and the change moves to Scheduled.

### Phase 5 - Integrations, reporting, hardening

SolarWinds endpoint with dedupe, ADP/onboarding API, CSV import, webhooks, dashboards and reports, Tableau views, DR static export, health checks, security review.

- 20 repeats of one SolarWinds alert produce one incident with a count of 20.
- The DR export opens offline in a browser with working links.
- A restore from backup to a clean host passes the restore checklist.

## OPEN ITEMS (ask me about these before the phase that needs them)

- What help desk tool or inbox is in use today, and can its tickets be exported?
- Is BookStack already running, or are current docs in SharePoint, OneNote or files?
- Confirm SLA targets, business hours and harvest date ranges.
- Help desk mailbox address and the Entra groups for Agent, Approver, Knowledge Manager and Admin.
- Who is on the change approval group, and which changes are pre-approved Standard changes?
- Can the Teams bot endpoint be published through the FortiGate, or should it use Azure Relay or Cloudflare Tunnel?
- Anthropic and Voyage AI data-retention terms for ticket content, and the monthly AI budget cap.
- Final product name (working title: Mercer Landmark IT Hub).
