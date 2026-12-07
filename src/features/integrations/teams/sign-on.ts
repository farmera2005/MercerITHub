/**
 * Teams single sign-on for the tab (PLAN.md §13.1 C): what IT Hub's Microsoft sign-in app needs, in
 * one place for the manual steps (Admin → Teams) and "Set it up for me" (decision 43).
 */

/** The scope Teams asks the sign-in app for on the person's behalf. */
export const TAB_SCOPE = "access_as_user";

/** Teams' own apps, pre-authorized for that scope: desktop and mobile, and web. */
export const TEAMS_CLIENT_IDS = ["1fec8e78-bce4-4aaf-ab1b-5451cc387264", "5e3ce6c0-2b1f-4285-8d4b-75ee78787346"];

/** The Application ID URI Teams single sign-on needs on the sign-in app. */
export function applicationIdUri(internetUrl: string, signInClientId: string): string {
  return `api://${new URL(internetUrl).host}/${signInClientId}`;
}
