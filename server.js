'use strict';
// Planner: to-do list, reminders and notes, with its own email / mobile-number accounts.
// Start with:  npm start      (PORT, DATABASE_URL or DATA_DIR can be set as environment variables)
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { openDb, isUniqueError } = require('./lib/db');
const auth = require('./lib/auth');
const push = require('./lib/push');
const { LIMITS, cleanTask, cleanNote, cleanRstate } = require('./lib/validate');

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
  res.setHeader('X-Planner', '1'); // lets the page's worker tell this server's answers from a hosting wait page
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

/* ---------- teams ---------- */
const MAX_TEAMS = 20;     // teams one person can be in
const MAX_MEMBERS = 100;  // people in one team
const cleanName = (s, n) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);
const showCode = (c) => c.slice(0, 5) + '-' + c.slice(5);
const ID_PART = '([A-Za-z0-9_-]{1,60})';

async function isMember(teamId, userId) {
  return !!(await db.get('SELECT 1 AS x FROM team_members WHERE team_id = ? AND user_id = ?', [teamId, userId]));
}

async function newTeamCode() {
  for (let i = 0; i < 8; i++) {
    const c = auth.normCode(auth.newRecoveryCode());
    if (!(await db.get('SELECT 1 AS x FROM teams WHERE code = ?', [c]))) return c;
  }
  throw new Error('Could not make a team code');
}

// The teams someone is in, with each team's members.
async function teamsFor(uid) {
  const teams = await db.all(
    `SELECT t.id, t.name, t.code, t.owner_id FROM teams t
     JOIN team_members m ON m.team_id = t.id WHERE m.user_id = ? ORDER BY t.created_at`, [uid]);
  if (!teams.length) return [];
  const members = await db.all(
    `SELECT m.team_id, m.user_id, u.name, u.login_display FROM team_members m
     JOIN users u ON u.id = m.user_id
     WHERE m.team_id IN (SELECT team_id FROM team_members WHERE user_id = ?) ORDER BY m.joined_at`, [uid]);
  return teams.map((t) => ({
    id: t.id,
    name: t.name,
    code: showCode(t.code),
    owner: t.owner_id === uid,
    members: members.filter((m) => m.team_id === t.id).map((m) => ({
      uid: m.user_id, name: m.name || m.login_display, you: m.user_id === uid, owner: m.user_id === t.owner_id
    }))
  }));
}

// Tasks and notes that other members shared with the person's teams.
async function sharedWith(uid) {
  const rows = await db.all(
    `SELECT i.user_id, i.coll, i.id, i.data, i.team_id, u.name, u.login_display, t.name AS team_name
     FROM items i
     JOIN team_members mo ON mo.team_id = i.team_id AND mo.user_id = i.user_id
     JOIN team_members mv ON mv.team_id = i.team_id AND mv.user_id = ?
     JOIN users u ON u.id = i.user_id
     JOIN teams t ON t.id = i.team_id
     WHERE i.team_id IS NOT NULL AND i.user_id <> ? AND i.coll IN ('tasks', 'notes')`, [uid, uid]);
  const out = { tasks: [], notes: [] };
  for (const r of rows) {
    const x = Object.assign(JSON.parse(r.data), {
      id: r.id, team: r.team_id, teamName: r.team_name, owner: r.user_id, by: r.name || r.login_display
    });
    delete x.fired; delete x.snz; // the owner's own reminder state stays private
    out[r.coll].push(x);
  }
  return out;
}

async function deleteTeam(teamId) {
  await db.run('UPDATE items SET team_id = NULL WHERE team_id = ?', [teamId]);
  await db.run('DELETE FROM team_members WHERE team_id = ?', [teamId]);
  await db.run('DELETE FROM teams WHERE id = ?', [teamId]);
}

// Someone leaves (or is removed): their items stop being shared with that team.
async function leaveTeam(teamId, uid) {
  const t = await db.get('SELECT owner_id FROM teams WHERE id = ?', [teamId]);
  if (!t) return;
  await db.run('DELETE FROM team_members WHERE team_id = ? AND user_id = ?', [teamId, uid]);
  await db.run('UPDATE items SET team_id = NULL WHERE team_id = ? AND user_id = ?', [teamId, uid]);
  const next = await db.get('SELECT user_id FROM team_members WHERE team_id = ? ORDER BY joined_at LIMIT 1', [teamId]);
  if (!next) await deleteTeam(teamId);
  else if (t.owner_id === uid) await db.run('UPDATE teams SET owner_id = ? WHERE id = ?', [next.user_id, teamId]);
}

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

  // a quick answer for an uptime monitor, which also keeps a free server from going to sleep
  if (p === '/api/health' && (m === 'GET' || m === 'HEAD')) return send(res, 200, { ok: true });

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

  if (p.startsWith('/api/push/')) {
    const r = await push.route(db, req, res, u, p, m, {
      send, fail, readBody, limit: auth.limit.hit, isHttps: (q) => q.headers['x-forwarded-proto'] === 'https'
    });
    return r === false ? fail(res, 404, 'Not found.') : r;
  }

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
    for (const t of await db.all('SELECT team_id FROM team_members WHERE user_id = ?', [u.id])) await leaveTeam(t.team_id, u.id);
    await db.run('DELETE FROM items WHERE user_id = ?', [u.id]);
    await db.run('DELETE FROM push_subs WHERE user_id = ?', [u.id]);
    await db.run('DELETE FROM sessions WHERE user_id = ?', [u.id]);
    await db.run('DELETE FROM users WHERE id = ?', [u.id]);
    auth.setCookie(req, res, '', 0);
    return send(res, 200, { ok: true });
  }

  if (p === '/api/profile' && m === 'POST') {
    const b = await readBody(req, 1024);
    const name = cleanName(b.name, 60);
    await db.run('UPDATE users SET name = ? WHERE id = ?', [name, u.id]);
    return send(res, 200, { user: publicUser(Object.assign({}, u, { name })) });
  }

  if (p === '/api/shared' && m === 'GET') {
    const s = await sharedWith(u.id);
    return send(res, 200, { teams: await teamsFor(u.id), tasks: s.tasks, notes: s.notes });
  }

  if (p === '/api/teams' && m === 'POST') {
    const b = await readBody(req, 1024);
    if (!auth.limit.hit('team-new:' + u.id, 20)) return fail(res, 429, TOO_MANY);
    const name = cleanName(b.name, 60);
    if (!name) return fail(res, 400, 'Give your team a name.');
    const n = await db.get('SELECT COUNT(*) AS n FROM team_members WHERE user_id = ?', [u.id]);
    if (Number(n.n) >= MAX_TEAMS) return fail(res, 400, `You can be in up to ${MAX_TEAMS} teams. Leave one first.`);
    const id = crypto.randomUUID(), now = Date.now();
    await db.run('INSERT INTO teams (id, name, code, owner_id, created_at) VALUES (?, ?, ?, ?, ?)', [id, name, await newTeamCode(), u.id, now]);
    await db.run('INSERT INTO team_members (team_id, user_id, joined_at) VALUES (?, ?, ?)', [id, u.id, now]);
    return send(res, 200, { teams: await teamsFor(u.id), team: id });
  }

  if (p === '/api/teams/join' && m === 'POST') {
    const b = await readBody(req, 1024);
    if (!auth.limit.hit('join:' + u.id, 20) || !auth.limit.hit('join-ip:' + ip, 60)) return fail(res, 429, TOO_MANY);
    const code = auth.normCode(b.code);
    if (code.length !== 10) return fail(res, 400, 'Enter the 10-character team code, for example KQ7MX-P4RAH.');
    const t = await db.get('SELECT id, name FROM teams WHERE code = ?', [code]);
    if (!t) return fail(res, 404, 'No team has that code. Check it with your teammate.');
    if (!(await isMember(t.id, u.id))) {
      const mine = await db.get('SELECT COUNT(*) AS n FROM team_members WHERE user_id = ?', [u.id]);
      if (Number(mine.n) >= MAX_TEAMS) return fail(res, 400, `You can be in up to ${MAX_TEAMS} teams. Leave one first.`);
      const size = await db.get('SELECT COUNT(*) AS n FROM team_members WHERE team_id = ?', [t.id]);
      if (Number(size.n) >= MAX_MEMBERS) return fail(res, 400, `This team is full (${MAX_MEMBERS} people).`);
      await db.run('INSERT INTO team_members (team_id, user_id, joined_at) VALUES (?, ?, ?) ON CONFLICT (team_id, user_id) DO NOTHING', [t.id, u.id, Date.now()]);
    }
    return send(res, 200, { teams: await teamsFor(u.id), team: t.id, name: t.name });
  }

  const tAct = p.match(new RegExp('^/api/teams/' + ID_PART + '(?:/(leave|code)|/members/' + ID_PART + ')?$'));
  if (tAct) {
    const [, teamId, act, memberId] = tAct;
    await readBody(req, 1024);
    const t = await db.get('SELECT owner_id FROM teams WHERE id = ?', [teamId]);
    if (!t || !(await isMember(teamId, u.id))) return fail(res, 404, 'That team was not found. It may have been deleted.');
    const owner = t.owner_id === u.id;
    const done = async () => send(res, 200, { teams: await teamsFor(u.id) });
    if (act === 'leave' && m === 'POST') { await leaveTeam(teamId, u.id); return done(); }
    if (!owner) return fail(res, 403, 'Only the team owner can do that.');
    if (act === 'code' && m === 'POST') {
      await db.run('UPDATE teams SET code = ? WHERE id = ?', [await newTeamCode(), teamId]);
      return done();
    }
    if (memberId && m === 'DELETE') {
      if (memberId === u.id) return fail(res, 400, 'Use Leave team to leave your own team.');
      if (await isMember(teamId, memberId)) await leaveTeam(teamId, memberId);
      return done();
    }
    if (!act && !memberId && m === 'DELETE') { await deleteTeam(teamId); return done(); }
    return fail(res, 405, 'Not allowed.');
  }

  const route = p.match(/^\/api\/(tasks|notes|rstate)(?:\/([A-Za-z0-9_-]{1,60}))?$/);
  if (!route) return fail(res, 404, 'Not found.');
  const coll = route[1];
  const itemId = route[2];
  const shareable = coll !== 'rstate';

  if (!itemId && m === 'GET') {
    const rows = await db.all('SELECT id, data, team_id FROM items WHERE user_id = ? AND coll = ?', [u.id, coll]);
    return send(res, 200, {
      items: rows.map((r) => Object.assign(JSON.parse(r.data), { id: r.id }, shareable ? { team: r.team_id || '' } : {}))
    });
  }

  if (itemId && m === 'PUT') {
    const b = await readBody(req, coll === 'notes' ? LIMITS.noteBytes : coll === 'rstate' ? LIMITS.rstateBytes : LIMITS.taskBytes);
    const clean = coll === 'notes' ? cleanNote : coll === 'rstate' ? cleanRstate : cleanTask;
    const item = clean(Object.assign({}, b, { id: itemId }));
    if (!item) return fail(res, 400, 'That item could not be saved.');
    delete item.id;
    // Only share with a team the person is still in; otherwise keep it private.
    let teamId = null;
    if (shareable) {
      if (item.team && (await isMember(item.team, u.id))) teamId = item.team;
      item.team = teamId || '';
    }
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
      `INSERT INTO items (user_id, coll, id, data, updated_at, team_id) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (user_id, coll, id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at, team_id = excluded.team_id`,
      [u.id, coll, itemId, JSON.stringify(item), Date.now(), teamId]);
    return send(res, 200, { ok: true, team: teamId || '' });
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
  push.startLoop(db);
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
