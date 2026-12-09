import test from 'node:test';
import assert from 'node:assert/strict';
import { cookieStarKey } from '../cookie-classifier.js';
import { createValueTracker, createFingerprinter, rememberValue, requestCookiePairs, responseCookieInputs,
  versionedSentCookies, versionedResponseCookies, cookieVersionKey, MAX_VALUE_VERSIONS } from '../cookie-versions.js';
import { buildMap } from '../map-model.js';
import { safeEndpoint } from '../live-core.js';

const session = { name: 'ltat_session', domain: 'www.example.com', path: '/', hostOnly: true, httpOnly: true };
const url = 'https://www.example.com/account';
const secret = 'SECRET-SYNTHETIC-SESSION-VALUE';
async function setup() {
  const tracker = createValueTracker();
  return { tracker, fingerprint: await createFingerprinter(tracker) };
}

test('same values reuse their version; a rotated value separates and an old value returns to its original version', async () => {
  const { tracker, fingerprint } = await setup();
  const id = cookieStarKey(session, '0');
  const old = await fingerprint(id, secret);
  const rotated = await fingerprint(id, `${secret}-ROTATED`);
  assert.equal(rememberValue(tracker, id, old, 1).valueVersion, 1);
  assert.equal(rememberValue(tracker, id, old, 2).valueVersion, 1);
  assert.equal(rememberValue(tracker, id, rotated, 3).valueVersion, 2);
  assert.deepEqual(rememberValue(tracker, id, old, 4), { valueVersion: 1, valueFirstSeen: 1 });
  assert.equal(tracker.total, 2);
  assert.equal(JSON.stringify(tracker).includes(secret), false);
});

test('fingerprints are scoped to the cookie identity and capture, and survive worker serialization', async () => {
  const { tracker, fingerprint } = await setup();
  const id = cookieStarKey(session, '0');
  const digest = await fingerprint(id, secret);
  rememberValue(tracker, id, digest, 1);
  const restored = JSON.parse(JSON.stringify(tracker));
  const restoredFingerprint = await createFingerprinter(restored);
  assert.equal(rememberValue(restored, id, await restoredFingerprint(id, secret), 2).valueVersion, 1);
  const next = await setup();
  assert.notEqual(await next.fingerprint(id, secret), digest);
  assert.notEqual(await fingerprint(cookieStarKey(session, '1'), secret), digest);
  assert.notEqual(await fingerprint(cookieStarKey({ ...session, path: '/admin' }, '0'), secret), digest);
});

test('a request sending the old value and setting a new one gets two separate graph nodes', async () => {
  const { tracker, fingerprint } = await setup();
  const id = cookieStarKey(session, '0');
  rememberValue(tracker, id, await fingerprint(id, secret), 1);
  const sent = await versionedSentCookies(requestCookiePairs([{ name: 'Cookie', value: `ltat_session=${secret}; _ga=ignored` }]),
    url, [session], '0', new Set(), tracker, fingerprint, 2);
  const set = await versionedResponseCookies(responseCookieInputs([{ name: 'Set-Cookie', value: `ltat_session=${secret}-ROTATED; Path=/; HttpOnly` }], url, 3),
    '0', new Set(), tracker, fingerprint, 3);
  assert.equal(sent[0].valueVersion, 1);
  assert.equal(set[0].valueVersion, 2);
  assert.equal(sent.length, 1);
  assert.notEqual(cookieVersionKey(sent[0]), cookieVersionKey(set[0]));
  const capture = { actions: [], requests: [{ id: 'r1', method: 'GET', endpoint: safeEndpoint(url), time: 2, frameId: 0, cookies: [...sent, ...set] }] };
  const graph = buildMap(capture);
  assert.equal(graph.columns[2].length, 2);
  assert.deepEqual(graph.columns[2].map(node => node.title), ['ltat_session · Version 1', 'ltat_session · Version 2']);
  assert.equal(JSON.stringify(capture).includes(secret), false);
  assert.equal(JSON.stringify(capture).includes(tracker.key), false);
  assert.equal(JSON.stringify(capture).includes(tracker.scopes[id][0].digest), false);
});

test('late old requests use their actual value even after the cookie catalog rotates', async () => {
  const { tracker, fingerprint } = await setup();
  const id = cookieStarKey(session, '0');
  rememberValue(tracker, id, await fingerprint(id, secret), 1);
  rememberValue(tracker, id, await fingerprint(id, `${secret}-ROTATED`), 2);
  const sent = await versionedSentCookies([{ name: 'ltat_session', value: secret }], url, [session], '0', new Set(), tracker, fingerprint, 3);
  assert.equal(sent[0].valueVersion, 1);
});

test('same-name cookie scopes are matched by known value without inventing versions in other scopes', async () => {
  const { tracker, fingerprint } = await setup();
  const scoped = { ...session, domain: '.example.com', hostOnly: false };
  rememberValue(tracker, cookieStarKey(session, '0'), await fingerprint(cookieStarKey(session, '0'), secret), 1);
  rememberValue(tracker, cookieStarKey(scoped, '0'), await fingerprint(cookieStarKey(scoped, '0'), 'OTHER-VALUE'), 1);
  const result = await versionedSentCookies([{ name: 'ltat_session', value: secret }, { name: 'ltat_session', value: 'OTHER-VALUE' }],
    url, [session, scoped], '0', new Set(), tracker, fingerprint, 2);
  assert.deepEqual(result.map(cookie => [cookie.domain, cookie.valueVersion]), [['www.example.com', 1], ['.example.com', 1]]);
  const unresolved = await versionedSentCookies([{ name: 'ltat_session', value: 'UNRESOLVED' }],
    url, [session, scoped], '0', new Set(), tracker, fingerprint, 3);
  assert.equal(unresolved[0].scopeKnown, false);
  assert.equal(unresolved[0].valueVersion, null);
  assert.equal(tracker.total, 2);
});

test('rewriting expiry or flags with the same value does not create a new version; deletion is separate', async () => {
  const { tracker, fingerprint } = await setup();
  const response = value => responseCookieInputs([{ name: 'Set-Cookie', value }], url, 1000);
  const set = inputs => versionedResponseCookies(inputs, '0', new Set(), tracker, fingerprint, 1000);
  const first = await set(response(`ltat_session=${secret}; Path=/; HttpOnly`));
  const rewrite = await set(response(`ltat_session=${secret}; Path=/; Secure; Max-Age=600`));
  assert.equal(first[0].valueVersion, rewrite[0].valueVersion);
  const deletion = await set(response('ltat_session=; Path=/; Max-Age=0'));
  assert.equal(deletion[0].valueState, 'deletion');
  assert.equal(deletion[0].valueVersion, null);
  assert.equal(tracker.total, 1);
  assert.equal(response('ltat_session=; Expires=Thu, 01 Jan 1970 00:00:00 GMT')[0].deletion, true);
  assert.equal(response('ltat_session=; Max-Age=300; Expires=Thu, 01 Jan 1970 00:00:00 GMT')[0].deletion, false);
  const emptyValue = await set(response('ltat_session=; Path=/'));
  assert.equal(emptyValue[0].valueVersion, 2);
});

test('tracking is bounded without reassigning retained version numbers', async () => {
  const { tracker, fingerprint } = await setup();
  const id = cookieStarKey(session, '0');
  const digest = await fingerprint(id, secret);
  rememberValue(tracker, id, digest, 1);
  tracker.total = MAX_VALUE_VERSIONS;
  assert.equal(rememberValue(tracker, id, digest, 2).valueVersion, 1);
  assert.equal(rememberValue(tracker, id, await fingerprint(id, 'new'), 3).valueState, 'limit');
  assert.equal(tracker.scopes[id].length, 1);
});
