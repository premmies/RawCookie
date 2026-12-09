import assert from 'node:assert/strict';
import { pageContext } from '../cookie-utils.js';
import { launchChrome } from './chrome-session.mjs';
import { extensionFixture } from './extension-fixture.mjs';

const url = 'https://www.rawcookie.test/account';
const secret = 'TEST-ONLY-COOKIE-VALUE';
const browser = await launchChrome();
const { command, evaluate, waitFor } = browser;
const fixtureErrors = [];

async function loadFixture(name, origins) {
  // Pre-grant only fixture hosts to avoid a native permission dialog in headless
  // Chrome. The production popup, Chrome cookie API, and store remain real.
  const directory = await extensionFixture(name, origins);
  return command('Extensions.loadUnpacked', { path: directory });
}

async function openPopup(id) {
  const { targetInfos: tabs } = await command('Target.getTargets', { filter: [{ type: 'tab', exclude: false }] });
  const tab = tabs.find(item => item.url === url);
  await command('Extensions.triggerAction', { id, targetId: tab.targetId });
  for (let attempt = 0; attempt < 100; attempt++) {
    const { targetInfos } = await command('Target.getTargets');
    const popup = targetInfos.find(item => item.url === `chrome-extension://${id}/popup.html`);
    if (popup) {
      const { sessionId } = await command('Target.attachToTarget', { targetId: popup.targetId, flatten: true });
      await waitFor(sessionId, `document.querySelector('#inspect')?.disabled === false`);
      return { sessionId, targetId: popup.targetId };
    }
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw Error('Extension popup did not open');
}

try {
  console.log('Browser:', (await command('Browser.getVersion')).product);
  const { targetId } = await command('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await command('Target.attachToTarget', { targetId, flatten: true });
  browser.onEvent(message => {
    if (message.method === 'Fetch.requestPaused') {
      command('Fetch.fulfillRequest', {
        requestId: message.params.requestId, responseCode: 200,
        responseHeaders: [{ name: 'Content-Type', value: 'text/html' }],
        body: Buffer.from('<title>RawCookie fixture</title><p>Local browser test</p>').toString('base64'),
      }, message.sessionId).catch(error => fixtureErrors.push(error));
    }
  });
  await command('Fetch.enable', { patterns: [{ urlPattern: '*' }] }, sessionId);
  await command('Page.navigate', { url }, sessionId);
  await waitFor(sessionId, `document.title === 'RawCookie fixture'`);
  await command('Storage.setCookies', { cookies: [
    { name: 'parent_secure', value: secret, domain: '.rawcookie.test', path: '/', secure: true, httpOnly: true },
    { name: 'parent_plain', value: secret, domain: '.rawcookie.test', path: '/', secure: false },
    { name: 'admin_only', value: secret, domain: '.rawcookie.test', path: '/admin', secure: true },
    { name: 'sibling_only', value: secret, domain: 'other.rawcookie.test', path: '/', secure: true },
    { name: 'unrelated', value: secret, domain: 'unrelated.test', path: '/', secure: true },
  ] });
  const baseline = await loadFixture('browser-baseline', ['https://www.rawcookie.test/*']);
  const oldPopup = await openPopup(baseline.id);
  const before = await evaluate(oldPopup.sessionId, `chrome.cookies.getAll({url:${JSON.stringify(url)}}).then(c => c.length)`);
  assert.equal(before, 0);
  console.log('PASS: reproduced zero cookies with the original www-only permission');
  await command('Target.closeTarget', { targetId: oldPopup.targetId });
  await command('Extensions.uninstall', { id: baseline.id });

  const fixed = await loadFixture('browser-fixed', pageContext(url).permissions);
  const popup = await openPopup(fixed.id);
  await evaluate(popup.sessionId, `document.querySelector('#inspect').click()`, { userGesture: true });
  await waitFor(popup.sessionId, `!document.querySelector('#inspect').disabled`);
  assert.match(await evaluate(popup.sessionId, `document.querySelector('#status').textContent`), /Snapshot updated/);
  assert.deepEqual(await evaluate(popup.sessionId, `Array.from(document.querySelectorAll('.cookie-name'), e => e.textContent)`), ['parent_plain', 'parent_secure']);
  assert.equal(await evaluate(popup.sessionId, `document.querySelector('#http-only-count').textContent`), '1');
  assert.equal(await evaluate(popup.sessionId, `document.querySelector('#secure-count').textContent`), '1');
  assert.equal(await evaluate(popup.sessionId, `document.body.textContent.includes(${JSON.stringify(secret)})`), false);
  console.log('PASS: real popup reads parent-domain Secure, non-Secure, and HttpOnly cookies');
  console.log('PASS: other paths, sibling hosts, unrelated sites, and raw values stay out of the results');
  const httpNames = await evaluate(popup.sessionId, `chrome.cookies.getAll({url:'http://www.rawcookie.test/account'}).then(c => c.map(x => x.name))`);
  assert.deepEqual(httpNames, ['parent_plain']);
  console.log('PASS: HTTP queries exclude Secure cookies');
  await evaluate(popup.sessionId, `document.querySelector('#search').value = 'parent_secure'; document.querySelector('#search').dispatchEvent(new Event('input'))`);
  assert.equal(await evaluate(popup.sessionId, `document.querySelectorAll('.cookie').length`), 1);
  console.log('PASS: filtering works on real browser results');

  // Add category fixtures after the original cookie-query regression checks.
  await command('Storage.setCookies', { cookies: [
    { name: 'session_id', value: secret, domain: '.rawcookie.test', path: '/', secure: true, httpOnly: true },
    { name: 'csrf_token', value: secret, domain: '.rawcookie.test', path: '/', secure: true },
    { name: '_ga', value: secret, domain: '.rawcookie.test', path: '/', secure: true },
  ] });
  await evaluate(popup.sessionId, `document.querySelector('#search').value = ''; document.querySelector('#inspect').click()`, { userGesture: true });
  await waitFor(popup.sessionId, `!document.querySelector('#inspect').disabled && document.querySelector('#total-count').textContent === '5'`);
  await evaluate(popup.sessionId, `document.querySelector('[data-view="important"]').click()`);
  assert.deepEqual(await evaluate(popup.sessionId, `Array.from(document.querySelectorAll('.cookie-name'), e => e.textContent)`), ['csrf_token', 'session_id']);
  await evaluate(popup.sessionId, `document.querySelector('#search').value = 'csrf'; document.querySelector('#search').dispatchEvent(new Event('input'))`);
  assert.deepEqual(await evaluate(popup.sessionId, `Array.from(document.querySelectorAll('.cookie-name'), e => e.textContent)`), ['csrf_token']);
  await evaluate(popup.sessionId, `document.querySelector('#search').value = ''; document.querySelector('[data-view="auth"]').click()`);
  assert.deepEqual(await evaluate(popup.sessionId, `Array.from(document.querySelectorAll('.cookie-name'), e => e.textContent)`), ['session_id']);
  await evaluate(popup.sessionId, `document.querySelector('[data-view="csrf"]').click()`);
  assert.deepEqual(await evaluate(popup.sessionId, `Array.from(document.querySelectorAll('.cookie-name'), e => e.textContent)`), ['csrf_token']);
  await evaluate(popup.sessionId, `document.querySelector('[data-view="analytics"]').click()`);
  assert.deepEqual(await evaluate(popup.sessionId, `Array.from(document.querySelectorAll('.cookie-name'), e => e.textContent)`), ['_ga']);
  await evaluate(popup.sessionId, `document.querySelector('[data-view="all"]').click()`);
  assert.equal(await evaluate(popup.sessionId, `document.querySelectorAll('.cookie').length`), 5);
  assert.equal(await evaluate(popup.sessionId, `Array.from(document.querySelectorAll('.cookie')).find(row => row.querySelector('.cookie-name').textContent === 'parent_secure').querySelector('.classification-reason').textContent.includes('No name-based rule')`), true);
  console.log('PASS: all categories, Important, classification reasons, and combined search');

  await evaluate(popup.sessionId, `Array.from(document.querySelectorAll('.cookie')).find(row => row.querySelector('.cookie-name').textContent === 'parent_secure').querySelector('.star-button').click()`);
  await waitFor(popup.sessionId, `document.querySelectorAll('.star-button[aria-pressed="true"]:enabled').length === 1`);
  await evaluate(popup.sessionId, `document.querySelector('[data-view="important"]').click()`);
  assert.deepEqual(await evaluate(popup.sessionId, `Array.from(document.querySelectorAll('.cookie-name'), e => e.textContent)`), ['csrf_token', 'parent_secure', 'session_id']);
  await evaluate(popup.sessionId, `document.querySelector('[data-view="starred"]').click()`);
  assert.deepEqual(await evaluate(popup.sessionId, `Array.from(document.querySelectorAll('.cookie-name'), e => e.textContent)`), ['parent_secure']);
  const savedStars = await evaluate(popup.sessionId, `chrome.storage.local.get(null)`);
  assert.equal(Object.keys(savedStars).length, 1);
  assert.deepEqual(Object.values(savedStars), [true]);
  assert.equal(JSON.stringify(savedStars).includes(secret), false);
  assert.equal(JSON.stringify(savedStars).includes('expirationDate'), false);
  assert.equal(await evaluate(popup.sessionId, `document.documentElement.scrollWidth <= innerWidth`), true);
  console.log('PASS: starring adds unclassified cookies to Important and saves only a bookmark identity');

  await command('Target.closeTarget', { targetId: popup.targetId });
  await command('Storage.setCookies', { cookies: [
    { name: 'parent_secure', value: 'ROTATED-TEST-SECRET', domain: '.rawcookie.test', path: '/', secure: true, httpOnly: true },
  ] });
  const reopened = await openPopup(fixed.id);
  await evaluate(reopened.sessionId, `document.querySelector('#inspect').click()`, { userGesture: true });
  await waitFor(reopened.sessionId, `!document.querySelector('#inspect').disabled && !document.querySelector('#results').hidden`);
  await evaluate(reopened.sessionId, `document.querySelector('[data-view="starred"]').click()`);
  assert.deepEqual(await evaluate(reopened.sessionId, `Array.from(document.querySelectorAll('.cookie-name'), e => e.textContent)`), ['parent_secure']);
  await evaluate(reopened.sessionId, `document.querySelector('.star-button').focus(); document.querySelector('.star-button').click()`);
  await waitFor(reopened.sessionId, `document.querySelectorAll('.cookie').length === 0`);
  assert.deepEqual(await evaluate(reopened.sessionId, `chrome.storage.local.get(null)`), {});
  assert.match(await evaluate(reopened.sessionId, `document.querySelector('#empty').textContent`), /No starred cookies/);
  assert.equal(await evaluate(reopened.sessionId, `document.activeElement.dataset.view`), 'starred');
  console.log('PASS: stars survive popup reopening and value rotation; unstar removes the saved identity');
  await evaluate(reopened.sessionId, `
    document.querySelector('[data-view="all"]').click();
    globalThis.realStorageSet = chrome.storage.local.set;
    chrome.storage.local.set = async () => { throw Error('Test storage unavailable'); };
    document.querySelector('.star-button').click();
  `);
  await waitFor(reopened.sessionId, `document.querySelector('#star-status').textContent.includes('Could not save')`);
  assert.deepEqual(await evaluate(reopened.sessionId, `chrome.storage.local.get(null)`), {});
  assert.equal(await evaluate(reopened.sessionId, `document.querySelectorAll('.star-button[aria-pressed="true"]').length`), 0);
  await evaluate(reopened.sessionId, `
    chrome.storage.local.set = globalThis.realStorageSet;
    globalThis.realStorageGet = chrome.storage.local.get;
    chrome.storage.local.get = async () => { throw Error('Test storage unavailable'); };
    document.querySelector('#inspect').click();
  `, { userGesture: true });
  await waitFor(reopened.sessionId, `!document.querySelector('#inspect').disabled`);
  assert.equal(await evaluate(reopened.sessionId, `document.querySelectorAll('.cookie').length`), 5);
  assert.equal(await evaluate(reopened.sessionId, `document.querySelectorAll('.star-button:disabled').length`), 5);
  assert.match(await evaluate(reopened.sessionId, `document.querySelector('#star-status').textContent`), /Saved stars are unavailable/);
  await evaluate(reopened.sessionId, `chrome.storage.local.get = globalThis.realStorageGet; document.querySelector('#inspect').click()`, { userGesture: true });
  await waitFor(reopened.sessionId, `!document.querySelector('#inspect').disabled && document.querySelectorAll('.star-button:enabled').length === 5`);
  console.log('PASS: storage failures do not claim a saved star or block inspection, and retry recovers');
  await command('Target.closeTarget', { targetId: reopened.targetId });
  await command('Extensions.uninstall', { id: fixed.id });

  // Exercise optional permissions with the shipped manifest, without pre-grants.
  // Required fixture grants above used to hide the invalid *:// request bug.
  const optional = await loadFixture('browser-optional');
  const optionalPopup = await openPopup(optional.id);
  const grants = await evaluate(optionalPopup.sessionId, `chrome.permissions.getAll()`);
  assert.deepEqual(grants.origins, []);
  const invalidRequest = await evaluate(optionalPopup.sessionId, `
    chrome.permissions.request({origins:['*://rawcookie.test/*']})
      .then(granted => ({granted}), error => ({error:error.message}))
  `, { userGesture: true });
  assert.match(invalidRequest.error, /Only permissions specified in the manifest/);
  console.log('PASS: reproduced wildcard-scheme rejection with the unchanged optional manifest');

  // A native consent dialog can pause the popup renderer, including its timers.
  // Wait in Node and let browser.close() dismiss it after validation.
  const permissionRequest = evaluate(optionalPopup.sessionId, `
    chrome.permissions.request({origins:${JSON.stringify(pageContext(url).permissions)}})
      .then(granted => ({state:'answered',granted}), error => ({state:'rejected',error:error.message}))
  `, { userGesture: true }).catch(error => ({state:'protocol-error',error:error.message}));
  const requestOutcome = await Promise.race([
    permissionRequest,
    new Promise(resolve => setTimeout(() => resolve({state:'awaiting-user'}), 1000)),
  ]);
  assert.equal(requestOutcome.state, 'awaiting-user', JSON.stringify(requestOutcome));
  console.log('PASS: explicit HTTP/HTTPS request passes validation and waits for user consent');
  assert.deepEqual(fixtureErrors, []);
} finally {
  await browser.close();
}
