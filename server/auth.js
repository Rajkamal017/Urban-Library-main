import crypto from 'node:crypto';

const SESSION_COOKIE_NAME = 'urban_session';
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
export const MAX_LOGIN_ATTEMPTS = 5;
export const LOCKOUT_DURATION_MS = 15 * 60 * 1000; // 15 minutes

let cachedSecret = process.env.SESSION_SECRET;
if (!cachedSecret) {
  cachedSecret = crypto.randomBytes(32).toString('hex');
  console.warn('WARNING: SESSION_SECRET not set in environment; using ephemeral secret.');
}

export function generateTempPin() {
  return String(crypto.randomInt(100000, 1000000));
}

export function validateNewPassword(secret) {
  const val = String(secret || '').trim();
  if (val.length < 6 || val.length > 64) {
    return { ok: false, message: 'Password / PIN must be 6 to 64 characters long.' };
  }
  const weak = new Set(['123456', '000000', '111111', '654321', 'password', '12345678']);
  if (weak.has(val.toLowerCase())) {
    return { ok: false, message: 'This password is too common. Please choose a stronger one.' };
  }
  return { ok: true, value: val };
}

// --- Password / PIN Hashing (scrypt) ---
export function hashPin(pin) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(pin), salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

export function isHashedPin(stored) {
  return typeof stored === 'string' && stored.startsWith('scrypt$');
}

export function verifyPin(plainPin, storedPin) {
  if (!storedPin) return false;
  if (!isHashedPin(storedPin)) {
    // Legacy plaintext fallback (upgraded on login)
    const a = Buffer.from(String(plainPin));
    const b = Buffer.from(String(storedPin));
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }
  const parts = storedPin.split('$');
  if (parts.length !== 3) return false;
  const [, salt, hashHex] = parts;
  const expected = Buffer.from(hashHex, 'hex');
  const actual = crypto.scryptSync(String(plainPin), salt, 64);
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

export function verifyOwnerCredentials(username, password) {
  const expectedUser = process.env.OWNER_USERNAME || 'admin';
  const expectedPass = process.env.OWNER_PASSWORD;
  if (!expectedPass) return false;

  const uA = Buffer.from(String(username || ''));
  const uB = Buffer.from(String(expectedUser));
  const pA = Buffer.from(String(password || ''));
  const pB = Buffer.from(String(expectedPass));

  const userOk = uA.length === uB.length && crypto.timingSafeEqual(uA, uB);
  const passOk = pA.length === pB.length && crypto.timingSafeEqual(pA, pB);
  return userOk && passOk;
}

// --- Signed HMAC Session Cookies ---
function signPayload(base64Payload) {
  return crypto
    .createHmac('sha256', cachedSecret)
    .update(base64Payload)
    .digest('base64url');
}

export function createSessionToken(payload) {
  const data = {
    ...payload,
    exp: Date.now() + SESSION_TTL_MS,
  };
  const encoded = Buffer.from(JSON.stringify(data), 'utf8').toString('base64url');
  const sig = signPayload(encoded);
  return `${encoded}.${sig}`;
}

export function verifySessionToken(token) {
  if (!token || typeof token !== 'string') return null;
  const idx = token.indexOf('.');
  if (idx <= 0) return null;
  const encoded = token.slice(0, idx);
  const sig = token.slice(idx + 1);
  const expectedSig = signPayload(encoded);

  const a = Buffer.from(sig);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;

  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    if (!parsed || typeof parsed.exp !== 'number' || Date.now() > parsed.exp) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function parseCookies(cookieHeader) {
  const map = {};
  if (!cookieHeader) return map;
  for (const part of cookieHeader.split(';')) {
    const eq = part.indexOf('=');
    if (eq > 0) {
      const k = part.slice(0, eq).trim();
      const v = part.slice(eq + 1).trim();
      map[k] = decodeURIComponent(v);
    }
  }
  return map;
}

export function setSessionCookie(req, res, payload) {
  const token = createSessionToken(payload);
  const isHttps = Boolean(req.secure || req.headers['x-forwarded-proto'] === 'https');
  res.cookie(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: isHttps,
    maxAge: SESSION_TTL_MS,
    path: '/',
  });
}

export function clearSessionCookie(res) {
  res.clearCookie(SESSION_COOKIE_NAME, {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
  });
}

export function attachAuth(req, _res, next) {
  const cookies = parseCookies(req.headers.cookie);
  const token = cookies[SESSION_COOKIE_NAME];
  req.auth = verifySessionToken(token);
  next();
}

export function requireAuth(req, res, next) {
  if (!req.auth) {
    return res.status(401).json({ ok: false, message: 'Authentication required. Please sign in.' });
  }
  next();
}

export function requireOwner(req, res, next) {
  if (!req.auth || req.auth.role !== 'owner') {
    return res.status(403).json({ ok: false, message: 'Owner access required.' });
  }
  next();
}

export function requireSelfOrOwner(req, res, next) {
  if (!req.auth) {
    return res.status(401).json({ ok: false, message: 'Authentication required. Please sign in.' });
  }
  const targetId = Number(req.params.id);
  if (req.auth.role === 'owner' || (req.auth.role === 'student' && req.auth.studentId === targetId)) {
    return next();
  }
  return res.status(403).json({ ok: false, message: 'Access denied.' });
}
