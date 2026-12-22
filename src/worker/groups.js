// Groups: create, load a snapshot, invites/join requests, public statement, export.

import { json, bad, notFound, newId, humanCode, token, now, str, emoji, oneOf, int, readJson, cycleKey } from './util.js';
import { requireUser } from './auth.js';
import { notifyUsers, pushText } from './push.js';
import {
  CURRENCIES, POOL, cycleOf, cycleFor, todayIn, billDueIn, cyclesToPost, resolveSplit, cycleRange,
  cycleSummary, isAmount, shiftCycle, billPeriodAmount, cycleIndex,
} from '../../public/js/shared/money.js';
import { DEFAULT_CATEGORIES, categoriesOf, normaliseCategories } from '../../public/js/shared/categories.js';

export const KINDS = ['istiraha', 'apartment', 'office', 'family', 'trip', 'project', 'other'];
/** The keys a group accepts on an expense or bill. */
export const catKeys = group => new Set(categoriesOf(group).map(c => c.k));
export const CATEGORIES = DEFAULT_CATEGORIES.map(c => c.k);

const parse = s => { try { return JSON.parse(s); } catch { return null; } };

export function currentCycle(group) {
  return cycleFor(group, todayIn(group.tz));
}

// How far a group's start can be moved from today's cycle. Bills post lazily
// for at most 24 cycles back (cyclesToPost), so the start never goes further.
export const START_BACK = 24;
export const START_AHEAD = 3;

/** Throws unless `cycle` is within the window a group may start in. */
export function checkStart(cycle, current) {
  const k = cycleIndex(cycleKey(cycle, 'start_cycle')), c = cycleIndex(current);
  if (k < c - START_BACK || k > c + START_AHEAD) throw bad('start_cycle_invalid');
  return cycle;
}

/**
 * The cycle a group starts in. Older groups have no start_cycle stored: use the
 * earliest recurring bill, else the cycle the group was created in.
 */
export function startOf(group, bills = []) {
  if (group.start_cycle) return group.start_cycle;
  if (group.period === 'once' && group.fixed_cycle) return group.fixed_cycle;
  const starts = bills.filter(b => !b.deleted_at).map(b => b.start_cycle).sort();
  const made = cycleOf(todayIn(group.tz, new Date(group.created_at)), group.cycle_day);
  return starts[0] && starts[0] < made ? starts[0] : made;
}

/** The cycle a completed group was closed in — where its screens open. */
export function closedCycle(group) {
  return cycleFor(group, todayIn(group.tz, new Date(group.closed_at)));
}

/** Loads the group and the caller's membership. 404s if either is missing. */
export async function loadCtx(env, request, gid) {
  const { user } = await requireUser(env, request);
  const [g, ms] = await env.DB.batch([
    env.DB.prepare('SELECT * FROM groups WHERE id = ? AND deleted_at IS NULL').bind(gid),
    env.DB.prepare('SELECT * FROM members WHERE group_id = ? ORDER BY joined_at').bind(gid),
  ]);
  const group = g.results[0];
  if (!group) throw notFound('group_not_found');
  group.categories = parse(group.categories);
  const members = ms.results;
  const me = members.find(m => m.user_id === user.id && m.status === 'active');
  if (!me) throw notFound('group_not_found');
  return { env, db: env.DB, user, group, members, me, isAdmin: me.role === 'owner' || me.role === 'admin' };
}

// ---------------------------------------------------------------------------
// Recurring bills are posted lazily: the first request in a new cycle writes
// that cycle's entries. The unique (bill_id, cycle) index makes it race-safe.
// ---------------------------------------------------------------------------

export function billExpenseStmt(db, group, bill, members, cycle) {
  const split = resolveSplit(parse(bill.split) || { mode: 'all' }, members);
  const t = now();
  const amount = billPeriodAmount(bill, cycle, group.cycle_day);
  return db.prepare(
    `INSERT OR IGNORE INTO expenses (id, group_id, title, category, amount, date, cycle, paid_by, split, bill_id, estimated, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`
  ).bind(newId(), group.id, bill.title, bill.category, amount, cycleRange(cycle, group.cycle_day).start, cycle,
    bill.paid_by || POOL, JSON.stringify(split), bill.id, bill.variable ? 1 : 0, t, t);
}

/** Members who share a cycle's recurring bills: everyone not marked away for it. */
export function presentIn(members, away, cycle) {
  const out = new Set(away.filter(a => a.cycle === cycle).map(a => a.member_id));
  return out.size ? members.filter(m => !out.has(m.id)) : members;
}

export async function ensureBillsPosted(env, group, members) {
  if (group.closed_at) return false;          // a completed group posts nothing new
  const cur = currentCycle(group);
  if (group.posted_through === cur) return false;
  const [b, a] = await env.DB.batch([
    env.DB.prepare('SELECT * FROM bills WHERE group_id = ? AND deleted_at IS NULL AND active = 1').bind(group.id),
    env.DB.prepare('SELECT member_id, cycle FROM member_away WHERE group_id = ?').bind(group.id),
  ]);
  const bills = b.results, away = a.results;
  const stmts = [];
  for (const cycle of cyclesToPost(group.posted_through, cur)) {
    const here = presentIn(members, away, cycle);
    for (const b of bills) if (billDueIn(b, cycle)) stmts.push(billExpenseStmt(env.DB, group, b, here, cycle));
  }
  stmts.push(env.DB.prepare('UPDATE groups SET posted_through = ?, rev = rev + ? WHERE id = ?').bind(cur, stmts.length ? 1 : 0, group.id));
  await env.DB.batch(stmts);
  group.posted_through = cur;
  if (stmts.length > 1) group.rev += 1;
  return stmts.length > 1;
}

// ---------------------------------------------------------------------------
// Create
// ---------------------------------------------------------------------------

export async function createGroup(env, request) {
  const { user } = await requireUser(env, request);
  const body = await readJson(request);
  const name = str(body.name, { max: 50, field: 'name' });
  const kind = body.kind ? oneOf(body.kind, KINDS, 'kind') : 'istiraha';
  const currency = body.currency ? oneOf(body.currency, Object.keys(CURRENCIES), 'currency') : 'SAR';
  const cycleDay = body.cycle_day === undefined ? 1 : int(body.cycle_day, { min: 1, max: 28, field: 'cycle_day' });
  const mode = body.mode ? oneOf(body.mode, ['pool', 'split'], 'mode') : 'pool';
  // Trips and projects are one period from start to finish, not monthly.
  const period = body.period ? oneOf(body.period, ['monthly', 'once'], 'period') : (kind === 'trip' || kind === 'project' ? 'once' : 'monthly');

  const count = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM members m JOIN groups g ON g.id = m.group_id WHERE m.user_id = ? AND m.role = 'owner' AND g.deleted_at IS NULL`
  ).bind(user.id).first();
  if (count.n >= 20) throw bad('too_many_groups');

  const categories = normaliseCategories(body.categories);
  const id = newId();
  const memberId = newId();
  const t = now();
  // The group may start before today (shared since September) or a little after.
  const today = cycleOf(todayIn('Asia/Riyadh'), cycleDay);
  const start = body.start_cycle ? checkStart(body.start_cycle, today) : today;
  const fixed = period === 'once' ? start : null;
  const cur = start;
  const stmts = [
    env.DB.prepare(
      `INSERT INTO groups (id, name, emoji, kind, currency, cycle_day, mode, treasurer_id, invite_code, created_by, created_at, posted_through, categories, period, fixed_cycle, start_cycle)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
    ).bind(id, name, emoji(body.emoji, '🏕️'), kind, currency, cycleDay, mode, memberId, humanCode(8), user.id, t, shiftCycle(start, -1), categories ? JSON.stringify(categories) : null, period, fixed, start),
    env.DB.prepare(`INSERT INTO members (id, group_id, user_id, name, emoji, role, joined_at) VALUES (?,?,?,?,?,'owner',?)`)
      .bind(memberId, id, user.id, user.name, user.emoji, t),
    env.DB.prepare(`INSERT INTO activity (group_id, member_id, kind, data, created_at) VALUES (?,?,?,?,?)`)
      .bind(id, memberId, 'group.create', JSON.stringify({ name }), t),
  ];
  // "We are six" — a seat for everyone else, which invitees can claim later.
  const people = Array.isArray(body.members) ? body.members.slice(0, 49) : [];
  for (const nm of people) {
    const who = str(nm, { max: 40, field: 'name', optional: true });
    if (!who) continue;
    stmts.push(env.DB.prepare(`INSERT INTO members (id, group_id, name, joined_at) VALUES (?,?,?,?)`).bind(newId(), id, who, t));
  }

  // Starter bills, each with its own period and amount basis.
  const bills = Array.isArray(body.bills) ? body.bills.slice(0, 12) : [];
  const keys = catKeys({ categories });
  for (const b of bills) {
    const unit = Number(b.amount);
    if (!isAmount(unit)) continue;
    const every = Number.isSafeInteger(b.every) && b.every >= 1 && b.every <= 12 ? b.every : 1;
    const basis = ['period', 'month', 'day'].includes(b.basis) ? b.basis : 'period';
    const amount = billPeriodAmount({ unit_amount: unit, basis, every, amount: unit }, cur, cycleDay);
    if (!isAmount(amount)) continue;
    stmts.push(env.DB.prepare(
      `INSERT INTO bills (id, group_id, title, category, amount, unit_amount, basis, every, start_cycle, variable, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
    ).bind(newId(), id, str(b.title, { max: 60, field: 'title' }), keys.has(b.category) ? b.category : 'other', amount, unit, basis, every, cur, b.variable ? 1 : 0, t, t));
  }
  await env.DB.batch(stmts);
  return json({ id }, 201);
}

// ---------------------------------------------------------------------------
// Snapshot — one round-trip with everything the group screens need. The
// client computes balances with the same money.js the server uses.
// ---------------------------------------------------------------------------

export async function getSnapshot(env, request, gid) {
  const ctx = await loadCtx(env, request, gid);
  await ensureBillsPosted(env, ctx.group, ctx.members);
  const q = sql => env.DB.prepare(sql).bind(gid);
  const since = now() - 7 * 86400000;   // "recently deleted" window an admin can undo
  const [bills, expenses, payments, needs, votes, requests, joins, activity, receipts, away, gone] = await env.DB.batch([
    q('SELECT * FROM bills WHERE group_id = ? AND deleted_at IS NULL ORDER BY created_at'),
    q('SELECT * FROM expenses WHERE group_id = ? AND deleted_at IS NULL ORDER BY date DESC, created_at DESC'),
    q('SELECT * FROM payments WHERE group_id = ? AND deleted_at IS NULL ORDER BY date DESC, created_at DESC'),
    q('SELECT * FROM needs WHERE group_id = ? AND deleted_at IS NULL ORDER BY created_at DESC'),
    q('SELECT v.* FROM need_votes v JOIN needs n ON n.id = v.need_id WHERE n.group_id = ?'),
    q(`SELECT * FROM requests WHERE group_id = ? AND (status = 'pending' OR decided_at > ${now() - 14 * 86400000}) ORDER BY created_at DESC LIMIT 100`),
    q(`SELECT id, name, emoji, claim_id, created_at FROM join_requests WHERE group_id = ? AND status = 'pending' ORDER BY created_at`),
    q('SELECT * FROM activity WHERE group_id = ? ORDER BY id DESC LIMIT 60'),
    q('SELECT id, expense_id, mime, size, created_by, created_at FROM receipts WHERE group_id = ? AND deleted_at IS NULL ORDER BY created_at'),
    q('SELECT member_id, cycle FROM member_away WHERE group_id = ?'),
    env.DB.prepare(`SELECT * FROM (
        SELECT 'expense' AS kind, id, title, amount, deleted_at, cycle FROM expenses WHERE group_id = ?1 AND deleted_at > ?2
        UNION ALL SELECT 'payment', id, COALESCE(note, ''), amount, deleted_at, cycle FROM payments WHERE group_id = ?1 AND deleted_at > ?2
        UNION ALL SELECT 'bill', id, title, amount, deleted_at, NULL FROM bills WHERE group_id = ?1 AND deleted_at > ?2
        UNION ALL SELECT 'need', id, title, est_amount, deleted_at, NULL FROM needs WHERE group_id = ?1 AND deleted_at > ?2
      ) ORDER BY deleted_at DESC LIMIT 50`).bind(gid, since),
  ]);
  const g = ctx.group;
  return json({
    group: {
      id: g.id, name: g.name, emoji: g.emoji, kind: g.kind, currency: g.currency, cycle_day: g.cycle_day,
      mode: g.mode, approval: g.approval, join_approval: g.join_approval, treasurer_id: g.treasurer_id,
      invite_code: g.invite_code, share_token: ctx.isAdmin ? g.share_token : null, tz: g.tz, rev: g.rev,
      categories: categoriesOf(g),
      current_cycle: currentCycle(g), today: todayIn(g.tz),
      closed_at: g.closed_at || null, closed_by: g.closed_by || null,
      closed_cycle: g.closed_at ? closedCycle(g) : null,
      period: g.period || 'monthly', fixed_cycle: g.fixed_cycle || null,
      start_cycle: startOf(g, bills.results),
      trip_start: g.trip_start || null, trip_end: g.trip_end || null,
    },
    me: { member_id: ctx.me.id, role: ctx.me.role },
    members: ctx.members.map(m => ({ id: m.id, name: m.name, emoji: m.emoji, role: m.role, weight: m.weight, status: m.status, linked: !!m.user_id, name_locked: !!m.name_locked, joined_at: m.joined_at })),
    bills: bills.results.map(b => ({ ...b, split: parse(b.split) })),
    expenses: expenses.results.map(e => ({ ...e, split: parse(e.split) })),
    payments: payments.results,
    needs: needs.results,
    votes: votes.results,
    requests: requests.results.map(r => ({ ...r, payload: parse(r.payload) })),
    joins: ctx.isAdmin ? joins.results : [],
    activity: activity.results.map(a => ({ ...a, data: parse(a.data) })),
    receipts: receipts.results,
    away: away.results,
    deleted: ctx.isAdmin ? gone.results : [],
  });
}

export async function getRev(env, request, gid) {
  const { user } = await requireUser(env, request);
  const row = await env.DB.prepare(
    `SELECT g.rev FROM groups g JOIN members m ON m.group_id = g.id
      WHERE g.id = ? AND g.deleted_at IS NULL AND m.user_id = ? AND m.status = 'active'`
  ).bind(gid, user.id).first();
  if (!row) throw notFound('group_not_found');
  return json({ rev: row.rev });
}

// ---------------------------------------------------------------------------
// Joining — by invite code. An admin approves unless the group turned it off.
// A joiner can claim an existing name (placeholder member, or their own old
// account on a lost phone); claims always need approval.
// ---------------------------------------------------------------------------

async function groupByCode(env, code) {
  const c = String(code || '').toUpperCase().replace(/[^0-9A-Z]/g, '');
  if (c.length !== 8) throw notFound('invite_invalid');
  const g = await env.DB.prepare('SELECT * FROM groups WHERE invite_code = ? AND deleted_at IS NULL').bind(c).first();
  if (!g) throw notFound('invite_invalid');
  return g;
}

export async function joinPreview(env, request, code, session) {
  const g = await groupByCode(env, code);
  const { results: members } = await env.DB.prepare(
    `SELECT id, name, emoji, user_id, role FROM members WHERE group_id = ? AND status = 'active' ORDER BY joined_at`
  ).bind(g.id).all();
  let state = null;
  if (session) {
    if (members.some(m => m.user_id === session.user.id)) state = 'member';
    else {
      const p = await env.DB.prepare(`SELECT id FROM join_requests WHERE group_id = ? AND user_id = ? AND status = 'pending'`).bind(g.id, session.user.id).first();
      if (p) state = 'pending';
    }
  }
  return json({
    group: { id: g.id, name: g.name, emoji: g.emoji, kind: g.kind, members: members.length, join_approval: !!g.join_approval, closed: !!g.closed_at },
    // Names only — enough for "I'm already on the list as …". The owner's seat
    // can't be claimed: owners get back in with their permanent code.
    claimable: members.filter(m => m.role !== 'owner').map(m => ({ id: m.id, name: m.name, emoji: m.emoji, linked: !!m.user_id })),
    state,
  });
}

export async function joinGroup(env, request, code, exec) {
  const { user } = await requireUser(env, request);
  const body = await readJson(request);
  const g = await groupByCode(env, code);
  if (g.closed_at) throw bad('group_closed');
  const mine = await env.DB.prepare(`SELECT id FROM members WHERE group_id = ? AND user_id = ? AND status = 'active'`).bind(g.id, user.id).first();
  if (mine) return json({ state: 'member', group_id: g.id });
  const pending = await env.DB.prepare(`SELECT id FROM join_requests WHERE group_id = ? AND user_id = ? AND status = 'pending'`).bind(g.id, user.id).first();
  if (pending) return json({ state: 'pending', group_id: g.id });

  let claimId = null;
  if (body.claim_id) {
    const m = await env.DB.prepare(`SELECT id, role FROM members WHERE id = ? AND group_id = ? AND status = 'active'`).bind(String(body.claim_id), g.id).first();
    if (!m) throw bad('claim_invalid');
    if (m.role === 'owner') throw bad('claim_owner');
    claimId = m.id;
  }
  const { n } = await env.DB.prepare(`SELECT COUNT(*) AS n FROM members WHERE group_id = ? AND status = 'active'`).bind(g.id).first();
  if (n >= 100) throw bad('group_full');

  const t = now();
  if (!g.join_approval && !claimId) {
    const id = newId();
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO members (id, group_id, user_id, name, emoji, role, joined_at) VALUES (?,?,?,?,?,'member',?)`).bind(id, g.id, user.id, user.name, user.emoji, t),
      env.DB.prepare(`INSERT INTO activity (group_id, member_id, kind, data, created_at) VALUES (?,?,?,?,?)`).bind(g.id, id, 'member.join', JSON.stringify({ name: user.name }), t),
      env.DB.prepare('UPDATE groups SET rev = rev + 1 WHERE id = ?').bind(g.id),
    ]);
    return json({ state: 'member', group_id: g.id });
  }
  const jid = newId();
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO join_requests (id, group_id, user_id, name, emoji, claim_id, created_at) VALUES (?,?,?,?,?,?,?)`)
      .bind(jid, g.id, user.id, user.name, user.emoji, claimId, t),
    env.DB.prepare('UPDATE groups SET rev = rev + 1 WHERE id = ?').bind(g.id),
  ]);
  // Let the admins know someone is waiting at the door.
  const { results: adm } = await env.DB.prepare(`SELECT user_id FROM members WHERE group_id=? AND status='active' AND user_id IS NOT NULL AND role IN ('owner','admin')`).bind(g.id).all();
  const p = notifyUsers(env, adm.map(a => a.user_id), g.id, `join:${jid}`, lang => ({ title: `${g.emoji} ${g.name}`, body: pushText(lang, 'join_new', { x: user.name }), url: `/g/${g.id}/more#approvals` }))
    .catch(e => console.error('notify', e && e.message));
  if (exec && exec.waitUntil) exec.waitUntil(p);
  return json({ state: 'pending', group_id: g.id });
}

// ---------------------------------------------------------------------------
// Public read-only statement (/s/<token>) — off by default, admin toggles it.
// ---------------------------------------------------------------------------

export async function publicStatement(env, tok) {
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(tok)) throw notFound();
  const g = await env.DB.prepare('SELECT * FROM groups WHERE share_token = ? AND deleted_at IS NULL').bind(tok).first();
  if (!g) throw notFound();
  const [ms, ex, pa, ne] = await env.DB.batch([
    env.DB.prepare('SELECT id, name, emoji, weight, status FROM members WHERE group_id = ? ORDER BY joined_at').bind(g.id),
    env.DB.prepare('SELECT id, title, category, amount, date, cycle, paid_by, split FROM expenses WHERE group_id = ? AND deleted_at IS NULL').bind(g.id),
    env.DB.prepare('SELECT id, from_id, to_id, amount, date, cycle FROM payments WHERE group_id = ? AND deleted_at IS NULL').bind(g.id),
    env.DB.prepare(`SELECT title, emoji, est_amount, status FROM needs WHERE group_id = ? AND deleted_at IS NULL AND status IN ('open','approved') ORDER BY created_at DESC LIMIT 20`).bind(g.id),
  ]);
  const members = ms.results;
  const expenses = ex.results.map(e => ({ ...e, split: parse(e.split) }));
  const cycle = g.closed_at ? closedCycle(g) : currentCycle(g);
  const s = cycleSummary({ members, expenses, payments: pa.results }, cycle);
  return json({
    group: { name: g.name, emoji: g.emoji, currency: g.currency, mode: g.mode, cycle_day: g.cycle_day, cycle, closed_at: g.closed_at || null, period: g.period || 'monthly', range: cycleRange(cycle, g.cycle_day), categories: categoriesOf({ ...g, categories: parse(g.categories) }) },
    total: s.total, poolCash: s.poolCash, outstanding: s.outstanding, target: s.target, collected: s.collected,
    rows: members.filter(m => m.status === 'active' || s.byId[m.id].closing !== 0).map(m => {
      const r = s.byId[m.id];
      return { name: m.name, emoji: m.emoji, charges: r.charges, paid: r.paid, due: r.due, credit: r.credit, status: r.status };
    }),
    expenses: s.expenses.map(e => ({ title: e.title, category: e.category, amount: e.amount, date: e.date })),
    needs: ne.results,
  });
}

// ---------------------------------------------------------------------------
// CSV export — the group's full ledger, for records or leaving the app.
// ---------------------------------------------------------------------------

const csvCell = v => {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // stop spreadsheet formula injection
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export async function exportCsv(env, request, gid) {
  const ctx = await loadCtx(env, request, gid);
  const [ex, pa] = await env.DB.batch([
    env.DB.prepare('SELECT * FROM expenses WHERE group_id = ? AND deleted_at IS NULL ORDER BY date').bind(gid),
    env.DB.prepare('SELECT * FROM payments WHERE group_id = ? AND deleted_at IS NULL ORDER BY date').bind(gid),
  ]);
  const name = id => id === POOL ? 'Pool' : (ctx.members.find(m => m.id === id)?.name || '?');
  const div = 10 ** CURRENCIES[ctx.group.currency].minor;
  const rows = [['type', 'date', 'cycle', 'title', 'category', 'amount', 'currency', 'paid_by', 'to', 'note']];
  for (const e of ex.results) rows.push(['expense', e.date, e.cycle, e.title, e.category, (e.amount / div).toFixed(CURRENCIES[ctx.group.currency].minor), ctx.group.currency, name(e.paid_by), '', e.note || '']);
  for (const p of pa.results) rows.push(['payment', p.date, p.cycle, '', '', (p.amount / div).toFixed(CURRENCIES[ctx.group.currency].minor), ctx.group.currency, name(p.from_id), name(p.to_id), p.note || '']);
  const body = '﻿' + rows.map(r => r.map(csvCell).join(',')).join('\r\n');
  return new Response(body, {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="qtatie-${gid}.csv"`,
      'Cache-Control': 'no-store',
    },
  });
}

// ---------------------------------------------------------------------------
// Receipt photo — members of the group only.
// ---------------------------------------------------------------------------

export async function getReceipt(env, request, gid, rid) {
  await loadCtx(env, request, gid);
  const r = await env.DB.prepare('SELECT mime, data FROM receipts WHERE id = ? AND group_id = ? AND deleted_at IS NULL').bind(rid, gid).first();
  if (!r) throw notFound();
  const bytes = r.data instanceof ArrayBuffer ? new Uint8Array(r.data) : new Uint8Array(r.data);
  return new Response(bytes, {
    headers: {
      'Content-Type': r.mime,
      'Cache-Control': 'private, max-age=31536000, immutable',
      'Content-Disposition': 'inline',
    },
  });
}

export { token as shareToken };
