/**
 * Which part of IT Hub a page request is for (PLAN.md §13.2 "The tab"). The proxy (src/proxy.ts)
 * sets these request headers on pages under /teams, and removes them from every other page request,
 * so only it decides that a request is the Teams tab's. Shared by the proxy and the server.
 */
export const SURFACE_HEADER = "x-ith-surface";
/** The path and query of a /teams page, for sending someone back there after the tab's sign-in. */
export const PATH_HEADER = "x-ith-path";

/** The Teams tab's pages: the portal inside Teams, signed in with Teams single sign-on. */
export function isTeamsPath(pathname: string): boolean {
  return pathname === "/teams" || pathname.startsWith("/teams/");
}

/** The same page on the full site, for "Open in browser": the tab's pages are the portal's. */
export function browserPathFor(teamsPath: string): string {
  const [path = "", query] = teamsPath.split("?", 2);
  const keep = query ? `?${query}` : "";
  const ticket = /^\/teams\/tickets\/([^/]+)$/.exec(path);
  if (ticket) return `/tickets/${ticket[1]}${keep}`;
  const request = /^\/teams\/request\/([^/]+)$/.exec(path);
  if (request) return `/portal/request/${request[1]}`;
  return "/portal";
}
