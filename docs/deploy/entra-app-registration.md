# Microsoft Entra ID app registration

The hub signs everyone in with Entra ID (OIDC). Roles come from **app roles** assigned to security groups (decision 2). Any member of the tenant can sign in, and someone with no app role is a Requester (decision 2a). Guests are blocked.

Do this once, as an Entra administrator (Application Administrator, plus Privileged Role Administrator or Global Administrator for admin consent).

## Set it up for me (recommended)

The setup wizard's **Microsoft sign-in** step (and Admin → Microsoft sign-in) can do sections 1 to 6 itself (decision 43):

1. Set up the site's address and HTTPS first: Microsoft only accepts an `https://` sign-in address.
2. Click **Set it up for me**. IT Hub shows a short code.
3. Open [microsoft.com/devicelogin](https://microsoft.com/devicelogin), enter the code and sign in with an account that can register apps and grant admin consent: a **Global Administrator**, or an **Application Administrator** who is also a **Privileged Role Administrator**. Microsoft asks you to accept permissions for **Microsoft Graph Command Line Tools**: that's Microsoft's own app for admin scripts (the one Graph PowerShell uses), which IT Hub uses only for this setup, because its own app doesn't exist yet.
4. The page carries on by itself. IT Hub:
   - registers **Mercer Landmark IT Hub** (single tenant), or brings its existing app up to date: the one the server is set to, or the one an earlier run created;
   - adds both redirect addresses (sign-in, and signing in to the help desk mailbox), the four app roles and the `acct` and `email` ID-token claims;
   - adds the API permissions (section 5 and section 9a) and grants admin consent;
   - creates a client secret valid for 24 months and stores it encrypted (unless the server provides one), then fills in the tenant ID and client ID;
   - with remote access on, sets up Teams sign-on for IT Hub's Teams tab: the Application ID URI (`api://<internet address>/<client ID>`), the `access_as_user` scope, and Teams' own apps as pre-authorized ([teams.md](teams.md#4-teams-sign-on-for-the-tab)). Without remote access this is skipped and says why; run it again after turning remote access on;
   - checks it all works. A new app can take Microsoft a minute or two to apply, so the check tries again by itself.
5. Without Active Directory sign-in, it then asks **who gets each role**: pick your security groups (section 6). With AD sign-in on, roles come from the AD groups instead, so this is skipped.

Run it again any time, for example before the client secret expires (the page shows the date): it updates the same app and replaces the secret it made. The admin account's sign-in is used only during the setup and then forgotten.

If your Conditional Access policies block signing in with a code ("device code flow"), the page says so: use the manual steps below instead.

## 1. Register the application

Entra admin center → **Identity → Applications → App registrations → New registration**

| Field | Value |
|-------|-------|
| Name | `Mercer Landmark IT Hub` |
| Supported account types | **Accounts in this organizational directory only** (single tenant) |
| Redirect URI | Platform **Web**: `https://<address>/api/auth/callback/entra` (the wizard shows it to copy; it must be HTTPS, so set up the address and HTTPS first). With remote access on, `<address>` is the internet address, where Microsoft sign-in happens ([cloudflare-tunnel.md](cloudflare-tunnel.md#microsoft-sign-in)). |

After it's created, copy from **Overview**:

- **Directory (tenant) ID**
- **Application (client) ID**

You enter both in the setup wizard's Microsoft sign-in step (later: Admin → Microsoft sign-in). The wizard shows the redirect URI and role values to copy, so you can follow it instead of this page.

## 2. Client secret

**Certificates & secrets → Client secrets → New client secret.** Pick 24 months, note the expiry date in your calendar, and copy the **Value** (not the ID). Paste it into the wizard's **Client secret** field. It's stored encrypted in the database and never shown again; enter a new one there before this one expires. (An unattended install can use `/srv/ithub/secrets/entra_client_secret` instead, see [secrets.md](secrets.md); a non-empty file takes priority.)

## 3. App roles

**App roles → Create app role.** Create four, each with **Allowed member types: Users/Groups**. The **Value** must match exactly:

| Display name | Value | Description |
|--------------|-------|-------------|
| Agent | `Agent` | IT staff: work tickets, edit permitted docs, all AI features |
| Approver | `Approver` | Approve or reject service requests and changes |
| Knowledge Manager | `KnowledgeManager` | Approve KB drafts and page edits; manage shelves, books, templates, tags |
| Admin | `Admin` | Settings, SLAs, integrations, roles, audit log |

Everyone without one of these roles is a Requester. There's no Requester app role.

## 4. Token configuration (optional claims)

**Token configuration → Add optional claim → Token type: ID**, then tick:

- `acct`: user account status (0 = member, 1 = guest). **Required**: sign-in is refused without it, so guests can never slip through.
- `email`

If prompted, allow the Microsoft Graph `email` permission.

## 5. API permissions

**API permissions → Add a permission → Microsoft Graph:**

| Type | Permission | Why |
|------|------------|-----|
| Delegated | `openid`, `profile`, `email` | Sign-in |
| Application | `User.Read.All` | Nightly user sync: names, titles, departments, office location → site, manager (used for approvals in Phase 2) |
| Application | `GroupMember.Read.All` | Membership of the security groups used in docs permission overrides |

Then click **Grant admin consent for <tenant>**.

Don't add `Mail.Read`, `Mail.ReadWrite` or `Mail.Send` as **application** permissions. They would let IT Hub read every mailbox in the tenant. The help desk mailbox gets its own access in section 9: delegated permissions if an Admin signs in to it (9a), or Exchange's role assignments limited to that mailbox (9b).

## 6. Assign roles to security groups

> With Active Directory sign-in on (decision 34, [active-directory.md](active-directory.md)), roles come from the AD groups mapped in Admin → Active Directory, for Microsoft sign-ins too, and the app roles below are no longer used. Microsoft sign-in still works as an option.


Entra admin center → **Enterprise applications → Mercer Landmark IT Hub → Users and groups → Add user/group.** Assign each security group its app role, for example:

| Security group | App role |
|----------------|----------|
| IT Staff | Agent |
| IT Knowledge Managers | Knowledge Manager |
| IT Admins | Admin |
| Change Approvers | Approver |

Leave **Properties → Assignment required?** set to **No** (decision 2a: every tenant member can sign in as a Requester).

Role changes apply at each person's **next sign-in**. Sessions last at most 8 hours idle.

## 7. Conditional Access

MFA is enforced by your existing Conditional Access policies. Make sure a policy requiring MFA covers this app (or "All cloud apps").

## 8. Check it

1. In the wizard (or Admin → Microsoft sign-in), click **Save and check**. It checks the tenant, the client ID and secret, and the Graph admin consent with Microsoft, and says what to fix. No restart is needed.
2. Click **Test a Microsoft sign-in**, then in a private window open `https://<address>` and click **Sign in with Microsoft** as an Admin. The wizard confirms who signed in and with which roles.
3. As an IT staff member, you should see the shelves your role allows. Your role is shown in the user menu.
4. Admin → Users shows your account with its roles and last sign-in time.
5. To start the first directory sync now, rather than waiting for 00:45: Admin → Jobs → Sync → Run now.

## 9. Email: the help desk mailbox

IT Hub reads the help desk mailbox (new mail becomes tickets, replies thread onto them) and sends replies and notifications from it. The setup wizard's **Email** step and **Admin → Email** offer three ways in (decision 42):

| Choice | When | What it takes |
|---|---|---|
| **Sign in to the mailbox** (recommended) | The mailbox is in Microsoft 365. | Two settings on this app registration (9a), then an Admin signs in once. No Exchange PowerShell. |
| **App access scoped by Exchange** (advanced) | You'd rather nothing depends on a person's sign-in. | Exchange PowerShell commands (9b). |
| **Another mail server (IMAP and SMTP)** | The mailbox isn't in Microsoft 365. | The server names, a username and a password (9c). |

Microsoft 365 doesn't let apps read mail with just a password (IMAP and POP basic authentication ended in 2022, and SMTP AUTH is off by default from the end of 2026), so a Microsoft 365 mailbox uses 9a or 9b.

### 9a. Sign in to the mailbox (recommended)

Once, on this app registration:

1. **Authentication** → Web → **Add URI**: `https://<address>/api/email/connect/callback`. The Email step shows the exact address to copy.
2. **API permissions** → Add a permission → Microsoft Graph → **Delegated**: `Mail.ReadWrite`, `Mail.ReadWrite.Shared`, `Mail.Send`, `Mail.Send.Shared`, `User.Read.All`, `offline_access`. Then **Grant admin consent**.

Then, in the Email step:

1. Enter the mailbox address and **Save**.
2. Click **Sign in to the mailbox** and sign in on Microsoft's page:
   - **as the help desk account itself**, if it has its own password; or
   - **as someone with Full Access and Send As on it**, if it's a shared mailbox (shared mailboxes have no sign-in of their own). Give the account those rights in the Exchange admin center → Mailboxes → the help desk mailbox → Delegation.
3. **Check the mailbox** confirms who is signed in, that IT Hub can read the mailbox, and that it can file mail into an "IT Hub" folder there (the check creates it). **Send me a test email** checks sending.

IT Hub keeps the sign-in (a refresh token, stored encrypted; decision 24) and renews it by itself. Delegated permissions only reach mailboxes the signed-in account can open itself. If that account's password changes, or Microsoft asks it to sign in again (for example a Conditional Access sign-in frequency policy), reading and sending stop: Admins get an email and an in-app notice (at most once a day), and Admin → Email says so. Someone clicks **Sign in again**. To stop IT Hub using the account, click **Sign out**.

### 9b. App access scoped by Exchange (advanced)

IT Hub reads and sends with this app registration by itself, with no signed-in account. Access is granted in Exchange Online, not in Entra, with **RBAC for Applications**, scoped to that one mailbox. The Email step shows these commands with your app's client ID and mailbox already filled in.

You need an Exchange administrator and the ExchangeOnlineManagement PowerShell module.

1. Find the app's **enterprise application** Object ID: Entra admin center → **Enterprise applications** → Mercer Landmark IT Hub → **Object ID**. (This isn't the Object ID on the App registration page.)
2. Run, replacing the values in angle brackets:

```powershell
Connect-ExchangeOnline

# Tell Exchange about IT Hub's app
New-ServicePrincipal -AppId <client-id> -ObjectId <enterprise-application-object-id> -DisplayName "IT Hub"

# A scope that holds only the help desk mailbox
New-ManagementScope -Name "IT Hub mailbox" -RecipientRestrictionFilter "PrimarySmtpAddress -eq '<helpdesk@mercerlandmark.com>'"

# Read, file and send mail, in that scope only
New-ManagementRoleAssignment -App <client-id> -Role "Application Mail.ReadWrite" -CustomResourceScope "IT Hub mailbox"
New-ManagementRoleAssignment -App <client-id> -Role "Application Mail.Send" -CustomResourceScope "IT Hub mailbox"

# Should show InScope: True for both roles
Test-ServicePrincipalAuthorization -Identity <client-id> -Resource <helpdesk@mercerlandmark.com>
```

3. A new assignment can take up to 2 hours to apply. Then, in the Email step, choose **App access scoped by Exchange (advanced)**, click **Use this**, then **Check the mailbox**. It confirms three things:
   - IT Hub can read the mailbox.
   - It can file mail into an "IT Hub" folder there. The check creates the folder.
   - It is refused other mailboxes. If it can read another mailbox, Mail permissions were also granted in Entra (section 5): remove them.
4. **Send me a test email** sends a message from the mailbox to you, which checks `Mail.Send`.

### 9c. Another mail server (IMAP and SMTP)

For a mailbox outside Microsoft 365 (an on-premises Exchange server with IMAP turned on, or another email host). Choose **Another mail server (IMAP and SMTP)** and enter:

- **Reading mail (IMAP):** the server, port and security (TLS on 993, or STARTTLS on 143), and the username, usually the mailbox address.
- **Password:** stored encrypted. Use an app password if the provider offers them.
- **Sending mail (SMTP):** the server, port and security (STARTTLS on 587, or TLS on 465). Leave its username empty to use the IMAP login.

**Check the mailbox** signs in to both servers, reads the Inbox and creates the "IT Hub" folder. The server's certificate must come from a public CA or from the internal root CA pasted in Admin → Active Directory (an on-premises server's usually does). Allow the VM to reach those servers through the FortiGate. With a plain mail server there's no directory to look people up in, so senders IT Hub doesn't know yet (from the AD sync) go to email review.

Email stays off after any of these; turning it on is part of the switch-over from NinjaOne ([install.md](install.md), "Switching the help desk over from NinjaOne").
