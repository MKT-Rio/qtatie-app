// Every change to a group goes through one endpoint: POST /api/groups/:id/op
// { op, data }. Each op declares who may run it and whether a plain member's
// submission must wait for an admin. Waiting changes live in `requests`; when
// an admin approves, the stored payload is re-validated against the current
// state and applied exactly as if the admin had made it.

import { json, bad, forbidden, notFound, newId, humanCode, token, now, str, emoji, oneOf, int, ymd, cycleKey, url, sha256, ID_RE } from './util.js';
import { loadCtx, billExpenseStmt, currentCycle, catKeys } from './groups.js';
import { POOL, CURRENCIES, cycleOf, resolveSplit, validateSplit, isAmount, billDueIn, cycleIndex, billPeriodAmount, isWithdrawal, withdrawable } from '../../public/js/shared/money.js';
import { normaliseCategories, categoriesOf } from '../../public/js/shared/categories.js';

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
  return split;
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

function expenseFields(ctx, d) {
  const amount = amountOf(d.amount);
  const date = ymd(d.date);
  return {
    title: str(d.title, { max: 80, field: 'title' }),
    category: catKeys(ctx.group).has(d.category) ? d.category : 'other',
    amount,
    date,
    cycle: cycleOf(date, ctx.group.cycle_day),
    paid_by: account(ctx, d.paid_by ?? POOL, 'paid_by'),
    split: splitFor(ctx, amount, d.split),
    note: str(d.note, { max: 300, field: 'note', optional: true }),
  };
}

function paymentFields(ctx, d) {
  const date = ymd(d.date);
  const p = {
    from_id: account(ctx, d.from_id, 'from'),
    to_id: account(ctx, d.to_id ?? POOL, 'to'),
    amount: amountOf(d.amount),
    date,
    cycle: cycleOf(date, ctx.group.cycle_day),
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
          `INSERT OR IGNORE INTO expenses (id, group_id, title, category, amount, date, cycle, paid_by, split, note, created_by, created_at, updated_at)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`
        ).bind(p.id, ctx.group.id, p.title, p.category, p.amount, p.date, p.cycle, p.paid_by, JSON.stringify(p.split), p.note, actor, t, t)],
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
          `UPDATE expenses SET title=?, category=?, amount=?, date=?, cycle=?, paid_by=?, split=?, note=?, estimated=0, updated_at=? WHERE id=? AND group_id=?`
        ).bind(p.title, p.category, p.amount, p.date, p.cycle, p.paid_by, JSON.stringify(p.split), p.note, now(), p.id, ctx.group.id)],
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
    validate: (ctx, d) => ({ id: clientId(d.id), ...paymentFields(ctx, d) }),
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
      await row(ctx, 'payments', d.id);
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
      return { id: m.id, name: m.name };
    },
    apply: (ctx, p) => ({
      stmts: [ctx.db.prepare(`UPDATE members SET status='left', left_at=?, role='member' WHERE id=?`).bind(now(), p.id)],
      log: { name: p.name },
    }),
  },
  // Hand a member a way into their own account: a single-use link, good for an
  // hour. Never exposes anyone's permanent code — not even to an admin.
  'member.signin_link': {
    role: 'admin',
    validate: (ctx, d) => {
      const m = ctx.members.find(x => x.id === d.id && x.status === 'active');
      if (!m) throw notFound('member_not_found');
      return { id: m.id, name: m.name, user_id: m.user_id || null };
    },
    apply: async (ctx, p) => {
      // Nobody has claimed this seat yet — the invite link is the way in.
      if (!p.user_id) return { stmts: [], log: { name: p.name, invite: true }, result: { invite_code: ctx.group.invite_code, member_id: p.id } };
      const code = humanCode(8);
      const t = now();
      return {
        stmts: [
          ctx.db.prepare('DELETE FROM link_codes WHERE user_id = ? OR expires_at < ?').bind(p.user_id, t),
          ctx.db.prepare('INSERT INTO link_codes (code_hash, user_id, expires_at) VALUES (?,?,?)').bind(await sha256(code), p.user_id, t + 3600000),
        ],
        log: { name: p.name },            // the code itself is never written to the log
        result: { code, expires_at: t + 3600000 },
      };
    },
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
      if (j.claim_id && !ctx.members.some(m => m.id === j.claim_id && m.status === 'active')) throw bad('claim_invalid');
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
      };
      if (d.currency !== undefined && d.currency !== g.currency) {
        oneOf(d.currency, Object.keys(CURRENCIES), 'currency');
        const used = await ctx.db.prepare('SELECT (SELECT COUNT(*) FROM expenses WHERE group_id=?1) + (SELECT COUNT(*) FROM payments WHERE group_id=?1) + (SELECT COUNT(*) FROM bills WHERE group_id=?1) AS n').bind(g.id).first();
        if (used.n) throw bad('currency_locked');
        out.currency = d.currency;
      }
      return out;
    },
    apply: (ctx, p) => ({
      stmts: [ctx.db.prepare('UPDATE groups SET name=?, emoji=?, cycle_day=?, mode=?, approval=?, join_approval=?, treasurer_id=?, currency=? WHERE id=?')
        .bind(p.name, p.emoji, p.cycle_day, p.mode, p.approval, p.join_approval, p.treasurer_id, p.currency, ctx.group.id)],
      log: { name: p.name },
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
      return { ...out, log: { op: r.op, by: requester?.name, ...(out.log || {}) } };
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

async function pendingRequest(ctx, id) {
  const r = await ctx.db.prepare(`SELECT * FROM requests WHERE id=? AND group_id=? AND status='pending'`).bind(String(id), ctx.group.id).first();
  if (!r) throw notFound('request_not_found');
  return r;
}

// ---------------------------------------------------------------------------
// Dispatcher
// ---------------------------------------------------------------------------

const RANK = { member: 0, admin: 1, owner: 2 };

export async function runOp(env, request, gid, body) {
  const ctx = await loadCtx(env, request, gid);
  const def = OPS[body.op];
  if (!def) throw bad('op_unknown');
  const data = body.data && typeof body.data === 'object' ? body.data : {};
  if (RANK[ctx.me.role] < RANK[def.role]) throw forbidden('admin_only');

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
  return json({ ok: true, ...(out.result || {}) });
}
