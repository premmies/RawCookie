import { getDomain } from './vendor/tldts/index.esm.min.js';
import { classifyCookie, cookieStarKey, matchesCookieView } from './cookie-classifier.js';

export const LIVE_KEY = 'rawcookie.live.v1';
export const MAX_REQUESTS = 250;
export const MAX_ACTIONS = 150;
export const CORRELATION_MS = 1500;
export const MAX_TRACKED_TABS = 16;

export function siteScope(rawUrl) {
  const url = new URL(rawUrl);
  if (!['http:', 'https:'].includes(url.protocol)) throw Error('Open an HTTP or HTTPS website first.');
  const domain = getDomain(url.hostname, { allowPrivateDomains: true });
  const site = domain || url.hostname;
  const pattern = domain ? `*.${site}` : site;
  return { site, origins: [`http://${pattern}/*`, `https://${pattern}/*`] };
}

export function inSite(rawUrl, site) {
  try {
    const url = new URL(rawUrl);
    return ['http:', 'https:'].includes(url.protocol)
      && (url.hostname === site || url.hostname.endsWith(`.${site}`));
  } catch { return false; }
}

export function trackedTab(capture, tabId) {
  return capture?.trackedTabs?.find(tab => tab.tabId === tabId)
    ?? (!capture?.trackedTabs && capture?.tabId === tabId ? capture : null);
}

export function canObserveRequest(capture, details) {
  const tab = trackedTab(capture, details.tabId);
  return !!capture?.active && !!tab && inSite(details.url, capture.site)
    // Keep the return navigation observable while waiting on a login provider.
    // Subresources requested by the off-site page must stay outside the map.
    && (!tab.waitingForSite || details.type === 'main_frame');
}

/** Strip queries, fragments, credentials, and obvious identifiers from paths. */
export function safeEndpoint(rawUrl) {
  const url = new URL(rawUrl);
  if (!['http:', 'https:'].includes(url.protocol)) throw Error('Unsupported URL');
  const segments = url.pathname.split('/');
  const path = segments.map((segment, index) => {
    let decoded;
    try { decoded = decodeURIComponent(segment); } catch { decoded = segment; }
    const previous = segments[index - 1] || '';
    return /^(?:reset|reset-password|token|verify|confirmation|password-reset)$/i.test(previous)
      || /[@;=]/.test(decoded) || /^\d+$/.test(decoded)
      || /^[a-f\d]{8}-[a-f\d-]{27,}$/i.test(decoded)
      || decoded.length > 48 || /^[A-Za-z\d_-]{24,}$/.test(decoded)
      ? ':id' : segment;
  }).join('/').slice(0, 300);
  return { host: url.host, origin: url.origin, path, url: `${url.origin}${path}` };
}

export function requestCookieNames(headers = []) {
  const names = new Set();
  for (const header of headers) {
    if (header.name.toLowerCase() !== 'cookie' || typeof header.value !== 'string') continue;
    for (const pair of header.value.split(';')) {
      const equals = pair.indexOf('=');
      const name = pair.slice(0, equals).trim();
      if (equals > 0 && name.length <= 256) names.add(name);
    }
  }
  return [...names].slice(0, 100);
}

/** Only metadata from Set-Cookie is returned; acceptance by Chrome is not implied. */
export function responseCookieMetadata(headers = [], rawUrl) {
  const url = new URL(rawUrl);
  const cookies = [];
  for (const header of headers) {
    if (header.name.toLowerCase() !== 'set-cookie' || typeof header.value !== 'string') continue;
    const [pair, ...attributes] = header.value.split(';');
    const equals = pair.indexOf('=');
    if (equals <= 0) continue;
    const name = pair.slice(0, equals).trim();
    if (name.length > 256) continue;
    const cookie = { name, domain: url.hostname, hostOnly: true,
      path: url.pathname.slice(0, url.pathname.lastIndexOf('/')) || '/', secure: false, partitioned: false };
    for (const attribute of attributes) {
      const separator = attribute.indexOf('=');
      const key = (separator < 0 ? attribute : attribute.slice(0, separator)).trim().toLowerCase();
      const value = separator < 0 ? '' : attribute.slice(separator + 1).trim();
      if (key === 'domain') { cookie.domain = `.${value.replace(/^\./, '').toLowerCase()}`; cookie.hostOnly = false; }
      if (key === 'path' && value.startsWith('/')) cookie.path = value.slice(0, 300);
      if (key === 'secure') cookie.secure = true;
      if (key === 'partitioned') cookie.partitioned = true;
    }
    if (!cookie.partitioned && cookieMatchesUrl({ ...cookie, path: '/', secure: false }, rawUrl)) cookies.push(cookie);
  }
  return cookies.slice(0, 100);
}

export function cookieMatchesUrl(cookie, rawUrl) {
  const url = new URL(rawUrl);
  const domain = cookie.domain.replace(/^\./, '');
  const hostMatches = url.hostname === domain || (!cookie.hostOnly && url.hostname.endsWith(`.${domain}`));
  const path = cookie.path || '/';
  const pathMatches = url.pathname === path || (url.pathname.startsWith(path)
    && (path.endsWith('/') || url.pathname[path.length] === '/'));
  return hostMatches && pathMatches && (!cookie.secure || url.protocol === 'https:');
}

export function mappedCookie(cookie, storeId, stars, scopeKnown = true) {
  const classification = classifyCookie(cookie);
  return { id: cookieStarKey(cookie, storeId), name: cookie.name, domain: cookie.domain,
    path: cookie.path, category: classification.category, label: classification.label,
    starred: stars.has(cookieStarKey(cookie, storeId)), scopeKnown,
    sameSite: cookie.sameSite ?? 'unknown' };
}

export function sentImportantCookies(names, rawUrl, catalog, storeId, stars) {
  const result = [];
  for (const name of names) {
    const matches = catalog.filter(cookie => cookie.name === name && cookieMatchesUrl(cookie, rawUrl)
      && matchesCookieView(cookie, 'important', stars, storeId));
    if (matches.length) {
      result.push(...matches.map(cookie => ({ ...mappedCookie(cookie, storeId, stars), ambiguous: matches.length > 1 })));
    } else if (['auth', 'csrf'].includes(classifyCookie({ name }).category)) {
      // Cookies can change between header emission and the cookie-change event.
      result.push(mappedCookie({ name, domain: new URL(rawUrl).hostname, path: null }, storeId, stars, false));
    }
  }
  return result;
}

export function correlateAction(request, actions) {
  const candidates = actions.filter(action => action.tabId === request.tabId && action.frameId === request.frameId
    && action.time <= request.time && request.time - action.time <= CORRELATION_MS);
  const human = candidates.filter(action => ['click', 'submit'].includes(action.kind));
  const choices = human.length ? human : candidates;
  const action = choices.toReversed().sort((a, b) => b.time - a.time)[0] ?? null;
  return { action, ambiguous: choices.length > 1,
    reason: action ? `Nearest prior ${action.kind} in this tab within ${CORRELATION_MS / 1000}s; timing estimate${choices.length > 1 ? ` (${choices.length} possible actions)` : ''}.` : 'No recent action in this tab and frame; background or unknown trigger.' };
}

export function newCapture({ site, tabId, storeId }) {
  return { version: 4, runId: crypto.randomUUID(), active: true, waitingForSite: false,
    trackedTabs: [{ tabId, waitingForSite: false }], site, tabId, storeId, valueTracker: null, checkpoints: [],
    startedAt: Date.now(), stoppedReason: '', error: '', nextId: 1,
    observedRequests: 0, dropped: 0, actions: [], requests: [], pending: {}, catalog: [] };
}
