'use strict';
// Planner: to-do list, reminders and notes, with its own email / mobile-number accounts.
// Start with:  npm start      (PORT, DATABASE_URL or DATA_DIR can be set as environment variables)
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { openDb, isUniqueError } = require('./lib/db');
const auth = require('./lib/auth');
const { LIMITS, cleanTask, cleanNote } = require('./lib/validate');

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC = path.join(__dirname, 'public');

/* ---------- static files (read once at start-up) ---------- */
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.webmanifest': 'application/manifest+json', '.ico': 'image/x-icon'
};
const STATIC = new Map();
for (const name of fs.readdirSync(PUBLIC)) {
  const file = path.join(PUBLIC, name);
  const type = TYPES[path.extname(name)];
  if (!type || !fs.statSync(file).isFile()) continue;
  const body = fs.readFileSync(file);
  const etag = '"' + crypto.createHash('sha1').update(body).digest('base64url').slice(0, 20) + '"';
  STATIC.set('/' + name, { body, type, etag });
}
STATIC.set('/', STATIC.get('/index.html'));

const CSP = [
  "default-src 'self'", "script-src 'self'", "style-src 'self' https://fonts.googleapis.com",
  "font-src https://fonts.gstatic.com", "img-src 'self' data:", "connect-src 'self'",
  "worker-src 'self' blob:", "manifest-src 'self'", "frame-ancestors 'none'",
  "base-uri 'self'", "form-action 'self'", "object-src 'none'"
].join('; ');

function securityHeaders(req, res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Content-Security-Policy', CSP);
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  if (req.headers['x-forwarded-proto'] === 'https') {
    res.setHeader('Strict-Transport-Security', 'max-age=15552000');
  }
}

/* ---------- small helpers ---------- */
function send(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}
const fail = (res, status, message) => send(res, status, { error: message });
const httpError = (status) => Object.assign(new Error('http ' + status), { status });

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let tooBig = false;
    req.on('data', (c) => { size += c.length; if (size > limit) tooBig = true; else chunks.push(c); });
    req.on('end', () => {
      if (tooBig) return reject(httpError(413));
      if (!chunks.length) return resolve({});
      try {
        const v = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        resolve(v && typeof v === 'object' && !Array.isArray(v) ? v : {});
      } catch (e) { reject(httpError(400)); }
    });
    req.on('error', reject);
  });
}

const clientIp = (req) =>
  String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress || '?';

function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try { return new URL(origin).host === req.headers.host; } catch (e) { return false; }
}

const publicUser = (u) => ({ name: u.name || '', login: u.login_display, kind: u.kind, created: Number(u.created_at) });

function checkPassword(pw) {
  if (pw.length < 8) return 'Use a password with at least 8 characters.';
  if (pw.length > 200) return 'That password is too long.';
  return null;
}

const TOO_MANY = 'Too many attempts. Please wait 15 minutes and try again.';

/* ---------- API ---------- */
let db;

async function api(req, res, p) {
  const m = req.method;
  if (m !== 'GET') {
    // Blocks other websites from sending requests with your login cookie.
    if (!sameOrigin(req)) return fail(res, 403, 'Request blocked.');
    if (!String(req.headers['content-type'] || '').startsWith('application/json')) return fail(res, 415, 'Request blocked.');
  }
  const ip = clientIp(req);

  if (p === '/api/me' && m === 'GET') {
    const u = await auth.current(db, req, res);
    return send(res, 200, { user: u ? publicUser(u) : null });
  }

  if (p === '/api/signup' && m === 'POST') {
    const b = await readBody(req, 4096);
    if (!auth.limit.hit('signup:' + ip, 20)) return fail(res, 429, TOO_MANY);
    const id = auth.normLogin(b.login, b.via, true);
    if (!id) {
      return fail(res, 400, b.via === 'phone'
        ? 'Enter your mobile number with the country code, for example +91 98765 43210.'
        : 'Enter a valid email address.');
    }
    const pw = String(b.password || '');
    const bad = checkPassword(pw);
    if (bad) return fail(res, 400, bad);
    const taken = 'An account with this ' + (id.kind === 'phone' ? 'mobile number' : 'email') + ' already exists. Log in instead.';
    if (await db.get('SELECT id FROM users WHERE login = ?', [id.login])) return fail(res, 409, taken);
    const code = auth.newRecoveryCode();
    const user = {
      id: crypto.randomUUID(), login: id.login, login_display: id.display, kind: id.kind,
      name: String(b.name || '').trim().slice(0, 60),
      pass_hash: await auth.hash(pw), recovery_hash: await auth.hash(auth.normCode(code)),
      created_at: Date.now()
    };
    try {
      await db.run(
        `INSERT INTO users (id, login, login_display, kind, name, pass_hash, recovery_hash, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [user.id, user.login, user.login_display, user.kind, user.name, user.pass_hash, user.recovery_hash, user.created_at]);
    } catch (e) {
      if (isUniqueError(e)) return fail(res, 409, taken);
      throw e;
    }
    await auth.startSession(db, req, res, user.id);
    return send(res, 200, { user: publicUser(user), recoveryCode: code });
  }

  if (p === '/api/login' && m === 'POST') {
    const b = await readBody(req, 4096);
    if (!auth.limit.hit('login-ip:' + ip, 60)) return fail(res, 429, TOO_MANY);
    const id = auth.normLogin(b.login, b.via, false);
    const pw = String(b.password || '');
    if (!id) return fail(res, 400, b.via === 'phone' ? 'Enter your mobile number with the country code.' : 'Enter a valid email address.');
    if (auth.limit.count('login:' + id.login) >= 10) return fail(res, 429, 'Too many wrong passwords for this account. Please wait 15 minutes, or reset your password.');
    const u = await db.get('SELECT * FROM users WHERE login = ?', [id.login]);
    const ok = u ? await auth.verify(pw, u.pass_hash) : (await auth.hash(pw), false);
    if (!ok) {
      auth.limit.hit('login:' + id.login, 10);
      return fail(res, 401, 'That ' + (id.kind === 'phone' ? 'mobile number' : 'email') + ' or password is not right.');
    }
    auth.limit.clear('login:' + id.login);
    await auth.startSession(db, req, res, u.id);
    return send(res, 200, { user: publicUser(u) });
  }

  if (p === '/api/logout' && m === 'POST') {
    await readBody(req, 1024);
    await auth.endSession(db, req, res);
    return send(res, 200, { ok: true });
  }

  if (p === '/api/reset' && m === 'POST') {
    const b = await readBody(req, 4096);
    if (!auth.limit.hit('reset-ip:' + ip, 30)) return fail(res, 429, TOO_MANY);
    const id = auth.normLogin(b.login, b.via, false);
    if (!id) return fail(res, 400, 'Enter the email or mobile number of your account.');
    if (auth.limit.count('reset:' + id.login) >= 8) return fail(res, 429, TOO_MANY);
    const pw = String(b.password || '');
    const bad = checkPassword(pw);
    if (bad) return fail(res, 400, bad);
    const u = await db.get('SELECT * FROM users WHERE login = ?', [id.login]);
    const ok = u ? await auth.verify(auth.normCode(b.code), u.recovery_hash) : (await auth.hash('x'), false);
    if (!ok) {
      auth.limit.hit('reset:' + id.login, 8);
      return fail(res, 401, 'That recovery code does not match this account.');
    }
    const code = auth.newRecoveryCode();
    await db.run('UPDATE users SET pass_hash = ?, recovery_hash = ? WHERE id = ?',
      [await auth.hash(pw), await auth.hash(auth.normCode(code)), u.id]);
    await db.run('DELETE FROM sessions WHERE user_id = ?', [u.id]); // sign out everywhere else
    auth.limit.clear('login:' + id.login);
    await auth.startSession(db, req, res, u.id);
    return send(res, 200, { user: publicUser(u), recoveryCode: code });
  }

  /* everything below needs a logged-in person */
  const u = await auth.current(db, req, res);
  if (!u) return fail(res, 401, 'Please log in again.');

  if (p === '/api/password' && m === 'POST') {
    const b = await readBody(req, 4096);
    if (!auth.limit.hit('pw:' + u.id, 10)) return fail(res, 429, TOO_MANY);
    if (!(await auth.verify(String(b.current || ''), u.pass_hash))) return fail(res, 401, 'Your current password is not right.');
    const next = String(b.password || '');
    const bad = checkPassword(next);
    if (bad) return fail(res, 400, bad);
    await db.run('UPDATE users SET pass_hash = ? WHERE id = ?', [await auth.hash(next), u.id]);
    await db.run('DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?', [u.id, u.sessionHash]);
    return send(res, 200, { ok: true });
  }

  if (p === '/api/account' && m === 'DELETE') {
    const b = await readBody(req, 4096);
    if (!auth.limit.hit('pw:' + u.id, 10)) return fail(res, 429, TOO_MANY);
    if (!(await auth.verify(String(b.password || ''), u.pass_hash))) return fail(res, 401, 'That password is not right.');
    await db.run('DELETE FROM items WHERE user_id = ?', [u.id]);
    await db.run('DELETE FROM sessions WHERE user_id = ?', [u.id]);
    await db.run('DELETE FROM users WHERE id = ?', [u.id]);
    auth.setCookie(req, res, '', 0);
    return send(res, 200, { ok: true });
  }

  const route = p.match(/^\/api\/(tasks|notes)(?:\/([A-Za-z0-9_-]{1,60}))?$/);
  if (!route) return fail(res, 404, 'Not found.');
  const coll = route[1];
  const itemId = route[2];

  if (!itemId && m === 'GET') {
    const rows = await db.all('SELECT id, data FROM items WHERE user_id = ? AND coll = ?', [u.id, coll]);
    return send(res, 200, { items: rows.map((r) => Object.assign(JSON.parse(r.data), { id: r.id })) });
  }

  if (itemId && m === 'PUT') {
    const b = await readBody(req, coll === 'notes' ? LIMITS.noteBytes : LIMITS.taskBytes);
    const item = (coll === 'notes' ? cleanNote : cleanTask)(Object.assign({}, b, { id: itemId }));
    if (!item) return fail(res, 400, 'That item could not be saved.');
    delete item.id;
    const exists = await db.get('SELECT 1 AS x FROM items WHERE user_id = ? AND coll = ? AND id = ?', [u.id, coll, itemId]);
    if (!exists) {
      const c = await db.get('SELECT COUNT(*) AS n FROM items WHERE user_id = ? AND coll = ?', [u.id, coll]);
      if (Number(c.n) >= LIMITS[coll]) {
        return fail(res, 413, coll === 'notes'
          ? `You have reached the limit of ${LIMITS.notes} notes. Delete some old notes first.`
          : `You have reached the limit of ${LIMITS.tasks} tasks. Clear some finished tasks first.`);
      }
    }
    await db.run(
      `INSERT INTO items (user_id, coll, id, data, updated_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (user_id, coll, id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at`,
      [u.id, coll, itemId, JSON.stringify(item), Date.now()]);
    return send(res, 200, { ok: true });
  }

  if (itemId && m === 'DELETE') {
    await readBody(req, 1024);
    await db.run('DELETE FROM items WHERE user_id = ? AND coll = ? AND id = ?', [u.id, coll, itemId]);
    return send(res, 200, { ok: true });
  }

  return fail(res, 405, 'Not allowed.');
}

/* ---------- server ---------- */
const server = http.createServer(async (req, res) => {
  securityHeaders(req, res);
  try {
    const p = new URL(req.url, 'http://localhost').pathname;
    if (p === '/healthz') { res.writeHead(200, { 'Content-Type': 'text/plain' }); return res.end('ok'); }
    if (p.startsWith('/api/')) return await api(req, res, p);
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end(); }
    const f = STATIC.get(p);
    if (!f) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('Page not found'); }
    if (req.headers['if-none-match'] === f.etag) { res.writeHead(304, { ETag: f.etag }); return res.end(); }
    const fresh = p === '/' || p.endsWith('.html') || p === '/sw.js' || p.endsWith('.js') || p.endsWith('.css');
    res.writeHead(200, { 'Content-Type': f.type, ETag: f.etag, 'Cache-Control': fresh ? 'no-cache' : 'public, max-age=86400' });
    res.end(req.method === 'HEAD' ? undefined : f.body);
  } catch (e) {
    if (res.headersSent) return res.end();
    if (e.status === 413) return fail(res, 413, 'That is too much text to save at once.');
    if (e.status === 400) return fail(res, 400, 'Bad request.');
    console.error(e);
    fail(res, 500, 'Something went wrong on the server. Please try again.');
  }
});

openDb().then((d) => {
  db = d;
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Planner is running on port ${PORT} (database: ${db.kind}${db.file ? ', ' + db.file : ''})`);
  });
}).catch((e) => {
  console.error('Could not open the database:', e.message);
  process.exit(1);
});

function shutdown() {
  server.close(() => { Promise.resolve(db && db.close()).finally(() => process.exit(0)); });
  setTimeout(() => process.exit(0), 5000).unref();
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
