/**
 * Where the portal's shared pieces (the ticket and request forms, the reply box, file links) send
 * people and files: the browser portal, or the Teams tab (PLAN.md §13.2 "The tab"), whose pages and
 * uploads stay under /teams. Plain functions, for server and client components alike.
 */
export type PortalSurface = "browser" | "teams";

export function portalLinks(surface: PortalSurface) {
  const teams = surface === "teams";
  return {
    ticket: (key: string) => `${teams ? "/teams/tickets" : "/tickets"}/${key}`,
    file: (id: string) => `${teams ? "/teams/api/files" : "/api/files"}/${id}`,
    /** Where uploads go. */
    files: teams ? "/teams/api/files" : "/api/files",
  };
}
