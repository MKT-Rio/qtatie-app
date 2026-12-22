// Seats, roles and limits, against a running dev server.
//   BASE=http://127.0.0.1:8787 node tests/api.access.mjs

import assert from 'node:assert/strict';
import { POOL } from '../public/js/shared/money.js';

const BASE = process.env.BASE || 'http://127.0.0.1:8787';
if (!/^https?:\/\/(127\.0\.0\.1|localhost)(:|$)/.test(BASE)) {
  console.error(`\n❌ Refusing to run: BASE is '${BASE}'. This suite only runs against localhost.\n`);
  process.exit(1);
}

let passed = 0;
class Client {
  constructor() { this.cookie = ''; }
  async req(method, path, body) {
    const headers = {};
    if (this.cookie) headers.Cookie = this.cookie;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (method !== 'GET') headers['X-Qtatie'] = '1';
    const res = await fetch(BASE + path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
    if (res.status === 429) { await new Promise(r => setTimeout(r, 61000)); return this.req(method, path, body); }
    const set = res.headers.get('set-cookie');
    if (set) this.cookie = set.split(';')[0];
    const text = await res.text();
    let data; try { data = JSON.parse(text); } catch { data = text; }
    return { status: res.status, data, size: text.length };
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
async function person(name) { const c = new Client(); assert.equal((await c.post('/api/me', { name })).status, 201); return c; }
const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), b => 'abcdefghijklmnopqrstuvwxyz0123456789'[b % 36]).join('');

console.log(`Qtatie access test → ${BASE}`);

const O = await person('Owner'), A = await person('Admin'), M = await person('Member'), Z = await person('Second phone');
const gid = (await O.post('/api/groups', { name: 'Camp' })).data.id;
let s = await O.snap(gid);
const invite = s.group.invite_code;
for (const c of [A, M]) {
  await c.post(`/api/join/${invite}`);
  await O.op(gid, 'join.approve', { id: (await O.snap(gid)).joins[0].id });
}
s = await O.snap(gid);
const seat = Object.fromEntries(s.members.map(m => [m.name, m.id]));
assert.equal((await O.op(gid, 'member.edit', { id: seat.Admin, role: 'admin' })).status, 200);
const date = s.group.today;

await step('helping a member back in returns the invite link', async () => {
  for (const [who, id] of [[O, seat.Member], [O, seat.Admin], [A, seat.Member]]) {
    const r = await who.op(gid, 'member.signin_link', { id });
    assert.deepEqual(Object.keys(r.data).sort(), ['invite_code', 'member_id', 'ok']);
  }
  assert.equal((await A.op(gid, 'member.signin_link', { id: seat.Owner })).data.error, 'claim_owner');
  assert.equal((await M.op(gid, 'member.signin_link', { id: seat.Admin })).data.error, 'admin_only');
});

await step("the owner's seat can't be claimed", async () => {
  const p = await Z.get(`/api/join/${invite}`);
  assert.ok(!p.data.claimable.some(m => m.id === seat.Owner));
  assert.equal(p.data.group.members, 3);
  assert.equal((await Z.post(`/api/join/${invite}`, { claim_id: seat.Owner })).data.error, 'claim_owner');
});

await step("only the owner can hand over an admin's seat", async () => {
  assert.equal((await Z.post(`/api/join/${invite}`, { claim_id: seat.Admin })).data.state, 'pending');
  const id = (await O.snap(gid)).joins[0].id;
  assert.equal((await A.op(gid, 'join.approve', { id })).data.error, 'claim_admin');
  assert.equal((await O.op(gid, 'join.reject', { id })).status, 200);
});

await step('a locked-out member gets their seat back, in this group only', async () => {
  const other = (await M.post('/api/groups', { name: 'Private' })).data.id;
  await Z.post(`/api/join/${invite}`, { claim_id: seat.Member });
  assert.equal((await A.op(gid, 'join.approve', { id: (await O.snap(gid)).joins[0].id })).status, 200);
  assert.equal((await Z.snap(gid)).me.member_id, seat.Member);
  assert.equal((await Z.get(`/api/groups/${other}`)).status, 404);
  assert.equal((await M.get(`/api/groups/${other}`)).status, 200);
});

await step('a split keeps only its own fields, and ops have a size limit', async () => {
  const add = pad => Z.op(gid, 'expense.add', { title: 'x', amount: 100, date, split: { mode: 'exact', a: { [seat.Member]: 100 }, pad } });
  assert.equal((await add('y'.repeat(1000))).status, 202);
  assert.deepEqual((await O.snap(gid)).requests[0].payload.split, { mode: 'exact', a: { [seat.Member]: 100 } });
  assert.equal((await add('y'.repeat(70000))).data.error, 'payload_too_large');
});

await step('photos stop at the group allowance, deleted ones included', async () => {
  const id = newId();
  await O.op(gid, 'expense.add', { id, title: 'x', amount: 100, date });
  const photo = Buffer.alloc(600 * 1024); photo.set([0xFF, 0xD8, 0xFF]);
  const small = Buffer.alloc(200); small.set([0xFF, 0xD8, 0xFF]);
  const send = buf => O.op(gid, 'receipt.add', { id: newId(), expense_id: id, mime: 'image/jpeg', data: buf.toString('base64') });
  assert.equal((await send(small)).status, 200, 'an ordinary photo is fine');
  if (!process.env.FULL) return;            // 170 uploads: only on request (the limiter allows 30 a minute)
  let r, n = 0;
  do { r = await send(photo); if (r.status === 200) { n++; await O.op(gid, 'receipt.remove', { id: r.data.id }); } } while (r.status === 200 && n < 200);
  assert.equal(r.data.error, 'receipts_full');
  assert.equal(n, 170);
});

await step('the withdrawal limit applies to payments out of the pool', async () => {
  await O.op(gid, 'group.edit', { approval: 'trust' });
  assert.equal((await Z.op(gid, 'payment.add', { from_id: POOL, to_id: seat.Member, amount: 90000, date })).data.error, 'withdraw_over');
  assert.equal((await Z.op(gid, 'payment.add', { from_id: seat.Member, to_id: POOL, amount: 5000, date })).status, 200);
});

await step('removing someone from an open group changes the invite code', async () => {
  const g2 = (await O.post('/api/groups', { name: 'Open' })).data.id;
  const code = (await O.snap(g2)).group.invite_code;
  await O.op(g2, 'group.edit', { join_approval: false });
  assert.equal((await M.post(`/api/join/${code}`)).data.state, 'member');
  const mid = (await M.snap(g2)).me.member_id;
  assert.equal((await O.op(g2, 'member.remove', { id: mid })).status, 200);
  assert.equal((await M.post(`/api/join/${code}`)).data.error, 'invite_invalid');
  // With approval on, the link people already have keeps working.
  const before = (await O.snap(gid)).group.invite_code;
  await O.op(gid, 'member.remove', { id: seat.Member });
  assert.equal((await O.snap(gid)).group.invite_code, before);
});

await step('unknown op names are refused', async () => {
  for (const op of ['no.such.op', 'toString', 5, null]) assert.equal((await O.op(gid, op)).data.error, 'op_unknown');
});

console.log(`\n✅ ${passed} access checks passed`);
