// Choosing the month a group starts in — at creation and later in settings.
//   BASE=http://127.0.0.1:8787 node tests/api.start.mjs

import assert from 'node:assert/strict';
import { cycleOf, todayIn, shiftCycle } from '../public/js/shared/money.js';

const BASE = process.env.BASE || 'http://127.0.0.1:8787';
let passed = 0;

if (!/^https?:\/\/(127\.0\.0\.1|localhost)(:|$)/.test(BASE)) {
  console.error(`\n❌ Refusing to run: BASE is '${BASE}'. This suite only runs against localhost.\n`);
  process.exit(1);
}

class Client {
  constructor() { this.cookie = ''; }
  async req(method, path, body, raw = false) {
    const headers = { 'X-Qtatie': '1' };
    if (this.cookie) headers.Cookie = this.cookie;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetch(BASE + path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
    const set = res.headers.get('set-cookie');
    if (set) this.cookie = set.split(';')[0];
    if (raw) return res;
    const text = await res.text();
    let data; try { data = JSON.parse(text); } catch { data = text; }
    return { status: res.status, data };
  }
  get(p) { return this.req('GET', p); }
  post(p, b = {}) { return this.req('POST', p, b); }
  op(gid, op, data = {}) { return this.post(`/api/groups/${gid}/op`, { op, data }); }
  async snap(gid) { const r = await this.get(`/api/groups/${gid}`); assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data; }
}

async function step(name, fn) {
  try { await fn(); passed++; console.log('  ✔', name); }
  catch (e) { console.error('  ✖', name, '\n', e); process.exit(1); }
}

const A = new Client(), B = new Client();
let gid, s;
const shift = shiftCycle;

console.log(`Qtatie start-month test → ${BASE}`);

await step('a monthly group can start 2 months back: rent posts for all 3 months', async () => {
  await A.post('/api/me', { name: 'MKT', emoji: '🧔' });
  const today = cycleOf(todayIn('Asia/Riyadh'), 1);
  const r = await A.post('/api/groups', {
    name: 'Istiraha', kind: 'istiraha', mode: 'pool', cycle_day: 1, members: ['A2', 'A3'],
    start_cycle: shift(today, -2), bills: [{ title: 'Rent', category: 'rent', amount: 300000, every: 1, basis: 'period' }],
  });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  gid = r.data.id;
  s = await A.snap(gid);
  assert.equal(s.group.start_cycle, shift(today, -2));
  const rent = s.expenses.filter(e => e.bill_id).map(e => e.cycle).sort();
  assert.deepEqual(rent, [shift(today, -2), shift(today, -1), today]);
});

await step('a start more than 24 months back, or more than 3 ahead, is refused', async () => {
  const today = cycleOf(todayIn('Asia/Riyadh'), 1);
  for (const c of [shift(today, -25), shift(today, 4), '2026-13']) {
    const r = await A.post('/api/groups', { name: 'X', start_cycle: c });
    assert.equal(r.status, 400);
    assert.equal(r.data.error, 'start_cycle_invalid');
  }
});

await step('a group can start next month: nothing posts yet', async () => {
  const today = cycleOf(todayIn('Asia/Riyadh'), 1);
  const r = await A.post('/api/groups', { name: 'Flat', start_cycle: shift(today, 1), bills: [{ title: 'Rent', category: 'rent', amount: 100000 }] });
  assert.equal(r.status, 201);
  const x = await A.snap(r.data.id);
  assert.equal(x.expenses.length, 0);
  assert.equal(x.bills[0].start_cycle, shift(today, 1));
});

await step('moving the start earlier back-posts the missing months, once', async () => {
  const today = cycleOf(todayIn('Asia/Riyadh'), 1);
  assert.equal((await A.op(gid, 'group.start', { start_cycle: shift(today, -4) })).status, 200);
  s = await A.snap(gid);
  assert.equal(s.group.start_cycle, shift(today, -4));
  const rent = s.expenses.filter(e => e.bill_id && !e.deleted_at).map(e => e.cycle).sort();
  assert.deepEqual(rent, [-4, -3, -2, -1, 0].map(i => shift(today, i)));
  s = await A.snap(gid);   // a second load posts nothing new
  assert.equal(s.expenses.filter(e => e.bill_id && !e.deleted_at).length, 5);
});

await step('moving it later retires the earlier rent; refused if a typed entry sits before it', async () => {
  const today = cycleOf(todayIn('Asia/Riyadh'), 1);
  const [y, m] = shift(today, -3).split('-');
  assert.equal((await A.op(gid, 'expense.add', { title: 'Coal', amount: 5000, date: `${y}-${m}-10`, paid_by: 'pool', split: { mode: 'all' } })).status, 200);
  let r = await A.op(gid, 'group.start', { start_cycle: shift(today, -1) });
  assert.equal(r.status, 400);
  assert.equal(r.data.error, 'start_has_entries');
  r = await A.op(gid, 'group.start', { start_cycle: shift(today, -3) });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  s = await A.snap(gid);
  const rent = s.expenses.filter(e => e.bill_id && !e.deleted_at).map(e => e.cycle).sort();
  assert.deepEqual(rent, [-3, -2, -1, 0].map(i => shift(today, i)));
  assert.ok(s.bills.every(b => b.start_cycle === shift(today, -3)));
});

await step('only admins can move it, and not on a trip', async () => {
  s = await A.snap(gid);
  await B.post('/api/me', { name: 'Fahad', emoji: '😎' });
  await B.post(`/api/join/${s.group.invite_code}`, {});
  s = await A.snap(gid);
  await A.op(gid, 'join.approve', { id: s.joins[0].id });
  const today = cycleOf(todayIn('Asia/Riyadh'), 1);
  const r = await B.op(gid, 'group.start', { start_cycle: shift(today, -6) });
  assert.equal(r.status, 403);
  const t = await A.post('/api/groups', { name: 'Trip', kind: 'trip' });
  const r2 = await A.op(t.data.id, 'group.start', { start_cycle: shift(today, -1) });
  assert.equal(r2.data.error, 'start_monthly_only');
});

await step('an older group with no stored start still reports one', async () => {
  s = await A.snap(gid);
  assert.match(s.group.start_cycle, /^\d{4}-\d{2}$/);
});

console.log(`\n✅ ${passed} start-month checks passed`);
