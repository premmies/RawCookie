export const COOKIE_VIEWS = [
  { id: 'all', label: 'All' },
  { id: 'important', label: 'Important' },
  { id: 'auth', label: 'Session / auth' },
  { id: 'csrf', label: 'CSRF' },
  { id: 'analytics', label: 'Analytics / ads' },
  { id: 'starred', label: 'Starred ★' },
];

const analyticsRules = [
  [/^_ga(?:_|$)/, 'Google Analytics'],
  [/^_fb[pc]$/, 'Meta Pixel'],
  [/^(?:_ttp|_tt_enable_cookie)$/, 'TikTok Pixel'],
  [/^(?:__gads|__gpi|__eoi|_gcl_au)$/, 'Google advertising'],
  [/^__exponea_(?:etc|time2)__$/, 'Bloomreach / Exponea'],
];

/** Name-based hints only: no cookie values, flags, or lifetime imply a purpose. */
export function classifyCookie({ name }) {
  const lower = name.toLowerCase();
  // Recognized analytics patterns take precedence over generic session wording.
  for (const [pattern, provider] of analyticsRules) {
    if (pattern.test(lower)) {
      return {
        category: 'analytics', label: 'Analytics / ads candidate',
        reason: `The name matches a ${provider} cookie convention. Its use on this site has not been verified.`,
      };
    }
  }
  const normalized = name.replace(/^__(?:Host|Secure)-/, '')
    .replace(/([a-z])([A-Z])/g, '$1_$2').toLowerCase();
  if (/(?:^|[_.-])(?:csrf|xsrf)(?:$|[_.-])/.test(normalized)
      || normalized === 'csrftoken' || normalized === 'csrfmiddlewaretoken') {
    return {
      category: 'csrf', label: 'CSRF candidate',
      reason: 'The name contains a CSRF or XSRF token convention. This does not prove that the site validates the token.',
    };
  }
  if (['phpsessid', 'jsessionid', 'token'].includes(normalized)
      || /(?:^|[_.-])(?:session(?:id)?|sessid|sid|auth|authentication|authorization|jwt|access[_.-]?token|refresh[_.-]?token|id[_.-]?token|remember[_.-]?token)(?:$|[_.-])/.test(normalized)) {
    return {
      category: 'auth', label: 'Session / auth candidate',
      reason: 'The name suggests session state or an authentication token. It may serve another purpose; login use is not confirmed.',
    };
  }
  return {
    category: 'unknown', label: 'Unclassified',
    reason: 'No name-based rule matched. This cookie may still matter. Star it to include it in Important.',
  };
}

/** Store a bookmark identity, never values, expiry, flags, or a page URL. */
export function cookieStarKey(cookie, storeId) {
  return `rawcookie.star.v1:${JSON.stringify([storeId, cookie.domain, cookie.path, cookie.name])}`;
}

export function matchesCookieView(cookie, view, starredKeys, storeId) {
  if (view === 'all') return true;
  const starred = starredKeys.has(cookieStarKey(cookie, storeId));
  if (view === 'starred') return starred;
  const { category } = classifyCookie(cookie);
  if (view === 'important') return starred || category === 'auth' || category === 'csrf';
  return view === category;
}
