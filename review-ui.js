import { analyzeCapture } from './review-signals.js';

export function createReviewUI(openEvidence) {
  const ui = Object.fromEntries(['review-cookie', 'mark-login', 'mark-logout', 'checkpoint-status', 'review-filters',
    'show-uncertain', 'findings-list', 'review-empty', 'review-coverage', 'finding-count'].map(id => [id, document.getElementById(id)]));
  let capture = null;
  let category = 'all';
  let busy = false;
  const element = (tag, text, className) => {
    const node = document.createElement(tag);
    node.textContent = text;
    if (className) node.className = className;
    return node;
  };
  function render() {
    const expanded = new Set([...ui['findings-list'].querySelectorAll('li[data-finding]')]
      .filter(item => item.querySelector('details')?.open).map(item => item.dataset.finding));
    const previous = ui['review-cookie'].value;
    const candidates = new Map();
    for (const cookie of [...(capture?.requests ?? []).flatMap(request => request.cookies),
      ...(capture?.checkpoints ?? []).flatMap(checkpoint => checkpoint.cookies)]) {
      if (cookie.category === 'auth' || cookie.starred) candidates.set(cookie.id, cookie);
    }
    const auto = element('option', 'Auto: session / auth candidates');
    auto.value = '';
    ui['review-cookie'].replaceChildren(auto);
    for (const cookie of [...candidates.values()].sort((a, b) => a.name.localeCompare(b.name))) {
      const option = element('option', `${cookie.name} · ${cookie.domain}${cookie.path ?? ''}`);
      option.value = cookie.id;
      ui['review-cookie'].append(option);
    }
    ui['review-cookie'].value = candidates.has(previous) ? previous : '';
    ui['mark-login'].disabled = ui['mark-logout'].disabled = busy || !capture?.active || capture.waitingForSite;
    const markers = (capture?.checkpoints ?? []).filter(checkpoint => checkpoint.kind !== 'baseline');
    const latest = markers.at(-1);
    if (!busy && ui['checkpoint-status'].dataset.error !== 'true') ui['checkpoint-status'].textContent = latest
      ? `You marked ${latest.kind === 'login' ? 'logged in' : 'logged out'} at ${new Date(latest.time).toLocaleTimeString()}. ${markers.length} checkpoint${markers.length === 1 ? '' : 's'} retained.`
      : 'After completing login or logout, mark it here for a direct cookie comparison.';
    const analysis = analyzeCapture(capture, ui['review-cookie'].value);
    const review = analysis.findings.filter(finding => finding.certainty === 'review');
    ui['finding-count'].textContent = review.length;
    const available = analysis.findings.filter(finding => ui['show-uncertain'].checked || finding.certainty === 'review');
    for (const button of ui['review-filters'].querySelectorAll('button')) {
      const id = button.dataset.category;
      const count = available.filter(finding => id === 'all' || finding.category === id).length;
      button.textContent = `${({ all: 'All', session: 'Session', csrf: 'CSRF' })[id]} ${count}`;
      button.setAttribute('aria-pressed', String(category === id));
    }
    const visible = available.filter(finding => category === 'all' || finding.category === category);
    ui['findings-list'].replaceChildren(...visible.map(finding => {
      const item = element('li', '', 'finding-card');
      item.dataset.finding = finding.id;
      const heading = element('div', '', 'finding-heading');
      heading.append(element('span', finding.category === 'session' ? 'SESSION' : 'CSRF', 'finding-category'),
        element('span', finding.certainty === 'review' ? 'Needs review' : 'Coverage unknown', 'finding-certainty'));
      item.append(heading, element('h2', finding.title), element('p', finding.summary, 'finding-summary'));
      if (finding.occurrences > 1) item.append(element('p', `${finding.occurrences} matching observations grouped`, 'finding-count'));
      const details = element('details', '');
      details.open = expanded.has(finding.id);
      details.append(element('summary', 'Evidence and next check'));
      const evidence = element('ul', '');
      evidence.append(...finding.evidence.map(line => element('li', line)));
      details.append(evidence, element('p', finding.limitation, 'finding-limit'), element('p', finding.nextStep));
      item.append(details);
      if (finding.requestIds.length) {
        const button = element('button', 'View relevant map →', 'evidence-button');
        button.type = 'button';
        button.addEventListener('click', () => openEvidence(finding));
        item.append(button);
      }
      return item;
    }));
    ui['review-empty'].hidden = visible.length > 0;
    ui['review-empty'].textContent = !capture ? 'Start a live map from RawCookie on the site you want to inspect.'
      : !capture.requests.length && markers.length === 0 ? 'Use the tracked site, then mark login/logout or perform an action that changes data. Review items will appear here.'
      : 'No matching review items in the retained capture. This does not establish that the site is secure. Try another filter or show uncertain checks.';
    ui['review-coverage'].textContent = `${capture?.observedRequests ?? 0} supported requests observed · ${analysis.coverage.writeRequests} completed requests with a state-changing method and session candidate · ${analysis.coverage.tokenSignals} with token signals · ${analysis.coverage.uncertainBodies} with uninspected bodies.`;
  }
  for (const button of ui['review-filters'].querySelectorAll('button')) button.addEventListener('click', () => { category = button.dataset.category; render(); });
  ui['review-cookie'].addEventListener('change', render);
  ui['show-uncertain'].addEventListener('change', render);
  for (const kind of ['login', 'logout']) ui[`mark-${kind}`].addEventListener('click', async () => {
    busy = true;
    ui['checkpoint-status'].dataset.error = 'false';
    render();
    try {
      const response = await chrome.runtime.sendMessage({ type: 'live:checkpoint', kind });
      if (response.error) throw Error(response.error);
    } catch (error) {
      ui['checkpoint-status'].dataset.error = 'true';
      ui['checkpoint-status'].textContent = error.message;
    } finally { busy = false; render(); }
  });
  return nextCapture => { capture = nextCapture; render(); };
}
