'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const crypto = require('node:crypto');
const bcrypt = require('../src/Bcrypt.gs');

function fixture() {
  let now = 1000000;
  const values = new Map([['DEMO_SESSION_SECRET', crypto.randomBytes(32).toString('hex')]]);
  for (const role of ['ADMINISTRATOR', 'LIBRARIAN', 'STUDENT']) values.set('DEMO_HASH_' + role, bcrypt.hashSync('fictional-test-' + role, 4));
  let locked = false;
  const props = {getProperty: key => values.get(key) || null, setProperty: (key, val) => values.set(key, val), deleteProperty: key => values.delete(key)};
  const context = vm.createContext({
    Date: {now: () => now},
    PropertiesService: {getScriptProperties: () => props},
    LockService: {getScriptLock: () => ({waitLock() { assert.equal(locked, false); locked = true; }, releaseLock() { assert.equal(locked, true); locked = false; }})},
    Utilities: {
      getUuid: () => '00000000-0000-4000-8000-000000000000',
      newBlob: value => ({getBytes: () => Buffer.from(value, 'utf8')}),
      computeHmacSha256Signature: (value, secret) => [...crypto.createHmac('sha256', secret).update(value).digest()].map(b => b > 127 ? b - 256 : b)
    }
  });
  vm.runInContext(fs.readFileSync('src/Bcrypt.gs', 'utf8'), context);
  vm.runInContext(fs.readFileSync('src/DemoAuth.gs', 'utf8'), context);
  return {context, values, advance: ms => { now += ms; }};
}

test('all three demo accounts authenticate and server restricts each placeholder to its own role', () => {
  const {context: c} = fixture();
  const roles = ['administrator', 'librarian', 'student'];
  const tokens = new Set();
  for (const role of roles) {
    const result = c.demoLogin(role, 'fictional-test-' + role.toUpperCase());
    assert.match(result.token, /^[0-9a-f]{64}$/);
    tokens.add(result.token);
    assert.equal(c.demoSession(result.token).role, role);
    assert.equal(c.demoDashboard(result.token, role).role, role);
    for (const other of roles.filter(x => x !== role)) assert.throws(() => c.demoDashboard(result.token, other), /ACCESS_DENIED/);
  }
  assert.equal(tokens.size, 3);
  assert.throws(() => c.demoDashboard('forged', 'administrator'), /AUTH_REQUIRED/);
});

test('failure, rate limit, lock expiry and successful reset', () => {
  const f = fixture(), c = f.context;
  for (let i = 0; i < 5; i++) assert.throws(() => c.demoLogin('student', 'incorrect'), /LOGIN_FAILED/);
  assert.throws(() => c.demoLogin('student', 'fictional-test-STUDENT'), /LOGIN_FAILED/);
  assert.equal(c.demoLogin('librarian', 'fictional-test-LIBRARIAN').role, 'librarian');
  f.advance(15 * 60 * 1000);
  assert.equal(c.demoLogin('student', 'fictional-test-STUDENT').role, 'student');
  assert.equal(f.values.has('DEMO_FAILURE_STUDENT'), false);
  assert.throws(() => c.demoLogin('unknown', 'incorrect'), /LOGIN_FAILED/);
  assert.throws(() => c.demoLogin('student', 'я'.repeat(40)), /LOGIN_FAILED/);
});

test('session persists beyond 30 minutes and logout revokes only its token', () => {
  const f = fixture(), c = f.context;
  const first = c.demoLogin('student', 'fictional-test-STUDENT');
  const second = c.demoLogin('student', 'fictional-test-STUDENT');
  f.advance(365 * 24 * 60 * 60 * 1000);
  assert.equal(c.demoDashboard(first.token, 'student').role, 'student');
  assert.equal(c.demoSession(second.token).role, 'student');
  assert.equal([...f.values.keys()].some(key => key.includes(first.token)), false);
  c.demoLogout(first.token);
  assert.throws(() => c.demoSession(first.token), /AUTH_REQUIRED/);
  assert.equal(c.demoSession(second.token).role, 'student');
});

test('blocked or removed account is rejected on every protected request and login', () => {
  const f = fixture(), c = f.context;
  const session = c.demoLogin('student', 'fictional-test-STUDENT');
  f.values.set('DEMO_STATUS_STUDENT', 'blocked');
  assert.throws(() => c.demoSession(session.token), /AUTH_REQUIRED/);
  assert.throws(() => c.demoDashboard(session.token, 'student'), /AUTH_REQUIRED/);
  assert.throws(() => c.demoLogin('student', 'fictional-test-STUDENT'), /LOGIN_FAILED/);
  f.values.set('DEMO_STATUS_STUDENT', 'active');
  assert.equal(c.demoSession(session.token).role, 'student');
  f.values.delete('DEMO_HASH_STUDENT');
  assert.throws(() => c.demoSession(session.token), /AUTH_REQUIRED/);
});

test('missing secret and malformed hashes fail closed', () => {
  const f = fixture(), c = f.context;
  f.values.delete('DEMO_SESSION_SECRET');
  assert.throws(() => c.demoLogin('student', 'fictional-test-STUDENT'), /AUTH_NOT_CONFIGURED/);
  f.values.set('DEMO_HASH_STUDENT', 'invalid');
  assert.throws(() => c.demoLogin('student', 'fictional-test-STUDENT'), /LOGIN_FAILED/);
});
