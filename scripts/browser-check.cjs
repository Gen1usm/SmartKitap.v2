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
    assert.equal(await evaluate("document.querySelector('[data-demo=title]').textContent"), 'Вход');
    // The preview has no Apps Script backend. Exercise the UI against a small
    // fake bridge; the separate server tests use the actual bcrypt and handlers.
    await evaluate(`window.demoCalls = [];
      window.google = {script:{run:{
        withSuccessHandler(fn) { this.ok = fn; return this; },
        withFailureHandler(fn) { this.fail = fn; return this; },
        accountLogin(login, password) { window.demoCalls.push(['login', login]); const ok=this.ok, fail=this.fail; window.demoRole=login; queueMicrotask(() => password === 'fictional' ? ok({token:'mock-token',role:login==='pending'?'student':login,status:login==='pending'?'pending':'active'}) : fail()); },
        accountAction(token, action, data) { window.demoCalls.push(['action', action]); const ok=this.ok; const result={schools:[{id:'school',name:'Test school',is_active:true}],librarians:[],classrooms:[{id:'class',grade:7,letter:'A'}],students:[{id:'student',first_name:'Test',last_name:'Pupil',classroom_id:'class',status:'pending'}]}; if(action==='dashboard') result.dashboard=window.demoRole==='administrator'?{schools:result.schools,librarians:result.librarians}:{classrooms:result.classrooms,students:result.students}; if(action==='approveStudent' && window.holdApproval) { window.releaseApproval=()=>ok({}); return; } queueMicrotask(() => ok(result[action] || {})); },
        registrationOptions(school) { const ok=this.ok; queueMicrotask(() => ok({schools:[{id:'school',name:'Test school'}],classrooms:school?[{id:'class',grade:7,letter:'A'}]:[]})); },
        registerStudent(data) { window.demoCalls.push(['register',data.login]); const ok=this.ok; queueMicrotask(() => ok({status:'pending'})); },
        accountLogout(token) { window.demoCalls.push(['logout', token]); const ok=this.ok; queueMicrotask(ok); }
      }}}`);
    for (const [role, label] of [['administrator', 'Кабинет администратора'], ['librarian', 'Кабинет библиотекаря'], ['student', 'Кабинет ученика']]) {
      await evaluate(`document.querySelector('[name=login]').value = ${JSON.stringify(role)}; document.querySelector('[name=password]').value = 'fictional'; document.querySelector('#demo-login').requestSubmit()`);
      assert.equal(await evaluate("document.querySelector('#demo-role').textContent"), label);
      assert.equal(await evaluate("document.querySelector('#demo-dashboard').hidden"), false);
      assert.equal(await evaluate("getComputedStyle(document.querySelector('#demo-login')).display"), 'none');
      if (role === 'administrator') {
        assert.equal(await evaluate("window.demoCalls.filter(c => c[0] === 'action' && c[1] === 'dashboard').length"), 1);
        await evaluate("document.querySelector('#school-form').elements.name.value='Another school'; document.querySelector('#school-form').requestSubmit()");
        assert.equal(await evaluate("window.demoCalls.filter(c => c[0] === 'action' && c[1] === 'schools').length"), 1);
        assert.equal(await evaluate("window.demoCalls.filter(c => c[0] === 'action' && c[1] === 'librarians').length"), 0);
        await evaluate(`{ const f=document.querySelector('#librarian-form'); f.elements.first_name.value='Test'; f.elements.last_name.value='Librarian'; f.elements.school_id.value='school'; f.elements.login.value='lib'; f.elements.password.value='fictional'; f.requestSubmit(); }`);
        assert.equal(await evaluate("window.demoCalls.filter(c => c[0] === 'action' && c[1] === 'librarians').length"), 1);
      }
      if (role === 'librarian') {
        assert.equal(await evaluate("window.demoCalls.filter(c => c[0] === 'action' && c[1] === 'dashboard').length"), 2);
        await evaluate(`{ const f=document.querySelector('#classroom-form'); f.elements.grade.value='7'; f.elements.letter.value='B'; f.requestSubmit(); }`);
        assert.equal(await evaluate("window.demoCalls.filter(c => c[0] === 'action' && c[1] === 'classrooms').length"), 1);
        assert.equal(await evaluate("window.demoCalls.filter(c => c[0] === 'action' && c[1] === 'students').length"), 0);
        await evaluate("window.holdApproval=true; const approve=[...document.querySelectorAll('#students-list button')].find(b => b.textContent === 'Подтвердить'); approve.click(); approve.click()");
        assert.equal(await evaluate("window.demoCalls.filter(c => c[0] === 'action' && c[1] === 'approveStudent').length"), 1);
        assert.equal(await evaluate("document.querySelector('#demo-logout').disabled"), false);
        await evaluate("window.holdApproval=false; window.releaseApproval()");
        assert.equal(await evaluate("window.demoCalls.filter(c => c[0] === 'action' && c[1] === 'students').length"), 1);
      }
      await evaluate("document.querySelector('#demo-logout').click()");
      assert.equal(await evaluate("document.querySelector('#demo-login').hidden"), false);
    }
    await evaluate("document.querySelector('[name=login]').value='student'; document.querySelector('[name=password]').value='wrong'; document.querySelector('#demo-login').requestSubmit()");
    assert.ok(await evaluate("document.querySelector('#demo-error').textContent"));
    for (const action of ['createSchool','createLibrarian','createClassroom','approveStudent']) assert.ok(await evaluate(`window.demoCalls.some(c => c[0] === 'action' && c[1] === '${action}')`));
    assert.equal(await evaluate("window.demoCalls.filter(c => c[0] === 'logout').length"), 3);
    await evaluate("document.querySelector('#demo-login').elements.login.value='pending'; document.querySelector('#demo-login').elements.password.value='fictional'; document.querySelector('#demo-login').requestSubmit()");
    assert.equal(await evaluate("document.querySelector('#account-status').textContent"), 'Заявка ожидает подтверждения.');
    assert.equal(await evaluate("document.querySelector('#admin-panel').hidden && document.querySelector('#librarian-panel').hidden"), true);
    await evaluate("document.querySelector('#demo-logout').click()");
    await evaluate("document.querySelector('#register-open').click()");
    await evaluate(`{ const f = document.querySelector('#register-form'); f.elements.school_id.value='school'; f.elements.school_id.dispatchEvent(new Event('change')); }`);
    await evaluate(`{ const f = document.querySelector('#register-form'); f.elements.classroom_id.value='class'; f.elements.first_name.value='Test'; f.elements.last_name.value='Pupil'; f.elements.login.value='pupil'; f.elements.password.value='fictional'; f.elements.password_confirmation.value='fictional'; f.requestSubmit(); }`);
    assert.equal(await evaluate("window.demoCalls.filter(c => c[0] === 'register').length"), 1);
    await evaluate("localStorage.setItem('smartkitap-demo-session', 'persistent-test-token')");
    await send('Page.addScriptToEvaluateOnNewDocument', {source: `window.google={script:{run:{
      withSuccessHandler(fn){this.ok=fn;return this},withFailureHandler(fn){this.fail=fn;return this},
      accountSession(token){const done=this.ok;queueMicrotask(()=>done({role:'student',status:'active'}))},
      accountLogout(token){const done=this.ok;queueMicrotask(done)}
    }}}`});
    await send('Page.reload');
    for (let i = 0; i < 100; i++) {
      if (await evaluate("document.readyState === 'complete' && document.querySelector('#demo-role')?.textContent === 'Кабинет ученика'")) break;
      await pause(100);
      if (i === 99) throw new Error('Stored session was not restored after reload');
    }
    await evaluate("document.querySelector('#demo-logout').click()");
    assert.equal(await evaluate("localStorage.getItem('smartkitap-demo-session')"), null);
    console.log('PASS demo login, role views, errors and logout with a simulated Apps Script bridge');
    console.log('PASS session restoration after reload and local token removal');
    await evaluate("document.querySelector('[data-language=kk]').click()");
    await evaluate("['register-form','demo-dashboard','admin-panel','librarian-panel'].forEach(id => { document.getElementById(id).hidden=false; })");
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
    await evaluate("['register-form','demo-dashboard','admin-panel','librarian-panel'].forEach(id => { document.getElementById(id).hidden=true; })");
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
