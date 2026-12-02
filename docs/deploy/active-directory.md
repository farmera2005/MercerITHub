# Sign-in with Active Directory

IT Hub can use your on-prem Active Directory as the main way to sign in (decision 34):

- People sign in with their network account and password, over LDAPS.
- Roles come from AD groups.
- The directory (people, managers, offices, groups) syncs from AD every night.
- "Sign in with Microsoft" stays on the sign-in page as an option. Both lead to the same IT Hub account, matched by email or UPN, and get the same roles.

People with the Agent, Knowledge Manager or Admin role confirm network sign-ins with a code from IT Hub's own authenticator. They set it up with a QR code at their first network sign-in. Everyone else uses their password only. Microsoft sign-ins keep Microsoft's MFA.

Everything is set in the browser: the setup wizard's **Active Directory** step, or **Admin → Active Directory**.

## What you need

| | |
|---|---|
| **Domain controllers with LDAPS** | Port 636, with a certificate from your enterprise CA. DCs normally get one automatically (the "Domain Controller Authentication" or "Kerberos Authentication" template). Check on a DC with `certutil -verifystore MY`; the certificate must name the DC by the address you'll enter. |
| **Firewall** | TCP 636 from the IT Hub VM to each domain controller you list. |
| **A service account** | An ordinary domain user, e.g. `svc-ithub`, with a long password that doesn't expire (or a reminder to change it in IT Hub when it does). Reading people and groups needs no extra rights. Don't use an admin account. |
| **The root CA certificate** | The certificate of the CA that issued the DCs' certificates (your enterprise root CA), in Base-64 (PEM) form. |

### Exporting the root CA certificate

On any domain-joined PC:

1. Run `certlm.msc` and open **Trusted Root Certification Authorities → Certificates**.
2. Find your enterprise root CA (often "<company>-<server>-CA"), right-click it → **All Tasks → Export**.
3. Choose **Base-64 encoded X.509 (.CER)** and save the file.
4. Open it in Notepad and copy everything, including the `-----BEGIN CERTIFICATE-----` and `-----END CERTIFICATE-----` lines.

If an intermediate (issuing) CA signs the DC certificates, paste the root and the intermediate one after the other.

## Setting it up

1. **Connection.**
   - **Domain controllers:** one per line, e.g. `ldaps://dc1.corp.mercerlandmark.com:636`. They're tried in order.
   - **Base DN:** e.g. `DC=corp,DC=mercerlandmark,DC=com`.
   - **Service account:** its DN, or `svc-ithub@corp.mercerlandmark.com`.
   - **Service account password:** stored encrypted, and never shown again.
   - **Internal root CA certificate:** the one you exported above.

   Then **Save**.
2. **Check the connection.** It connects over LDAPS as the service account and counts the people it can read. It also shows the CA certificate's expiry. Each line says what to fix.
3. **Roles from AD groups.** Search for a group and add it to a role: Admin, Agent, Knowledge Manager or Approver. Members get the role, members of nested groups too. Everyone else is a Requester. You need at least one Admin group.
4. **Turn network sign-in on.** It runs the check again first, then queues a directory sync.

From then on:

- The sign-in page asks for the network account first.
- The nightly sync comes from AD instead of Entra ID, and people disabled in AD or removed from it are deactivated.
- Admin → Groups registers AD groups, for docs permissions and ticket teams.
- `/api/health/deep` reports `ad`. It's critical while this is on; add it to the SolarWinds monitor.

Roles change at a person's next sign-in, and for everyone at the nightly sync. Saving the role groups also queues a sync.

## Signing in

- People type `jsmith`, `jsmith@corp.mercerlandmark.com`, `CORP\jsmith`, or their email address, and their network password.
- A wrong password, an unknown account and a disabled account all get the same message.
- After 5 failed passwords for one account, IT Hub stops asking AD for that account for 15 minutes. This also protects it from AD's own lockout.
- Every attempt is audited, and logged as `auth.ldap.*`.
- **IT staff and Admins:**
  - At their first network sign-in, they scan a QR code with Microsoft Authenticator (or any authenticator app), then type its code.
  - After that, they type the current code after their password. A code works once.
  - **Lost phone:** an Admin opens Admin → Users → the person → Authenticator → **Reset**. That signs them out everywhere, and they set up a new authenticator at their next sign-in.

## Testing with plain LDAP

To try IT Hub against AD before LDAPS works on the domain controllers, you can use plain LDAP (decision 35): enter `ldap://dc1.corp.mercerlandmark.com:389` and tick the confirmation that appears. No CA certificate is needed.

- **It's unencrypted.** The service account's password, and the password of everyone who signs in with their network account, cross the network in the clear. Use test accounts, or keep it to a short test.
- **Every domain controller uses the same scheme.** IT Hub won't mix `ldap://` and `ldaps://`, so it never falls back to unencrypted when LDAPS fails.
- **It stays visible.** Admin → Active Directory shows a "Plain LDAP" badge, the connection check shows a warning, and `/api/health/deep` reports `ad` as `degraded` until you switch back. Switching either way is audited.
- **Your DCs may refuse it.** If they enforce "Domain controller: LDAP server signing requirements" (Microsoft's recommended hardening), the check says "the domain controller refuses password sign-ins over plain LDAP". That's the DC doing its job; use LDAPS.
- **Firewall:** TCP 389 from the VM to the DCs, while you test.

To switch back, change the addresses to `ldaps://…:636`, paste the CA certificate, and save.

## Troubleshooting

| The check says | Fix |
|---|---|
| "the domain controller's certificate isn't trusted" | Paste the root CA that issued the DC's certificate (and any intermediate). |
| "…altname…" or a name mismatch | Use the DC's name exactly as its certificate shows it (usually its full DNS name), not an IP address or alias. |
| "The service account's DN or password was refused" | Check the DN (or use the `user@domain` form) and the password. A locked or expired account is refused too. |
| Can't connect, or a timeout | Allow TCP 636 from the VM to the DC on the FortiGate, and check DNS on the VM. |
| "refuses password sign-ins over plain LDAP" | The DC requires signing (LDAP server signing requirements). Use `ldaps://`. |
| "0 people" | Check the base DN, and that people have an email address or UPN. |

Turning network sign-in off brings back Entra app roles and the Entra directory sync. The break-glass account works either way.
