// Opening balances, away-for-a-month, restoring deletes, trip dates.
//   BASE=http://127.0.0.1:8787 node tests/api.extras.mjs

import assert from 'node:assert/strict';
import { cycleOf, todayIn, shiftCycle, cycleSummary } from '../public/js/shared/money.js';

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
let gid, s, mA, mB, mC;
const today = cycleOf(todayIn('Asia/Riyadh'), 1);
const live = x => !x.deleted_at;

console.log(`Qtatie extras test → ${BASE}`);

await step('a pool group starting last month, with rent and three members', async () => {
  await A.post('/api/me', { name: 'MKT', emoji: '🧔' });
  await B.post('/api/me', { name: 'Saad', emoji: '😎' });
  const r = await A.post('/api/groups', { name: 'Istiraha', mode: 'pool', members: ['Fahad', 'Saad'], start_cycle: shiftCycle(today, -1),
    bills: [{ title: 'Rent', category: 'rent', amount: 300000 }] });
  gid = r.data.id;
  s = await A.snap(gid);
  mA = s.me.member_id; mC = s.members.find(m => m.name === 'Fahad').id; mB = s.members.find(m => m.name === 'Saad').id;
  assert.equal(s.expenses.filter(e => e.bill_id).length, 2);
});

await step('opening balances land just before the start and carry into the first month', async () => {
  assert.equal((await A.op(gid, 'opening.add', { member_id: mB, direction: 'owes', other: 'pool', amount: 45000 })).status, 200);
  assert.equal((await A.op(gid, 'opening.add', { member_id: mC, direction: 'credit', other: 'pool', amount: 20000 })).status, 200);
  s = await A.snap(gid);
  const op = s.payments.filter(p => p.method === 'opening');
  assert.equal(op.length, 2);
  assert.ok(op.every(p => p.cycle === shiftCycle(today, -2)));
  const first = cycleSummary(s, shiftCycle(today, -1));
  assert.equal(first.byId[mB].opening, -45000);
  assert.equal(first.byId[mC].opening, 20000);
  assert.equal(first.byId[mB].due, 145000);   // 450 old + 1,000 rent share
  assert.equal(first.byId[mC].due, 80000);    // 1,000 − 200 credit
});

await step('opening balances can’t be edited, only removed; not on trips; not to oneself', async () => {
  const op = s.payments.find(p => p.method === 'opening');
  let r = await A.op(gid, 'payment.edit', { id: op.id, from_id: op.from_id, to_id: op.to_id, amount: 1, date: s.group.today });
  assert.equal(r.data.error, 'opening_locked');
  r = await A.op(gid, 'opening.add', { member_id: mB, direction: 'owes', other: mB, amount: 100 });
  assert.equal(r.data.error, 'other_invalid');
  const trip = await A.post('/api/groups', { name: 'Trip', kind: 'trip' });
  const ts = await A.snap(trip.data.id);
  r = await A.op(trip.data.id, 'opening.add', { member_id: ts.me.member_id, direction: 'owes', amount: 100 });
  assert.equal(r.data.error, 'opening_monthly_only');
});

await step('moving the start carries the opening balances with it', async () => {
  assert.equal((await A.op(gid, 'group.start', { start_cycle: shiftCycle(today, -3) })).status, 200);
  s = await A.snap(gid);
  assert.ok(s.payments.filter(p => p.method === 'opening').every(p => p.cycle === shiftCycle(today, -4)));
  assert.equal(s.expenses.filter(e => e.bill_id && live(e)).length, 4);
});

await step('away this month: the rent is re-split across the others, and back again', async () => {
  assert.equal((await A.op(gid, 'member.away', { member_id: mC, cycle: today, away: true })).status, 200);
  s = await A.snap(gid);
  const rent = s.expenses.find(e => e.bill_id && e.cycle === today);
  assert.deepEqual(Object.keys(rent.split.w).sort(), [mA, mB].sort());
  assert.deepEqual(s.away, [{ member_id: mC, cycle: today }]);
  const prev = s.expenses.find(e => e.bill_id && e.cycle === shiftCycle(today, -1));
  assert.equal(Object.keys(prev.split.w).length, 3, 'other months are untouched');
  assert.equal((await A.op(gid, 'member.away', { member_id: mC, cycle: today, away: false })).status, 200);
  s = await A.snap(gid);
  assert.equal(Object.keys(s.expenses.find(e => e.bill_id && e.cycle === today).split.w).length, 3);
});

await step('nobody left is refused; only admins mark someone away', async () => {
  await A.op(gid, 'member.away', { member_id: mA, cycle: today, away: true });
  await A.op(gid, 'member.away', { member_id: mB, cycle: today, away: true });
  const r = await A.op(gid, 'member.away', { member_id: mC, cycle: today, away: true });
  assert.equal(r.data.error, 'split_empty');
  await A.op(gid, 'member.away', { member_id: mA, cycle: today, away: false });
  await A.op(gid, 'member.away', { member_id: mB, cycle: today, away: false });
  s = await A.snap(gid);
  // The join endpoint allows 30 a minute per IP; the full suite can use them up.
  let j = await B.post(`/api/join/${s.group.invite_code}`, { claim_id: mB });
  if (j.status === 429) { await new Promise(r => setTimeout(r, 61000)); j = await B.post(`/api/join/${s.group.invite_code}`, { claim_id: mB }); }
  assert.equal(j.status, 200, JSON.stringify(j.data));
  s = await A.snap(gid);
  await A.op(gid, 'join.approve', { id: s.joins[0].id });
  const r2 = await B.op(gid, 'member.away', { member_id: mC, cycle: today, away: true });
  assert.equal(r2.status, 403);
});

await step('recently deleted: admins see it and can restore it; members see nothing', async () => {
  const e = s.expenses.find(x => !x.bill_id) || null;
  const add = await A.op(gid, 'expense.add', { title: 'Coal', amount: 5000, date: s.group.today, paid_by: 'pool', split: { mode: 'all' } });
  assert.equal(add.status, 200);
  s = await A.snap(gid);
  const coal = s.expenses.find(x => x.title === 'Coal');
  assert.equal((await A.op(gid, 'expense.remove', { id: coal.id })).status, 200);
  s = await A.snap(gid);
  assert.ok(s.deleted.some(x => x.kind === 'expense' && x.id === coal.id));
  assert.deepEqual((await B.snap(gid)).deleted, []);
  assert.equal((await B.op(gid, 'entry.restore', { kind: 'expense', id: coal.id })).status, 403);
  assert.equal((await A.op(gid, 'entry.restore', { kind: 'expense', id: coal.id })).status, 200);
  s = await A.snap(gid);
  assert.ok(s.expenses.some(x => x.id === coal.id));
  assert.equal((await A.op(gid, 'entry.restore', { kind: 'expense', id: coal.id })).data.error, 'entry_not_found');
});

await step('a bill entry retired by a later start can’t be restored', async () => {
  assert.equal((await A.op(gid, 'group.start', { start_cycle: shiftCycle(today, -1) })).status, 200);
  s = await A.snap(gid);
  const gone = s.deleted.find(x => x.kind === 'expense' && x.cycle === shiftCycle(today, -3));
  assert.ok(gone);
  assert.equal((await A.op(gid, 'entry.restore', { kind: 'expense', id: gone.id })).data.error, 'restore_before_start');
});

await step('trip dates are saved and checked', async () => {
  const trip = await A.post('/api/groups', { name: 'Ula', kind: 'trip' });
  let r = await A.op(trip.data.id, 'group.edit', { trip_start: '2026-10-28', trip_end: '2026-11-02' });
  assert.equal(r.status, 200);
  const ts = await A.snap(trip.data.id);
  assert.equal(ts.group.trip_start, '2026-10-28');
  assert.equal(ts.group.trip_end, '2026-11-02');
  r = await A.op(trip.data.id, 'group.edit', { trip_start: '2026-11-05', trip_end: '2026-11-02' });
  assert.equal(r.data.error, 'trip_end_invalid');
  r = await A.op(trip.data.id, 'group.edit', { trip_start: '' });
  assert.equal(r.status, 200);
  assert.equal((await A.snap(trip.data.id)).group.trip_start, null);
});

console.log(`\n✅ ${passed} extras checks passed`);
