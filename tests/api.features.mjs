// Tests for the flexible setup: headcount, bill periods, amount basis and
// custom expense types.
//   BASE=http://127.0.0.1:8787 node tests/api.features.mjs

import assert from 'node:assert/strict';
import { cycleSummary, daysInPeriod, POOL } from '../public/js/shared/money.js';

const BASE = process.env.BASE || 'http://127.0.0.1:8787';
let passed = 0;

// These tests create and delete records, so they may only ever run against a
// local dev server. Production data is never a test fixture.
if (!/^https?:\/\/(127\.0\.0\.1|localhost)(:|$)/.test(BASE)) {
  console.error(`\n❌ Refusing to run: BASE is '${BASE}'.`);
  console.error('   This suite writes and deletes rows — it only runs against localhost.');
  console.error('   For a live check use: npm run health\n');
  process.exit(1);
}


class Client {
  constructor() { this.cookie = ''; }
  async req(method, path, body) {
    const headers = { 'X-Qtatie': '1' };
    if (this.cookie) headers.Cookie = this.cookie;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetch(BASE + path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
    const set = res.headers.get('set-cookie');
    if (set) this.cookie = set.split(';')[0];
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

const A = new Client();
let gid, cycle, cycleDay = 1;

console.log(`Qtatie feature test → ${BASE}`);

await step('sign up', async () => {
  assert.equal((await A.post('/api/me', { name: 'أبو فهد', emoji: '🧔' })).status, 201);
});

await step('"we are 6" creates a seat per person and splits across all of them', async () => {
  const r = await A.post('/api/groups', {
    name: 'استراحة الستة', kind: 'istiraha', currency: 'SAR', cycle_day: 1, mode: 'pool',
    members: ['خالد', 'سعد', 'عبدالله', 'تركي', 'ماجد'],
    bills: [{ title: 'إيجار', category: 'rent', amount: 600000 }],   // 6,000 a month
  });
  assert.equal(r.status, 201);
  gid = r.data.id;
  const s = await A.snap(gid);
  cycle = s.group.current_cycle;
  assert.equal(s.members.length, 6, 'me + five seats');
  assert.equal(s.members.filter(m => !m.linked).length, 5);
  const rent = s.expenses.find(e => e.category === 'rent');
  assert.equal(Object.keys(rent.split.w).length, 6);
  const sum = cycleSummary(s, cycle);
  assert.equal(sum.byId[s.me.member_id].charges, 100000, '6,000 / 6 = 1,000 each');
});

await step('a quarterly bill entered per month posts the whole quarter', async () => {
  // 300 a month for the internet, billed every 3 months → 900 a posting.
  const r = await A.op(gid, 'bill.add', { title: 'إنترنت', category: 'internet', amount: 30000, basis: 'month', every: 3 });
  assert.equal(r.status, 200);
  const s = await A.snap(gid);
  const bill = s.bills.find(b => b.category === 'internet');
  assert.equal(bill.unit_amount, 30000);
  assert.equal(bill.basis, 'month');
  assert.equal(bill.every, 3);
  assert.equal(bill.amount, 90000, 'stored as the period total');
  const posted = s.expenses.find(e => e.bill_id === bill.id);
  assert.equal(posted.amount, 90000);
});

await step('a per-day bill follows the length of the month', async () => {
  const r = await A.op(gid, 'bill.add', { title: 'عامل', category: 'cleaning', amount: 5000, basis: 'day', every: 1 });
  assert.equal(r.status, 200);
  const s = await A.snap(gid);
  const bill = s.bills.find(b => b.category === 'cleaning');
  const posted = s.expenses.find(e => e.bill_id === bill.id);
  assert.equal(posted.amount, 5000 * daysInPeriod(cycle, 1, cycleDay), '50/day × days in this month');
});

await step('a yearly bill entered as a total posts once, in full', async () => {
  await A.op(gid, 'bill.add', { title: 'تأمين', category: 'maintenance', amount: 1200000, basis: 'period', every: 12 });
  const s = await A.snap(gid);
  const bill = s.bills.find(b => b.category === 'maintenance');
  assert.equal(bill.every, 12);
  assert.equal(bill.amount, 1200000);
  assert.equal(s.expenses.find(e => e.bill_id === bill.id).amount, 1200000);
});

await step('bad basis is rejected', async () => {
  const r = await A.op(gid, 'bill.add', { title: 'x', category: 'other', amount: 100, basis: 'fortnight' });
  assert.equal(r.data.error, 'basis_invalid');
});

await step('custom expense types: add, use, and protect while in use', async () => {
  const s0 = await A.snap(gid);
  assert.equal(s0.group.categories.length, 10, 'defaults to the built-in list');
  const custom = { k: 'c_shalet01', label: 'شاليه', emoji: '🏖️', color: '#22C55E' };
  const list = s0.group.categories.filter(c => c.k !== 'entertainment').concat([custom]);
  assert.equal((await A.op(gid, 'group.categories', { categories: list })).status, 200);

  let s = await A.snap(gid);
  assert.ok(s.group.categories.some(c => c.k === 'c_shalet01'));
  assert.ok(!s.group.categories.some(c => c.k === 'entertainment'), 'unused type removed');

  // The custom type is now usable on an expense…
  const add = await A.op(gid, 'expense.add', { title: 'حجز شاليه', category: 'c_shalet01', amount: 150000, date: s.group.today });
  assert.equal(add.status, 200);
  s = await A.snap(gid);
  assert.equal(s.expenses.find(e => e.id === add.data.id).category, 'c_shalet01');

  // …and can't be removed while an expense still points at it.
  const bad = await A.op(gid, 'group.categories', { categories: s.group.categories.filter(c => c.k !== 'c_shalet01') });
  assert.equal(bad.status, 400);
  assert.equal(bad.data.error, 'category_in_use');
  assert.deepEqual(bad.data.categories, ['c_shalet01']);
});

await step('an unknown type falls back to "other" instead of failing', async () => {
  const s = await A.snap(gid);
  const r = await A.op(gid, 'expense.add', { title: 'شي ثاني', category: 'entertainment', amount: 5000, date: s.group.today });
  assert.equal(r.status, 200);
  const s2 = await A.snap(gid);
  assert.equal(s2.expenses.find(e => e.id === r.data.id).category, 'other');
});

await step('resetting types returns the group to the built-in list', async () => {
  const s = await A.snap(gid);
  const keep = s.group.categories.filter(c => c.k !== 'c_shalet01');
  // Move the expense off the custom type first, then drop it.
  const e = s.expenses.find(x => x.category === 'c_shalet01');
  await A.op(gid, 'expense.edit', { id: e.id, title: e.title, category: 'other', amount: e.amount, date: e.date, paid_by: e.paid_by, split: e.split });
  assert.equal((await A.op(gid, 'group.categories', { categories: keep })).status, 200);
  assert.equal((await A.op(gid, 'group.categories', { categories: null })).status, 200);
  const s2 = await A.snap(gid);
  assert.equal(s2.group.categories.length, 10);
});

await step('the whole month still adds up', async () => {
  const s = await A.snap(gid);
  const sum = cycleSummary(s, s.group.current_cycle);
  const shares = sum.rows.reduce((a, r) => a + r.charges, 0);
  assert.equal(shares, sum.total, 'every halala is allocated to somebody');
  assert.equal(sum.rows.length, 6);
});


await step('a late joiner reads as "no share", not "settled" — until you include them', async () => {
  const s0 = await A.snap(gid);
  const late = (await A.op(gid, 'member.add', { name: 'ابوسعود', emoji: '🙂' })).data.id;
  let s = await A.snap(gid);
  let sum = cycleSummary(s, s.group.current_cycle);
  assert.equal(sum.byId[late].charges, 0);
  assert.equal(sum.byId[late].status, 'none', 'not "settled" — he owes nothing because he is in no split');

  // Including him re-splits this month across everyone.
  const before = sum.byId[s.me.member_id].charges;
  assert.equal((await A.op(gid, 'cycle.resplit', { cycle: s.group.current_cycle })).status, 200);
  s = await A.snap(gid);
  sum = cycleSummary(s, s.group.current_cycle);
  assert.ok(sum.byId[late].charges > 0, 'now he has a share');
  assert.ok(sum.byId[s.me.member_id].charges < before, 'everyone else pays a little less');
  assert.equal(sum.rows.reduce((a, r) => a + r.charges, 0), sum.total, 'still adds up exactly');
});

await step('marking someone paid, then voiding it, moves the status both ways', async () => {
  const s = await A.snap(gid);
  const sum = cycleSummary(s, s.group.current_cycle);
  const late = s.members.find(m => m.name === 'ابوسعود').id;
  const due = sum.byId[late].due;
  assert.ok(due > 0);

  const pay = await A.op(gid, 'payment.add', { from_id: late, to_id: POOL, amount: due, date: s.group.today, method: 'cash' });
  assert.equal(pay.status, 200);
  let s2 = await A.snap(gid);
  assert.equal(cycleSummary(s2, s2.group.current_cycle).byId[late].status, 'settled');

  assert.equal((await A.op(gid, 'payment.remove', { id: pay.data.id })).status, 200);
  s2 = await A.snap(gid);
  const back = cycleSummary(s2, s2.group.current_cycle).byId[late];
  assert.equal(back.status, 'owes');
  assert.equal(back.due, due, 'back to owing exactly what he did before');
});
await step('an admin can rename anyone, and their own profile edit no longer overrides it', async () => {
  // A second person with their own account joins.
  const B = new Client();
  await B.post('/api/me', { name: 'اسمه الأصلي', emoji: '😎' });
  const s0 = await A.snap(gid);
  await B.post('/api/join/' + s0.group.invite_code, {});
  const j = (await A.snap(gid)).joins[0];
  await A.op(gid, 'join.approve', { id: j.id });
  let s = await A.snap(gid);
  const mem = s.members.find(m => m.name === 'اسمه الأصلي');
  assert.ok(mem && mem.linked);

  // The admin renames them inside the group.
  assert.equal((await A.op(gid, 'member.edit', { id: mem.id, name: 'خالد الغرفة 2', weight: 100 })).status, 200);
  s = await A.snap(gid);
  const renamed = s.members.find(m => m.id === mem.id);
  assert.equal(renamed.name, 'خالد الغرفة 2');
  assert.equal(renamed.name_locked, true);

  // Their own profile edit must not undo it.
  await B.post('/api/me', { name: 'اسم جديد تماماً', emoji: '🐯' });
  s = await A.snap(gid);
  assert.equal(s.members.find(m => m.id === mem.id).name, 'خالد الغرفة 2', 'admin name wins in this group');
});

await step('an admin can hand a member a one-hour sign-in link', async () => {
  const s = await A.snap(gid);
  const linked = s.members.find(m => m.linked && m.id !== s.me.member_id);
  const r = await A.op(gid, 'member.signin_link', { id: linked.id });
  assert.equal(r.status, 200);
  assert.match(r.data.code, /^[2-9A-HJ-NP-Z]{8}$/);

  // It signs that person in — and only once.
  const phone = new Client();
  assert.equal((await phone.post('/api/link', { code: r.data.code })).status, 200);
  assert.equal((await phone.get('/api/me')).data.groups.some(x => x.id === gid), true);
  assert.equal((await new Client().post('/api/link', { code: r.data.code })).status, 400, 'single use');

  // A seat nobody has claimed gets the invite link instead of a code.
  const seat = s.members.find(m => !m.linked);
  const r2 = await A.op(gid, 'member.signin_link', { id: seat.id });
  assert.equal(r2.data.invite_code, s.group.invite_code);
  assert.equal(r2.data.code, undefined, 'no code for an unclaimed seat');

  // Members cannot hand out sign-in links.
  assert.equal((await phone.op(gid, 'member.signin_link', { id: linked.id })).status, 403);
});


await step('a member who overpaid can withdraw it — capped, approved, and in the ledger', async () => {
  const C = new Client();
  await C.post('/api/me', { name: 'ساحب', emoji: '🏧' });
  const s0 = await A.snap(gid);
  await C.post('/api/join/' + s0.group.invite_code, {});
  const j = (await A.snap(gid)).joins.find(x => x.name === 'ساحب');
  await A.op(gid, 'join.approve', { id: j.id });
  let s = await A.snap(gid);
  const cid = s.members.find(m => m.name === 'ساحب').id;

  // The pool is short from the bills above. Nobody can withdraw cash that isn't there.
  const short = -cycleSummary(s, s.group.current_cycle).poolCash;
  assert.ok(short > 0);
  assert.equal((await A.op(gid, 'payment.add', { from_id: s.me.member_id, to_id: POOL, amount: short, date: s.group.today })).status, 200);

  // Joined after the month was posted, so everything he pays is credit.
  const pay = await C.op(gid, 'payment.add', { from_id: cid, to_id: POOL, amount: 50000, date: s.group.today });
  assert.equal(pay.status, 202, 'strict group: waits for the admin');
  assert.equal((await A.op(gid, 'request.approve', { id: pay.data.request_id })).status, 200);

  // More than his credit is refused outright.
  const over = await C.op(gid, 'payment.withdraw', { amount: 50001, date: s.group.today });
  assert.equal(over.status, 400);
  assert.equal(over.data.error, 'withdraw_over');
  assert.equal(over.data.max, 50000);

  // A member can't withdraw on someone else's behalf — member_id is ignored.
  const w = await C.op(gid, 'payment.withdraw', { member_id: s.me.member_id, amount: 20000, date: s.group.today, method: 'cash' });
  assert.equal(w.status, 202);
  s = await A.snap(gid);
  const req = s.requests.find(r => r.id === w.data.request_id);
  assert.equal(req.op, 'payment.withdraw');
  assert.equal(req.payload.to_id, cid);
  assert.equal((await A.op(gid, 'request.approve', { id: req.id })).status, 200);

  s = await A.snap(gid);
  const row = s.payments.find(p => p.from_id === POOL && p.to_id === cid);
  assert.ok(row, 'the withdrawal is in the ledger');
  assert.equal(row.amount, 20000);
  const sum = cycleSummary(s, s.group.current_cycle);
  assert.equal(sum.byId[cid].credit, 30000, '50,000 paid − 20,000 withdrawn');
  assert.equal(sum.poolOut, 20000);

  // He can't lift an approved withdrawal past his credit by editing it.
  const edit = await C.op(gid, 'payment.edit', { id: row.id, from_id: POOL, to_id: cid, amount: 90000, date: row.date });
  assert.equal(edit.status, 400);
  assert.equal(edit.data.error, 'withdraw_over');

  // Someone with nothing overpaid has nothing to withdraw.
  const seat = s.members.find(m => m.name === 'خالد').id;
  const none = await A.op(gid, 'payment.withdraw', { member_id: seat, amount: 100, date: s.group.today });
  assert.equal(none.data.error, 'withdraw_over');
});

console.log(`\nAll ${passed} feature checks passed ✅`);
