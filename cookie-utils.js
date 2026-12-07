import { getDomain } from './vendor/tldts/index.esm.min.js';

/** Chrome checks permissions against each cookie's domain, not just the tab. */
export function cookiePermissionOrigins(hostname) {
  // Include private suffixes: alice.github.io must not expand to github.io.
  const domain = getDomain(hostname, { allowPrivateDomains: true });
  const hosts = [hostname];
  if (domain && hostname.endsWith(`.${domain}`)) {
    let parent = hostname;
    while (parent !== domain) {
      parent = parent.slice(parent.indexOf('.') + 1);
      hosts.push(parent);
    }
  }
  // Match each separately declared optional scheme. Chrome does not combine
  // http://*/* and https://*/* when validating a requested *://host/* pattern.
  return hosts.flatMap(host => [`http://${host}/*`, `https://${host}/*`]);
}

/** Limit cookie inspection to an HTTP(S) page, excluding query/fragment secrets. */
export function pageContext(rawUrl) {
  const url = new URL(rawUrl);
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw new Error('Open an HTTP or HTTPS website, then open RawCookie again.');
  }
  url.username = '';
  url.password = '';
  url.search = '';
  url.hash = '';
  return { url: url.href, hostname: url.hostname, permissions: cookiePermissionOrigins(url.hostname) };
}

/** Explicit allowlist: raw values must never reach the UI or retained state. */
export function cookieMetadata(cookie) {
  return {
    name: cookie.name,
    domain: cookie.domain,
    path: cookie.path,
    secure: cookie.secure,
    httpOnly: cookie.httpOnly,
    sameSite: cookie.sameSite,
    hostOnly: cookie.hostOnly,
    session: cookie.session,
    expirationDate: cookie.expirationDate ?? null,
  };
}

export function sameSiteLabel(value) {
  return { strict: 'Strict', lax: 'Lax', no_restriction: 'None', unspecified: 'Not set' }[value] ?? 'Unknown';
}

export function expirationLabel(cookie) {
  if (cookie.session) return 'Session';
  if (cookie.expirationDate === null) return 'Unknown';
  const date = new Date(cookie.expirationDate * 1000);
  return Number.isNaN(date.getTime()) ? 'Unknown' : date.toLocaleString();
}

export function filterCookies(cookies, query) {
  const search = query.trim().toLowerCase();
  return cookies.filter(cookie => [cookie.name, cookie.domain, cookie.path]
    .some(value => value.toLowerCase().includes(search)));
}
