import assert from 'node:assert/strict';
import { cp, copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pageContext } from '../cookie-utils.js';
import { launchChrome } from './chrome-session.mjs';

const url = 'https://www.rawcookie.test/account';
const secret = 'TEST-ONLY-COOKIE-VALUE';
const browser = await launchChrome();
const { command, evaluate, waitFor } = browser;
const fixtureErrors = [];

async function loadFixture(name, origins) {
  const directory = resolve('.artifacts', name);
  await mkdir(directory, { recursive: true });
  for (const file of ['popup.html', 'popup.js', 'popup.css', 'cookie-utils.js']) {
    await copyFile(resolve(file), resolve(directory, file));
  }
  await cp(resolve('vendor'), resolve(directory, 'vendor'), { recursive: true });
  const manifest = JSON.parse(await readFile('manifest.json', 'utf8'));
  // Pre-grant only fixture hosts to avoid a native permission dialog in headless
  // Chrome. The production popup, Chrome cookie API, and store remain real.
  if (origins) manifest.host_permissions = origins;
  await writeFile(resolve(directory, 'manifest.json'), JSON.stringify(manifest));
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
  await command('Target.closeTarget', { targetId: popup.targetId });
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
