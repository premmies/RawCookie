import { LIVE_KEY, MAX_REQUESTS, correlateAction } from './live-core.js';
import { buildMap, GRAPH_LIMIT } from './map-model.js';
import { cookieVersionKey, cookieVersionLabel, MAX_VALUE_VERSIONS } from './cookie-versions.js';
import { createReviewUI } from './review-ui.js';
import { analyzeCapture } from './review-signals.js';

const ui = Object.fromEntries(['state', 'return', 'stop', 'clear', 'site', 'status', 'error', 'request-count', 'domain-count', 'cookie-count',
  'domain', 'reset-selection', 'graph', 'connections', 'actions', 'endpoints', 'cookies', 'empty', 'limit', 'detail-title', 'detail-summary', 'detail-content',
  'show-findings', 'show-map', 'review-panel', 'map-workspace', 'evidence-filter', 'clear-evidence']
  .map(id => [id, document.getElementById(id)]));
let capture = null;
let model = buildMap(null);
let selected = '';
let drawnFrame;
const buttons = new Map();
let evidence = null;
const expandedGroups = new Set();
let mapFindings = [];
const renderReview = createReviewUI(finding => {
  evidence = finding;
  for (const node of buildMap(capture).columns[1]) if (node.data?.requestGroup) expandedGroups.add(node.id);
  ui.domain.value = '';
  selected = '';
  showView('map');
  render();
});
function showView(view) {
  document.querySelector('.metrics').hidden = view !== 'map';
  ui['review-panel'].hidden = view !== 'findings';
  ui['map-workspace'].hidden = view !== 'map';
  ui['show-findings'].setAttribute('aria-pressed', String(view === 'findings'));
  ui['show-map'].setAttribute('aria-pressed', String(view === 'map'));
  scheduleDraw();
}

function element(tag, text, className) {
  const node = document.createElement(tag);
  node.textContent = text;
  if (className) node.className = className;
  return node;
}
function showError(message) { ui.error.textContent = message; ui.error.hidden = !message; }
async function control(type) {
  try {
    const reply = await chrome.runtime.sendMessage({ type });
    if (reply.error) throw Error(reply.error);
    showError('');
  } catch (error) { showError(error.message); }
}
function render() {
  renderReview(capture);
  const active = !!capture?.active;
  const waiting = active && !!capture.waitingForSite;
  const focusedId = document.activeElement?.dataset.node;
  const host = ui.domain.value;
  const requests = capture?.requests ?? [];
  const hosts = [...new Set(requests.map(request => request.endpoint.host))].sort();
  ui.domain.replaceChildren(element('option', 'All domains'));
  ui.domain.firstChild.value = '';
  for (const hostname of hosts) { const option = element('option', hostname); option.value = hostname; ui.domain.append(option); }
  ui.domain.value = hosts.includes(host) ? host : '';
  ui.state.textContent = waiting ? 'Waiting for site' : active ? 'Capturing live' : capture ? 'Capture stopped' : 'No capture';
  ui.state.dataset.active = String(active && !waiting);
  ui.state.dataset.waiting = String(waiting);
  ui.site.textContent = capture?.site ?? 'Follow your next action.';
  const tabCount = capture?.trackedTabs?.length ?? 1;
  const waitingCount = capture?.trackedTabs?.filter(tab => tab.waitingForSite).length ?? 0;
  ui.status.textContent = waiting ? `Waiting for a tracked tab or login window to return to ${capture.site}. Your map and cookie history are preserved.`
    : active ? `Following ${tabCount} tab${tabCount === 1 ? '' : 's'} or window${tabCount === 1 ? '' : 's'}. Login popups opened from a tracked tab join this map.${waitingCount ? ` ${waitingCount} away from this site; observation resumes on return.` : ''}`
    : capture?.stoppedReason || 'Open RawCookie on a website and choose Start live map.';
  ui.return.disabled = !capture;
  ui.stop.disabled = !active;
  ui.clear.disabled = !capture;
  ui['request-count'].textContent = requests.length;
  ui['domain-count'].textContent = hosts.length;
  ui['cookie-count'].textContent = new Set(requests.flatMap(request => request.cookies
    .filter(cookie => cookie.valueState !== 'deletion').map(cookieVersionKey))).size;
  if (capture?.valueTracker?.total >= MAX_VALUE_VERSIONS) showError('Value tracking reached its limit. Start a new map to compare new cookie values. Existing versions remain available.');
  if (capture?.error) showError(capture.error);
  ui['evidence-filter'].hidden = !evidence;
  const graphCapture = evidence && capture ? { ...capture, requests: requests
    .filter(request => evidence.requestIds.includes(request.id))
    .map(request => ({ ...request, cookies: request.cookies.filter(cookie => evidence.cookieIds.includes(cookie.id)) })) } : capture;
  model = buildMap(graphCapture, ui.domain.value, expandedGroups);
  mapFindings = analyzeCapture(capture, document.getElementById('review-cookie').value).findings.filter(finding => finding.certainty === 'review');
  if (!model.columns.flat().some(node => node.id === selected)) selected = '';
  buttons.clear();
  ['actions', 'endpoints', 'cookies'].forEach((column, index) => {
    ui[column].replaceChildren(...model.columns[index].map(node => {
      const button = element('button', '', 'node');
      button.type = 'button';
      button.dataset.node = node.id;
      if (node.data?.requestGroup) {
        button.classList.add('request-toggle');
        button.setAttribute('aria-expanded', String(node.data.expanded));
        button.setAttribute('aria-controls', `rows-${node.id}`);
      }
      if (node.data?.parentGroup) button.classList.add('compact-request');
      button.append(element('strong', node.title), element('small', node.subtitle),
        element('small', `${node.requests.length} request${node.requests.length === 1 ? '' : 's'}`, 'count'));
      if (node.data?.requestGroup) {
        button.querySelector('strong').textContent = `${node.data.expanded ? '▾' : '▸'} ${node.title} · ${node.requests.length}`;
        button.querySelector('.count').textContent = node.data.expanded ? 'Click a request to inspect its connections' : 'Expand to inspect requests';
      }
      const findings = findingsFor(node);
      if (index === 1 && findings.length) {
        button.classList.add('has-findings');
        const categories = [...new Set(findings.map(finding => finding.category === 'csrf' ? 'CSRF' : 'Session'))];
        button.append(element('span', `${categories.join(' · ')} · ${findings.length} to review`, 'request-findings'));
      }
      button.addEventListener('click', () => {
        if (node.data?.requestGroup) {
          if (expandedGroups.has(node.id)) expandedGroups.delete(node.id); else expandedGroups.add(node.id);
          selected = '';
          render();
          return;
        }
        selected = selected === node.id ? '' : node.id; selection();
      });
      buttons.set(node.id, button);
      return button;
    }));
  });
  for (const groupNode of model.columns[1].filter(node => node.data?.requestGroup)) {
    const groupButton = buttons.get(groupNode.id);
    const group = element('section', '', 'background-group');
    groupButton.replaceWith(group);
    const rows = element('div', '', 'background-rows');
    rows.id = `rows-${groupNode.id}`;
    rows.hidden = !groupNode.data.expanded;
    group.append(groupButton, rows);
    for (const node of model.columns[1].filter(node => node.data?.parentGroup === groupNode.id)) rows.append(buttons.get(node.id));
  }
  ui.empty.hidden = model.requests.length > 0;
  ui.graph.hidden = !model.requests.length;
  ui.limit.textContent = `Showing ${model.requests.length} of ${model.total} matching requests (latest ${GRAPH_LIMIT} in graph). Capture keeps ${MAX_REQUESTS}; ${capture?.dropped ?? 0} older requests removed.`;
  selection();
  if (focusedId) (buttons.get(focusedId) ?? ui['reset-selection']).focus({ preventScroll: true });
}
function findingsFor(node) {
  const ids = new Set(node.requests.map(request => request.id));
  return mapFindings.filter(finding => finding.requestIds.some(id => ids.has(id)));
}
function relatedIds() {
  const ids = new Set([selected]);
  if (!selected) return ids;
  // Highlight complete action → endpoint → cookie paths containing selection.
  const chosen = model.columns.flat().find(node => node.id === selected);
  const requestIds = new Set(chosen?.requests.map(request => request.id));
  for (const group of model.columns[1].filter(node => node.data?.requestGroup)) {
    if (group.requests.some(request => requestIds.has(request.id))) ids.add(group.id);
  }
  for (const edge of model.edges) {
    if ([...edge.requests].some(id => requestIds.has(id))) { ids.add(edge.from); ids.add(edge.to); }
  }
  return ids;
}
function selection() {
  const related = relatedIds();
  for (const [id, button] of buttons) {
    button.setAttribute('aria-pressed', String(id === selected));
    button.classList.toggle('dimmed', !!selected && !related.has(id));
  }
  ui['reset-selection'].hidden = !selected;
  details();
  scheduleDraw();
}
function details() {
  const node = model.columns.flat().find(item => item.id === selected);
  ui['detail-content'].replaceChildren();
  ui['detail-title'].textContent = node?.title ?? 'Small signals. Clear connections.';
  ui['detail-summary'].textContent = node ? `${node.subtitle} · ${node.requests.length} mapped request${node.requests.length === 1 ? '' : 's'} in this graph.`
    : 'Select an action, request, or cookie to highlight its connections and inspect the observations.';
  if (!node) return;
  for (const finding of findingsFor(node)) {
    ui['detail-content'].append(element('p', `${finding.category === 'csrf' ? 'CSRF' : 'Session'} · Needs review: ${finding.title}`, 'linked-finding'));
  }
  if (node.column === 2) {
    const cookie = node.data;
    ui['detail-content'].append(element('p', cookie.valueState === 'deletion'
      ? 'The response requested deletion of this cookie. This is not a new value version or proof that Chrome removed it.'
      : cookie.valueVersion
        ? `${cookieVersionLabel(cookie)} · First observed ${new Date(cookie.valueFirstSeen).toLocaleString()}. Different versions have different observed values. This can happen during login or token refresh; it does not confirm a different account or login session.`
        : 'The value version could not be resolved because its scope or comparison data was unavailable.'));
    ui['detail-content'].append(element('p', cookie.scopeKnown
      ? `Scope: ${cookie.domain}${cookie.path}. Sent-header scope is matched by name, host, and path${cookie.ambiguous ? '; multiple cookies share this name' : ''}.`
      : 'Scope unresolved: a header name was observed, but no matching cookie metadata was available.'));
  }
  const list = element('ul', '', 'observations');
  for (const request of node.requests.toReversed().slice(0, 20)) {
    const item = element('li', '');
    item.append(element('strong', `${request.method} ${request.endpoint.host}${request.endpoint.path}`));
    item.append(element('small', `${new Date(request.time).toLocaleTimeString()} · Status ${request.status ?? 'pending'}`));
    item.append(element('small', correlateAction(request, capture.actions).reason));
    const observations = [...new Set(request.cookies.map(cookie => `${cookie.name} (${cookieVersionLabel(cookie)}): ${cookie.direction === 'sent' ? 'sent' : 'Set-Cookie received'}`))];
    item.append(element('small', observations.join(' · ')));
    list.append(item);
  }
  ui['detail-content'].append(list);
}
function scheduleDraw() {
  cancelAnimationFrame(drawnFrame);
  drawnFrame = requestAnimationFrame(draw);
}
function draw() {
  ui.connections.replaceChildren();
  if (ui.graph.hidden) return;
  const graph = ui.graph.getBoundingClientRect();
  ui.connections.setAttribute('viewBox', `0 0 ${graph.width} ${graph.height}`);
  const chosen = model.columns.flat().find(node => node.id === selected);
  const requestIds = new Set(chosen?.requests.map(request => request.id));
  for (const edge of model.edges) {
    const a = buttons.get(edge.from).getBoundingClientRect();
    const b = buttons.get(edge.to).getBoundingClientRect();
    const x1 = a.right - graph.left, y1 = a.top + a.height / 2 - graph.top;
    const x2 = b.left - graph.left, y2 = b.top + b.height / 2 - graph.top;
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', `M ${x1} ${y1} C ${x1 + 28} ${y1}, ${x2 - 28} ${y2}, ${x2} ${y2}`);
    path.setAttribute('class', `${edge.kind}${selected && ![...edge.requests].some(id => requestIds.has(id)) ? ' dimmed' : ''}`);
    ui.connections.append(path);
  }
}
ui.domain.addEventListener('change', render);
ui['show-findings'].addEventListener('click', () => showView('findings'));
ui['show-map'].addEventListener('click', () => { evidence = null; showView('map'); render(); });
ui['clear-evidence'].addEventListener('click', () => { evidence = null; render(); });
ui['reset-selection'].addEventListener('click', () => { selected = ''; selection(); });
ui.stop.addEventListener('click', () => control('live:stop'));
ui.clear.addEventListener('click', () => control('live:clear'));
ui.return.addEventListener('click', async () => {
  try {
    const tab = await chrome.tabs.update(capture.tabId, { active: true });
    await chrome.windows.update(tab.windowId, { focused: true });
  } catch { showError('The tracked tab is no longer available. Start a new map from a website.'); }
});
new ResizeObserver(scheduleDraw).observe(ui.graph);
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'session' && changes[LIVE_KEY]) {
    const next = changes[LIVE_KEY].newValue ?? null;
    if (next?.runId !== capture?.runId || !next?.requests.length) { evidence = null; expandedGroups.clear(); }
    capture = next;
    render();
  }
});
chrome.storage.session.get(LIVE_KEY).then(saved => {
  capture = saved[LIVE_KEY] ?? null;
  render();
}).catch(() => showError('Could not load the map. Reload RawCookie and try again.'));
