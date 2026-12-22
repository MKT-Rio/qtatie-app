// Every change to a group goes through one endpoint: POST /api/groups/:id/op
// { op, data }. Each op declares who may run it and whether a plain member's
// submission must wait for an admin. Waiting changes live in `requests`; when
// an admin approves, the stored payload is re-validated against the current
// state and applied exactly as if the admin had made it.

import { json, bad, forbidden, notFound, newId, humanCode, token, now, str, emoji, oneOf, int, ymd, cycleKey, url, ID_RE } from './util.js';
import { loadCtx, billExpenseStmt, currentCycle, catKeys, checkStart, startOf, presentIn } from './groups.js';
import { POOL, CURRENCIES, cycleOf, cycleFor, convertMinor, normaliseRate, todayIn, shiftCycle, resolveSplit, validateSplit, isAmount, billDueIn, cycleIndex, billPeriodAmount, isWithdrawal, withdrawable, cycleRange } from '../../public/js/shared/money.js';
import { normaliseCategories, categoriesOf } from '../../public/js/shared/categories.js';
import { notifyUsers, pushText, fmtMoney } from './push.js';

export const RECEIPT_MAX = 600 * 1024;   // bytes, after the browser has compressed the photo
// Photo space: an allowance per group, and a stop below D1's size limit
// (500 MB on the free plan). Raise DB_PHOTO_STOP on a larger plan.
export const GROUP_PHOTO_BYTES = 100 * 1024 * 1024;
export const DB_PHOTO_STOP = 400 * 1024 * 1024;

const parse = s => { try { return JSON.parse(s); } catch { return null; } };

// ---------------------------------------------------------------------------
// Shared validators
// ---------------------------------------------------------------------------

function amountOf(v, field = 'amount') {
  if (!isAmount(v)) throw bad(`${field}_invalid`);
  return v;
}

function account(ctx, v, field) {
  if (v === POOL) return POOL;
  if (typeof v === 'string' && ctx.members.some(m => m.id === v)) return v;
  throw bad(`${field}_invalid`);
}

function clientId(v) {
  if (v === undefined || v === null) return newId();
  if (typeof v !== 'string' || !ID_RE.test(v)) throw bad('id_invalid');
  return v;
}

/** Accepts all|members|shares|exact, returns a stored (resolved) split. */
function splitFor(ctx, amount, raw) {
  const split = resolveSplit(raw && typeof raw === 'object' ? raw : { mode: 'all' }, ctx.members);
  if (split.mode === 'shares') {
    // Normalise weights to integers and drop zeros.
    const w = {};
    for (const [k, v] of Object.entries(split.w || {})) if (v) w[k] = v;
    split.w = w;
  }
  const err = validateSplit(amount, split, ctx.members.map(m => m.id));
  if (err) throw bad(err);
  return split.mode === 'exact' ? { mode: 'exact', a: split.a } : { mode: 'shares', w: split.w };
}

/** The file's first bytes must match the type it claims (JPEG, PNG or WebP). */
export function looksLike(b, mime) {
  const at = (i, ...v) => v.every((x, k) => b[i + k] === x);
  if (mime === 'image/jpeg') return at(0, 0xFF, 0xD8, 0xFF);
  if (mime === 'image/png') return at(0, 0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A);
  if (mime === 'image/webp') return at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50);
  return false;
}

async function row(ctx, table, id) {
  if (typeof id !== 'string' || !ID_RE.test(id)) throw bad('id_invalid');
  const r = await ctx.db.prepare(`SELECT * FROM ${table} WHERE id = ? AND group_id = ? AND deleted_at IS NULL`).bind(id, ctx.group.id).first();
  if (!r) throw notFound(`${table}_not_found`);
  return r;
}

/** A member may only take out what they overpaid, and only cash the pool holds. */
async function checkWithdrawal(ctx, memberId, amount, exclude = null) {
  const [e, p] = await ctx.db.batch([
    ctx.db.prepare('SELECT amount, paid_by, split, cycle FROM expenses WHERE group_id=? AND deleted_at IS NULL').bind(ctx.group.id),
    ctx.db.prepare('SELECT id, from_id, to_id, amount, cycle FROM payments WHERE group_id=? AND deleted_at IS NULL').bind(ctx.group.id),
  ]);
  const expenses = e.results.map(x => ({ ...x, split: parse(x.split) }));
  const max = withdrawable({ expenses, payments: p.results }, memberId, { exclude });
  if (amount > max) throw bad('withdraw_over', { max });
}

const memberName = (ctx, id) => id === POOL ? POOL : (ctx.members.find(m => m.id === id)?.name || '?');

// ---------------------------------------------------------------------------
// Op table
//   role:     minimum role to submit ('member' | 'admin' | 'owner')
//   approval: plain members' submissions wait for an admin in strict groups
//   validate: (ctx, data) → normalised payload (throws on bad input)
//   apply:    (ctx, payload, actor) → { stmts, log, result }
// ---------------------------------------------------------------------------

/**
 * Paid in another currency: the server converts with the same money.js the
 * browser used, so the stored amount (group currency) is authoritative.
 */
function fxFields(ctx, d) {
  if (!d.orig_currency || d.orig_currency === ctx.group.currency) return { amount: amountOf(d.amount), orig_amount: null, orig_currency: null, fx_rate: null };
  const cur = oneOf(d.orig_currency, Object.keys(CURRENCIES), 'currency');
  const orig = amountOf(d.orig_amount, 'orig_amount');
  const rate = normaliseRate(d.fx_rate);
  if (!rate) throw bad('fx_rate_invalid');
  const amount = convertMinor(orig, cur, rate, ctx.group.currency);
  if (!isAmount(amount)) throw bad('amount_invalid');
  return { amount, orig_amount: orig, orig_currency: cur, fx_rate: rate };
}

function expenseFields(ctx, d) {
  const fx = fxFields(ctx, d);
  const amount = fx.amount;
  const date = ymd(d.date);
  return {
    title: str(d.title, { max: 80, field: 'title' }),
    category: catKeys(ctx.group).has(d.category) ? d.category : 'other',
    amount,
    date,
    cycle: cycleFor(ctx.group, date),
    paid_by: account(ctx, d.paid_by ?? POOL, 'paid_by'),
    split: splitFor(ctx, amount, d.split),
    note: str(d.note, { max: 300, field: 'note', optional: true }),
    orig_amount: fx.orig_amount, orig_currency: fx.orig_currency, fx_rate: fx.fx_rate,
  };
}

function paymentFields(ctx, d) {
  const date = ymd(d.date);
  const p = {
    from_id: account(ctx, d.from_id, 'from'),
    to_id: account(ctx, d.to_id ?? POOL, 'to'),
    amount: amountOf(d.amount),
    date,
    cycle: cycleFor(ctx.group, date),
    method: ['transfer', 'cash', 'other'].includes(d.method) ? d.method : 'transfer',
    note: str(d.note, { max: 300, field: 'note', optional: true }),
  };
  if (p.from_id === p.to_id) throw bad('same_account');
  return p;
}

const OPS = {
  // --- Expenses -------------------------------------------------------------
  'expense.add': {
    role: 'member', approval: true,
    validate: (ctx, d) => ({ id: clientId(d.id), ...expenseFields(ctx, d) }),
    apply: (ctx, p, actor) => {
      const t = now();
      return {
        stmts: [ctx.db.prepare(
          `INSERT OR IGNORE INTO expenses (id, group_id, title, category, amount, date, cycle, paid_by, split, note, created_by, created_at, updated_at, orig_amount, orig_currency, fx_rate)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
        ).bind(p.id, ctx.group.id, p.title, p.category, p.amount, p.date, p.cycle, p.paid_by, JSON.stringify(p.split), p.note, actor, t, t, p.orig_amount ?? null, p.orig_currency ?? null, p.fx_rate ?? null)],
        log: { title: p.title, amount: p.amount, paid_by: memberName(ctx, p.paid_by) },
        result: { id: p.id },
      };
    },
  },
  'expense.edit': {
    role: 'member', approval: true, owned: 'expenses',
    validate: async (ctx, d) => { await row(ctx, 'expenses', d.id); return { id: d.id, ...expenseFields(ctx, d) }; },
    apply: async (ctx, p) => {
      const prev = await row(ctx, 'expenses', p.id);
      return {
        stmts: [ctx.db.prepare(
          `UPDATE expenses SET title=?, category=?, amount=?, date=?, cycle=?, paid_by=?, split=?, note=?, orig_amount=?, orig_currency=?, fx_rate=?, estimated=0, updated_at=? WHERE id=? AND group_id=?`
        ).bind(p.title, p.category, p.amount, p.date, p.cycle, p.paid_by, JSON.stringify(p.split), p.note, p.orig_amount ?? null, p.orig_currency ?? null, p.fx_rate ?? null, now(), p.id, ctx.group.id)],
        log: { title: p.title, amount: p.amount, before: prev.amount },
      };
    },
  },
  'expense.remove': {
    role: 'member', approval: true, owned: 'expenses',
    validate: async (ctx, d) => { const r = await row(ctx, 'expenses', d.id); return { id: r.id, title: r.title, amount: r.amount }; },
    apply: async (ctx, p) => {
      const r = await row(ctx, 'expenses', p.id);
      const stmts = [ctx.db.prepare('UPDATE expenses SET deleted_at=? WHERE id=?').bind(now(), p.id)];
      if (r.need_id) stmts.push(ctx.db.prepare(`UPDATE needs SET status='approved', expense_id=NULL WHERE id=? AND group_id=?`).bind(r.need_id, ctx.group.id));
      return { stmts, log: { title: r.title, amount: r.amount } };
    },
  },

  // --- Payments ("I paid") --------------------------------------------------
  'payment.add': {
    role: 'member', approval: true,
    validate: async (ctx, d) => {
      const p = { id: clientId(d.id), ...paymentFields(ctx, d) };
      // Pool → member is a withdrawal, so the withdrawal limit applies.
      if (!ctx.isAdmin && isWithdrawal(p)) await checkWithdrawal(ctx, p.to_id, p.amount);
      return p;
    },
    apply: (ctx, p, actor) => {
      const t = now();
      return {
        stmts: [ctx.db.prepare(
          `INSERT OR IGNORE INTO payments (id, group_id, from_id, to_id, amount, date, cycle, method, note, created_by, created_at, updated_at)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
        ).bind(p.id, ctx.group.id, p.from_id, p.to_id, p.amount, p.date, p.cycle, p.method, p.note, actor, t, t)],
        log: { from: memberName(ctx, p.from_id), to: memberName(ctx, p.to_id), amount: p.amount },
        result: { id: p.id },
      };
    },
  },
  // "Withdraw": a member takes their overpaid credit back out of the pool.
  // Admins may withdraw on a member's behalf (e.g. handing over cash).
  'payment.withdraw': {
    role: 'member', approval: true,
    validate: async (ctx, d) => {
      if (ctx.group.mode !== 'pool') throw bad('pool_only');
      const to = ctx.isAdmin && d.member_id !== undefined ? account(ctx, d.member_id, 'member') : ctx.me.id;
      if (to === POOL) throw bad('member_invalid');
      const p = { id: clientId(d.id), ...paymentFields(ctx, { ...d, from_id: POOL, to_id: to }) };
      await checkWithdrawal(ctx, to, p.amount);
      return p;
    },
    apply: (ctx, p, actor) => {
      const out = OPS['payment.add'].apply(ctx, p, actor);
      return { ...out, log: { title: memberName(ctx, p.to_id), amount: p.amount } };
    },
  },
  'payment.edit': {
    role: 'member', approval: true, owned: 'payments',
    validate: async (ctx, d) => {
      const was = await row(ctx, 'payments', d.id);
      if (was.method === 'opening') throw bad('opening_locked');
      const p = { id: d.id, ...paymentFields(ctx, d) };
      // Editing a withdrawal can't lift it past what the member may take out.
      if (!ctx.isAdmin && isWithdrawal(p)) await checkWithdrawal(ctx, p.to_id, p.amount, p.id);
      return p;
    },
    apply: async (ctx, p) => {
      const prev = await row(ctx, 'payments', p.id);
      return {
        stmts: [ctx.db.prepare(
          `UPDATE payments SET from_id=?, to_id=?, amount=?, date=?, cycle=?, method=?, note=?, updated_at=? WHERE id=? AND group_id=?`
        ).bind(p.from_id, p.to_id, p.amount, p.date, p.cycle, p.method, p.note, now(), p.id, ctx.group.id)],
        log: { from: memberName(ctx, p.from_id), amount: p.amount, before: prev.amount },
      };
    },
  },
  'payment.remove': {
    role: 'member', approval: true, owned: 'payments',
    validate: async (ctx, d) => { const r = await row(ctx, 'payments', d.id); return { id: r.id, amount: r.amount, from_id: r.from_id }; },
    apply: async (ctx, p) => {
      const r = await row(ctx, 'payments', p.id);
      return { stmts: [ctx.db.prepare('UPDATE payments SET deleted_at=? WHERE id=?').bind(now(), p.id)], log: { from: memberName(ctx, r.from_id), amount: r.amount } };
    },
  },

  // --- Needs / wishlist -----------------------------------------------------
  'need.add': {
    role: 'member', approval: false,
    validate: (ctx, d) => ({
      id: clientId(d.id),
      title: str(d.title, { max: 80, field: 'title' }),
      emoji: emoji(d.emoji, '🎁'),
      est_amount: d.est_amount ? amountOf(d.est_amount, 'est_amount') : 0,
      url: url(d.url),
      note: str(d.note, { max: 300, field: 'note', optional: true }),
    }),
    apply: (ctx, p, actor) => {
      const t = now();
      return {
        stmts: [
          ctx.db.prepare(`INSERT OR IGNORE INTO needs (id, group_id, title, emoji, est_amount, url, note, created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)`)
            .bind(p.id, ctx.group.id, p.title, p.emoji, p.est_amount, p.url, p.note, actor, t, t),
          // Proposing something counts as your 👍.
          ctx.db.prepare('INSERT OR IGNORE INTO need_votes (need_id, member_id, value) VALUES (?,?,1)').bind(p.id, actor),
        ],
        log: { title: p.title, emoji: p.emoji, est_amount: p.est_amount },
        result: { id: p.id },
      };
    },
  },
  'need.edit': {
    role: 'member', approval: false,
    validate: async (ctx, d) => {
      const n = await row(ctx, 'needs', d.id);
      if (!ctx.isAdmin && (n.created_by !== ctx.me.id || n.status !== 'open')) throw forbidden();
      return { ...OPS['need.add'].validate(ctx, { ...d, id: undefined }), id: n.id };
    },
    apply: (ctx, p) => ({
      stmts: [ctx.db.prepare('UPDATE needs SET title=?, emoji=?, est_amount=?, url=?, note=?, updated_at=? WHERE id=? AND group_id=?')
        .bind(p.title, p.emoji, p.est_amount, p.url, p.note, now(), p.id, ctx.group.id)],
      log: { title: p.title },
    }),
  },
  'need.remove': {
    role: 'member', approval: false,
    validate: async (ctx, d) => {
      const n = await row(ctx, 'needs', d.id);
      if (!ctx.isAdmin && (n.created_by !== ctx.me.id || n.status !== 'open')) throw forbidden();
      if (n.status === 'bought') throw bad('need_bought');
      return { id: n.id, title: n.title };
    },
    apply: (ctx, p) => ({ stmts: [ctx.db.prepare('UPDATE needs SET deleted_at=? WHERE id=?').bind(now(), p.id)], log: { title: p.title } }),
  },
  'need.vote': {
    role: 'member', approval: false, quiet: true,
    validate: async (ctx, d) => {
      const n = await row(ctx, 'needs', d.id);
      if (n.status !== 'open' && n.status !== 'approved') throw bad('need_closed');
      return { id: n.id, value: [1, -1, 0].includes(d.value) ? d.value : 0 };
    },
    apply: (ctx, p, actor) => ({
      stmts: [p.value
        ? ctx.db.prepare('INSERT INTO need_votes (need_id, member_id, value) VALUES (?,?,?) ON CONFLICT(need_id, member_id) DO UPDATE SET value=excluded.value').bind(p.id, actor, p.value)
        : ctx.db.prepare('DELETE FROM need_votes WHERE need_id=? AND member_id=?').bind(p.id, actor)],
    }),
  },
  'need.decide': {
    role: 'admin',
    validate: async (ctx, d) => {
      const n = await row(ctx, 'needs', d.id);
      if (n.status === 'bought') throw bad('need_bought');
      return { id: n.id, title: n.title, status: oneOf(d.status, ['open', 'approved', 'rejected'], 'status') };
    },
    apply: (ctx, p, actor) => ({
      stmts: [ctx.db.prepare('UPDATE needs SET status=?, decided_by=?, updated_at=? WHERE id=?').bind(p.status, actor, now(), p.id)],
      log: { title: p.title, status: p.status },
    }),
  },
  'need.buy': {
    role: 'member', approval: true,
    validate: async (ctx, d) => {
      const n = await row(ctx, 'needs', d.need_id);
      if (n.status === 'bought') throw bad('need_bought');
      if (n.status === 'rejected') throw bad('need_rejected');
      const e = expenseFields(ctx, { title: n.title, category: d.category || 'furniture', ...d });
      return { need_id: n.id, expense_id: clientId(d.expense_id), ...e };
    },
    apply: async (ctx, p, actor) => {
      const n = await row(ctx, 'needs', p.need_id);
      if (n.status === 'bought') throw bad('need_bought');
      const t = now();
      return {
        stmts: [
          ctx.db.prepare(
            `INSERT INTO expenses (id, group_id, title, category, amount, date, cycle, paid_by, split, note, need_id, created_by, created_at, updated_at)
             VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
          ).bind(p.expense_id, ctx.group.id, p.title, p.category, p.amount, p.date, p.cycle, p.paid_by, JSON.stringify(p.split), p.note, p.need_id, actor, t, t),
          ctx.db.prepare(`UPDATE needs SET status='bought', expense_id=?, updated_at=? WHERE id=?`).bind(p.expense_id, t, p.need_id),
        ],
        log: { title: p.title, amount: p.amount },
        result: { id: p.expense_id },
      };
    },
  },

  // --- Recurring bills (admin) ------------------------------------------------
  'bill.add': {
    role: 'admin',
    validate: (ctx, d) => billFields(ctx, { ...d, id: clientId(d.id) }),
    apply: (ctx, p) => {
      const t = now();
      const stmts = [ctx.db.prepare(
        `INSERT OR IGNORE INTO bills (id, group_id, title, category, amount, unit_amount, basis, every, start_cycle, end_cycle, paid_by, split, variable, active, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
      ).bind(p.id, ctx.group.id, p.title, p.category, p.amount, p.unit_amount, p.basis, p.every, p.start_cycle, p.end_cycle, p.paid_by, JSON.stringify(p.split), p.variable, p.active, t, t)];
      // Post straight away if it's due this cycle and this cycle is already open.
      const cur = currentCycle(ctx.group);
      if (billDueIn(p, cur) && ctx.group.posted_through && cycleIndex(ctx.group.posted_through) >= cycleIndex(cur)) {
        stmts.push(billExpenseStmt(ctx.db, ctx.group, { ...p, split: JSON.stringify(p.split) }, ctx.members, cur));
      }
      return { stmts, log: { title: p.title, amount: p.amount }, result: { id: p.id } };
    },
  },
  'bill.edit': {
    role: 'admin',
    validate: async (ctx, d) => { await row(ctx, 'bills', d.id); return billFields(ctx, d); },
    apply: (ctx, p) => {
      const t = now();
      const stmts = [ctx.db.prepare(
        `UPDATE bills SET title=?, category=?, amount=?, unit_amount=?, basis=?, every=?, start_cycle=?, end_cycle=?, paid_by=?, split=?, variable=?, active=?, updated_at=? WHERE id=? AND group_id=?`
      ).bind(p.title, p.category, p.amount, p.unit_amount, p.basis, p.every, p.start_cycle, p.end_cycle, p.paid_by, JSON.stringify(p.split), p.variable, p.active, t, p.id, ctx.group.id)];
      // Carry the change into this cycle's entry too, unless it was already hand-edited.
      const cur = currentCycle(ctx.group);
      const split = resolveSplit(p.split, ctx.members);
      // This cycle's posted entry follows the edit, at this cycle's own length.
      const curAmount = billPeriodAmount(p, cur, ctx.group.cycle_day);
      stmts.push(ctx.db.prepare(
        `UPDATE expenses SET title=?, category=?, amount=?, paid_by=?, split=?, estimated=?, updated_at=?
          WHERE bill_id=? AND cycle=? AND deleted_at IS NULL AND (estimated=1 OR updated_at=created_at)`
      ).bind(p.title, p.category, curAmount, p.paid_by, JSON.stringify(split), p.variable, t, p.id, cur));
      return { stmts, log: { title: p.title, amount: p.amount } };
    },
  },
  'bill.remove': {
    role: 'admin',
    validate: async (ctx, d) => { const b = await row(ctx, 'bills', d.id); return { id: b.id, title: b.title }; },
    apply: (ctx, p) => ({ stmts: [ctx.db.prepare('UPDATE bills SET deleted_at=?, active=0 WHERE id=?').bind(now(), p.id)], log: { title: p.title } }),
  },

  // --- Members (admin) --------------------------------------------------------
  'member.add': {
    role: 'admin',
    validate: (ctx, d) => {
      if (ctx.members.filter(m => m.status === 'active').length >= 100) throw bad('group_full');
      return { id: clientId(d.id), name: str(d.name, { max: 40, field: 'name' }), emoji: emoji(d.emoji, '🙂'), weight: d.weight === undefined ? 100 : int(d.weight, { min: 10, max: 1000, field: 'weight' }) };
    },
    apply: (ctx, p) => ({
      stmts: [ctx.db.prepare(`INSERT OR IGNORE INTO members (id, group_id, name, emoji, weight, joined_at) VALUES (?,?,?,?,?,?)`).bind(p.id, ctx.group.id, p.name, p.emoji, p.weight, now())],
      log: { name: p.name }, result: { id: p.id },
    }),
  },
  'member.edit': {
    role: 'admin',
    validate: (ctx, d) => {
      const m = ctx.members.find(x => x.id === d.id);
      if (!m) throw notFound('member_not_found');
      const out = { id: m.id, name: m.name, emoji: m.emoji, weight: m.weight, role: m.role, name_locked: m.name_locked || 0 };
      if (d.name !== undefined) {
        out.name = str(d.name, { max: 40, field: 'name' });
        // Renaming someone who has their own account pins the name here, so their
        // next profile edit does not quietly change it back.
        if (m.user_id && out.name !== m.name) out.name_locked = 1;
      }
      if (d.emoji !== undefined) out.emoji = emoji(d.emoji, m.emoji);
      if (d.weight !== undefined) out.weight = int(d.weight, { min: 10, max: 1000, field: 'weight' });
      if (d.role !== undefined && d.role !== m.role) {
        oneOf(d.role, ['admin', 'member'], 'role');
        if (m.role === 'owner') throw forbidden('owner_role_fixed');
        if (m.role === 'admin' && ctx.me.role !== 'owner') throw forbidden('only_owner_demotes');
        if (!m.user_id && d.role === 'admin') throw bad('placeholder_cannot_admin');
        out.role = d.role;
      }
      return out;
    },
    apply: (ctx, p) => ({
      stmts: [ctx.db.prepare('UPDATE members SET name=?, emoji=?, weight=?, role=?, name_locked=? WHERE id=? AND group_id=?').bind(p.name, p.emoji, p.weight, p.role, p.name_locked, p.id, ctx.group.id)],
      log: { name: p.name, role: p.role, weight: p.weight },
    }),
  },
  'member.remove': {
    role: 'admin',
    validate: (ctx, d) => {
      const m = ctx.members.find(x => x.id === d.id && x.status === 'active');
      if (!m) throw notFound('member_not_found');
      if (m.role === 'owner') throw forbidden('owner_cannot_leave');
      if (m.role === 'admin' && ctx.me.role !== 'owner') throw forbidden('only_owner_removes_admin');
      return { id: m.id, name: m.name, linked: !!m.user_id };
    },
    apply: (ctx, p) => {
      const stmts = [ctx.db.prepare(`UPDATE members SET status='left', left_at=?, role='member' WHERE id=?`).bind(now(), p.id)];
      // Groups that don't ask for approval get a fresh invite link.
      if (!ctx.group.join_approval && p.linked) stmts.push(ctx.db.prepare('UPDATE groups SET invite_code=? WHERE id=?').bind(humanCode(8), ctx.group.id));
      return { stmts, log: { name: p.name } };
    },
  },
  // Help a member who is locked out: returns the group's invite link. They pick
  // their name from the list and an admin approves.
  'member.signin_link': {
    role: 'admin',
    validate: (ctx, d) => {
      const m = ctx.members.find(x => x.id === d.id && x.status === 'active');
      if (!m) throw notFound('member_not_found');
      if (m.role === 'owner') throw forbidden('claim_owner');
      return { id: m.id, name: m.name };
    },
    apply: (ctx, p) => ({ stmts: [], log: { name: p.name, invite: true }, result: { invite_code: ctx.group.invite_code, member_id: p.id } }),
  },
  'member.restore': {
    role: 'admin',
    validate: (ctx, d) => {
      const m = ctx.members.find(x => x.id === d.id && x.status === 'left');
      if (!m) throw notFound('member_not_found');
      if (m.user_id && ctx.members.some(x => x.user_id === m.user_id && x.status === 'active')) throw bad('already_member');
      return { id: m.id, name: m.name };
    },
    apply: (ctx, p) => ({ stmts: [ctx.db.prepare(`UPDATE members SET status='active', left_at=NULL WHERE id=?`).bind(p.id)], log: { name: p.name } }),
  },
  'member.leave': {
    role: 'member', approval: false,
    validate: ctx => {
      if (ctx.me.role === 'owner') throw forbidden('owner_must_transfer');
      return { id: ctx.me.id, name: ctx.me.name };
    },
    apply: (ctx, p) => ({ stmts: [ctx.db.prepare(`UPDATE members SET status='left', left_at=?, role='member' WHERE id=?`).bind(now(), p.id)], log: { name: p.name } }),
  },

  // --- Joins (admin) ----------------------------------------------------------
  'join.approve': {
    role: 'admin',
    validate: async (ctx, d) => {
      const j = await ctx.db.prepare(`SELECT * FROM join_requests WHERE id=? AND group_id=? AND status='pending'`).bind(String(d.id), ctx.group.id).first();
      if (!j) throw notFound('join_not_found');
      if (ctx.members.some(m => m.user_id === j.user_id && m.status === 'active')) throw bad('already_member');
      if (j.claim_id) {
        // The owner's seat can't be claimed; an admin's needs the owner's approval.
        const seat = ctx.members.find(m => m.id === j.claim_id && m.status === 'active');
        if (!seat) throw bad('claim_invalid');
        if (seat.role === 'owner') throw forbidden('claim_owner');
        if (seat.role === 'admin' && ctx.me.role !== 'owner') throw forbidden('claim_admin');
      }
      return { id: j.id, user_id: j.user_id, name: j.name, emoji: j.emoji, claim_id: j.claim_id, member_id: j.claim_id || newId() };
    },
    apply: (ctx, p, actor) => {
      const t = now();
      const stmts = [ctx.db.prepare(`UPDATE join_requests SET status='approved', decided_by=?, decided_at=? WHERE id=?`).bind(actor, t, p.id)];
      if (p.claim_id) {
        // Re-link the existing name (placeholder or lost phone) to this account.
        stmts.push(ctx.db.prepare('UPDATE members SET user_id=?, name=?, emoji=? WHERE id=?').bind(p.user_id, p.name, p.emoji, p.claim_id));
      } else {
        stmts.push(ctx.db.prepare(`INSERT INTO members (id, group_id, user_id, name, emoji, role, joined_at) VALUES (?,?,?,?,?,'member',?)`).bind(p.member_id, ctx.group.id, p.user_id, p.name, p.emoji, t));
      }
      return { stmts, log: { name: p.name, claimed: !!p.claim_id } };
    },
  },
  'join.reject': {
    role: 'admin',
    validate: async (ctx, d) => {
      const j = await ctx.db.prepare(`SELECT * FROM join_requests WHERE id=? AND group_id=? AND status='pending'`).bind(String(d.id), ctx.group.id).first();
      if (!j) throw notFound('join_not_found');
      return { id: j.id, name: j.name };
    },
    apply: (ctx, p, actor) => ({
      stmts: [ctx.db.prepare(`UPDATE join_requests SET status='rejected', decided_by=?, decided_at=? WHERE id=?`).bind(actor, now(), p.id)],
      log: { name: p.name },
    }),
  },

  // --- Group settings ---------------------------------------------------------
  'group.edit': {
    role: 'admin',
    validate: async (ctx, d) => {
      const g = ctx.group;
      const out = {
        name: d.name !== undefined ? str(d.name, { max: 50, field: 'name' }) : g.name,
        emoji: d.emoji !== undefined ? emoji(d.emoji, g.emoji) : g.emoji,
        cycle_day: d.cycle_day !== undefined ? int(d.cycle_day, { min: 1, max: 28, field: 'cycle_day' }) : g.cycle_day,
        mode: d.mode !== undefined ? oneOf(d.mode, ['pool', 'split'], 'mode') : g.mode,
        approval: d.approval !== undefined ? oneOf(d.approval, ['strict', 'trust'], 'approval') : g.approval,
        join_approval: d.join_approval !== undefined ? (d.join_approval ? 1 : 0) : g.join_approval,
        treasurer_id: d.treasurer_id !== undefined ? (d.treasurer_id ? account(ctx, d.treasurer_id, 'treasurer') : null) : g.treasurer_id,
        currency: g.currency,
        period: d.period !== undefined ? oneOf(d.period, ['monthly', 'once'], 'period') : (g.period || 'monthly'),
        trip_start: d.trip_start !== undefined ? (d.trip_start ? ymd(d.trip_start, 'trip_start') : null) : (g.trip_start || null),
        trip_end: d.trip_end !== undefined ? (d.trip_end ? ymd(d.trip_end, 'trip_end') : null) : (g.trip_end || null),
      };
      if (out.trip_start && out.trip_end && out.trip_end < out.trip_start) throw bad('trip_end_invalid');
      if (out.period === 'once' && (g.period || 'monthly') !== 'once') {
        // One period can't hold a bill that posts every month.
        const b = await ctx.db.prepare(`SELECT (SELECT COUNT(*) FROM bills WHERE group_id=?1 AND deleted_at IS NULL AND active=1) AS live,
          (SELECT COUNT(DISTINCT cycle) FROM expenses WHERE group_id=?1 AND bill_id IS NOT NULL) AS posted`).bind(g.id).first();
        if (b.live || b.posted > 1) throw bad('period_has_bills');
      }
      if (d.currency !== undefined && d.currency !== g.currency) {
        oneOf(d.currency, Object.keys(CURRENCIES), 'currency');
        const used = await ctx.db.prepare('SELECT (SELECT COUNT(*) FROM expenses WHERE group_id=?1) + (SELECT COUNT(*) FROM payments WHERE group_id=?1) + (SELECT COUNT(*) FROM bills WHERE group_id=?1) AS n').bind(g.id).first();
        if (used.n) throw bad('currency_locked');
        out.currency = d.currency;
      }
      return out;
    },
    apply: async (ctx, p) => {
      const g = ctx.group;
      const stmts = [ctx.db.prepare('UPDATE groups SET name=?, emoji=?, cycle_day=?, mode=?, approval=?, join_approval=?, treasurer_id=?, currency=?, trip_start=?, trip_end=? WHERE id=?')
        .bind(p.name, p.emoji, p.cycle_day, p.mode, p.approval, p.join_approval, p.treasurer_id, p.currency, p.trip_start ?? null, p.trip_end ?? null, g.id)];
      if (p.period !== (g.period || 'monthly')) stmts.push(...await restampPeriod(ctx, p.period, p.cycle_day));
      return { stmts, log: { name: p.name } };
    },
  },
  // Move the month a monthly group starts in. Earlier: the recurring bills that
  // began with the group now begin at the new start and post the missed months.
  // Later: the bill entries before it are soft-deleted; refused if anything
  // else (an expense or a payment someone typed) sits before the new start.
  'group.start': {
    role: 'admin',
    validate: async (ctx, d) => {
      const g = ctx.group;
      if ((g.period || 'monthly') === 'once') throw bad('start_monthly_only');
      const start = checkStart(d.start_cycle, currentCycle(g));
      const { results: bills } = await ctx.db.prepare('SELECT start_cycle, deleted_at FROM bills WHERE group_id=?').bind(g.id).all();
      const from = startOf(g, bills);
      if (cycleIndex(start) > cycleIndex(from)) {
        const used = await ctx.db.prepare(
          `SELECT (SELECT COUNT(*) FROM expenses WHERE group_id=?1 AND bill_id IS NULL AND deleted_at IS NULL AND cycle < ?2)
                + (SELECT COUNT(*) FROM payments WHERE group_id=?1 AND deleted_at IS NULL AND method <> 'opening' AND cycle < ?2) AS n`
        ).bind(g.id, start).first();
        if (used.n) throw bad('start_has_entries', { n: used.n });
      }
      return { start_cycle: start, from };
    },
    apply: async (ctx, p) => {
      const g = ctx.group, db = ctx.db, t = now();
      const { start_cycle: start, from } = p;
      const stmts = [db.prepare('UPDATE groups SET start_cycle=? WHERE id=?').bind(start, g.id)];
      if (start === from) return { stmts, log: { start } };
      // Opening balances sit just before the first month; they move with it.
      const eve = shiftCycle(start, -1);
      stmts.push(db.prepare(`UPDATE payments SET cycle=?, date=?, updated_at=? WHERE group_id=? AND method='opening' AND deleted_at IS NULL`)
        .bind(eve, cycleRange(eve, g.cycle_day).end, t, g.id));
      if (cycleIndex(start) < cycleIndex(from)) {
        // Bills that started with the group move with it; lazy posting fills
        // the months in between on the next load (INSERT OR IGNORE, so a month
        // that was posted — or deliberately deleted — is left as it is).
        stmts.push(db.prepare(`UPDATE bills SET start_cycle=?, updated_at=? WHERE group_id=? AND deleted_at IS NULL AND start_cycle=?`).bind(start, t, g.id, from));
        const before = shiftCycle(start, -1);
        if (!g.posted_through || cycleIndex(g.posted_through) > cycleIndex(before)) {
          stmts.push(db.prepare('UPDATE groups SET posted_through=? WHERE id=?').bind(before, g.id));
        }
      } else {
        stmts.push(
          db.prepare(`UPDATE expenses SET deleted_at=?, updated_at=? WHERE group_id=? AND bill_id IS NOT NULL AND deleted_at IS NULL AND cycle < ?`).bind(t, t, g.id, start),
          db.prepare(`UPDATE bills SET start_cycle=?, updated_at=? WHERE group_id=? AND deleted_at IS NULL AND start_cycle < ?`).bind(start, t, g.id, start),
        );
      }
      return { stmts, log: { start, from } };
    },
  },
  // An opening balance: what someone already owed (or was owed) when the group
  // moved into Qtatie. Stored as a payment dated the day before the first
  // month, so every screen shows it as the balance carried into that month.
  //   owes:   member owes `other`        → payment other → member
  //   credit: `other` owes the member    → payment member → other
  'opening.add': {
    role: 'admin',
    validate: async (ctx, d) => {
      const g = ctx.group;
      if ((g.period || 'monthly') === 'once') throw bad('opening_monthly_only');
      const member = account(ctx, d.member_id, 'member');
      if (member === POOL) throw bad('member_invalid');
      const other = account(ctx, d.other ?? POOL, 'other');
      if (other === member) throw bad('other_invalid');
      const direction = oneOf(d.direction, ['owes', 'credit'], 'direction');
      const amount = Number(d.amount);
      if (!isAmount(amount)) throw bad('amount_invalid');
      const { results: bills } = await ctx.db.prepare('SELECT start_cycle, deleted_at FROM bills WHERE group_id=?').bind(g.id).all();
      const cycle = shiftCycle(startOf(g, bills), -1);
      return {
        id: clientId(d.id), amount, cycle, date: cycleRange(cycle, g.cycle_day).end,
        from_id: direction === 'owes' ? other : member, to_id: direction === 'owes' ? member : other,
        note: d.note ? str(d.note, { max: 120, field: 'note', optional: true }) : null,
      };
    },
    apply: (ctx, p, actor) => {
      const t = now();
      return {
        stmts: [ctx.db.prepare(
          `INSERT OR IGNORE INTO payments (id, group_id, from_id, to_id, amount, date, cycle, method, note, created_by, created_at, updated_at)
           VALUES (?,?,?,?,?,?,?,'opening',?,?,?,?)`
        ).bind(p.id, ctx.group.id, p.from_id, p.to_id, p.amount, p.date, p.cycle, p.note, actor, t, t)],
        log: { title: memberName(ctx, p.to_id === POOL ? p.from_id : p.to_id), amount: p.amount },
      };
    },
  },
  // Away for a month: the member drops out of that cycle's recurring bills,
  // which are re-split across whoever is left. Expenses people typed keep the
  // split they were given.
  'member.away': {
    role: 'admin',
    validate: async (ctx, d) => {
      const m = ctx.members.find(x => x.id === d.member_id && x.status === 'active');
      if (!m) throw notFound('member_not_found');
      const cycle = cycleKey(d.cycle, 'cycle');
      if (cycleIndex(cycle) > cycleIndex(currentCycle(ctx.group)) + 1) throw bad('cycle_invalid');
      const { results } = await ctx.db.prepare('SELECT member_id, cycle FROM member_away WHERE group_id=?').bind(ctx.group.id).all();
      const others = results.filter(a => !(a.member_id === m.id && a.cycle === cycle));
      const away = d.away ? [...others, { member_id: m.id, cycle }] : others;
      if (!presentIn(ctx.members.filter(x => x.status === 'active'), away, cycle).length) throw bad('split_empty');
      return { member_id: m.id, cycle, away: d.away ? 1 : 0, list: away };
    },
    apply: async (ctx, p) => {
      const db = ctx.db, g = ctx.group, t = now();
      const stmts = [p.away
        ? db.prepare('INSERT OR IGNORE INTO member_away (group_id, member_id, cycle, created_at) VALUES (?,?,?,?)').bind(g.id, p.member_id, p.cycle, t)
        : db.prepare('DELETE FROM member_away WHERE group_id=? AND member_id=? AND cycle=?').bind(g.id, p.member_id, p.cycle)];
      const [e, b] = await db.batch([
        db.prepare('SELECT id, bill_id FROM expenses WHERE group_id=? AND cycle=? AND bill_id IS NOT NULL AND deleted_at IS NULL').bind(g.id, p.cycle),
        db.prepare('SELECT id, split FROM bills WHERE group_id=?').bind(g.id),
      ]);
      const bills = new Map(b.results.map(x => [x.id, x]));
      const here = presentIn(ctx.members, p.list, p.cycle);
      for (const x of e.results) {
        let split; try { split = JSON.parse(bills.get(x.bill_id)?.split); } catch { split = null; }
        const resolved = resolveSplit(split || { mode: 'all' }, here);
        if (!Object.keys(resolved.w || resolved.a || {}).length) continue;
        stmts.push(db.prepare('UPDATE expenses SET split=?, updated_at=? WHERE id=?').bind(JSON.stringify(resolved), t, x.id));
      }
      return { stmts, log: { title: memberName(ctx, p.member_id), cycle: p.cycle, away: p.away } };
    },
  },
  // Undo a delete from the last 7 days. Restored rows come back exactly as
  // they were; a bill entry from before the group's start stays retired.
  'entry.restore': {
    role: 'admin',
    validate: async (ctx, d) => {
      const table = { expense: 'expenses', payment: 'payments', bill: 'bills', need: 'needs' }[d.kind];
      if (!table) throw bad('kind_invalid');
      if (typeof d.id !== 'string' || !ID_RE.test(d.id)) throw bad('id_invalid');
      const r = await ctx.db.prepare(`SELECT * FROM ${table} WHERE id=? AND group_id=? AND deleted_at IS NOT NULL`).bind(d.id, ctx.group.id).first();
      if (!r) throw notFound('entry_not_found');
      if (r.deleted_at < now() - 7 * 86400000) throw bad('restore_too_old');
      if (table === 'expenses' && r.bill_id && (ctx.group.period || 'monthly') !== 'once') {
        const { results: bills } = await ctx.db.prepare('SELECT start_cycle, deleted_at FROM bills WHERE group_id=?').bind(ctx.group.id).all();
        if (cycleIndex(r.cycle) < cycleIndex(startOf(ctx.group, bills))) throw bad('restore_before_start');
      }
      return { table, id: r.id, title: r.title || r.note || '', amount: r.amount ?? r.est_amount ?? 0 };
    },
    apply: (ctx, p) => ({
      stmts: [ctx.db.prepare(`UPDATE ${p.table} SET deleted_at=NULL${p.table === 'bills' ? ', active=1' : ''} WHERE id=? AND group_id=?`).bind(p.id, ctx.group.id)],
      log: { title: p.title, amount: p.amount },
    }),
  },
  // Someone joined after the month's expenses were posted, so they have no
  // share. This re-splits the cycle across whoever is a member now.
  'cycle.resplit': {
    role: 'admin',
    validate: (ctx, d) => ({ cycle: cycleKey(d.cycle, 'cycle') }),
    apply: async (ctx, p) => {
      const { results } = await ctx.db.prepare(
        `SELECT id, split FROM expenses WHERE group_id=? AND cycle=? AND deleted_at IS NULL`
      ).bind(ctx.group.id, p.cycle).all();
      const split = resolveSplit({ mode: 'all' }, ctx.members);
      const t = now();
      const stmts = [];
      for (const row of results) {
        const cur = parse(row.split);
        if (cur && cur.mode === 'exact') continue;          // hand-set amounts stay
        stmts.push(ctx.db.prepare('UPDATE expenses SET split=?, updated_at=? WHERE id=?').bind(JSON.stringify(split), t, row.id));
      }
      if (!stmts.length) throw bad('nothing_to_resplit');
      return { stmts, log: { cycle: p.cycle, count: stmts.length } };
    },
  },
  'group.categories': {
    role: 'admin',
    validate: async (ctx, d) => {
      const list = normaliseCategories(d.categories);
      // A category still in use can't be dropped — the ledger would lose its label.
      const keys = new Set((list || categoriesOf({})).map(c => c.k));
      const used = await ctx.db.prepare('SELECT DISTINCT category FROM expenses WHERE group_id=? AND deleted_at IS NULL UNION SELECT DISTINCT category FROM bills WHERE group_id=? AND deleted_at IS NULL').bind(ctx.group.id, ctx.group.id).all();
      const orphan = used.results.map(r => r.category).filter(k => k && !keys.has(k));
      if (orphan.length) throw bad('category_in_use', { categories: orphan });
      return { list };
    },
    apply: (ctx, p) => ({
      stmts: [ctx.db.prepare('UPDATE groups SET categories=? WHERE id=?').bind(p.list ? JSON.stringify(p.list) : null, ctx.group.id)],
      log: { count: (p.list || []).length },
    }),
  },
  'group.invite': {
    role: 'admin',
    validate: () => ({ code: humanCode(8) }),
    apply: (ctx, p) => ({ stmts: [ctx.db.prepare('UPDATE groups SET invite_code=? WHERE id=?').bind(p.code, ctx.group.id)], log: {}, result: { invite_code: p.code } }),
  },
  'group.share': {
    role: 'admin',
    validate: (ctx, d) => ({ token: d.enabled ? token(18) : null }),
    apply: (ctx, p) => ({ stmts: [ctx.db.prepare('UPDATE groups SET share_token=? WHERE id=?').bind(p.token, ctx.group.id)], log: { enabled: !!p.token }, result: { share_token: p.token } }),
  },
  'group.transfer': {
    role: 'owner',
    validate: (ctx, d) => {
      const m = ctx.members.find(x => x.id === d.member_id && x.status === 'active' && x.user_id);
      if (!m || m.id === ctx.me.id) throw bad('member_invalid');
      return { member_id: m.id, name: m.name };
    },
    apply: (ctx, p) => ({
      stmts: [
        ctx.db.prepare(`UPDATE members SET role='owner' WHERE id=?`).bind(p.member_id),
        ctx.db.prepare(`UPDATE members SET role='admin' WHERE id=?`).bind(ctx.me.id),
      ],
      log: { name: p.name },
    }),
  },
  'group.delete': {
    role: 'owner',
    validate: (ctx, d) => {
      if (d.confirm !== ctx.group.name) throw bad('confirm_name');
      return {};
    },
    apply: ctx => ({ stmts: [ctx.db.prepare('UPDATE groups SET deleted_at=? WHERE id=?').bind(now(), ctx.group.id)], log: {} }),
  },

  // --- Receipt photos ----------------------------------------------------------
  // The browser shrinks the photo to a ~150 KB JPEG before sending it. A receipt
  // can be attached to a saved expense, or to one still waiting for approval.
  'receipt.add': {
    role: 'member', approval: false,
    validate: async (ctx, d) => {
      const expenseId = typeof d.expense_id === 'string' && ID_RE.test(d.expense_id) ? d.expense_id : null;
      if (!expenseId) throw bad('id_invalid');
      const exists = await ctx.db.prepare('SELECT id FROM expenses WHERE id=? AND group_id=? AND deleted_at IS NULL').bind(expenseId, ctx.group.id).first()
        || await ctx.db.prepare(`SELECT id FROM requests WHERE group_id=? AND target_id=? AND status='pending' AND created_by=?`).bind(ctx.group.id, expenseId, ctx.me.id).first();
      if (!exists) throw notFound('expenses_not_found');
      const mime = oneOf(d.mime, ['image/jpeg', 'image/webp', 'image/png'], 'mime');
      if (typeof d.data !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(d.data)) throw bad('image_invalid');
      const bytes = Uint8Array.from(atob(d.data), c => c.charCodeAt(0));
      if (bytes.length < 100 || bytes.length > RECEIPT_MAX) throw bad('image_too_large');
      if (!looksLike(bytes, mime)) throw bad('image_invalid');
      const n = await ctx.db.prepare('SELECT COUNT(*) AS n FROM receipts WHERE expense_id=? AND group_id=? AND deleted_at IS NULL').bind(expenseId, ctx.group.id).first();
      if (n.n >= 4) throw bad('too_many_receipts');
      const used = await ctx.db.prepare('SELECT COALESCE(SUM(size), 0) AS b FROM receipts WHERE group_id=?').bind(ctx.group.id).all();
      if (used.results[0].b + bytes.length > GROUP_PHOTO_BYTES || (used.meta?.size_after || 0) > DB_PHOTO_STOP) throw bad('receipts_full');
      return { id: clientId(d.id), expense_id: expenseId, mime, bytes };
    },
    apply: (ctx, p, actor) => ({
      stmts: [ctx.db.prepare('INSERT OR IGNORE INTO receipts (id, group_id, expense_id, mime, size, data, created_by, created_at) VALUES (?,?,?,?,?,?,?,?)')
        .bind(p.id, ctx.group.id, p.expense_id, p.mime, p.bytes.length, p.bytes, actor, now())],
      log: {},
      result: { id: p.id },
    }),
    quiet: true,
  },
  'receipt.remove': {
    role: 'member', approval: false,
    validate: async (ctx, d) => {
      const r = await row(ctx, 'receipts', d.id);
      if (!ctx.isAdmin && r.created_by !== ctx.me.id) throw forbidden();
      return { id: r.id };
    },
    apply: (ctx, p) => ({ stmts: [ctx.db.prepare('UPDATE receipts SET deleted_at=? WHERE id=?').bind(now(), p.id)] }),
    quiet: true,
  },

  // --- Reminders ---------------------------------------------------------------
  // "Remind" on a member card: a push to their phones, at most once a day each.
  'member.nudge': {
    role: 'member', approval: false, quiet: true,
    validate: (ctx, d) => {
      const m = ctx.members.find(x => x.id === d.id && x.status === 'active');
      if (!m || m.id === ctx.me.id) throw bad('member_invalid');
      if (!m.user_id) return { id: m.id, user_id: null };
      const amount = Number.isSafeInteger(d.amount) && d.amount > 0 ? Math.min(d.amount, 1e12) : 0;
      return { id: m.id, user_id: m.user_id, amount };
    },
    apply: async (ctx, p) => {
      const g = ctx.group;
      const sent = p.user_id ? await notifyUsers(ctx.env, [p.user_id], g.id, `nudge:${todayIn(g.tz)}:${ctx.me.id}`, lang => ({
        title: `${g.emoji} ${g.name}`,
        body: p.amount ? pushText(lang, 'nudge_amount', { x: ctx.me.name, a: fmtMoney(p.amount, g.currency, lang) }) : pushText(lang, 'nudge', { x: ctx.me.name }),
        url: `/g/${g.id}`,
      })) : 0;
      return { stmts: [], result: { sent } };
    },
  },

  // --- Completing a group --------------------------------------------------------
  // A trip or a one-off project ends. Closing makes the group read-only for
  // everyone (the dispatcher refuses other ops), stops recurring bills, and
  // clears anything still waiting for approval. Members keep full read access.
  'group.close': {
    role: 'admin',
    validate: ctx => {
      if (ctx.group.closed_at) throw bad('group_closed');
      return {};
    },
    apply: (ctx, p, actor) => {
      const t = now();
      return {
        stmts: [
          ctx.db.prepare('UPDATE groups SET closed_at=?, closed_by=? WHERE id=?').bind(t, actor, ctx.group.id),
          ctx.db.prepare(`UPDATE requests SET status='cancelled', decided_by=?, decided_at=?, reason='group_closed' WHERE group_id=? AND status='pending'`).bind(actor, t, ctx.group.id),
          ctx.db.prepare(`UPDATE join_requests SET status='rejected', decided_by=?, decided_at=? WHERE group_id=? AND status='pending'`).bind(actor, t, ctx.group.id),
        ],
        log: { name: ctx.group.name },
      };
    },
  },
  'group.reopen': {
    role: 'admin',
    validate: ctx => {
      if (!ctx.group.closed_at) throw bad('group_open');
      return {};
    },
    apply: ctx => {
      // Bills resume from this cycle on; the months it sat closed are not back-posted.
      const prev = shiftCycle(currentCycle(ctx.group), -1);
      const behind = !ctx.group.posted_through || cycleIndex(ctx.group.posted_through) < cycleIndex(prev);
      return {
        stmts: [ctx.db.prepare('UPDATE groups SET closed_at=NULL, closed_by=NULL, posted_through=? WHERE id=?')
          .bind(behind ? prev : ctx.group.posted_through, ctx.group.id)],
        log: { name: ctx.group.name },
      };
    },
  },

  // --- The approval inbox -----------------------------------------------------
  'request.approve': {
    role: 'admin',
    validate: async (ctx, d) => ({ id: (await pendingRequest(ctx, d.id)).id }),
    apply: async (ctx, p, actor) => {
      const r = await pendingRequest(ctx, p.id);
      const def = OPS[r.op];
      const requester = ctx.members.find(m => m.id === r.created_by);
      // Validate as the requester (ownership checks), then apply.
      const rctx = { ...ctx, me: requester || ctx.me, isAdmin: false };
      const payload = await def.validate(rctx, parse(r.payload) || {});
      const out = await def.apply(ctx, payload, r.created_by);
      out.stmts.push(ctx.db.prepare(`UPDATE requests SET status='approved', decided_by=?, decided_at=? WHERE id=? AND status='pending'`).bind(actor, now(), r.id));
      return { ...out, log: { op: r.op, by: requester?.name, ...(out.log || {}) }, notify: requester?.user_id };
    },
  },
  'request.reject': {
    role: 'admin',
    validate: async (ctx, d) => ({ id: (await pendingRequest(ctx, d.id)).id, reason: str(d.reason, { max: 200, field: 'reason', optional: true }) }),
    apply: async (ctx, p, actor) => {
      const r = await pendingRequest(ctx, p.id);
      return {
        stmts: [ctx.db.prepare(`UPDATE requests SET status='rejected', decided_by=?, decided_at=?, reason=? WHERE id=?`).bind(actor, now(), p.reason, p.id)],
        log: { op: r.op, by: memberName(ctx, r.created_by), reason: p.reason },
        notify: ctx.members.find(m => m.id === r.created_by)?.user_id,
      };
    },
  },
  'request.cancel': {
    role: 'member', approval: false,
    validate: async (ctx, d) => {
      const r = await pendingRequest(ctx, d.id);
      if (r.created_by !== ctx.me.id) throw forbidden();
      return { id: r.id };
    },
    apply: (ctx, p) => ({ stmts: [ctx.db.prepare(`UPDATE requests SET status='cancelled', decided_at=? WHERE id=?`).bind(now(), p.id)] }),
  },
};

function billFields(ctx, d) {
  const unit = amountOf(d.amount);
  const basis = d.basis ? oneOf(d.basis, ['period', 'month', 'day'], 'basis') : 'period';
  const raw = d.split && typeof d.split === 'object' ? d.split : { mode: 'all' };
  let split;
  if (raw.mode === 'all') split = { mode: 'all' };
  else if (raw.mode === 'members') {
    const ids = (Array.isArray(raw.ids) ? raw.ids : []).filter(id => ctx.members.some(m => m.id === id));
    if (!ids.length) throw bad('split_empty');
    split = { mode: 'members', ids };
  } else split = splitFor(ctx, unit, raw);
  const start = d.start_cycle ? cycleKey(d.start_cycle, 'start_cycle') : currentCycle(ctx.group);
  const end = d.end_cycle ? cycleKey(d.end_cycle, 'end_cycle') : null;
  if (end && cycleIndex(end) < cycleIndex(start)) throw bad('end_cycle_invalid');
  const every = d.every === undefined ? 1 : int(d.every, { min: 1, max: 12, field: 'every' });
  const amount = billPeriodAmount({ unit_amount: unit, basis, every, amount: unit }, start, ctx.group.cycle_day);
  if (!isAmount(amount)) throw bad('amount_invalid');
  return {
    id: d.id,
    title: str(d.title, { max: 60, field: 'title' }),
    category: catKeys(ctx.group).has(d.category) ? d.category : 'other',
    amount,
    unit_amount: unit,
    basis,
    every,
    start_cycle: start,
    end_cycle: end,
    paid_by: account(ctx, d.paid_by ?? POOL, 'paid_by'),
    split,
    variable: d.variable ? 1 : 0,
    active: d.active === undefined || d.active ? 1 : 0,
  };
}

/**
 * Switching a group between monthly cycles and one period re-stamps every
 * expense and payment, so balances follow the new rule. Nothing is deleted.
 */
async function restampPeriod(ctx, period, cycleDay) {
  const g = ctx.group;
  const db = ctx.db;
  if (period === 'once') {
    const fixed = g.fixed_cycle || cycleOf(todayIn(g.tz), cycleDay);
    return [
      db.prepare(`UPDATE groups SET period='once', fixed_cycle=? WHERE id=?`).bind(fixed, g.id),
      db.prepare('UPDATE expenses SET cycle=? WHERE group_id=?').bind(fixed, g.id),
      db.prepare('UPDATE payments SET cycle=? WHERE group_id=?').bind(fixed, g.id),
    ];
  }
  const cur = cycleOf(todayIn(g.tz), cycleDay);
  const prev = shiftCycle(cur, -1);
  const behind = !g.posted_through || cycleIndex(g.posted_through) < cycleIndex(prev);
  const stmts = [db.prepare(`UPDATE groups SET period='monthly', fixed_cycle=NULL, posted_through=? WHERE id=?`).bind(behind ? prev : g.posted_through, g.id)];
  for (const table of ['expenses', 'payments']) {
    const { results } = await db.prepare(`SELECT id, date FROM ${table} WHERE group_id=?`).bind(g.id).all();
    const byCycle = new Map();
    for (const r of results) { const c = cycleOf(r.date, cycleDay); if (!byCycle.has(c)) byCycle.set(c, []); byCycle.get(c).push(r.id); }
    for (const [c, ids] of byCycle) {
      for (let i = 0; i < ids.length; i += 90) {
        const chunk = ids.slice(i, i + 90);
        stmts.push(db.prepare(`UPDATE ${table} SET cycle=? WHERE group_id=? AND id IN (${chunk.map(() => '?').join(',')})`).bind(c, g.id, ...chunk));
      }
    }
  }
  return stmts;
}

async function pendingRequest(ctx, id) {
  const r = await ctx.db.prepare(`SELECT * FROM requests WHERE id=? AND group_id=? AND status='pending'`).bind(String(id), ctx.group.id).first();
  if (!r) throw notFound('request_not_found');
  return r;
}

// ---------------------------------------------------------------------------
// Dispatcher
// ---------------------------------------------------------------------------

const RANK = { member: 0, admin: 1, owner: 2 };
// A completed group is read-only. Only these still work: reopening it, the
// owner's housekeeping, leaving it, and the public read-only link.
const WHEN_CLOSED = new Set(['group.reopen', 'group.delete', 'group.transfer', 'group.share', 'member.leave', 'member.nudge']);

const admins = ctx => ctx.members.filter(m => m.status === 'active' && m.user_id && (m.role === 'owner' || m.role === 'admin') && m.id !== ctx.me.id).map(m => m.user_id);

/** Fire-and-forget: notifications must never slow down or fail the change itself. */
function later(exec, p) {
  const safe = p.catch(e => console.error('notify', e && e.message));
  if (exec && exec.waitUntil) exec.waitUntil(safe);
}

export async function runOp(env, request, gid, body, exec) {
  const ctx = await loadCtx(env, request, gid);
  const def = typeof body.op === 'string' && Object.hasOwn(OPS, body.op) ? OPS[body.op] : null;
  if (!def) throw bad('op_unknown');
  const data = body.data && typeof body.data === 'object' ? body.data : {};
  if (RANK[ctx.me.role] < RANK[def.role]) throw forbidden('admin_only');
  if (ctx.group.closed_at && !WHEN_CLOSED.has(body.op)) throw bad('group_closed');

  const payload = await def.validate(ctx, data);

  // Does this need an admin's OK?
  let needsApproval = false;
  if (def.approval && !ctx.isAdmin) {
    if (ctx.group.approval === 'strict') needsApproval = true;
    else if (def.owned) {
      // Trust mode: members change their own records directly, others' via approval.
      const r = await ctx.db.prepare(`SELECT created_by FROM ${def.owned} WHERE id=?`).bind(payload.id).first();
      needsApproval = !r || r.created_by !== ctx.me.id;
    }
  }

  const t = now();
  if (needsApproval) {
    const open = await ctx.db.prepare(`SELECT COUNT(*) AS n FROM requests WHERE group_id=? AND created_by=? AND status='pending'`).bind(gid, ctx.me.id).first();
    if (open.n >= 50) throw bad('too_many_pending');
    const id = newId();
    await ctx.db.batch([
      ctx.db.prepare(`INSERT INTO requests (id, group_id, op, target_id, payload, created_by, created_at) VALUES (?,?,?,?,?,?,?)`)
        .bind(id, gid, body.op, payload.id || payload.need_id || null, JSON.stringify(payload), ctx.me.id, t),
      ctx.db.prepare('UPDATE groups SET rev = rev + 1 WHERE id = ?').bind(gid),
    ]);
    const g = ctx.group;
    later(exec, notifyUsers(env, admins(ctx), gid, `req:${id}`, lang => ({ title: `${g.emoji} ${g.name}`, body: pushText(lang, 'req_new', { x: ctx.me.name }), url: `/g/${gid}/more#approvals` })));
    return json({ pending: true, request_id: id }, 202);
  }

  const out = await def.apply(ctx, payload, ctx.me.id);
  const stmts = [...out.stmts];
  if (!def.quiet) {
    stmts.push(ctx.db.prepare('INSERT INTO activity (group_id, member_id, kind, data, created_at) VALUES (?,?,?,?,?)')
      .bind(gid, ctx.me.id, body.op, JSON.stringify(out.log || {}), t));
  }
  stmts.push(ctx.db.prepare('UPDATE groups SET rev = rev + 1 WHERE id = ?').bind(gid));
  await ctx.db.batch(stmts);
  // Tell a member when an admin decides on their request.
  if ((body.op === 'request.approve' || body.op === 'request.reject') && out.notify) {
    const g = ctx.group;
    const key = body.op === 'request.approve' ? 'approved' : 'rejected';
    later(exec, notifyUsers(env, [out.notify], gid, `${key}:${payload.id}`, lang => ({ title: `${g.emoji} ${g.name}`, body: pushText(lang, key), url: `/g/${gid}/ledger` })));
  }
  return json({ ok: true, ...(out.result || {}) });
}
