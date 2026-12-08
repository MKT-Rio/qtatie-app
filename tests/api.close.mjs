// Completing a group: a finished trip or project becomes read-only for
// everyone, keeps its full history, stops recurring bills, and can be reopened.
//   BASE=http://127.0.0.1:8787 node tests/api.close.mjs

import assert from 'node:assert/strict';
import { lifetimeSummary } from '../public/js/shared/money.js';

const BASE = process.env.BASE || 'http://127.0.0.1:8787';
let passed = 0;

// Writes rows — localhost only. Production data is never a test fixture.
if (!/^https?:\/\/(127\.0\.0\.1|localhost)(:|$)/.test(BASE)) {
  console.error(`\n❌ Refusing to run: BASE is '${BASE}'. This suite only runs against localhost.\n`);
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

const A = new Client(), B = new Client(), C = new Client();
let gid, code, s, bMember;

console.log(`Qtatie close/reopen test → ${BASE}`);

await step('a trip group with two members, a bill and some spending', async () => {
  assert.equal((await A.post('/api/me', { name: 'MKT', emoji: '🧔' })).status, 201);
  assert.equal((await B.post('/api/me', { name: 'Saad', emoji: '😎' })).status, 201);
  assert.equal((await C.post('/api/me', { name: 'Late', emoji: '🙂' })).status, 201);
  const r = await A.post('/api/groups', {
    name: 'رحلة العلا', kind: 'other', mode: 'split',
    bills: [{ title: 'Car rental', category: 'other', amount: 20000 }],
  });
  assert.equal(r.status, 201);
  gid = r.data.id;
  s = await A.snap(gid);
  code = s.group.invite_code;
  assert.equal((await B.post(`/api/join/${code}`, {})).data.state, 'pending');
  s = await A.snap(gid);
  assert.equal((await A.op(gid, 'join.approve', { id: s.joins[0].id })).status, 200);
  s = await A.snap(gid);
  bMember = s.members.find(m => m.name === 'Saad').id;
  assert.equal((await A.op(gid, 'expense.add', { title: 'Hotel', amount: 60000, date: s.group.today, paid_by: s.me.member_id, split: { mode: 'all' } })).status, 200);
  // Saad's own expense waits for approval (strict mode), and a stranger asks to join.
  assert.equal((await B.op(gid, 'expense.add', { title: 'Fuel', amount: 10000, date: s.group.today, paid_by: bMember, split: { mode: 'all' } })).status, 202);
  assert.equal((await C.post(`/api/join/${code}`, {})).data.state, 'pending');
});

await step('a plain member cannot close the group', async () => {
  const r = await B.op(gid, 'group.close');
  assert.equal(r.status, 403);
});

await step('an admin closes it: pending requests and joins are cleared', async () => {
  assert.equal((await A.op(gid, 'group.close')).status, 200);
  s = await A.snap(gid);
  assert.ok(s.group.closed_at, 'closed_at set');
  assert.equal(s.group.closed_by, s.me.member_id);
  assert.equal(s.group.closed_cycle, s.group.current_cycle);
  assert.equal(s.requests.filter(r => r.status === 'pending').length, 0);
  assert.equal(s.joins.length, 0);
  assert.equal((await A.op(gid, 'group.close')).data.error, 'group_closed', 'closing twice is refused');
  const me = await A.get('/api/me');
  assert.ok(me.data.groups.find(g => g.id === gid).closed_at, 'home list knows it is completed');
});

await step('every member can still read the full history and the final numbers', async () => {
  const sb = await B.snap(gid);
  assert.ok(sb.group.closed_at);
  assert.equal(sb.expenses.length, 2, 'hotel + the car-rental bill');
  const L = lifetimeSummary(sb);
  assert.equal(L.total, 80000);
  assert.equal(L.byId[bMember].closing, -30000, 'Saad owes half the hotel (the bill posted before he joined)');
  assert.equal((await B.get(`/api/groups/${gid}/export.csv`)).status, 200);
});

await step('the group is read-only for everyone, admins included', async () => {
  for (const [who, op, data] of [
    [A, 'expense.add', { title: 'x', amount: 100, date: s.group.today, split: { mode: 'all' } }],
    [A, 'payment.add', { from_id: bMember, to_id: s.me.member_id, amount: 100, date: s.group.today }],
    [A, 'bill.add', { title: 'x', amount: 100 }],
    [A, 'group.edit', { name: 'renamed' }],
    [A, 'member.add', { name: 'x' }],
    [B, 'expense.add', { title: 'x', amount: 100, date: s.group.today, split: { mode: 'all' } }],
    [B, 'need.add', { title: 'x' }],
  ]) {
    const r = await who.op(gid, op, data);
    assert.equal(r.status, 400, `${op} should be refused`);
    assert.equal(r.data.error, 'group_closed', op);
  }
  assert.equal((await C.post(`/api/join/${code}`, {})).data.error, 'group_closed', 'no new members');
  assert.equal((await C.get(`/api/join/${code}`)).data.group.closed, true);
});

await step('the public link can still be turned on to share the final statement', async () => {
  const r = await A.op(gid, 'group.share', { enabled: true });
  assert.equal(r.status, 200);
  const pub = await C.get(`/api/public/${r.data.share_token}`);
  assert.equal(pub.status, 200);
  assert.ok(pub.data.group.closed_at);
});

await step('reopening makes it editable again', async () => {
  assert.equal((await B.op(gid, 'group.reopen')).status, 403, 'members cannot reopen');
  assert.equal((await A.op(gid, 'group.reopen')).status, 200);
  s = await A.snap(gid);
  assert.equal(s.group.closed_at, null);
  assert.equal((await A.op(gid, 'expense.add', { title: 'Coffee', amount: 2000, date: s.group.today, split: { mode: 'all' } })).status, 200);
  assert.equal((await A.op(gid, 'group.reopen')).data.error, 'group_open');
  // The car-rental bill wasn't re-posted for the current month (it already was).
  s = await A.snap(gid);
  assert.equal(s.expenses.filter(e => e.bill_id).length, 1);
});

console.log(`\nAll ${passed} close/reopen checks passed ✅`);
