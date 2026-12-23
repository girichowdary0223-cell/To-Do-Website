'use strict';
// End-to-end checks of the server API. Run with:  npm test
// Uses a temporary SQLite database, or PostgreSQL when DATABASE_URL is set.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PORT = 3900 + Math.floor(Math.random() * 90);
const BASE = `http://127.0.0.1:${PORT}`;
// Fresh accounts every run, so the checks can be repeated on a PostgreSQL database that keeps its data.
const RUN = Math.random().toString(36).slice(2, 8);
const ASHA = `asha.${RUN}@example.com`;
const PH = String(Math.floor(1e8 + Math.random() * 9e8)); // 9 digits after the leading 9
let proc;
let dataDir;

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'planner-test-'));
  proc = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(__dirname, '..', 'server.js')], {
    env: Object.assign({}, process.env, { PORT: String(PORT), DATA_DIR: dataDir }),
    stdio: ['ignore', 'pipe', 'inherit']
  });
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('server did not start')), 10000);
    proc.stdout.on('data', (d) => { if (String(d).includes('running')) { clearTimeout(t); resolve(); } });
    proc.on('exit', (c) => reject(new Error('server exited ' + c)));
  });
});
after(() => { proc.kill(); fs.rmSync(dataDir, { recursive: true, force: true }); });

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
