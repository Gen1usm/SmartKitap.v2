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
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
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
      window.catalogBooks = [{id:'book-a',edition_code:'edition-a',qr_identifier:'qr-a',title:'Fictional Algebra',author:'Imaginary Author',subject:'Math',grade:9,language:'kk',publisher:'',publication_year:null,isbn:'',cover_url:'',created_at:'2026-12-01T00:00:00Z'}];
      window.google = {script:{run:{
        withSuccessHandler(fn) { this.ok = fn; return this; },
        withFailureHandler(fn) { this.fail = fn; return this; },
        accountLogin(login, password) { window.demoCalls.push(['login', login]); const ok=this.ok, fail=this.fail; window.demoRole=login; queueMicrotask(() => password === 'fictional' ? ok({token:'mock-token',role:login==='pending'?'student':login,status:login==='pending'?'pending':'active'}) : fail()); },
        accountAction(token, action, data) { window.demoCalls.push(['action', action]); const ok=this.ok; const result={schools:[{id:'school',name:'Test school',is_active:true}],librarians:[],classrooms:[{id:'class',grade:7,letter:'A'}],students:[{id:'student',first_name:'Test',last_name:'Pupil',classroom_id:'class',status:'pending'}]}; if(action==='dashboard') result.dashboard=window.demoRole==='administrator'?{schools:result.schools,librarians:result.librarians}:{classrooms:result.classrooms,students:result.students}; if(action==='catalog') result.catalog=window.catalogBooks.map(b=>({...b})); if(action==='catalogCreate') { const book={...data,id:'book-b',edition_code:'edition-b',qr_identifier:'qr-b',grade:Number(data.grade),created_at:'2026-12-01T00:00:00Z'};window.catalogBooks.push(book);result.catalogCreate={...book}; } if(action==='catalogUpdate') { const index=window.catalogBooks.findIndex(b=>b.id===data.id);window.catalogBooks[index]={...window.catalogBooks[index],...data,grade:Number(data.grade)};result.catalogUpdate={...window.catalogBooks[index]}; } if(action==='catalogQr') { const book=window.catalogBooks.find(b=>b.id===data.id);result.catalogQr={url:'https://script.google.com/macros/s/fake_deployment/exec?book='+book.qr_identifier}; } if(action==='approveStudent' && window.holdApproval) { window.releaseApproval=()=>ok({}); return; } queueMicrotask(() => ok(result[action] || {})); },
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
        assert.equal(await evaluate("window.demoCalls.filter(c => c[1] === 'catalog').length"), 0);
        await evaluate("document.querySelector('[data-catalog-open]').click()");
        assert.equal(await evaluate("document.querySelectorAll('.book-card').length"), 1);
        await evaluate("document.querySelector('[data-language=kk]').click()");
        assert.equal(await evaluate("document.querySelector('#catalog-title').textContent"),'Оқулықтар каталогы');
        assert.equal(await evaluate("[...document.querySelectorAll('[data-cat]')].filter(e=>!e.textContent.trim()).length"),0);
        await evaluate("document.querySelector('[data-language=ru]').click()");
        assert.equal(await evaluate("document.querySelector('#catalog-title').textContent"),'Каталог учебников');
        assert.equal(await evaluate("[...document.querySelectorAll('[data-cat]')].filter(e=>!e.textContent.trim()).length"),0);
        assert.equal(await evaluate("document.querySelector('.book-cover svg') !== null"), true);
        assert.equal(await evaluate("document.querySelector('#qr-image').getAttribute('src')"), null);
        await evaluate("document.querySelector('#book-search').value='no matching book'; document.querySelector('#book-search').dispatchEvent(new Event('input'))");
        assert.equal(await evaluate("document.querySelectorAll('.book-card').length"), 0);
        assert.equal(await evaluate("document.querySelector('#book-grid').textContent.trim()"), 'Учебники не найдены.');
        await evaluate("document.querySelector('#filter-reset').click(); document.querySelector('#filter-subject').value='Math'; document.querySelector('#filter-subject').dispatchEvent(new Event('change'))");
        assert.equal(await evaluate("document.querySelectorAll('.book-card').length"), 1);
        await evaluate("document.querySelector('#filter-grade').value='9';document.querySelector('#filter-grade').dispatchEvent(new Event('change'));document.querySelector('#filter-language').value='kk';document.querySelector('#filter-language').dispatchEvent(new Event('change'))");
        assert.equal(await evaluate("document.querySelectorAll('.book-card').length"), 1);
        await evaluate("document.querySelector('#filter-reset').click(); document.querySelector('#book-add').click()");
        await evaluate(`{ const f=document.querySelector('#book-form'); for(const [name,value] of Object.entries({title:'Fictional Geometry',author:'Imaginary Writer',subject:'Math',grade:'8',language:'ru'})) f.elements.namedItem(name).value=value; f.requestSubmit(); }`);
        assert.equal(await evaluate("document.querySelectorAll('.book-card').length"), 2);
        assert.equal(await evaluate("document.querySelector('#detail-title').textContent"), 'Fictional Geometry');
        await evaluate("document.querySelector('#book-edit').click(); document.querySelector('#book-form').elements.namedItem('title').value='Fictional Geometry revised'; document.querySelector('#book-form').requestSubmit()");
        assert.equal(await evaluate("window.catalogBooks.find(b=>b.id==='book-b').qr_identifier"), 'qr-b');
        assert.equal(await evaluate("document.querySelector('#detail-title').textContent"), 'Fictional Geometry revised');
        await evaluate("document.querySelector('#book-qr').click()");
        assert.equal(await evaluate("document.querySelector('#qr-panel').hidden"), false);
        for (const width of [320,375,768,1440]) {
          await send('Emulation.setDeviceMetricsOverride',{width,height:900,deviceScaleFactor:1,mobile:width<760});
          const dimensions=await evaluate('({inner:innerWidth,scroll:document.documentElement.scrollWidth})');
          assert.ok(dimensions.scroll<=dimensions.inner,`catalog overflow at ${width}px: ${JSON.stringify(dimensions)}`);
          if (width===375 && process.env.SMARTKITAP_QA_DIR) {
            fs.mkdirSync(process.env.SMARTKITAP_QA_DIR, {recursive:true});
            await evaluate("document.querySelector('#catalog').scrollIntoView({block:'start',behavior:'instant'})");
            fs.writeFileSync(path.join(process.env.SMARTKITAP_QA_DIR,'catalog-mobile.png'),Buffer.from((await send('Page.captureScreenshot',{format:'png'})).data,'base64'));
          }
        }
        await send('Emulation.setDeviceMetricsOverride',{width:1200,height:900,deviceScaleFactor:1,mobile:false});
        if (process.env.SMARTKITAP_QA_DIR) {
          fs.mkdirSync(process.env.SMARTKITAP_QA_DIR, {recursive:true});
          fs.writeFileSync(path.join(process.env.SMARTKITAP_QA_DIR,'catalog-qr.png'),Buffer.from((await send('Page.captureScreenshot',{format:'png'})).data,'base64'));
        }
        assert.ok(await evaluate("document.querySelector('#qr-download').href.startsWith('data:image/gif')"));
        const qrPixels = await evaluate(`new Promise(resolve => { const img=document.querySelector('#qr-image'); const go=()=>{ const c=document.createElement('canvas');c.width=img.naturalWidth;c.height=img.naturalHeight;const x=c.getContext('2d');x.drawImage(img,0,0);resolve({width:c.width,height:c.height,data:Array.from(x.getImageData(0,0,c.width,c.height).data)}); }; if(img.complete&&img.naturalWidth)go(); else img.addEventListener('load',go,{once:true}); })`);
        const decoded=require('../tests/vendor/jsQR.js')(new Uint8ClampedArray(qrPixels.data),qrPixels.width,qrPixels.height);
        assert.equal(decoded && decoded.data,'https://script.google.com/macros/s/fake_deployment/exec?book=qr-b');
        await evaluate("window.print=()=>{window.printCount=(window.printCount||0)+1}; document.querySelector('#label-count').value='3'; document.querySelector('#qr-print').click()");
        assert.equal(await evaluate("document.querySelectorAll('#label-sheet .print-label').length"), 3);
        assert.equal(await evaluate("new Set([...document.querySelectorAll('#label-sheet img')].map(x=>x.src)).size"),1);
        assert.equal(await evaluate("window.demoCalls.filter(c => c[1] === 'catalog').length"), 1);
        await send('Emulation.setEmulatedMedia',{media:'print'});
        assert.equal(await evaluate("getComputedStyle(document.querySelector('#label-sheet .print-label')).visibility"),'visible');
        assert.equal(await evaluate("getComputedStyle(document.querySelector('.app-shell')).visibility"),'hidden');
        if (process.env.SMARTKITAP_QA_DIR) fs.writeFileSync(path.join(process.env.SMARTKITAP_QA_DIR,'labels-screen.png'),Buffer.from((await send('Page.captureScreenshot',{format:'png'})).data,'base64'));
        const printed=await send('Page.printToPDF',{preferCSSPageSize:true,printBackground:true});
        assert.ok(printed.data.length > 5000);
        const pdf=Buffer.from(printed.data,'base64').toString('latin1');
        assert.equal((pdf.match(/\/Type\s*\/Page\b/g) || []).length,1, 'three labels should fit on one A4 page');
        const media=pdf.match(/\/MediaBox\s*\[\s*0\s+0\s+([\d.]+)\s+([\d.]+)\s*\]/);
        assert.ok(media && Math.abs(Number(media[1])-595)<2 && Math.abs(Number(media[2])-842)<2,'printout must use A4');
        if (process.env.SMARTKITAP_QA_DIR) fs.writeFileSync(path.join(process.env.SMARTKITAP_QA_DIR,'labels.pdf'),Buffer.from(printed.data,'base64'));
        await evaluate("document.querySelector('#label-count').value='30'; document.querySelector('#qr-print').click()");
        assert.equal(await evaluate("document.querySelectorAll('#label-sheet .print-label').length"),30);
        const multipage=await send('Page.printToPDF',{preferCSSPageSize:true,printBackground:true});
        const pages=(Buffer.from(multipage.data,'base64').toString('latin1').match(/\/Type\s*\/Page\b/g)||[]).length;
        assert.equal(pages,2,'thirty labels should fill two A4 pages without blank pages');
        await send('Emulation.setEmulatedMedia',{media:'screen'});
        await evaluate("window.dispatchEvent(new Event('afterprint'))");
        assert.equal(await evaluate("document.querySelector('#label-sheet').hidden"),true);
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
        await evaluate("document.querySelector('[data-catalog-open]').click(); document.querySelector('#book-search').value='geometry'; document.querySelector('#book-search').dispatchEvent(new Event('input'))");
        assert.equal(await evaluate("document.querySelectorAll('.book-card').length"), 1);
        assert.equal(await evaluate("document.querySelector('#book-add').hidden"), true);
        await evaluate("document.querySelector('.book-card button').click(); document.querySelector('#book-qr').click()");
        assert.equal(await evaluate("document.querySelector('#qr-panel').hidden"), false);
      }
      if (role === 'student') { await evaluate("document.querySelector('[data-catalog-open]').click()"); await evaluate("document.querySelector('.book-card button').click()"); assert.equal(await evaluate("document.querySelector('#book-qr').hidden && document.querySelector('#book-add').hidden"),true); }
      await evaluate("document.querySelector('#demo-logout').click()");
      assert.equal(await evaluate("document.querySelector('#demo-login').hidden"), false);
      assert.equal(await evaluate("document.querySelector('#book-grid').children.length"),0);
      assert.equal(await evaluate("document.querySelector('#detail-title').textContent"),'');
      assert.equal(await evaluate("document.querySelector('#qr-image').getAttribute('src')"),null);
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
    await send('Page.addScriptToEvaluateOnNewDocument', {source: `window.qrRequests=[];window.google={script:{run:{
      withSuccessHandler(fn){this.ok=fn;return this},withFailureHandler(fn){this.fail=fn;return this},
      accountSession(token){const done=this.ok;queueMicrotask(()=>done({role:'student',status:'active'}))},
      accountLogin(login,password){const done=this.ok;queueMicrotask(()=>done({token:'qr-test-token',role:'student',status:'active'}))},
      accountAction(token,action){window.qrRequests.push(action);const done=this.ok;queueMicrotask(()=>done(action==='catalog'?[{id:'qrbook',edition_code:'edition',qr_identifier:'qr-b',title:'Fictional QR Book',author:'Imaginary Author',subject:'Math',grade:8,language:'kk',cover_url:'',publisher:'',publication_year:null,isbn:''}]:{}))},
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
    await evaluate("localStorage.removeItem('smartkitap-demo-session')");
    await send('Page.navigate',{url:previewUrl+'?book=qr-b'});
    for(let i=0;i<100;i++){ if(await evaluate("document.readyState === 'complete' && document.body.dataset.book === 'qr-b'")) break; await pause(100); if(i===99) throw new Error('QR page did not load'); }
    assert.equal(await evaluate("document.querySelector('#book-gate').hidden"),false);
    assert.equal(await evaluate("document.querySelector('#catalog').hidden"),true);
    assert.equal(await evaluate("window.qrRequests.length"),0);
    await evaluate("document.querySelector('#demo-login').elements.login.value='student';document.querySelector('#demo-login').elements.password.value='fictional';document.querySelector('#demo-login').requestSubmit()");
    assert.equal(await evaluate("document.querySelector('#detail-title').textContent"),'Fictional QR Book');
    assert.equal(await evaluate("document.querySelector('#book-detail').hidden"),false);
    await send('Page.navigate',{url:previewUrl+'?book=%3Cscript%3E'});
    for(let i=0;i<100;i++){ if(await evaluate("document.readyState === 'complete' && document.body.dataset.book === '<script>' && document.querySelector('#catalog-message').textContent.length > 0")) break; await pause(100); if(i===99) throw new Error('Invalid QR page did not finish'); }
    assert.equal(await evaluate("document.querySelector('#book-detail').hidden"),true);
    console.log('PASS QR context after login, invalid QR and protected content');
  } finally {
    if (socket) socket.close();
    browser.kill();
    server.close();
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
