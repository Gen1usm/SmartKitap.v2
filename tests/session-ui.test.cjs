'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync('src/Scripts.html', 'utf8').replace(/^<script>\s*/, '').replace(/\s*<\/script>\s*$/, '');

function page(storage, server) {
  const nodes = {};
  const element = () => ({hidden: false, disabled: false, handlers: {}, addEventListener(name, fn) { this.handlers[name] = fn; }, replaceChildren() {}, appendChild() {}});
  for (const name of ['demo-login', 'demo-dashboard', 'demo-error', 'demo-role', 'demo-logout', 'register-form', 'register-open', 'register-cancel', 'account-status', 'admin-panel', 'librarian-panel', 'school-form', 'librarian-form', 'classroom-form', 'schools-list', 'librarians-list', 'classes-list', 'students-list']) nodes[name] = element();
  const button = element();
  const inputs = {login: {value: ''}, password: {value: ''}};
  const form = nodes['demo-login'];
  form.querySelector = () => button;
  form.elements = {namedItem: name => inputs[name]};
  form.reset = () => { inputs.login.value = ''; inputs.password.value = ''; };
  for (const name of ['register-form','school-form','librarian-form','classroom-form']) nodes[name].elements = {namedItem: () => element()};
  const document = {
    documentElement: {}, getElementById: name => nodes[name], querySelector: () => null,
    querySelectorAll: () => [], addEventListener() {}
  };
  const run = {
    withSuccessHandler(fn) { this.ok = fn; return this; },
    withFailureHandler(fn) { this.fail = fn; return this; },
    accountLogin(login, password) { if (login === 'student' && password === 'fictional') { server.valid = true; this.ok({token: server.token, role: 'student', status:'active'}); } else this.fail(new Error('LOGIN_FAILED')); },
    accountSession(token) { if (server.valid && token === server.token) this.ok({role: 'student',status:'active'}); else this.fail(new Error('AUTH_REQUIRED')); },
    accountLogout(token) { if (server.failLogout) this.fail(new Error('NETWORK')); else { if (token === server.token) server.valid = false; if (this.ok) this.ok(); } }
  };
  vm.runInNewContext(source, {document, localStorage: storage, google: {script: {run}}});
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
