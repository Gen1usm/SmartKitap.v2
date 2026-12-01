// Local browser fixture: no network, no real account, and no spreadsheet access.
(() => {
  'use strict';
  const school='00000000-0000-4000-8000-000000000001', bookId='00000000-0000-4000-8000-000000000002', studentId='00000000-0000-4000-8000-000000000003';
  const initial={schools:[{id:school,name:'Fictional school',is_active:true}],librarians:[{id:'fictional-lib',first_name:'Imaginary',last_name:'Librarian',login:'lib',school_id:school,status:'active'}],classrooms:[{id:'class-one',grade:7,letter:'A'}],students:[{id:studentId,first_name:'Imaginary',last_name:'Student',classroom_id:'class-one',status:'pending'}],books:[{id:bookId,edition_code:'edition',qr_identifier:'qr-fictional',title:'Fictional Algebra',author:'Imaginary Author',subject:'Math',grade:9,language:'kk',publisher:'',publication_year:null,isbn:'',cover_url:''}]};
  const db=JSON.parse(sessionStorage.getItem('test-fixture-db')||'null')||initial;
  const save=()=>sessionStorage.setItem('test-fixture-db',JSON.stringify(db));
  window.testCalls=[];
  const locationObject=()=>{const url=new URL(location.href),parameter={},parameters={};url.searchParams.forEach((value,key)=>{(parameters[key]||=[]).push(value);if(!(key in parameter))parameter[key]=value;});return {parameter,parameters,hash:url.hash.slice(1)};};
  let listener;
  const historyApi={push:(state,params)=>history.pushState(state,'','?'+new URLSearchParams(params)),replace:(state,params)=>history.replaceState(state,'','?'+new URLSearchParams(params)),setChangeHandler:handler=>{listener=handler;}};
  window.addEventListener('popstate',()=>{if(listener)listener({state:history.state,location:locationObject()});});
  function role(token){const name=String(token||'').replace('fake-','');return {admin:'administrator',lib:'librarian',student:'student',pending:'student'}[name];}
  const run={
    withSuccessHandler(fn){this.ok=fn;return this;},withFailureHandler(fn){this.fail=fn;return this;},
    accountLogin(login,password){window.testCalls.push(['accountLogin']);const ok=this.ok,fail=this.fail;queueMicrotask(()=>password==='fictional'&&role('fake-'+login)?ok({token:'fake-'+login,role:role('fake-'+login),status:login==='pending'?'pending':'active'}):fail(new Error('LOGIN_FAILED')));},
    accountSession(token){window.testCalls.push(['accountSession']);const ok=this.ok,fail=this.fail;queueMicrotask(()=>role(token)?ok({role:role(token),status:token==='fake-pending'?'pending':'active'}):fail(new Error('AUTH_REQUIRED')));},
    accountLogout(){window.testCalls.push(['accountLogout']);const ok=this.ok;queueMicrotask(ok);},
    registrationOptions(id){window.testCalls.push(['registrationOptions']);const ok=this.ok;queueMicrotask(()=>ok({schools:db.schools,classrooms:id?db.classrooms:[]}));},
    registerStudent(){window.testCalls.push(['registerStudent']);const ok=this.ok;queueMicrotask(()=>ok({status:'pending'}));},
    accountAction(token,action,data){
      window.testCalls.push(['accountAction',action]);const ok=this.ok,fail=this.fail;data=data||{};const r=role(token);
      try{
        if(!r)throw new Error('AUTH_REQUIRED');
        if(token==='fake-pending'&&action!=='profile')throw new Error('ACCESS_DENIED');
        let result;
        if(action==='catalog')result=db.books.map(x=>({...x}));
        else if(action==='catalogBook'){result=db.books.find(x=>x.id===data.id);if(!result)throw new Error('BOOK_NOT_FOUND');result={...result};}
        else if(action==='catalogByQr'){result=db.books.find(x=>x.qr_identifier===data.qr);if(!result)throw new Error('BOOK_NOT_FOUND');result={...result};}
        else if(action==='catalogQr'){if(!['administrator','librarian'].includes(r))throw new Error('ACCESS_DENIED');const book=db.books.find(x=>x.id===data.id);result={url:'https://script.google.com/macros/s/fake/exec?book='+encodeURIComponent(book.qr_identifier)};}
        else if(action==='catalogCreate'){if(r!=='administrator')throw new Error('ACCESS_DENIED');result={...data,id:'00000000-0000-4000-8000-000000000004',qr_identifier:'new-qr',edition_code:'new-edition',grade:Number(data.grade)};db.books.push(result);save();}
        else if(action==='catalogUpdate'){if(r!=='administrator')throw new Error('ACCESS_DENIED');const i=db.books.findIndex(x=>x.id===data.id);db.books[i]={...db.books[i],...data,grade:Number(data.grade)};result={...db.books[i]};save();}
        else if(action==='schools'){if(r!=='administrator')throw new Error('ACCESS_DENIED');result=db.schools.map(x=>({...x}));}
        else if(action==='librarians'){if(r!=='administrator')throw new Error('ACCESS_DENIED');result=db.librarians.map(x=>({...x}));}
        else if(action==='dashboard'){if(r==='administrator')result={schools:db.schools.map(x=>({...x})),librarians:db.librarians.map(x=>({...x}))};else if(r==='librarian')result={classrooms:db.classrooms.map(x=>({...x})),students:db.students.map(x=>({...x}))};else throw new Error('ACCESS_DENIED');}
        else if(action==='createSchool'){result={id:'new-school',name:data.name,is_active:true};db.schools.push(result);save();}
        else if(action==='createLibrarian'){result={id:'new-lib',role:'librarian',status:'active'};const {password,...safe}=data;db.librarians.push({...result,...safe});save();}
        else if(action==='librarianStatus'){db.librarians.find(x=>x.id===data.user_id).status=data.status;result={status:data.status};save();}
        else if(action==='classrooms')result=db.classrooms.map(x=>({...x}));
        else if(action==='createClassroom'){result={id:'class-two',grade:Number(data.grade),letter:data.letter,is_active:true};db.classrooms.push(result);save();}
        else if(action==='students')result=db.students.map(x=>({...x}));
        else if(['approveStudent','rejectStudent','blockStudent'].includes(action)){const student=db.students.find(x=>x.id===data.student_id);student.status=action==='approveStudent'?'active':'blocked';result={status:student.status};save();}
        else throw new Error('ACCESS_DENIED');
        if(window.testHold===action){window.testRelease=()=>ok(result);return;}
        queueMicrotask(()=>ok(result));
      }catch(error){queueMicrotask(()=>fail(error));}
    }
  };
  window.google={script:{url:{getLocation:cb=>queueMicrotask(()=>cb(locationObject()) )},history:historyApi,run}};
})();
