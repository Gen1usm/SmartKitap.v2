'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { memoryStore } = require('./memory-store.cjs');
const context = vm.createContext({});
for (const file of ['Schema', 'Validation', 'Database', 'Setup']) vm.runInContext(fs.readFileSync(`src/${file}.gs`, 'utf8'), context);
let seq = 0;
const uuid = () => `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`;
const now = () => '2026-12-01T00:00:00.000Z';
function setup() { const store = memoryStore(); context.initializeSchema_(store, uuid, now); return store; }
function repo(store) { return context.repository_(store, fn => fn()); }
function school(db, code) { return db.insert('Schools', {id: uuid(), school_code: code, name: 'School', is_active: true, created_at: now()}); }
function book(db, code) { return db.insert('Books', {id: uuid(), edition_code: code, title: 'Book', author: 'A', subject: 'Math', grade: 9, language: 'kk', qr_identifier: code, created_at: now()}); }
function copy(db, schoolId, bookId, number) { return db.insert('BookCopies', {id: uuid(), school_id: schoolId, book_id: bookId, copy_number: number, condition: 'good', inventory_status: 'available', created_at: now(), updated_at: now()}); }

test('initialization creates fourteen sheets and is repeatable without data loss', () => {
  const store = setup(), db = repo(store), item = school(db, 'A');
  assert.equal(Object.keys(store.sheets).length, 14);
  context.initializeSchema_(store, uuid, now);
  assert.equal(db.findById('Schools', item.id).school_code, 'A');
  assert.equal(store.read('SchemaMeta').length, 1);
});
test('preflight stops before mutation on incompatible headers or version', () => {
  const store = setup(); delete store.sheets.Books; store.sheets.Users.headers[0] = 'wrong';
  assert.throws(() => context.initializeSchema_(store, uuid, now), /Incompatible headers/);
  assert.equal(store.inspect('Books').exists, false);
  store.sheets.Users.headers[0] = 'id'; store.sheets.SchemaMeta.rows[0].version = 'future';
  assert.throws(() => context.initializeSchema_(store, uuid, now), /version/);
  assert.equal(store.inspect('Books').exists, false);
});
test('create, find, update, duplicate UUID, required fields and errors', () => {
  const store = setup(), db = repo(store), item = school(db, 'A');
  assert.equal(db.find('Schools', {school_code:'A'}).length, 1);
  assert.equal(db.update('Schools', item.id, {name:'Updated'}).name, 'Updated');
  assert.throws(() => db.insert('Schools', item), /Duplicate ID/);
  assert.throws(() => db.insert('Schools', {id:uuid()}), /Required/);
  store.append = () => { throw new Error('storage failed'); };
  assert.throws(() => school(db, 'B'), /storage failed/);
});
test('references, school isolation and copy uniqueness preserve leading zeroes', () => {
  const db = repo(setup()), a = school(db, 'A'), b = school(db, 'B'), x = book(db, 'X'), y = book(db, 'Y');
  assert.equal(copy(db, a.id, x.id, '0025').copy_number, '0025');
  assert.throws(() => copy(db, a.id, x.id, '0025'), /Duplicate/);
  copy(db, b.id, x.id, '0025'); copy(db, a.id, y.id, '0025');
  assert.throws(() => copy(db, uuid(), x.id, '3'), /reference/);
  assert.throws(() => copy(db, a.id, x.id, 25), /text/);
  const year = db.insert('AcademicYears', {id: uuid(), school_id: a.id, name: 'year', start_date:'2026-09-01', end_date:'2027-06-30', default_due_date:'2027-06-01', status:'active'});
  assert.throws(() => db.insert('Classrooms', {id:uuid(), school_id:b.id, grade:9, letter:'A', academic_year_id:year.id, is_active:true}), /School mismatch/);
});
test('batch validates all inputs before storage and rejects invalid values', () => {
  const db = repo(setup()), id = uuid();
  const records = [{id, school_code:'A', name:'A', is_active:true, created_at:now()}, {id, school_code:'B', name:'B', is_active:true, created_at:now()}];
  assert.throws(() => db.insertMany('Schools', records), /Duplicate ID/);
  assert.equal(db.all('Schools').length, 0);
  assert.throws(() => db.insert('Schools', {...records[0], is_active:'true'}), /boolean/);
  assert.throws(() => db.insert('Schools', {...records[0], created_at:'2026-02-30T00:00:00Z'}), /datetime/);
});
test('Sheets adapter writes text with a reversible sentinel for formula safety', () => {
  let written;
  const range = {setNumberFormat() { return this; }, setValues(v) { written = v; return this; }};
  const store = context.sheetsStore_({getSheetByName() { return {getLastRow(){return 1;}, getRange(){return range;}}; }});
  store.append('Schools', [{id:'abc',school_code:'0025',name:'  =IMPORTXML(1)',is_active:true,created_at:now()}]);
  assert.equal(written[0][1], '\u200b0025');
  assert.equal(written[0][2], '\u200b  =IMPORTXML(1)');
  assert.equal(context.decodeCell_('Schools','name',written[0][2]), '  =IMPORTXML(1)');
  for (const value of ['=1+1', '+2', '-2', '@x', '\t=1', '\u200bvalue']) {
    store.append('Schools', [{id:'abc',school_code:'x',name:value,is_active:true,created_at:now()}]);
    assert.equal(written[0][2], '\u200b' + value);
    assert.equal(context.decodeCell_('Schools','name',written[0][2]), value);
  }
});
test('missing version with existing data is rejected without modifying other sheets', () => {
  const store = setup(), db = repo(store); school(db, 'A'); delete store.sheets.SchemaMeta; delete store.sheets.Books;
  assert.throws(() => context.initializeSchema_(store, uuid, now), /without schema version/);
  assert.equal(store.inspect('Books').exists, false);
});
test('setup recovers from a previous failure after creating metadata headers', () => {
  const store = setup(); store.sheets.SchemaMeta.rows = [];
  context.initializeSchema_(store, uuid, now);
  assert.equal(store.read('SchemaMeta').length, 1);
});
test('Sheets adapter supports repeat initialization and round trips via a simulated grid', () => {
  const sheets = {};
  function makeSheet() {
    const cells = [];
    return {
      getLastRow() { return cells.length; },
      getLastColumn() { return Math.max(0, ...cells.map(row => row.length)); },
      getRange(row, col, height, width) { return {
        setNumberFormat() { return this; },
        setValues(values) { values.forEach((line, i) => { cells[row+i-1] ||= []; line.forEach((v,j) => { cells[row+i-1][col+j-1] = String(v); }); }); return this; },
        getDisplayValues() { return Array.from({length:height}, (_,i) => Array.from({length:width}, (_,j) => (cells[row+i-1] || [])[col+j-1] || '')); }
      }; }
    };
  }
  const spreadsheet = {getSheetByName: name => sheets[name] || null, insertSheet(name) { sheets[name] = makeSheet(); }};
  const store = context.sheetsStore_(spreadsheet);
  context.initializeSchema_(store, uuid, now);
  const db = repo(store), a = school(db, '=school'), b = book(db, 'math');
  const c = copy(db, a.id, b.id, '0025');
  assert.equal(db.findById('BookCopies', c.id).copy_number, '0025');
  assert.equal(db.findById('Schools', a.id).school_code, '=school');
  db.update('Schools', a.id, {name:'New'});
  assert.equal(db.findById('Schools', a.id).name, 'New');
  context.initializeSchema_(store, uuid, now);
  assert.equal(db.all('Schools').length, 1);
});
test('lock release is attempted on success and failure', () => {
  const events = [];
  const c = vm.createContext({LockService:{getScriptLock:()=>({waitLock:()=>events.push('lock'),releaseLock:()=>events.push('release')})},SpreadsheetApp:{flush:()=>events.push('flush')}});
  vm.runInContext(fs.readFileSync('src/Config.gs','utf8'), c);
  assert.throws(() => c.withScriptLock_(() => { throw new Error('failed'); }), /failed/);
  assert.deepEqual(events, ['lock','flush','release']);
});

function studentFixtures(db) {
  const a = school(db, 'A'), b = school(db, 'B');
  function year(s, name) { return db.insert('AcademicYears', {id:uuid(), school_id:s.id, name, start_date:'2026-09-01', end_date:'2027-06-30', default_due_date:'2027-06-01', status:'active'}); }
  const ya = year(a, 'a'), yb = year(b, 'b');
  function classroom(s, y, letter) { return db.insert('Classrooms', {id:uuid(), school_id:s.id, academic_year_id:y.id, grade:9, letter, is_active:true}); }
  const c1 = classroom(a, ya, 'A'), c2 = classroom(a, ya, 'B'), other = classroom(b, yb, 'A');
  const student = db.insert('Students', {id:uuid(), school_id:a.id, classroom_id:c1.id, first_name:'Test', last_name:'Student', status:'active', created_at:now()});
  function user(s, role, status) { return db.insert('Users', {id:uuid(), identity_provider_id:uuid(), role, school_id:s.id, status, created_at:now(), updated_at:now()}); }
  return {a, b, ya, c1, c2, other, student, user};
}
test('batch reads each sheet once per operation and cache is discarded afterward', () => {
  const store = setup(), db = repo(store), a = school(db, 'A'), x = book(db, 'X');
  const originalRead = store.read; let counts = {};
  store.read = name => { counts[name] = (counts[name] || 0) + 1; return originalRead(name); };
  const records = Array.from({length:20}, (_, i) => ({id:uuid(), school_id:a.id, book_id:x.id, copy_number:String(i), condition:'good', inventory_status:'available', created_at:now(), updated_at:now()}));
  db.insertMany('BookCopies', records);
  assert.deepEqual(counts, {BookCopies:1, Schools:1, Books:1});
  counts = {};
  assert.throws(() => copy(db, a.id, x.id, '1'), /Duplicate/);
  assert.equal(counts.BookCopies, 1);
  assert.equal(db.all('BookCopies').length, 20);
});
test('case-insensitive UUIDs work for inserts, references, lookup, update and legacy rows', () => {
  const store = setup(), db = repo(store);
  const id = 'abcdefab-abcd-4abc-8abc-abcdefabcdef';
  const a = db.insert('Schools', {id:id.toUpperCase(), school_code:'A', name:'School', is_active:true, created_at:now()});
  assert.equal(a.id, id);
  assert.throws(() => db.insert('Schools', {...a, id:id.toUpperCase(), school_code:'B'}), /Duplicate ID/);
  store.sheets.Schools.rows[0].id = id.toUpperCase();
  assert.equal(db.findById('Schools', id).id, id);
  assert.equal(db.find('Schools', {id:id.toUpperCase()}).length, 1);
  assert.equal(db.update('Schools', id.toUpperCase(), {name:'Updated'}).name, 'Updated');
  const x = book(db, 'X');
  assert.equal(copy(db, id.toUpperCase(), x.id, '0025').school_id, id);
  assert.throws(() => copy(db, id, x.id, '0025'), /Duplicate unique key/);
  store.sheets.Schools.rows.push({...store.sheets.Schools.rows[0], id:id.toUpperCase()});
  assert.throws(() => db.findById('Schools', id), /Duplicate ID/);
});
test('copy numbers are normalized, reject invisible separators, and keep leading zeroes significant', () => {
  const store = setup(), db = repo(store), a = school(db, 'A'), x = book(db, 'X');
  assert.equal(copy(db, a.id, x.id, ' ００２５ ').copy_number, '0025');
  assert.throws(() => copy(db, a.id, x.id, '0025'), /Duplicate/);
  assert.equal(db.find('BookCopies', {copy_number:'００２５'}).length, 1);
  assert.equal(copy(db, a.id, x.id, '25').copy_number, '25');
  for (const invalid of ['00\u200b25', '00 25', '00\n25', '00\u00a025']) assert.throws(() => copy(db, a.id, x.id, invalid), /Invalid copy number/);
  store.sheets.BookCopies.rows.push({...store.sheets.BookCopies.rows[0], id:uuid(), copy_number:'００２５'});
  assert.throws(() => db.find('BookCopies', {school_id:a.id, book_id:x.id, copy_number:'0025'}), /Duplicate copy key/);
});
test('student link changes are explicit, school-scoped and account linking is one-time', () => {
  const db = repo(setup()), f = studentFixtures(db);
  const active = f.user(f.a, 'student', 'active'), pending = f.user(f.a, 'student', 'pending'), other = f.user(f.b, 'student', 'active');
  assert.throws(() => db.update('Students', f.student.id, {classroom_id:f.c2.id}), /Field cannot be changed/);
  assert.throws(() => db.updateStudentLinks(f.student.id, {classroom_id:f.other.id}), /Classroom/);
  assert.throws(() => db.updateStudentLinks(f.student.id, {user_id:pending.id}), /Account/);
  assert.throws(() => db.updateStudentLinks(f.student.id, {user_id:other.id}), /Account/);
  const updated = db.updateStudentLinks(f.student.id, {classroom_id:f.c2.id, user_id:active.id});
  assert.equal(updated.classroom_id, f.c2.id); assert.equal(updated.user_id, active.id);
  assert.throws(() => db.updateStudentLinks(f.student.id, {user_id:null}), /already linked/);
  assert.throws(() => db.update('Students', f.student.id, {school_id:f.b.id}), /Field cannot be changed/);
  assert.throws(() => db.update('Students', f.student.id, {id:uuid()}), /Field cannot be changed/);
  const second = db.insert('Students', {id:uuid(), school_id:f.a.id, classroom_id:f.c1.id, first_name:'Second', last_name:'Student', status:'active', created_at:now()});
  assert.throws(() => db.updateStudentLinks(second.id, {user_id:active.id}), /Duplicate unique key/);
  db.update('Classrooms', f.c2.id, {is_active:false});
  assert.throws(() => db.updateStudentLinks(second.id, {classroom_id:f.c2.id}), /Classroom/);
});
test('timestamps compare instants irrespective of fractional precision', () => {
  const db = repo(setup()), f = studentFixtures(db), librarian = f.user(f.a, 'librarian', 'active');
  const x = book(db, 'X'), c = copy(db, f.a.id, x.id, '1');
  const loan = {id:uuid(), school_id:f.a.id, book_copy_id:c.id, student_id:f.student.id, academic_year_id:f.ya.id, issued_at:'2026-12-01T00:00:00.001Z', due_date:'2026-12-02', returned_at:'2026-12-01T00:00:00Z', condition_before:'good', condition_after:'good', status:'returned', issued_by:librarian.id, returned_by:librarian.id};
  assert.throws(() => db.insert('Loans', loan), /Invalid return time/);
  loan.issued_at = '2026-12-01T00:00:00Z'; loan.returned_at = '2026-12-01T00:00:00.001Z';
  assert.equal(db.insert('Loans', loan).status, 'returned');
  const other = f.user(f.a, 'librarian', 'active');
  assert.throws(() => db.update('Loans', loan.id, {returned_by:other.id}), /Historical reference/);
  assert.throws(() => db.update('Loans', loan.id, {student_id:uuid()}), /Field cannot be changed/);
});
