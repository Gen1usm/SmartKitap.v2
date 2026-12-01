'use strict';

// Optional, dependency-free Chromium check. Requires Node >= 22 (WebSocket)
// and Chrome/Edge. No real Apps Script or account is accessed.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { start } = require('./preview.cjs');

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const candidates = process.platform === 'win32'
  ? ['C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe']
  : ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'];
const executable = process.env.SMARTKITAP_BROWSER || candidates.find(candidate => fs.existsSync(candidate));

async function run() {
  if (!executable || typeof WebSocket !== 'function') throw new Error('Set SMARTKITAP_BROWSER to Chrome/Edge; Node 22+ is required.');
  const server = start(0);
  await once(server, 'listening');
  const previewUrl = `http://127.0.0.1:${server.address().port}/`;
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'smartkitap-browser-'));
  const browser = spawn(executable, [
    '--headless=new', '--disable-gpu', '--no-sandbox', '--no-first-run',
    '--disable-extensions', '--remote-debugging-address=127.0.0.1',
    '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'
  ], { stdio: 'ignore', windowsHide: true });
  let socket;
  try {
    const portFile = path.join(profile, 'DevToolsActivePort');
    for (let i = 0; i < 150 && !fs.existsSync(portFile); i++) await pause(100);
    if (!fs.existsSync(portFile)) throw new Error('Browser debugging endpoint did not start');
    const port = Number(fs.readFileSync(portFile, 'utf8').split(/\r?\n/)[0]);
    const response = await fetch(`http://127.0.0.1:${port}/json/new?${encodeURIComponent(previewUrl)}`, { method: 'PUT' });
    if (!response.ok) throw new Error('Cannot create browser target: ' + response.status);
    const target = await response.json();
    socket = new WebSocket(target.webSocketDebuggerUrl);
    await once(socket, 'open');
    let nextId = 0;
    const pending = new Map();
    socket.addEventListener('message', event => {
      const message = JSON.parse(event.data);
      if (!message.id || !pending.has(message.id)) return;
      const { resolve, reject } = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) reject(new Error(message.error.message)); else resolve(message.result);
    });
    const send = (method, params = {}) => new Promise((resolve, reject) => {
      const id = ++nextId;
      pending.set(id, { resolve, reject });
      socket.send(JSON.stringify({ id, method, params }));
    });
    const evaluate = async expression => {
      const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.text);
      return result.result.value;
    };
    await send('Runtime.enable');
    await send('Page.enable');
    for (let i = 0; i < 100; i++) {
      if (await evaluate(`location.href === ${JSON.stringify(previewUrl)} && document.readyState === 'complete'`)) break;
      await pause(100);
      if (i === 99) throw new Error('Preview did not finish loading');
    }
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    assert.equal(await evaluate('document.documentElement.lang'), 'kk');
    await evaluate("document.querySelector('[data-language=ru]').click()");
    assert.equal(await evaluate('document.documentElement.lang'), 'ru');
    assert.equal(await evaluate("document.querySelector('#welcome-title').textContent"), 'Каждый учебник на своём месте');
    assert.equal(await evaluate("document.querySelector('[data-language=ru]').getAttribute('aria-pressed')"), 'true');
    assert.equal(await evaluate("localStorage.getItem('smartkitap-language')"), 'ru');
    await evaluate("document.querySelector('[data-language=kk]').click()");
    for (const width of [320, 375, 768, 1440]) {
      await send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: width < 760 });
      const layout = await evaluate(`({inner: innerWidth, scroll: document.documentElement.scrollWidth, langRight: document.querySelector('.language-switcher').getBoundingClientRect().right})`);
      assert.ok(layout.scroll <= layout.inner, `horizontal overflow at ${width}px: ${JSON.stringify(layout)}`);
      assert.ok(layout.langRight <= layout.inner, `language switcher clipped at ${width}px`);
      if (process.env.SMARTKITAP_QA_DIR && (width === 375 || width === 1440)) {
        const screenshot = await send('Page.captureScreenshot', { format: 'png' });
        fs.mkdirSync(process.env.SMARTKITAP_QA_DIR, { recursive: true });
        fs.writeFileSync(path.join(process.env.SMARTKITAP_QA_DIR, `viewport-${width}.png`), Buffer.from(screenshot.data, 'base64'));
      }
      console.log(`PASS viewport ${width}px: no horizontal overflow`);
    }
    await send('Emulation.setDeviceMetricsOverride', { width: 375, height: 900, deviceScaleFactor: 1, mobile: true });
    await evaluate("document.querySelector('.mobile-menu summary').click()");
    assert.equal(await evaluate("document.querySelector('.mobile-menu').open"), true);
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    assert.equal(await evaluate("document.querySelector('.mobile-menu').open"), false);
    assert.equal(await evaluate("document.activeElement === document.querySelector('.mobile-menu summary')"), true);
    await evaluate("document.querySelector('.mobile-menu summary').click()");
    await evaluate("document.querySelector('.mobile-menu nav a[href=\"#how-it-works\"]').click()");
    assert.equal(await evaluate("document.querySelector('.mobile-menu').open"), false);
    assert.ok(await evaluate('window.scrollY > 0'), 'section navigation did not scroll');
    console.log('PASS language switch, mobile menu, Escape and section navigation');
  } finally {
    if (socket) socket.close();
    browser.kill();
    server.close();
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
