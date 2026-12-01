'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const crypto = require('node:crypto');
const {memoryStore} = require('./memory-store.cjs');
const uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const secret = 'c'.repeat(64), token = 'd'.repeat(64);

function fixture(count) {
  const calls = {lock:0,flush:0,read:{},inspect:{}}, logs = [];
  const props = new Map([['SPREADSHEET_ID','fake'], ['DEMO_SESSION_SECRET',secret],
    ['DEMO_SESSION_' + crypto.createHmac('sha256',secret).update(token).digest('hex'),uuid(1)]]);
  const store = memoryStore();
  const ctx = vm.createContext({
    console:{info:value=>logs.push(value)},
    LockService:{getScriptLock:()=>({waitLock(){calls.lock++;},releaseLock(){}})},
    SpreadsheetApp:{openById(){return {};},flush(){calls.flush++;}},
    PropertiesService:{getScriptProperties:()=>({getProperty:k=>props.get(k)||null,setProperty:(k,v)=>props.set(k,v),deleteProperty:k=>props.delete(k)})},
    Utilities:{getUuid:()=>uuid(999),newBlob:s=>({getBytes:()=>Buffer.from(s,'utf8')}),computeHmacSha256Signature:(s,k)=>[...crypto.createHmac('sha256',k).update(s).digest()]}
  });
  for (const name of ['Schema','Validation','Database','Setup','Config','Accounts']) vm.runInContext(fs.readFileSync(`src/${name}.gs`,'utf8'),ctx);
  ctx.initializeSchema_(store,()=>uuid(999),()=>new Date().toISOString());
  store.append('Schools',[{id:uuid(2),school_code:'fake-school',name:'Fictional school',address:null,is_active:true,created_at:'2026-12-01T00:00:00.000Z'}]);
  store.append('Users',[{id:uuid(1),role:'librarian',status:'active',school_id:uuid(2)},...Array.from({length:count},(_,i)=>({id:uuid(i+10),role:'student',status:'active',school_id:uuid(2)}))]);
  store.append('Students',Array.from({length:count},(_,i)=>({id:uuid(i+1000),user_id:uuid(i+10),school_id:uuid(2),first_name:'Fictional',last_name:'Pupil',status:'active'})));
  for (const method of ['read','inspect']) {const original=store[method];store[method]=name=>{calls[method][name]=(calls[method][name]||0)+1;return original(name);};}
  ctx.sheetsStore_ = () => store;
  return {ctx,store,calls,logs};
}

test('dashboard reads Users once for 1, 10 and 100 students without taking the write lock', () => {
  for (const size of [1,10,100]) {
    const f=fixture(size), result=f.ctx.accountAction(token,'dashboard',{});
    assert.equal(result.students.length,size);
    assert.equal(f.calls.read.Users,1);
    assert.equal(f.calls.read.Students,1);
    assert.equal(f.calls.read.Schools,1);
    assert.equal(f.calls.read.Classrooms,1);
    assert.equal(f.calls.read.SchemaMeta,1);
    assert.equal(Object.keys(f.calls.inspect).length,5);
    assert.equal(f.calls.lock,0);
    assert.equal(f.calls.flush,0);
    const log=JSON.parse(f.logs[0]);
    assert.equal(log.operation,'action.dashboard');
    assert.equal(log.storage.readsByTable.Users,1);
    assert.equal(typeof log.elapsedMs,'number');
    assert.doesNotMatch(f.logs[0],/Fictional|Pupil|DEMO_SESSION_SECRET|password|\$2[aby]\$/);
    assert.equal(f.logs[0].includes(token),false);
    assert.equal(f.logs[0].includes(secret),false);
  }
});

test('each request rechecks account status; mutation operations keep the lock', () => {
  const f=fixture(1);
  assert.equal(f.ctx.accountSession(token).role,'librarian');
  f.store.sheets.Users.rows[0].status='blocked';
  assert.throws(()=>f.ctx.accountAction(token,'dashboard',{}),/AUTH_REQUIRED/);
  assert.equal(f.calls.read.Users,2);
  assert.equal(f.calls.lock,0);
  f.ctx.accountLogout(token);
  assert.equal(f.calls.lock,1);
  assert.equal(f.calls.flush,1);
  assert.throws(()=>f.ctx.accountSession(token),/AUTH_REQUIRED/);
  assert.equal(f.calls.lock,1);
});

test('metrics use only predefined operation labels and never include request data', () => {
  const f=fixture(1), arbitrary='private-user-supplied-text';
  assert.throws(()=>f.ctx.accountAction(token,arbitrary,{password:arbitrary}),/ACCESS_DENIED/);
  const entry=JSON.parse(f.logs[0]);
  assert.equal(entry.operation,'action.unknown');
  assert.equal(entry.outcome,'error');
  assert.equal(f.logs[0].includes(arbitrary),false);
  assert.equal(f.logs[0].includes(token),false);
});

test('request cache isolates returned rows and invalidates on successful or partial writes', () => {
  const f=fixture(0), db=f.ctx.repository_(f.store,fn=>fn(),true);
  const original=db.findById('Schools',uuid(2));
  original.name='tampered local copy';
  assert.equal(db.findById('Schools',uuid(2)).name,'Fictional school');
  assert.equal(f.calls.read.Schools,1);
  const id=uuid(40), record={id,school_code:'fictional',name:'Before',is_active:true,created_at:'2026-12-01T00:00:00.000Z'};
  db.insert('Schools',record);
  assert.equal(db.findById('Schools',id).name,'Before');
  db.update('Schools',id,{name:'After'});
  assert.equal(db.findById('Schools',id).name,'After');
  const replace=f.store.replace;
  f.store.replace=(name,rowId,row)=>{replace(name,rowId,row);throw new Error('partial write');};
  assert.throws(()=>db.update('Schools',id,{name:'Partially written'}),/partial write/);
  assert.equal(db.findById('Schools',id).name,'Partially written');
});

test('a write refreshes its snapshot after acquiring a lock', () => {
  const f=fixture(0);
  const db=f.ctx.repository_(f.store,fn=>{f.store.sheets.Schools.rows[0].name='Changed by another request';return fn();},true);
  assert.equal(db.findById('Schools',uuid(2)).name,'Fictional school');
  db.update('Schools',uuid(2),{is_active:false});
  assert.equal(f.store.sheets.Schools.rows[0].name,'Changed by another request');
});
