/** Sheets adapter. All values are stored in plain-text formatted cells. */
function sheetsStore_(spreadsheet) {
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
      return { exists: true, empty: false, headers: s.getRange(1, 1, 1, Math.max(lastCol, 1)).getDisplayValues()[0] };
    },
    create: function(name) { spreadsheet.insertSheet(name); },
    setHeaders: function(name, headers) { var s = sheet(name); s.getRange(1, 1, 1, headers.length).setNumberFormat('@').setValues([headers]); },
    read: function(name) {
      var s = sheet(name), cols = columns(name), n = s.getLastRow() - 1;
      if (n <= 0) return [];
      return s.getRange(2, 1, n, cols.length).getDisplayValues().map(function(row) {
        var record = {};
        cols.forEach(function(c, i) { record[c] = decodeCell_(name, c, row[i]); });
        return record;
      });
    },
    append: function(name, records) {
      if (!records.length) return;
      var s = sheet(name), cols = columns(name), values = records.map(function(r) { return cols.map(function(c) { return encode(r[c]); }); });
      s.getRange(s.getLastRow() + 1, 1, values.length, cols.length).setNumberFormat('@').setValues(values);
    },
    replace: function(name, id, record) {
      var s = sheet(name), cols = columns(name), n = s.getLastRow() - 1;
      if (n < 1) throw new Error('Record not found');
      var ids = s.getRange(2, 1, n, 1).getDisplayValues();
      var matches = []; ids.forEach(function(row, i) { if (decodeCell_(name, 'id', row[0]) === id) matches.push(i + 2); });
      if (matches.length !== 1) throw new Error('Record missing or duplicate ID');
      s.getRange(matches[0], 1, 1, cols.length).setNumberFormat('@').setValues([cols.map(function(c) { return encode(record[c]); })]);
    }
  };
}

function database_() {
  return repository_(sheetsStore_(SpreadsheetApp.openById(spreadsheetId_())), withScriptLock_);
}

/** Internal repository: callers supply a lock covering validation and writes. */
function repository_(store, lock) {
  function getAll(name) { if (!SCHEMA_TABLES_[name]) throw new Error('Unknown sheet'); return store.read(name); }
  function byId(name, id) { var rows = getAll(name).filter(function(r) { return r.id === id; }); if (rows.length > 1) throw new Error('Duplicate ID'); return rows[0] || null; }
  return {
    all: getAll,
    findById: byId,
    find: function(name, criteria) {
      if (!SCHEMA_TABLES_[name]) throw new Error('Unknown sheet');
      Object.keys(criteria).forEach(function(k) { if (SCHEMA_TABLES_[name].indexOf(k) < 0) throw new Error('Unknown field'); });
      return getAll(name).filter(function(r) { return Object.keys(criteria).every(function(k) { return r[k] === criteria[k]; }); });
    },
    insertMany: function(name, records) { return lock(function() {
      if (name === 'SchemaMeta') throw new Error('Schema metadata is managed by setup');
      var staged = [];
      records.forEach(function(input) { var r = validateRecord_(name, input, getAll, staged, null); staged.push(r); });
      store.append(name, staged); return staged;
    }); },
    insert: function(name, record) { return this.insertMany(name, [record])[0]; },
    update: function(name, id, changes) { return lock(function() {
      if (name === 'SchemaMeta') throw new Error('Schema metadata is managed by setup');
      if (Object.prototype.hasOwnProperty.call(changes, 'id')) throw new Error('ID cannot be changed');
      Object.keys(changes).forEach(function(k) { if (/_id$/.test(k)) throw new Error('References cannot be changed'); });
      var old = byId(name, id); if (!old) throw new Error('Record not found');
      var merged = Object.assign({}, old, changes), r = validateRecord_(name, merged, getAll, [], id);
      store.replace(name, id, r); return r;
    }); }
  };
}
