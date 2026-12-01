# Microsoft Entra ID app registration

The hub signs everyone in with Entra ID (OIDC). Roles come from **app roles** assigned to security groups (decision 2). Any member of the tenant can sign in, and someone with no app role is a Requester (decision 2a). Guests are blocked.

Do this once, as an Entra administrator (Application Administrator, plus Privileged Role Administrator or Global Administrator for admin consent).

## 1. Register the application

Entra admin center → **Identity → Applications → App registrations → New registration**

| Field | Value |
|-------|-------|
| Name | `Mercer Landmark IT Hub` |
| Supported account types | **Accounts in this organizational directory only** (single tenant) |
| Redirect URI | Platform **Web**: `https://<APP_HOST>/api/auth/callback/entra` |

After it's created, copy from **Overview**:

- **Directory (tenant) ID**: the installer asks for it (`ENTRA_TENANT_ID` in `.env`)
- **Application (client) ID**: likewise (`ENTRA_CLIENT_ID`)

## 2. Client secret

**Certificates & secrets → Client secrets → New client secret.** Pick 24 months, note the expiry date in your calendar, and copy the **Value** (not the ID). Enter it when the installer asks for the client secret. It's stored in `/srv/ithub/secrets/entra_client_secret` (see [secrets.md](secrets.md)).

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

Phase 2 adds `Mail.ReadWrite` and `Mail.Send` for the help desk mailbox, limited to that mailbox by an Exchange application access policy.

## 6. Assign roles to security groups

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

1. Run `sudo ./install.sh` on the VM and enter the tenant ID, client ID and secret (press Enter to keep the other answers). It restarts what needs restarting. By hand: set `.env` and the secret file, then `sudo docker compose up -d --force-recreate web worker`.
2. Open `https://<APP_HOST>` and click **Sign in with Microsoft**.
3. As an IT staff member, you should see the shelves your role allows. Your role is shown in the user menu.
4. Admin → Users shows your account with its roles and last sign-in time.
5. To start the first directory sync now, rather than waiting for 00:45: Admin → Jobs → Sync → Run now.
