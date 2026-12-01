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
