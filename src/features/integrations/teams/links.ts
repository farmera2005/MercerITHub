/** The personal tab's entity ID in the app package (manifest.ts). */
export const TAB_ENTITY_ID = "ithub";

/**
 * A Teams deep link to IT Hub's tab (PLAN.md §13.1 F), opened at a ticket: Teams gives the tab the
 * key as its sub-page (TeamsJS' page.subPageId), and the tab opens /teams/tickets/KEY.
 */
export function tabDeepLink(appId: string, subPageId?: string): string {
  const base = `https://teams.microsoft.com/l/entity/${encodeURIComponent(appId)}/${TAB_ENTITY_ID}`;
  return subPageId ? `${base}?context=${encodeURIComponent(JSON.stringify({ subEntityId: subPageId }))}` : base;
}
