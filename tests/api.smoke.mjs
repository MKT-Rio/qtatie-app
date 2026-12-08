// End-to-end API test against a running dev server (npm run dev).
//   BASE=http://127.0.0.1:8787 node tests/api.smoke.mjs
// Walks four people through a real month: create, invite, approve, pay,
// wishlist, trust mode, device linking, public link, export, deletion.

import assert from 'node:assert/strict';
import { cycleSummary, balances, POOL } from '../public/js/shared/money.js';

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
  constructor(name) { this.name = name; this.cookie = ''; }
  async req(method, path, body, { csrf = true } = {}) {
    const headers = {};
    if (this.cookie) headers.Cookie = this.cookie;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (csrf && method !== 'GET') headers['X-Qtatie'] = '1';
    const res = await fetch(BASE + path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
    const set = res.headers.get('set-cookie');
    if (set) {
      const v = set.split(';')[0];
      this.cookie = v.endsWith('=') ? '' : v;
    }
    const text = await res.text();
    let data; try { data = JSON.parse(text); } catch { data = text; }
    return { status: res.status, data, headers: res.headers };
  }
  get(p) { return this.req('GET', p); }
  post(p, b = {}) { return this.req('POST', p, b); }
  op(gid, op, data = {}) { return this.post(`/api/groups/${gid}/op`, { op, data }); }
  snap(gid) { return this.get(`/api/groups/${gid}`).then(r => { assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data; }); }
}

async function step(name, fn) {
  try { await fn(); passed++; console.log('  ✔', name); }
  catch (e) { console.error('  ✖', name, '\n', e); process.exit(1); }
}

const A = new Client('Abu Fahad'), B = new Client('Khalid'), C = new Client('Saad'), X = new Client('Stranger');
let gid, invite, placeholderId, bMember, cycle;

console.log(`Qtatie API smoke test → ${BASE}`);

await step('health', async () => {
  const r = await X.get('/api/health');
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
});

await step('no session → user null', async () => {
  const r = await X.get('/api/me');
  assert.deepEqual(r.data, { user: null });
});

await step('CSRF: POST without X-Qtatie is refused', async () => {
  const r = await X.req('POST', '/api/me', { name: 'x' }, { csrf: false });
  assert.equal(r.status, 403);
  assert.equal(r.data.error, 'csrf');
});

await step('CSRF: foreign Origin is refused', async () => {
  const res = await fetch(BASE + '/api/me', { method: 'POST', headers: { 'X-Qtatie': '1', Origin: 'https://evil.example', 'Content-Type': 'application/json' }, body: '{"name":"x"}' });
  assert.equal(res.status, 403);
});

await step('sign up three people (cookie is HttpOnly + Secure)', async () => {
  const r = await A.post('/api/me', { name: 'أبو فهد', emoji: '🧔', lang: 'ar' });
  assert.equal(r.status, 201);
  assert.match(r.headers.get('set-cookie'), /HttpOnly/);
  assert.match(r.headers.get('set-cookie'), /Secure/);
  assert.match(r.headers.get('set-cookie'), /SameSite=Lax/);
  assert.equal((await B.post('/api/me', { name: 'خالد', emoji: '😎' })).status, 201);
  assert.equal((await C.post('/api/me', { name: 'Saad', emoji: '🦁', lang: 'en' })).status, 201);
  assert.equal((await A.get('/api/me')).data.user.name, 'أبو فهد');
});

await step('validation: empty name rejected', async () => {
  const r = await X.post('/api/me', { name: '   ' });
  assert.equal(r.status, 400);
  assert.equal(r.data.error, 'name_required');
});

await step('A creates an istiraha with starter bills → bills post for this cycle', async () => {
  const r = await A.post('/api/groups', {
    name: 'استراحة الشباب', kind: 'istiraha', emoji: '🏕️', currency: 'SAR', cycle_day: 1, mode: 'pool',
    bills: [
      { title: 'إيجار', category: 'rent', amount: 400000 },
      { title: 'كهرباء', category: 'electricity', amount: 60000, variable: true },
    ],
  });
  assert.equal(r.status, 201);
  gid = r.data.id;
  const s = await A.snap(gid);
  invite = s.group.invite_code;
  cycle = s.group.current_cycle;
  assert.equal(s.me.role, 'owner');
  assert.equal(s.bills.length, 2);
  assert.equal(s.expenses.length, 2, 'both bills posted');
  assert.ok(s.expenses.every(e => e.cycle === cycle && e.bill_id));
  assert.equal(s.expenses.find(e => e.category === 'electricity').estimated, 1);
  // Loading again must not double-post.
  assert.equal((await A.snap(gid)).expenses.length, 2);
});

await step('stranger cannot read the group (404, no leak)', async () => {
  const r = await X.get(`/api/groups/${gid}`);
  assert.equal(r.status, 403); // no session at all
  const r2 = await C.get(`/api/groups/${gid}`);
  assert.equal(r2.status, 404);
});

await step('A adds a placeholder member (Saad, not on the app yet)', async () => {
  const r = await A.op(gid, 'member.add', { name: 'سعد', emoji: '🦁' });
  assert.equal(r.status, 200);
  placeholderId = r.data.id;
});

await step('join preview shows the group and claimable names', async () => {
  const r = await B.get(`/api/join/${invite}`);
  assert.equal(r.status, 200);
  assert.equal(r.data.group.name, 'استراحة الشباب');
  assert.ok(r.data.claimable.some(m => m.id === placeholderId));
  assert.equal((await B.get('/api/join/ZZZZZZZZ')).status, 404);
});

await step('B requests to join → pending; A approves', async () => {
  const r = await B.post(`/api/join/${invite}`, {});
  assert.equal(r.data.state, 'pending');
  assert.equal((await B.get(`/api/groups/${gid}`)).status, 404, 'not a member yet');
  const s = await A.snap(gid);
  assert.equal(s.joins.length, 1);
  assert.equal((await A.op(gid, 'join.approve', { id: s.joins[0].id })).status, 200);
  const sb = await B.snap(gid);
  bMember = sb.me.member_id;
  assert.equal(sb.me.role, 'member');
  assert.deepEqual(sb.joins, [], 'members do not see the join queue');
});

await step('C claims the placeholder "سعد" → approved → linked, name updated', async () => {
  const r = await C.post(`/api/join/${invite}`, { claim_id: placeholderId });
  assert.equal(r.data.state, 'pending');
  const s = await A.snap(gid);
  const j = s.joins.find(x => x.claim_id === placeholderId);
  assert.ok(j);
  await A.op(gid, 'join.approve', { id: j.id });
  const sc = await C.snap(gid);
  assert.equal(sc.me.member_id, placeholderId);
  const m = sc.members.find(x => x.id === placeholderId);
  assert.equal(m.linked, true);
  assert.equal(m.name, 'Saad');
});

await step('new members are included in the NEXT posting; this cycle is re-split when the bill is edited', async () => {
  // Bills posted before B/C joined were split across A + placeholder only.
  const s = await A.snap(gid);
  const bill = s.bills.find(b => b.category === 'rent');
  await A.op(gid, 'bill.edit', { id: bill.id, title: 'إيجار', category: 'rent', amount: 450000, every: 1, start_cycle: cycle, paid_by: POOL, split: { mode: 'all' } });
  const s2 = await A.snap(gid);
  const rent = s2.expenses.find(e => e.bill_id === bill.id);
  assert.equal(rent.amount, 450000);
  assert.equal(Object.keys(rent.split.w).length, 3, 'A, B, C share the rent');
});

await step('member cannot do admin ops', async () => {
  const r = await B.op(gid, 'bill.add', { title: 'x', amount: 100 });
  assert.equal(r.status, 403);
  assert.equal(r.data.error, 'admin_only');
  assert.equal((await B.op(gid, 'group.edit', { name: 'hacked' })).status, 403);
});

await step('B records "I paid 1,000" → waits for approval; A approves', async () => {
  const today = (await B.snap(gid)).group.today;
  const r = await B.op(gid, 'payment.add', { from_id: bMember, to_id: POOL, amount: 100000, date: today, method: 'transfer' });
  assert.equal(r.status, 202);
  assert.equal(r.data.pending, true);
  let s = await A.snap(gid);
  assert.equal(s.payments.length, 0, 'not applied yet');
  const req = s.requests.find(x => x.status === 'pending' && x.op === 'payment.add');
  assert.ok(req);
  assert.equal((await A.op(gid, 'request.approve', { id: req.id })).status, 200);
  s = await A.snap(gid);
  assert.equal(s.payments.length, 1);
  assert.equal(s.payments[0].created_by, bMember);
  assert.equal(s.requests.find(x => x.id === req.id).status, 'approved');
});

await step('B cannot approve their own request; can cancel it', async () => {
  const today = (await B.snap(gid)).group.today;
  const r = await B.op(gid, 'expense.add', { title: 'شاي وقهوة', category: 'groceries', amount: 15000, date: today, paid_by: bMember, split: { mode: 'all' } });
  assert.equal(r.status, 202);
  assert.equal((await B.op(gid, 'request.approve', { id: r.data.request_id })).status, 403);
  assert.equal((await B.op(gid, 'request.cancel', { id: r.data.request_id })).status, 200);
  const s = await A.snap(gid);
  assert.equal(s.requests.find(x => x.id === r.data.request_id).status, 'cancelled');
});

await step('validation: bad amounts and mismatched exact split are rejected', async () => {
  const today = (await A.snap(gid)).group.today;
  assert.equal((await A.op(gid, 'expense.add', { title: 'x', amount: -5, date: today })).data.error, 'amount_invalid');
  assert.equal((await A.op(gid, 'expense.add', { title: 'x', amount: 1.5, date: today })).data.error, 'amount_invalid');
  assert.equal((await A.op(gid, 'expense.add', { title: 'x', amount: 1000, date: '2026-02-30' })).data.error, 'date_invalid');
  const r = await A.op(gid, 'expense.add', { title: 'x', amount: 1000, date: today, split: { mode: 'exact', a: { [bMember]: 400 } } });
  assert.equal(r.data.error, 'split_sum_mismatch');
  assert.equal((await A.op(gid, 'nope.op', {})).data.error, 'op_unknown');
});

await step('wishlist: B proposes a TV, C votes, A approves, B buys (approval), splits', async () => {
  const r = await B.op(gid, 'need.add', { title: 'تلفزيون 65 بوصة', emoji: '📺', est_amount: 180000 });
  assert.equal(r.status, 200, 'proposals do not need approval');
  const needId = r.data.id;
  await C.op(gid, 'need.vote', { id: needId, value: 1 });
  let s = await A.snap(gid);
  assert.equal(s.votes.filter(v => v.need_id === needId && v.value === 1).length, 2, 'proposer + C');
  await A.op(gid, 'need.decide', { id: needId, status: 'approved' });
  const today = s.group.today;
  const buy = await B.op(gid, 'need.buy', { need_id: needId, amount: 165000, paid_by: bMember, date: today, split: { mode: 'all' } });
  assert.equal(buy.status, 202);
  s = await A.snap(gid);
  const req = s.requests.find(x => x.op === 'need.buy' && x.status === 'pending');
  await A.op(gid, 'request.approve', { id: req.id });
  s = await A.snap(gid);
  const n = s.needs.find(x => x.id === needId);
  assert.equal(n.status, 'bought');
  const e = s.expenses.find(x => x.need_id === needId);
  assert.equal(e.amount, 165000);
  assert.equal(e.paid_by, bMember);
});

await step('the books balance and dues are right', async () => {
  const s = await A.snap(gid);
  const net = balances(s);
  assert.equal(Object.values(net).reduce((a, b) => a + b, 0), 0, 'sum to zero');
  const sum = cycleSummary(s, cycle);
  const b = sum.byId[bMember];
  // Electricity was posted when A was the only member (and not re-split), so
  // B's charges = rent 4,500 / 3 + TV 1,650 / 3.
  assert.equal(b.charges, 150000 + 55000);
  assert.equal(b.paid, 100000 + 165000);
  assert.equal(b.status, 'credit');
  assert.equal(b.credit, 60000);
  assert.ok(sum.rows.every(r => r.due >= 0 && r.credit >= 0));
});

await step('trust mode: member edits own records directly, others’ via approval', async () => {
  await A.op(gid, 'group.edit', { approval: 'trust' });
  const today = (await B.snap(gid)).group.today;
  const r = await B.op(gid, 'expense.add', { title: 'ثلج', category: 'groceries', amount: 2000, date: today, paid_by: bMember });
  assert.equal(r.status, 200);
  assert.equal((await B.op(gid, 'expense.edit', { id: r.data.id, title: 'ثلج وماء', category: 'groceries', amount: 2500, date: today, paid_by: bMember })).status, 200);
  const s = await B.snap(gid);
  const rent = s.expenses.find(e => e.category === 'rent');
  const r2 = await B.op(gid, 'expense.remove', { id: rent.id });
  assert.equal(r2.status, 202, "deleting someone else's record still needs approval");
  await A.op(gid, 'request.reject', { id: r2.data.request_id, reason: 'الإيجار ثابت' });
  await A.op(gid, 'group.edit', { approval: 'strict' });
});

await step('link a second device for A', async () => {
  const code = (await A.post('/api/me/link-code')).data.code;
  assert.match(code, /^[2-9A-HJ-NP-Z]{8}$/);
  const A2 = new Client('A phone 2');
  assert.equal((await A2.post('/api/link', { code: 'WRONG123' })).status, 400);
  assert.equal((await A2.post('/api/link', { code: code.toLowerCase() })).status, 200);
  assert.equal((await A2.get('/api/me')).data.user.name, 'أبو فهد');
  assert.equal((await new Client('A3').post('/api/link', { code })).status, 400, 'codes are single-use');
});

await step('public read-only link: on → readable without login; off → gone', async () => {
  const tok = (await A.op(gid, 'group.share', { enabled: true })).data.share_token;
  const r = await X.get(`/api/public/${tok}`);
  assert.equal(r.status, 200);
  assert.equal(r.data.group.name, 'استراحة الشباب');
  assert.ok(!JSON.stringify(r.data).includes(bMember), 'no internal ids leak');
  await A.op(gid, 'group.share', { enabled: false });
  assert.equal((await X.get(`/api/public/${tok}`)).status, 404);
});

await step('CSV export has BOM and neutralises formula injection', async () => {
  const today = (await A.snap(gid)).group.today;
  await A.op(gid, 'expense.add', { title: '=HYPERLINK("x")', amount: 100, date: today });
  const res = await fetch(`${BASE}/api/groups/${gid}/export.csv`, { headers: { Cookie: A.cookie } });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-disposition'), /attachment/);
  // text() would swallow the BOM, so check the bytes Excel actually receives.
  const bytes = new Uint8Array(await res.arrayBuffer());
  assert.deepEqual([...bytes.slice(0, 3)], [0xEF, 0xBB, 0xBF], 'UTF-8 BOM for Excel');
  assert.ok(new TextDecoder().decode(bytes).includes(`'=HYPERLINK`));
});

await step('rotating the invite kills the old code', async () => {
  const r = await A.op(gid, 'group.invite');
  assert.notEqual(r.data.invite_code, invite);
  assert.equal((await X.get(`/api/join/${invite}`)).status, 404);
});

await step('B leaves; owner cannot leave without transferring', async () => {
  assert.equal((await A.op(gid, 'member.leave')).data.error, 'owner_must_transfer');
  assert.equal((await B.op(gid, 'member.leave')).status, 200);
  assert.equal((await B.get(`/api/groups/${gid}`)).status, 404);
  const s = await A.snap(gid);
  assert.equal(s.members.find(m => m.id === bMember).status, 'left');
});

await step('C deletes account → name stays on the books, account gone', async () => {
  assert.equal((await C.req('DELETE', '/api/me')).status, 200);
  assert.deepEqual((await C.get('/api/me')).data, { user: null });
  const s = await A.snap(gid);
  const m = s.members.find(x => x.id === placeholderId);
  assert.equal(m.linked, false);
  assert.equal(m.name, 'Saad');
});

await step('group delete needs the exact name', async () => {
  assert.equal((await A.op(gid, 'group.delete', { confirm: 'wrong' })).data.error, 'confirm_name');
  assert.equal((await A.op(gid, 'group.delete', { confirm: 'استراحة الشباب' })).status, 200);
  assert.equal((await A.get(`/api/groups/${gid}`)).status, 404);
});


await step('a permanent recovery code gets you back into the same account', async () => {
  const P = new Client('Recovering person');
  assert.equal((await P.post('/api/me', { name: 'صاحب القطة', emoji: '🦊' })).status, 201);
  const g = await P.post('/api/groups', { name: 'قطة الاسترجاع', kind: 'apartment' });
  assert.equal((await P.get('/api/me')).data.user.has_recovery, false);

  const code = (await P.post('/api/me/recovery')).data.code;
  assert.match(code, /^[2-9A-HJ-NP-Z]{12}$/);
  assert.equal((await P.get('/api/me')).data.user.has_recovery, true);

  // A brand-new browser — no cookie at all — types the code and is home.
  const fresh = new Client('New browser');
  assert.equal((await fresh.post('/api/recover', { code: 'ZZZZ ZZZZ ZZZZ' })).status, 400);
  assert.equal((await fresh.post('/api/recover', { code: code.toLowerCase().replace(/(.{4})/g, '$1-') })).status, 200,
    'lower case and dashes are forgiven');
  const me = (await fresh.get('/api/me')).data;
  assert.equal(me.user.name, 'صاحب القطة');
  assert.deepEqual(me.groups.map(x => x.id), [g.data.id], 'same account, same groups');

  // Rotating it retires the old code.
  const next = (await P.post('/api/me/recovery')).data.code;
  assert.notEqual(next, code);
  assert.equal((await new Client('x').post('/api/recover', { code })).status, 400, 'old code is dead');
  assert.equal((await new Client('y').post('/api/recover', { code: next })).status, 200);
});
await step('a code typed on an Arabic keyboard still works', async () => {
  const P = new Client('Arabic keyboard');
  await P.post('/api/me', { name: 'جوال', emoji: '📱' });
  const code = (await P.post('/api/me/recovery')).data.code;
  const arabicDigits = '٠١٢٣٤٥٦٧٨٩';
  const typed = code.toLowerCase().replace(/[0-9]/g, d => arabicDigits[Number(d)]).replace(/(.{4})/g, '$1-');
  const fresh = new Client('phone');
  assert.equal((await fresh.post('/api/recover', { code: typed })).status, 200, 'Arabic-Indic digits accepted');
  assert.equal((await fresh.get('/api/me')).data.user.name, 'جوال');
});

await step('any real emoji is accepted as a profile picture, text is not', async () => {
  const E = new Client('Emoji person');
  await E.post('/api/me', { name: 'صاحب الطير', emoji: '🦜' });
  assert.equal((await E.get('/api/me')).data.user.emoji, '🦜');
  for (const good of ['🐦', '🥛', '☕', '👨‍👩‍👧', '🇸🇦', '👍🏽']) {
    await E.post('/api/me', { name: 'صاحب الطير', emoji: good });
    assert.equal((await E.get('/api/me')).data.user.emoji, good, good + ' should be kept');
  }
  // Anything that is not an emoji falls back instead of becoming a label.
  await E.post('/api/me', { name: 'صاحب الطير', emoji: '<script>' });
  assert.equal((await E.get('/api/me')).data.user.emoji, '🙂');
  await E.post('/api/me', { name: 'صاحب الطير', emoji: 'اسم' });
  assert.equal((await E.get('/api/me')).data.user.emoji, '🙂');
});


console.log(`\nAll ${passed} API checks passed ✅`);
