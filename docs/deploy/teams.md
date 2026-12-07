# IT Hub in Microsoft Teams

IT Hub's Teams app (Phase 4) gives people IT in the place they already work:

- **The bot**: anyone in your organization tells it what's wrong in a sentence (a pasted screenshot is fine). It shows help articles first; if they don't help, it opens a ticket. Each ticket's card in the chat updates as IT works on it, IT's replies arrive as messages, and people reply, confirm the fix and rate it from the card. `status INC-000123` and `mytickets` work too.
- **The tab** (**IT Hub** in the app): Get help, My tickets, a ticket with its replies and files, and the catalog, signed in with Teams (no prompt). It's the employee portal, for everyone, IT staff included; IT's own work stays in the browser.
- **Notifications in Teams**: the third channel next to in IT Hub and email (notification settings).
- **Approval cards**: catalog requests and changes are approved or rejected from a card in Teams.
- **Channel posts**: every P1 and P2 incident in an IT channel, and major incidents in an announcements channel, updated as they move.

Everything is set up in **Admin → Teams**, which shows these steps with the values to copy. Nothing goes to Teams while Teams is off there.

## What you need

- **Remote access on** ([cloudflare-tunnel.md](cloudflare-tunnel.md)). Microsoft's Bot Framework and the Teams clients reach IT Hub at its internet address; there's no inbound rule.
- **Microsoft sign-in set up** ([entra-app-registration.md](entra-app-registration.md)): the bot is registered in the same tenant, and the tab signs people in with that app.
- A **Teams administrator**, to upload the app and add it to a setup policy, and someone who can add apps to your teams.
- On the FortiGate, outbound HTTPS to `login.botframework.com` and `smba.trafficmanager.net`, with `login.microsoftonline.com` (already there for Microsoft sign-in). See [install.md](install.md#4-firewall-fortigate-rules).

## 1. Register the bot

1. In the **Teams Developer Portal** (dev.teams.microsoft.com), go to **Tools** → **Bot management** and select **New Bot**. Name it, for example `IT Hub`. (Or create an **Azure Bot** resource of type **Single Tenant** in the Azure portal, if you'd rather keep it in Azure.)
2. In the bot's **Configure** page, set the **Endpoint address** to the messaging endpoint from **Admin → Teams**, step 3 (`https://<internet address>/api/teams/messages`), and tick **Microsoft Teams** under channels.
3. Under **Client secrets**, select **Add a client secret for your bot** and copy it. Copy the bot's **app ID** (Bot ID) too. Note the secret's expiry date: rotate it before it expires.

## 2. Connect IT Hub to the bot

In **Admin → Teams**, step 2, enter the bot app ID and the client secret, then **Save and check**: IT Hub signs the bot in to Microsoft to check them. Then **Turn Teams on**.

The secret is stored encrypted with the app key, never shown again, and never written to the audit log. To change it, enter the new one; leave the box empty to keep the saved one.

Turning Teams off stops everything at once: nothing is sent, and the messaging endpoint turns Teams away (Teams shows people that the bot isn't answering).

## 3. Let Teams past Cloudflare Access

Teams can't sign in to Cloudflare Access, so three paths on the internet address skip it. In the Cloudflare dashboard, add one Access application for each path (**Zero Trust** → **Access** → **Applications** → **Add an application** → **Self-hosted**, the internet address with the path), each with one policy whose action is **Bypass** and whose rule is **Everyone**:

| Path | What it is | Why it's safe without Access |
|------|------------|------------------------------|
| `/api/teams/messages` | The bot's messaging endpoint | Every request must carry Microsoft's signed token for IT Hub's bot, checked against Microsoft's keys. |
| `/teams/` | The tab, its sign-in and its files | Only a Teams sign-in token from your tenant, for IT Hub's sign-in app, gets in; guests and other tenants are turned away. |
| `/_next/static/` | The app's compiled scripts and styles | No data: the same files for everyone. |

Everything else at the internet address stays behind Access. Cloudflare picks the application with the longest matching path, so these win over the one for the whole hostname.

## 4. Teams sign-on for the tab

The tab signs people in with Teams, without a prompt. **Set it up for me** on **Admin → Microsoft sign-in** does this (run it again if you set up Microsoft sign-in before turning remote access on). By hand, in the Microsoft Entra admin center, open IT Hub's sign-in app registration and:

1. **Expose an API** → **Application ID URI**: set it to `api://<internet address>/<client ID>` (Admin → Teams shows it).
2. **Add a scope** named `access_as_user`, who can consent: **Admins and users**.
3. **Add a client application** for each of Teams' apps, with that scope: `1fec8e78-bce4-4aaf-ab1b-5451cc387264` (Teams desktop and mobile) and `5e3ce6c0-2b1f-4285-8d4b-75ee78787346` (Teams on the web).

Admin → Teams, step 4, shows the last sign-in to the tab and the last one refused, with why (never the token).

## 5. Add the app to Teams

1. **Download the app package** from Admin → Teams, step 5. It holds the bot, the tab, and IT Hub's internet address.
2. In the **Teams admin center**, go to **Teams apps** → **Manage apps** → **Upload new app**, and upload it. After changing the internet address or the bot, download it again and upload it the same way: its version goes up, so Teams takes it as an update.
3. So the bot can message everyone (approvals, updates to their tickets): **Teams apps** → **Setup policies** → **Global (Org-wide default)** → **Installed apps** → **Add apps**, and add it. Pin it under **Pinned apps** if you like. Without this, only people who open the app get Teams messages; everyone else keeps email.
4. For the channel posts, add it to the teams whose channels you'll use: in Teams, open the team → **Manage team** → **Apps** → **Get more apps** → **Built for your org**.

## 6. Channels

Admin → Teams, step 6, lists the channels of the teams the app is in:

- **IT channel**: a card for every P1 and P2 incident (new, or raised to P1/P2), updated as it moves: who has it, its status, and when it's resolved. For example, **IT Department › IT alerts**.
- **Announcements channel**: the major-incident broadcast, posted when an agent ticks **Major incident** and updated when it's cleared or resolved, with **Get help from IT** (the portal). For example, **Mercer Landmark › Announcements**.

Leave either at **None** to post nothing there. If the app is removed from a team, its channels go from the list.

## What people get

**Notifications.** Teams is a column in **Notification settings** while Teams is on. It's on by default for people who've used the bot or the tab, and "A request or a change needs my approval" is on for anyone the bot can reach (the setup policy in step 5 makes that everyone). People choose for themselves; email works as before. A ticket whose card is already in their chat with the bot isn't notified twice: the card updates instead. A notification has **Open in Teams** (the ticket in the tab) for an employee's own tickets, and **Open in browser**.

**Approval cards.** An approval in Teams is a card with the request or change (for a change: its risk, window and implementer), a note box, **Approve** and **Reject** (a rejection needs the note). The decision goes through the same checks as the approval page, and the audit log records it as made in Teams. Once someone decides, the card says who for everyone it was sent to. A High-risk change needs two people from the change approval group: the first approver's card says it's waiting for someone else. People who raised or implement a change never get its card.

**Commands.** The bot answers anything as a description of a problem, plus `new`, `status INC-000123`, `mytickets` and `help`.

## Firewall

Outbound HTTPS (443) from the VM:

| Host | Why |
|------|-----|
| `login.microsoftonline.com` | The bot's sign-in, and the keys for the tab's Teams sign-in (already open for Microsoft sign-in) |
| `login.botframework.com` | The Bot Framework's keys, to check the token on every message from Teams |
| `smba.trafficmanager.net` | Sending to Teams: messages, cards, updates, and pasted screenshots |

No inbound rule: Teams reaches IT Hub through the Cloudflare Tunnel. Exempt these hosts from SSL inspection, like the others (IT Hub trusts only public certificate authorities, decision 26).

## Status and troubleshooting

Admin → Teams, step 7, shows how many people the bot can message, the teams the app is in, the last message from Teams, the last send and the last send error. **Send me a test message** sends one to your own chat with the bot (open IT Hub's app in Teams, or say hi to the bot, first). The health page shows Teams too.

| What you see | What to do |
|--------------|------------|
| **Save and check** says the app ID or secret is wrong | Copy them again from the bot's registration. A secret is shown once: make a new one if you didn't keep it. |
| The bot doesn't answer; **Last message from Teams** stays "None yet" | The endpoint address in the bot's registration isn't IT Hub's messaging endpoint, the `/api/teams/messages` bypass (step 3) is missing, or remote access isn't connected. |
| The bot doesn't answer; the logs say "JWT validation failed" | The token isn't for this bot: the app ID in Admin → Teams and the bot's registration differ. |
| **Last send error** with "can't connect" or a timeout | Allow `smba.trafficmanager.net` on the FortiGate, without SSL inspection. |
| The tab says it can't sign you in | Step 4 isn't done, or not for this internet address: run **Set it up for me** again. Admin → Teams, step 4, shows why the last sign-in was refused. |
| The tab is blank, or shows Cloudflare's sign-in page | The `/teams/` or `/_next/static/` bypass (step 3) is missing. |
| Someone never gets Teams messages | The app isn't installed for them: add it to the setup policy (step 5), or ask them to open it once. Their notification settings say so. |
| Nothing is posted in the IT channel | Pick the channel in step 6, and check the app is still in that team. Only P1 and P2 incidents are posted. |
