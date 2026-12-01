/** Mutating calls run under the script lock; each request has its own repository. */
function accounts_(db, props, uuid, now) {
  function secret() {
    var value = props.getProperty('DEMO_SESSION_SECRET');
    if (!value || !/^[a-f0-9]{64}$/.test(value)) throw new Error('AUTH_NOT_CONFIGURED');
    return value;
  }
  function hex(bytes) { return bytes.map(function(b) { return ('0' + (b & 255).toString(16)).slice(-2); }).join(''); }
  function nextBytes(purpose) {
    var counter = Number(props.getProperty('DEMO_SESSION_COUNTER') || '0') + 1;
    if (!Number.isSafeInteger(counter) || counter <= 0) throw new Error('AUTH_NOT_CONFIGURED');
    props.setProperty('DEMO_SESSION_COUNTER', String(counter));
    return Utilities.computeHmacSha256Signature(purpose + ':' + counter, secret());
  }
  function hashPassword(password) {
    if (typeof password !== 'string' || password.length < 8 || Utilities.newBlob(password).getBytes().length > 72) throw new Error('INVALID_PASSWORD');
    // HMAC-SHA-256 is used as a PRF with a locally generated 256-bit secret and
    // a persisted counter. Domain separation and the script lock keep salts
    // distinct from tokens and from concurrent requests.
    bcrypt.setRandomFallback(function(length) {
      if (length !== 16) throw new Error('RANDOM_UNAVAILABLE');
      return nextBytes('bcrypt-salt').slice(0, length).map(function(b) { return b & 255; });
    });
    return bcrypt.hashSync(password, 10);
  }
  function loginName(value) {
    if (typeof value !== 'string' || !/^[a-z0-9_.-]{3,40}$/.test(value)) throw new Error('INVALID_LOGIN');
    return value;
  }
  function name(value) {
    if (typeof value !== 'string' || !value.trim() || value.trim().length > 80 || /[\u0000-\u001f\u007f]/.test(value)) throw new Error('INVALID_NAME');
    return value.trim();
  }
  function sessionKey(token) { return 'DEMO_SESSION_' + hex(Utilities.computeHmacSha256Signature(token, secret())); }
  function userForToken(token) {
    if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) throw new Error('AUTH_REQUIRED');
    var id = props.getProperty(sessionKey(token));
    var user = id && db.findById('Users', id);
    if (!user || ['administrator','librarian','student'].indexOf(user.role) < 0 || ['active','pending'].indexOf(user.status) < 0 || (user.status === 'pending' && user.role !== 'student')) throw new Error('AUTH_REQUIRED');
    if ((user.role === 'administrator') !== (user.school_id === null)) throw new Error('AUTH_REQUIRED');
    if (user.school_id) { var school = db.findById('Schools', user.school_id); if (!school || !school.is_active) throw new Error('AUTH_REQUIRED'); }
    if (user.role === 'student') {
      var students = db.find('Students', {user_id:user.id});
      if (students.length !== 1 || students[0].school_id !== user.school_id || (user.status === 'active' && students[0].status !== 'active') || (user.status === 'pending' && ['pending','active'].indexOf(students[0].status) < 0)) throw new Error('AUTH_REQUIRED');
    }
    return user;
  }
  function principal(token, role) {
    var user = userForToken(token);
    if (user.status !== 'active' || role && user.role !== role) throw new Error('ACCESS_DENIED');
    return user;
  }
  function summary(u) { return {id:u.id, role:u.role, status:u.status}; }
  function newUser(data, role, schoolId, status) {
    var login = loginName(data.login);
    if (db.find('Users', {login:login}).length) throw new Error('LOGIN_TAKEN');
    var time = now();
    return db.insert('Users', {id:uuid(), login:login, password_hash:hashPassword(data.password), role:role, school_id:schoolId, status:status, created_at:time, updated_at:time, first_name:role === 'librarian' ? name(data.first_name) : null, last_name:role === 'librarian' ? name(data.last_name) : null});
  }
  function targetStudent(actor, id) {
    var student = db.findById('Students', id);
    if (!student || student.school_id !== actor.school_id || !student.user_id) throw new Error('ACCESS_DENIED');
    var user = db.findById('Users', student.user_id);
    if (!user || user.role !== 'student' || user.school_id !== actor.school_id) throw new Error('ACCESS_DENIED');
    return {student:student,user:user};
  }
  function schoolsList() { return db.all('Schools').map(function(s) { return {id:s.id,name:s.name,is_active:s.is_active}; }); }
  function librariansList() { return db.find('Users',{role:'librarian'}).map(function(x) { return {id:x.id,first_name:x.first_name,last_name:x.last_name,school_id:x.school_id,login:x.login,status:x.status}; }); }
  function classroomsList(user) { return db.find('Classrooms',{school_id:user.school_id}).map(function(c) { return {id:c.id,grade:c.grade,letter:c.letter,is_active:c.is_active}; }); }
  function studentsList(user) {
    var users = new Map(), duplicates = new Set();
    db.all('Users').forEach(function(entry) { if (users.has(entry.id)) duplicates.add(entry.id); else users.set(entry.id,entry); });
    return db.find('Students',{school_id:user.school_id}).map(function(s) {
      if (s.user_id && duplicates.has(s.user_id)) throw new Error('Duplicate ID');
      var studentUser = s.user_id && users.get(s.user_id);
      return {id:s.id,first_name:s.first_name,last_name:s.last_name,classroom_id:s.classroom_id,status:studentUser ? studentUser.status : s.status};
    });
  }
  return {
    bootstrap: function(data) {
      if (db.find('Users', {role:'administrator'}).length) throw new Error('ADMIN_EXISTS');
      return summary(newUser(data, 'administrator', null, 'active'));
    },
    login: function(login, password) {
      var users = typeof login === 'string' && /^[a-z0-9_.-]{3,40}$/.test(login) ? db.find('Users', {login:login}) : [];
      var u = users.length === 1 ? users[0] : null;
      var key = 'AUTH_FAILURE_' + (u ? hex(Utilities.computeHmacSha256Signature(u.id, secret())) : 'UNKNOWN');
      var current = Date.parse(now()), failure;
      try { failure = JSON.parse(props.getProperty(key) || 'null'); } catch (_) { failure = null; }
      if (!failure || failure.until <= current) failure = {count:0,until:current + 15*60*1000};
      if (failure.count >= 5) throw new Error('LOGIN_FAILED');
      var ok = u && ['active','pending'].indexOf(u.status) >= 0 && (u.status !== 'pending' || u.role === 'student') && typeof password === 'string' && Utilities.newBlob(password).getBytes().length <= 72 && u.password_hash;
      if (ok) { try { ok = bcrypt.compareSync(password, u.password_hash); } catch (_) { ok = false; } }
      if (!ok) { failure.count++; props.setProperty(key, JSON.stringify(failure)); throw new Error('LOGIN_FAILED'); }
      var token = hex(nextBytes('session-token'));
      props.setProperty(sessionKey(token), u.id);
      try { var result = userForToken(token); } catch (e) { props.deleteProperty(sessionKey(token)); throw new Error('LOGIN_FAILED'); }
      props.deleteProperty(key);
      return {token:token,role:result.role,status:result.status};
    },
    session: function(token) { return summary(userForToken(token)); },
    logout: function(token) { if (typeof token === 'string' && /^[a-f0-9]{64}$/.test(token)) props.deleteProperty(sessionKey(token)); },
    options: function(schoolId) {
      var school = schoolId && db.findById('Schools',schoolId);
      return {schools:db.all('Schools').filter(function(s) { return s.is_active; }).map(function(s) { return {id:s.id,name:s.name}; }), classrooms:school && school.is_active ? db.find('Classrooms',{school_id:schoolId}).filter(function(c) { return c.is_active; }).map(function(c) { return {id:c.id,grade:c.grade,letter:c.letter}; }) : []};
    },
    register: function(data) {
      var school = db.findById('Schools', data.school_id), classroom = db.findById('Classrooms', data.classroom_id);
      if (!school || !school.is_active || !classroom || !classroom.is_active || classroom.school_id !== school.id) throw new Error('INVALID_CLASS');
      var first = name(data.first_name), last = name(data.last_name);
      if (data.password !== data.password_confirmation) throw new Error('PASSWORD_MISMATCH');
      var user = newUser(data, 'student', school.id, 'pending');
      try {
        if (typeof SpreadsheetApp !== 'undefined') SpreadsheetApp.flush();
        db.insert('Students', {id:uuid(),user_id:user.id,school_id:school.id,classroom_id:classroom.id,first_name:first,last_name:last,status:'pending',created_at:now()});
      }
      catch (e) { try { db.update('Users',user.id,{status:'blocked',updated_at:now()}); } catch (_) {} throw e; }
      return {status:'pending'};
    },
    action: function(token, action, data) {
      data = data || {};
      var u = userForToken(token);
      if (action === 'profile') return summary(u);
      if (u.status !== 'active') throw new Error('ACCESS_DENIED');
      if (['catalog','catalogBook','catalogByQr','catalogQr','catalogCreate','catalogUpdate'].indexOf(action) >= 0) return catalogAction_(db,u,action,data,uuid,now,catalogAppUrl_);
      if (u.role === 'administrator') {
        if (action === 'dashboard') return {schools:schoolsList(),librarians:librariansList()};
        if (action === 'schools') return schoolsList();
        if (action === 'createSchool') { var id = uuid(); return db.insert('Schools',{id:id,school_code:id,name:name(data.name),address:null,is_active:true,created_at:now()}); }
        if (action === 'librarians') return librariansList();
        if (action === 'createLibrarian') { var s = db.findById('Schools',data.school_id); if (!s || !s.is_active) throw new Error('INVALID_SCHOOL'); return summary(newUser(data,'librarian',s.id,'active')); }
        if (action === 'librarianStatus') { var librarian = db.findById('Users',data.user_id); if (!librarian || librarian.role !== 'librarian' || ['active','blocked'].indexOf(data.status) < 0) throw new Error('ACCESS_DENIED'); db.update('Users',librarian.id,{status:data.status,updated_at:now()}); return {status:data.status}; }
      }
      if (u.role === 'librarian') {
        if (action === 'dashboard') return {classrooms:classroomsList(u),students:studentsList(u)};
        if (action === 'classrooms') return classroomsList(u);
        if (action === 'createClassroom') {
          var grade = Number(data.grade), letter = name(data.letter);
          if (!Number.isInteger(grade) || grade < 1 || grade > 12 || letter.length > 10) throw new Error('INVALID_CLASS');
          var years = db.find('AcademicYears',{school_id:u.school_id,status:'active'}), year = years[0];
          if (!year) { var y = Number(now().slice(0,4)), yearId = uuid(); year = db.insert('AcademicYears',{id:yearId,school_id:u.school_id,name:String(y)+'-'+yearId,start_date:y+'-01-01',end_date:y+'-12-31',default_due_date:y+'-12-31',status:'active'}); }
          if (typeof SpreadsheetApp !== 'undefined') SpreadsheetApp.flush();
          return db.insert('Classrooms',{id:uuid(),school_id:u.school_id,academic_year_id:year.id,grade:grade,letter:letter,is_active:true});
        }
        if (action === 'students') return studentsList(u);
        if (['approveStudent','rejectStudent','blockStudent'].indexOf(action) >= 0) {
          var target = targetStudent(u,data.student_id), approved = action === 'approveStudent';
          if ((action === 'approveStudent' || action === 'rejectStudent') && target.user.status !== 'pending') throw new Error('ACCESS_DENIED');
          if (approved) { db.update('Students',target.student.id,{status:'active'}); db.update('Users',target.user.id,{status:'active',updated_at:now()}); }
          else { db.update('Users',target.user.id,{status:'blocked',updated_at:now()}); db.update('Students',target.student.id,{status:'inactive'}); }
          return {status:approved ? 'active' : 'blocked'};
        }
      }
      throw new Error('ACCESS_DENIED');
    }
  };
}

function withAccounts_(operation, readOnly, operationName) {
  var started = Date.now(), counts = {sheetInspect:0,sheetRead:0,sheetAppend:0,sheetReplace:0,rangeRead:0,rangeWrite:0,propertyGet:0,propertySet:0,propertyDelete:0,readsByTable:{}};
  var outcome = 'error';
  function run() {
    counts.propertyGet++; // spreadsheetId_ reads a single Script Property.
    var raw = sheetsStore_(SpreadsheetApp.openById(spreadsheetId_()), counts);
    var validated = Object.create(null);
    function validate(name) {
      if (validated[name]) return;
      if (!Object.prototype.hasOwnProperty.call(SCHEMA_TABLES_, name)) throw new Error('Unknown sheet');
      counts.sheetInspect++;
      var info = raw.inspect(name), expected = SCHEMA_TABLES_[name];
      if (!info.exists || info.empty || info.headers.length !== expected.length || expected.some(function(header, i) { return info.headers[i] !== header; })) throw new Error('SCHEMA_MIGRATION_REQUIRED');
      validated[name] = true;
    }
    var store = {
      read: function(name) { validate(name); counts.sheetRead++; counts.readsByTable[name] = (counts.readsByTable[name] || 0) + 1; return raw.read(name); },
      append: function(name, rows) { validate(name); counts.sheetAppend++; return raw.append(name, rows); },
      replace: function(name, id, row) { validate(name); counts.sheetReplace++; return raw.replace(name, id, row); }
    };
    var meta = store.read('SchemaMeta');
    if (meta.length !== 1 || meta[0].version !== SCHEMA_VERSION_) throw new Error('SCHEMA_MIGRATION_REQUIRED');
    var properties = PropertiesService.getScriptProperties();
    var measuredProperties = {
      getProperty: function(key) { counts.propertyGet++; return properties.getProperty(key); },
      setProperty: function(key, value) { counts.propertySet++; return properties.setProperty(key, value); },
      deleteProperty: function(key) { counts.propertyDelete++; return properties.deleteProperty(key); }
    };
    var db = repository_(store, function(fn) { return fn(); }, true);
    return operation(accounts_(db, measuredProperties, function() { return Utilities.getUuid(); }, function() { return new Date().toISOString(); }));
  }
  try {
    var result = readOnly ? run() : withScriptLock_(run);
    outcome = 'ok';
    return result;
  } finally {
    // Only fixed labels, aggregate counts and duration are logged; never arguments or errors.
    try { console.info(JSON.stringify({event:'accounts_performance',operation:operationName || 'unknown',outcome:outcome,elapsedMs:Date.now()-started,storage:counts})); } catch (_) {}
  }
}
function bootstrapAdministrator_(login, password) { return withAccounts_(function(s) { return s.bootstrap({login:login,password:password}); }, false, 'bootstrap'); }
function accountLogin(login, password) { return withAccounts_(function(s) { return s.login(login,password); }, false, 'login'); }
function accountSession(token) { return withAccounts_(function(s) { return s.session(token); }, true, 'session'); }
function accountLogout(token) { return withAccounts_(function(s) { return s.logout(token); }, false, 'logout'); }
function registrationOptions(schoolId) { return withAccounts_(function(s) { return s.options(schoolId); }, true, 'registrationOptions'); }
function registerStudent(data) { return withAccounts_(function(s) { return s.register(data); }, false, 'registerStudent'); }
function accountAction(token, action, data) {
  var readActions = ['profile','dashboard','schools','librarians','classrooms','students','catalog','catalogBook','catalogByQr','catalogQr'];
  var writeActions = ['createSchool','createLibrarian','librarianStatus','createClassroom','approveStudent','rejectStudent','blockStudent','catalogCreate','catalogUpdate'];
  var known = readActions.concat(writeActions).indexOf(action) >= 0;
  return withAccounts_(function(s) { return s.action(token,action,data); }, readActions.indexOf(action) >= 0, known ? 'action.' + action : 'action.unknown');
}
