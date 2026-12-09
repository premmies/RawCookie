import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { writeFile } from 'node:fs/promises';
import { launchChrome } from './chrome-session.mjs';
import { extensionFixture } from './extension-fixture.mjs';
import { siteScope, LIVE_KEY } from '../live-core.js';
import { cookieStarKey } from '../cookie-classifier.js';
import { correlateAction } from '../live-core.js';

const secret = 'NEVER-SAVE-THIS-SYNTHETIC-SECRET';
const serverRequests = [];
let port;
const server = createServer((request, response) => {
  serverRequests.push({ host: request.headers.host, url: request.url, cookie: request.headers.cookie });
  response.setHeader('Cache-Control', 'no-store');
  if (request.url === '/redirect-outside') {
    response.writeHead(302, { Location: `http://outside.test:${port}/outside` }).end();
    return;
  }
  if (request.url === '/start-login') {
    response.writeHead(302, { Location: `http://outside.test:${port}/login` }).end();
    return;
  }
  if (request.url === '/start-popup-login') {
    response.writeHead(302, { Location: `http://outside.test:${port}/popup-login` }).end();
    return;
  }
  if (request.url === '/popup-login') {
    response.setHeader('Content-Type', 'text/html');
    response.end(`<!doctype html><title>Popup login fixture</title>
      <form method="POST" action="/finish-popup-login"><input name="password" type="password" value="${secret}"><button id="popup-sign-in">Sign in</button></form>`);
    return;
  }
  if (request.url === '/finish-popup-login') {
    response.writeHead(303, { Location: `http://app.rawcookie.test:${port}/popup-callback?code=${secret}` }).end();
    return;
  }
  if (request.url.startsWith('/popup-callback')) {
    response.setHeader('Set-Cookie', `session_id=POPUP-${secret}; Domain=.rawcookie.test; Path=/; HttpOnly; SameSite=Lax`);
    response.setHeader('Content-Type', 'text/html');
    response.end(`<!doctype html><title>Popup callback fixture</title><script>
      fetch('/api/popup-bootstrap').then(() => { opener.postMessage('popup-login-done', 'http://app.rawcookie.test:${port}'); window.close(); });
      </script>`);
    return;
  }
  if (request.url === '/login') {
    response.setHeader('Content-Type', 'text/html');
    response.end(`<!doctype html><title>Login fixture</title>
      <form method="POST" action="/finish-login"><input name="password" type="password" value="${secret}"><button id="sign-in">Sign in</button></form>
      <script>fetch('http://app.rawcookie.test:${port}/api/from-login-provider', {credentials:'include'})</script>`);
    return;
  }
  if (request.url === '/finish-login') {
    response.writeHead(303, { Location: `http://app.rawcookie.test:${port}/auth-callback?code=${secret}` }).end();
    return;
  }
  if (request.url.startsWith('/auth-callback')) {
    response.writeHead(303, { Location: '/en/profile', 'Set-Cookie': `session_id=ROTATED-${secret}; Domain=.rawcookie.test; Path=/; HttpOnly; SameSite=Lax` }).end();
    return;
  }
  if (request.headers.origin) {
    response.setHeader('Access-Control-Allow-Origin', request.headers.origin);
    response.setHeader('Access-Control-Allow-Credentials', 'true');
    response.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
  }
  if (request.method === 'OPTIONS') { response.writeHead(204).end(); return; }
  if (request.url.startsWith('/api/')) {
    if (request.url.startsWith('/api/account')) response.setHeader('Set-Cookie', `auth_token=${secret}; Domain=.rawcookie.test; Path=/; HttpOnly; SameSite=Lax`);
    if (request.url === '/api/rotate-ci' || request.url === '/api/renew-ci') {
      response.setHeader('Set-Cookie', `ci_session=NEXT-${secret}; Path=/; HttpOnly; SameSite=Lax${request.url === '/api/renew-ci' ? '; Max-Age=600' : ''}`);
    }
    if (request.url === '/api/delete-ci') response.setHeader('Set-Cookie', 'ci_session=; Path=/; Max-Age=0; HttpOnly');
    response.setHeader('Content-Type', 'application/json');
    response.end('{"ok":true}');
    return;
  }
  response.setHeader('Content-Type', 'text/html');
  response.end(`<!doctype html><title>Live fixture</title><style>button,a{display:block;margin:24px;padding:15px}input{margin:12px}</style>
    <h1>RawCookie local fixture</h1><button id="account">Load account</button><button id="route">Open settings</button>
    <button id="login-popup">Login in popup</button><button id="site-popup">Open site popup</button>
    <a id="no-opener" target="_blank" rel="noopener" href="/popup-no-opener">Open separate tab</a>
    <form id="form"><input name="private-field" value="${secret}"><button id="submit">Save profile</button></form>
    <a id="portal" href="http://portal.rawcookie.test:${port}/dashboard?private=${secret}">Open portal</a>
    <a id="outside" href="http://outside.test:${port}/outside">Leave site</a><p id="result"></p>
    <script>
    const show = () => document.querySelector('#result').textContent = 'done';
    document.querySelector('#login-popup').onclick = () => { const popup = window.open('about:blank', 'login-fixture', 'popup,width=600,height=500'); popup.location = '/start-popup-login'; };
    document.querySelector('#site-popup').onclick = () => window.open('/popup-account', 'site-fixture', 'popup,width=600,height=650');
    addEventListener('message', event => { if (event.origin === location.origin && event.data === 'popup-login-done') fetch('/api/after-popup-login').then(show); });
    document.querySelector('#account').onclick = () => fetch('http://api.rawcookie.test:${port}/api/account?private=${secret}', {credentials:'include',headers:{Authorization:'Bearer ${secret}'}}).then(show);
    document.querySelector('#route').onclick = () => { history.pushState({}, '', '/settings'); fetch('/api/settings').then(show); };
    document.querySelector('#form').onsubmit = event => { event.preventDefault(); fetch('/api/profile', {method:'POST',body:new FormData(event.target)}).then(show); };
    if (location.pathname === '/en/profile') fetch('/api/login-bootstrap').then(show);
    </script>`);
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
port = server.address().port;
const appUrl = `http://app.rawcookie.test:${port}/account`;
const browser = await launchChrome(['--no-proxy-server', '--host-resolver-rules=MAP *.rawcookie.test 127.0.0.1, MAP outside.test 127.0.0.1']);
const { command, evaluate, waitFor } = browser;
const failures = [];
const stateExpression = `chrome.storage.session.get(${JSON.stringify(LIVE_KEY)}).then(saved => saved[${JSON.stringify(LIVE_KEY)}])`;
let mapSession;

async function findTarget(url) {
  for (let i = 0; i < 100; i++) {
    const { targetInfos } = await command('Target.getTargets');
    const target = targetInfos.find(item => item.url === url);
    if (target) return target;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw Error(`Target missing: ${url}`);
}
async function click(sessionId, selector) {
  const point = await evaluate(sessionId, `(() => {const node=document.querySelector(${JSON.stringify(selector)}); node.scrollIntoView({block:'center'}); const r=node.getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
  await command('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, ...point }, sessionId);
  await command('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, ...point }, sessionId);
}
async function waitState(predicate) { await waitFor(mapSession, `(${stateExpression}).then(state => ${predicate})`); }
async function state() { return evaluate(mapSession, stateExpression); }

try {
  console.log('Browser:', (await command('Browser.getVersion')).product);
  const { targetId: appTarget } = await command('Target.createTarget', { url: appUrl });
  const { sessionId: appSession } = await command('Target.attachToTarget', { targetId: appTarget, flatten: true });
  await waitFor(appSession, `document.title === 'Live fixture'`);
  await command('Storage.setCookies', { cookies: ['session_id', 'csrf_token', '_ga', 'preferences'].map(name => ({
    name, value: secret, domain: '.rawcookie.test', path: '/', httpOnly: name === 'session_id', sameSite: 'Lax',
  })) });
  await command('Storage.setCookies', { cookies: [{ name: 'ci_session', value: secret,
    url: appUrl, path: '/', httpOnly: true, sameSite: 'Lax' }] });
  const path = await extensionFixture('browser-live', [...siteScope(appUrl).origins, 'http://outside.test/*']);
  const { id } = await command('Extensions.loadUnpacked', { path });
  const extensionUrl = `chrome-extension://${id}/`;
  const { targetInfos: tabs } = await command('Target.getTargets', { filter: [{ type: 'tab', exclude: false }] });
  await command('Extensions.triggerAction', { id, targetId: tabs.find(tab => tab.url === appUrl).targetId });
  const popup = await findTarget(`${extensionUrl}popup.html`);
  const { sessionId: popupSession } = await command('Target.attachToTarget', { targetId: popup.targetId, flatten: true });
  await waitFor(popupSession, `document.querySelector('#start-live')?.disabled === false`);
  // Calls production permission request and Start control with a real user gesture.
  await evaluate(popupSession, `document.querySelector('#start-live').click()`, { userGesture: true });
  const mapTarget = await findTarget(`${extensionUrl}map.html`);
  ({ sessionId: mapSession } = await command('Target.attachToTarget', { targetId: mapTarget.targetId, flatten: true }));
  browser.onEvent(message => {
    if (message.sessionId === mapSession && message.method === 'Runtime.exceptionThrown') failures.push(message.params.exceptionDetails);
  });
  await command('Runtime.enable', {}, mapSession);
  await command('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1050, deviceScaleFactor: 1, mobile: false }, mapSession);
  await waitState('state?.active === true');
  await waitFor(mapSession, `document.querySelector('#state').textContent === 'Capturing live'`);
  assert.equal(await evaluate(mapSession, `document.querySelector('#review-panel').hidden`), false);
  assert.equal(await evaluate(mapSession, `document.querySelector('#map-workspace').hidden`), true);
  const tabId = (await state()).tabId;
  await evaluate(mapSession, `document.querySelector('#return').click()`);
  await click(appSession, '#account');
  await waitState(`state.requests.some(request => request.endpoint.path === '/api/account' && request.status === 200 && request.cookies.some(cookie => cookie.direction === 'set'))`);
  let snapshot = await state();
  const account = snapshot.requests.find(request => request.endpoint.path === '/api/account');
  assert.deepEqual(account.cookies.filter(cookie => cookie.direction === 'sent').map(cookie => cookie.name).sort(), ['csrf_token', 'session_id']);
  assert.equal(account.cookies.some(cookie => cookie.name === 'auth_token' && cookie.direction === 'set'), true);
  assert.equal(account.cookies.filter(cookie => ['session_id', 'auth_token'].includes(cookie.name)).every(cookie => cookie.valueVersion === 1), true);
  assert.equal(snapshot.actions.some(action => action.kind === 'click' && action.label === 'Click Load account'), true);
  assert.equal(serverRequests.some(request => request.url.startsWith('/api/account') && request.cookie?.includes('session_id=')), true);
  assert.equal(JSON.stringify(snapshot).includes(secret), false);
  console.log('PASS: Start opens the live map; trusted click, cross-subdomain request, sent names, and Set-Cookie are captured without values');

  await click(appSession, '#route');
  await waitState(`state.requests.some(request => request.endpoint.path === '/api/settings' && request.status === 200)`);
  await waitState(`state.actions.some(action => action.label === 'Route /settings')`);
  await click(appSession, '#submit');
  await waitState(`state.requests.some(request => request.endpoint.path === '/api/profile' && request.method === 'POST' && request.status === 200)`);
  snapshot = await state();
  assert.equal(snapshot.actions.some(action => action.kind === 'submit'), true);
  assert.equal(JSON.stringify(snapshot).includes(secret), false);
  console.log('PASS: SPA navigation and form submission are correlated without capturing field values or bodies');

  const starKey = cookieStarKey({ name: 'preferences', domain: '.rawcookie.test', path: '/' }, '0');
  await evaluate(mapSession, `chrome.storage.local.set({[${JSON.stringify(starKey)}]:true})`);
  await waitState(`state.catalog.some(cookie => cookie.name === 'preferences')`);
  await evaluate(appSession, `fetch('/api/starred').then(() => true)`);
  await waitState(`state.requests.some(request => request.endpoint.path === '/api/starred' && request.cookies.some(cookie => cookie.name === 'preferences' && cookie.starred))`);
  await evaluate(mapSession, `chrome.storage.local.remove(${JSON.stringify(starKey)})`);
  await waitState(`!state.catalog.some(cookie => cookie.name === 'preferences')`);
  await evaluate(appSession, `fetch('/api/unstarred').then(() => true)`);
  await waitState(`state.requests.some(request => request.endpoint.path === '/api/unstarred' && request.status === 200)`);
  snapshot = await state();
  assert.equal(snapshot.requests.find(request => request.endpoint.path === '/api/unstarred').cookies.some(cookie => cookie.name === 'preferences'), false);
  console.log('PASS: stars are included on subsequent requests; removing a star affects subsequent capture');

  const beforeExcluded = snapshot.requests.length;
  await evaluate(appSession, `fetch('/api/no-cookies', {credentials:'omit'}).then(() => true)`);
  await evaluate(appSession, `fetch('http://outside.test:${port}/api/external').then(() => true)`);
  // Create an explicitly independent tab; CDP Target.createTarget can inherit
  // the currently active tab as its opener on some Chrome runs.
  await evaluate(mapSession, `chrome.tabs.create({url:${JSON.stringify(appUrl.replace('/account', '/independent-tab'))}})`);
  const { targetId: otherTarget } = await findTarget(appUrl.replace('/account', '/independent-tab'));
  const { sessionId: otherSession } = await command('Target.attachToTarget', { targetId: otherTarget, flatten: true });
  await waitFor(otherSession, `document.title === 'Live fixture'`);
  await evaluate(otherSession, `fetch('/api/other-tab').then(() => true)`);
  await new Promise(resolve => setTimeout(resolve, 300));
  const excludedSnapshot = await state();
  assert.equal(excludedSnapshot.requests.length, beforeExcluded, JSON.stringify({ trackedTabs: excludedSnapshot.trackedTabs,
    added: excludedSnapshot.requests.slice(beforeExcluded).map(request => ({ path: request.endpoint.path, tabId: request.tabId })) }));
  await command('Target.closeTarget', { targetId: otherTarget });
  console.log('PASS: no-cookie requests, another tab, and unrelated domains are excluded, even with previously granted access');

  await click(appSession, '#portal');
  await waitFor(appSession, `location.hostname === 'portal.rawcookie.test' && document.title === 'Live fixture'`);
  await waitState(`state.requests.some(request => request.endpoint.host.startsWith('portal.') && request.type === 'main_frame')`);
  await click(appSession, '#account');
  await waitState(`state.actions.filter(action => action.label === 'Click Load account').length === 2`);
  assert.equal((await state()).active, true);
  console.log('PASS: same-site subdomain navigation continues capture and reinjects action observation');

  await command('Target.activateTarget', { targetId: mapTarget.targetId });
  await evaluate(mapSession, `document.querySelector('#show-map').click()`);
  await waitFor(mapSession, `document.querySelectorAll('.node').length > 6 && document.querySelectorAll('#connections path').length > 3`);
  await evaluate(mapSession, `document.querySelector('#cookies .node').click()`);
  assert.equal(await evaluate(mapSession, `document.querySelectorAll('.node[aria-pressed="true"]').length`), 1);
  assert.equal(await evaluate(mapSession, `document.querySelectorAll('.observations li').length > 0`), true);
  await evaluate(mapSession, `document.querySelector('#domain').value = 'api.rawcookie.test:${port}'; document.querySelector('#domain').dispatchEvent(new Event('change'))`);
  assert.equal(await evaluate(mapSession, `Array.from(document.querySelectorAll('#endpoints .node:not(.request-toggle) small:not(.count)')).every(node => node.textContent === 'api.rawcookie.test:${port}')`), true);
  await evaluate(mapSession, `document.querySelector('#domain').value = ''; document.querySelector('#domain').dispatchEvent(new Event('change')); document.querySelector('#reset-selection').click()`);
  await command('Target.activateTarget', { targetId: mapTarget.targetId });
  await new Promise(resolve => setTimeout(resolve, 200));
  await writeFile('.artifacts/live-map.png', Buffer.from((await command('Page.captureScreenshot', { format: 'png' }, mapSession)).data, 'base64'));
  assert.equal(await evaluate(mapSession, `document.documentElement.scrollWidth <= innerWidth`), true);
  assert.equal(await evaluate(mapSession, `document.body.textContent.includes(${JSON.stringify(secret)})`), false);
  console.log('PASS: graph connections, node selection, request details, domain filter, and desktop layout');

  // Stop the worker via CDP and wake it with a control message to check rehydration.
  let versions = [];
  browser.onEvent(message => { if (message.method === 'ServiceWorker.workerVersionUpdated') versions = message.params.versions; });
  await command('ServiceWorker.enable', {}, mapSession);
  for (let i = 0; i < 40 && !versions.some(version => version.scriptURL === `${extensionUrl}background.js`); i++) await new Promise(resolve => setTimeout(resolve, 50));
  const worker = versions.find(version => version.scriptURL === `${extensionUrl}background.js`);
  assert.ok(worker, 'background service worker is registered');
  const runId = (await state()).runId;
  const comparisonKey = (await state()).valueTracker.key;
  await command('ServiceWorker.stopWorker', { versionId: worker.versionId }, mapSession);
  const resumed = await evaluate(mapSession, `chrome.runtime.sendMessage({type:'live:status'})`);
  assert.equal(resumed.active, true);
  assert.equal(resumed.tabId, tabId);
  assert.equal((await state()).runId, runId);
  assert.equal((await state()).valueTracker.key, comparisonKey);
  await evaluate(appSession, `fetch('/api/after-worker-restart').then(() => true)`);
  await waitState(`state.requests.some(request => request.endpoint.path === '/api/after-worker-restart' && request.status === 200)`);
  console.log('PASS: capture survives a service worker stop and restart');

  const beforeLogin = await state();
  await command('Page.navigate', { url: `http://app.rawcookie.test:${port}/start-login` }, appSession);
  await waitFor(appSession, `document.title === 'Login fixture'`);
  await waitState('state.active === true && state.waitingForSite === true');
  await waitFor(mapSession, `document.querySelector('#state').textContent === 'Waiting for site' && !document.querySelector('#stop').disabled`);
  assert.equal(await evaluate(mapSession, `chrome.action.getBadgeText({tabId:${tabId}})`), 'WAIT');
  const waitingCount = (await state()).requests.length;
  await evaluate(appSession, `fetch('http://app.rawcookie.test:${port}/api/from-login-provider', {credentials:'include'}).then(() => true)`);
  await new Promise(resolve => setTimeout(resolve, 250));
  assert.equal((await state()).requests.length, waitingCount);
  assert.equal((await state()).requests.some(request => request.endpoint.path === '/api/from-login-provider'), false);
  assert.equal((await state()).requests.some(request => request.endpoint.host.startsWith('outside.test')), false);
  console.log('PASS: external login waits with the same map; provider activity and its same-site subrequests stay excluded');

  // Let Chrome suspend/restart the worker while the login page is open.
  const waitingWorker = versions.find(version => version.scriptURL === `${extensionUrl}background.js`);
  assert.ok(waitingWorker);
  await command('ServiceWorker.stopWorker', { versionId: waitingWorker.versionId }, mapSession);
  const waitingStatus = await evaluate(mapSession, `chrome.runtime.sendMessage({type:'live:status'})`);
  assert.equal(waitingStatus.active, true);
  assert.equal(waitingStatus.waitingForSite, true);
  await click(appSession, '#sign-in');
  await waitFor(appSession, `location.hostname === 'app.rawcookie.test' && location.pathname === '/en/profile' && document.title === 'Live fixture'`);
  await waitState(`state.active && !state.waitingForSite && state.requests.some(request => request.endpoint.path === '/api/login-bootstrap' && request.status === 200)`);
  const afterLogin = await state();
  assert.equal(afterLogin.runId, beforeLogin.runId);
  assert.equal(beforeLogin.requests.every(before => afterLogin.requests.some(after => before.id === after.id)), true);
  assert.equal(afterLogin.requests.some(request => request.endpoint.path === '/auth-callback' && request.cookies.some(cookie => cookie.name === 'session_id' && cookie.direction === 'set')), true);
  assert.equal(afterLogin.requests.find(request => request.endpoint.path === '/api/login-bootstrap').cookies.some(cookie => cookie.name === 'session_id' && cookie.direction === 'sent'), true);
  assert.equal(afterLogin.requests.find(request => request.endpoint.path === '/api/login-bootstrap').cookies.find(cookie => cookie.name === 'session_id' && cookie.direction === 'sent').valueVersion, 2);
  assert.equal(afterLogin.requests.find(request => request.id === account.id).cookies.find(cookie => cookie.name === 'session_id').valueVersion, 1);
  assert.equal(JSON.stringify(afterLogin).includes(secret), false);
  assert.equal(await evaluate(mapSession, `chrome.action.getBadgeText({tabId:${tabId}})`), 'LIVE');
  const beforeClickCount = afterLogin.actions.filter(action => action.label === 'Click Load account').length;
  await click(appSession, '#account');
  await waitState(`state.actions.filter(action => action.label === 'Click Load account').length === ${beforeClickCount + 1}`);
  await waitFor(mapSession, `document.querySelector('#state').textContent === 'Capturing live'`);
  console.log('PASS: login POST → callback → profile resumes the original map, captures rotated session use, and keeps recording clicks');

  const ciIdentity = cookieStarKey({ name: 'ci_session', domain: 'app.rawcookie.test', path: '/' }, '0');
  const beforeRotation = (await state()).requests.filter(request => request.cookies.some(cookie => cookie.name === 'ci_session'));
  assert.ok(beforeRotation.length > 0);
  assert.equal(beforeRotation.flatMap(request => request.cookies).filter(cookie => cookie.name === 'ci_session').every(cookie => cookie.valueVersion === 1), true);
  await evaluate(appSession, `fetch('/api/rotate-ci').then(() => true)`);
  await waitState(`state.requests.some(request => request.endpoint.path === '/api/rotate-ci' && request.status === 200 && request.cookies.some(cookie => cookie.name === 'ci_session' && cookie.direction === 'set' && cookie.valueVersion === 2))`);
  let rotation = (await state()).requests.find(request => request.endpoint.path === '/api/rotate-ci');
  assert.equal(rotation.cookies.find(cookie => cookie.name === 'ci_session' && cookie.direction === 'sent').valueVersion, 1);
  await evaluate(appSession, `fetch('/api/after-ci-rotation').then(() => true)`);
  await waitState(`state.requests.some(request => request.endpoint.path === '/api/after-ci-rotation' && request.status === 200)`);
  rotation = (await state()).requests.find(request => request.endpoint.path === '/api/after-ci-rotation');
  assert.equal(rotation.cookies.find(cookie => cookie.name === 'ci_session' && cookie.direction === 'sent').valueVersion, 2);
  await evaluate(appSession, `fetch('/api/renew-ci').then(() => true)`);
  await waitState(`state.requests.some(request => request.endpoint.path === '/api/renew-ci' && request.status === 200)`);
  snapshot = await state();
  assert.equal(snapshot.valueTracker.scopes[ciIdentity].length, 2);
  assert.equal(beforeRotation.every(before => snapshot.requests.find(after => after.id === before.id).cookies.filter(cookie => cookie.name === 'ci_session').every(cookie => cookie.valueVersion === 1)), true);
  assert.equal(JSON.stringify(snapshot).includes(secret), false);
  assert.equal(JSON.stringify(snapshot.requests).includes(snapshot.valueTracker.key), false);
  await command('Target.activateTarget', { targetId: mapTarget.targetId });
  await waitFor(mapSession, `Array.from(document.querySelectorAll('#cookies .node strong'), node => node.textContent).includes('ci_session · Version 2')`);
  assert.equal(await evaluate(mapSession, `Array.from(document.querySelectorAll('#cookies .node strong'), node => node.textContent).includes('ci_session · Version 1')`), true);
  await evaluate(mapSession, `Array.from(document.querySelectorAll('#cookies .node')).find(node => node.querySelector('strong').textContent === 'ci_session · Version 2').click()`);
  assert.match(await evaluate(mapSession, `document.querySelector('#detail-content').textContent`), /does not confirm/);
  assert.equal(await evaluate(mapSession, `document.body.textContent.includes(${JSON.stringify(snapshot.valueTracker.key)})`), false);
  await new Promise(resolve => setTimeout(resolve, 200));
  await writeFile('.artifacts/cookie-versions.png', Buffer.from((await command('Page.captureScreenshot', { format: 'png' }, mapSession)).data, 'base64'));
  console.log('PASS: host-only HttpOnly ci_session rotation separates graph versions and preserves earlier edges; expiry renewal reuses the same version');

  await evaluate(appSession, `fetch('/api/delete-ci').then(() => true)`);
  await waitState(`state.requests.some(request => request.endpoint.path === '/api/delete-ci' && request.status === 200 && request.cookies.some(cookie => cookie.valueState === 'deletion'))`);
  assert.equal((await state()).valueTracker.scopes[ciIdentity].length, 2);
  await evaluate(appSession, `fetch('/api/after-ci-deletion').then(() => true)`);
  await waitState(`state.requests.some(request => request.endpoint.path === '/api/after-ci-deletion' && request.status === 200)`);
  assert.equal((await state()).requests.find(request => request.endpoint.path === '/api/after-ci-deletion').cookies.some(cookie => cookie.name === 'ci_session'), false);
  await evaluate(appSession, `fetch('/api/rotate-ci').then(() => true)`);
  await waitState(`state.catalog.some(cookie => cookie.name === 'ci_session')`);
  assert.equal((await state()).valueTracker.scopes[ciIdentity].length, 2);
  console.log('PASS: deletion is not a new session version; reusing the same value retains its version');

  await evaluate(mapSession, `document.querySelector('#show-findings').click(); document.querySelector('#review-cookie').value = ${JSON.stringify(ciIdentity)}; document.querySelector('#review-cookie').dispatchEvent(new Event('change')); document.querySelector('#mark-login').click()`);
  await waitState(`state.checkpoints.some(checkpoint => checkpoint.kind === 'login')`);
  await evaluate(appSession, `fetch('/api/review-no-token', {method:'POST',body:new URLSearchParams({displayName:${JSON.stringify(secret)}})}).then(() => true)`);
  await evaluate(appSession, `fetch('/api/review-no-token', {method:'POST',body:new URLSearchParams({displayName:${JSON.stringify(secret)}})}).then(() => true)`);
  await evaluate(appSession, `fetch('/api/review-header-token', {method:'POST',headers:{'X-CSRF-Token':${JSON.stringify(secret)}},body:new URLSearchParams({displayName:'sample'})}).then(() => true)`);
  await evaluate(appSession, `fetch('/api/review-form-token', {method:'POST',body:new URLSearchParams({csrf_token:${JSON.stringify(secret)},password:${JSON.stringify(secret)}})}).then(() => true)`);
  await evaluate(appSession, `fetch('/api/review-json', {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({csrf_token:${JSON.stringify(secret)}})}).then(() => true)`);
  await waitState(`state.requests.some(request => request.endpoint.path === '/api/review-json' && request.completedAt)`);
  const reviewCapture = await state();
  assert.equal(reviewCapture.requests.find(request => request.endpoint.path === '/api/review-no-token').csrf.body.kind, 'form');
  assert.equal(reviewCapture.requests.find(request => request.endpoint.path === '/api/review-header-token').csrf.headers.tokenHeader, true);
  assert.equal(reviewCapture.requests.find(request => request.endpoint.path === '/api/review-form-token').csrf.body.tokenField, true);
  assert.equal(reviewCapture.requests.find(request => request.endpoint.path === '/api/review-json').csrf.body.kind, 'unavailable');
  assert.equal(JSON.stringify(reviewCapture).includes(secret), false);
  await waitFor(mapSession, `document.querySelector('#findings-list').textContent.includes('/api/review-no-token')`);
  assert.equal(await evaluate(mapSession, `Array.from(document.querySelectorAll('.finding-card')).filter(item => item.querySelector('.finding-summary').textContent.includes('/api/review-no-token')).length`), 1);
  assert.equal(await evaluate(mapSession, `document.querySelector('#findings-list').textContent.includes('/api/review-header-token')`), false);
  assert.equal(await evaluate(mapSession, `document.querySelector('#findings-list').textContent.includes('/api/review-form-token')`), false);
  assert.equal(await evaluate(mapSession, `document.querySelector('#findings-list').textContent.includes('/api/review-json')`), false);
  await evaluate(mapSession, `document.querySelector('#show-uncertain').click()`);
  assert.equal(await evaluate(mapSession, `document.querySelector('#findings-list').textContent.includes('/api/review-json')`), true);
  await evaluate(mapSession, `document.querySelector('#show-uncertain').click(); document.querySelector('#mark-logout').click()`);
  await waitState(`state.checkpoints.some(checkpoint => checkpoint.kind === 'logout')`);
  await waitFor(mapSession, `document.querySelector('#findings-list').textContent.includes('Same cookie value after logout')`);
  assert.match(await evaluate(mapSession, `document.querySelector('#findings-list').textContent`), /server may already have invalidated/);
  await evaluate(mapSession, `Array.from(document.querySelectorAll('.finding-card')).find(item => item.querySelector('h2').textContent === 'Same cookie value after logout').querySelector('details').open = true`);
  await command('Target.activateTarget', { targetId: mapTarget.targetId });
  await new Promise(resolve => setTimeout(resolve, 200));
  await writeFile('.artifacts/findings.png', Buffer.from((await command('Page.captureScreenshot', { format: 'png' }, mapSession)).data, 'base64'));
  assert.equal(await evaluate(mapSession, `document.documentElement.scrollWidth <= innerWidth`), true);
  await evaluate(mapSession, `Array.from(document.querySelectorAll('.finding-card')).find(item => item.querySelector('.finding-summary').textContent.includes('/api/review-no-token')).querySelector('.evidence-button').click()`);
  assert.equal(await evaluate(mapSession, `document.querySelector('#map-workspace').hidden`), false);
  assert.equal(await evaluate(mapSession, `Array.from(document.querySelectorAll('#endpoints .node:not(.request-toggle) strong')).every(node => node.textContent.includes('/api/review-no-token'))`), true);
  assert.equal(await evaluate(mapSession, `Array.from(document.querySelectorAll('#cookies .node strong')).every(node => node.textContent.startsWith('ci_session') || node.textContent.startsWith('csrf_token'))`), true);
  await evaluate(mapSession, `document.querySelector('#clear-evidence').click(); document.querySelector('#show-findings').click()`);
  console.log('PASS: Findings is default; checkpoints compare unchanged sessions; CSRF header/form signals, unknown bodies, grouping, cookie focus, and evidence map work without saving secrets');

  const beforePopup = await state();
  await command('Target.activateTarget', { targetId: appTarget });
  await click(appSession, '#login-popup');
  const loginTarget = await findTarget(`http://outside.test:${port}/popup-login`);
  const { sessionId: loginSession } = await command('Target.attachToTarget', { targetId: loginTarget.targetId, flatten: true });
  await waitFor(loginSession, `document.title === 'Popup login fixture'`);
  await waitState('state.active && state.trackedTabs.length === 2 && !state.waitingForSite && state.trackedTabs.some(tab => tab.waitingForSite)');
  await waitFor(mapSession, `document.querySelector('#status').textContent.includes('Following 2')`);
  const popupTabId = (await state()).trackedTabs.find(tab => tab.tabId !== tabId).tabId;
  assert.equal(await evaluate(mapSession, `chrome.action.getBadgeText({tabId:${popupTabId}})`), 'WAIT');
  assert.equal(await evaluate(mapSession, `chrome.action.getBadgeText({tabId:${tabId}})`), 'LIVE');
  await evaluate(appSession, `fetch('/api/opener-still-live').then(() => true)`);
  await waitState(`state.requests.some(request => request.endpoint.path === '/api/opener-still-live' && request.completedAt)`);
  await evaluate(loginSession, `fetch('http://app.rawcookie.test:${port}/api/provider-popup', {credentials:'include'}).then(() => true)`);
  // Preserve popup membership and value comparisons through worker suspension.
  await command('ServiceWorker.stopWorker', { versionId: versions.find(version => version.scriptURL === `${extensionUrl}background.js`).versionId }, mapSession);
  const popupStatus = await evaluate(mapSession, `chrome.runtime.sendMessage({type:'live:status'})`);
  assert.equal(popupStatus.trackedTabs.length, 2);
  await click(loginSession, '#popup-sign-in');
  await waitState(`state.requests.some(request => request.endpoint.path === '/api/after-popup-login' && request.completedAt) && state.trackedTabs.length === 1`);
  const afterPopup = await state();
  assert.equal(afterPopup.active, true);
  assert.equal(afterPopup.runId, beforePopup.runId);
  assert.equal(afterPopup.valueTracker.key, beforePopup.valueTracker.key);
  assert.equal(beforePopup.requests.every(before => afterPopup.requests.some(after => before.id === after.id)), true);
  const callback = afterPopup.requests.find(request => request.endpoint.path === '/popup-callback');
  assert.ok(callback, 'same-site popup callback was mapped');
  assert.equal(callback.tabId, popupTabId);
  const popupCookie = callback.cookies.find(cookie => cookie.name === 'session_id' && cookie.direction === 'set');
  assert.equal(popupCookie.valueVersion, 3);
  const afterPopupRequest = afterPopup.requests.find(request => request.endpoint.path === '/api/after-popup-login');
  assert.equal(afterPopupRequest.tabId, tabId);
  assert.equal(afterPopupRequest.cookies.find(cookie => cookie.name === 'session_id').valueVersion, 3);
  assert.equal(afterPopup.requests.some(request => request.endpoint.path === '/api/provider-popup' || request.endpoint.host.startsWith('outside.test')), false);
  assert.equal(JSON.stringify(afterPopup).includes(secret), false);
  console.log('PASS: blank login popup, external provider, worker restart, callback rotation, automatic popup close, and opener continuation share one capture');

  await command('Target.activateTarget', { targetId: appTarget });
  await click(appSession, '#site-popup');
  const siteTarget = await findTarget(`http://app.rawcookie.test:${port}/popup-account`);
  const { sessionId: siteSession } = await command('Target.attachToTarget', { targetId: siteTarget.targetId, flatten: true });
  await waitFor(siteSession, `document.title === 'Live fixture'`);
  await waitState('state.trackedTabs.length === 2 && state.trackedTabs.every(tab => !tab.waitingForSite)');
  await waitState(`state.requests.some(request => request.endpoint.path === '/popup-account' && request.completedAt)`);
  const siteTabId = (await state()).trackedTabs.find(tab => tab.tabId !== tabId).tabId;
  await click(siteSession, '#account');
  await waitState(`state.actions.some(action => action.tabId === ${siteTabId} && action.label === 'Click Load account') && state.requests.some(request => request.tabId === ${siteTabId} && request.endpoint.path === '/api/account' && request.completedAt)`);
  const sitePopupState = await state();
  const sitePopupRequest = sitePopupState.requests.find(request => request.tabId === siteTabId && request.endpoint.path === '/api/account');
  assert.equal(correlateAction(sitePopupRequest, sitePopupState.actions).action.tabId, siteTabId);
  await command('Target.closeTarget', { targetId: siteTarget.targetId });
  await waitState('state.active && state.trackedTabs.length === 1');
  console.log('PASS: same-site popup first navigation and trusted actions are captured; closing it keeps the original tab live');

  await command('Target.activateTarget', { targetId: appTarget });
  await click(appSession, '#no-opener');
  const detachedTarget = await findTarget(`http://app.rawcookie.test:${port}/popup-no-opener`);
  const { sessionId: detachedSession } = await command('Target.attachToTarget', { targetId: detachedTarget.targetId, flatten: true });
  await waitFor(detachedSession, `document.title === 'Live fixture'`);
  assert.equal(await evaluate(detachedSession, 'window.opener === null'), true);
  await waitState('state.trackedTabs.length === 2');
  await evaluate(detachedSession, `fetch('/api/no-opener-child').then(() => true)`);
  await waitState(`state.requests.some(request => request.endpoint.path === '/api/no-opener-child' && request.completedAt)`);
  await command('Target.closeTarget', { targetId: detachedTarget.targetId });
  await waitState('state.active && state.trackedTabs.length === 1');
  console.log('PASS: a site-created noopener tab is followed using browser navigation lineage');

  await command('Page.navigate', { url: `http://app.rawcookie.test:${port}/redirect-outside` }, appSession);
  await waitFor(appSession, `location.hostname === 'outside.test'`);
  await waitState('state.active && state.waitingForSite');
  await command('Page.navigate', { url: appUrl }, appSession);
  await waitFor(appSession, `location.hostname === 'app.rawcookie.test' && document.title === 'Live fixture'`);
  await waitState('state.active && !state.waitingForSite');
  await evaluate(appSession, `fetch('/api/resumed').then(() => true)`);
  await waitState(`state.requests.some(request => request.endpoint.path === '/api/resumed' && request.status === 200)`);
  assert.equal((await state()).runId, beforeLogin.runId);
  console.log('PASS: leaving and returning also resumes capture without resetting the history');

  await click(appSession, '#outside');
  await waitState('state.active && state.waitingForSite');
  await evaluate(mapSession, `document.querySelector('#stop').click()`);
  await waitState('state.active === false && state.waitingForSite === false');
  assert.match((await state()).stoppedReason, /Stopped by you/);
  assert.equal((await state()).valueTracker, null);
  const stoppedCount = (await state()).requests.length;
  await command('Page.navigate', { url: appUrl }, appSession);
  await waitFor(appSession, `location.hostname === 'app.rawcookie.test' && document.title === 'Live fixture'`);
  await evaluate(appSession, `fetch('/api/stopped').then(() => true)`);
  await new Promise(resolve => setTimeout(resolve, 250));
  assert.equal((await state()).requests.length, stoppedCount);
  assert.equal((await state()).active, false);
  console.log('PASS: choosing Stop while away prevents any automatic resume');

  await evaluate(mapSession, `chrome.runtime.sendMessage({type:'live:start',tabId:${tabId}})`);
  const beforeClearKey = (await state()).valueTracker.key;
  await evaluate(mapSession, `document.querySelector('#clear').click()`);
  await waitState(`state.valueTracker.key !== ${JSON.stringify(beforeClearKey)} && state.requests.length === 0`);
  assert.equal((await state()).valueTracker.scopes[ciIdentity][0].version, 1);
  await command('Target.activateTarget', { targetId: appTarget });
  await click(appSession, '#site-popup');
  const survivingTarget = await findTarget(`http://app.rawcookie.test:${port}/popup-account`);
  const { sessionId: survivingSession } = await command('Target.attachToTarget', { targetId: survivingTarget.targetId, flatten: true });
  await waitFor(survivingSession, `document.title === 'Live fixture'`);
  await waitState('state.trackedTabs.length === 2');
  await command('Target.closeTarget', { targetId: appTarget });
  await waitState(`state.active && state.trackedTabs.length === 1 && state.tabId !== ${tabId}`);
  await evaluate(survivingSession, `fetch('/api/opener-closed').then(() => true)`);
  await waitState(`state.requests.some(request => request.endpoint.path === '/api/opener-closed' && request.completedAt)`);
  await evaluate(mapSession, `document.querySelector('#return').click()`);
  assert.equal(await evaluate(mapSession, `chrome.tabs.get(${(await state()).tabId}).then(tab => tab.active)`), true);
  await command('Target.closeTarget', { targetId: survivingTarget.targetId });
  await waitState('state.active === false');
  assert.match((await state()).stoppedReason, /closed/);
  await evaluate(mapSession, `document.querySelector('#clear').click()`);
  await waitState('state.requests.length === 0 && state.actions.length === 0');
  assert.deepEqual(await evaluate(mapSession, `chrome.storage.local.get(null)`), {});
  assert.deepEqual(failures, []);
  console.log('PASS: closing the opener promotes its remaining popup; closing the last tracked window stops capture; Clear works; no capture persisted in local storage');
} finally {
  await browser.close();
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
}
