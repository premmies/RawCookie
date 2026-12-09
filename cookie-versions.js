import { classifyCookie, cookieStarKey, matchesCookieView } from './cookie-classifier.js';
import { cookieMatchesUrl, mappedCookie, responseCookieMetadata } from './live-core.js';

export const MAX_VALUE_VERSIONS = 4000;
const hex = bytes => Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');

export function createValueTracker() {
  return { key: hex(crypto.getRandomValues(new Uint8Array(32))), total: 0, scopes: {} };
}

/** The random key and digests live only in extension session memory. */
export async function createFingerprinter(tracker) {
  const key = await crypto.subtle.importKey('raw', Uint8Array.from(tracker.key.match(/../g), pair => parseInt(pair, 16)),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return async (identity, value) => {
    const bytes = new TextEncoder().encode(JSON.stringify([identity, value]));
    const digest = await crypto.subtle.sign('HMAC', key, bytes);
    return hex(new Uint8Array(digest));
  };
}

/** Assign a stable version to each distinct observed value for one cookie scope. */
export function rememberValue(tracker, identity, digest, time) {
  const versions = tracker.scopes[identity] ?? [];
  let entry = versions.find(item => item.digest === digest);
  if (!entry) {
    if (tracker.total >= MAX_VALUE_VERSIONS) return { valueVersion: null, valueState: 'limit' };
    entry = { digest, version: versions.length + 1, firstSeen: time };
    versions.push(entry);
    tracker.scopes[identity] = versions;
    tracker.total++;
  }
  return { valueVersion: entry.version, valueFirstSeen: entry.firstSeen };
}

// These transient inputs contain values. They must never enter stored state or UI.
export function requestCookiePairs(headers = []) {
  const pairs = [];
  for (const header of headers) {
    if (header.name.toLowerCase() !== 'cookie' || typeof header.value !== 'string') continue;
    for (const pair of header.value.split(';')) {
      const equals = pair.indexOf('=');
      const name = pair.slice(0, equals).trim();
      if (equals > 0 && name.length <= 256) pairs.push({ name, value: pair.slice(equals + 1).trim() });
      if (pairs.length === 100) return pairs;
    }
  }
  return pairs;
}

function requestsDeletion(headerValue, time) {
  let maxAge;
  let expires;
  for (const attribute of headerValue.split(';').slice(1)) {
    const equals = attribute.indexOf('=');
    if (equals < 0) continue;
    const name = attribute.slice(0, equals).trim().toLowerCase();
    const value = attribute.slice(equals + 1).trim();
    if (name === 'max-age' && /^-?\d+$/.test(value)) maxAge = Number(value);
    if (name === 'expires') expires = Date.parse(value);
  }
  return maxAge !== undefined ? maxAge <= 0 : Number.isFinite(expires) && expires <= time;
}

export function responseCookieInputs(headers = [], url, time) {
  const result = [];
  for (const header of headers) {
    const cookie = responseCookieMetadata([header], url)[0];
    if (!cookie) continue;
    const pair = header.value.split(';', 1)[0];
    result.push({ cookie, value: pair.slice(pair.indexOf('=') + 1).trim(), deletion: requestsDeletion(header.value, time) });
    if (result.length === 100) break;
  }
  return result;
}

export async function versionedSentCookies(pairs, url, catalog, storeId, stars, tracker, fingerprint, time) {
  const result = [];
  for (const pair of pairs) {
    const candidates = catalog.filter(cookie => cookie.name === pair.name && cookieMatchesUrl(cookie, url)
      && matchesCookieView(cookie, 'important', stars, storeId));
    const candidatesWithDigests = await Promise.all(candidates.map(async cookie => {
      const id = cookieStarKey(cookie, storeId);
      return { cookie, id, digest: await fingerprint(id, pair.value) };
    }));
    let matches = candidatesWithDigests;
    if (candidates.length > 1 || pairs.filter(item => item.name === pair.name).length > 1) {
      // A Cookie header has no scope. Compare against known scoped values rather
      // than assigning every same-named value to every matching domain/path.
      matches = candidatesWithDigests.filter(candidate => tracker.scopes[candidate.id]?.some(item => item.digest === candidate.digest));
    }
    if (!matches.length) {
      const important = ['auth', 'csrf'].includes(classifyCookie(pair).category) || candidates.length > 0;
      if (important) result.push({ ...mappedCookie({ name: pair.name, domain: new URL(url).hostname, path: null }, storeId, stars, false),
        valueVersion: null, valueState: 'scope', direction: 'sent' });
      continue;
    }
    for (const candidate of matches) {
      result.push({ ...mappedCookie(candidate.cookie, storeId, stars), ambiguous: matches.length > 1,
        ...rememberValue(tracker, candidate.id, candidate.digest, time), direction: 'sent' });
    }
  }
  return result.filter((cookie, index) => result.findIndex(other => cookieVersionKey(other) === cookieVersionKey(cookie)) === index);
}

export async function versionedResponseCookies(inputs, storeId, stars, tracker, fingerprint, time) {
  const result = [];
  for (const { cookie, value, deletion } of inputs) {
    if (!matchesCookieView(cookie, 'important', stars, storeId)) continue;
    const metadata = mappedCookie(cookie, storeId, stars);
    const version = deletion ? { valueVersion: null, valueState: 'deletion' }
      : rememberValue(tracker, metadata.id, await fingerprint(metadata.id, value), time);
    result.push({ ...metadata, ...version, direction: 'set' });
  }
  return result;
}

export function cookieVersionKey(cookie) {
  return JSON.stringify([cookie.id, cookie.valueVersion ?? cookie.valueState ?? 'unknown']);
}

export function cookieVersionLabel(cookie) {
  if (cookie.valueVersion) return `Version ${cookie.valueVersion}`;
  if (cookie.valueState === 'deletion') return 'Clear requested';
  return 'Version unresolved';
}
