# Microsoft Entra ID app registration

The hub signs everyone in with Entra ID (OIDC). Roles come from **app roles** assigned to security groups (decision 2). Any member of the tenant can sign in, and someone with no app role is a Requester (decision 2a). Guests are blocked.

Do this once, as an Entra administrator (Application Administrator, plus Privileged Role Administrator or Global Administrator for admin consent).

## 1. Register the application

Entra admin center → **Identity → Applications → App registrations → New registration**

| Field | Value |
|-------|-------|
| Name | `Mercer Landmark IT Hub` |
| Supported account types | **Accounts in this organizational directory only** (single tenant) |
| Redirect URI | Platform **Web**: `https://<address>/api/auth/callback/entra` (the wizard shows it to copy; it must be HTTPS, so set up the address and HTTPS first) |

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

Don't add `Mail.Read`, `Mail.ReadWrite` or `Mail.Send` here. They would let IT Hub read every mailbox in the tenant. Email uses Exchange's own role assignments, limited to the help desk mailbox (section 9).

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

## 9. Email: the help desk mailbox (Exchange Online)

IT Hub reads the help desk mailbox and sends from it with this same app registration. Access is granted in Exchange Online, not in Entra, with **RBAC for Applications**, scoped to that one mailbox. The setup wizard's **Email** step (and Admin → Email) shows these commands with your app's client ID and mailbox already filled in.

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

3. A new assignment can take up to 2 hours to apply. Then, in the Email step, click **Check the mailbox**. It confirms three things:
   - IT Hub can read the mailbox.
   - It can file mail into an "IT Hub" folder there. The check creates the folder.
   - It is refused other mailboxes. If it can read another mailbox, Mail permissions were also granted in Entra (section 5): remove them.
4. **Send me a test email** sends a message from the mailbox to you, which checks `Mail.Send`.

Email stays off after this; turning it on is part of the switch-over from NinjaOne ([install.md](install.md), "Switching the help desk over from NinjaOne").

