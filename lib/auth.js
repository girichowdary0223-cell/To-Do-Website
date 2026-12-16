'use strict';
// Accounts: password hashing, login names, sessions and attempt limits.
const crypto = require('node:crypto');

const COOKIE = 'planner_sid';
const DAY = 24 * 60 * 60 * 1000;
const SESSION_TTL = 30 * DAY;
const SCRYPT = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

function scrypt(secret, salt, len) {
  return new Promise((resolve, reject) =>
    crypto.scrypt(secret, salt, len, SCRYPT, (e, key) => (e ? reject(e) : resolve(key))));
}

// Passwords are never stored: only a salted scrypt hash.
async function hash(secret) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(String(secret).normalize('NFKC'), salt, 32);
  return `scrypt$${salt.toString('base64')}$${key.toString('base64')}`;
}

async function verify(secret, stored) {
  const parts = String(stored || '').split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const salt = Buffer.from(parts[1], 'base64');
  const want = Buffer.from(parts[2], 'base64');
  const got = await scrypt(String(secret).normalize('NFKC'), salt, want.length);
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}

// "Email" or "mobile number" -> one normalised login key.
// Mobile numbers must include the country code when signing up (+91 98765 43210),
// and are stored as digits only, so "+91 98765-43210" and "919876543210" match.
function normLogin(raw, via, signingUp) {
  const s = String(raw || '').trim();
  if (!s || s.length > 254) return null;
  const email = via === 'email' || (via !== 'phone' && s.includes('@'));
  if (email) {
    const e = s.toLowerCase();
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) ? { login: e, display: e, kind: 'email' } : null;
  }
  const compact = s.replace(/[\s().-]/g, '');
  if (!/^(\+|00)?\d{7,15}$/.test(compact)) return null;
  if (signingUp && !/^(\+|00)/.test(compact)) return null;
  const digits = compact.replace(/^\+/, '').replace(/^00/, '');
  if (digits.length < 7) return null;
  return { login: 'tel:' + digits, display: '+' + digits, kind: 'phone' };
}

// Recovery code: shown once at sign-up, lets a person set a new password without email or SMS.
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function newRecoveryCode() {
  let c = '';
  for (let i = 0; i < 10; i++) c += CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)];
  return c.slice(0, 5) + '-' + c.slice(5);
}
const normCode = (c) => String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 20);

// Sessions: a random token in an HttpOnly cookie; only its SHA-256 is stored.
const tokenHash = (t) => crypto.createHash('sha256').update(t).digest('hex');
const isHttps = (req) => req.headers['x-forwarded-proto'] === 'https' || Boolean(req.socket.encrypted);

function parseCookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) {
      try { out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim()); } catch (e) { /* ignore bad cookie */ }
    }
  }
  return out;
}

function setCookie(req, res, value, maxAgeSeconds) {
  res.setHeader('Set-Cookie',
    `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}${isHttps(req) ? '; Secure' : ''}`);
}

async function startSession(db, req, res, userId) {
  const token = crypto.randomBytes(32).toString('base64url');
  const now = Date.now();
  await db.run('INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)',
    [tokenHash(token), userId, now + SESSION_TTL, now]);
  setCookie(req, res, token, SESSION_TTL / 1000);
  if (Math.random() < 0.05) db.run('DELETE FROM sessions WHERE expires_at < ?', [now]).catch(() => {});
  return tokenHash(token);
}

async function current(db, req, res) {
  const token = parseCookies(req)[COOKIE];
  if (!token || token.length > 100) return null;
  const h = tokenHash(token);
  const row = await db.get(
    `SELECT s.expires_at AS session_expires, u.id, u.login, u.login_display, u.kind, u.name,
            u.pass_hash, u.recovery_hash, u.created_at
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = ?`, [h]);
  if (!row) return null;
  const now = Date.now();
  if (Number(row.session_expires) < now) {
    await db.run('DELETE FROM sessions WHERE token_hash = ?', [h]);
    return null;
  }
  if (Number(row.session_expires) - now < SESSION_TTL / 2) { // keep active people signed in
    await db.run('UPDATE sessions SET expires_at = ? WHERE token_hash = ?', [now + SESSION_TTL, h]);
    setCookie(req, res, token, SESSION_TTL / 1000);
  }
  return Object.assign({}, row, { sessionHash: h });
}

async function endSession(db, req, res) {
  const token = parseCookies(req)[COOKIE];
  if (token) await db.run('DELETE FROM sessions WHERE token_hash = ?', [tokenHash(token)]);
  setCookie(req, res, '', 0);
}

// Attempt limits (kept in memory): slows down password guessing.
const buckets = new Map();
const WINDOW = 15 * 60 * 1000;
function hit(key, limit) {
  const now = Date.now();
  let b = buckets.get(key);
  if (!b || b.reset < now) { b = { n: 0, reset: now + WINDOW }; buckets.set(key, b); }
  b.n++;
  return b.n <= limit;
}
function count(key) {
  const b = buckets.get(key);
  return b && b.reset > Date.now() ? b.n : 0;
}
const clear = (key) => buckets.delete(key);
setInterval(() => {
  const now = Date.now();
  for (const [k, b] of buckets) if (b.reset < now) buckets.delete(k);
}, 60 * 1000).unref();

module.exports = {
  hash, verify, normLogin, newRecoveryCode, normCode,
  startSession, current, endSession, setCookie,
  limit: { hit, count, clear }
};
