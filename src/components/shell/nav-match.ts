import { isHeading, type NavLink, type NavSection } from "./nav-types";

/**
 * How well a link matches the current address; the best match is the current item (one at most).
 * A queue link matches when the address has all its query values (more of them: a better match).
 */
function score(link: NavLink, path: string, params: URLSearchParams): number {
  const url = new URL(link.href, "http://x");
  const query = [...url.searchParams.entries()];
  if (query.length) {
    if (url.pathname !== path) return -1;
    if (query.every(([k, v]) => params.get(k) === v)) return 100 + query.length;
    return link.isDefault && query.every(([k]) => !params.has(k)) ? 50 : -1;
  }
  if (url.pathname === path) return 10 + url.pathname.length / 1000;
  if (!link.exact && path.startsWith(`${url.pathname}/`)) return 1 + url.pathname.length / 1000;
  return -1;
}

export function currentHref(sections: NavSection[], path: string, params: URLSearchParams): string | undefined {
  const links = sections.flatMap((s) =>
    s.kind === "link" ? [s.link] : s.items.filter((e): e is NavLink => !isHeading(e)),
  );
  let best: { href: string; score: number } | undefined;
  for (const l of links) {
    const s = score(l, path, params);
    if (s >= 0 && (!best || s > best.score)) best = { href: l.href, score: s };
  }
  return best?.href;
}
