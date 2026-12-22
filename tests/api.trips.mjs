// Trips (one-period groups), foreign-currency expenses, receipts, reminders
// and push subscriptions.
//   BASE=http://127.0.0.1:8787 node tests/api.trips.mjs

import assert from 'node:assert/strict';
import { lifetimeSummary, cycleSummary, convertMinor } from '../public/js/shared/money.js';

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

// A tiny valid JPEG (1×1) — the server only checks size and base64 shape.
const JPEG = '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/yQALCAABAAEBAREA/8wABgAQEAX/2gAIAQEAAD8A0s8g/9k=';
const BIG = 'A'.repeat(830000);      // ≈ 622 KB decoded: just over the 600 KB cap, under the body limit

const A = new Client(), B = new Client();
let gid, s, mA, mB;

console.log(`Qtatie trips test → ${BASE}`);

await step('a trip is created as one period, in split mode', async () => {
  await A.post('/api/me', { name: 'MKT', emoji: '🧔' });
  await B.post('/api/me', { name: 'Fahad', emoji: '😎' });
  const r = await A.post('/api/groups', { name: 'Italy', kind: 'trip', mode: 'split', currency: 'SAR' });
  assert.equal(r.status, 201);
  gid = r.data.id;
  s = await A.snap(gid);
  assert.equal(s.group.period, 'once');
  assert.equal(s.group.fixed_cycle, s.group.current_cycle);
  const j = await B.post(`/api/join/${s.group.invite_code}`, {});
  assert.equal(j.data.state, 'pending');
  s = await A.snap(gid);
  assert.equal((await A.op(gid, 'join.approve', { id: s.joins[0].id })).status, 200);
  s = await A.snap(gid);
  mA = s.me.member_id;
  mB = s.members.find(m => m.name === 'Fahad').id;
});

await step('entries on different months all land in the trip’s single period', async () => {
  for (const [title, amount, date] of [['Flights', 400000, '2026-09-20'], ['Hotel', 300000, '2026-10-02']]) {
    assert.equal((await A.op(gid, 'expense.add', { title, amount, date, paid_by: mA, split: { mode: 'all' } })).status, 200);
  }
  s = await A.snap(gid);
  assert.ok(s.expenses.every(e => e.cycle === s.group.fixed_cycle));
  const L = lifetimeSummary(s);
  assert.equal(L.total, 700000);
  assert.equal(cycleSummary(s, s.group.current_cycle).total, 700000, 'the period view equals the whole trip');
});

await step('an expense paid in euros is converted on the server, exactly', async () => {
  const r = await A.op(gid, 'expense.add', { title: 'Dinner', orig_currency: 'EUR', orig_amount: 12050, fx_rate: '4.05', amount: 1, date: '2026-10-03', paid_by: mB, split: { mode: 'all' } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  s = await A.snap(gid);
  const e = s.expenses.find(x => x.title === 'Dinner');
  assert.equal(e.amount, convertMinor(12050, 'EUR', '4.05', 'SAR'));
  assert.equal(e.amount, 48803, '120.50 € × 4.05 = 488.025 → 488.03 SAR (half up)');
  assert.equal(e.orig_amount, 12050);
  assert.equal(e.orig_currency, 'EUR');
  assert.equal(e.fx_rate, '4.05');
  const bad = await A.op(gid, 'expense.add', { title: 'x', orig_currency: 'EUR', orig_amount: 100, fx_rate: 'abc', date: '2026-10-03', split: { mode: 'all' } });
  assert.equal(bad.data.error, 'fx_rate_invalid');
  // Editing back to riyals clears the foreign fields.
  assert.equal((await A.op(gid, 'expense.edit', { id: e.id, title: 'Dinner', amount: 50000, date: e.date, paid_by: mB, split: { mode: 'all' } })).status, 200);
  s = await A.snap(gid);
  const e2 = s.expenses.find(x => x.id === e.id);
  assert.equal(e2.orig_currency, null);
  assert.equal(e2.amount, 50000);
});

await step('receipt photos: attach, view (members only), limit, remove', async () => {
  const e = s.expenses.find(x => x.title === 'Hotel');
  const add = await A.op(gid, 'receipt.add', { expense_id: e.id, mime: 'image/jpeg', data: JPEG });
  assert.equal(add.status, 200, JSON.stringify(add.data));
  s = await A.snap(gid);
  assert.equal(s.receipts.length, 1);
  assert.ok(!('data' in s.receipts[0]), 'snapshots never carry the image bytes');
  const img = await B.req('GET', `/api/groups/${gid}/receipts/${add.data.id}`, undefined, true);
  assert.equal(img.status, 200);
  assert.equal(img.headers.get('content-type'), 'image/jpeg');
  assert.equal(Buffer.from(await img.arrayBuffer()).toString('base64'), JPEG);
  const stranger = new Client();
  await stranger.post('/api/me', { name: 'X' });
  assert.equal((await stranger.req('GET', `/api/groups/${gid}/receipts/${add.data.id}`, undefined, true)).status, 404);
  assert.equal((await A.op(gid, 'receipt.add', { expense_id: e.id, mime: 'image/gif', data: JPEG })).data.error, 'mime_invalid');
  assert.equal((await A.op(gid, 'receipt.add', { expense_id: e.id, mime: 'image/jpeg', data: BIG })).data.error, 'image_too_large');
  // The bytes must be the image type they claim.
  const OTHER = btoa('this is a text file '.repeat(10));
  assert.equal((await A.op(gid, 'receipt.add', { expense_id: e.id, mime: 'image/png', data: OTHER })).data.error, 'image_invalid');
  for (let i = 0; i < 3; i++) await A.op(gid, 'receipt.add', { expense_id: e.id, mime: 'image/jpeg', data: JPEG });
  assert.equal((await A.op(gid, 'receipt.add', { expense_id: e.id, mime: 'image/jpeg', data: JPEG })).data.error, 'too_many_receipts');
  // Fahad can't delete MKT's photo; MKT can.
  assert.equal((await B.op(gid, 'receipt.remove', { id: add.data.id })).status, 403);
  assert.equal((await A.op(gid, 'receipt.remove', { id: add.data.id })).status, 200);
  s = await A.snap(gid);
  assert.equal(s.receipts.length, 3);
});

await step('a member can attach a receipt to their own expense still waiting for approval', async () => {
  const id = 'pendingexpense01';
  const r = await B.op(gid, 'expense.add', { id, title: 'Taxi', amount: 9000, date: '2026-10-04', paid_by: mB, split: { mode: 'all' } });
  assert.equal(r.status, 202);
  assert.equal((await B.op(gid, 'receipt.add', { expense_id: id, mime: 'image/jpeg', data: JPEG })).status, 200);
  assert.equal((await A.op(gid, 'receipt.add', { expense_id: id, mime: 'image/jpeg', data: JPEG })).status, 404, 'only the requester');
});

await step('reminders: with no notifications turned on, nothing is sent and the app falls back', async () => {
  const r = await A.op(gid, 'member.nudge', { id: mB, amount: 5000 });
  assert.equal(r.status, 200);
  assert.equal(r.data.sent, 0);
  assert.equal((await A.op(gid, 'member.nudge', { id: mA })).data.error, 'member_invalid', 'not yourself');
});

await step('push subscriptions are validated and the server key is stable', async () => {
  const k1 = (await A.get('/api/push/key')).data.key, k2 = (await B.get('/api/push/key')).data.key;
  assert.equal(k1, k2);
  assert.equal(Buffer.from(k1.replace(/-/g, '+').replace(/_/g, '/'), 'base64').length, 65);
  assert.equal((await A.post('/api/push/subscribe', { endpoint: 'http://insecure.example/x', keys: { p256dh: 'a', auth: 'b' } })).data.error, 'endpoint_invalid');
  assert.equal((await A.post('/api/push/subscribe', { endpoint: 'https://push.example/x', keys: { p256dh: 'short', auth: 'b' } })).data.error, 'keys_invalid');
  assert.equal((await A.post('/api/push/subscribe', { endpoint: 'https://push.example/x', keys: { p256dh: Buffer.alloc(65, 4).toString('base64url'), auth: Buffer.alloc(16, 1).toString('base64url') } })).data.error, 'keys_invalid', 'not a point on the curve');
  const kp = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const p256dh = Buffer.from(await crypto.subtle.exportKey('raw', kp.publicKey)).toString('base64url'), auth = Buffer.alloc(16, 1).toString('base64url');
  assert.equal((await A.post('/api/push/subscribe', { endpoint: 'https://push.invalid/sub/1', keys: { p256dh, auth } })).status, 200);
  assert.equal((await A.post('/api/push/unsubscribe', { endpoint: 'https://push.invalid/sub/1' })).status, 200);
  assert.equal((await new Client().post('/api/push/subscribe', {})).status, 403, 'signed-in only');
});

await step('switching a trip to monthly re-stamps entries by date, and back again', async () => {
  assert.equal((await A.op(gid, 'group.edit', { period: 'monthly' })).status, 200);
  s = await A.snap(gid);
  assert.equal(s.group.period, 'monthly');
  const cycles = new Set(s.expenses.map(e => e.cycle));
  assert.ok(cycles.size >= 2, 'September and October split apart');
  assert.equal(lifetimeSummary(s).total, 750000, 'nothing lost');
  assert.equal((await A.op(gid, 'group.edit', { period: 'once' })).status, 200);
  s = await A.snap(gid);
  assert.equal(new Set(s.expenses.map(e => e.cycle)).size, 1);
});

await step('a group with recurring bills can’t become one-off', async () => {
  const r = await A.post('/api/groups', { name: 'Flat', kind: 'apartment', bills: [{ title: 'Rent', category: 'rent', amount: 100000 }] });
  assert.equal((await A.snap(r.data.id)).group.period, 'monthly');
  assert.equal((await A.op(r.data.id, 'group.edit', { period: 'once' })).data.error, 'period_has_bills');
});

console.log(`\nAll ${passed} trip checks passed ✅`);
