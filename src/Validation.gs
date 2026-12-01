var OPTIONAL_FIELDS_ = {
  Schools: ['address'], Users: ['school_id','identity_provider_id','login','password_hash','first_name','last_name'], Students: ['user_id'], Books: ['publisher', 'publication_year', 'isbn', 'cover_url'],
  LoanRequests: ['reviewed_at', 'reviewed_by'], LoanRequestItems: ['note'],
  Loans: ['request_item_id', 'returned_at', 'condition_after', 'returned_by'],
  LostReports: ['reported_by', 'description', 'resolved_at', 'resolved_by'], AuditLogs: ['school_id', 'actor_id', 'details']
};
var REFERENCES_ = {
  Classrooms: { school_id: 'Schools', academic_year_id: 'AcademicYears' }, Users: { school_id: 'Schools' },
  Students: { user_id: 'Users', school_id: 'Schools', classroom_id: 'Classrooms' }, AcademicYears: { school_id: 'Schools' },
  BookCopies: { school_id: 'Schools', book_id: 'Books' }, LoanRequests: { school_id: 'Schools', student_id: 'Students', academic_year_id: 'AcademicYears', reviewed_by: 'Users' },
  LoanRequestItems: { request_id: 'LoanRequests', book_copy_id: 'BookCopies' },
  Loans: { school_id: 'Schools', book_copy_id: 'BookCopies', student_id: 'Students', academic_year_id: 'AcademicYears', request_item_id: 'LoanRequestItems', issued_by: 'Users', returned_by: 'Users' },
  LostReports: { school_id: 'Schools', book_copy_id: 'BookCopies', reported_by: 'Users', resolved_by: 'Users' },
  AuditLogs: { school_id: 'Schools', actor_id: 'Users' }, Operations: { school_id: 'Schools', actor_id: 'Users' }
};
var ENUMS_ = {
  'Users.role': ['student','librarian','administrator'], 'Users.status': ['pending','active','blocked'],
  'Students.status': ['pending','active','inactive'], 'AcademicYears.status': ['planned','active','closed'],
  'BookCopies.condition': ['excellent','good','satisfactory','damaged'], 'BookCopies.inventory_status': ['available','issued','lost','withdrawn'],
  'LoanRequests.status': ['draft','pending','completed','rejected'], 'LoanRequestItems.status': ['pending','issued','rejected'],
  'Loans.status': ['active','returned'], 'Loans.condition_before': ['excellent','good','satisfactory','damaged'], 'Loans.condition_after': ['excellent','good','satisfactory','damaged'],
  'LostReports.report_type': ['lost','found'], 'LostReports.status': ['open','resolved','dismissed'],
  'Operations.stage': ['prepared','applying','completed','needs_review']
};
var UNIQUES_ = {
  Schools: [['school_code']], Users: [['identity_provider_id'], ['login']], Students: [['user_id']],
  Classrooms: [['school_id','academic_year_id','grade','letter']], AcademicYears: [['school_id','name']],
  Books: [['edition_code'],['qr_identifier']], BookCopies: [['school_id','book_id','copy_number']],
  LoanRequestItems: [['request_id','book_copy_id']], Loans: [['request_item_id']]
};
// UUID identifiers and references are case-insensitive. Provider IDs are not UUIDs.
function isUuidField_(field) {
  return field === 'id' || (/_id$/.test(field) && field !== 'identity_provider_id') ||
    ['reviewed_by', 'issued_by', 'returned_by', 'reported_by', 'resolved_by'].indexOf(field) >= 0;
}
function normalizeUuid_(value) { return typeof value === 'string' ? value.toLowerCase() : value; }
function normalizeCopyNumber_(value) {
  if (typeof value !== 'string') throw new Error('Expected text: copy_number');
  var normalized = value.normalize('NFKC').trim();
  if (!normalized || /[\p{C}\p{Z}\s]/u.test(normalized)) throw new Error('Invalid copy number');
  return normalized;
}
function normalizeRecord_(record) {
  var result = Object.assign({}, record);
  Object.keys(result).forEach(function(field) {
    if (isUuidField_(field) && result[field] != null) result[field] = normalizeUuid_(result[field]);
    if (field === 'copy_number' && result[field] != null) result[field] = normalizeCopyNumber_(result[field]);
  });
  return result;
}
function decodeCell_(table, field, value) {
  if (typeof value !== 'string') return value;
  if (value.charAt(0) === '\u200b') value = value.slice(1);
  if (value === '') return null;
  if (field === 'is_active') { if (value === 'true') return true; if (value === 'false') return false; }
  if (field === 'grade' || field === 'publication_year') { if (/^\d+$/.test(value)) return Number(value); }
  return value;
}
function validDate_(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  var date = new Date(value + 'T00:00:00Z');
  return !isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
function validateRecord_(name, input, read, staged, excludeId) {
  var cols = SCHEMA_TABLES_[name]; if (!cols || !input || Array.isArray(input) || typeof input !== 'object') throw new Error('Invalid record or sheet');
  Object.keys(input).forEach(function(k) { if (cols.indexOf(k) < 0) throw new Error('Unknown field: ' + k); });
  var r = {}, optional = OPTIONAL_FIELDS_[name] || [];
  cols.forEach(function(k) {
    var v = input[k];
    if (v === undefined || v === null || v === '') { if (optional.indexOf(k) < 0) throw new Error('Required field: ' + k); r[k] = null; return; }
    if (k === 'is_active') { if (typeof v !== 'boolean') throw new Error('Expected boolean: ' + k); }
    else if (k === 'grade' || k === 'publication_year') { if (!Number.isInteger(v) || v <= 0) throw new Error('Expected positive integer: ' + k); }
    else if (typeof v !== 'string' || !v.trim()) throw new Error('Expected text: ' + k);
    if (k === 'copy_number') v = normalizeCopyNumber_(v);
    if (typeof v === 'string' && k === 'letter') v = v.trim();
    if (isUuidField_(k)) {
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v)) throw new Error('Invalid UUID: ' + k);
      v = normalizeUuid_(v);
    }
    if (/_date$/.test(k) && !validDate_(v)) throw new Error('Invalid date: ' + k);
    if ((/_at$/.test(k) || k === 'timestamp') && (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?Z$/.test(v) || isNaN(Date.parse(v)) || !validDate_(v.slice(0,10)))) throw new Error('Invalid datetime: ' + k);
    var allowed = ENUMS_[name + '.' + k]; if (allowed && allowed.indexOf(v) < 0) throw new Error('Invalid status: ' + k);
    r[k] = v;
  });
  if (name === 'Books' && r.cover_url && !/^https:\/\/[^\s/]+/i.test(r.cover_url)) throw new Error('Invalid cover URL');
  var existing = read(name).filter(function(row) { return row.id !== excludeId; }).concat(staged);
  if (existing.some(function(row) { return row.id === r.id; })) throw new Error('Duplicate ID');
  (UNIQUES_[name] || []).forEach(function(keys) {
    if (keys.some(function(k) { return r[k] === null; })) return;
    if (existing.some(function(row) { return keys.every(function(k) { return row[k] === r[k]; }); })) throw new Error('Duplicate unique key: ' + keys.join(','));
  });
  if (name === 'AcademicYears' && r.status === 'active' && existing.some(function(x) { return x.school_id === r.school_id && x.status === 'active'; })) throw new Error('Active year already exists');
  if (name === 'Loans' && r.status === 'active' && existing.some(function(x) { return x.book_copy_id === r.book_copy_id && x.status === 'active'; })) throw new Error('Copy already issued');
  var refs = REFERENCES_[name] || {}, related = {};
  Object.keys(refs).forEach(function(field) {
    if (r[field] === null) return;
    var matches = read(refs[field]).filter(function(x) { return x.id === r[field]; });
    if (matches.length !== 1) throw new Error('Invalid reference: ' + field);
    related[field] = matches[0];
    if (r.school_id && matches[0].school_id && matches[0].school_id !== r.school_id) throw new Error('School mismatch: ' + field);
  });
  if (name === 'Users' && ((r.role === 'administrator') !== (r.school_id === null))) throw new Error('Invalid role school');
  if (name === 'Students' && related.user_id && related.user_id.role !== 'student') throw new Error('Invalid student role');
  ['reviewed_by', 'issued_by', 'returned_by', 'resolved_by'].forEach(function(field) {
    var user = related[field];
    if (user && (user.role !== 'librarian' || user.school_id !== r.school_id)) throw new Error('Invalid librarian: ' + field);
  });
  if (name === 'LoanRequestItems' && related.request_id.school_id !== related.book_copy_id.school_id) throw new Error('School mismatch');
  if (name === 'AcademicYears' && (r.start_date > r.end_date || r.default_due_date < r.start_date || r.default_due_date > r.end_date)) throw new Error('Invalid academic year dates');
  if (name === 'Loans') {
    var issueDate = typeof Utilities !== 'undefined' ? Utilities.formatDate(new Date(r.issued_at), 'Asia/Qyzylorda', 'yyyy-MM-dd') : new Intl.DateTimeFormat('en-CA', {timeZone: 'Asia/Qyzylorda', year: 'numeric', month: '2-digit', day: '2-digit'}).format(new Date(r.issued_at));
    if (r.due_date < issueDate) throw new Error('Due date precedes issue date');
    if (r.status === 'returned' && (!r.returned_at || !r.returned_by || !r.condition_after) || r.status === 'active' && (r.returned_at || r.returned_by || r.condition_after)) throw new Error('Invalid return fields');
    if (r.returned_at && Date.parse(r.returned_at) < Date.parse(r.issued_at)) throw new Error('Invalid return time');
    if (related.request_item_id) { var req = read('LoanRequests').filter(function(x) { return x.id === related.request_item_id.request_id; })[0]; if (!req || related.request_item_id.book_copy_id !== r.book_copy_id || req.student_id !== r.student_id || req.school_id !== r.school_id || req.academic_year_id !== r.academic_year_id) throw new Error('Loan request mismatch'); }
  }
  return r;
}
