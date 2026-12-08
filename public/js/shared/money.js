// Qtatie money engine — pure functions shared by the Worker and the browser.
//
// Rules that keep the books honest:
//   1. Every amount is an integer in the currency's minor unit (halalas for SAR,
//      fils for KWD). Floats never touch a stored amount.
//   2. Splits use the largest-remainder method, so shares always sum to the
//      exact total and the leftover halala lands on a deterministic member.
//   3. The pool (صندوق) is an account like any member. Every transaction moves
//      value between accounts, so all balances always sum to zero.

export const POOL = 'pool';

export const CURRENCIES = {
  SAR: { minor: 2, ar: 'ر.س', en: 'SAR' },
  AED: { minor: 2, ar: 'د.إ', en: 'AED' },
  KWD: { minor: 3, ar: 'د.ك', en: 'KWD' },
  BHD: { minor: 3, ar: 'د.ب', en: 'BHD' },
  OMR: { minor: 3, ar: 'ر.ع', en: 'OMR' },
  QAR: { minor: 2, ar: 'ر.ق', en: 'QAR' },
  EGP: { minor: 2, ar: 'ج.م', en: 'EGP' },
  JOD: { minor: 3, ar: 'د.أ', en: 'JOD' },
  USD: { minor: 2, ar: '$', en: 'USD' },
  EUR: { minor: 2, ar: '€', en: 'EUR' },
  // Travel currencies — mostly used as the "paid in" currency of a trip expense.
  GBP: { minor: 2, ar: '£', en: 'GBP' },
  TRY: { minor: 2, ar: '₺', en: 'TRY' },
  CHF: { minor: 2, ar: 'CHF', en: 'CHF' },
  MAD: { minor: 2, ar: 'د.م', en: 'MAD' },
  GEL: { minor: 2, ar: '₾', en: 'GEL' },
  AZN: { minor: 2, ar: '₼', en: 'AZN' },
  MYR: { minor: 2, ar: 'RM', en: 'MYR' },
  THB: { minor: 2, ar: '฿', en: 'THB' },
  INR: { minor: 2, ar: '₹', en: 'INR' },
  CNY: { minor: 2, ar: '¥', en: 'CNY' },
  IDR: { minor: 0, ar: 'Rp', en: 'IDR' },
  JPY: { minor: 0, ar: '¥', en: 'JPY' },
  KRW: { minor: 0, ar: '₩', en: 'KRW' },
};

// ---------------------------------------------------------------------------
// Foreign-currency expenses. A rate is typed once ("1 EUR = 4.05 SAR") and kept
// as a decimal string; conversion is exact integer maths (BigInt), rounded half
// up to the group currency's minor unit.
// ---------------------------------------------------------------------------

const RATE_RE = /^\d{1,9}(\.\d{1,8})?$/;

/** "4,05" | "٤٫٠٥" | 4.05 → "4.05"; null when it isn't a usable rate. */
export function normaliseRate(v) {
  let s = typeof v === 'number' ? String(v) : typeof v === 'string' ? v : '';
  s = s.replace(/[٠-٩]/g, d => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, d => String(d.charCodeAt(0) - 0x06F0))
    .replace(/[٫,]/g, '.').replace(/\s/g, '').trim();
  if (!RATE_RE.test(s)) return null;
  s = s.replace(/^0+(?=\d)/, '').replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
  return Number(s) > 0 ? s : null;
}

/** orig minor units of `from` × rate → minor units of `to`. NaN on bad input. */
export function convertMinor(origMinor, from, rate, to) {
  const r = normaliseRate(rate);
  if (!r || !Number.isSafeInteger(origMinor) || origMinor < 0 || !CURRENCIES[from] || !CURRENCIES[to]) return NaN;
  const [i, f = ''] = r.split('.');
  const scale = 10n ** BigInt(f.length);
  const rateN = BigInt(i + f);                     // rate × scale
  const shift = CURRENCIES[to].minor - CURRENCIES[from].minor;
  let num = BigInt(origMinor) * rateN, den = scale;
  if (shift > 0) num *= 10n ** BigInt(shift); else if (shift < 0) den *= 10n ** BigInt(-shift);
  const out = (num * 2n + den) / (den * 2n);       // round half up
  return out > BigInt(Number.MAX_SAFE_INTEGER) ? NaN : Number(out);
}

/**
 * Which cycle an entry dated `date` belongs to. A monthly group follows its
 * cycle day; a one-off group (trip, project) has a single fixed cycle.
 */
export function cycleFor(group, date) {
  return group.period === 'once' && group.fixed_cycle ? group.fixed_cycle : cycleOf(date, group.cycle_day);
}

export const MAX_AMOUNT = 1e12; // minor units — far above any real shared bill

export function minorUnits(cur) {
  return (CURRENCIES[cur] || CURRENCIES.SAR).minor;
}

/** "1,250.5" | 1250.5 → 125050 (for SAR). Returns NaN when unparseable. */
export function toMinor(value, cur = 'SAR') {
  if (typeof value === 'number') value = String(value);
  if (typeof value !== 'string') return NaN;
  // Accept Arabic-Indic and Persian digits and the Arabic decimal separator.
  const s = value
    .replace(/[٠-٩]/g, d => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, d => String(d.charCodeAt(0) - 0x06F0))
    .replace(/[٫]/g, '.')
    .replace(/[,٬\s]/g, '')
    .trim();
  if (!/^\d+(\.\d+)?$/.test(s)) return NaN;
  const m = minorUnits(cur);
  const [int, frac = ''] = s.split('.');
  const fracPadded = (frac + '000').slice(0, m);
  const roundUp = frac.length > m && Number(frac[m]) >= 5;
  return Number(int) * 10 ** m + Number(fracPadded || 0) + (roundUp ? 1 : 0);
}

export function fromMinor(amount, cur = 'SAR') {
  return amount / 10 ** minorUnits(cur);
}

/** Integer check used by the server validators. */
export function isAmount(n, { allowZero = false } = {}) {
  return Number.isSafeInteger(n) && (allowZero ? n >= 0 : n > 0) && n <= MAX_AMOUNT;
}

// ---------------------------------------------------------------------------
// Splitting
// ---------------------------------------------------------------------------

/**
 * Split `total` across `weights` ({id: positive integer}) with the
 * largest-remainder method. Ties go to the id that sorts first, so the result
 * is identical on every device.
 */
export function allocate(total, weights) {
  const ids = Object.keys(weights).filter(id => weights[id] > 0).sort();
  const out = {};
  if (!ids.length) return out;
  const W = ids.reduce((s, id) => s + weights[id], 0);
  let given = 0;
  const rems = ids.map(id => {
    const exact = (total * weights[id]) / W;
    const base = Math.floor(exact);
    out[id] = base;
    given += base;
    return { id, rem: exact - base };
  });
  rems.sort((a, b) => b.rem - a.rem || (a.id < b.id ? -1 : 1));
  for (let i = 0; i < total - given; i++) out[rems[i % rems.length].id] += 1;
  return out;
}

/**
 * A stored split is always "resolved": either weights or exact amounts.
 *   { mode: 'shares', w: { m1: 100, m2: 150 } }   (100 = one share)
 *   { mode: 'exact',  a: { m1: 5000, m2: 3000 } } (must sum to the amount)
 */
export function sharesOf(amount, split) {
  if (!split) return {};
  if (split.mode === 'exact') return { ...split.a };
  return allocate(amount, split.w || {});
}

/**
 * Turn a bill/expense split request into a stored split.
 *   { mode: 'all' }                   → every active member, by their weight
 *   { mode: 'members', ids: [...] }   → equal among those members
 *   { mode: 'shares', w } / 'exact'   → passed through (validated elsewhere)
 */
export function resolveSplit(split, members) {
  const active = members.filter(m => m.status === 'active');
  if (!split || split.mode === 'all') {
    const w = {};
    active.forEach(m => { w[m.id] = m.weight || 100; });
    return { mode: 'shares', w };
  }
  if (split.mode === 'members') {
    const ok = new Set(members.map(m => m.id));
    const w = {};
    (split.ids || []).forEach(id => { if (ok.has(id)) w[id] = 100; });
    return { mode: 'shares', w };
  }
  return split;
}

/** Returns an error code, or null when the split is valid for `amount`. */
export function validateSplit(amount, split, memberIds) {
  if (!split || typeof split !== 'object') return 'split_required';
  const ids = new Set(memberIds);
  if (split.mode === 'shares') {
    const w = split.w || {};
    const keys = Object.keys(w);
    if (!keys.length) return 'split_empty';
    for (const k of keys) {
      if (!ids.has(k)) return 'split_unknown_member';
      if (!Number.isSafeInteger(w[k]) || w[k] <= 0 || w[k] > 100000) return 'split_bad_weight';
    }
    return null;
  }
  if (split.mode === 'exact') {
    const a = split.a || {};
    const keys = Object.keys(a);
    if (!keys.length) return 'split_empty';
    let sum = 0;
    for (const k of keys) {
      if (!ids.has(k)) return 'split_unknown_member';
      if (!isAmount(a[k], { allowZero: true })) return 'split_bad_amount';
      sum += a[k];
    }
    return sum === amount ? null : 'split_sum_mismatch';
  }
  return 'split_bad_mode';
}

// ---------------------------------------------------------------------------
// Cycles — a cycle is a month that may start on any day (e.g. salary day 27).
// Keys look like "2026-09"; the key is the month the cycle starts in.
// ---------------------------------------------------------------------------

const pad = n => String(n).padStart(2, '0');

export function cycleOf(ymd, cycleDay = 1) {
  const [y, m, d] = ymd.split('-').map(Number);
  if (d >= cycleDay) return `${y}-${pad(m)}`;
  return m === 1 ? `${y - 1}-12` : `${y}-${pad(m - 1)}`;
}

export function shiftCycle(cycle, delta) {
  const [y, m] = cycle.split('-').map(Number);
  const idx = y * 12 + (m - 1) + delta;
  return `${Math.floor(idx / 12)}-${pad((idx % 12) + 1)}`;
}

export function cycleIndex(cycle) {
  const [y, m] = cycle.split('-').map(Number);
  return y * 12 + (m - 1);
}

function daysInMonth(y, m) { return new Date(Date.UTC(y, m, 0)).getUTCDate(); }

/** First and last calendar day (YYYY-MM-DD) of a cycle. */
export function cycleRange(cycle, cycleDay = 1) {
  const [y, m] = cycle.split('-').map(Number);
  const startDay = Math.min(cycleDay, daysInMonth(y, m));
  const start = `${y}-${pad(m)}-${pad(startDay)}`;
  const next = shiftCycle(cycle, 1);
  const [ny, nm] = next.split('-').map(Number);
  const nextStart = Date.UTC(ny, nm - 1, Math.min(cycleDay, daysInMonth(ny, nm)));
  const end = new Date(nextStart - 86400000);
  return { start, end: `${end.getUTCFullYear()}-${pad(end.getUTCMonth() + 1)}-${pad(end.getUTCDate())}` };
}

/** Today's date in a timezone, as YYYY-MM-DD. */
export function todayIn(tz = 'Asia/Riyadh', now = new Date()) {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  } catch {
    return now.toISOString().slice(0, 10);
  }
}

// ---------------------------------------------------------------------------
// Recurring bills
// ---------------------------------------------------------------------------

export function billDueIn(bill, cycle) {
  if (!bill.active) return false;
  const k = cycleIndex(cycle), s = cycleIndex(bill.start_cycle);
  if (k < s) return false;
  if (bill.end_cycle && k > cycleIndex(bill.end_cycle)) return false;
  return (k - s) % Math.max(1, bill.every || 1) === 0;
}

/** Cycles in (from, to] a bill should be posted for. `from` may be null. */
export function cyclesToPost(from, to, maxBack = 24) {
  const out = [];
  let c = from ? shiftCycle(from, 1) : shiftCycle(to, -(maxBack - 1));
  if (cycleIndex(to) - cycleIndex(c) >= maxBack) c = shiftCycle(to, -(maxBack - 1));
  while (cycleIndex(c) <= cycleIndex(to)) { out.push(c); c = shiftCycle(c, 1); }
  return out;
}

/** Calendar days covered by `every` months starting at `cycle`. */
export function daysInPeriod(cycle, every = 1, cycleDay = 1) {
  const a = cycleRange(cycle, cycleDay).start;
  const b = cycleRange(shiftCycle(cycle, every), cycleDay).start;
  return Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000);
}

/**
 * What one posting of a bill costs. People think in different units — 4,000 a
 * month, 250 a day for the cleaner, or 48,000 for the whole year — so a bill
 * keeps what was typed (`unit_amount` + `basis`) and converts per period.
 */
export function billPeriodAmount(bill, cycle, cycleDay = 1) {
  const every = Math.max(1, bill.every || 1);
  const unit = bill.unit_amount ?? bill.amount;
  if (bill.basis === 'month') return unit * every;
  if (bill.basis === 'day') return unit * daysInPeriod(cycle, every, cycleDay);
  return bill.amount ?? unit;
}

/** Monthly-equivalent cost, for "≈ X per person per month" previews. */
export function monthlyEquivalent(bill) {
  const every = Math.max(1, bill.every || 1);
  const unit = bill.unit_amount ?? bill.amount ?? 0;
  if (bill.basis === 'month') return unit;
  if (bill.basis === 'day') return Math.round(unit * 30.44);
  return Math.round((bill.amount ?? unit) / every);
}

// ---------------------------------------------------------------------------
// Balances
// ---------------------------------------------------------------------------
//
// Net per account = value put in − value taken out.
//   expense: payer +amount, each participant −share
//   payment: sender +amount, receiver −amount
// Member net > 0 → overpaid (credit).  Member net < 0 → owes.
// Pool net ≤ 0 → the pool holds −net in cash.

function add(map, id, v) { map[id] = (map[id] || 0) + v; }

export function applyExpense(net, e) {
  add(net, e.paid_by || POOL, e.amount);
  const sh = sharesOf(e.amount, e.split);
  for (const id in sh) add(net, id, -sh[id]);
}

export function applyPayment(net, p) {
  add(net, p.from_id || POOL, p.amount);
  add(net, p.to_id || POOL, -p.amount);
}

/**
 * Cash the pool actually holds: money paid in, less what it spent and paid
 * out. Opening balances are debts and credits, not cash, so they stay out.
 */
export function poolCash({ expenses = [], payments = [] }, { upTo = null } = {}) {
  const v = balances({ expenses, payments: payments.filter(p => p.method !== 'opening') }, { upTo })[POOL] || 0;
  return v ? -v : 0;
}

export function balances({ expenses = [], payments = [] }, { upTo = null } = {}) {
  const net = {};
  const lim = upTo ? cycleIndex(upTo) : Infinity;
  for (const e of expenses) if (!e.deleted_at && cycleIndex(e.cycle) <= lim) applyExpense(net, e);
  for (const p of payments) if (!p.deleted_at && cycleIndex(p.cycle) <= lim) applyPayment(net, p);
  return net;
}

// ---------------------------------------------------------------------------
// Withdrawals — a member takes cash back out of the pool. Stored as an ordinary
// payment (pool → member), so every balance above already accounts for it.
// ---------------------------------------------------------------------------

export function isWithdrawal(p) {
  return (p.from_id || POOL) === POOL && (p.to_id || POOL) !== POOL;
}

/**
 * How much a member may withdraw right now: what they have paid beyond their
 * shares (their credit), and never more cash than the pool actually holds.
 * `exclude` leaves one payment out, so editing a withdrawal can re-check it.
 */
export function withdrawable({ expenses = [], payments = [] }, memberId, { exclude = null } = {}) {
  const data = { expenses, payments: exclude ? payments.filter(p => p.id !== exclude) : payments };
  return withdrawableFrom(balances(data), memberId, poolCash(data));
}

/** Same limit, from balances already worked out (the browser has them per render). */
export function withdrawableFrom(net, memberId, cash = -(net[POOL] || 0)) {
  return Math.max(0, Math.min(net[memberId] || 0, cash));
}

/**
 * Everything the "this month" screen needs for one cycle.
 * Per member:
 *   opening  — balance carried in from earlier cycles (+ credit / − arrears)
 *   charges  — their share of this cycle's expenses
 *   paid     — what they put in this cycle (payments sent + bills they paid)
 *   received — refunds/settlements they received this cycle
 *   closing  — opening − charges + paid − received  (== overall net at cycle end)
 *   due      — what they still need to pay (never negative)
 *   credit   — what they overpaid (never negative)
 */
export function cycleSummary({ members = [], expenses = [], payments = [] }, cycle) {
  const opening = balances({ expenses, payments }, { upTo: shiftCycle(cycle, -1) });
  const k = cycleIndex(cycle);
  const charges = {}, paid = {}, received = {};
  let total = 0, poolSpent = 0, poolIn = 0, poolOut = 0;
  const cycleExpenses = [], cyclePayments = [];

  for (const e of expenses) {
    if (e.deleted_at || cycleIndex(e.cycle) !== k) continue;
    cycleExpenses.push(e);
    total += e.amount;
    const payer = e.paid_by || POOL;
    if (payer === POOL) poolSpent += e.amount; else add(paid, payer, e.amount);
    const sh = sharesOf(e.amount, e.split);
    for (const id in sh) add(charges, id, sh[id]);
  }
  for (const p of payments) {
    if (p.deleted_at || cycleIndex(p.cycle) !== k) continue;
    cyclePayments.push(p);
    const from = p.from_id || POOL, to = p.to_id || POOL;
    if (to === POOL) poolIn += p.amount;
    if (from === POOL && to !== POOL) poolOut += p.amount;
    if (from !== POOL) add(paid, from, p.amount);
    if (to !== POOL) add(received, to, p.amount);
  }

  const rows = members.map(m => {
    const o = opening[m.id] || 0;
    const c = charges[m.id] || 0;
    const pd = paid[m.id] || 0;
    const r = received[m.id] || 0;
    const closing = o - c + pd - r;
    // What this member had to put in this cycle to end at zero.
    const toPay = Math.max(0, c - o + r);
    let status = 'settled';
    if (closing < 0) status = pd > 0 ? 'partial' : 'owes';
    else if (closing > 0) status = 'credit';
    // Nothing charged and nothing paid is not 'settled' — this member simply
    // isn't part of this month (joined later, or left out of every split).
    else if (!c && !pd && !o && !r) status = 'none';
    return { id: m.id, opening: o, charges: c, paid: pd, received: r, closing, toPay, due: Math.max(0, -closing), credit: Math.max(0, closing), status };
  });

  const all = balances({ expenses, payments }, { upTo: cycle });
  return {
    cycle,
    total,
    poolSpent,
    poolIn,
    poolOut,
    poolCash: poolCash({ expenses, payments }, { upTo: cycle }),
    poolCashOpen: poolCash({ expenses, payments }, { upTo: shiftCycle(cycle, -1) }),
    outstanding: rows.reduce((s, r) => s + r.due, 0),
    target: rows.reduce((s, r) => s + r.toPay, 0),
    collected: rows.reduce((s, r) => s + Math.min(r.paid, r.toPay), 0),
    rows,
    byId: Object.fromEntries(rows.map(r => [r.id, r])),
    expenses: cycleExpenses,
    payments: cyclePayments,
  };
}

/**
 * The whole life of a group in one view — used for a completed group's final
 * statement. Same row shape as cycleSummary (charges/paid/received/closing,
 * due/credit/status) but over every cycle, so `closing` equals the member's
 * all-time balance from balances().
 */
export function lifetimeSummary({ members = [], expenses = [], payments = [] }) {
  const charges = {}, paid = {}, received = {};
  let total = 0, first = null, last = null;
  const seen = d => { if (!d) return; if (!first || d < first) first = d; if (!last || d > last) last = d; };
  const live = [];
  for (const e of expenses) {
    if (e.deleted_at) continue;
    live.push(e);
    total += e.amount;
    seen(e.date);
    const payer = e.paid_by || POOL;
    if (payer !== POOL) add(paid, payer, e.amount);
    const sh = sharesOf(e.amount, e.split);
    for (const id in sh) add(charges, id, sh[id]);
  }
  const opening = {};
  for (const p of payments) {
    if (p.deleted_at) continue;
    const from = p.from_id || POOL, to = p.to_id || POOL;
    if (p.method === 'opening') { add(opening, from, p.amount); add(opening, to, -p.amount); continue; }
    seen(p.date);
    if (from !== POOL) add(paid, from, p.amount);
    if (to !== POOL) add(received, to, p.amount);
  }
  const net = balances({ expenses, payments });
  const rows = members.map(m => {
    const c = charges[m.id] || 0, pd = paid[m.id] || 0, r = received[m.id] || 0;
    const closing = net[m.id] || 0;
    let status = 'settled';
    if (closing < 0) status = pd > 0 ? 'partial' : 'owes';
    else if (closing > 0) status = 'credit';
    else if (!c && !pd && !r && !opening[m.id]) status = 'none';
    return { id: m.id, opening: opening[m.id] || 0, charges: c, paid: pd, received: r, closing, due: Math.max(0, -closing), credit: Math.max(0, closing), status };
  });
  return {
    total, first, last,
    poolCash: poolCash({ expenses, payments }),
    outstanding: rows.reduce((s, r) => s + r.due, 0),
    rows,
    byId: Object.fromEntries(rows.map(r => [r.id, r])),
    byCategory: byCategory(live),
    net,
  };
}

/** Spend per category for a list of expenses → [{category, amount}] desc. */
export function byCategory(expenses) {
  const m = {};
  for (const e of expenses) if (!e.deleted_at) add(m, e.category || 'other', e.amount);
  return Object.entries(m).map(([category, amount]) => ({ category, amount })).sort((a, b) => b.amount - a.amount);
}

// ---------------------------------------------------------------------------
// Settle up — fewest transfers (greedy: biggest debtor pays biggest creditor).
// Optimal for almost every real group and never more than n−1 transfers.
// ---------------------------------------------------------------------------

export function settleUp(net) {
  const debt = [], cred = [];
  for (const id in net) {
    if (net[id] < 0) debt.push({ id, v: -net[id] });
    else if (net[id] > 0) cred.push({ id, v: net[id] });
  }
  const byV = (a, b) => b.v - a.v || (a.id < b.id ? -1 : 1);
  debt.sort(byV); cred.sort(byV);
  const out = [];
  let i = 0, j = 0;
  while (i < debt.length && j < cred.length) {
    const x = Math.min(debt[i].v, cred[j].v);
    if (x > 0) out.push({ from: debt[i].id, to: cred[j].id, amount: x });
    debt[i].v -= x; cred[j].v -= x;
    if (!debt[i].v) i++;
    if (!cred[j].v) j++;
  }
  return out;
}

/**
 * In pool mode nobody pays each other: members who owe pay the pool, and the
 * pool keeps credits as prepaid balance. Only if the pool is short of cash to
 * refund someone who is leaving would it pay out — handled by the admin.
 */
export function poolPlan(summary) {
  return summary.rows.filter(r => r.due > 0).map(r => ({ from: r.id, to: POOL, amount: r.due }));
}

// ---------------------------------------------------------------------------
// Fun stuff
// ---------------------------------------------------------------------------

/** Consecutive cycles (ending with the last finished one) a member closed at ≥ 0. */
export function streak(data, memberId, currentCycle, max = 24) {
  return streaks(data, currentCycle, max)(memberId);
}

/**
 * Every member's streak from one pass over the ledger: returns id → count.
 * (Calling streak() per member re-summed the whole ledger once per past month.)
 */
export function streaks({ expenses = [], payments = [] }, currentCycle, max = 24) {
  const cur = cycleIndex(currentCycle), lo = cur - max;
  const base = {}, delta = new Map(), active = new Map();
  const bucket = k => {
    if (k < lo) return base;
    if (!delta.has(k)) delta.set(k, {});
    return delta.get(k);
  };
  for (const e of expenses) {
    if (e.deleted_at) continue;
    const k = cycleIndex(e.cycle);
    if (k >= cur) continue;
    const b = bucket(k);
    add(b, e.paid_by || POOL, e.amount);
    const sh = sharesOf(e.amount, e.split);
    for (const id in sh) {
      add(b, id, -sh[id]);
      if (sh[id] && k >= lo) {
        if (!active.has(k)) active.set(k, new Set());
        active.get(k).add(id);
      }
    }
  }
  for (const p of payments) {
    if (p.deleted_at) continue;
    const k = cycleIndex(p.cycle);
    if (k < cur) applyPayment(bucket(k), p);
  }
  // Running balance at the end of each of the last `max` cycles.
  const netAt = new Map();
  let run = base;
  for (let k = lo; k < cur; k++) {
    const d = delta.get(k);
    if (d) { run = { ...run }; for (const id in d) run[id] = (run[id] || 0) + d[id]; }
    netAt.set(k, run);
  }
  const memo = {};
  return id => {
    if (id in memo) return memo[id];
    let n = 0;
    for (let k = cur - 1; k >= lo; k--) {
      if (!active.get(k)?.has(id)) break;
      if ((netAt.get(k)[id] || 0) >= 0) n++; else break;
    }
    return (memo[id] = n);
  };
}

/** Cat mood from how well the group is doing this cycle. */
export function mood(summary) {
  const owed = summary.rows.reduce((s, r) => s + r.charges, 0);
  if (!owed && !summary.total) return 'sleepy';
  if (summary.outstanding === 0) return 'happy';
  const ratio = summary.outstanding / Math.max(owed, 1);
  if (summary.poolCash < 0 || ratio > 0.6) return 'hungry';
  return 'ok';
}

/** Rough per-person cost of a wished-for item, split by weights. */
export function perPerson(amount, members) {
  const w = {};
  members.filter(m => m.status === 'active').forEach(m => { w[m.id] = m.weight || 100; });
  return allocate(amount, w);
}
