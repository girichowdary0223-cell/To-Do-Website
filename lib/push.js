'use strict';
// Web Push: at a reminder's time the server sends it to the person's browser, which shows it as a
// notification even when the site's tab is in the background, paused or unloaded by the browser to
// save memory. Uses the browsers' standard push services; nothing to sign up for, no extra packages.
//
// It sends to every browser where the person is logged in and allowed pop-up alerts, whether or
// not a tab of the site is open there; logging out on that browser stops it. A browser whose page
// already rang a reminder is not sent it again.
const crypto = require('node:crypto');

const b64u = (buf) => Buffer.from(buf).toString('base64url');
const SCAN_MS = Number(process.env.PUSH_SCAN_MS) || 15000; // how often to look for reminders that are due
const GRACE = 10 * 60 * 1000; // a reminder more than 10 minutes late is not sent
const ALIVE = 150 * 1000;     // an open tab checks in every minute; after this it may be paused
// a running tab rings a reminder itself and says so; wait this long before sending it there anyway
const PAGE_WAIT = process.env.PUSH_PAGE_WAIT_MS !== undefined ? Number(process.env.PUSH_PAGE_WAIT_MS) : 8000;
const TAG_OWN = /^task-([A-Za-z0-9_-]{1,60})$/, TAG_TEAM = /^task-([0-9a-f-]{36}):([A-Za-z0-9_-]{1,60})$/;
let awakeWanted = false;      // a reminder is coming up for someone who gets alerts
const MAX_SUBS = 10;          // browsers per person
// Push services of Chrome/Android, Firefox, Edge and Safari. Nothing else is ever contacted.
const HOSTS = ['fcm.googleapis.com', 'android.googleapis.com', 'updates.push.services.mozilla.com', '.notify.windows.com', '.push.apple.com'];
const TEST_PREFIX = process.env.PUSH_TEST_PREFIX || ''; // only for the automatic checks

function okEndpoint(e) {
  if (typeof e !== 'string' || e.length > 1000) return false;
  if (TEST_PREFIX && e.startsWith(TEST_PREFIX)) return true;
  let u;
  try { u = new URL(e); } catch (x) { return false; }
  if (u.protocol !== 'https:' || u.port || u.username || u.password) return false;
  return HOSTS.some((h) => (h.startsWith('.') ? u.hostname.endsWith(h) : u.hostname === h));
}

function okKeys(k) {
  if (!k || typeof k !== 'object') return false;
  try {
    const p = Buffer.from(String(k.p256dh || ''), 'base64url');
    const a = Buffer.from(String(k.auth || ''), 'base64url');
    return p.length === 65 && p[0] === 4 && a.length === 16;
  } catch (x) { return false; }
}

function okZone(tz) {
  if (typeof tz !== 'string' || tz.length > 64) return false;
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch (x) { return false; }
}

// "2026-12-25" + "09:30" in a time zone -> the moment in ms
const fmts = new Map();
function zoneOffset(ms, tz) {
  let f = fmts.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' });
    fmts.set(tz, f);
  }
  const p = {};
  for (const x of f.formatToParts(ms)) p[x.type] = Number(x.value);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(ms / 1000) * 1000;
}
function localTime(date, time, tz) {
  const [y, m, d] = date.split('-').map(Number);
  const [hh, mm] = time.split(':').map(Number);
  const wall = Date.UTC(y, m - 1, d, hh, mm);
  let t = wall - zoneOffset(wall, tz);
  t = wall - zoneOffset(t, tz); // second pass settles daylight-saving changes
  return t;
}

// The server's own key pair (VAPID), made once and kept in the database.
let keysP = null;
function vapidKeys(db) {
  if (!keysP) {
    keysP = (async () => {
      let row = await db.get("SELECT v FROM settings WHERE k = 'vapid'");
      if (!row) {
        const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
        await db.run("INSERT INTO settings (k, v) VALUES ('vapid', ?) ON CONFLICT (k) DO NOTHING", [JSON.stringify(privateKey.export({ format: 'jwk' }))]);
        row = await db.get("SELECT v FROM settings WHERE k = 'vapid'");
      }
      const jwk = JSON.parse(row.v);
      const pub = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')]);
      return { key: crypto.createPrivateKey({ key: jwk, format: 'jwk' }), pub: b64u(pub) };
    })().catch((e) => { keysP = null; throw e; });
  }
  return keysP;
}

// Encrypts the message so only that browser can read it (RFC 8291, aes128gcm).
function encrypt(text, p256dh, authSecret) {
  const ua = Buffer.from(p256dh, 'base64url');
  const secret = Buffer.from(authSecret, 'base64url');
  const ecdh = crypto.createECDH('prime256v1');
  const as = ecdh.generateKeys();
  const shared = ecdh.computeSecret(ua);
  const ikm = Buffer.from(crypto.hkdfSync('sha256', shared, secret, Buffer.concat([Buffer.from('WebPush: info\0'), ua, as]), 32));
  const salt = crypto.randomBytes(16);
  const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const c = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const body = Buffer.concat([c.update(Buffer.concat([Buffer.from(text, 'utf8'), Buffer.from([2])])), c.final(), c.getAuthTag()]);
  const head = Buffer.alloc(21);
  salt.copy(head, 0);
  head.writeUInt32BE(4096, 16);
  head.writeUInt8(as.length, 20);
  return Buffer.concat([head, as, body]);
}

function vapidHeader(endpoint, keys, subject) {
  const head = b64u(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const claims = b64u(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: subject }));
  const sig = crypto.sign('sha256', Buffer.from(head + '.' + claims), { key: keys.key, dsaEncoding: 'ieee-p1363' });
  return `vapid t=${head}.${claims}.${b64u(sig)}, k=${keys.pub}`;
}

async function sendPush(sub, message, keys) {
  const r = await fetch(sub.endpoint, {
    method: 'POST',
    headers: {
      Authorization: vapidHeader(sub.endpoint, keys, sub.subject || 'mailto:reminders@invalid'),
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
      TTL: '300', // if the browser is not running, drop it after 5 minutes
      Urgency: 'high'
    },
    body: encrypt(JSON.stringify(message), sub.p256dh, sub.auth),
    signal: AbortSignal.timeout(10000)
  });
  return r.status;
}

const parse = (s) => { try { return JSON.parse(s); } catch (e) { return null; } };
const subId = (endpoint) => crypto.createHash('sha256').update(endpoint).digest('base64url').slice(0, 40);
// same key the page uses for its own state of a team reminder
const rKey = (owner, id) => (owner.replace(/-/g, '') + '_' + id).slice(0, 60);

/* ---------- the routes: /api/push/... (the person is logged in) ---------- */
async function route(db, req, res, u, p, m, h) {
  if (p === '/api/push/key' && m === 'GET') return h.send(res, 200, { key: (await vapidKeys(db)).pub });

  if (p === '/api/push/subscribe' && m === 'POST') {
    const b = await h.readBody(req, 4096);
    if (!h.limit('push:' + u.id, 120)) return h.fail(res, 429, 'Too many requests.');
    if (!okEndpoint(b.endpoint) || !okKeys(b.keys)) return h.fail(res, 400, 'This browser cannot get reminder alerts from the server.');
    const tz = okZone(b.tz) ? b.tz : 'UTC';
    const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
    const subject = /^[a-z0-9.-]+(:\d+)?$/i.test(host) ? (h.isHttps(req) ? 'https://' : 'http://') + host : 'mailto:reminders@invalid';
    const now = Date.now(), id = subId(b.endpoint);
    await db.run(
      `INSERT INTO push_subs (id, user_id, session_hash, endpoint, p256dh, auth, tz, subject, open, seen_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
       ON CONFLICT (id) DO UPDATE SET user_id = excluded.user_id, session_hash = excluded.session_hash,
         endpoint = excluded.endpoint, p256dh = excluded.p256dh, auth = excluded.auth, tz = excluded.tz,
         subject = excluded.subject, open = 1, seen_at = excluded.seen_at`,
      [id, u.id, u.sessionHash, b.endpoint, b.keys.p256dh, b.keys.auth, tz, subject, now, now]);
    const extra = await db.all('SELECT id FROM push_subs WHERE user_id = ? ORDER BY seen_at DESC', [u.id]);
    for (const x of extra.slice(MAX_SUBS)) await db.run('DELETE FROM push_subs WHERE id = ?', [x.id]);
    return h.send(res, 200, { ok: true });
  }

  // a running tab checks in every minute
  if (p === '/api/push/beat' && m === 'POST') {
    const b = await h.readBody(req, 2048);
    if (typeof b.endpoint !== 'string' || b.endpoint.length > 1000) return h.fail(res, 400, 'Bad request.');
    const id = subId(b.endpoint);
    if (!(await db.get('SELECT id FROM push_subs WHERE id = ? AND user_id = ?', [id, u.id]))) {
      return h.send(res, 200, { ok: false }); // not known here: the page subscribes again
    }
    await db.run('UPDATE push_subs SET open = 1, seen_at = ?, session_hash = ? WHERE id = ?', [Date.now(), u.sessionHash, id]);
    return h.send(res, 200, { ok: true });
  }

  // the browser showed the alert: remember it rang, so the page does not ring it again later.
  // (Only after it was shown: a laptop that was asleep never gets it, and its page rings on waking.)
  if (p === '/api/push/shown' && m === 'POST') {
    const b = await h.readBody(req, 2048);
    if (!h.limit('push:' + u.id, 120)) return h.fail(res, 429, 'Too many requests.');
    const tag = String(b.tag || ''), at = Number(b.at) || 0, base = Number(b.base) || 0;
    let x;
    if ((x = TAG_OWN.exec(tag))) {
      const row = await db.get("SELECT data FROM items WHERE user_id = ? AND coll = 'tasks' AND id = ?", [u.id, x[1]]);
      const t = row && parse(row.data);
      if (t && !t.done && !t.fired && (!Number(t.snz) || Number(t.snz) === at)) {
        t.fired = true;
        await db.run("UPDATE items SET data = ? WHERE user_id = ? AND coll = 'tasks' AND id = ? AND data = ?", [JSON.stringify(t), u.id, x[1], row.data]);
      }
    } else if ((x = TAG_TEAM.exec(tag)) && base) {
      const ok = await db.get(
        `SELECT 1 AS ok FROM items i JOIN team_members mo ON mo.team_id = i.team_id AND mo.user_id = i.user_id
         JOIN team_members mv ON mv.team_id = i.team_id AND mv.user_id = ?
         WHERE i.user_id = ? AND i.coll = 'tasks' AND i.id = ?`, [u.id, x[1], x[2]]);
      if (ok) {
        await db.run(
          `INSERT INTO items (user_id, coll, id, data, updated_at) VALUES (?, 'rstate', ?, ?, ?)
           ON CONFLICT (user_id, coll, id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at`,
          [u.id, rKey(x[1], x[2]), JSON.stringify({ at: base, fired: true, snz: at && at !== base ? at : 0 }), Date.now()]);
      }
    }
    return h.send(res, 200, { ok: true });
  }

  // a page rang a reminder itself: that browser (if it gets alerts) needs no alert for it, and the
  // reminder counts as rung, so the person's other browsers still get theirs
  if (p === '/api/push/rang' && m === 'POST') {
    const b = await h.readBody(req, 2048);
    if (!h.limit('push:' + u.id, 120)) return h.fail(res, 429, 'Too many requests.');
    const tag = String(b.tag || ''), at = Number(b.at) || 0;
    if (!(TAG_OWN.test(tag) || TAG_TEAM.test(tag)) || !(at > 0)) return h.fail(res, 400, 'Bad request.');
    const now = Date.now();
    const add = (sid) => db.run('INSERT INTO push_sent (sub_id, item_key, due_at, sent_at) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING', [sid, tag, at, now]);
    await add('-u:' + u.id);
    if (typeof b.endpoint === 'string' && b.endpoint.length <= 1000) {
      const id = subId(b.endpoint);
      if (await db.get('SELECT id FROM push_subs WHERE id = ? AND user_id = ?', [id, u.id])) await add(id);
    }
    return h.send(res, 200, { ok: true });
  }

  if (p === '/api/push/subscribe' && m === 'DELETE') {
    const b = await h.readBody(req, 2048);
    if (typeof b.endpoint === 'string') await db.run('DELETE FROM push_subs WHERE id = ? AND user_id = ?', [subId(b.endpoint), u.id]);
    return h.send(res, 200, { ok: true });
  }
  return false;
}

/* ---------- every few seconds: send the reminders that are due ---------- */
function startLoop(db) {
  let busy = false, lastClean = 0;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try { await scan(db); } catch (e) { console.error('Reminder alerts:', e.message); }
    try {
      if (Date.now() - lastClean > 3600 * 1000) {
        lastClean = Date.now();
        await db.run('DELETE FROM push_sent WHERE sent_at < ?', [Date.now() - 3 * 24 * 3600 * 1000]);
        await db.run('DELETE FROM push_subs WHERE session_hash NOT IN (SELECT token_hash FROM sessions)');
      }
    } catch (e) { /* try again later */ }
    busy = false;
  };
  const timer = setInterval(tick, SCAN_MS);
  timer.unref();
  setTimeout(tick, 1000).unref();
  keepAwake(db);
  return timer;
}

// Optional, for free hosting that sleeps after 15 quiet minutes (like Render's free plan): with
// KEEP_AWAKE=on, the server visits its own address every 10 minutes, but only while a reminder is
// coming up for someone who gets alerts, so they still go out on time. With nothing coming up it
// may sleep; adding a reminder means visiting the site, which wakes it.
function keepAwake(db) {
  const on = /^(1|on|yes|true)$/i.test(process.env.KEEP_AWAKE || '');
  const url = process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || '';
  if (!on || !/^https?:\/\//.test(url)) return;
  setInterval(async () => {
    try {
      if (awakeWanted) await fetch(url.replace(/\/+$/, '') + '/api/health', { signal: AbortSignal.timeout(15000) });
    } catch (e) { /* try again next time */ }
  }, 10 * 60 * 1000).unref();
}

async function scan(db) {
  const now = Date.now();
  const subs = await db.all(
    `SELECT p.* FROM push_subs p JOIN sessions s ON s.token_hash = p.session_hash
     WHERE s.expires_at > ?`, [now]);
  if (!subs.length) { awakeWanted = false; return; }
  const users = [...new Set(subs.map((s) => s.user_id))];
  const qs = users.map(() => '?').join(', ');
  const own = await db.all(`SELECT user_id, id, data FROM items WHERE coll = 'tasks' AND user_id IN (${qs})`, users);
  const shared = await db.all(
    `SELECT mv.user_id AS viewer, i.user_id AS owner, i.id, i.data, u.name, u.login_display
     FROM items i
     JOIN team_members mo ON mo.team_id = i.team_id AND mo.user_id = i.user_id
     JOIN team_members mv ON mv.team_id = i.team_id
     JOIN users u ON u.id = i.user_id
     WHERE i.coll = 'tasks' AND i.team_id IS NOT NULL AND mv.user_id IN (${qs}) AND mv.user_id <> i.user_id`, users);
  const rstate = await db.all(`SELECT user_id, id, data FROM items WHERE coll = 'rstate' AND user_id IN (${qs})`, users);
  // sent: this browser has it already (sent, or its page rang it). rang: it rang somewhere for this person
  const subUser = new Map(subs.map((s) => [s.id, s.user_id]));
  const sent = new Set(), rang = new Set();
  for (const r of await db.all('SELECT sub_id, item_key, due_at FROM push_sent WHERE sent_at > ?', [now - 3 * GRACE])) {
    sent.add(r.sub_id + '|' + r.item_key + '|' + r.due_at);
    const who = r.sub_id.startsWith('-u:') ? r.sub_id.slice(3) : subUser.get(r.sub_id);
    if (who) rang.add(who + '|' + r.item_key + '|' + r.due_at);
  }
  const rs = new Map(rstate.map((r) => [r.user_id + '|' + r.id, r]));

  let ahead = false;
  const jobs = []; // { sub, key, due, message }
  const consider = (sub, key, due, fired, message) => {
    if (due > now) { ahead = true; return; }
    if (now - due > GRACE) return;
    // "rung" without ringing anywhere: e.g. its time had already passed when it was set
    if (fired && !rang.has(sub.user_id + '|' + key + '|' + due)) return;
    if (sent.has(sub.id + '|' + key + '|' + due)) return;
    // a running tab in this browser rings it itself (and says so): give it a moment
    if (now - Number(sub.seen_at) < ALIVE && now - due < PAGE_WAIT) return;
    jobs.push({ sub, key, due, message });
  };
  for (const sub of subs) {
    for (const row of own) {
      if (row.user_id !== sub.user_id) continue;
      const t = parse(row.data);
      if (!t || t.done || !t.time || !/^\d{4}-\d{2}-\d{2}$/.test(t.date)) continue;
      const due = Number(t.snz) || localTime(t.date, t.time, sub.tz);
      consider(sub, 'task-' + row.id, due, t.fired, { tag: 'task-' + row.id, text: t.text, at: due });
    }
    for (const row of shared) {
      if (row.viewer !== sub.user_id) continue;
      const t = parse(row.data);
      if (!t || t.done || !t.tr || !t.time || !/^\d{4}-\d{2}-\d{2}$/.test(t.date)) continue;
      const base = localTime(t.date, t.time, sub.tz);
      const key = rKey(row.owner, row.id);
      const stRow = rs.get(sub.user_id + '|' + key);
      const st = stRow && parse(stRow.data);
      const mine = st && Number(st.at) === base ? st : null;
      const due = (mine && Number(mine.snz)) || base;
      const tag = 'task-' + row.owner + ':' + row.id;
      consider(sub, tag, due, mine && mine.fired, { tag, text: t.text, at: due, base, by: row.name || row.login_display });
    }
  }
  awakeWanted = ahead || jobs.length > 0;
  if (!jobs.length) return;
  const keys = await vapidKeys(db);
  const gone = new Set();
  for (const j of jobs) {
    const k = j.sub.id + '|' + j.key + '|' + j.due;
    if (sent.has(k) || gone.has(j.sub.id)) continue;
    let status;
    try { status = await sendPush(j.sub, j.message, keys); } catch (e) { continue; } // network trouble: try again next round
    if (status === 404 || status === 410) { gone.add(j.sub.id); await db.run('DELETE FROM push_subs WHERE id = ?', [j.sub.id]); continue; }
    if (status >= 500 || status === 429) continue;
    sent.add(k);
    await db.run('INSERT INTO push_sent (sub_id, item_key, due_at, sent_at) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING', [j.sub.id, j.key, j.due, now]);
  }
}

module.exports = { route, startLoop, vapidKeys, encrypt, localTime, okEndpoint, subId };
