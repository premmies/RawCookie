import { pageContext, cookieMetadata, sameSiteLabel, expirationLabel, filterCookies } from './cookie-utils.js';
import { COOKIE_VIEWS, classifyCookie, cookieStarKey, matchesCookieView } from './cookie-classifier.js';
import { siteScope } from './live-core.js';

const ui = Object.fromEntries([
  'site-name', 'inspect', 'status', 'results', 'total-count', 'secure-count',
  'http-only-count', 'result-count', 'search', 'cookie-list', 'empty', 'filters', 'star-status', 'filter-note',
  'start-live', 'open-map', 'live-status',
].map(id => [id, document.getElementById(id)]));

let target = null;
let cookies = [];
let storeId = '';
let selectedView = 'all';
let starsReady = false;
let starredKeys = new Set();
const pendingStars = new Set();

const filterButtons = COOKIE_VIEWS.map(view => {
  const button = element('button', view.label, 'filter-button');
  button.type = 'button';
  button.dataset.view = view.id;
  button.addEventListener('click', () => {
    selectedView = view.id;
    ui['cookie-list'].scrollTop = 0;
    render();
  });
  ui.filters.append(button);
  return button;
});

function status(message, error = false) {
  ui.status.textContent = message;
  ui.status.dataset.error = String(error);
}

function element(tag, text, className) {
  const node = document.createElement(tag);
  // Cookie names/domains are website-controlled data, never HTML.
  node.textContent = text;
  if (className) node.className = className;
  return node;
}

function cookieRow(cookie) {
  const row = element('li', '', 'cookie');
  const heading = element('div', '', 'cookie-heading');
  const key = cookieStarKey(cookie, storeId);
  const starred = starredKeys.has(key);
  const star = element('button', starred ? '★' : '☆', 'star-button');
  star.type = 'button';
  star.dataset.starKey = key;
  star.setAttribute('aria-pressed', String(starred));
  star.setAttribute('aria-label', `${starred ? 'Unstar' : 'Star'} ${cookie.name || 'unnamed cookie'} on ${cookie.domain}${cookie.path}`);
  star.title = starred ? 'Remove saved star' : 'Save a star on this browser';
  star.disabled = !starsReady || pendingStars.has(key);
  star.addEventListener('click', () => toggleStar(key));
  heading.append(element('strong', cookie.name || '(unnamed cookie)', 'cookie-name'), star);
  row.append(heading);
  row.append(element('p', `${cookie.domain} · ${cookie.path}`, 'cookie-scope'));
  const badges = element('div', '', 'badges');
  badges.append(
    element('span', cookie.secure ? 'Secure' : 'Secure: off', `badge${cookie.secure ? '' : ' neutral'}`),
    element('span', cookie.httpOnly ? 'HttpOnly' : 'HttpOnly: off', `badge${cookie.httpOnly ? '' : ' neutral'}`),
    element('span', `SameSite: ${sameSiteLabel(cookie.sameSite)}`, 'badge neutral'),
  );
  const classification = classifyCookie(cookie);
  badges.prepend(element('span', classification.label, `badge category-${classification.category}`));
  row.append(badges);
  const details = element('details', '');
  details.append(element('summary', 'Why this label? · Scope & expiry'));
  details.append(element('p', classification.reason, 'classification-reason'));
  const attributes = element('dl', '');
  for (const [label, value] of [
    ['Scope', cookie.hostOnly ? 'This host only' : 'Domain and subdomains'],
    ['Expires', expirationLabel(cookie)],
  ]) {
    attributes.append(element('dt', label), element('dd', value));
  }
  details.append(attributes);
  row.append(details);
  return row;
}

function render() {
  const focusedKey = document.activeElement?.dataset.starKey;
  const scrollTop = ui['cookie-list'].scrollTop;
  const inView = cookies.filter(cookie => matchesCookieView(cookie, selectedView, starredKeys, storeId));
  const visible = filterCookies(inView, ui.search.value);
  ui['total-count'].textContent = cookies.length;
  ui['secure-count'].textContent = cookies.filter(cookie => cookie.secure).length;
  ui['http-only-count'].textContent = cookies.filter(cookie => cookie.httpOnly).length;
  ui['result-count'].textContent = `${visible.length} of ${cookies.length}`;
  ui['cookie-list'].replaceChildren(...visible.map(cookieRow));
  ui['cookie-list'].scrollTop = scrollTop;
  filterButtons.forEach((button, index) => {
    const view = COOKIE_VIEWS[index];
    const count = cookies.filter(cookie => matchesCookieView(cookie, view.id, starredKeys, storeId)).length;
    button.textContent = `${view.label} ${count}`;
    button.setAttribute('aria-pressed', String(selectedView === view.id));
  });
  ui['filter-note'].textContent = selectedView === 'important'
    ? 'Important = session/auth candidates, CSRF candidates, and your stars.'
    : selectedView === 'starred'
      ? 'Saved stars for cookies in this snapshot. Click ★ to remove a star.'
      : 'Labels are name-based hints. Expand a cookie to see the reason.';
  ui.empty.hidden = visible.length > 0;
  ui.empty.textContent = !cookies.length
    ? 'No unpartitioned cookies match this page URL. Try another page or refresh after using the site.'
    : ui.search.value.trim()
      ? 'No cookies match this view and search. Try another filter or clear the search.'
      : selectedView === 'starred'
        ? 'No starred cookies in this snapshot. Choose All and click ☆ beside a cookie.'
        : 'No cookies match this view. Choose All to see unclassified cookies too.';
  if (focusedKey) focusStarOrView(focusedKey);
}

function focusStarOrView(key) {
  const replacement = [...ui['cookie-list'].querySelectorAll('.star-button')]
    .find(button => button.dataset.starKey === key && !button.disabled);
  (replacement ?? filterButtons.find(button => button.dataset.view === selectedView)).focus({ preventScroll: true });
}

async function toggleStar(key) {
  if (!starsReady || pendingStars.has(key)) return;
  const restoreFocus = document.activeElement?.dataset.starKey === key;
  const wasStarred = starredKeys.has(key);
  pendingStars.add(key);
  render();
  try {
    if (wasStarred) await chrome.storage.local.remove(key);
    else await chrome.storage.local.set({ [key]: true });
    if (wasStarred) starredKeys.delete(key);
    else starredKeys.add(key);
    ui['star-status'].textContent = '';
  } catch {
    ui['star-status'].textContent = 'Could not save the star. Please try again.';
  } finally {
    pendingStars.delete(key);
    render();
    if (restoreFocus) focusStarOrView(key);
  }
}

async function loadStars() {
  starsReady = false;
  starredKeys = new Set();
  ui['star-status'].textContent = '';
  try {
    const keys = cookies.map(cookie => cookieStarKey(cookie, storeId));
    const saved = await chrome.storage.local.get(keys);
    starredKeys = new Set(keys.filter(key => saved[key] === true));
    starsReady = true;
  } catch {
    ui['star-status'].textContent = 'Saved stars are unavailable. Refresh cookies to retry. Other filters still work.';
  }
}

async function inspect() {
  if (!target) return;
  ui.inspect.disabled = true;
  cookies = [];
  ui.results.hidden = true;
  ui['cookie-list'].replaceChildren();
  status('Reading cookie metadata…');
  try {
    // Called before any await so Chrome receives the button's user gesture.
    const granted = await chrome.permissions.request({ origins: target.permissions });
    if (!granted) {
      status('Site access was not granted. Click Inspect cookies to try again.');
      return;
    }
    const currentTab = await chrome.tabs.get(target.tabId);
    if (pageContext(currentTab.url).url !== target.url) {
      throw new Error('The page changed. Close and reopen RawCookie to inspect it.');
    }
    const stores = await chrome.cookies.getAllCookieStores();
    const store = stores.find(item => item.tabIds.includes(target.tabId));
    if (!store) throw new Error('Could not access this tab’s cookies. Close and reopen RawCookie.');
    storeId = store.id;

    // Deliberately omit partitionKey: v0.1 inspects unpartitioned cookies only.
    cookies = (await chrome.cookies.getAll({ url: target.url, storeId: store.id }))
      .map(cookieMetadata)
      .sort((a, b) => a.name.localeCompare(b.name) || a.domain.localeCompare(b.domain) || a.path.localeCompare(b.path));
    await loadStars();
    const latestTab = await chrome.tabs.get(target.tabId);
    if (pageContext(latestTab.url).url !== target.url) {
      throw new Error('The page changed. Close and reopen RawCookie to inspect it.');
    }
    render();
    ui.results.hidden = false;
    document.body.classList.add('has-results');
    ui.inspect.textContent = 'Refresh cookies ↻';
    status(`Snapshot updated at ${new Date().toLocaleTimeString()}.`);
  } catch (error) {
    cookies = [];
    status(error instanceof Error ? error.message : 'Could not inspect this page. Please try again.', true);
  } finally {
    ui.inspect.disabled = false;
  }
}

async function liveStatus() {
  try {
    const state = await chrome.runtime.sendMessage({ type: 'live:status' });
    if (state.error) throw Error(state.error);
    ui['open-map'].hidden = !state.hasMap;
    const tracked = state.trackedTabs?.find(tab => tab.tabId === target?.tabId);
    ui['start-live'].disabled = !target || (state.active && !!tracked);
    if (state.active) {
      ui['live-status'].textContent = tracked
        ? tracked.waitingForSite
          ? `Waiting for this tab to return to ${state.site}. Your existing map will continue after login.`
          : 'This tab or login window is part of the running capture. Open the map to view or stop it.'
        : 'Another tab is being mapped. Starting here replaces that capture.';
    }
  } catch {
    ui['live-status'].textContent = 'Live mapping is unavailable. Reload RawCookie at chrome://extensions.';
  }
}
async function openMap() {
  await chrome.tabs.create({ url: chrome.runtime.getURL('map.html') });
}
ui['open-map'].addEventListener('click', () => openMap().catch(() => {
  ui['live-status'].textContent = 'Could not open the map. Please try again.';
}));
ui['start-live'].addEventListener('click', async () => {
  if (!target) return;
  ui['start-live'].disabled = true;
  try {
    const scope = siteScope(target.url);
    // Request inside the user gesture, before any other await.
    const granted = await chrome.permissions.request({ origins: scope.origins });
    if (!granted) throw Error('Site access was declined. Start again to retry.');
    const tab = await chrome.tabs.get(target.tabId);
    if (siteScope(tab.url).site !== scope.site) throw Error('The tab changed sites. Reopen RawCookie there.');
    const result = await chrome.runtime.sendMessage({ type: 'live:start', tabId: target.tabId });
    if (result.error) throw Error(result.error);
    await openMap();
  } catch (error) {
    ui['live-status'].textContent = error.message;
    ui['start-live'].disabled = false;
    return;
  }
  await liveStatus();
});

async function initialize() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.url || tab.id === undefined) {
      throw new Error('Open a website and launch RawCookie from the browser toolbar.');
    }
    target = { ...pageContext(tab.url), tabId: tab.id };
    ui['site-name'].textContent = target.hostname;
    ui.inspect.disabled = false;
    ui['start-live'].disabled = false;
    status('Click Inspect cookies to read this page’s cookie metadata. Chrome may ask for access to this host and its parent domain.');
  } catch (error) {
    ui['site-name'].textContent = 'Open a website';
    status(error instanceof Error ? error.message : 'This page cannot be inspected.', true);
  }
}

ui.inspect.addEventListener('click', inspect);
ui.search.addEventListener('input', render);
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !starsReady) return;
  let changed = false;
  for (const cookie of cookies) {
    const key = cookieStarKey(cookie, storeId);
    if (Object.hasOwn(changes, key)) {
      if (changes[key].newValue === true) starredKeys.add(key);
      else starredKeys.delete(key);
      changed = true;
    }
  }
  if (changed) render();
});
initialize().then(liveStatus);
