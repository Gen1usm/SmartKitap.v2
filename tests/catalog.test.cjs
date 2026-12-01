'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const crypto = require('node:crypto');
const decode = require('./vendor/jsQR.js');
const {memoryStore} = require('./memory-store.cjs');

function fixture() {
  let n=100, base='https://script.google.com/macros/s/fictional_deployment/exec';
  const id=k=>`00000000-0000-4000-8000-${String(k).padStart(12,'0')}`;
  const next=()=>id(++n), secret='a'.repeat(64), propsMap=new Map([['DEMO_SESSION_SECRET',secret]]);
  const props={getProperty:k=>propsMap.get(k)||null,setProperty:(k,v)=>propsMap.set(k,v),deleteProperty:k=>propsMap.delete(k)};
  const context=vm.createContext({PropertiesService:{getScriptProperties:()=>props},ScriptApp:{getService:()=>({getUrl:()=>base})},Utilities:{computeHmacSha256Signature:(s,key)=>[...crypto.createHmac('sha256',key).update(s).digest()]}});
  for(const f of ['Schema','Validation','Database','Setup','CatalogService','Accounts'])vm.runInContext(fs.readFileSync(`src/${f}.gs`,'utf8'),context);
  const store=memoryStore(),now=()=> '2026-12-01T00:00:00.000Z'; context.initializeSchema_(store,next,now);
  const school=id(1);
  store.append('Schools',[{id:school,name:'Fictional school',is_active:true}]);
  const roles=[['admin','administrator','active',null],['lib','librarian','active',school],['student','student','active',school],['pending','student','pending',school],['blocked','student','blocked',school]];
  const tokens={};
  roles.forEach(([name,role,status,schoolId],i)=>{const uid=id(i+2),token=(i+1).toString(16).repeat(64);tokens[name]=token;store.append('Users',[{id:uid,role,status,school_id:schoolId}]);propsMap.set('DEMO_SESSION_'+crypto.createHmac('sha256',secret).update(token).digest('hex'),uid);if(role==='student')store.append('Students',[{id:id(i+20),user_id:uid,school_id:school,status:status==='active'?'active':'pending'}]);});
  const call=(role,action,data={})=>context.accounts_(context.repository_(store,fn=>fn(),true),props,next,now).action(tokens[role],action,data);
  return {call,store,context,propsMap,setBase:value=>{base=value;}};
}
const input={title:'Fictional Algebra',author:'Imaginary Author',subject:'Mathematics',grade:9,language:'kk',publisher:'Fictional',publication_year:2020,isbn:'',cover_url:'https://example.test/cover.png'};

test('administrator creates and edits an edition while identifiers remain stable',()=>{
  const f=fixture(), created=f.call('admin','catalogCreate',input);
  assert.match(created.id,/^[a-f0-9-]{36}$/);assert.match(created.qr_identifier,/^[a-f0-9-]{36}$/);
  assert.notEqual(created.id,created.qr_identifier);
  const edited=f.call('admin','catalogUpdate',{...input,id:created.id,title:'Changed',qr_identifier:'forged',edition_code:'forged'});
  assert.equal(edited.title,'Changed'); assert.equal(edited.qr_identifier,created.qr_identifier); assert.equal(edited.edition_code,created.edition_code); assert.equal(edited.created_at,created.created_at);
  assert.equal(f.call('lib','catalog',{}).length,1);
  assert.equal(f.call('student','catalogBook',{id:created.id}).title,'Changed');
  assert.equal(f.call('student','catalogByQr',{qr:created.qr_identifier}).id,created.id);
  assert.throws(()=>f.call('student','catalogByQr',{qr:'unknown'}),/BOOK_NOT_FOUND/);
  assert.throws(()=>f.call('student','catalogByQr',{qr:'<invalid>'}),/BOOK_NOT_FOUND/);
});
test('validates fields and HTTPS covers, and enforces unique identifiers',()=>{
  const f=fixture();
  for(const invalid of [{...input,title:' '},{...input,author:''},{...input,subject:''},{...input,grade:13},{...input,language:''}]) assert.throws(()=>f.call('admin','catalogCreate',invalid),/INVALID_BOOK/);
  for(const cover of ['javascript:alert(1)','http://example.test/a','https://example.test@evil.test/a','https://example.test/with space','https://bad..example/a','https://-bad.example/a','https://example.test:99999/a'])assert.throws(()=>f.call('admin','catalogCreate',{...input,cover_url:cover}),/INVALID_COVER/);
  const a=f.call('admin','catalogCreate',input), b=f.call('admin','catalogCreate',input);
  assert.notEqual(a.id,b.id);assert.notEqual(a.edition_code,b.edition_code);assert.notEqual(a.qr_identifier,b.qr_identifier);
  const db=f.context.repository_(f.store,fn=>fn());
  assert.throws(()=>db.insert('Books',{...a,id:'00000000-0000-4000-8000-000000009999'}),/Duplicate unique key/);
});
test('roles and status guard catalog writes, lookup, and QR printing',()=>{
  const f=fixture(),book=f.call('admin','catalogCreate',input);
  for(const role of ['lib','student']) { assert.throws(()=>f.call(role,'catalogCreate',input),/ACCESS_DENIED/); assert.throws(()=>f.call(role,'catalogUpdate',{...input,id:book.id}),/ACCESS_DENIED/); }
  assert.throws(()=>f.call('student','catalogQr',{id:book.id}),/ACCESS_DENIED/);
  for(const role of ['pending','blocked']) for(const action of ['catalog','catalogByQr','catalogQr','catalogCreate']) assert.throws(()=>f.call(role,action,{...input,id:book.id,qr:book.qr_identifier}),/ACCESS_DENIED|AUTH_REQUIRED/);
  assert.match(f.call('lib','catalogQr',{id:book.id}).url,/\/exec\?book=/);
  assert.throws(()=>f.call('lib','catalogQr',{id:'00000000-0000-4000-8000-000000009999'}),/BOOK_NOT_FOUND/);
});
test('QR link uses only the permanent Apps Script deployment URL',()=>{
  const f=fixture(),book=f.call('admin','catalogCreate',input);
  const url=f.call('admin','catalogQr',{id:book.id}).url;
  assert.equal(url,'https://script.google.com/macros/s/fictional_deployment/exec?book='+book.qr_identifier);
  for(const bad of ['https://script.google.com/macros/s/id/dev','https://evil.example/exec','https://script.google.com/macros/s/id/exec?x=1']) { f.setBase(bad);assert.throws(()=>f.call('admin','catalogQr',{id:book.id}),/APP_URL_NOT_CONFIGURED/); }
  f.propsMap.set('APP_EXEC_URL','https://script.google.com/macros/s/fake/exec');assert.match(f.call('admin','catalogQr',{id:book.id}).url,/\/fake\/exec\?book=/);
});
test('existing opaque identifiers are URL-encoded and still resolve',()=>{
  const f=fixture(),book=f.call('admin','catalogCreate',input);
  f.store.sheets.Books.rows[0].qr_identifier='fictional /# оқу';
  const qr=f.call('admin','catalogQr',{id:book.id}).url;
  assert.equal(new URL(qr).searchParams.get('book'),'fictional /# оқу');
  assert.equal(f.call('student','catalogByQr',{qr:'fictional /# оқу'}).id,book.id);
});
test('ambiguous existing QR identifiers cannot resolve or be printed',()=>{
  const f=fixture(),book=f.call('admin','catalogCreate',input),other=f.call('admin','catalogCreate',input);
  f.store.sheets.Books.rows[1].qr_identifier=book.qr_identifier;
  assert.throws(()=>f.call('student','catalogByQr',{qr:book.qr_identifier}),/BOOK_NOT_FOUND/);
  assert.throws(()=>f.call('lib','catalogQr',{id:other.id}),/INVALID_QR/);
});
test('QR generated by the bundled library decodes to the exact edition URL',()=>{
  const f=fixture(),book=f.call('admin','catalogCreate',input),url=f.call('admin','catalogQr',{id:book.id}).url;
  const source=fs.readFileSync('src/Qrcode.html','utf8').replace(/^<script>\s*/,'').replace(/\s*<\/script>\s*$/,'');
  const context=vm.createContext({}); vm.runInContext(source,context);
  const qr=context.qrcode(0,'M');qr.addData(url,'Byte');qr.make();
  const scale=6,quiet=4,count=qr.getModuleCount(),size=(count+quiet*2)*scale,pixels=new Uint8ClampedArray(size*size*4);pixels.fill(255);
  for(let r=0;r<count;r++)for(let col=0;col<count;col++)if(qr.isDark(r,col))for(let y=0;y<scale;y++)for(let x=0;x<scale;x++){const i=(((r+quiet)*scale+y)*size+(col+quiet)*scale+x)*4;pixels[i]=pixels[i+1]=pixels[i+2]=0;}
  const decoded=decode(pixels,size,size);assert.ok(decoded);assert.equal(decoded.data,url);
});
test('catalog loads Books once rather than once per edition',()=>{
  const f=fixture(); for(let i=0;i<10;i++)f.call('admin','catalogCreate',{...input,title:'Book '+i});
  const original=f.store.read, reads={};f.store.read=name=>{reads[name]=(reads[name]||0)+1;return original(name);};
  assert.equal(f.call('lib','catalog',{}).length,10);assert.equal(reads.Books,1);assert.equal(reads.Users,1);
});
