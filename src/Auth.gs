/** No provider is enabled in this build. Never accept or decode an unverified token. */
function verifiedIdentity_() {
  throw new Error('AUTH_PROVIDER_NOT_CONFIGURED');
}

/**
 * Private authorization factory. The verifier is trusted server code and must
 * authenticate the credential (signature, issuer, audience, expiry and flow
 * binding) before returning {issuer, subject, expiresAt}. Test doubles live
 * only in local tests. No public Apps Script endpoint is implemented here.
 */
function authService_(verifyCredential, repository, nowMillis) {
  function principal(credential) {
    if (typeof credential !== 'string' || !credential) throw new Error('AUTH_REQUIRED');
    var identity;
    try { identity = verifyCredential(credential); } catch (_) { throw new Error('AUTH_INVALID'); }
    var currentTime = nowMillis();
    if (!identity || identity.issuer !== 'https://accounts.google.com' ||
        typeof identity.subject !== 'string' || !/^[\x21-\x7e]{1,255}$/.test(identity.subject) ||
        typeof currentTime !== 'number' || !isFinite(currentTime) ||
        typeof identity.expiresAt !== 'number' || !isFinite(identity.expiresAt) || identity.expiresAt <= currentTime) throw new Error('AUTH_INVALID');
    var users = repository.find('Users', { identity_provider_id: 'google:' + identity.subject });
    if (users.length !== 1) throw new Error('ACCESS_DENIED');
    var user = users[0];
    if (['student', 'librarian', 'administrator'].indexOf(user.role) < 0 || ['pending', 'active'].indexOf(user.status) < 0) throw new Error('ACCESS_DENIED');
    if ((user.role === 'administrator' && user.school_id !== null) || (user.role !== 'administrator' && !user.school_id)) throw new Error('ACCESS_DENIED');
    if (user.school_id) {
      var school = repository.findById('Schools', user.school_id);
      if (!school || school.is_active !== true) throw new Error('ACCESS_DENIED');
    }
    return user;
  }
  return {
    navigation: function(credential) {
      var user = principal(credential);
      if (user.status === 'pending') {
        if (user.role === 'student') return ['registration.status'];
        throw new Error('ACCESS_DENIED');
      }
      if (user.role === 'student') return ['student.read'];
      if (user.role === 'librarian') return ['student.read', 'student.approve', 'student.link'];
      if (user.role === 'administrator') return ['schools.manage', 'librarians.manage', 'academic_years.manage', 'audit.read'];
      throw new Error('ACCESS_DENIED');
    },
    authorize: function(credential, action, resourceId) {
      var user = principal(credential);
      return authorizePrincipal_(user, action, resourceId, repository);
    },
    checkLinkPrerequisites: function(credential, studentId, candidateUserId) {
      var user = principal(credential);
      authorizePrincipal_(user, 'student.link', studentId, repository);
      var student = repository.findById('Students', studentId);
      var candidate = repository.findById('Users', candidateUserId);
      if (!student || student.user_id || !candidate || candidate.role !== 'student' || candidate.status !== 'active' || candidate.school_id !== user.school_id ||
          repository.find('Students', { user_id: candidate.id }).length) throw new Error('ACCESS_DENIED');
      // Authorization precheck only. This does not prove ownership of candidateUserId,
      // perform a write, or replace an atomic, audited linking workflow.
      return true;
    }
  };
}
