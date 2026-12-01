'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const source=fs.readFileSync('src/RouterScripts.html','utf8').replace(/^<script>\s*/,'').replace(/\s*<\/script>\s*$/,'');

function router({params={},user=null,saved=null}={}){
  const history=[],rendered=[],session=new Map(),local=new Map(),raw=[];
  if(saved)session.set('smartkitap-return-route',JSON.stringify(saved));
  if(user)local.set('smartkitap-demo-session','fictional-token');
  const names=['login','register','catalog','book-create','book-edit','book-details','schools','school-create','librarians','librarian-create','classrooms','classroom-create','students','profile','qrRoute'];
  const A={user:null,token:'',viewEpoch:0,authEpoch:0,modules:{},chrome(){},t:x=>x,button:()=>({}),raw(method,args,ok){raw.push(method);ok(user);},resetSession(){this.user=null;this.token='';}};
  names.forEach(name=>A.modules[name]=route=>rendered.push({name,route}));
  const makeNode=()=>({children:[],appendChild(node){this.children.push(node);},replaceChildren(){this.children=[];}});
  const main=makeNode(),document={getElementById:()=>main,createElement:()=>makeNode()};
  let change;
  const google={script:{url:{getLocation:cb=>cb({parameter:params,parameters:Object.fromEntries(Object.entries(params).map(([k,v])=>[k,[v]]))})},history:{push:(state,p)=>history.push({type:'push',p}),replace:(state,p)=>history.push({type:'replace',p}),setChangeHandler:cb=>{change=cb;}}}};
  const window={SmartKitap:A,addEventListener(){},history:{}};
  vm.runInNewContext(source,{window,document,google,URLSearchParams,sessionStorage:{getItem:k=>session.get(k)||null,setItem:(k,v)=>session.set(k,v),removeItem:k=>session.delete(k)},localStorage:{getItem:k=>local.get(k)||null}});
  A.boot();return {A,history,rendered,session,raw,change,main};
}
const book='00000000-0000-4000-8000-000000000123';
test('anonymous direct route redirects to login and resumes after authentication',()=>{
  const x=router({params:{page:'book-details',id:book}});
  assert.equal(x.A.route.page,'login');assert.equal(x.history.at(-1).p.page,'login');
  x.A.user={role:'student',status:'active'};x.A.afterAuth();
  assert.equal(x.A.route.page,'book-details');assert.equal(x.A.route.id,book);
  assert.equal(x.session.has('smartkitap-return-route'),false);
});
test('QR links survive login and a reload of the login page',()=>{
  const first=router({params:{book:'fictional-qr'}});
  assert.equal(first.A.route.page,'login');
  const saved=JSON.parse(first.session.get('smartkitap-return-route'));
  const reloaded=router({params:{page:'login'},saved});
  reloaded.A.user={role:'student',status:'active'};reloaded.A.afterAuth();
  assert.equal(reloaded.A.route.page,'qr');assert.equal(reloaded.A.route.book,'fictional-qr');
});
test('history changes restore routes and role restrictions reject unauthorized pages',()=>{
  const x=router({params:{page:'catalog'},user:{role:'librarian',status:'active'}});
  assert.equal(x.A.route.page,'catalog');assert.deepEqual(x.raw,['accountSession']);
  x.A.navigate({page:'students'});assert.equal(x.history.at(-1).p.page,'students');
  x.change({location:{parameter:{page:'classrooms'},parameters:{page:['classrooms']}}});
  assert.equal(x.A.route.page,'classrooms');
  const n=x.rendered.length;x.A.navigate({page:'school-create'});assert.equal(x.rendered.length,n);
  assert.ok(x.main.children.length);
  x.A.navigate({page:'unknown'});assert.equal(x.A.route.page,'not-found');
});
test('pending students can see only their profile and retain QR destination',()=>{
  const x=router({params:{book:'qr-id'},user:{role:'student',status:'pending'}});
  assert.equal(x.A.route.page,'profile');assert.equal(JSON.parse(x.session.get('smartkitap-return-route')).book,'qr-id');
  const afterApproval=router({params:{page:'profile'},saved:JSON.parse(x.session.get('smartkitap-return-route')),user:{role:'student',status:'active'}});
  assert.equal(afterApproval.A.route.page,'qr');assert.equal(afterApproval.A.route.book,'qr-id');
});
test('every named route mounts its own view for an allowed role',()=>{
  const roles={login:null,register:null,catalog:'student','book-create':'administrator','book-edit':'administrator','book-details':'student',schools:'administrator','school-create':'administrator',librarians:'administrator','librarian-create':'administrator',classrooms:'librarian','classroom-create':'librarian',students:'librarian',profile:'student'};
  for(const [page,role] of Object.entries(roles)){
    const params={page};if(page==='book-edit'||page==='book-details')params.id=book;
    const x=router({params,user:role?{role,status:'active'}:null});
    assert.equal(x.A.route.page,page,page);assert.equal(x.rendered.at(-1).name,page,page);
  }
});

function coreFixture(){
  const core=fs.readFileSync('src/CoreScripts.html','utf8').replace(/^<script>\s*/,'').replace(/\s*<\/script>\s*$/,'');
  const pending=[],storage=new Map([['smartkitap-demo-session','fictional-token']]);
  const sheet={hidden:false,replaceChildren(){this.cleared=true;}};
  const document={documentElement:{lang:'kk'},addEventListener(){},querySelectorAll(){return[];},getElementById(id){return id==='label-sheet'?sheet:null;}};
  const run={withSuccessHandler(fn){this.ok=fn;return this;},withFailureHandler(fn){this.fail=fn;return this;},accountLogin(){pending.push({ok:this.ok,fail:this.fail});},accountAction(){pending.push({ok:this.ok,fail:this.fail});}};
  const window={addEventListener(){}};
  vm.runInNewContext(core,{window,document,google:{script:{run}},localStorage:{getItem:k=>storage.get(k)||null,setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)}});
  return {A:window.SmartKitap,pending,storage,sheet};
}
test('duplicate submissions are suppressed across page navigation',()=>{
  const f=coreFixture(),A=f.A;let errors=0;A.user={role:'administrator',status:'active'};A.route={page:'school-create'};
  A.raw('accountAction',['fake','createSchool',{name:'Fictional'}],()=>{},()=>errors++);
  A.viewEpoch++;A.raw('accountAction',['fake','createSchool',{name:'Fictional'}],()=>{},()=>errors++);
  assert.equal(f.pending.length,1);assert.equal(errors,1);f.pending[0].ok({});
  A.raw('accountAction',['fake','createSchool',{name:'Fictional'}],()=>{},()=>errors++);assert.equal(f.pending.length,2);
});
test('stale responses cannot restore a previous account or leak its data',()=>{
  const f=coreFixture(),A=f.A;let delivered=false;A.user={role:'librarian',status:'active'};A.route={page:'students'};A.cache.students=['private'];
  A.raw('accountAction',['fictional-token','students',{}],()=>{delivered=true;},()=>{});
  A.resetSession();A.user={role:'student',status:'active'};A.route={page:'catalog'};f.pending[0].ok(['private']);
  assert.equal(delivered,false);assert.equal(A.cache.students,undefined);assert.equal(f.sheet.cleared,true);assert.equal(f.storage.has('smartkitap-demo-session'),false);
});
test('a write completed after navigation invalidates and reloads its affected list',()=>{
  const f=coreFixture(),A=f.A;let refreshed=false;A.user={role:'administrator',status:'active'};A.route={page:'school-create'};A.cache.schools=['old'];
  A.navigate=(route,opts)=>{assert.equal(route.page,'schools');assert.equal(opts.noHistory,true);refreshed=true;};
  A.raw('accountAction',['fictional-token','createSchool',{}],()=>{},()=>{});A.viewEpoch++;A.route={page:'schools'};f.pending[0].ok({});
  assert.equal(A.cache.schools,undefined);assert.equal(refreshed,true);
});
