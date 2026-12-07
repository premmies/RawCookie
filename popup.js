import { pageContext, cookieMetadata, sameSiteLabel, expirationLabel, filterCookies } from './cookie-utils.js';

const ui = Object.fromEntries([
  'site-name', 'inspect', 'status', 'results', 'total-count', 'secure-count',
  'http-only-count', 'result-count', 'search', 'cookie-list', 'empty',
].map(id => [id, document.getElementById(id)]));

let target = null;
let cookies = [];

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
  row.append(element('strong', cookie.name || '(unnamed cookie)', 'cookie-name'));
  row.append(element('p', `${cookie.domain} · ${cookie.path}`, 'cookie-scope'));
  const badges = element('div', '', 'badges');
  badges.append(
    element('span', cookie.secure ? 'Secure' : 'Secure: off', `badge${cookie.secure ? '' : ' neutral'}`),
    element('span', cookie.httpOnly ? 'HttpOnly' : 'HttpOnly: off', `badge${cookie.httpOnly ? '' : ' neutral'}`),
    element('span', `SameSite: ${sameSiteLabel(cookie.sameSite)}`, 'badge neutral'),
  );
  row.append(badges);
  const details = element('details', '');
  details.append(element('summary', 'Scope & expiry'));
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
  const visible = filterCookies(cookies, ui.search.value);
  ui['total-count'].textContent = cookies.length;
  ui['secure-count'].textContent = cookies.filter(cookie => cookie.secure).length;
  ui['http-only-count'].textContent = cookies.filter(cookie => cookie.httpOnly).length;
  ui['result-count'].textContent = `${visible.length} of ${cookies.length}`;
  ui['cookie-list'].replaceChildren(...visible.map(cookieRow));
  ui.empty.hidden = visible.length > 0;
  ui.empty.textContent = cookies.length
    ? 'No cookies match your search.'
    : 'No unpartitioned cookies match this page URL. Try another page or refresh after using the site.';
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

    // Deliberately omit partitionKey: v0.1 inspects unpartitioned cookies only.
    cookies = (await chrome.cookies.getAll({ url: target.url, storeId: store.id }))
      .map(cookieMetadata)
      .sort((a, b) => a.name.localeCompare(b.name) || a.domain.localeCompare(b.domain) || a.path.localeCompare(b.path));
    const latestTab = await chrome.tabs.get(target.tabId);
    if (pageContext(latestTab.url).url !== target.url) {
      throw new Error('The page changed. Close and reopen RawCookie to inspect it.');
    }
    render();
    ui.results.hidden = false;
    ui.inspect.textContent = 'Refresh cookies ↻';
    status(`Snapshot updated at ${new Date().toLocaleTimeString()}.`);
  } catch (error) {
    cookies = [];
    status(error instanceof Error ? error.message : 'Could not inspect this page. Please try again.', true);
  } finally {
    ui.inspect.disabled = false;
  }
}

async function initialize() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.url || tab.id === undefined) {
      throw new Error('Open a website and launch RawCookie from the browser toolbar.');
    }
    target = { ...pageContext(tab.url), tabId: tab.id };
    ui['site-name'].textContent = target.hostname;
    ui.inspect.disabled = false;
    status('Click Inspect cookies to read this page’s cookie metadata. Chrome may ask for access to this host and its parent domain.');
  } catch (error) {
    ui['site-name'].textContent = 'Open a website';
    status(error instanceof Error ? error.message : 'This page cannot be inspected.', true);
  }
}

ui.inspect.addEventListener('click', inspect);
ui.search.addEventListener('input', render);
initialize();
