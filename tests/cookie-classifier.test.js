import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyCookie, cookieStarKey, matchesCookieView } from '../cookie-classifier.js';

test('common session and authentication names are candidates, not confirmed purposes', () => {
  for (const name of ['session_id', 'PHPSESSID', 'JSESSIONID', 'connect.sid', 'accessToken', '__Secure-next-auth.session-token', '__Host-authjs.session-token']) {
    const label = classifyCookie({ name });
    assert.equal(label.category, 'auth', name);
    assert.match(label.label, /candidate/);
    assert.match(label.reason, /not confirmed/);
  }
});

test('CSRF conventions take precedence over generic authentication words', () => {
  for (const name of ['csrf_token', 'XSRF-TOKEN', 'csrftoken', 'csrfmiddlewaretoken', '__Host-csrfToken', 'auth.csrf-token']) {
    assert.equal(classifyCookie({ name }).category, 'csrf', name);
  }
});

test('recognized analytics session names do not become authentication candidates', () => {
  for (const name of ['_ga', '_ga_session', '_fbp', '_ttp', '__gpi', '__exponea_etc__']) {
    assert.equal(classifyCookie({ name }).category, 'analytics', name);
  }
});

test('security flags, session lifetime, and unrelated substrings do not imply authentication', () => {
  for (const name of ['preferences', '__cf_bm', 'outside', 'author', 'sessional', '_garden', '']) {
    assert.equal(classifyCookie({ name, session: true, httpOnly: true, secure: true }).category, 'unknown', name);
  }
});

test('classification never reads cookie values', () => {
  const cookie = { name: 'session_id', get value() { throw Error('Do not read session secrets'); } };
  assert.equal(classifyCookie(cookie).category, 'auth');
});

test('stars survive value rotation and stay separate across domain, path, and cookie store', () => {
  const cookie = { name: 'session_id', domain: '.example.com', path: '/', value: 'old-secret' };
  const key = cookieStarKey(cookie, '0');
  assert.equal(cookieStarKey({ ...cookie, value: 'new-secret', expirationDate: 99 }, '0'), key);
  assert.notEqual(cookieStarKey({ ...cookie, domain: 'app.example.com' }, '0'), key);
  assert.notEqual(cookieStarKey({ ...cookie, path: '/admin' }, '0'), key);
  assert.notEqual(cookieStarKey(cookie, '1'), key);
  assert.equal(key.includes('secret'), false);
});

test('important combines auth and CSRF candidates with manually starred cookies', () => {
  const cookies = ['session_id', 'csrf_token', '_ga', 'preferences'].map(name => ({ name, domain: 'example.com', path: '/' }));
  const starred = new Set([cookieStarKey(cookies[3], '0')]);
  assert.deepEqual(cookies.filter(c => matchesCookieView(c, 'important', starred, '0')).map(c => c.name), ['session_id', 'csrf_token', 'preferences']);
  assert.deepEqual(cookies.filter(c => matchesCookieView(c, 'starred', starred, '0')).map(c => c.name), ['preferences']);
  assert.equal(cookies.filter(c => matchesCookieView(c, 'all', starred, '0')).length, 4);
  assert.equal(matchesCookieView(cookies[3], 'important', new Set(), '0'), false);
});
