'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const crypto = require('node:crypto');

test('Apps Script wrappers work with a simulated Sheets adapter and preserve v1 rows', () => {
  const sheets = {}, properties = new Map([['SPREADSHEET_ID','fictional-sheet'],['DEMO_SESSION_SECRET',crypto.randomBytes(32).toString('hex')]]);
  let seq = 0, locked = false;
  const logs = [];
  const uuid = () => `00000000-0000-4000-8000-${String(++seq).padStart(12,'0')}`;
  function sheet() {
    const cells = [];
    return {cells,
      getLastRow() { return cells.length; },
      getLastColumn() { return Math.max(0,...cells.map(row=>row.length)); },
      getRange(row,col,height,width) { return {
        setNumberFormat() { return this; },
        setValues(values) { values.forEach((line,i)=>{ cells[row+i-1] ||= []; line.forEach((value,j)=>{cells[row+i-1][col+j-1]=String(value);}); }); return this; },
        getDisplayValues() { return Array.from({length:height},(_,i)=>Array.from({length:width},(_,j)=>(cells[row+i-1]||[])[col+j-1]||'')); }
      }; }
    };
  }
  const spreadsheet={getSheetByName:name=>sheets[name]||null,insertSheet(name){sheets[name]=sheet();}};
  const c=vm.createContext({
    console:{info:value=>logs.push(value)},
    ScriptApp:{getService:()=>({getUrl:()=> 'https://script.google.com/macros/s/fake_deployment/exec'})},
    SpreadsheetApp:{openById(id){assert.equal(id,'fictional-sheet');return spreadsheet;},flush(){}},
    LockService:{getScriptLock:()=>({waitLock(){assert.equal(locked,false);locked=true;},releaseLock(){assert.equal(locked,true);locked=false;}})},
    PropertiesService:{getScriptProperties:()=>({getProperty:k=>properties.get(k)||null,setProperty:(k,v)=>properties.set(k,v),deleteProperty:k=>properties.delete(k)})},
    Utilities:{getUuid:uuid,newBlob:s=>({getBytes:()=>Buffer.from(s,'utf8')}),computeHmacSha256Signature:(s,key)=>[...crypto.createHmac('sha256',key).update(s).digest()].map(b=>b>127?b-256:b)}
  });
  for(const file of ['Schema','Validation','Database','Setup','Config','Bcrypt','CatalogService','Accounts']) vm.runInContext(fs.readFileSync(`src/${file}.gs`,'utf8'),c);
  const store=c.sheetsStore_(spreadsheet), now=()=>new Date().toISOString();
  c.initializeSchema_(store,uuid,now);
  const legacySchool=uuid(), legacyUser=uuid();
  store.append('Schools',[{id:legacySchool,school_code:'fictional-old',name:'Fictional old school',address:null,is_active:true,created_at:now()}]);
  store.append('Users',[{id:legacyUser,identity_provider_id:'fictional-legacy',role:'student',school_id:legacySchool,status:'blocked',created_at:now(),updated_at:now()}]);
  sheets.Users.cells[0]=sheets.Users.cells[0].slice(0,7);
  sheets.Users.cells[1]=sheets.Users.cells[1].slice(0,7);
  sheets.SchemaMeta.cells[1][1]='\u200b1';
  assert.throws(()=>c.accountLogin('any','fictional-password'),/SCHEMA_MIGRATION_REQUIRED/);
  c.migrateUsersSchema_();
  assert.equal(store.read('Users')[0].identity_provider_id,'fictional-legacy');
  c.bootstrapAdministrator_('admin','fictional-admin-password');
  const admin=c.accountLogin('admin','fictional-admin-password').token;
  const school=c.accountAction(admin,'createSchool',{name:'Fictional new school'});
  c.accountAction(admin,'createLibrarian',{login:'librarian',password:'fictional-librarian-password',first_name:'Imaginary',last_name:'Person',school_id:school.id});
  const lib=c.accountLogin('librarian','fictional-librarian-password').token;
  const book=c.accountAction(admin,'catalogCreate',{title:'Imaginary textbook',author:'Fictional author',subject:'Math',grade:7,language:'kk',publisher:'',publication_year:'',isbn:'',cover_url:''});
  assert.equal(c.accountAction(lib,'catalog',{}).length,1);
  assert.throws(()=>c.accountAction(lib,'catalogCreate',{}),/ACCESS_DENIED/);
  assert.match(c.accountAction(lib,'catalogQr',{id:book.id}).url,/\/exec\?book=/);
  const room=c.accountAction(lib,'createClassroom',{grade:7,letter:'A'});
  c.registerStudent({first_name:'Imaginary',last_name:'Pupil',school_id:school.id,classroom_id:room.id,login:'pupil',password:'fictional-pupil-password',password_confirmation:'fictional-pupil-password'});
  const studentToken=c.accountLogin('pupil','fictional-pupil-password').token;
  assert.equal(c.accountSession(studentToken).status,'pending');
  const dashboard=c.accountAction(lib,'dashboard',{});
  assert.equal(dashboard.classrooms.length,1);
  assert.equal(dashboard.students.length,1);
  const measure=JSON.parse(logs.at(-1));
  assert.equal(measure.storage.sheetInspect,5);
  assert.equal(measure.storage.sheetRead,5);
  assert.equal(measure.storage.rangeRead,10);
  assert.equal(measure.storage.readsByTable.Users,1);
  assert.equal(logs.at(-1).includes(lib),false);
  assert.equal(logs.at(-1).includes('fictional-pupil-password'),false);
  const student=c.accountAction(lib,'students',{})[0];
  c.accountAction(lib,'approveStudent',{student_id:student.id});
  assert.equal(c.accountSession(studentToken).status,'active');
  assert.equal(store.read('Users').filter(u=>u.login==='pupil').length,1);
  assert.equal(JSON.stringify(sheets.Users.cells).includes('fictional-pupil-password'),false);
  c.accountLogout(studentToken);
  assert.throws(()=>c.accountSession(studentToken),/AUTH_REQUIRED/);
  assert.equal(locked,false);
});
