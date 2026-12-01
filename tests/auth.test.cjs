'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { memoryStore } = require('./memory-store.cjs');
const c = vm.createContext({});
for (const file of ['Schema', 'Validation', 'Database', 'Setup', 'Permissions', 'Auth', 'Users']) vm.runInContext(fs.readFileSync(`src/${file}.gs`, 'utf8'), c);
let counter = 0;
const uuid = () => `00000000-0000-4000-8000-${String(++counter).padStart(12, '0')}`;
const timestamp = '2026-12-01T00:00:00.000Z';
function fixtures() {
  const store = memoryStore(); c.initializeSchema_(store, uuid, () => timestamp);
  const db = c.repository_(store, fn => fn());
  function school(code) { return db.insert('Schools', {id:uuid(), school_code:code, name:'School', is_active:true, created_at:timestamp}); }
  const a = school('A'), b = school('B');
  function year(s) { return db.insert('AcademicYears', {id:uuid(), school_id:s.id, name:'year', start_date:'2026-09-01', end_date:'2027-06-30', default_due_date:'2027-06-01', status:'active'}); }
  function classroom(s) { const y = year(s); return db.insert('Classrooms', {id:uuid(), school_id:s.id, academic_year_id:y.id, grade:9, letter:'A', is_active:true}); }
  const ca = classroom(a), cb = classroom(b); let subject = 100;
  function user(role, status, school) { const sub = String(++subject); return {sub, record:db.insert('Users', {id:uuid(), identity_provider_id:'google:'+sub, role, school_id:school ? school.id : null, status, created_at:timestamp, updated_at:timestamp})}; }
  function student(s, cls, account) { return db.insert('Students', {id:uuid(), school_id:s.id, classroom_id:cls.id, user_id:account ? account.record.id : null, first_name:'Test', last_name:'Student', status:'active', created_at:timestamp}); }
  const pupil = user('student','active',a), otherPupil = user('student','active',a), librarian = user('librarian','active',a), remote = user('librarian','active',b), admin = user('administrator','active',null), pending = user('student','pending',a), blocked = user('student','blocked',a);
  const own = student(a, ca, pupil), other = student(a, ca, otherPupil), remoteStudent = student(b, cb, null), unlinked = student(a, ca, null);
  // Local test verifier: production does not contain or select this verifier.
  const verify = token => {
    if (token === 'invalid') throw new Error('untrusted');
    if (token === 'expired') return {issuer:'https://accounts.google.com', subject:'999', expiresAt:1000};
    return {issuer:'https://accounts.google.com', subject:token, expiresAt:3000};
  };
  return {db, a, b, pupil, otherPupil, librarian, remote, admin, pending, blocked, own, other, remoteStudent, unlinked, service:c.authService_(verify, db, () => 2000)};
}
test('production verifier stays disabled and rejects absent, invalid, expired and unknown identities', () => {
  assert.throws(() => c.verifiedIdentity_(), /AUTH_PROVIDER_NOT_CONFIGURED/);
  assert.throws(() => c.currentAccess_(), /AUTH_PROVIDER_NOT_CONFIGURED/);
  const f = fixtures();
  assert.throws(() => f.service.authorize('', 'student.read', f.own.id), /AUTH_REQUIRED/);
  assert.throws(() => f.service.authorize('invalid', 'student.read', f.own.id), /AUTH_INVALID/);
  assert.throws(() => f.service.authorize('expired', 'student.read', f.own.id), /AUTH_INVALID/);
  assert.throws(() => f.service.authorize('999', 'student.read', f.own.id), /ACCESS_DENIED/);
});
test('pending and blocked accounts are restricted', () => {
  const f = fixtures();
  assert.equal(f.service.authorize(f.pending.sub, 'registration.status').state, 'pending');
  assert.deepEqual(Array.from(f.service.navigation(f.pending.sub)), ['registration.status']);
  assert.throws(() => f.service.authorize(f.pending.sub, 'student.read', f.own.id), /ACCESS_DENIED/);
  assert.throws(() => f.service.authorize(f.blocked.sub, 'registration.status'), /ACCESS_DENIED/);
  const waitingLibrarian = f.db.insert('Users', {id:uuid(), identity_provider_id:'google:555', role:'librarian', school_id:f.a.id, status:'pending', created_at:timestamp, updated_at:timestamp});
  assert.ok(waitingLibrarian.id);
  assert.throws(() => f.service.navigation('555'), /ACCESS_DENIED/);
});
test('role, school and ownership checks reject role escalation and ID substitution', () => {
  const f = fixtures();
  assert.deepEqual(Array.from(f.service.navigation(f.pupil.sub)), ['student.read']);
  assert.ok(f.service.navigation(f.librarian.sub).includes('student.approve'));
  assert.ok(f.service.navigation(f.admin.sub).includes('schools.manage'));
  assert.equal(f.service.authorize(f.pupil.sub, 'student.read', f.own.id).allowed, true);
  assert.throws(() => f.service.authorize(f.pupil.sub, 'student.read', f.other.id), /ACCESS_DENIED/);
  assert.throws(() => f.service.authorize(f.pupil.sub, 'student.approve', f.own.id), /ACCESS_DENIED/);
  assert.throws(() => f.service.authorize(f.pupil.sub, 'schools.manage'), /ACCESS_DENIED/);
  assert.throws(() => f.service.authorize(f.librarian.sub, 'student.read', f.remoteStudent.id), /ACCESS_DENIED/);
  assert.equal(f.service.authorize(f.librarian.sub, 'student.approve', f.own.id).allowed, true);
  assert.equal(f.service.authorize(f.admin.sub, 'schools.manage').allowed, true);
  assert.throws(() => f.service.authorize(f.admin.sub, 'arbitrary.write', f.a.id), /ACCESS_DENIED/);
  assert.throws(() => f.service.authorize(f.admin.sub, 'audit.read', uuid()), /ACCESS_DENIED/);
  assert.throws(() => f.service.authorize({role:'administrator'}, 'schools.manage'), /AUTH_REQUIRED/);
});
test('link precheck is school-bound and rejects existing and unapproved accounts', () => {
  const f = fixtures();
  const candidate = f.db.insert('Users', {id:uuid(), identity_provider_id:'google:777', role:'student', school_id:f.a.id, status:'active', created_at:timestamp, updated_at:timestamp});
  assert.equal(f.service.checkLinkPrerequisites(f.librarian.sub, f.unlinked.id, candidate.id), true);
  assert.throws(() => f.service.checkLinkPrerequisites(f.pupil.sub, f.unlinked.id, candidate.id), /ACCESS_DENIED/);
  assert.throws(() => f.service.checkLinkPrerequisites(f.remote.sub, f.unlinked.id, candidate.id), /ACCESS_DENIED/);
  assert.throws(() => f.service.checkLinkPrerequisites(f.librarian.sub, f.own.id, candidate.id), /ACCESS_DENIED/);
  assert.throws(() => f.service.checkLinkPrerequisites(f.librarian.sub, f.unlinked.id, f.pending.record.id), /ACCESS_DENIED/);
  assert.equal(f.db.findById('Students', f.unlinked.id).user_id, null);
});
test('school deactivation and account status changes are checked on every call', () => {
  const f = fixtures();
  assert.equal(f.service.authorize(f.pupil.sub, 'student.read', f.own.id).allowed, true);
  f.db.update('Users', f.pupil.record.id, {status:'blocked'});
  assert.throws(() => f.service.authorize(f.pupil.sub, 'student.read', f.own.id), /ACCESS_DENIED/);
  f.db.update('Users', f.pupil.record.id, {status:'active'});
  f.db.update('Schools', f.a.id, {is_active:false});
  assert.throws(() => f.service.authorize(f.pupil.sub, 'student.read', f.own.id), /ACCESS_DENIED/);
});
test('verification runs on every call and expired identity cannot be reused', () => {
  const f = fixtures(); let currentTime = 1000, checks = 0;
  const service = c.authService_(token => { checks++; return {issuer:'https://accounts.google.com', subject:token, expiresAt:2000}; }, f.db, () => currentTime);
  assert.equal(service.authorize(f.pupil.sub, 'student.read', f.own.id).allowed, true);
  currentTime = 2000;
  assert.throws(() => service.authorize(f.pupil.sub, 'student.read', f.own.id), /AUTH_INVALID/);
  assert.equal(checks, 2);
  const badIssuer = c.authService_(() => ({issuer:'https://attacker.example', subject:f.pupil.sub, expiresAt:3000}), f.db, () => 1000);
  assert.throws(() => badIssuer.authorize('token', 'student.read', f.own.id), /AUTH_INVALID/);
  const badClock = c.authService_(() => ({issuer:'https://accounts.google.com', subject:f.pupil.sub, expiresAt:3000}), f.db, () => NaN);
  assert.throws(() => badClock.authorize('token', 'student.read', f.own.id), /AUTH_INVALID/);
});
