import { correlateAction } from './live-core.js';

export const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
export const MAX_CHECKPOINTS = 20;
const tokenName = name => /(?:csrf|xsrf|requestverificationtoken|authenticity_token)/i.test(name) || name.toLowerCase() === '_token';

/** Record booleans/enums only. Never read a form value or raw body buffer. */
export function bodySignals(body, method) {
  if (!WRITE_METHODS.has(method)) return { kind: 'not-applicable', tokenField: false };
  if (body?.error || body?.raw) return { kind: 'unavailable', tokenField: false };
  if (body?.formData) return { kind: 'form', tokenField: Object.keys(body.formData).some(tokenName) };
  return { kind: 'empty', tokenField: false };
}

export function headerSignals(headers = []) {
  const names = new Set(headers.map(header => header.name.toLowerCase()));
  const contentType = headers.find(header => header.name.toLowerCase() === 'content-type')?.value?.split(';', 1)[0].trim().toLowerCase();
  const fetchSite = headers.find(header => header.name.toLowerCase() === 'sec-fetch-site')?.value;
  return { inspected: true, tokenHeader: [...names].some(tokenName), origin: names.has('origin'), referer: names.has('referer'),
    fetchSite: ['same-origin', 'same-site', 'cross-site', 'none'].includes(fetchSite) ? fetchSite : 'unknown',
    contentType: ({ 'application/x-www-form-urlencoded': 'form', 'multipart/form-data': 'multipart',
      'application/json': 'json', 'text/plain': 'text' })[contentType] ?? (contentType ? 'other' : 'none') };
}

export function authIntent(label = '') {
  const text = label.toLowerCase();
  if (/\b(?:log[\s_-]?out|sign[\s_-]?out)\b|ออกจากระบบ/.test(text)) return 'logout';
  if (/\b(?:log[\s_-]?in|sign[\s_-]?in)\b|เข้าสู่ระบบ/.test(text)) return 'login';
  return null;
}

function eligible(cookie, cookieId) {
  return cookie.valueState !== 'deletion' && (cookieId ? cookie.id === cookieId : cookie.category === 'auth');
}
function sentSessions(request, cookieId) {
  return request.cookies.filter(cookie => cookie.direction === 'sent' && eligible(cookie, cookieId));
}
function comparable(cookie) { return cookie.scopeKnown && !cookie.ambiguous && Number.isInteger(cookie.valueVersion); }
function describeCookie(cookie) { return `${cookie.name} · ${cookie.domain}${cookie.path ?? ''}`; }
function describeRequest(request) { return `${request.method} ${request.endpoint.host}${request.endpoint.path}`; }
function completed(request) { return Number.isFinite(request.completedAt) && typeof request.status === 'number' && request.status >= 200 && request.status < 400; }

/** Passive review leads only: never claim successful authentication or exploitation. */
export function analyzeCapture(capture, cookieId = '') {
  const requests = (capture?.requests ?? []).toSorted((a, b) => a.time - b.time);
  const actions = capture?.actions ?? [];
  const findings = new Map();
  const add = finding => {
    const previous = findings.get(finding.id);
    if (!previous) { findings.set(finding.id, { ...finding, occurrences: 1 }); return; }
    previous.occurrences++;
    previous.requestIds = [...new Set([...previous.requestIds, ...finding.requestIds])];
    previous.cookieIds = [...new Set([...previous.cookieIds, ...finding.cookieIds])];
    previous.lastSeen = Math.max(previous.lastSeen, finding.lastSeen);
    if (finding.source === 'manual') Object.assign(previous, { title: finding.title, summary: finding.summary, evidence: finding.evidence, source: finding.source });
  };
  const sessionFinding = (kind, cookie, source, before, after, requestIds, time) => add({
    id: JSON.stringify(['session', kind, cookie.id]), category: 'session', certainty: 'review', source,
    title: kind === 'logout' ? 'Same cookie value after logout' : 'Cookie value unchanged around login',
    summary: `${cookie.name} stayed on Version ${cookie.valueVersion}. ${source === 'manual' ? 'Compared at your checkpoints.' : 'The login/logout event is inferred; completion is unconfirmed.'}`,
    evidence: [describeCookie(cookie), before, after],
    limitation: kind === 'logout'
      ? 'The server may already have invalidated this value. Its presence, or an HTTP 200 response, does not prove access is still authenticated.'
      : 'This cookie may not carry authentication, and the login may not have succeeded. An unchanged value alone does not prove session fixation.',
    nextStep: kind === 'logout'
      ? 'Confirm this is the authentication cookie, then check whether the previous session still grants access to a protected resource after logout.'
      : 'Confirm successful login and the actual authentication cookie, then review whether the server renews or rebinds the session securely.',
    requestIds, cookieIds: [cookie.id], lastSeen: time,
  });

  const checkpoints = capture?.checkpoints ?? [];
  for (let index = 1; index < checkpoints.length; index++) {
    const after = checkpoints[index];
    const before = checkpoints[index - 1];
    if (!['login', 'logout'].includes(after.kind) || before.kind === after.kind) continue;
    for (const cookie of after.cookies.filter(cookie => eligible(cookie, cookieId) && comparable(cookie))) {
      const same = before.cookies.find(previous => previous.id === cookie.id && comparable(previous) && previous.valueVersion === cookie.valueVersion);
      if (!same) continue;
      const label = checkpoint => checkpoint.kind === 'baseline' ? 'Capture started' : `You marked ${checkpoint.kind === 'login' ? 'logged in' : 'logged out'}`;
      const related = requests.filter(request => request.time >= before.time && request.time <= after.time
        && request.cookies.some(item => item.id === cookie.id));
      sessionFinding(after.kind, cookie, 'manual', `${label(before)}: Version ${same.valueVersion}`,
        `${label(after)}: Version ${cookie.valueVersion}`, related.map(request => request.id), after.time);
    }
  }

  const seenActions = new Set();
  const boundaries = requests.filter(completed).map(request => {
    const action = correlateAction(request, actions).action;
    const pathIntent = request.endpoint.path.split('/').map(segment => /^(?:login|log-in|signin|sign-in|logout|log-out|signout|sign-out)$/i.test(segment) ? authIntent(segment) : null).find(Boolean);
    const actionIntent = ['click', 'submit'].includes(action?.kind) && (request.type === 'main_frame' || WRITE_METHODS.has(request.method)) ? authIntent(action.label) : null;
    const intent = pathIntent || actionIntent;
    if (intent && action && authIntent(action.label) === intent) {
      const key = `${action.id}:${intent}`;
      if (seenActions.has(key)) return null;
      seenActions.add(key);
    }
    return intent ? { request, intent } : null;
  }).filter(Boolean);
  for (let index = 0; index < boundaries.length; index++) {
    const { request, intent } = boundaries[index];
    const next = Math.min(boundaries[index + 1]?.request.time ?? Infinity,
      ...checkpoints.filter(checkpoint => checkpoint.time > request.completedAt).map(checkpoint => checkpoint.time));
    const later = requests.filter(item => item.time > request.completedAt && item.time < next
      && item.time - request.completedAt <= 60000 && completed(item));
    for (const cookie of sentSessions(request, cookieId).filter(comparable)) {
      const same = later.find(item => sentSessions(item, cookieId).some(after => comparable(after)
        && after.id === cookie.id && after.valueVersion === cookie.valueVersion));
      if (same) sessionFinding(intent, cookie, 'inferred', `Before / during ${intent}-like request: ${describeRequest(request)} · Version ${cookie.valueVersion}`,
        `Sent again afterwards: ${describeRequest(same)} · Version ${cookie.valueVersion}`, [request.id, same.id], same.time);
    }
  }

  let writeRequests = 0;
  let tokenSignals = 0;
  let uncertainBodies = 0;
  for (const request of requests) {
    if (!WRITE_METHODS.has(request.method) || !sentSessions(request, cookieId).length || !completed(request)) continue;
    writeRequests++;
    const signals = request.csrf;
    if (signals?.headers?.tokenHeader || signals?.body?.tokenField) { tokenSignals++; continue; }
    const knownBody = ['form', 'empty'].includes(signals?.body?.kind) && signals?.headers?.inspected === true;
    if (!knownBody) uncertainBodies++;
    const sessions = sentSessions(request, cookieId);
    const csrfCookies = request.cookies.filter(cookie => cookie.direction === 'sent' && cookie.category === 'csrf');
    const cookieOnly = csrfCookies.length > 0;
    const action = correlateAction(request, actions).action;
    const states = [...new Set(sessions.map(cookie => cookie.sameSite ?? 'unknown'))];
    add({ id: JSON.stringify(['csrf', knownBody ? 'review' : 'unknown', request.method, request.endpoint.url]), category: 'csrf',
      certainty: knownBody ? 'review' : 'unknown', source: 'request',
      title: knownBody ? (cookieOnly ? 'CSRF cookie without a request-token signal' : 'No CSRF token signal observed') : 'CSRF body coverage is unknown',
      summary: `${describeRequest(request)} · ${knownBody ? 'Session candidate sent; no recognized token header or form field.' : 'The body was not inspected, so a token may be present there.'}`,
      evidence: [describeRequest(request), ...(action ? [`Nearby action: ${action.label} (timing estimate)`] : []),
        `Session candidates: ${sessions.map(cookie => cookie.name).join(', ')}`,
        `Token header: ${signals?.headers?.inspected ? 'not observed' : 'unknown'} · Form token: ${knownBody ? 'not observed' : 'unknown'}`,
        `CSRF cookie: ${cookieOnly ? 'observed (cookie presence alone does not establish protection)' : 'not observed'}`,
        `SameSite: ${states.join(', ')} · Origin header: ${signals?.headers?.origin ? 'present' : 'not observed'} · Referer: ${signals?.headers?.referer ? 'present' : 'not observed'}`,
        `Content type: ${signals?.headers?.contentType ?? 'unknown'} · Fetch context: ${signals?.headers?.fetchSite ?? 'unknown'}`],
      limitation: 'The method may not change state. Server-side Origin/Referer checks, SameSite restrictions, custom tokens, or other defenses may protect it; their enforcement was not tested.',
      nextStep: 'Confirm that this action changes state and uses cookie authentication, then review its server-side CSRF defenses. Missing a CSRF cookie alone is not a vulnerability.',
      requestIds: [request.id], cookieIds: [...sessions, ...csrfCookies].map(cookie => cookie.id), lastSeen: request.time,
    });
  }
  return { findings: [...findings.values()].sort((a, b) => b.lastSeen - a.lastSeen), coverage: { writeRequests, tokenSignals, uncertainBodies } };
}
