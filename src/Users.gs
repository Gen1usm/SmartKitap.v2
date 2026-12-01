/** Private, fail-closed production entry point until a verifier is implemented. */
function currentAccess_() {
  verifiedIdentity_();
  throw new Error('AUTH_PROVIDER_NOT_CONFIGURED');
}

/**
 * No registration, account linking, approval, role assignment or first-admin
 * mutation is exposed: those need verified identity, authorization, locking,
 * idempotent recovery and audit in the same trusted workflow.
 */
