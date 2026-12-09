import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { resolve, relative, isAbsolute } from 'node:path';
import { StringDecoder } from 'node:string_decoder';

// Uses a disposable profile; never connects to the user's running browser.
export async function launchChrome(extraArgs = []) {
  const artifacts = resolve('.artifacts');
  await mkdir(artifacts, { recursive: true });
  const profile = await mkdtemp(resolve(artifacts, 'chrome-profile-'));
  const executable = process.env.RAWCOOKIE_CHROME ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
  const browser = spawn(executable, [
    '--headless=new', '--disable-gpu', '--no-sandbox', '--remote-debugging-pipe',
    '--enable-unsafe-extension-debugging', `--user-data-dir=${profile}`,
    '--no-first-run', '--no-default-browser-check', '--disable-background-networking',
    '--disable-component-update', '--disable-sync', ...extraArgs, 'about:blank',
  ], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'] });
  let nextId = 1;
  let buffer = '';
  const decoder = new StringDecoder('utf8');
  const pending = new Map();
  const listeners = new Set();
  browser.stderr.on('data', () => {});
  browser.on('error', error => {
    for (const entry of pending.values()) { clearTimeout(entry.timeout); entry.reject(error); }
    pending.clear();
  });
  browser.stdio[4].on('data', chunk => {
    buffer += decoder.write(chunk);
    while (buffer.includes('\0')) {
      const end = buffer.indexOf('\0');
      const message = JSON.parse(buffer.slice(0, end));
      buffer = buffer.slice(end + 1);
      const entry = pending.get(message.id);
      if (entry) {
        clearTimeout(entry.timeout);
        pending.delete(message.id);
        message.error ? entry.reject(Error(message.error.message)) : entry.resolve(message.result);
      } else {
        for (const listener of listeners) listener(message);
      }
    }
  });
  function command(method, params = {}, sessionId) {
    return new Promise((resolve, reject) => {
      const id = nextId++;
      const timeout = setTimeout(() => { pending.delete(id); reject(Error(`Timed out: ${method}`)); }, 10000);
      pending.set(id, { resolve, reject, timeout });
      browser.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + '\0');
    });
  }
  async function evaluate(sessionId, expression, options = {}) {
    const result = await command('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, ...options }, sessionId);
    if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    return result.result.value;
  }
  async function waitFor(sessionId, expression) {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (await evaluate(sessionId, expression)) return;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    throw Error(`Condition not reached: ${expression}`);
  }
  async function close() {
    const exited = new Promise(resolve => browser.once('exit', resolve));
    try { await command('Browser.close'); } catch { browser.kill(); }
    await exited;
    const subpath = relative(artifacts, profile);
    if (!subpath || subpath.startsWith('..') || isAbsolute(subpath)) throw Error('Unsafe profile cleanup path');
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
  return { command, evaluate, waitFor, close, onEvent: callback => listeners.add(callback) };
}
