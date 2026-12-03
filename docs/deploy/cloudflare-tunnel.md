# Remote access through a Cloudflare Tunnel

IT Hub is normally reachable only inside the network or over the VPN. With remote access on (decision 44), staff and employees open it from anywhere at an internet address like `https://ithub.mercerlandmark.com`:

- **A Cloudflare Tunnel** carries the traffic. IT Hub runs the connector, which only makes outbound connections to Cloudflare, so nothing is opened inbound on the FortiGate.
- **Cloudflare Access** (recommended) makes people sign in with Cloudflare first, with a one-time code by email or with Microsoft, before they reach IT Hub. Then they sign in to IT Hub as usual.

Both are set up in the Cloudflare dashboard. IT Hub needs only two things: the tunnel's token and the internet address. It never gets a Cloudflare API key, and it needs nothing from the Access application. **Admin → Remote access** walks through the steps below with your values filled in.

These steps follow Cloudflare's dashboard as of December 2026. If a menu has moved, Cloudflare's own guide is at developers.cloudflare.com/tunnel/get-started.

## What you need

- A Cloudflare account with your domain on it.
- On the FortiGate, outbound from the VM: TCP and UDP **7844** to Cloudflare (`region1.v2.argotunnel.com` and `region2.v2.argotunnel.com`). Don't SSL-inspect it: the connector checks Cloudflare's certificate itself. HTTPS to `api.cloudflare.com` is optional; without it the connector logs an error but works. See [install.md](install.md#4-firewall-fortigate-rules).

## 1. Create the tunnel

1. In the Cloudflare dashboard, go to **Networking** → **Tunnels** and select **Create Tunnel**.
2. Enter a name, for example `it-hub`, and select **Create Tunnel**.
3. Under **Setup Environment**, pick any operating system. **Docker** is fine: only the token in the command matters.
4. Copy the command under **Install and Run**. **Don't run it**: IT Hub runs the connector. Keep the page open.

## 2. Paste it into IT Hub

In **Admin → Remote access**, step 2:

1. Paste the command into **Tunnel token**. IT Hub finds the token in it (the long string starting with `eyJ`).
2. Enter the **Internet address**: the hostname people will use from outside, in a domain on Cloudflare, e.g. `ithub.mercerlandmark.com`. You publish it in step 4.
3. Leave **Use the internet address in emails and notifications** ticked so links in emails work from anywhere (inside the office they go through Cloudflare too). Untick it to keep links on the office address.
4. Select **Save and turn on**.

Within a few seconds the status says **Connected**, and Cloudflare's page shows the connector. Select **Continue** there.

## 3. Make people sign in first (Cloudflare Access)

Recommended, and before step 4: until there's an Access application, anyone on the internet who finds the address reaches IT Hub's sign-in page.

1. In the Cloudflare dashboard, go to **Zero Trust** → **Access controls** → **Applications** and select **Create new application**.
2. Select **Self-hosted and private**.
3. Select **Add public hostname** and enter the internet address: the subdomain (`ithub`) and, from the **Domain** list, the domain (`mercerlandmark.com`). Leave the path empty so it covers the whole site.
4. Under **Access policies**, create a policy with the action **Allow** and an **Include** rule **Emails ending in** `@mercerlandmark.com`.
5. For signing in, **One-time PIN** (a code by email) works with no setup. To use Microsoft accounts, add Microsoft Entra ID as an identity provider in Zero Trust first, then choose it here.
6. Choose a **Session Duration** (24 hours is usual) and select **Create**.

IT Hub needs nothing back from this: no team domain, no AUD tag.

## 4. Publish IT Hub on the tunnel

1. In **Networking** → **Tunnels**, select the tunnel (or **Continue** from step 2).
2. On the **Routes** tab, select **Add route**, then **Published application**.
3. Enter the same subdomain and domain as the internet address.
4. **Service URL**: `http://caddy:8080`
5. Save the route. Cloudflare adds the DNS record for the hostname.

Open the internet address from outside the office (a phone off Wi-Fi works). Cloudflare asks you to sign in, then IT Hub's sign-in page appears. Back in Admin → Remote access, **Last visit** says the visit was signed in with Cloudflare Access.

**Which name?** It can be the name people already use inside the office, if that name is in a domain on Cloudflare: inside, your internal DNS keeps sending people straight to the VM; outside, Cloudflare's DNS sends them through the tunnel. Or it can be a second name; IT Hub accepts both.

**Microsoft sign-in.** If the internet address is a different name from the office one, Microsoft needs it as a second redirect URI. The page reminds you: run **Set it up for me** again in Admin → Microsoft sign-in (it adds both addresses), or add it to the app registration by hand.

## How it fits together

```
Browser ──HTTPS──▶ Cloudflare (Access sign-in) ◀──tunnel (outbound, port 7844)── tunnel container
                                                                                     │ (tunnel network: Caddy only)
                                                                                     ▼
                                                     IT Hub ◀── Caddy :8080 (the internet address only)
```

- The `tunnel` container runs `cloudflared` with the token IT Hub writes to `/srv/ithub/data/tunnel/token`. When the token changes it restarts cloudflared, and when remote access is turned off it stops it.
- `http://caddy:8080` is a listener only the connector can reach. It serves only the internet address; another hostname routed to the tunnel gets "421 Misdirected Request". It passes on the visitor's own address (from Cloudflare), so audit entries show it.
- The break-glass account is never offered through the tunnel.
- Admin → Remote access shows the last visit and whether Cloudflare Access had signed the visitor in. A visit without it means no Access application covers the address.
- The connector's logs go to `docker compose logs tunnel`. The token never appears in them.

## Turning it off, changing the token

- **Turn off remote access** (Admin → Remote access) stops the connector and removes the listener within seconds. The token stays saved, so it can be turned back on later.
- **New token**: in Networking → Tunnels, select the tunnel and **Rotate token** if you need to, then **Add a replica** and copy the command it shows (don't run it). Paste it in Admin → Remote access and save; the connector restarts with it.
- **Delete it at Cloudflare** when you no longer want remote access: delete the tunnel and the Access application in the dashboard, and turn it off here.

## When it doesn't work

| What you see | Why, and what to do |
|--------------|---------------------|
| Status: **Connector not running** | The `tunnel` container isn't up: `docker compose up -d tunnel`, then `docker compose logs tunnel`. |
| Status: **Not connected**, "Provided Tunnel token is not valid" or "Invalid tunnel secret" | The token is wrong, rotated, or the tunnel was deleted. Get the command again (the tunnel → **Add a replica**) and paste it. |
| Status: **Not connected**, connection or DNS errors | The FortiGate blocks outbound TCP/UDP 7844, or inspects it. Allow it to Cloudflare without SSL inspection. |
| Cloudflare's page doesn't show the connector, so you can't select **Continue** | IT Hub's status isn't **Connected** yet: see the rows above. |
| Cloudflare shows **Error 1033** | The connector isn't connected (see above). |
| **502 Bad Gateway** from Cloudflare | The route's **Service URL** isn't `http://caddy:8080`. |
| **421**, "Point the public hostname at http://caddy:8080" | The route's Service URL is `http://caddy` or `http://caddy:80`. Use `http://caddy:8080`. |
| **421**, "This hostname isn't IT Hub's internet address" | The route's hostname and the internet address in Admin → Remote access differ. Make them the same. |
| IT Hub's sign-in page appears without a Cloudflare sign-in first; **Last visit** says "without a Cloudflare Access sign-in" | No Access application covers the hostname: do step 3, with the same hostname and no path. |
| Microsoft sign-in fails only at the internet address | Its redirect URI is missing in the app registration: run **Set it up for me** again (Admin → Microsoft sign-in). |

## Phase 4: the Teams bot

Microsoft's Bot Framework must reach IT Hub's bot address (`/api/teams/messages`) without a Cloudflare Access sign-in. When Phase 4 adds the bot, Admin → Remote access will show one more step: a second Access application for that path with a **Bypass** policy. IT Hub checks Microsoft's own token on that path.
