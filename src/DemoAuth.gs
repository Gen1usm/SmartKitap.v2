/** Demo-only login. Hashes and the session key are configured in Script Properties. */
var DEMO_ROLES_ = ['administrator', 'librarian', 'student'];
var DEMO_LOCK_MS_ = 15 * 60 * 1000;

function demoAccountActive_(props, role) {
  if (DEMO_ROLES_.indexOf(role) < 0) return false;
  var status = props.getProperty('DEMO_STATUS_' + role.toUpperCase());
  var hash = props.getProperty('DEMO_HASH_' + role.toUpperCase());
  return (!status || status === 'active') && !!hash && /^\$2[aby]\$\d\d\$[./A-Za-z0-9]{53}$/.test(hash);
}

function demoSessionKey_(props, token) {
  var secret = props.getProperty('DEMO_SESSION_SECRET');
  if (!secret || !/^[0-9a-f]{64}$/.test(secret)) throw new Error('AUTH_REQUIRED');
  var bytes = Utilities.computeHmacSha256Signature(token, secret);
  return 'DEMO_SESSION_' + bytes.map(function(b) { return ('0' + (b & 255).toString(16)).slice(-2); }).join('');
}

function demoLogin(login, password) {
  var role = typeof login === 'string' && DEMO_ROLES_.indexOf(login) >= 0 ? login : 'unknown';
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var props = PropertiesService.getScriptProperties();
    var key = 'DEMO_FAILURE_' + role.toUpperCase();
    var now = Date.now();
    var failure;
    try { failure = JSON.parse(props.getProperty(key) || 'null'); } catch (_) { failure = null; }
    if (!failure || typeof failure.until !== 'number' || failure.until <= now) failure = { count: 0, until: now + DEMO_LOCK_MS_ };
    if (failure.count >= 5) throw new Error('LOGIN_FAILED');
    var hash = role === 'unknown' ? null : props.getProperty('DEMO_HASH_' + role.toUpperCase());
    var valid = demoAccountActive_(props, role) && typeof password === 'string' && password.length > 0 && password.length <= 72 &&
      Utilities.newBlob(password).getBytes().length <= 72 && hash && /^\$2[aby]\$\d\d\$[./A-Za-z0-9]{53}$/.test(hash);
    if (valid) { try { valid = bcrypt.compareSync(password, hash); } catch (_) { valid = false; } }
    if (!valid) {
      failure.count++;
      props.setProperty(key, JSON.stringify(failure));
      throw new Error('LOGIN_FAILED');
    }
    var secret = props.getProperty('DEMO_SESSION_SECRET');
    if (!secret || !/^[0-9a-f]{64}$/.test(secret)) throw new Error('AUTH_NOT_CONFIGURED');
    // The secret is generated locally using Node crypto.randomBytes. UUID is
    // only an extra nonce; unpredictability comes from HMAC's secret key.
    var counter = Number(props.getProperty('DEMO_SESSION_COUNTER') || '0') + 1;
    if (!Number.isSafeInteger(counter)) throw new Error('AUTH_NOT_CONFIGURED');
    props.setProperty('DEMO_SESSION_COUNTER', String(counter));
    var bytes = Utilities.computeHmacSha256Signature(String(counter) + ':' + Utilities.getUuid(), secret);
    var token = bytes.map(function(b) { return ('0' + (b & 255).toString(16)).slice(-2); }).join('');
    props.setProperty(demoSessionKey_(props, token), role);
    props.deleteProperty(key);
    return { token: token, role: role };
  } finally { lock.releaseLock(); }
}

function demoSession(token) {
  if (typeof token !== 'string' || !/^[0-9a-f]{64}$/.test(token)) throw new Error('AUTH_REQUIRED');
  var props = PropertiesService.getScriptProperties();
  var role = props.getProperty(demoSessionKey_(props, token));
  if (!demoAccountActive_(props, role)) throw new Error('AUTH_REQUIRED');
  return { role: role };
}

/** Validate the requested placeholder role on the server, never the client alone. */
function demoDashboard(token, requestedRole) {
  var session = demoSession(token);
  if (session.role !== requestedRole) throw new Error('ACCESS_DENIED');
  return session;
}

function demoLogout(token) {
  if (typeof token === 'string' && /^[0-9a-f]{64}$/.test(token)) {
    var props = PropertiesService.getScriptProperties();
    props.deleteProperty(demoSessionKey_(props, token));
  }
}
