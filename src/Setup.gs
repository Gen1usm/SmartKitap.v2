/** Preflight every sheet and version before making any change. */
function initializeSchema_(store, uuid, now) {
  var plan = [], names = Object.keys(SCHEMA_TABLES_);
  names.forEach(function(name) {
    var info = store.inspect(name), columns = SCHEMA_TABLES_[name];
    if (!info.exists) { plan.push({ name: name, action: 'create' }); return; }
    if (info.empty) { plan.push({ name: name, action: 'header' }); return; }
    if (info.headers.length !== columns.length || columns.some(function(c, i) { return info.headers[i] !== c; })) {
      throw new Error('Incompatible headers: ' + name);
    }
    plan.push({ name: name, action: 'keep' });
  });
  var meta = store.inspect('SchemaMeta');
  var needsMeta = !meta.exists || meta.empty;
  if (meta.exists && !meta.empty) {
    var rows = store.read('SchemaMeta');
    if (rows.length > 1 || rows.length === 1 && rows[0].version !== SCHEMA_VERSION_) throw new Error('Incompatible schema version');
    needsMeta = rows.length === 0;
  }
  if (needsMeta) {
    // A database with existing records but no version cannot be assumed compatible.
    var populated = names.some(function(name) {
      var info = store.inspect(name);
      return name !== 'SchemaMeta' && info.exists && !info.empty && store.read(name).length > 0;
    });
    if (populated) throw new Error('Existing data without schema version');
  }
  plan.forEach(function(item) {
    if (item.action === 'create') store.create(item.name);
    if (item.action !== 'keep') store.setHeaders(item.name, SCHEMA_TABLES_[item.name]);
  });
  if (needsMeta) store.append('SchemaMeta', [{ id: uuid(), version: SCHEMA_VERSION_, updated_at: now() }]);
  return { version: SCHEMA_VERSION_, sheets: plan };
}

/** Run manually from the editor only; never exposed to google.script.run. */
function setupDatabase_() {
  return withScriptLock_(function() {
    return initializeSchema_(sheetsStore_(SpreadsheetApp.openById(spreadsheetId_())), function() { return Utilities.getUuid(); }, function() { return new Date().toISOString(); });
  });
}
