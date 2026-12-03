# Remote access through a Cloudflare Tunnel

IT Hub is normally reachable only inside the network or over the VPN. With remote access on (decision 44), staff and employees open it from anywhere at an internet address like `https://ithub.mercerlandmark.com`:

- **Cloudflare Access** makes people sign in first (with Microsoft, or a one-time code by email), before anything reaches IT Hub. Then they sign in to IT Hub as usual.
- **A Cloudflare Tunnel** carries the traffic. IT Hub runs the connector, which only makes outbound connections to Cloudflare, so nothing is opened inbound on the FortiGate.
- **IT Hub checks every request** that comes through the tunnel for a valid Access sign-in for your Access application. A request without one is refused, so the site is never on the internet without Access, even if the Access application is deleted or changed by mistake.

You do the Cloudflare side in the Cloudflare dashboard. IT Hub never gets a Cloudflare API key, only the tunnel's token. Everything is in **Admin → Remote access**, which shows the exact values to enter.

## What you need

- A Cloudflare account with your domain on it (its DNS managed by Cloudflare), and Zero Trust enabled. The Zero Trust Free plan covers up to 50 users; above that, a paid plan.
- On the FortiGate, outbound from the VM: TCP and UDP **7844** to Cloudflare (`region1.v2.argotunnel.com`, `region2.v2.argotunnel.com`), and HTTPS to your team domain (`<team>.cloudflareaccess.com`). Don't SSL-inspect them: the connector checks Cloudflare's certificate itself. See [install.md](install.md#4-firewall-fortigate-rules).

## 1. Create the tunnel

1. In the Cloudflare dashboard: **Zero Trust → Networks → Tunnels → Create a tunnel**. Cloudflare moves these menus now and then; if a name differs, look for "Tunnels" under Networks.
2. Choose **Cloudflared** and name it, for example `it-hub`.
3. Cloudflare shows commands to install the connector, each with the tunnel token in it (a long string starting with `eyJ`). **Copy any one of them.** Don't run it anywhere: IT Hub runs the connector.

## 2. Publish IT Hub on the tunnel

On the tunnel's next page (**Public hostname**, called **Published application routes** in newer dashboards), add one:

| Field | Value |
|-------|-------|
| Subdomain and domain | the internet address, e.g. `ithub` + `mercerlandmark.com` |
| Service type | `HTTP` |
| URL | `caddy:8080` |

Nothing else to change. Cloudflare creates the DNS record.

**Which name?** It can be the same name people already use inside the office, if that name is in a domain on Cloudflare: inside, your internal DNS keeps sending people straight to the VM; outside, Cloudflare's DNS sends them through the tunnel. Or it can be a second name; IT Hub accepts both.

`caddy:8080` is a listener only the connector can reach. Pointing the hostname anywhere else (`caddy:80`, `web:3000`) doesn't work: Caddy answers "421 Misdirected Request", and the connector can't reach the web container at all.

## 3. Make people sign in first (Cloudflare Access)

1. **Zero Trust → Access → Applications → Add an application → Self-hosted.**
2. Name: `IT Hub`. Public hostname: the internet address, with **no path**, so it covers the whole site.
3. Add a policy: action **Allow**, include **Emails ending in** `@mercerlandmark.com`. To let people sign in with Microsoft, first add Microsoft Entra ID as a login method (**Zero Trust → Settings → Authentication**); you can then include an Entra ID group instead.
4. Session duration: 24 hours (or your choice).
5. Save. Then copy two values:
   - the application's **Application Audience (AUD) Tag**, on its overview page (64 letters and digits);
   - your **team domain**, under **Zero Trust → Settings → Custom Pages**, like `mercerlandmark.cloudflareaccess.com`.

## 4. In IT Hub

**Admin → Remote access**, step 4:

1. Paste what you copied in step 1 into **Tunnel token**. IT Hub finds the token in it.
2. Enter the **internet address**, the **team domain** (just the first part is fine) and the **AUD tag**.
3. Leave **Use the internet address in emails and notifications** ticked so links in emails work from anywhere (inside the office they go through Cloudflare too). Untick it to keep links on the office address.
4. **Save and turn on.**

Within a few seconds the status says **Connected**, and the tunnel shows as Healthy in Cloudflare. Open the internet address from outside the office (a phone off Wi-Fi works). Cloudflare asks you to sign in, then IT Hub's sign-in page appears. **Check it** confirms IT Hub can fetch Access's signing keys and shows the last visit.

**Microsoft sign-in.** If the internet address is a different name from the office one, Microsoft needs it as a second redirect URI. The page reminds you: run **Set it up for me** again in Admin → Microsoft sign-in (it adds both addresses), or add it to the app registration by hand.

## How it fits together

```
Browser ──HTTPS──▶ Cloudflare (Access sign-in) ◀──tunnel (outbound, port 7844)── tunnel container
                                                                                     │ (tunnel network: Caddy only)
                                                                                     ▼
                                    IT Hub ◀── Caddy :8080 ── checks the Access token with IT Hub first
```

- The `tunnel` container runs `cloudflared` with the token IT Hub writes to `/srv/ithub/data/tunnel/token`. When the token changes it restarts cloudflared, and when remote access is turned off it stops it.
- Caddy's tunnel listener passes each request to IT Hub only after IT Hub has checked its `Cf-Access-Jwt-Assertion` token:
  - signed by your team's keys;
  - for your application's AUD tag;
  - not expired;
  - for the internet address.
- IT Hub sees the visitor's own address (from Cloudflare), so audit entries show it. The break-glass account is never offered through the tunnel.
- The connector's logs go to `docker compose logs tunnel`. The token never appears in them.

## Turning it off, changing the token

- **Turn off remote access** (Admin → Remote access) stops the connector and removes the listener within seconds. The token stays saved, so it can be turned back on later.
- **New token** (you rotated it, or recreated the tunnel in Cloudflare): paste it and save; the connector restarts with it.
- **Delete it at Cloudflare** when you no longer want remote access: delete the tunnel and the Access application in the dashboard, and turn it off here.

## When it doesn't work

| What you see | Why, and what to do |
|--------------|---------------------|
| Status: **Connector not running** | The `tunnel` container isn't up: `docker compose up -d tunnel`, then `docker compose logs tunnel`. |
| Status: **Not connected**, "Provided Tunnel token is not valid" or "Invalid tunnel secret" | The token is wrong or the tunnel was deleted. Copy the command again from the tunnel's page in Cloudflare and paste it. |
| Status: **Not connected**, connection or DNS errors | The FortiGate blocks outbound TCP/UDP 7844, or inspects it. Allow it to Cloudflare without SSL inspection. |
| Cloudflare shows **Error 1033** | The connector isn't connected (see above). |
| **502 Bad Gateway** from Cloudflare | The hostname's service isn't `HTTP` `caddy:8080`. |
| **421 Misdirected Request** | The hostname points at Caddy's normal listener. Use `caddy:8080`. |
| "IT Hub isn't available at this address right now" | IT Hub refused the request: the page and **Last refused** in Admin say why. Usually the AUD tag or team domain doesn't match the Access application, the Access application doesn't cover the hostname, or the internet address in IT Hub differs from the hostname in Cloudflare. |
| "Cloudflare Access's signing keys couldn't be fetched" | The web container can't reach `https://<team>.cloudflareaccess.com`. Allow it on the FortiGate, without SSL inspection. |
| Microsoft sign-in fails only at the internet address | Its redirect URI is missing in the app registration: run **Set it up for me** again (Admin → Microsoft sign-in). |

## Phase 4: the Teams bot

Microsoft's Bot Framework must reach IT Hub's bot address (`/api/teams/messages`) without an Access sign-in. When Phase 4 adds the bot, Admin → Remote access will show one more step: a second Access application for that path with a **Bypass** policy. IT Hub checks Microsoft's own token on that path instead.
