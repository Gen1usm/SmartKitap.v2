'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const crypto = require('node:crypto');
const {memoryStore} = require('./memory-store.cjs');

function fixture() {
  let number = 0, time = Date.parse('2026-12-01T00:00:00Z');
  const uuid = () => `00000000-0000-4000-8000-${String(++number).padStart(12,'0')}`;
  const now = () => new Date(time).toISOString();
  const values = new Map([['DEMO_SESSION_SECRET',crypto.randomBytes(32).toString('hex')]]);
  const props = {getProperty:k=>values.get(k)||null,setProperty:(k,v)=>values.set(k,v),deleteProperty:k=>values.delete(k)};
  const c = vm.createContext({Utilities:{newBlob:s=>({getBytes:()=>Buffer.from(s,'utf8')}),computeHmacSha256Signature:(s,key)=>[...crypto.createHmac('sha256',key).update(s).digest()].map(b=>b>127?b-256:b)}});
  for (const file of ['Schema','Validation','Database','Setup','Bcrypt','Accounts']) vm.runInContext(fs.readFileSync(`src/${file}.gs`,'utf8'),c);
  const store = memoryStore(); c.initializeSchema_(store,uuid,now);
  const db = c.repository_(store,fn=>fn());
  const svc = c.accounts_(db,props,uuid,now);
  return {c,store,db,svc,uuid,now,values,advance:ms=>{time+=ms;}};
}
function setup(f) {
  const s=f.svc;
  s.bootstrap({login:'admin',password:'fictional-admin-password'});
  const admin=s.login('admin','fictional-admin-password').token;
  const a=s.action(admin,'createSchool',{name:'Fictional A'}), b=s.action(admin,'createSchool',{name:'Fictional B'});
  s.action(admin,'createLibrarian',{login:'librarian_a',password:'fictional-librarian-password',first_name:'Fictional',last_name:'Librarian',school_id:a.id});
  s.action(admin,'createLibrarian',{login:'librarian_b',password:'fictional-librarian-password',first_name:'Fictional',last_name:'Librarian',school_id:b.id});
  const lib=s.login('librarian_a','fictional-librarian-password').token, other=s.login('librarian_b','fictional-librarian-password').token;
  const room=s.action(lib,'createClassroom',{grade:7,letter:'A'}), otherRoom=s.action(other,'createClassroom',{grade:7,letter:'B'});
  return {admin,lib,other,a,b,room,otherRoom};
}
test('v1 migration preserves records, is repeatable and rejects incompatible layouts', () => {
  const f=fixture();
  f.store.sheets.Users.headers=f.store.sheets.Users.headers.slice(0,7);
  f.store.sheets.Users.rows.push({id:f.uuid(),identity_provider_id:'legacy',role:'administrator',school_id:null,status:'blocked',created_at:f.now(),updated_at:f.now()});
  f.store.sheets.SchemaMeta.rows[0].version='1';
  f.c.migrateUsersSchemaStore_(f.store,f.now);
  assert.equal(f.store.sheets.Users.rows[0].identity_provider_id,'legacy');
  assert.equal(f.store.sheets.Users.headers.length,11);
  assert.equal(f.store.sheets.SchemaMeta.rows[0].version,'2');
  assert.equal(f.c.migrateUsersSchemaStore_(f.store,f.now).changed,false);
  // Interrupted after adding the columns but before updating SchemaMeta.
  f.store.sheets.SchemaMeta.rows[0].version='1';
  f.c.migrateUsersSchemaStore_(f.store,f.now);
  assert.equal(f.store.sheets.SchemaMeta.rows[0].version,'2');
  assert.equal(f.store.sheets.Users.rows.length,1);
  f.store.sheets.Books.headers[0]='wrong';
  assert.throws(()=>f.c.migrateUsersSchemaStore_(f.store,f.now),/Incompatible headers/);
});
test('bootstrap, roles, registration, approval, sessions and status use Sheets-backed users', () => {
  const f=fixture(), s=f.svc, x=setup(f);
  assert.throws(()=>s.bootstrap({login:'second',password:'fictional-password'}),/ADMIN_EXISTS/);
  assert.equal(s.action(x.admin,'schools',{}).length,2);
  assert.equal(s.action(x.admin,'librarians',{}).length,2);
  assert.equal(JSON.stringify(s.action(x.admin,'librarians',{})).includes('password_hash'),false);
  assert.throws(()=>s.action(x.admin,'createLibrarian',{login:'admin',password:'fictional-password',first_name:'X',last_name:'Y',school_id:x.a.id}),/LOGIN_TAKEN/);
  assert.equal(s.action(x.lib,'classrooms',{}).length,1);
  const data={first_name:'Imaginary',last_name:'Pupil',school_id:x.a.id,classroom_id:x.room.id,login:'pupil',password:'fictional-pupil-password',password_confirmation:'fictional-pupil-password'};
  assert.throws(()=>s.register({...data,classroom_id:x.otherRoom.id}),/INVALID_CLASS/);
  assert.throws(()=>s.register({...data,password_confirmation:'incorrect'}),/PASSWORD_MISMATCH/);
  s.register({...data,role:'administrator'});
  assert.throws(()=>s.register(data),/LOGIN_TAKEN/);
  assert.throws(()=>s.login('pupil','incorrect'),/LOGIN_FAILED/);
  const user=f.db.find('Users',{login:'pupil'})[0];
  assert.equal(user.role,'student');
  assert.notEqual(user.password_hash,data.password);
  assert.match(user.password_hash,/^\$2[aby]\$/);
  assert.equal(f.c.bcrypt.compareSync(data.password,user.password_hash),true);
  assert.notEqual(f.db.find('Users',{login:'librarian_a'})[0].password_hash,f.db.find('Users',{login:'librarian_b'})[0].password_hash);
  const token=s.login('pupil',data.password).token;
  assert.equal(s.session(token).status,'pending');
  assert.throws(()=>s.action(token,'students',{}),/ACCESS_DENIED/);
  const student=f.db.find('Students',{user_id:user.id})[0];
  assert.equal(JSON.stringify(s.action(x.lib,'students',{})).includes('password_hash'),false);
  assert.equal(s.action(x.other,'students',{}).length,0);
  assert.throws(()=>s.action(x.other,'approveStudent',{student_id:student.id}),/ACCESS_DENIED/);
  assert.throws(()=>s.action(x.lib,'createLibrarian',{}),/ACCESS_DENIED/);
  assert.throws(()=>s.action(token,'schools',{}),/ACCESS_DENIED/);
  s.action(x.lib,'approveStudent',{student_id:student.id});
  assert.equal(s.session(token).status,'active');
  f.advance(365*24*60*60*1000);
  assert.equal(s.session(token).id,user.id);
  s.action(x.lib,'blockStudent',{student_id:student.id});
  assert.throws(()=>s.session(token),/AUTH_REQUIRED/);
  assert.throws(()=>s.login('pupil',data.password),/LOGIN_FAILED/);
  const librarian=f.db.find('Users',{login:'librarian_a'})[0];
  s.action(x.admin,'librarianStatus',{user_id:librarian.id,status:'blocked'});
  assert.throws(()=>s.action(x.lib,'students',{}),/AUTH_REQUIRED/);
  assert.throws(()=>s.login('librarian_a','fictional-librarian-password'),/LOGIN_FAILED/);
  s.action(x.admin,'librarianStatus',{user_id:librarian.id,status:'active'});
  assert.equal(s.session(x.lib).role,'librarian');
  s.logout(x.admin); assert.throws(()=>s.session(x.admin),/AUTH_REQUIRED/);
});
test('failed second write blocks incomplete registration and no session is granted', () => {
  const f=fixture(), s=f.svc, x=setup(f), append=f.store.append;
  f.store.append=(name, rows)=>{ if (name==='Students') throw new Error('injected write failure'); return append(name,rows); };
  assert.throws(()=>s.register({first_name:'A',last_name:'B',school_id:x.a.id,classroom_id:x.room.id,login:'broken',password:'fictional-password',password_confirmation:'fictional-password'}),/injected write failure/);
  assert.equal(f.db.find('Users',{login:'broken'})[0].status,'blocked');
  assert.throws(()=>s.login('broken','fictional-password'),/LOGIN_FAILED/);
});
test('refuses bcrypt salt generation without the preconfigured cryptographic secret', () => {
  const f=fixture(); f.values.delete('DEMO_SESSION_SECRET');
  assert.throws(()=>f.svc.bootstrap({login:'admin',password:'fictional-password'}),/AUTH_NOT_CONFIGURED/);
  assert.equal(f.db.all('Users').length,0);
});
test('login throttling is per account and resets after the window', () => {
  const f=fixture(), s=f.svc;
  s.bootstrap({login:'admin',password:'fictional-admin-password'});
  for(let i=0;i<5;i++) assert.throws(()=>s.login('admin','wrong'),/LOGIN_FAILED/);
  assert.throws(()=>s.login('admin','fictional-admin-password'),/LOGIN_FAILED/);
  f.advance(15*60*1000);
  assert.equal(s.login('admin','fictional-admin-password').role,'administrator');
});
