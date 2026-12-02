-- Decision 42: the help desk mailbox can be reached by signing in to it, by the app registration
-- with Exchange's RBAC for Applications (Phase 2's only way), or by IMAP/SMTP. New installs start
-- with signing in; an install that already has a mailbox entered keeps the app registration.
INSERT INTO settings (key, value, created_at, updated_at)
SELECT 'email.connection', '"app"'::jsonb, now(), now()
WHERE EXISTS (SELECT 1 FROM settings WHERE key = 'email.mailbox' AND value <> '""'::jsonb)
ON CONFLICT (key) DO NOTHING;
