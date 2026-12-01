'use strict';
// Local adapter implements the same storage contract; it never accesses Google.
function memoryStore(initial = {}) {
  const sheets = structuredClone(initial);
  return {
    sheets,
    inspect(name) {
      const sheet = sheets[name];
      return sheet ? { exists: true, empty: sheet.headers.length === 0 && sheet.rows.length === 0, headers: [...sheet.headers] } : { exists: false, empty: true, headers: [] };
    },
    create(name) { if (sheets[name]) throw new Error('Sheet exists'); sheets[name] = { headers: [], rows: [] }; },
    setHeaders(name, headers) { sheets[name].headers = [...headers]; },
    read(name) { if (!sheets[name]) throw new Error('Missing sheet'); return structuredClone(sheets[name].rows); },
    append(name, records) { sheets[name].rows.push(...structuredClone(records)); },
    replace(name, id, record) {
      const rows = sheets[name].rows, matches = rows.map((row, i) => row.id.toLowerCase() === id.toLowerCase() ? i : -1).filter(i => i >= 0);
      if (matches.length !== 1) throw new Error('Record missing or duplicate ID');
      rows[matches[0]] = structuredClone(record);
    }
  };
}
module.exports = { memoryStore };
