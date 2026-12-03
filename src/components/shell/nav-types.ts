/** The main menu (the left sidebar), as the server builds it for one person: plain data for the client. */

export type NavIcon = "home" | "tickets" | "docs" | "admin" | "new" | "help" | "approvals";

export interface NavLink {
  href: string;
  label: string;
  icon?: NavIcon;
  /** A number on the right: open tickets in a queue, reviews waiting… */
  count?: number;
  /** Highlighted (it waits for this person) rather than a muted number. */
  countBadge?: boolean;
  testId?: string;
  countTestId?: string;
  /** Only this exact path, not the pages under it. */
  exact?: boolean;
  /** Also the current item on its path when the URL names none of its query values (the default queue). */
  isDefault?: boolean;
}

/** A small heading inside a group (Groups, Saved, Reports). */
export interface NavHeading {
  heading: string;
}

export type NavEntry = NavLink | NavHeading;

export type NavSection =
  { kind: "link"; link: NavLink } | { kind: "group"; id: string; label: string; icon: NavIcon; items: NavEntry[] };

export const isHeading = (e: NavEntry): e is NavHeading => "heading" in e;
