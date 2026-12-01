/** Configuration is intentionally read only in server-side code. */
function spreadsheetId_() {
  var id = PropertiesService.getScriptProperties().getProperty('SPREADSHEET_ID');
  if (!id || !id.trim()) throw new Error('SPREADSHEET_ID is not configured');
  return id.trim();
}

function withScriptLock_(operation) {
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try { return operation(); } finally {
    try { SpreadsheetApp.flush(); } finally { lock.releaseLock(); }
  }
}
