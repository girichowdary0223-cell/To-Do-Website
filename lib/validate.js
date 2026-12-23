'use strict';
// Checks every task and note before it is saved, so stored data always has the expected shape.
const LIMITS = { tasks: 5000, notes: 2000, taskBytes: 8 * 1024, noteBytes: 300 * 1024 };
const ID = /^[A-Za-z0-9_-]{1,60}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const KINDS = ['meeting', 'discussion', 'thought'];

function cleanTask(x) {
  if (!x || typeof x !== 'object') return null;
  const id = String(x.id || '');
  if (!ID.test(id) || !DATE.test(x.date)) return null;
  return {
    id,
    text: String(x.text || '').slice(0, 500),
    date: x.date,
    time: /^\d{2}:\d{2}$/.test(x.time) ? x.time : '',
    done: !!x.done,
    fired: !!x.fired,
    snz: Number(x.snz) || 0,
    created: Number(x.created) || Date.now()
  };
}

function cleanNote(x) {
  if (!x || typeof x !== 'object') return null;
  const id = String(x.id || '');
  if (!ID.test(id)) return null;
  const created = Number(x.created) || Date.now();
  const body = String(x.body || '').slice(0, 30000);
  // Ticked lines of the Notes checklist: line numbers (from 0) into body.
  const lineCount = body.split('\n').length;
  const checks = [...new Set((Array.isArray(x.checks) ? x.checks : [])
    .filter((i) => Number.isInteger(i) && i >= 0 && i < lineCount))].sort((a, b) => a - b);
  const points = (Array.isArray(x.points) ? x.points : [])
    .slice(0, 150)
    .filter((p) => p && typeof p === 'object')
    .map((p, i) => ({
      id: /^[a-z0-9]{1,16}$/.test(p.id) ? p.id : 'p' + i,
      t: String(p.t || '').slice(0, 300),
      imp: !!p.imp,
      todo: !!p.todo,
      at: Number(p.at) || 0
    }));
  return {
    id,
    kind: KINDS.includes(x.kind) ? x.kind : 'thought',
    title: String(x.title || '').slice(0, 200),
    body,
    checks,
    points,
    imp: !!x.imp,
    created,
    updated: Number(x.updated) || created
  };
}

module.exports = { LIMITS, cleanTask, cleanNote };
