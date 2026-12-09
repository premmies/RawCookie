import { cookieMetadata } from './cookie-utils.js';
import { cookieStarKey, matchesCookieView } from './cookie-classifier.js';
import { LIVE_KEY, MAX_REQUESTS, MAX_ACTIONS, MAX_TRACKED_TABS, siteScope, inSite, safeEndpoint, newCapture, canObserveRequest, trackedTab, mappedCookie } from './live-core.js';
import { bodySignals, headerSignals, MAX_CHECKPOINTS } from './review-signals.js';
import { createValueTracker, createFingerprinter, rememberValue, requestCookiePairs, responseCookieInputs,
  versionedSentCookies, versionedResponseCookies } from './cookie-versions.js';

let capture = null;
let stars = new Set();
let flushTimer;
let queue = Promise.resolve();
let hydrated = false;
let fingerprint = null;
const ready = Promise.all([chrome.storage.session.get(LIVE_KEY), chrome.storage.local.get(null)])
  .then(async ([session, local]) => {
    capture = [3, 4].includes(session[LIVE_KEY]?.version) ? session[LIVE_KEY] : null;
    if (capture?.version === 3) {
      capture.version = 4;
      capture.trackedTabs = [{ tabId: capture.tabId, waitingForSite: !!capture.waitingForSite }];
      for (const item of [...capture.actions, ...capture.requests, ...Object.values(capture.pending)]) item.tabId = capture.tabId;
    }
    stars = new Set(Object.keys(local).filter(key => key.startsWith('rawcookie.star.v1:') && local[key] === true));
    if (capture?.valueTracker) fingerprint = await createFingerprinter(capture.valueTracker);
    hydrated = true;
  });

function enqueue(task) {
  const next = queue.then(() => ready).then(task);
  queue = next.catch(async () => {
    if (capture) {
      capture.error = 'A browser operation failed. Stop and restart capture if updates stop.';
      await save().catch(() => {});
    }
  });
  return next;
}

async function save() {
  if (capture) await chrome.storage.session.set({ [LIVE_KEY]: capture });
}
function changed() {
  if (!flushTimer) flushTimer = setTimeout(() => {
    flushTimer = undefined;
    enqueue(save).catch(() => {});
  }, 150);
}
function liveEvent(details) {
  return canObserveRequest(capture, details);
}
function potentiallyObservable(details) {
  return capture?.active && inSite(details.url, capture.site)
    && (!trackedTab(capture, details.tabId) || liveEvent(details));
}
async function observeEvent(details) {
  // onCreated and network events have no guaranteed relative ordering.
  // Resolve an opener here as well so the popup's first navigation is included.
  if (capture?.active && !trackedTab(capture, details.tabId)) {
    await attachRelatedTab(details.tabId, undefined, details.type === 'main_frame' ? details.url : undefined);
  }
  return liveEvent(details);
}
function updateWaiting() {
  capture.waitingForSite = capture.trackedTabs.length > 0 && capture.trackedTabs.every(tab => tab.waitingForSite);
}
async function setBadge(tab) {
  await chrome.action.setBadgeBackgroundColor({ color: tab.waitingForSite ? '#dec087' : '#a2c775', tabId: tab.tabId }).catch(() => {});
  await chrome.action.setBadgeText({ text: tab.waitingForSite ? 'WAIT' : 'LIVE', tabId: tab.tabId }).catch(() => {});
}
async function attachRelatedTab(tabId, sourceTabId, rawUrl, depth = 0) {
  if (!capture?.active || tabId < 0 || depth >= MAX_TRACKED_TABS) return null;
  const existing = trackedTab(capture, tabId);
  if (existing) return existing;
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (!tab) return null;
  const opener = sourceTabId ?? tab.openerTabId;
  if (!Number.isInteger(opener) || opener === tabId) return null;
  const parent = trackedTab(capture, opener) ?? await attachRelatedTab(opener, undefined, undefined, depth + 1);
  if (!parent) return null;
  if (capture.trackedTabs.length >= MAX_TRACKED_TABS) {
    capture.error = `Capture can follow up to ${MAX_TRACKED_TABS} related tabs or windows. Close an unused tracked tab before opening another.`;
    changed();
    return null;
  }
  const stores = await chrome.cookies.getAllCookieStores();
  if (!stores.some(store => store.id === capture.storeId && store.tabIds.includes(tabId))) return null;
  const entry = { tabId, waitingForSite: !inSite(rawUrl ?? tab.pendingUrl ?? tab.url, capture.site) };
  capture.trackedTabs.push(entry);
  updateWaiting();
  await setBadge(entry);
  changed();
  return entry;
}
async function injectObserver(tabId = capture?.tabId) {
  if (!capture?.active || !trackedTab(capture, tabId) || trackedTab(capture, tabId).waitingForSite) return;
  try {
    await chrome.scripting.executeScript({ target: { tabId, frameIds: [0] }, files: ['action-observer.js'], injectImmediately: true });
  } catch {
    // Login callbacks often close their own window immediately.
    if (!await chrome.tabs.get(tabId).catch(() => null)) return;
    capture.error = 'Action capture is unavailable on this page. Network observation may still work.';
    changed();
  }
}
async function refreshCatalog() {
  const all = await chrome.cookies.getAll({ domain: capture.site, storeId: capture.storeId });
  const important = all.filter(cookie => !cookie.partitionKey && matchesCookieView(cookie, 'important', stars, capture.storeId)).slice(0, 500);
  capture.catalog = [];
  const time = Date.now();
  for (const cookie of important) {
    const id = cookieStarKey(cookie, capture.storeId);
    const version = rememberValue(capture.valueTracker, id, await fingerprint(id, cookie.value), time);
    capture.catalog.push({ ...cookieMetadata(cookie), ...version });
  }
}
function checkpoint(kind) {
  const time = Date.now();
  capture.checkpoints.push({ id: `c${capture.nextId++}`, kind, time, cookies: capture.catalog
    .filter(cookie => matchesCookieView(cookie, 'auth', stars, capture.storeId) || stars.has(cookieStarKey(cookie, capture.storeId)))
    .map(cookie => ({ ...mappedCookie(cookie, capture.storeId, stars), valueVersion: cookie.valueVersion ?? null })) });
  capture.checkpoints = capture.checkpoints.slice(-MAX_CHECKPOINTS);
}
async function resetValueTracker() {
  capture.valueTracker = createValueTracker();
  fingerprint = await createFingerprinter(capture.valueTracker);
}
async function stop(reason) {
  if (!capture) return;
  capture.active = false;
  capture.waitingForSite = false;
  capture.stoppedReason = reason;
  capture.pending = {};
  capture.valueTracker = null;
  fingerprint = null;
  for (const { tabId } of capture.trackedTabs) {
    chrome.tabs.sendMessage(tabId, { type: 'live:control', active: false }).catch(() => {});
    await chrome.action.setBadgeText({ text: '', tabId }).catch(() => {});
  }
  await save();
}
async function navigationLocation(rawUrl, tabId) {
  const tab = trackedTab(capture, tabId);
  if (!tab) return;
  const waiting = !inSite(rawUrl, capture.site);
  if (tab.waitingForSite === waiting) return;
  tab.waitingForSite = waiting;
  updateWaiting();
  if (waiting) {
    chrome.tabs.sendMessage(tabId, { type: 'live:control', active: false }).catch(() => {});
  } else {
    // Login may rotate cookies while our tab is visiting another domain.
    await refreshCatalog();
  }
  await setBadge(tab);
  await save();
}
function addAction(kind, label, time, frameId = 0, tabId = capture.tabId) {
  capture.actions.push({ id: `a${capture.nextId++}`, kind, label, time, frameId, tabId });
  capture.actions = capture.actions.slice(-MAX_ACTIONS);
  changed();
}
function beginRequest(details) {
  const request = { id: `r${capture.nextId++}`, endpoint: safeEndpoint(details.url),
    method: details.method, type: details.type, frameId: details.frameId, tabId: details.tabId,
    time: details.timeStamp, status: null, completedAt: null, cookies: [],
    csrf: { body: details.csrfBody ?? { kind: 'unavailable', tokenField: false }, headers: null } };
  capture.pending[details.requestId] = request;
  capture.observedRequests++;
  const ids = Object.keys(capture.pending);
  for (const id of ids.slice(0, Math.max(0, ids.length - 100))) delete capture.pending[id];
  if (details.type === 'main_frame') addAction('navigation', `Navigate ${request.endpoint.path}`, details.timeStamp, 0, details.tabId);
  changed();
  return request;
}
function record(request) {
  if (!request.cookies.length) return;
  const index = capture.requests.findIndex(item => item.id === request.id);
  if (index < 0) capture.requests.push(request);
  else capture.requests[index] = request;
  if (capture.requests.length > MAX_REQUESTS) { capture.requests.shift(); capture.dropped++; }
  changed();
}
function eventData(details) {
  // Only this metadata, and versioned observations, may enter retained requests.
  return { requestId: details.requestId, tabId: details.tabId, url: details.url,
    method: details.method, type: details.type, frameId: details.frameId,
    timeStamp: details.timeStamp, statusCode: details.statusCode };
}

const requestFilter = { urls: ['http://*/*', 'https://*/*'], types: ['main_frame', 'sub_frame', 'xmlhttprequest', 'other'] };
chrome.webRequest.onBeforeRequest.addListener(details => {
  if (hydrated && !potentiallyObservable(details)) return;
  const event = eventData(details);
  event.csrfBody = bodySignals(details.requestBody, details.method);
  enqueue(async () => { if (await observeEvent(event)) beginRequest(event); }).catch(() => {});
}, requestFilter, ['requestBody']);
chrome.webRequest.onSendHeaders.addListener(details => {
  if (hydrated && !potentiallyObservable(details)) return;
  const event = eventData(details);
  const pairs = requestCookiePairs(details.requestHeaders);
  const signals = headerSignals(details.requestHeaders);
  enqueue(async () => {
    if (!await observeEvent(event)) return;
    const request = capture.pending[event.requestId] ?? beginRequest(event);
    request.csrf.headers = signals;
    request.cookies = request.cookies.filter(cookie => cookie.direction !== 'sent');
    request.cookies.push(...await versionedSentCookies(pairs, event.url, capture.catalog, capture.storeId, stars,
      capture.valueTracker, fingerprint, event.timeStamp));
    record(request);
  }).catch(() => {});
}, requestFilter, ['requestHeaders', 'extraHeaders']);
chrome.webRequest.onHeadersReceived.addListener(details => {
  if (hydrated && !potentiallyObservable(details)) return;
  const event = eventData(details);
  const inputs = responseCookieInputs(details.responseHeaders, details.url, details.timeStamp);
  enqueue(async () => {
    if (!await observeEvent(event)) return;
    const request = capture.pending[event.requestId] ?? beginRequest(event);
    request.status = event.statusCode;
    request.cookies.push(...await versionedResponseCookies(inputs, capture.storeId, stars, capture.valueTracker, fingerprint, event.timeStamp));
    record(request);
  }).catch(() => {});
}, requestFilter, ['responseHeaders', 'extraHeaders']);
function finish(details, status) {
  if (hydrated && !potentiallyObservable(details)) return;
  const event = eventData(details);
  enqueue(() => {
    if (!liveEvent(event)) return;
    const request = capture.pending[event.requestId];
    if (request) { request.status = status; request.completedAt = event.timeStamp; record(request); delete capture.pending[event.requestId]; }
    changed();
  }).catch(() => {});
}
chrome.webRequest.onCompleted.addListener(details => finish(details, details.statusCode), requestFilter);
chrome.webRequest.onErrorOccurred.addListener(details => finish(details, 'Failed'), requestFilter);
chrome.webRequest.onBeforeRedirect.addListener(details => finish(details, details.statusCode), requestFilter);

async function reconcileTab(tabId) {
  if (!capture?.active || !trackedTab(capture, tabId)) return;
  const frame = await chrome.webNavigation.getFrame({ tabId, frameId: 0 }).catch(() => null);
  if (frame) {
    await navigationLocation(frame.url, tabId);
    if (!trackedTab(capture, tabId).waitingForSite) await injectObserver(tabId);
  }
}
chrome.tabs.onCreated.addListener(tab => {
  if (!Number.isInteger(tab.openerTabId)) return;
  enqueue(async () => {
    if (await attachRelatedTab(tab.id, tab.openerTabId, tab.pendingUrl ?? tab.url)) await reconcileTab(tab.id);
  }).catch(() => {});
});
chrome.webNavigation.onCreatedNavigationTarget.addListener(details => {
  enqueue(async () => {
    // Browser-provided source IDs also cover target=_blank/noopener links.
    if (await attachRelatedTab(details.tabId, details.sourceTabId, details.url)) await reconcileTab(details.tabId);
  }).catch(() => {});
});
chrome.webNavigation.onBeforeNavigate.addListener(details => {
  if (details.frameId !== 0) return;
  enqueue(async () => {
    if (!capture?.active) return;
    if (trackedTab(capture, details.tabId) || await attachRelatedTab(details.tabId, undefined, details.url)) {
      await navigationLocation(details.url, details.tabId);
    }
  }).catch(() => {});
});
chrome.webNavigation.onCommitted.addListener(details => {
  if (details.frameId !== 0) return;
  enqueue(async () => {
    if (!capture?.active || !trackedTab(capture, details.tabId)) return;
    // Redirects can leave the site without another onBeforeNavigate event.
    await navigationLocation(details.url, details.tabId);
    if (!trackedTab(capture, details.tabId).waitingForSite) await injectObserver(details.tabId);
  }).catch(() => {});
});
chrome.webNavigation.onErrorOccurred.addListener(details => {
  if (details.frameId !== 0) return;
  enqueue(async () => {
    // A cancelled/failed redirect can leave the original document visible.
    await reconcileTab(details.tabId);
  }).catch(() => {});
});
chrome.webNavigation.onHistoryStateUpdated.addListener(details => {
  if (details.frameId !== 0) return;
  enqueue(() => {
    if (liveEvent(details)) addAction('navigation', `Route ${safeEndpoint(details.url).path}`, details.timeStamp, 0, details.tabId);
  }).catch(() => {});
});
chrome.tabs.onRemoved.addListener(tabId => {
  enqueue(async () => {
    if (!capture?.active || !trackedTab(capture, tabId)) return;
    capture.trackedTabs = capture.trackedTabs.filter(tab => tab.tabId !== tabId);
    for (const [id, request] of Object.entries(capture.pending)) if (request.tabId === tabId) delete capture.pending[id];
    if (!capture.trackedTabs.length) { await stop('All tracked tabs and windows closed.'); return; }
    if (capture.tabId === tabId) capture.tabId = (capture.trackedTabs.find(tab => !tab.waitingForSite) ?? capture.trackedTabs[0]).tabId;
    updateWaiting();
    await save();
  }).catch(() => {});
});
chrome.cookies.onChanged.addListener(change => {
  if (change.cookie.partitionKey) return;
  const cookie = cookieMetadata(change.cookie);
  const storeId = change.cookie.storeId;
  const removed = change.removed;
  const overwritten = removed && change.cause === 'overwrite';
  const value = removed ? undefined : change.cookie.value;
  const time = Date.now();
  enqueue(async () => {
    if (!capture?.active || capture.storeId !== storeId
      || !inSite(`https://${cookie.domain.replace(/^\./, '')}/`, capture.site)) return;
    const key = cookieStarKey(cookie, storeId);
    // Chrome reports overwrites as remove + add. Keep scope metadata during
    // that gap so an in-flight request can still resolve its actual value.
    if (overwritten) return;
    capture.catalog = capture.catalog.filter(item => cookieStarKey(item, storeId) !== key);
    if (!removed && matchesCookieView(cookie, 'important', stars, storeId)) {
      const version = rememberValue(capture.valueTracker, key, await fingerprint(key, value), time);
      capture.catalog.push({ ...cookie, ...version });
      capture.catalog = capture.catalog.slice(-500);
    }
    changed();
  }).catch(() => {});
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  const entries = Object.entries(changes).filter(([key]) => key.startsWith('rawcookie.star.v1:'));
  if (!entries.length) return;
  enqueue(async () => {
    for (const [key, change] of entries) {
      if (change.newValue === true) stars.add(key); else stars.delete(key);
    }
    if (capture?.active) { await refreshCatalog(); changed(); }
  }).catch(() => {});
});
chrome.permissions.onRemoved.addListener(() => {
  enqueue(async () => {
    if (capture?.active && !await chrome.permissions.contains({ origins: siteScope(`https://${capture.site}/`).origins })) {
      await stop('Site access was removed. Start a new map to request access again.');
    }
  }).catch(() => {});
});

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (!message?.type?.startsWith('live:')) return false;
  const extensionPage = sender.id === chrome.runtime.id
    && ['popup.html', 'map.html'].some(page => sender.url === chrome.runtime.getURL(page));
  const task = enqueue(async () => {
    if (message.type === 'live:hello' || message.type === 'live:action') {
      const tab = trackedTab(capture, sender.tab?.id);
      const active = capture?.active && tab && !tab.waitingForSite
        && sender.frameId === 0 && inSite(sender.url, capture.site);
      if (message.type === 'live:action' && active && ['click', 'submit'].includes(message.kind)
        && typeof message.label === 'string' && Number.isFinite(message.time) && Math.abs(Date.now() - message.time) < 10000) {
        addAction(message.kind, message.label.replace(/[\r\n\t]/g, ' ').slice(0, 80), message.time, sender.frameId, sender.tab.id);
      }
      return { active: !!active };
    }
    if (!extensionPage) throw Error('This control is available only from RawCookie.');
    if (message.type === 'live:status') return { active: !!capture?.active, waitingForSite: !!capture?.waitingForSite,
      hasMap: !!capture, tabId: capture?.tabId, site: capture?.site, trackedTabs: capture?.trackedTabs ?? [] };
    if (message.type === 'live:start') {
      const tab = await chrome.tabs.get(message.tabId);
      const scope = siteScope(tab.url);
      if (!await chrome.permissions.contains({ origins: scope.origins })) throw Error('Allow access to this site and its subdomains first.');
      const stores = await chrome.cookies.getAllCookieStores();
      const store = stores.find(item => item.tabIds.includes(tab.id));
      if (!store) throw Error('Could not access this tab’s cookie store.');
      if (capture?.active) await stop('Replaced by a new capture.');
      capture = newCapture({ ...scope, tabId: tab.id, storeId: store.id });
      try {
        await resetValueTracker();
        await refreshCatalog();
        checkpoint('baseline');
        addAction('navigation', `Start at ${safeEndpoint(tab.url).path}`, Date.now());
        await injectObserver();
        await chrome.action.setBadgeBackgroundColor({ color: '#a2c775', tabId: tab.id });
        await chrome.action.setBadgeText({ text: 'LIVE', tabId: tab.id });
        await save();
      } catch (error) {
        await stop('Capture could not start. Please try again.').catch(() => {});
        throw error;
      }
      return { active: true };
    }
    if (message.type === 'live:stop') { await stop('Stopped by you.'); return { active: false }; }
    if (message.type === 'live:checkpoint') {
      if (!capture?.active || capture.waitingForSite) throw Error('Return to the tracked site with capture running before marking a checkpoint.');
      if (!['login', 'logout'].includes(message.kind)) throw Error('Unknown checkpoint.');
      const tabs = await Promise.all(capture.trackedTabs.map(tab => chrome.tabs.get(tab.tabId).catch(() => null)));
      if (!tabs.some(tab => inSite(tab?.url, capture.site))) throw Error('Return to the tracked site before marking a checkpoint.');
      await refreshCatalog();
      checkpoint(message.kind);
      await save();
      return { marked: message.kind };
    }
    if (message.type === 'live:clear') {
      if (capture) {
        capture.actions = []; capture.requests = []; capture.pending = {}; capture.checkpoints = [];
        capture.observedRequests = 0; capture.dropped = 0; capture.error = '';
        if (capture.active) { await resetValueTracker(); await refreshCatalog(); checkpoint('baseline'); }
        await save();
      }
      return { cleared: true };
    }
    throw Error('Unknown capture command.');
  });
  task.then(reply, error => reply({ error: error.message }));
  return true;
});
