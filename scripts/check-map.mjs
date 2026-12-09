import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { launchChrome } from './chrome-session.mjs';
import { extensionFixture } from './extension-fixture.mjs';
import { newCapture, safeEndpoint, LIVE_KEY } from '../live-core.js';

const capture = newCapture({ site: 'example.test', tabId: 1, storeId: '0' });
capture.active = false;
const cookie = { id: 'session', name: 'session_id', domain: 'example.test', path: '/', category: 'auth', label: 'Session / auth candidate', scopeKnown: true, valueVersion: 1, valueFirstSeen: 100, direction: 'sent' };
capture.requests = ['ranking-statistics', 'dashboard', 'settings', 'recent-events', 'activities', 'rankings'].map((path, i) => ({
  id: `r${i}`, tabId: 1, frameId: 0, time: 2000 + i, completedAt: 2100 + i, status: 200, method: i === 2 ? 'POST' : 'GET',
  endpoint: safeEndpoint(`https://example.test/player/${path}`), cookies: [cookie],
  csrf: { body: { kind: 'form', tokenField: false }, headers: { inspected: true, tokenHeader: false } },
}));
const browser = await launchChrome();
const { command, evaluate, waitFor } = browser;
const errors = [];
try {
  const path = await extensionFixture('browser-map');
  const { id } = await command('Extensions.loadUnpacked', { path });
  const { targetId } = await command('Target.createTarget', { url: `chrome-extension://${id}/map.html` });
  const { sessionId } = await command('Target.attachToTarget', { targetId, flatten: true });
  browser.onEvent(event => { if (event.sessionId === sessionId && event.method === 'Runtime.exceptionThrown') errors.push(event.params.exceptionDetails); });
  await command('Runtime.enable', {}, sessionId);
  await command('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false }, sessionId);
  await waitFor(sessionId, `!!document.querySelector('#show-map')`);
  await evaluate(sessionId, `chrome.storage.session.set({[${JSON.stringify(LIVE_KEY)}]:${JSON.stringify(capture)}})`);
  await waitFor(sessionId, `document.querySelector('#site').textContent === 'example.test'`);
  await evaluate(sessionId, `document.querySelector('#show-map').click()`);
  assert.equal(await evaluate(sessionId, `document.querySelectorAll('#endpoints .node').length`), 1);
  assert.match(await evaluate(sessionId, `document.querySelector('.request-toggle').textContent`), /Background requests · 6/);
  assert.match(await evaluate(sessionId, `document.querySelector('.request-toggle').textContent`), /CSRF/);
  assert.equal(await evaluate(sessionId, `document.querySelector('.request-toggle').getAttribute('aria-expanded')`), 'false');
  await evaluate(sessionId, `document.querySelector('.request-toggle').click()`);
  assert.equal(await evaluate(sessionId, `document.querySelectorAll('.compact-request').length`), 6);
  assert.equal(await evaluate(sessionId, `document.querySelectorAll('.compact-request.has-findings').length`), 1);
  await evaluate(sessionId, `document.querySelector('.compact-request.has-findings').click()`);
  await waitFor(sessionId, `document.querySelector('#detail-title').textContent === 'POST /player/settings' && document.querySelectorAll('#connections path:not(.dimmed)').length === 1`);
  assert.match(await evaluate(sessionId, `document.querySelector('#detail-content').textContent`), /CSRF · Needs review/);
  assert.equal(await evaluate(sessionId, `document.querySelector('#cookies .node').classList.contains('dimmed')`), false);
  // Live storage refresh must preserve expansion and selection.
  await evaluate(sessionId, `chrome.storage.session.get(${JSON.stringify(LIVE_KEY)}).then(saved => { saved[${JSON.stringify(LIVE_KEY)}].observedRequests++; return chrome.storage.session.set(saved); })`);
  await waitFor(sessionId, `document.querySelectorAll('.compact-request').length === 6 && !!document.querySelector('.compact-request[aria-pressed="true"]')`);
  await writeFile('.artifacts/background-requests.png', Buffer.from((await command('Page.captureScreenshot', { format: 'png' }, sessionId)).data, 'base64'));
  assert.equal(await evaluate(sessionId, `document.documentElement.scrollWidth <= innerWidth`), true);
  await evaluate(sessionId, `document.querySelector('.request-toggle').click()`);
  assert.equal(await evaluate(sessionId, `document.querySelectorAll('.compact-request').length`), 0);
  assert.equal(await evaluate(sessionId, `document.querySelector('#request-count').textContent`), '6');
  assert.equal(await evaluate(sessionId, `document.querySelector('#reset-selection').hidden`), true);
  capture.actions = [0, 3].map((i, index) => ({ id: `a${index}`, tabId: 1, frameId: 0, time: 2000 + i, kind: 'navigation', label: `Navigate /dashboard${index}` }));
  capture.runId = 'grouped-actions';
  await evaluate(sessionId, `chrome.storage.session.set({[${JSON.stringify(LIVE_KEY)}]:${JSON.stringify(capture)}})`);
  await waitFor(sessionId, `document.querySelectorAll('.request-toggle').length === 2`);
  assert.equal(await evaluate(sessionId, `document.querySelectorAll('.compact-request').length`), 0);
  await evaluate(sessionId, `document.querySelector('.request-toggle').click()`);
  assert.equal(await evaluate(sessionId, `document.querySelectorAll('.compact-request').length`), 3);
  assert.equal(await evaluate(sessionId, `document.querySelectorAll('.request-toggle[aria-expanded="false"]').length`), 1);
  await evaluate(sessionId, `document.querySelector('.compact-request.has-findings').click()`);
  await waitFor(sessionId, `document.querySelectorAll('#connections path:not(.dimmed)').length === 2`);
  await evaluate(sessionId, `document.querySelectorAll('.request-toggle')[1].click()`);
  assert.equal(await evaluate(sessionId, `document.querySelectorAll('.compact-request').length`), 6);
  await evaluate(sessionId, `document.querySelector('.request-toggle').click()`);
  assert.equal(await evaluate(sessionId, `document.querySelectorAll('.compact-request').length`), 3);
  await writeFile('.artifacts/action-groups.png', Buffer.from((await command('Page.captureScreenshot', { format: 'png' }, sessionId)).data, 'base64'));
  assert.deepEqual(errors, []);
  console.log('PASS: collapsed group, compact rows, CSRF badges, selected cookie connections, details, live refresh, collapse, retained counts, and layout');
} finally { await browser.close(); }
