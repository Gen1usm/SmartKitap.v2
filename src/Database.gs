/** Sheets adapter. All values are stored in plain-text formatted cells. */
function sheetsStore_(spreadsheet, metrics) {
  function measured(name) { if (metrics) metrics[name] = (metrics[name] || 0) + 1; }
  function sheet(name) { var s = spreadsheet.getSheetByName(name); if (!s) throw new Error('Missing sheet: ' + name); return s; }
  function columns(name) { if (!Object.prototype.hasOwnProperty.call(SCHEMA_TABLES_, name)) throw new Error('Unknown sheet'); return SCHEMA_TABLES_[name]; }
  function encode(value) {
    if (value === null || value === undefined) return '';
    var text = String(value);
    // An invisible sentinel keeps every value literal, including leading =, +, - and @.
    return text ? '\u200b' + text : '';
  }
  return {
    inspect: function(name) {
      var s = spreadsheet.getSheetByName(name);
      if (!s) return { exists: false, empty: true, headers: [] };
      var lastRow = s.getLastRow(), lastCol = s.getLastColumn();
      if (!lastRow && !lastCol) return { exists: true, empty: true, headers: [] };
      measured('rangeRead');
      return { exists: true, empty: false, headers: s.getRange(1, 1, 1, Math.max(lastCol, 1)).getDisplayValues()[0] };
    },
    create: function(name) { spreadsheet.insertSheet(name); },
    setHeaders: function(name, headers) { var s = sheet(name); measured('rangeWrite'); s.getRange(1, 1, 1, headers.length).setNumberFormat('@').setValues([headers]); },
    read: function(name) {
      var s = sheet(name), cols = columns(name), n = s.getLastRow() - 1;
      if (n <= 0) return [];
      measured('rangeRead');
      return s.getRange(2, 1, n, cols.length).getDisplayValues().map(function(row) {
        var record = {};
        cols.forEach(function(c, i) { record[c] = decodeCell_(name, c, row[i]); });
        return record;
      });
    },
    append: function(name, records) {
      if (!records.length) return;
      var s = sheet(name), cols = columns(name), values = records.map(function(r) { return cols.map(function(c) { return encode(r[c]); }); });
      measured('rangeWrite');
      s.getRange(s.getLastRow() + 1, 1, values.length, cols.length).setNumberFormat('@').setValues(values);
    },
    replace: function(name, id, record) {
      var s = sheet(name), cols = columns(name), n = s.getLastRow() - 1;
      if (n < 1) throw new Error('Record not found');
      measured('rangeRead');
      var ids = s.getRange(2, 1, n, 1).getDisplayValues();
      var matches = []; ids.forEach(function(row, i) { if (normalizeUuid_(decodeCell_(name, 'id', row[0])) === normalizeUuid_(id)) matches.push(i + 2); });
      if (matches.length !== 1) throw new Error('Record missing or duplicate ID');
      measured('rangeWrite');
      s.getRange(matches[0], 1, 1, cols.length).setNumberFormat('@').setValues([cols.map(function(c) { return encode(record[c]); })]);
    }
  };
}

function database_() {
  return repository_(sheetsStore_(SpreadsheetApp.openById(spreadsheetId_())), withScriptLock_, true);
}

// Explicit editable fields; identifiers and historical links remain immutable.
var EDITABLE_FIELDS_ = {
  Schools: ['name','address','is_active'], Classrooms: ['is_active'],
  Users: ['status','updated_at'], Students: ['first_name','last_name','status'],
  AcademicYears: ['name','start_date','end_date','default_due_date','status'],
  Books: ['title','author','subject','grade','language','publisher','publication_year','isbn','cover_url'],
  BookCopies: ['condition','inventory_status','updated_at'],
  LoanRequests: ['status','reviewed_at','reviewed_by'], LoanRequestItems: ['status','note'],
  Loans: ['due_date','returned_at','condition_after','status','returned_by'],
  LostReports: ['description','status','resolved_at','resolved_by'], AuditLogs: [],
  Operations: ['result_ids','stage','updated_at']
};
/** Internal repository: callers must authorize operations before invoking these methods. */
function repository_(store, lock, requestCache) {
  var cache = Object.create(null);
  function clearCache() { cache = Object.create(null); }
  function getAll(name) {
    if (!Object.prototype.hasOwnProperty.call(SCHEMA_TABLES_, name)) throw new Error('Unknown sheet');
    if (!requestCache) return store.read(name).map(normalizeRecord_);
    if (!Object.prototype.hasOwnProperty.call(cache, name)) cache[name] = store.read(name).map(normalizeRecord_);
    // A caller must not be able to change the cached snapshot by mutation.
    return cache[name].map(function(row) { return Object.assign({}, row); });
  }
  function byIdFrom(read, name, id) { var rows = read(name).filter(function(r) { return r.id === normalizeUuid_(id); }); if (rows.length > 1) throw new Error('Duplicate ID'); return rows[0] || null; }
  function byId(name, id) { return byIdFrom(getAll, name, id); }
  function operationRead() {
    var cache = Object.create(null);
    return function(name) { if (!Object.prototype.hasOwnProperty.call(cache, name)) cache[name] = getAll(name); return cache[name]; };
  }
  function updateWithFields(name, id, changes, allowed, read) {
    Object.keys(changes).forEach(function(k) { if (allowed.indexOf(k) < 0) throw new Error('Field cannot be changed: ' + k); });
    var old = byIdFrom(read, name, id); if (!old) throw new Error('Record not found');
    ['reviewed_by', 'returned_by', 'resolved_by'].forEach(function(field) {
      if (old[field] && Object.prototype.hasOwnProperty.call(changes, field) && normalizeUuid_(changes[field]) !== old[field]) throw new Error('Historical reference cannot be changed: ' + field);
    });
    var merged = Object.assign({}, old, changes), r = validateRecord_(name, merged, read, [], old.id);
    store.replace(name, old.id, r); return r;
  }
  return {
    all: getAll,
    findById: byId,
    find: function(name, criteria) {
      if (!Object.prototype.hasOwnProperty.call(SCHEMA_TABLES_, name)) throw new Error('Unknown sheet');
      Object.keys(criteria).forEach(function(k) { if (SCHEMA_TABLES_[name].indexOf(k) < 0) throw new Error('Unknown field'); });
      var normalized = normalizeRecord_(criteria);
      var matches = getAll(name).filter(function(r) { return Object.keys(normalized).every(function(k) { return r[k] === normalized[k]; }); });
      if (name === 'BookCopies' && ['school_id', 'book_id', 'copy_number'].every(function(k) { return Object.prototype.hasOwnProperty.call(normalized, k); }) && matches.length > 1) throw new Error('Duplicate copy key');
      return matches;
    },
    insertMany: function(name, records) { return lock(function() {
      clearCache(); // The lock may have been acquired after another writer changed data.
      if (name === 'SchemaMeta') throw new Error('Schema metadata is managed by setup');
      var staged = [], read = operationRead();
      records.forEach(function(input) { var r = validateRecord_(name, input, read, staged, null); staged.push(r); });
      try { store.append(name, staged); return staged; } finally { delete cache[name]; }
    }); },
    insert: function(name, record) { return this.insertMany(name, [record])[0]; },
    update: function(name, id, changes) { return lock(function() {
      clearCache();
      if (!Object.prototype.hasOwnProperty.call(EDITABLE_FIELDS_, name)) throw new Error('Sheet cannot be changed');
      try { return updateWithFields(name, id, changes, EDITABLE_FIELDS_[name], operationRead()); } finally { delete cache[name]; }
    }); },
    // Internal operation only. The caller must verify staff permissions and identity first.
    updateStudentLinks: function(id, changes) { return lock(function() {
      clearCache();
      var read = operationRead(), old = byIdFrom(read, 'Students', id);
      if (!old) throw new Error('Record not found');
      Object.keys(changes).forEach(function(k) { if (['classroom_id', 'user_id'].indexOf(k) < 0) throw new Error('Field cannot be changed: ' + k); });
      if (Object.prototype.hasOwnProperty.call(changes, 'user_id')) {
        if (old.user_id) throw new Error('Account already linked');
        var user = byIdFrom(read, 'Users', changes.user_id);
        if (!user || user.role !== 'student' || user.status !== 'active' || user.school_id !== old.school_id) throw new Error('Account is not a confirmed student in this school');
      }
      if (Object.prototype.hasOwnProperty.call(changes, 'classroom_id')) {
        var classroom = byIdFrom(read, 'Classrooms', changes.classroom_id);
        if (!classroom || !classroom.is_active || classroom.school_id !== old.school_id) throw new Error('Classroom is not active in this school');
      }
      try { return updateWithFields('Students', id, changes, ['classroom_id', 'user_id'], read); } finally { delete cache.Students; }
    }); }
  };
}
