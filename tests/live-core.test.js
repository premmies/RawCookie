import test from 'node:test';
import assert from 'node:assert/strict';
import { siteScope, inSite, safeEndpoint, requestCookieNames, responseCookieMetadata, cookieMatchesUrl,
  sentImportantCookies, correlateAction, newCapture, canObserveRequest } from '../live-core.js';
import { cookieStarKey } from '../cookie-classifier.js';
import { buildMap, GRAPH_LIMIT } from '../map-model.js';

test('capture scope follows subdomains without crossing public or private suffixes', () => {
  assert.deepEqual(siteScope('https://app.example.co.uk/account'), { site: 'example.co.uk', origins: ['http://*.example.co.uk/*', 'https://*.example.co.uk/*'] });
  assert.equal(siteScope('https://user.github.io/').site, 'user.github.io');
  assert.equal(siteScope('http://127.0.0.1:3000').origins[0], 'http://127.0.0.1/*');
  assert.equal(inSite('https://api.example.com/', 'example.com'), true);
  for (const url of ['https://example.com.evil.test/', 'https://otherexample.com/', 'file:///example.com', 'bad']) {
    assert.equal(inSite(url, 'example.com'), false, url);
  }
  assert.throws(() => siteScope('chrome://extensions'));
});

test('endpoint labels strip queries, fragments, credentials, and obvious identifiers', () => {
  assert.deepEqual(safeEndpoint('https://user:secret@app.example.com/users/123?token=secret#private'),
    { host: 'app.example.com', origin: 'https://app.example.com', path: '/users/:id', url: 'https://app.example.com/users/:id' });
  assert.equal(safeEndpoint('https://example.com/reset/short-secret').path, '/reset/:id');
  assert.equal(safeEndpoint('https://example.com/user/a%40b.com').path, '/user/:id');
});

test('login waiting preserves only the tracked return navigation; a manual stop cannot resume', () => {
  const capture = newCapture({ site: 'example.com', tabId: 7, storeId: '0' });
  const request = { tabId: 7, url: 'https://www.example.com/api/account', type: 'xmlhttprequest' };
  assert.equal(canObserveRequest(capture, request), true);
  capture.waitingForSite = true;
  capture.trackedTabs[0].waitingForSite = true;
  assert.equal(canObserveRequest(capture, request), false);
  assert.equal(canObserveRequest(capture, { ...request, type: 'main_frame' }), true);
  assert.equal(canObserveRequest(capture, { ...request, type: 'main_frame', url: 'https://login.other.test/' }), false);
  assert.equal(canObserveRequest(capture, { ...request, type: 'main_frame', tabId: 8 }), false);
  capture.active = false;
  assert.equal(canObserveRequest(capture, { ...request, type: 'main_frame' }), false);
});

test('login popup waiting is independent of its opener, and unrelated tabs stay excluded', () => {
  const capture = newCapture({ site: 'example.com', tabId: 7, storeId: '0' });
  capture.trackedTabs.push({ tabId: 8, waitingForSite: true });
  const request = { tabId: 7, url: 'https://www.example.com/api/account', type: 'xmlhttprequest' };
  assert.equal(canObserveRequest(capture, request), true);
  assert.equal(canObserveRequest(capture, { ...request, tabId: 8 }), false);
  assert.equal(canObserveRequest(capture, { ...request, tabId: 8, type: 'main_frame' }), true);
  capture.trackedTabs[1].waitingForSite = false;
  assert.equal(canObserveRequest(capture, { ...request, tabId: 8 }), true);
  assert.equal(canObserveRequest(capture, { ...request, tabId: 9 }), false);
  assert.equal(canObserveRequest(capture, { ...request, tabId: 8, url: 'https://provider.test/login' }), false);
  capture.active = false;
  assert.equal(canObserveRequest(capture, { ...request, tabId: 8 }), false);
});

test('simultaneous popup and opener actions cannot be correlated across tabs', () => {
  const request = { time: 2000, frameId: 0, tabId: 8 };
  const actions = [
    { id: 'popup', time: 1800, frameId: 0, tabId: 8, kind: 'navigation' },
    { id: 'opener', time: 1999, frameId: 0, tabId: 7, kind: 'click' },
  ];
  assert.equal(correlateAction(request, actions).action.id, 'popup');
  assert.equal(correlateAction(request, actions.slice(1)).action, null);
});

test('header parsing returns names and scope metadata, never values or other headers', () => {
  const names = requestCookieNames([{ name: 'Cookie', value: 'session_id=SECRET=123; _ga=SECRET; session_id=SECRET' },
    { name: 'Authorization', value: 'Bearer SECRET' }]);
  assert.deepEqual(names, ['session_id', '_ga']);
  const response = responseCookieMetadata([
    { name: 'Set-Cookie', value: 'session_id=SECRET; Domain=.example.com; Path=/account; Secure; HttpOnly' },
    { name: 'set-cookie', value: 'csrf_token=SECRET' },
    { name: 'Set-Cookie', value: 'session_id=SECRET; Domain=other.test' },
    { name: 'Set-Cookie', value: 'auth=SECRET; Partitioned; Secure' },
  ], 'https://app.example.com/api/login');
  assert.equal(response.length, 2);
  assert.equal(response[0].domain, '.example.com');
  assert.equal(response[0].path, '/account');
  assert.equal(response[1].path, '/api');
  assert.equal(JSON.stringify(response).includes('SECRET'), false);
});

test('scope matching honors host-only, Secure, and cookie path boundaries', () => {
  const cookie = { name: 'session_id', domain: '.example.com', path: '/admin', secure: true, hostOnly: false };
  assert.equal(cookieMatchesUrl(cookie, 'https://app.example.com/admin/edit'), true);
  for (const url of ['http://app.example.com/admin', 'https://app.example.com/administrator', 'https://other.test/admin']) {
    assert.equal(cookieMatchesUrl(cookie, url), false);
  }
  assert.equal(cookieMatchesUrl({ ...cookie, domain: 'example.com', hostOnly: true }, 'https://app.example.com/admin'), false);
});

test('only observed important names produce sent edges; stars and ambiguous scope are explicit', () => {
  const catalog = ['session_id', 'csrf_token', '_ga', 'preferences'].map(name => ({ name, domain: '.example.com', path: '/', hostOnly: false }));
  const stars = new Set([cookieStarKey(catalog[3], '0')]);
  let result = sentImportantCookies(['session_id', '_ga', 'preferences'], 'https://app.example.com/', catalog, '0', stars);
  assert.deepEqual(result.map(cookie => cookie.name), ['session_id', 'preferences']);
  assert.equal(result[1].starred, true);
  result = sentImportantCookies(['csrf_token'], 'https://app.example.com/', [], '0', stars);
  assert.equal(result[0].scopeKnown, false);
  result = sentImportantCookies(['session_id'], 'https://app.example.com/admin', [...catalog, { ...catalog[0], path: '/admin' }], '0', stars);
  assert.equal(result.length, 2);
  assert.equal(result.every(cookie => cookie.ambiguous), true);
});

test('correlation cannot use future, distant, or other-frame actions, and marks ambiguity', () => {
  const request = { time: 2000, frameId: 0 };
  const action = (time, kind = 'click', frameId = 0) => ({ id: String(time), time, kind, frameId });
  assert.equal(correlateAction(request, [action(2100), action(0), action(1900, 'click', 1)]).action, null);
  const result = correlateAction(request, [action(1800), action(1900, 'submit'), action(2000, 'navigation')]);
  assert.equal(result.action.id, '1900');
  assert.equal(result.ambiguous, true);
  assert.match(result.reason, /estimate/);
});

test('graph groups repeated endpoints and cookies, filters domains, and bounds displayed history', () => {
  const capture = newCapture({ site: 'example.com', tabId: 1, storeId: '0' });
  const cookie = { id: 'cookie1', name: 'session_id', label: 'Auth candidate', direction: 'sent' };
  capture.actions = [{ id: 'a1', time: 100, kind: 'click', frameId: 0, label: 'Click Account' }];
  capture.requests = Array.from({ length: GRAPH_LIMIT + 3 }, (_, index) => ({ id: `r${index}`, time: 101 + index,
    frameId: 0, method: 'GET', endpoint: safeEndpoint(`https://${index === 0 ? 'api' : 'app'}.example.com/account`), cookies: [cookie] }));
  const graph = buildMap(capture);
  assert.equal(graph.requests.length, GRAPH_LIMIT);
  assert.deepEqual(graph.columns.map(column => column.length), [1, 1, 1]);
  assert.equal(graph.edges.length, 2);
  assert.equal(graph.edges[0].requests.size, GRAPH_LIMIT);
  assert.equal(buildMap(capture, 'api.example.com').requests.length, 1);
  assert.equal(buildMap(capture, 'other.test').requests.length, 0);
});

test('background requests collapse without losing cookies or mixing action-linked endpoint counts', () => {
  const capture = newCapture({ site: 'example.com', tabId: 1, storeId: '0' });
  const cookie = { id: 'session', name: 'session_id', domain: 'example.com', path: '/', valueVersion: 1, direction: 'sent' };
  capture.actions = [{ id: 'click', time: 100, frameId: 0, tabId: 1, kind: 'click', label: 'Click Account' }];
  capture.requests = [100, 5000, 6000, 7000].map((time, i) => ({ id: `r${i}`, time, frameId: 0, tabId: 1,
    method: 'GET', endpoint: safeEndpoint('https://example.com/account'), cookies: [cookie] }));
  const collapsed = buildMap(capture);
  assert.equal(collapsed.columns[1].length, 2);
  assert.equal(collapsed.columns[1].find(node => node.id === 'background-group').requests.length, 3);
  const expanded = buildMap(capture, '', new Set(['background-group']));
  const row = expanded.columns[1].find(node => node.data.background);
  assert.equal(row.requests.length, 3);
  assert.equal(expanded.columns[1].find(node => !node.data.background && !node.data.requestGroup).requests.length, 1);
  assert.deepEqual(expanded.requests, collapsed.requests);
  assert.deepEqual(expanded.columns[2], collapsed.columns[2]);
  assert.ok(expanded.edges.some(edge => edge.from === row.id && edge.kind === 'sent'));
});

test('each action groups only above two requests and expands independently', () => {
  const capture = newCapture({ site: 'example.com', tabId: 1, storeId: '0' });
  capture.actions = [1, 2, 3].map(i => ({ id: `a${i}`, time: i * 10000, tabId: 1, frameId: 0, kind: 'navigation', label: `Navigate /page${i}` }));
  capture.requests = capture.actions.flatMap((action, index) => Array.from({ length: index + 1 }, (_, i) => ({
    id: `${action.id}-${i}`, time: action.time + i, tabId: 1, frameId: 0, method: 'GET',
    endpoint: safeEndpoint(`https://example.com/path${i}`), cookies: [],
  })));
  const collapsed = buildMap(capture);
  assert.equal(collapsed.columns[1].filter(node => node.data.requestGroup).length, 1);
  assert.equal(collapsed.columns[1].length, 4);
  assert.equal(collapsed.columns[1].find(node => node.data.requestGroup).requests.length, 3);
  const expanded = buildMap(capture, '', new Set(['action-group:a3']));
  assert.equal(expanded.columns[1].filter(node => node.data.parentGroup === 'action-group:a3').length, 3);
  assert.equal(buildMap({ ...capture, actions: [], requests: capture.requests.slice(0, 2) }).columns[1].some(node => node.data.requestGroup), false);
});
