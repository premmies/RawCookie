import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pageContext, cookiePermissionOrigins, cookieMetadata, sameSiteLabel, expirationLabel, filterCookies } from '../cookie-utils.js';

test('inspection strips URL secrets and includes the cookie parent domain', () => {
  assert.deepEqual(pageContext('https://user:secret@app.example.com:8443/account?token=secret#secret'), {
    url: 'https://app.example.com:8443/account',
    hostname: 'app.example.com',
    permissions: ['http://app.example.com/*', 'https://app.example.com/*', 'http://example.com/*', 'https://example.com/*'],
  });
  assert.deepEqual(pageContext('http://localhost:3000/').permissions, ['http://localhost/*', 'https://localhost/*']);
});

test('www cookies include the parent without granting all sites or sibling hosts', () => {
  assert.deepEqual(cookiePermissionOrigins('www.atptour.com'), [
    'http://www.atptour.com/*', 'https://www.atptour.com/*', 'http://atptour.com/*', 'https://atptour.com/*',
  ]);
});

test('ancestor grants stop before public suffixes, including private hosting suffixes', () => {
  assert.deepEqual(cookiePermissionOrigins('shop.account.example.co.uk'), [
    'http://shop.account.example.co.uk/*', 'https://shop.account.example.co.uk/*',
    'http://account.example.co.uk/*', 'https://account.example.co.uk/*',
    'http://example.co.uk/*', 'https://example.co.uk/*',
  ]);
  assert.deepEqual(cookiePermissionOrigins('www.alice.github.io'), [
    'http://www.alice.github.io/*', 'https://www.alice.github.io/*', 'http://alice.github.io/*', 'https://alice.github.io/*',
  ]);
});

test('IP addresses, localhost, and bare domains do not gain parent grants', () => {
  for (const hostname of ['127.0.0.1', '[::1]', 'localhost', 'example.com']) {
    assert.deepEqual(cookiePermissionOrigins(hostname), [`http://${hostname}/*`, `https://${hostname}/*`]);
  }
});

test('each requested scheme is individually covered by the shipped optional manifest', async () => {
  const manifest = JSON.parse(await readFile(new URL('../manifest.json', import.meta.url), 'utf8'));
  for (const origin of cookiePermissionOrigins('www.atptour.com')) {
    const scheme = origin.slice(0, origin.indexOf(':'));
    assert.ok(['http', 'https'].includes(scheme));
    assert.ok(manifest.optional_host_permissions.includes(`${scheme}://*/*`));
  }
});

test('browser, extension, file, and script URLs cannot be inspected', () => {
  for (const url of ['chrome://extensions', 'edge://settings', 'file:///tmp/example', 'chrome-extension://abc/popup.html', 'javascript:alert(1)', 'about:blank']) {
    assert.throws(() => pageContext(url), /HTTP or HTTPS/);
  }
});

test('only cookie metadata survives, including when the API adds new fields', () => {
  const metadata = cookieMetadata({
    name: 'session_id', value: 'session-secret', domain: 'example.com', path: '/',
    secure: true, httpOnly: true, sameSite: 'lax', hostOnly: true, session: true,
    futureSensitiveField: 'another-secret', storeId: '0',
  });
  assert.deepEqual(metadata, {
    name: 'session_id', domain: 'example.com', path: '/', secure: true,
    httpOnly: true, sameSite: 'lax', hostOnly: true, session: true, expirationDate: null,
  });
  assert.equal(JSON.stringify(metadata).includes('secret'), false);
});

test('unset SameSite is distinguished from None and session expiry from a date', () => {
  assert.equal(sameSiteLabel('unspecified'), 'Not set');
  assert.equal(sameSiteLabel('no_restriction'), 'None');
  assert.equal(expirationLabel({ session: true, expirationDate: null }), 'Session');
  assert.equal(expirationLabel({ session: false, expirationDate: null }), 'Unknown');
});

test('search preserves different scopes for cookies with the same name', () => {
  const cookies = [
    { name: 'session', domain: 'example.com', path: '/' },
    { name: 'session', domain: 'example.com', path: '/admin' },
  ];
  assert.equal(filterCookies(cookies, ' SESSION ').length, 2);
  assert.deepEqual(filterCookies(cookies, '/admin'), [cookies[1]]);
});
