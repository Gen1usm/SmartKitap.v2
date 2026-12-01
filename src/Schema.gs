/** Canonical column order for the planned initial Sheets schema. */
var SCHEMA_VERSION_ = '2';
var SCHEMA_TABLES_ = Object.freeze({
  Schools: ['id', 'school_code', 'name', 'address', 'is_active', 'created_at'],
  Classrooms: ['id', 'school_id', 'grade', 'letter', 'academic_year_id', 'is_active'],
  Users: ['id', 'identity_provider_id', 'role', 'school_id', 'status', 'created_at', 'updated_at', 'login', 'password_hash', 'first_name', 'last_name'],
  Students: ['id', 'user_id', 'school_id', 'classroom_id', 'first_name', 'last_name', 'status', 'created_at'],
  AcademicYears: ['id', 'school_id', 'name', 'start_date', 'end_date', 'default_due_date', 'status'],
  Books: ['id', 'edition_code', 'title', 'author', 'subject', 'grade', 'language', 'publisher', 'publication_year', 'isbn', 'qr_identifier', 'cover_url', 'created_at'],
  BookCopies: ['id', 'school_id', 'book_id', 'copy_number', 'condition', 'inventory_status', 'created_at', 'updated_at'],
  LoanRequests: ['id', 'school_id', 'student_id', 'academic_year_id', 'status', 'created_at', 'reviewed_at', 'reviewed_by'],
  LoanRequestItems: ['id', 'request_id', 'book_copy_id', 'status', 'note'],
  Loans: ['id', 'school_id', 'book_copy_id', 'student_id', 'academic_year_id', 'request_item_id', 'issued_at', 'due_date', 'returned_at', 'condition_before', 'condition_after', 'status', 'issued_by', 'returned_by'],
  LostReports: ['id', 'school_id', 'book_copy_id', 'reported_by', 'report_type', 'description', 'status', 'created_at', 'resolved_at', 'resolved_by'],
  AuditLogs: ['id', 'school_id', 'actor_id', 'action', 'entity_type', 'entity_id', 'timestamp', 'details'],
  SchemaMeta: ['id', 'version', 'updated_at'],
  Operations: ['id', 'school_id', 'actor_id', 'action', 'input_fingerprint', 'target_id', 'result_ids', 'stage', 'created_at', 'updated_at']
});
Object.keys(SCHEMA_TABLES_).forEach(function(name) { Object.freeze(SCHEMA_TABLES_[name]); });
