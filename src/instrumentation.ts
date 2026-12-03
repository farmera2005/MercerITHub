/** Runs once when the server starts (Next.js instrumentation). */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  // Caddy's config follows the Address and HTTPS settings in the database (e.g. after a restore).
  const { ensureCaddyConfig } = await import("@/features/admin/site-setup");
  await ensureCaddyConfig();
  // The Cloudflare Tunnel connector's token follows Admin → Remote access the same way.
  const { ensureTunnelConfig } = await import("@/features/admin/tunnel");
  await ensureTunnelConfig();
}
