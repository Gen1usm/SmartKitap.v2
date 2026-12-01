/** Only called with a principal derived by authService_ from trusted verification. */
function authorizePrincipal_(user, action, resourceId, repository) {
  if (!user || user.status === 'blocked') throw new Error('ACCESS_DENIED');
  if (user.status === 'pending') {
    if (user.role === 'student' && action === 'registration.status' && !resourceId) return { state: 'pending' };
    throw new Error('ACCESS_DENIED');
  }
  if (user.status !== 'active') throw new Error('ACCESS_DENIED');
  var administrative = ['schools.manage', 'librarians.manage', 'academic_years.manage', 'audit.read'];
  if (user.role === 'administrator' && administrative.indexOf(action) >= 0) {
    // A concrete school-scoped action must resolve its target on the server.
    if (action !== 'schools.manage' && (!resourceId || !repository.findById('Schools', resourceId))) throw new Error('ACCESS_DENIED');
    if (action === 'schools.manage' && resourceId && !repository.findById('Schools', resourceId)) throw new Error('ACCESS_DENIED');
    return { allowed: true };
  }
  if (['student.read', 'student.link', 'student.approve'].indexOf(action) >= 0) {
    if (!resourceId) throw new Error('ACCESS_DENIED');
    var student = repository.findById('Students', resourceId);
    if (!student || student.school_id !== user.school_id) throw new Error('ACCESS_DENIED');
    if (user.role === 'librarian') return { allowed: true };
    if (user.role === 'student' && action === 'student.read' && student.status === 'active' && student.user_id === user.id) return { allowed: true };
  }
  throw new Error('ACCESS_DENIED');
}
