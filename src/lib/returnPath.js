/**
 * Where someone goes after signing in: the page they first asked for, such as a
 * chat opened from an email.
 */

const HOME = "/dashboard";

/**
 * The address can be written by anyone, so only a path inside this app counts.
 * It is checked after the browser's own parser has read it, because `/\host`
 * and `/x/..//host` also lead to another site.
 */
export function returnPath(search, origin) {
  const wanted = new URLSearchParams(search).get("next");
  if (!wanted?.startsWith("/")) return HOME;
  try {
    const url = new URL(wanted, origin);
    if (url.origin !== origin || url.pathname.startsWith("//") || /^\/login(\/|$)/.test(url.pathname)) return HOME;
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return HOME;
  }
}

/** The sign-in page, remembering the page it was opened from. */
export function loginPath({ pathname, search }) {
  const from = `${pathname}${search}`;
  return from === HOME ? "/login" : `/login?${new URLSearchParams({ next: from })}`;
}
