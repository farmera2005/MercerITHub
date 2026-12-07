# Bringing tickets over from NinjaOne

IT Hub can bring the help desk's tickets over from NinjaOne through NinjaOne's API (decision 45):

- **Import now** brings the history: every ticket on the board you choose, with its comments, or only those created on or after a date.
- **Keep pulling** then checks NinjaOne every few minutes for new and changed tickets, so IT Hub stays up to date while people still work in NinjaOne. Turn it off once you've switched over.

It's one way: IT Hub never changes anything in NinjaOne. Everything is set up in **Admin → NinjaOne**.

## What you need

- A NinjaOne administrator, to create the API app.
- On the FortiGate, outbound HTTPS (443) from the VM to your NinjaOne address: the one you sign in to NinjaOne at, such as `app.ninjarmm.com`, `us2.ninjarmm.com`, `eu.ninjarmm.com`, `ca.ninjarmm.com` or `oc.ninjarmm.com`. See [install.md](install.md#4-firewall-fortigate-rules).
- Agents who have signed in to IT Hub once, so their NinjaOne tickets come over assigned to them (below).

## 1. Create the API app in NinjaOne

1. In NinjaOne, go to **Administration** → **Apps** → **API** → **Client App IDs** and select **Add client app ID**.
2. **Application platform**: **API Services (machine-to-machine)**. Name it, for example `IT Hub`.
3. **Scopes**: **Monitoring** only. IT Hub only reads.
4. **Allowed grant types**: **Client Credentials**.
5. Save, then copy the **Client ID** and the **Client Secret**. NinjaOne shows the secret only once.

## 2. Connect

In **Admin → NinjaOne**, step 2, enter your NinjaOne address, the client ID and the client secret, then select **Save and check**. IT Hub signs in to NinjaOne and reads the ticket boards and statuses; nothing is brought over yet.

The secret is stored encrypted with the app key, never shown again, and never written to the audit log. To change it, enter the new one; leave the box empty to keep the saved one. If you change the address, enter the secret again: IT Hub sends the saved secret only to the address it was entered for.

## 3. Choose what comes over

- **Board**: IT Hub brings over the tickets the board lists. It starts with **All tickets** (open and closed). A board of open tickets brings only those.
- **Created on or after**: leave it empty for the whole history, or pick a date to leave older tickets in NinjaOne.

## 4. Import now

**Import now** runs as a job: follow it on the page, or in **Admin → Imports**, which keeps the report of each run (counts, and warnings such as a technician who isn't an agent in IT Hub). It's safe to run again: tickets already brought over are updated, never duplicated, and comments are added once.

What a NinjaOne ticket becomes:

| NinjaOne | IT Hub |
|----------|--------|
| Ticket ID | Kept: the ticket page shows **from NinjaOne #1234** with a link to it in NinjaOne (IT staff only) |
| Type: Incident, Problem | Incident |
| Type: Question, Task, Service request and others | Service request |
| Status: New, Open, Waiting, Paused, Resolved, Closed (and statuses made from them) | New (Assigned if assigned), In progress (Fulfilling for requests), Pending: user, Pending: vendor, Resolved (Fulfilled), Closed |
| Severity | Impact: Critical and Major are High, Moderate is Medium, the rest Low |
| Priority | Urgency: High and Critical are High, Low is Low, the rest Medium |
| Requester | Matched by email. Someone IT Hub doesn't know yet is added as an employee (they sign in as usual later). A ticket without one shows the requester **NinjaOne** |
| Assigned technician | Assigned to the agent with the same email; otherwise unassigned, with a warning in the report |
| Description and comments | The description and every comment, with the original times; a public comment stays public, any other becomes an internal note |
| CC list, tags | CCs who are in IT Hub; tags |

Every ticket goes to the Service Desk group, with IT Hub's priority from the matrix. Bringing tickets over notifies nobody, starts no SLA clocks and runs no AI triage. Resolved and closed tickets are indexed for AI suggestions, like IT Hub's own, when AI is on as they come over: turn AI on first ([ai.md](ai.md)) if you want the history to help AI suggestions.

**Not brought over:** attachments (they stay in NinjaOne, behind the link), time tracking, ticket forms' custom fields, and NinjaOne's own SLA.

## 5. Keep pulling until the switch-over

Once an import has finished, tick **Keep pulling from NinjaOne every … minutes** (5 by default) and save. Each pull fetches only tickets that are new, changed on the board, or open, so it uses few API calls. **Pull now** runs one straight away.

When both sides changed a ticket, a field changed in NinjaOne since the last pull overwrites it in IT Hub; a field changed only in IT Hub is kept. A ticket's type never changes once it's in IT Hub (its number belongs to it); the report warns instead. A ticket deleted in NinjaOne stays in IT Hub; one deleted in IT Hub isn't brought back.

The `ninjaone` line of `https://<address>/api/health/deep` shows the last pull, and turns "degraded" when a pull fails or none has succeeded for a while.

## Switching over

1. Run **Import now**, then turn on **Keep pulling**.
2. Switch the help desk mailbox over ([install.md](install.md#switching-the-help-desk-over-from-ninjaone)). From then on new tickets start in IT Hub.
3. Finish open tickets in IT Hub. The ones still worked in NinjaOne keep coming over while pulling is on.
4. When nobody works in NinjaOne any more, select **Pull now** once, then untick **Keep pulling** and save. You can delete the API app in NinjaOne.

## If something goes wrong

| What you see | What to do |
|--------------|------------|
| "NinjaOne refused the client ID or secret" | Copy them again from the API app; check it allows the **Client Credentials** grant. |
| "NinjaOne refused the Monitoring scope", or "needs the Monitoring scope" | Tick **Monitoring** on the API app, and check NinjaOne Ticketing is on. |
| "Can't reach NinjaOne at …" | The address, or the firewall rule for HTTPS to it. |
| "The board didn't return ticket IDs" | Pick another board, such as **All tickets**. |
| An import is slow | NinjaOne limits API calls; IT Hub stays under 120 a minute and slows down when NinjaOne asks. A history of thousands of tickets takes a while; follow it in Admin → Imports. |
