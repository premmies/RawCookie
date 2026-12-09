(() => {
  if (globalThis.__rawCookieActions) { globalThis.__rawCookieActions.refresh(); return; }
  let active = false;
  const refresh = () => chrome.runtime.sendMessage({ type: 'live:hello' })
    .then(reply => { active = reply?.active === true; }).catch(() => { active = false; });
  const send = (kind, label, event) => {
    if (!active || !event.isTrusted) return;
    chrome.runtime.sendMessage({ type: 'live:action', kind, label: label.slice(0, 80), time: Date.now() })
      .catch(() => { active = false; });
  };
  document.addEventListener('click', event => {
    const control = event.composedPath().find(node => node instanceof Element
      && node.matches('button,a[href],input[type="submit"],input[type="button"],[role="button"]'));
    if (!control || control.closest('[contenteditable="true"]')) return;
    // Never read input values, field names, URLs, or form contents.
    const label = control.tagName === 'INPUT' ? 'submit control'
      : (control.getAttribute('aria-label') || control.textContent || control.tagName).replace(/\s+/g, ' ').trim().slice(0, 64);
    send('click', `Click ${label || control.tagName.toLowerCase()}`, event);
  }, true);
  document.addEventListener('submit', event => send('submit', 'Submit form', event), true);
  chrome.runtime.onMessage.addListener(message => {
    if (message?.type === 'live:control') active = message.active === true;
  });
  // Returning through browser history can restore this existing document.
  window.addEventListener('pageshow', refresh);
  globalThis.__rawCookieActions = { refresh };
  refresh();
})();
