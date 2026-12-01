'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync('src/Scripts.html', 'utf8').replace(/^<script>\s*/, '').replace(/\s*<\/script>\s*$/, '');

function page(storage, server) {
  const nodes = {};
  const element = () => ({hidden: false, disabled: false, handlers: {}, children: [], addEventListener(name, fn) { this.handlers[name] = fn; }, replaceChildren() { this.children = []; }, appendChild(child) { this.children.push(child); }});
  for (const name of ['demo-login', 'demo-dashboard', 'demo-error', 'demo-role', 'demo-logout', 'account-loading', 'register-form', 'register-open', 'register-cancel', 'account-status', 'admin-panel', 'librarian-panel', 'school-form', 'librarian-form', 'classroom-form', 'schools-list', 'librarians-list', 'classes-list', 'students-list']) nodes[name] = element();
  const button = element();
  const inputs = {login: {value: ''}, password: {value: ''}};
  const form = nodes['demo-login'];
  form.querySelector = () => button;
  form.elements = {namedItem: name => inputs[name]};
  form.reset = () => { inputs.login.value = ''; inputs.password.value = ''; };
  for (const name of ['register-form','school-form','librarian-form','classroom-form']) { nodes[name].elements = {namedItem: () => element()}; nodes[name].reset = () => {}; nodes[name].querySelector = () => element(); }
  const document = {
    documentElement: {}, getElementById: name => nodes[name], querySelector: () => null,
    querySelectorAll: () => [], addEventListener() {}, createElement: () => element(), createTextNode: text => ({text})
  };
  server.queue ||= [];
  server.calls ||= [];
  const run = {
    withSuccessHandler(fn) { this.ok = fn; return this; },
    withFailureHandler(fn) { this.fail = fn; return this; },
    accountLogin(login, password) {
      server.calls.push('login');
      const ok=this.ok, fail=this.fail;
      const finish=() => { if (['student','librarian'].includes(login) && password === 'fictional') { server.valid = true; ok({token: server.token, role:login, status:'active'}); } else fail(new Error('LOGIN_FAILED')); };
      if (server.deferLogin) server.queue.push(finish); else finish();
    },
    accountAction(token, action) {
      server.calls.push(action); const ok=this.ok;
      const finish=() => ok(action === 'dashboard' ? {classrooms:[{id:'class',grade:7,letter:'A'}],students:[{id:'student',first_name:'Old',last_name:'Pupil',status:'blocked'}]} : action === 'classrooms' ? [{id:'new-class',grade:8,letter:'B'}] : []);
      if ((server.deferDashboard && action === 'dashboard') || (server.deferMutation && action === 'createClassroom')) server.queue.push(finish); else finish();
    },
    accountSession(token) { if (server.valid && token === server.token) this.ok({role: 'student',status:'active'}); else this.fail(new Error('AUTH_REQUIRED')); },
    accountLogout(token) { if (server.failLogout) this.fail(new Error('NETWORK')); else { if (token === server.token) server.valid = false; if (this.ok) this.ok(); } }
  };
  class FakeFormData { [Symbol.iterator]() { return [['grade','8'],['letter','B']][Symbol.iterator](); } }
  vm.runInNewContext(source, {document, localStorage: storage, google: {script: {run}}, FormData: FakeFormData});
  return {nodes, inputs, submit() { form.handlers.submit({preventDefault() {}}); }, logout() { nodes['demo-logout'].handlers.click(); }};
}

test('token restores a server-checked session across page instances and is removed on logout', () => {
  const map = new Map(), server = {token: 'a'.repeat(64), valid: false};
  const storage = {getItem: k => map.get(k) || null, setItem: (k, v) => map.set(k, v), removeItem: k => map.delete(k)};
  const first = page(storage, server);
  first.inputs.login.value = 'student'; first.inputs.password.value = 'fictional'; first.submit();
  assert.equal(first.nodes['demo-dashboard'].hidden, false);
  assert.equal(map.get('smartkitap-demo-session'), server.token);
  assert.equal([...map.values()].includes('student'), false);
  assert.equal([...map.values()].includes('fictional'), false);
  assert.equal(first.inputs.password.value, '');
  const restarted = page(storage, server);
  assert.equal(restarted.nodes['demo-dashboard'].hidden, false);
  assert.equal(restarted.nodes['demo-role'].textContent, 'Оқушы кабинеті');
  server.failLogout = true;
  restarted.logout();
  assert.equal(map.has('smartkitap-demo-session'), true);
  assert.equal(restarted.nodes['demo-dashboard'].hidden, false);
  server.failLogout = false;
  restarted.logout();
  assert.equal(server.valid, false);
  assert.equal(map.has('smartkitap-demo-session'), false);
  assert.equal(page(storage, server).nodes['demo-dashboard'].hidden, true);
});

test('rejected stored token is removed and does not reveal a role', () => {
  const map = new Map([['smartkitap-demo-session', 'b'.repeat(64)]]);
  const storage = {getItem: k => map.get(k) || null, setItem: (k, v) => map.set(k, v), removeItem: k => map.delete(k)};
  const result = page(storage, {token: 'b'.repeat(64), valid: false});
  assert.equal(map.has('smartkitap-demo-session'), false);
  assert.equal(result.nodes['demo-dashboard'].hidden, true);
  assert.equal(result.nodes['demo-role'].textContent, '');
});

test('duplicate submit is ignored while login is loading', () => {
  const map=new Map(), server={token:'c'.repeat(64),valid:false,deferLogin:true};
  const storage={getItem:k=>map.get(k)||null,setItem:(k,v)=>map.set(k,v),removeItem:k=>map.delete(k)};
  const screen=page(storage,server);
  screen.inputs.login.value='student'; screen.inputs.password.value='fictional';
  screen.submit(); screen.submit();
  assert.equal(server.calls.filter(call=>call==='login').length,1);
  assert.equal(screen.nodes['account-loading'].hidden,false);
  server.queue.shift()();
  assert.equal(screen.nodes['account-loading'].hidden,true);
  assert.equal(screen.nodes['demo-role'].textContent,'Оқушы кабинеті');
});

test('a delayed dashboard response from an old session cannot update a new account', () => {
  const map=new Map(), server={token:'d'.repeat(64),valid:false,deferDashboard:true};
  const storage={getItem:k=>map.get(k)||null,setItem:(k,v)=>map.set(k,v),removeItem:k=>map.delete(k)};
  const screen=page(storage,server);
  screen.inputs.login.value='librarian'; screen.inputs.password.value='fictional'; screen.submit();
  assert.equal(server.calls.filter(call=>call==='dashboard').length,1);
  assert.equal(screen.nodes['account-loading'].hidden,false);
  screen.logout();
  screen.inputs.login.value='student'; screen.inputs.password.value='fictional'; screen.submit();
  assert.equal(screen.nodes['demo-role'].textContent,'Оқушы кабинеті');
  server.queue.shift()();
  assert.equal(screen.nodes['students-list'].children.length,0);
  assert.equal(screen.nodes['classes-list'].children.length,0);
  assert.equal(screen.nodes['account-loading'].hidden,true);
  assert.equal(screen.nodes['demo-role'].textContent,'Оқушы кабинеті');
});

test('older dashboard data cannot overwrite a newer targeted refresh', () => {
  const map=new Map(), server={token:'e'.repeat(64),valid:false,deferDashboard:true};
  const storage={getItem:k=>map.get(k)||null,setItem:(k,v)=>map.set(k,v),removeItem:k=>map.delete(k)};
  const screen=page(storage,server);
  screen.inputs.login.value='librarian'; screen.inputs.password.value='fictional'; screen.submit();
  screen.nodes['classroom-form'].handlers.submit({preventDefault() {}});
  assert.ok(server.calls.includes('createClassroom'));
  assert.equal(server.calls.filter(call=>call==='classrooms').length,1);
  assert.equal(screen.nodes['classes-list'].children[0].children[0].text,'8 B ');
  server.queue.shift()();
  assert.equal(screen.nodes['classes-list'].children[0].children[0].text,'8 B ');
});

test('logout remains available during a write and its old response cannot update the next account', () => {
  const map=new Map(), server={token:'f'.repeat(64),valid:false,deferMutation:true};
  const storage={getItem:k=>map.get(k)||null,setItem:(k,v)=>map.set(k,v),removeItem:k=>map.delete(k)};
  const screen=page(storage,server);
  screen.inputs.login.value='librarian'; screen.inputs.password.value='fictional'; screen.submit();
  screen.nodes['classroom-form'].handlers.submit({preventDefault() {}});
  screen.nodes['classroom-form'].handlers.submit({preventDefault() {}});
  assert.equal(server.calls.filter(call=>call==='createClassroom').length,1);
  assert.equal(screen.nodes['demo-logout'].disabled,false);
  screen.logout();
  screen.inputs.login.value='student'; screen.inputs.password.value='fictional'; screen.submit();
  server.queue.shift()();
  assert.equal(screen.nodes['demo-role'].textContent,'Оқушы кабинеті');
  assert.equal(screen.nodes['classes-list'].children.length,0);
  assert.equal(server.calls.filter(call=>call==='classrooms').length,0);
});

test('a failed logout does not permit duplicate submission of an unfinished write', () => {
  const map=new Map(), server={token:'a'.repeat(64),valid:false,deferMutation:true,failLogout:true};
  const storage={getItem:k=>map.get(k)||null,setItem:(k,v)=>map.set(k,v),removeItem:k=>map.delete(k)};
  const screen=page(storage,server);
  screen.inputs.login.value='librarian'; screen.inputs.password.value='fictional'; screen.submit();
  screen.nodes['classroom-form'].handlers.submit({preventDefault() {}});
  screen.logout();
  screen.nodes['classroom-form'].handlers.submit({preventDefault() {}});
  assert.equal(server.calls.filter(call=>call==='createClassroom').length,1);
  server.queue.shift()();
  server.deferMutation=false;
  screen.nodes['classroom-form'].handlers.submit({preventDefault() {}});
  assert.equal(server.calls.filter(call=>call==='createClassroom').length,2);
});
