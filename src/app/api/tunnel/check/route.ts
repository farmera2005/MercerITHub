import { checkTunnelRequest } from "@/features/admin/tunnel";

export const dynamic = "force-dynamic";

/**
 * Caddy's forward_auth for the Cloudflare Tunnel listener (decision 44): 204 lets the request
 * through to IT Hub, anything else goes back to the visitor as is. Caddy sends the original
 * request's headers (with the Cloudflare Access token) and its path in X-Forwarded-Uri.
 */
export async function GET(request: Request) {
  const path = request.headers.get("x-forwarded-uri")?.split("?")[0];
  const verdict = await checkTunnelRequest(request.headers, path);
  if (verdict.ok) return new Response(null, { status: 204 });
  return new Response(refusedPage(verdict.reason), {
    status: 403,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'",
    },
  });
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function refusedPage(reason: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>IT Hub isn't available here</title>
<style>body{font-family:system-ui,sans-serif;max-width:36rem;margin:15vh auto;padding:0 1rem;color:#1f2933;line-height:1.5}
@media (prefers-color-scheme:dark){body{background:#111827;color:#e5e7eb}}h1{font-size:1.25rem}p.why{color:#7b8794;font-size:.9rem}</style></head>
<body><h1>IT Hub isn't available at this address right now</h1>
<p>Remote access to IT Hub isn't working. Inside the office network, use IT Hub's usual address, or contact IT.</p>
<p class="why">${esc(reason)}</p></body></html>`;
}
