'use strict';
// End-to-end checks of the server API. Run with:  npm test
// Uses a temporary SQLite database, or PostgreSQL when DATABASE_URL is set.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');

const PORT = 3900 + Math.floor(Math.random() * 90);
const BASE = `http://127.0.0.1:${PORT}`;
// Fresh accounts every run, so the checks can be repeated on a PostgreSQL database that keeps its data.
const RUN = Math.random().toString(36).slice(2, 8);
const ASHA = `asha.${RUN}@example.com`;
const PH = String(Math.floor(1e8 + Math.random() * 9e8)); // 9 digits after the leading 9
let proc;
let dataDir;

// A stand-in for a browser push service (like Chrome's): records what the server sends.
const pushed = [];
let pushReply = 201;
const pushSvc = http.createServer((req, res) => {
  const parts = [];
  req.on('data', (d) => parts.push(d));
  req.on('end', () => { pushed.push({ path: req.url, headers: req.headers, body: Buffer.concat(parts) }); res.writeHead(pushReply); res.end(); });
});
const PUSH_PORT = PORT + 100;

before(async () => {
  await new Promise((r) => pushSvc.listen(PUSH_PORT, '127.0.0.1', r));
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'planner-test-'));
  proc = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(__dirname, '..', 'server.js')], {
    env: Object.assign({}, process.env, { PORT: String(PORT), DATA_DIR: dataDir, PUSH_SCAN_MS: '300', PUSH_PAGE_WAIT_MS: '0', PUSH_TEST_PREFIX: `http://127.0.0.1:${PUSH_PORT}/` }),
    stdio: ['ignore', 'pipe', 'inherit']
  });
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('server did not start')), 10000);
    proc.stdout.on('data', (d) => { if (String(d).includes('running')) { clearTimeout(t); resolve(); } });
    proc.on('exit', (c) => reject(new Error('server exited ' + c)));
  });
});
after(() => { proc.kill(); pushSvc.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });

// a tiny browser: keeps its own login cookie
function client() {
  let cookie = '';
  return async function call(method, url, body, headers) {
    const h = Object.assign({}, headers);
    if (cookie) h.Cookie = cookie;
    if (body !== undefined) h['Content-Type'] = h['Content-Type'] || 'application/json';
    const r = await fetch(BASE + url, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
    const set = r.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0].endsWith('=') ? '' : set.split(';')[0];
    let json = null;
    try { json = await r.json(); } catch (e) { /* not json */ }
    return { status: r.status, json, headers: r.headers };
  };
}

const a = client();
const b = client();
let codeA;

test('home page loads with security headers', async () => {
  const r = await fetch(BASE + '/');
  assert.equal(r.status, 200);
  assert.match(await r.text(), /Create account/);
  assert.match(r.headers.get('content-security-policy'), /default-src 'self'/);
  assert.equal(r.headers.get('x-frame-options'), 'DENY');
  assert.equal(r.headers.get('x-planner'), '1');
  assert.equal((await fetch(BASE + '/../server.js')).status, 404);
  assert.equal((await fetch(BASE + '/lib/auth.js')).status, 404);
});

test('not logged in: no data', async () => {
  assert.deepEqual((await a('GET', '/api/me')).json, { user: null });
  assert.equal((await a('GET', '/api/tasks')).status, 401);
});

test('sign up with email', async () => {
  const r = await a('POST', '/api/signup', { login: `Asha.${RUN}@Example.com `, via: 'email', password: 'sunflower-42', name: 'Asha' });
  assert.equal(r.status, 200);
  assert.equal(r.json.user.login, ASHA);
  assert.match(r.json.recoveryCode, /^[A-Z0-9]{5}-[A-Z0-9]{5}$/);
  codeA = r.json.recoveryCode;
  assert.equal((await a('GET', '/api/me')).json.user.name, 'Asha');
});

test('rejects bad sign-ups', async () => {
  const c = client();
  assert.equal((await c('POST', '/api/signup', { login: ASHA, via: 'email', password: 'another-pass' })).status, 409);
  assert.equal((await c('POST', '/api/signup', { login: 'not-an-email', via: 'email', password: 'another-pass' })).status, 400);
  assert.equal((await c('POST', '/api/signup', { login: 'x@y.com', via: 'email', password: 'short' })).status, 400);
  const noCode = await c('POST', '/api/signup', { login: '98765 43210', via: 'phone', password: 'another-pass' });
  assert.equal(noCode.status, 400);
  assert.match(noCode.json.error, /country code/);
});

test('sign up and log in with a mobile number', async () => {
  const r = await b('POST', '/api/signup', { login: `+91 9${PH.slice(0, 4)}-${PH.slice(4)}`, via: 'phone', password: 'mango-season' });
  assert.equal(r.status, 200);
  assert.equal(r.json.user.login, `+919${PH}`);
  const c = client();
  assert.equal((await c('POST', '/api/login', { login: `919${PH}`, via: 'phone', password: 'mango-season' })).status, 200);
  assert.equal((await c('POST', '/api/login', { login: `+91 9${PH.slice(0, 4)} ${PH.slice(4)}`, via: 'phone', password: 'wrong-pass' })).status, 401);
});

test('each person only sees their own tasks and notes', async () => {
  const task = { text: 'Call the bank', date: '2026-12-16', time: '16:00', done: false, created: 1 };
  assert.equal((await a('PUT', '/api/tasks/t1', task)).status, 200);
  assert.equal((await a('PUT', '/api/notes/n1', { kind: 'meeting', title: 'Weekly', points: [{ id: 'p1', t: 'Launch', imp: true }] })).status, 200);
  const mine = (await a('GET', '/api/tasks')).json.items;
  assert.equal(mine.length, 1);
  assert.equal(mine[0].text, 'Call the bank');
  assert.equal(mine[0].id, 't1');
  assert.equal((await a('GET', '/api/notes')).json.items[0].points[0].imp, true);
  assert.deepEqual((await b('GET', '/api/tasks')).json.items, []);
  assert.deepEqual((await b('GET', '/api/notes')).json.items, []);
  // B writing the same id creates B's own copy, A's stays untouched
  await b('PUT', '/api/tasks/t1', Object.assign({}, task, { text: 'Not yours' }));
  assert.equal((await a('GET', '/api/tasks')).json.items[0].text, 'Call the bank');
  await b('DELETE', '/api/tasks/t1', {});
  assert.equal((await a('GET', '/api/tasks')).json.items.length, 1);
  // update and delete
  await a('PUT', '/api/tasks/t1', Object.assign({}, task, { done: true }));
  assert.equal((await a('GET', '/api/tasks')).json.items[0].done, true);
  await a('DELETE', '/api/tasks/t1', {});
  assert.equal((await a('GET', '/api/tasks')).json.items.length, 0);
});

test('rejects bad or oversized items', async () => {
  assert.equal((await a('PUT', '/api/tasks/t2', { text: 'x', date: 'tomorrow' })).status, 400);
  assert.equal((await a('PUT', '/api/tasks/bad%20id', { text: 'x', date: '2026-12-16' })).status, 404);
  assert.equal((await a('PUT', '/api/notes/n2', { body: 'x'.repeat(400 * 1024) })).status, 413);
  const r = await a('PUT', '/api/tasks/t3', { text: '<img src=x onerror=alert(1)>', date: '2026-12-16', extra: 'dropped' });
  assert.equal(r.status, 200);
  const t3 = (await a('GET', '/api/tasks')).json.items.find((t) => t.id === 't3');
  assert.equal(t3.extra, undefined);
});

test('notes checklist keeps which lines are ticked', async () => {
  const note = { kind: 'meeting', title: 'Checklist', body: 'Book room\nSend agenda\nOrder lunch', checks: [2, 0, 0, 7, -1, 1.5, 'x'] };
  assert.equal((await a('PUT', '/api/notes/n3', note)).status, 200);
  let n3 = (await a('GET', '/api/notes')).json.items.find((n) => n.id === 'n3');
  // only real line numbers are kept, without repeats, in order
  assert.deepEqual(n3.checks, [0, 2]);
  assert.equal(n3.body, 'Book room\nSend agenda\nOrder lunch');
  // older notes saved without ticks read back with none
  assert.equal((await a('PUT', '/api/notes/n4', { kind: 'thought', body: 'Just text' })).status, 200);
  assert.deepEqual((await a('GET', '/api/notes')).json.items.find((n) => n.id === 'n4').checks, []);
  // casual information notes keep their type
  assert.equal((await a('PUT', '/api/notes/n5', { kind: 'casual', title: 'Useful numbers', body: 'Plumber 98765' })).status, 200);
  assert.equal((await a('GET', '/api/notes')).json.items.find((n) => n.id === 'n5').kind, 'casual');
  // untick everything
  await a('PUT', '/api/notes/n3', Object.assign({}, note, { checks: [] }));
  n3 = (await a('GET', '/api/notes')).json.items.find((n) => n.id === 'n3');
  assert.deepEqual(n3.checks, []);
});

test('blocks requests from other websites', async () => {
  assert.equal((await a('POST', '/api/logout', {}, { Origin: 'https://evil.example' })).status, 403);
  assert.equal((await a('PUT', '/api/tasks/t4', { text: 'x', date: '2026-12-16' }, { 'Content-Type': 'text/plain' })).status, 415);
  assert.equal((await a('GET', '/api/me')).json.user.login, ASHA);
});

test('teams: tasks and notes are shared only with team members', async () => {
  const [x, y, z] = [client(), client(), client()];
  for (const [c, n] of [[x, 'xena'], [y, 'yuri'], [z, 'zoe']]) {
    assert.equal((await c('POST', '/api/signup', { login: `${n}.${RUN}@example.com`, via: 'email', password: 'team-pass-1', name: n })).status, 200);
  }
  assert.equal((await x('POST', '/api/teams', { name: '   ' })).status, 400);
  const made = await x('POST', '/api/teams', { name: '  Marketing   team ' });
  assert.equal(made.status, 200);
  const team = made.json.teams[0];
  assert.equal(team.name, 'Marketing team');
  assert.equal(team.owner, true);
  assert.match(team.code, /^[A-Z0-9]{5}-[A-Z0-9]{5}$/);

  // joining needs the right code; it is forgiving about case and spaces
  assert.equal((await y('POST', '/api/teams/join', { code: 'AAAAA-AAAAA' })).status, 404);
  const joined = await y('POST', '/api/teams/join', { code: team.code.toLowerCase().replace('-', ' ') });
  assert.equal(joined.status, 200);
  assert.equal(joined.json.teams[0].members.length, 2);
  assert.equal(joined.json.teams[0].owner, false);

  // xena shares a task (with a team reminder) and a note, and keeps one task private
  await x('PUT', '/api/tasks/s1', { text: 'Team standup', date: '2026-12-24', time: '10:00', team: team.id, tr: true, fired: true, snz: 5 });
  await x('PUT', '/api/tasks/p1', { text: 'Private dentist', date: '2026-12-24', time: '11:00' });
  await x('PUT', '/api/notes/sn1', { kind: 'meeting', title: 'Agenda', body: 'Budget\nHiring', checks: [1], team: team.id, points: [{ id: 'p1', t: 'Launch date' }] });
  assert.equal((await x('GET', '/api/tasks')).json.items.find((t) => t.id === 's1').team, team.id);

  // yuri sees exactly the shared ones, with who shared them; xena's own reminder state stays hers
  const sy = (await y('GET', '/api/shared')).json;
  assert.deepEqual(sy.tasks.map((t) => t.text), ['Team standup']);
  assert.equal(sy.tasks[0].by, 'xena');
  assert.equal(sy.tasks[0].tr, true);
  assert.equal(sy.tasks[0].teamName, 'Marketing team');
  assert.equal(sy.tasks[0].fired, undefined);
  assert.equal(sy.tasks[0].snz, undefined);
  assert.equal(sy.notes[0].title, 'Agenda');
  assert.deepEqual(sy.notes[0].checks, [1]);
  assert.equal(sy.notes[0].points[0].t, 'Launch date');

  // zoe is not in the team: sees nothing, and cannot share into it
  const sz = (await z('GET', '/api/shared')).json;
  assert.deepEqual([sz.teams, sz.tasks, sz.notes], [[], [], []]);
  assert.equal((await z('PUT', '/api/tasks/zz', { text: 'Sneaky', date: '2026-12-24', team: team.id })).json.team, '');
  assert.equal((await y('GET', '/api/shared')).json.tasks.length, 1);
  assert.equal((await z('POST', `/api/teams/${team.id}/leave`, {})).status, 404);

  // only the owner can change the code or remove people
  assert.equal((await y('POST', `/api/teams/${team.id}/code`, {})).status, 403);
  assert.equal((await y('DELETE', `/api/teams/${team.id}/members/${team.members[0].uid}`, {})).status, 403);
  assert.equal((await y('DELETE', `/api/teams/${team.id}`, {})).status, 403);

  // each member keeps their own state of a team reminder (when it rang, snoozes)
  assert.equal((await y('PUT', '/api/rstate/abc_s1', { at: 1, fired: true, snz: 0, extra: 'x' })).status, 200);
  assert.deepEqual((await y('GET', '/api/rstate')).json.items, [{ id: 'abc_s1', at: 1, fired: true, snz: 0 }]);

  // a new code replaces the old one
  const fresh = (await x('POST', `/api/teams/${team.id}/code`, {})).json.teams[0].code;
  assert.notEqual(fresh, team.code);
  assert.equal((await z('POST', '/api/teams/join', { code: team.code })).status, 404);
  assert.equal((await z('POST', '/api/teams/join', { code: fresh })).status, 200);
  assert.equal((await z('GET', '/api/shared')).json.tasks.length, 1);

  // the owner removes zoe: she stops seeing the team's items
  const zid = (await x('GET', '/api/shared')).json.teams[0].members.find((m) => m.name === 'zoe').uid;
  assert.equal((await x('DELETE', `/api/teams/${team.id}/members/${zid}`, {})).status, 200);
  assert.deepEqual((await z('GET', '/api/shared')).json.tasks, []);

  // making a task private again hides it from the team
  await x('PUT', '/api/tasks/s1', { text: 'Team standup', date: '2026-12-24', time: '10:00', team: '', tr: true });
  assert.deepEqual((await y('GET', '/api/shared')).json.tasks, []);

  // yuri shares a note, then leaves the team: the note becomes private again
  await y('PUT', '/api/notes/yn', { kind: 'thought', title: 'Idea', team: team.id });
  assert.equal((await x('GET', '/api/shared')).json.notes.length, 1);
  assert.equal((await y('POST', `/api/teams/${team.id}/leave`, {})).status, 200);
  assert.equal((await x('GET', '/api/shared')).json.notes.length, 0);
  assert.equal((await y('GET', '/api/notes')).json.items[0].team, '');

  // the last person leaving deletes the team; their shared items become private
  await x('POST', `/api/teams/${team.id}/leave`, {});
  assert.deepEqual((await x('GET', '/api/shared')).json.teams, []);
  assert.equal((await x('GET', '/api/notes')).json.items.find((n) => n.id === 'sn1').team, '');
});

test('teams: names show to teammates, and an owner who leaves passes the team on', async () => {
  const [o, q] = [client(), client()];
  await o('POST', '/api/signup', { login: `olga.${RUN}@example.com`, via: 'email', password: 'team-pass-1' });
  await q('POST', '/api/signup', { login: `quinn.${RUN}@example.com`, via: 'email', password: 'team-pass-1' });
  const t = (await o('POST', '/api/teams', { name: 'Family' })).json.teams[0];
  assert.equal((await q('POST', '/api/teams/join', { code: t.code })).status, 200);
  // with no name, teammates see the email; after adding a name they see the name
  assert.equal((await q('GET', '/api/shared')).json.teams[0].members.find((m) => !m.you).name, `olga.${RUN}@example.com`);
  assert.equal((await o('POST', '/api/profile', { name: '  Olga  ' })).json.user.name, 'Olga');
  assert.equal((await q('GET', '/api/shared')).json.teams[0].members.find((m) => !m.you).name, 'Olga');
  // olga leaves: quinn becomes the owner
  await o('POST', `/api/teams/${t.id}/leave`, {});
  const after = (await q('GET', '/api/shared')).json.teams[0];
  assert.equal(after.owner, true);
  assert.equal(after.members.length, 1);
  // deleting an account takes the person out of their teams
  await o('POST', '/api/teams/join', { code: after.code });
  assert.equal((await q('GET', '/api/shared')).json.teams[0].members.length, 2);
  assert.equal((await o('DELETE', '/api/account', { password: 'team-pass-1' })).status, 200);
  assert.equal((await q('GET', '/api/shared')).json.teams[0].members.length, 1);
});

// ---------- reminder alerts sent by the server (Web Push) ----------
// a pretend browser: its push keys, and how it reads a message (RFC 8291)
function fakeBrowser(name) {
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  const auth = crypto.randomBytes(16);
  return {
    endpoint: `http://127.0.0.1:${PUSH_PORT}/${name}`,
    keys: { p256dh: ecdh.getPublicKey().toString('base64url'), auth: auth.toString('base64url') },
    read(body) {
      const salt = body.subarray(0, 16), idlen = body[20], as = body.subarray(21, 21 + idlen), ct = body.subarray(21 + idlen);
      const ikm = Buffer.from(crypto.hkdfSync('sha256', ecdh.computeSecret(as), auth, Buffer.concat([Buffer.from('WebPush: info\0'), ecdh.getPublicKey(), as]), 32));
      const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
      const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
      const d = crypto.createDecipheriv('aes-128-gcm', cek, nonce);
      d.setAuthTag(ct.subarray(ct.length - 16));
      const pt = Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
      return JSON.parse(pt.subarray(0, pt.lastIndexOf(2)).toString('utf8'));
    }
  };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const to = (name) => pushed.filter((x) => x.path === '/' + name);
// the current minute as a date and time on the wall clock in a time zone
function wallNow(tz) {
  const p = {};
  for (const x of new Intl.DateTimeFormat('en-GB', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(Date.now())) p[x.type] = x.value;
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}

test('reminder alerts: the server sends each reminder at its time, even with no tab of the site open', async () => {
  const c = client();
  assert.equal((await c('POST', '/api/signup', { login: `push.${RUN}@example.com`, via: 'email', password: 'push-pass-1' })).status, 200);
  const key = (await c('GET', '/api/push/key')).json.key;
  assert.equal(Buffer.from(key, 'base64url').length, 65);

  // only real push services; good keys needed
  const br = fakeBrowser('laptop-' + RUN);
  assert.equal((await c('POST', '/api/push/subscribe', { endpoint: 'https://evil.example/x', keys: br.keys })).status, 400);
  assert.equal((await c('POST', '/api/push/subscribe', { endpoint: br.endpoint, keys: { p256dh: 'abc', auth: 'x' } })).status, 400);
  assert.equal((await c('POST', '/api/push/subscribe', { endpoint: br.endpoint, keys: br.keys, tz: 'Asia/Kolkata' })).status, 200);

  // a reminder due in a moment arrives once, encrypted, signed, with the task text
  await c('PUT', '/api/tasks/r1', { text: 'Call the bank', date: '2026-12-25', time: '09:00', snz: Date.now() + 700 });
  await sleep(1800);
  assert.equal(to('laptop-' + RUN).length, 1);
  const msg = to('laptop-' + RUN)[0];
  assert.match(msg.headers.authorization, /^vapid t=[\w-]+\.[\w-]+\.[\w-]+, k=[\w-]+$/);
  assert.equal(msg.headers['content-encoding'], 'aes128gcm');
  assert.equal(msg.headers.ttl, '300');
  const body = br.read(msg.body);
  assert.equal(body.text, 'Call the bank');
  assert.equal(body.tag, 'task-r1');
  // not sent again; and once the browser says it showed it, it is remembered as rung
  assert.equal((await c('GET', '/api/tasks')).json.items.find((t) => t.id === 'r1').fired, false);
  await c('POST', '/api/push/shown', { tag: body.tag, at: body.at });
  assert.equal((await c('GET', '/api/tasks')).json.items.find((t) => t.id === 'r1').fired, true);
  await sleep(900);
  assert.equal(to('laptop-' + RUN).length, 1);

  // the time on the wall clock in the browser's time zone counts (here: India)
  const w = wallNow('Asia/Kolkata');
  await c('PUT', '/api/tasks/r2', { text: 'Tea break', date: w.date, time: w.time });
  // done tasks and times more than 10 minutes ago are not sent
  await c('PUT', '/api/tasks/r3', { text: 'Already done', date: w.date, time: w.time, done: true });
  await c('PUT', '/api/tasks/r4', { text: 'Long ago', date: '2026-01-01', time: '09:00', snz: Date.now() - 3600 * 1000 });
  await sleep(1200);
  assert.deepEqual(to('laptop-' + RUN).map((x) => br.read(x.body).text).sort(), ['Call the bank', 'Tea break']);

  // this browser's own page rang it (and said so): no alert sent to it
  await c('POST', '/api/push/beat', { endpoint: br.endpoint });
  const at5 = Date.now() + 300;
  await c('PUT', '/api/tasks/r5', { text: 'Rang on the page', date: '2026-12-25', time: '09:00', snz: at5 });
  assert.equal((await c('POST', '/api/push/rang', { tag: 'task-r5', at: at5, endpoint: br.endpoint })).status, 200);
  await c('PUT', '/api/tasks/r5', { text: 'Rang on the page', date: '2026-12-25', time: '09:00', snz: at5, fired: true });
  assert.equal((await c('POST', '/api/push/rang', { tag: '<b>', at: at5 })).status, 400);
  // its time had already passed when it was set (marked rung without ringing): not sent
  const w2 = wallNow('Asia/Kolkata');
  await c('PUT', '/api/tasks/r5b', { text: 'Set for a time just passed', date: w2.date, time: w2.time, fired: true });
  await sleep(1200);
  assert.equal(to('laptop-' + RUN).length, 2);

  // no tab of the site open in this browser, and another browser's page already rang it: still sent here
  const at6 = Date.now() + 300;
  await c('PUT', '/api/tasks/r6', { text: 'Tab closed', date: '2026-12-25', time: '09:00', snz: at6 });
  await c('POST', '/api/push/rang', { tag: 'task-r6', at: at6 }); // e.g. the page on the phone rang it
  await c('PUT', '/api/tasks/r6', { text: 'Tab closed', date: '2026-12-25', time: '09:00', snz: at6, fired: true });
  await sleep(1200);
  assert.equal(to('laptop-' + RUN).length, 3);
  assert.equal(br.read(to('laptop-' + RUN)[2].body).text, 'Tab closed');
  assert.equal((await c('POST', '/api/push/away', { endpoint: br.endpoint })).status, 404); // no more "away"

  // logging out on that browser stops its alerts
  const other = client();
  await other('POST', '/api/login', { login: `push.${RUN}@example.com`, via: 'email', password: 'push-pass-1' });
  await c('POST', '/api/logout', {});
  await other('PUT', '/api/tasks/r7', { text: 'After logout', date: '2026-12-25', time: '09:00', snz: Date.now() + 300 });
  await sleep(1200);
  assert.equal(to('laptop-' + RUN).length, 3);

  // a browser that unsubscribed (push service says "gone") is forgotten
  const ph = fakeBrowser('phone-' + RUN);
  assert.equal((await other('POST', '/api/push/subscribe', { endpoint: ph.endpoint, keys: ph.keys, tz: 'UTC' })).status, 200);
  pushReply = 410;
  await other('PUT', '/api/tasks/r8', { text: 'Gone', date: '2026-12-25', time: '09:00', snz: Date.now() + 300 });
  await sleep(1200);
  pushReply = 201;
  assert.equal(to('phone-' + RUN).length, 1);
  await other('PUT', '/api/tasks/r9', { text: 'Gone again', date: '2026-12-25', time: '09:00', snz: Date.now() + 300 });
  await sleep(1200);
  assert.equal(to('phone-' + RUN).length, 1);
  assert.equal((await other('POST', '/api/push/beat', { endpoint: ph.endpoint })).json.ok, false); // the page will sign up again
});

test('reminder alerts: team reminders go to team members when set to "me and my team"', async () => {
  const [o, mbr] = [client(), client()];
  await o('POST', '/api/signup', { login: `owner.${RUN}@example.com`, via: 'email', password: 'push-pass-1', name: 'Odette' });
  await mbr('POST', '/api/signup', { login: `member.${RUN}@example.com`, via: 'email', password: 'push-pass-1' });
  const team = (await o('POST', '/api/teams', { name: 'Ops' })).json.teams[0];
  await mbr('POST', '/api/teams/join', { code: team.code });
  const br = fakeBrowser('member-' + RUN);
  await mbr('POST', '/api/push/subscribe', { endpoint: br.endpoint, keys: br.keys, tz: 'Europe/London' });
  const w = wallNow('Europe/London');
  await o('PUT', '/api/tasks/t1', { text: 'Team call', date: w.date, time: w.time, team: team.id, tr: true });
  await o('PUT', '/api/tasks/t2', { text: 'Only for Odette', date: w.date, time: w.time, team: team.id, tr: false });
  await o('PUT', '/api/tasks/t3', { text: 'Private', date: w.date, time: w.time });
  await sleep(1500);
  const got = to('member-' + RUN).map((x) => br.read(x.body));
  assert.deepEqual(got.map((x) => x.text), ['Team call']);
  assert.equal(got[0].by, 'Odette');
  assert.match(got[0].tag, /^task-.+:t1$/);
  // once shown, the member's own state remembers it rang (the owner's task is not touched)
  await mbr('POST', '/api/push/shown', { tag: got[0].tag, at: got[0].at, base: got[0].base });
  const rs = (await mbr('GET', '/api/rstate')).json.items;
  assert.equal(rs.length, 1);
  assert.equal(rs[0].fired, true);
  assert.equal(rs[0].at, got[0].base);
  assert.equal((await o('GET', '/api/tasks')).json.items.find((t) => t.id === 't1').fired, false);
  // someone outside the team cannot use it
  const out = client();
  await out('POST', '/api/signup', { login: `outsider.${RUN}@example.com`, via: 'email', password: 'push-pass-1' });
  await out('POST', '/api/push/shown', { tag: got[0].tag, at: got[0].at, base: got[0].base });
  assert.equal((await out('GET', '/api/rstate')).json.items.length, 0);
});

test('reset a forgotten password with the recovery code', async () => {
  const c = client();
  assert.equal((await c('POST', '/api/reset', { login: ASHA, via: 'email', code: 'AAAAA-AAAAA', password: 'brand-new-pass' })).status, 401);
  const r = await c('POST', '/api/reset', { login: ASHA, via: 'email', code: codeA.toLowerCase(), password: 'brand-new-pass' });
  assert.equal(r.status, 200);
  assert.notEqual(r.json.recoveryCode, codeA);
  // old sessions are signed out, old password stops working, new one works
  assert.equal((await a('GET', '/api/tasks')).status, 401);
  assert.equal((await a('POST', '/api/login', { login: ASHA, via: 'email', password: 'sunflower-42' })).status, 401);
  assert.equal((await a('POST', '/api/login', { login: ASHA, via: 'email', password: 'brand-new-pass' })).status, 200);
  // the old code cannot be used twice
  assert.equal((await client()('POST', '/api/reset', { login: ASHA, via: 'email', code: codeA, password: 'another-one-1' })).status, 401);
});

test('change password and delete account', async () => {
  assert.equal((await a('POST', '/api/password', { current: 'nope-nope', password: 'third-password' })).status, 401);
  assert.equal((await a('POST', '/api/password', { current: 'brand-new-pass', password: 'third-password' })).status, 200);
  assert.equal((await a('DELETE', '/api/account', { password: 'wrong-wrong' })).status, 401);
  assert.equal((await a('DELETE', '/api/account', { password: 'third-password' })).status, 200);
  assert.deepEqual((await a('GET', '/api/me')).json, { user: null });
  assert.equal((await client()('POST', '/api/login', { login: ASHA, via: 'email', password: 'third-password' })).status, 401);
});

test('too many wrong passwords are slowed down', async () => {
  const c = client();
  let last;
  for (let i = 0; i < 11; i++) last = await c('POST', '/api/login', { login: `+919${PH}`, via: 'phone', password: 'guess-' + i });
  assert.equal(last.status, 429);
});
