import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeCapture, authIntent, bodySignals, headerSignals } from '../review-signals.js';

const session = { id: 'sid', name: 'ci_session', domain: 'example.com', path: '/', category: 'auth',
  direction: 'sent', scopeKnown: true, valueVersion: 1, sameSite: 'lax' };
const csrfCookie = { ...session, id: 'csrf', name: 'csrf_token', category: 'csrf' };
function request(id, path, method = 'POST', time = 1000, extra = {}) {
  return { id, endpoint: { host: 'example.com', path, url: `https://example.com${path}` }, method,
    time, completedAt: time + 10, status: 200, frameId: 0, type: 'xmlhttprequest', cookies: [session],
    csrf: { headers: headerSignals([{ name: 'Content-Type', value: 'application/x-www-form-urlencoded' }]), body: bodySignals({ formData: { name: ['private'] } }, method) }, ...extra };
}
function capture(requests = [], extra = {}) { return { requests, actions: [], checkpoints: [], ...extra }; }

test('CSRF evidence reads field names only and keeps no header token values', () => {
  const formData = { get password() { throw Error('Do not read a field value'); }, get csrf_token() { throw Error('Do not read a token value'); } };
  assert.deepEqual(bodySignals({ formData }, 'POST'), { kind: 'form', tokenField: true });
  assert.equal(bodySignals({ raw: [{ bytes: new ArrayBuffer(8) }] }, 'POST').kind, 'unavailable');
  assert.equal(bodySignals({ error: 'unavailable' }, 'POST').kind, 'unavailable');
  const signals = headerSignals([{ name: 'X-CSRF-Token', value: 'SECRET' }, { name: 'Cookie', value: 'SECRET' },
    { name: 'Origin', value: 'https://private.example.com' }, { name: 'Sec-Fetch-Site', value: 'same-origin' }]);
  assert.equal(signals.tokenHeader, true);
  assert.equal(signals.origin, true);
  assert.equal(signals.fetchSite, 'same-origin');
  assert.equal(JSON.stringify(signals).includes('SECRET'), false);
  assert.equal(JSON.stringify(signals).includes('private.example'), false);
});

test('GET/HEAD, failed requests, no session candidates, and token signals do not create missing-CSRF findings', () => {
  const requests = [request('get', '/account', 'GET'), request('head', '/account', 'HEAD'), request('failure', '/update', 'POST', 1000, { status: 403 }),
    request('pending', '/update', 'POST', 1000, { completedAt: null }), request('anonymous', '/update', 'POST', 1000, { cookies: [] }),
    request('tokenHeader', '/update', 'POST', 1000, { csrf: { body: bodySignals(undefined, 'POST'), headers: headerSignals([{ name: 'X-XSRF-TOKEN', value: 'SECRET' }]) } }),
    request('tokenField', '/update', 'POST', 1000, { csrf: { body: bodySignals({ formData: { __RequestVerificationToken: ['SECRET'] } }, 'POST'), headers: headerSignals() } })];
  assert.equal(analyzeCapture(capture(requests)).findings.length, 0);
});

test('missing header/form token signals group repeated requests without claiming a vulnerability', () => {
  const analysis = analyzeCapture(capture([request('r1', '/update'), request('r2', '/update', 'POST', 2000)]));
  assert.equal(analysis.findings.length, 1);
  const finding = analysis.findings[0];
  assert.equal(finding.category, 'csrf');
  assert.equal(finding.certainty, 'review');
  assert.equal(finding.occurrences, 2);
  assert.deepEqual(finding.requestIds, ['r1', 'r2']);
  assert.match(finding.limitation, /Origin\/Referer/);
  assert.match(finding.limitation, /SameSite/);
  assert.equal(finding.evidence.some(item => item.includes('lax')), true);
});

test('a CSRF cookie alone does not prove protection, and uninspected JSON remains unknown', () => {
  const analysis = analyzeCapture(capture([request('cookieOnly', '/form', 'POST', 1000, { cookies: [session, csrfCookie] }),
    request('json', '/json', 'POST', 2000, { csrf: { headers: headerSignals([{ name: 'Content-Type', value: 'application/json' }]), body: bodySignals({ raw: [{}] }, 'POST') } })]));
  assert.match(analysis.findings.find(finding => finding.certainty === 'review').title, /CSRF cookie/);
  assert.equal(analysis.findings.filter(finding => finding.certainty === 'unknown').length, 1);
  assert.equal(analysis.coverage.uncertainBodies, 1);
});

test('logout sends the old value normally; only a later request reusing it creates a session lead', () => {
  const logout = request('logout', '/logout', 'POST', 1000);
  assert.equal(analyzeCapture(capture([logout])).findings.filter(finding => finding.category === 'session').length, 0);
  const later = request('later', '/account', 'GET', 2500);
  const finding = analyzeCapture(capture([logout, later])).findings.find(item => item.category === 'session');
  assert.ok(finding);
  assert.equal(finding.source, 'inferred');
  assert.deepEqual(finding.requestIds, ['logout', 'later']);
  assert.match(finding.limitation, /invalidated/);
  assert.equal(analyzeCapture(capture([logout, { ...later, cookies: [{ ...session, valueVersion: 2 }] }])).findings.filter(item => item.category === 'session').length, 0);
  assert.equal(analyzeCapture(capture([{ ...logout, status: 401 }, later])).findings.filter(item => item.category === 'session').length, 0);
});

test('manual login/logout checkpoints compare known scoped values and ignore ordinary rotations', () => {
  const markers = [{ kind: 'baseline', time: 0, cookies: [session] }, { kind: 'login', time: 1000, cookies: [session] },
    { kind: 'logout', time: 2000, cookies: [session] }];
  const analysis = analyzeCapture(capture([], { checkpoints: markers }));
  assert.equal(analysis.findings.length, 2);
  assert.equal(analysis.findings.every(finding => finding.source === 'manual' && finding.certainty === 'review'), true);
  assert.equal(analyzeCapture(capture([], { checkpoints: [markers[0], { ...markers[1], cookies: [{ ...session, valueVersion: 2 }] }, { ...markers[2], cookies: [] }] })).findings.length, 0);
  assert.equal(analyzeCapture(capture([], { checkpoints: markers.map(marker => ({ ...marker, cookies: [{ ...session, ambiguous: true }] })) })).findings.length, 0);
});

test('cookie selection filters irrelevant sessions and permits an explicitly selected custom cookie', () => {
  const custom = { ...session, id: 'custom', category: 'unknown', name: 'opaque' };
  const data = capture([request('r', '/update', 'POST', 1000, { cookies: [custom] })]);
  assert.equal(analyzeCapture(data).findings.length, 0);
  assert.equal(analyzeCapture(data, 'custom').findings.length, 1);
  assert.equal(analyzeCapture(capture([request('r', '/update')]), 'different').findings.length, 0);
});

test('auth intent supports common labels and does not interpret unrelated action names', () => {
  assert.equal(authIntent('Click Sign out'), 'logout');
  assert.equal(authIntent('Click เข้าสู่ระบบ'), 'login');
  assert.equal(authIntent('Click Load account'), null);
  const actions = [{ id: 'a1', kind: 'click', label: 'Click Sign out', time: 990, frameId: 0 }];
  const data = capture([request('logout', '/finish', 'POST', 1000), request('return', '/home', 'GET', 1050), request('later', '/account', 'GET', 1600)], { actions });
  assert.equal(analyzeCapture(data).findings.filter(finding => finding.category === 'session').length, 1);
});
