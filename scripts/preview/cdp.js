// A tiny Chrome DevTools Protocol client for the headless previews (make-preview.js, look-test.js): starts Edge or
// Chrome headless with no window, opens tabs, evaluates script, takes screenshots, and closes the browser properly.
// Needs Node 22+ (built-in WebSocket).
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const BROWSERS = [
  process.env.TEDDY_BROWSER,
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
];

/** The first installed browser, or undefined. */
function findBrowser() {
  return BROWSERS.find((b) => b && fs.existsSync(b));
}

/**
 * Starts the browser headless with a throwaway profile of its own in the temp folder (removed again by close), so two
 * previews running at once never share, or clean up, each other's browser.
 * @param {string} browser
 */
async function launch(browser) {
  // Folders earlier runs couldn't remove yet (Windows holds them a while after the browser has gone).
  for (const name of fs.readdirSync(os.tmpdir())) {
    if (!/^teddy-preview-\d+-\d{13}$/.test(name)) continue;
    const old = path.join(os.tmpdir(), name);
    try {
      if (Date.now() - fs.statSync(old).mtimeMs > 10 * 60 * 1000) fs.rmSync(old, { recursive: true, force: true });
    } catch {
      // still held; a later run tries again
    }
  }
  // pid and a 13-digit time: no other run's folder name starts with this one.
  const profile = path.join(os.tmpdir(), `teddy-preview-${process.pid}-${Date.now()}`);
  const proc = spawn(
    browser,
    ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-first-run', '--no-default-browser-check', '--mute-audio', '--disable-breakpad', '--disable-crash-reporter', `--user-data-dir=${profile}`, '--remote-debugging-port=0', 'about:blank'],
    { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] },
  );
  const exited = new Promise((resolve) => proc.once('exit', resolve));
  const wsUrl = await new Promise((resolve, reject) => {
    let buf = '';
    const timer = setTimeout(() => reject(new Error('The browser did not start its DevTools endpoint.')), 30000);
    proc.stderr.on('data', (d) => {
      buf += d;
      const m = /DevTools listening on (ws:\/\/\S+)/.exec(buf);
      if (m) {
        clearTimeout(timer);
        resolve(m[1]);
      }
    });
    proc.on('exit', () => reject(new Error('The browser exited early.')));
  });
  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = () => reject(new Error('Could not connect to the browser.'));
  });
  let nextId = 0;
  const pending = new Map();
  const listeners = new Set();
  ws.onmessage = (event) => {
    const msg = JSON.parse(event.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message));
      else resolve(msg.result);
    } else {
      for (const l of listeners) l(msg);
    }
  };
  const send = (method, params = {}, sessionId) =>
    new Promise((resolve, reject) => {
      const id = ++nextId;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params, sessionId }));
    });
  // Asks the browser to quit, then makes sure, and waits (on a busy machine it takes a while) so its profile can go.
  // On Windows the started process is only a launcher, so the browser's own processes are ended by their ids.
  const close = async () => {
    const info = await Promise.race([send('SystemInfo.getProcessInfo').catch(() => null), sleep(3000)]);
    await Promise.race([send('Browser.close').catch(() => undefined), sleep(3000)]);
    try {
      ws.close();
    } catch {
      // already closed
    }
    proc.kill();
    for (const p of (info && info.processInfo) || []) {
      try {
        process.kill(p.id);
      } catch {
        // already gone
      }
    }
    await Promise.race([exited, sleep(15000)]);
    // Edge leaves its crash reporter behind even when asked not to start it: end anything still using this profile.
    if (process.platform === 'win32') {
      const like = profile.replace(/'/g, "''");
      spawnSync(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', `Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*${like}*' -and $_.ProcessId -ne $PID } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`],
        { windowsHide: true, timeout: 30000, stdio: 'ignore' },
      );
    }
    try {
      fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    } catch (err) {
      console.log(`note: the browser's profile folder ${profile} couldn't be removed yet (${err.code}).`);
    }
  };
  return { send, listeners, close, profile };
}

async function openTab(cdp, url, { width, height }, problems) {
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  const s = (method, params) => cdp.send(method, params, sessionId);
  const onEvent = (msg) => {
    if (msg.sessionId !== sessionId) return;
    if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
      problems.push(`console error: ${msg.params.args.map((a) => a.value ?? a.description).join(' ')}`);
    } else if (msg.method === 'Runtime.exceptionThrown') {
      const d = msg.params.exceptionDetails;
      problems.push(`script error: ${(d.exception && d.exception.description) || d.text}`);
    } else if (msg.method === 'Log.entryAdded' && msg.params.entry.level === 'error') {
      problems.push(`browser error: ${msg.params.entry.text}`);
    }
  };
  cdp.listeners.add(onEvent);
  await s('Runtime.enable');
  await s('Log.enable');
  await s('Page.enable');
  await s('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  await s('Page.navigate', { url });
  const evaluate = async (expression) => {
    // A page that stops answering (a busy machine, a hung renderer) fails this check clearly instead of waiting forever.
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`The page didn't answer within 90 s: ${expression.slice(0, 80)}`)), 90000);
    });
    let res;
    try {
      res = await Promise.race([s('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }), timeout]);
    } finally {
      clearTimeout(timer);
    }
    if (res.exceptionDetails) throw new Error(`In-page check failed: ${(res.exceptionDetails.exception && res.exceptionDetails.exception.description) || res.exceptionDetails.text}`);
    return res.result.value;
  };
  const waitFor = async (expression, ms = 15000) => {
    const start = Date.now();
    while (Date.now() - start < ms) {
      if (await evaluate(`!!(${expression})`).catch(() => false)) return;
      await sleep(100);
    }
    throw new Error(`Timed out waiting for ${expression}`);
  };
  const screenshot = async (file) => {
    const { data } = await s('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(file, Buffer.from(data, 'base64'));
    return file;
  };
  const close = async () => {
    cdp.listeners.delete(onEvent);
    await cdp.send('Target.closeTarget', { targetId }).catch(() => undefined);
  };
  return { evaluate, waitFor, screenshot, close };
}

module.exports = { sleep, findBrowser, launch, openTab };
