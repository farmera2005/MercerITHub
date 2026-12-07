import { NextResponse, type NextRequest } from "next/server";
import { isTeamsPath, PATH_HEADER, SURFACE_HEADER } from "@/lib/surface";

/**
 * Where Teams shows the tab (PLAN.md §13.2 "The tab"): only pages under /teams may be framed, and
 * only by these. Teams on the web and desktop, and the Microsoft 365 hosts it runs in.
 */
const TEAMS_FRAME_ANCESTORS = [
  "https://teams.microsoft.com",
  "https://*.teams.microsoft.com",
  "https://teams.cloud.microsoft",
  "https://*.cloud.microsoft",
  "https://*.skype.com",
  "https://*.office.com",
  "https://*.microsoft365.com",
];
/** TeamsJS checks the host's address against Microsoft's list, which it fetches from here. */
const TEAMSJS_ORIGINS = "https://res.cdn.office.net";

/** The Teams stand-in (development and tests) frames the tab too: its origin, when it's in use. */
function standinOrigin(): string | undefined {
  try {
    return process.env.TEAMS_CLOUD_URL ? new URL(process.env.TEAMS_CLOUD_URL).origin : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Runs before every page request:
 * - a per-request CSP nonce (Next.js adds it to its own scripts automatically),
 * - a request id for log correlation (Caddy may already have set one),
 * - which part of IT Hub the page is: the Teams tab (/teams) or the rest (src/lib/surface.ts).
 * Auth is NOT decided here; pages and route handlers check the session themselves.
 */
export function proxy(request: NextRequest) {
  const nonce = Buffer.from(crypto.randomUUID()).toString("base64");
  const isDev = process.env.NODE_ENV !== "production";
  const teams = isTeamsPath(request.nextUrl.pathname);
  // Only over HTTPS: on plain HTTP (a new install, by IP address) the browser would fetch every
  // script and stylesheet over https://, where nothing answers yet. Caddy sets X-Forwarded-Proto.
  const https =
    (request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim() || request.nextUrl.protocol.replace(/:$/, "")) ===
    "https";
  const standin = teams ? standinOrigin() : undefined;
  const csp = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${isDev ? " 'unsafe-eval'" : ""}`,
    // Tailwind and the editor set inline style attributes; styles can't run code.
    `style-src 'self' 'unsafe-inline'`,
    "img-src 'self' blob: data:",
    "font-src 'self'",
    teams ? `connect-src 'self' ${TEAMSJS_ORIGINS}` : "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    teams
      ? `frame-ancestors 'self' ${[...TEAMS_FRAME_ANCESTORS, ...(standin ? [standin] : [])].join(" ")}`
      : "frame-ancestors 'self'",
    "worker-src 'self' blob:",
    ...(https && !isDev ? ["upgrade-insecure-requests"] : []),
  ].join("; ");

  const requestId = request.headers.get("x-request-id") ?? crypto.randomUUID();
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set("x-request-id", requestId);
  requestHeaders.set("content-security-policy", csp);
  // Only the proxy says a page is the Teams tab's: never the browser.
  requestHeaders.delete(SURFACE_HEADER);
  requestHeaders.delete(PATH_HEADER);
  if (teams) {
    requestHeaders.set(SURFACE_HEADER, "teams");
    requestHeaders.set(PATH_HEADER, request.nextUrl.pathname + request.nextUrl.search);
  }

  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set("content-security-policy", csp);
  response.headers.set("x-request-id", requestId);
  return response;
}

export const config = {
  matcher: [
    {
      // Pages only: API routes, static assets and prefetches don't need a nonce.
      source: "/((?!api|_next/static|_next/image|favicon.ico).*)",
      missing: [
        { type: "header", key: "next-router-prefetch" },
        { type: "header", key: "purpose", value: "prefetch" },
      ],
    },
    // The tab's pages always, prefetches included: they must render as the tab. Not its own API
    // (/teams/api): the proxy buffers request bodies (10 MB at most), and uploads go there.
    "/teams",
    "/teams/((?!api/).*)",
  ],
};
