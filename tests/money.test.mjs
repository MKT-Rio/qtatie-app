import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  toMinor, allocate, sharesOf, resolveSplit, validateSplit, cycleOf, shiftCycle, cycleRange,
  billDueIn, cyclesToPost, balances, cycleSummary, settleUp, poolPlan, streak, mood, POOL,
} from '../public/js/shared/money.js';

const M = (id, weight = 100, status = 'active') => ({ id, weight, status });
const sum = o => Object.values(o).reduce((a, b) => a + b, 0);

test('toMinor parses Western, Arabic-Indic digits and rounds half up', () => {
  assert.equal(toMinor('1,250.5'), 125050);
  assert.equal(toMinor('١٢٥٠٫٥'), 125050);
  assert.equal(toMinor('10.005'), 1001);
  assert.equal(toMinor('7', 'KWD'), 7000);
  assert.equal(toMinor('0.1234', 'KWD'), 123);
  assert.ok(Number.isNaN(toMinor('abc')));
  assert.ok(Number.isNaN(toMinor('-5')));
});

test('allocate always sums to the total and is deterministic', () => {
  const a = allocate(10000, { c: 100, a: 100, b: 100 });
  assert.equal(sum(a), 10000);
  assert.deepEqual(a, { a: 3334, b: 3333, c: 3333 });
  assert.deepEqual(allocate(10000, { b: 100, c: 100, a: 100 }), a);
  const w = allocate(1000, { x: 150, y: 100 });
  assert.deepEqual(w, { x: 600, y: 400 });
  for (let t = 1; t < 500; t += 7) assert.equal(sum(allocate(t, { a: 133, b: 71, c: 100, d: 250 })), t);
});

test('resolveSplit: all → active members by weight; members → equal subset', () => {
  const ms = [M('a'), M('b', 150), M('c', 100, 'left')];
  assert.deepEqual(resolveSplit({ mode: 'all' }, ms), { mode: 'shares', w: { a: 100, b: 150 } });
  assert.deepEqual(resolveSplit({ mode: 'members', ids: ['a', 'c', 'zz'] }, ms), { mode: 'shares', w: { a: 100, c: 100 } });
});

test('validateSplit catches bad input', () => {
  assert.equal(validateSplit(100, { mode: 'exact', a: { a: 60, b: 40 } }, ['a', 'b']), null);
  assert.equal(validateSplit(100, { mode: 'exact', a: { a: 60, b: 30 } }, ['a', 'b']), 'split_sum_mismatch');
  assert.equal(validateSplit(100, { mode: 'shares', w: { q: 100 } }, ['a']), 'split_unknown_member');
  assert.equal(validateSplit(100, { mode: 'shares', w: { a: 1.5 } }, ['a']), 'split_bad_weight');
  assert.equal(validateSplit(100, { mode: 'shares', w: {} }, ['a']), 'split_empty');
});

test('cycles honour a custom start day (salary day 27)', () => {
  assert.equal(cycleOf('2026-09-27', 27), '2026-09');
  assert.equal(cycleOf('2026-09-26', 27), '2026-08');
  assert.equal(cycleOf('2026-01-05', 27), '2025-12');
  assert.equal(cycleOf('2026-01-05', 1), '2026-01');
  assert.equal(shiftCycle('2026-12', 1), '2027-01');
  assert.equal(shiftCycle('2026-01', -1), '2025-12');
  assert.deepEqual(cycleRange('2026-09', 27), { start: '2026-09-27', end: '2026-10-26' });
  assert.deepEqual(cycleRange('2026-02', 1), { start: '2026-02-01', end: '2026-02-28' });
  assert.deepEqual(cycleRange('2026-01', 31), { start: '2026-01-31', end: '2026-02-27' });
});

test('bills post on their schedule only', () => {
  const b = { active: 1, start_cycle: '2026-01', every: 3, end_cycle: '2026-12' };
  assert.equal(billDueIn(b, '2026-01'), true);
  assert.equal(billDueIn(b, '2026-02'), false);
  assert.equal(billDueIn(b, '2026-04'), true);
  assert.equal(billDueIn(b, '2027-01'), false);
  assert.equal(billDueIn({ ...b, active: 0 }, '2026-01'), false);
  assert.deepEqual(cyclesToPost('2026-07', '2026-09'), ['2026-08', '2026-09']);
  assert.deepEqual(cyclesToPost('2026-09', '2026-09'), []);
  assert.equal(cyclesToPost(null, '2026-09', 3).length, 3);
});

// A realistic istiraha month: 4 friends, rent + electricity from the pool,
// one friend buys tea personally, payments come in unevenly.
function istiraha() {
  const members = [M('a'), M('b'), M('c'), M('d')];
  const all = resolveSplit({ mode: 'all' }, members);
  const expenses = [
    { id: 'e1', cycle: '2026-09', amount: 400000, paid_by: POOL, split: all },   // rent 4,000
    { id: 'e2', cycle: '2026-09', amount: 60000, paid_by: POOL, split: all },    // electricity 600
    { id: 'e3', cycle: '2026-09', amount: 20000, paid_by: 'b', split: all },     // tea & sugar 200, b paid
  ];
  const payments = [
    { id: 'p1', cycle: '2026-09', from_id: 'a', to_id: POOL, amount: 120000 },   // a pays 1,200 (overpays 50)
    { id: 'p2', cycle: '2026-09', from_id: 'b', to_id: POOL, amount: 100000 },   // b pays 1,000
    { id: 'p3', cycle: '2026-09', from_id: 'c', to_id: POOL, amount: 115000 },   // c pays exactly 1,150
  ];
  return { members, expenses, payments };
}

test('balances always sum to zero', () => {
  const net = balances(istiraha());
  assert.equal(sum(net), 0);
});

test('cycle summary: dues, overpaid credit, pool cash', () => {
  const s = cycleSummary(istiraha(), '2026-09');
  // Each share: (4000 + 600 + 200) / 4 = 1,200
  assert.equal(s.total, 480000);
  assert.equal(s.byId.a.charges, 120000);
  assert.equal(s.byId.a.status, 'settled');
  assert.equal(s.byId.b.paid, 120000);           // 1,000 cash + 200 tea
  assert.equal(s.byId.b.status, 'settled');
  assert.equal(s.byId.c.due, 5000);              // paid 1,150 of 1,200
  assert.equal(s.byId.c.status, 'partial');
  assert.equal(s.byId.d.due, 120000);
  assert.equal(s.byId.d.status, 'owes');
  assert.equal(s.outstanding, 125000);
  // Pool received 3,350, paid 4,600 → short 1,250 (exactly what c and d still owe)
  assert.equal(s.poolCash, -125000);
  assert.equal(s.target, 480000);
  assert.equal(s.collected, 355000);
});

test('overpayment carries into next cycle as credit', () => {
  const d = istiraha();
  d.payments.push({ id: 'p4', cycle: '2026-09', from_id: 'd', to_id: POOL, amount: 130000 }); // d overpays 100
  d.payments.push({ id: 'p5', cycle: '2026-09', from_id: 'c', to_id: POOL, amount: 5000 });
  const all = resolveSplit({ mode: 'all' }, d.members);
  d.expenses.push({ id: 'e4', cycle: '2026-10', amount: 400000, paid_by: POOL, split: all });
  const oct = cycleSummary(d, '2026-10');
  assert.equal(oct.byId.d.opening, 10000);
  assert.equal(oct.byId.d.due, 90000);           // 1,000 share − 100 credit
  assert.equal(oct.byId.a.due, 100000);
  const sep = cycleSummary(d, '2026-09');
  assert.equal(sep.byId.d.status, 'credit');
  assert.equal(sep.byId.d.credit, 10000);
  assert.equal(sep.poolCash, 10000);
});

test('settleUp needs at most n−1 transfers and clears everything', () => {
  const net = { a: -3000, b: -1000, c: 2500, d: 1500 };
  const t = settleUp(net);
  assert.ok(t.length <= 3);
  const after = { ...net };
  t.forEach(x => { after[x.from] += x.amount; after[x.to] -= x.amount; });
  assert.ok(Object.values(after).every(v => v === 0));
});

test('poolPlan asks only debtors to pay the pool', () => {
  const plan = poolPlan(cycleSummary(istiraha(), '2026-09'));
  assert.deepEqual(plan.map(p => [p.from, p.amount]), [['c', 5000], ['d', 120000]]);
});

test('split mode: a paid for everyone, others owe a', () => {
  const members = [M('a'), M('b'), M('c')];
  const split = resolveSplit({ mode: 'all' }, members);
  const data = { members, expenses: [{ cycle: '2026-09', amount: 30000, paid_by: 'a', split }], payments: [] };
  const net = balances(data);
  assert.deepEqual(settleUp(net), [{ from: 'b', to: 'a', amount: 10000 }, { from: 'c', to: 'a', amount: 10000 }]);
});

test('deleted records are ignored', () => {
  const d = istiraha();
  d.expenses[0].deleted_at = 1;
  assert.equal(cycleSummary(d, '2026-09').total, 80000);
});

test('streak counts finished cycles closed at zero or better', () => {
  const members = [M('a'), M('b')];
  const split = resolveSplit({ mode: 'all' }, members);
  const expenses = ['2026-06', '2026-07', '2026-08'].map((c, i) => ({ id: 'x' + i, cycle: c, amount: 2000, paid_by: POOL, split }));
  const payments = ['2026-06', '2026-07', '2026-08'].map((c, i) => ({ id: 'y' + i, cycle: c, from_id: 'a', to_id: POOL, amount: 1000 }));
  const data = { members, expenses, payments };
  assert.equal(streak(data, 'a', '2026-09'), 3);
  assert.equal(streak(data, 'b', '2026-09'), 0);
});

test('mood reflects collection progress', () => {
  assert.equal(mood(cycleSummary({ members: [M('a')], expenses: [], payments: [] }, '2026-09')), 'sleepy');
  assert.equal(mood(cycleSummary(istiraha(), '2026-09')), 'hungry');
});

test('exact split shares are used as-is', () => {
  assert.deepEqual(sharesOf(100, { mode: 'exact', a: { a: 70, b: 30 } }), { a: 70, b: 30 });
});

// --- Flexible bill periods ---------------------------------------------------

test('daysInPeriod counts real calendar days', async () => {
  const { daysInPeriod } = await import('../public/js/shared/money.js');
  assert.equal(daysInPeriod('2026-01', 1, 1), 31);
  assert.equal(daysInPeriod('2026-02', 1, 1), 28);
  assert.equal(daysInPeriod('2026-01', 3, 1), 31 + 28 + 31);
  assert.equal(daysInPeriod('2026-01', 12, 1), 365);
  assert.equal(daysInPeriod('2026-09', 1, 27), 30); // 27 Sep → 27 Oct
});

test('billPeriodAmount converts per-day and per-month into a period total', async () => {
  const { billPeriodAmount, monthlyEquivalent } = await import('../public/js/shared/money.js');
  // 4,000 a month, billed quarterly → 12,000 a posting
  const quarterly = { basis: 'month', unit_amount: 400000, every: 3, amount: 1200000 };
  assert.equal(billPeriodAmount(quarterly, '2026-01', 1), 1200000);
  assert.equal(monthlyEquivalent(quarterly), 400000);
  // 250 a day for the cleaner, billed monthly → follows the month's length
  const daily = { basis: 'day', unit_amount: 25000, every: 1 };
  assert.equal(billPeriodAmount(daily, '2026-01', 1), 25000 * 31);
  assert.equal(billPeriodAmount(daily, '2026-02', 1), 25000 * 28);
  // 48,000 for the whole year stays 48,000
  const yearly = { basis: 'period', amount: 4800000, every: 12 };
  assert.equal(billPeriodAmount(yearly, '2026-01', 1), 4800000);
  assert.equal(monthlyEquivalent(yearly), 400000);
});

test('categories: custom ones validate, built-ins survive, other is never lost', async () => {
  const { normaliseCategories, catMeta, categoriesOf, DEFAULT_CATEGORIES } = await import('../public/js/shared/categories.js');
  assert.equal(categoriesOf({}).length, DEFAULT_CATEGORIES.length);
  const list = normaliseCategories([
    { k: 'rent', emoji: '🏠', color: '#6366F1' },
    { k: 'c_abc123', label: 'شاليه', emoji: '🏖️', color: '#22C55E' },
    { k: 'bogus key', label: 'x' },
    { k: 'rent' },
  ]);
  assert.deepEqual(list.map(c => c.k), ['rent', 'c_abc123', 'other']);
  assert.equal(catMeta({ categories: list }, 'c_abc123').label, 'شاليه');
  assert.equal(catMeta({ categories: list }, 'gone').emoji, '📦');
  assert.equal(normaliseCategories([]), null);
});

test('withdrawals: capped by credit and by pool cash, and show in the month', async () => {
  const { withdrawable, isWithdrawal } = await import('../public/js/shared/money.js');
  const members = [M('a'), M('b')];
  const expenses = [{ amount: 10000, cycle: '2026-09', paid_by: POOL, split: { mode: 'shares', w: { a: 100, b: 100 } } }];
  const payments = [
    { id: 'p1', from_id: 'a', to_id: POOL, amount: 8000, cycle: '2026-09' },   // a overpays by 3,000
    { id: 'p2', from_id: 'b', to_id: POOL, amount: 5000, cycle: '2026-09' },
  ];
  // Pool took in 13,000 and spent 10,000 → 3,000 cash; a's credit is 3,000.
  assert.equal(withdrawable({ expenses, payments }, 'a'), 3000);
  assert.equal(withdrawable({ expenses, payments }, 'b'), 0, 'no credit, nothing to take');

  const w = { id: 'w1', from_id: POOL, to_id: 'a', amount: 2000, cycle: '2026-09' };
  assert.ok(isWithdrawal(w));
  assert.ok(!isWithdrawal(payments[0]));
  const after = { expenses, payments: [...payments, w] };
  assert.equal(withdrawable(after, 'a'), 1000);
  assert.equal(withdrawable(after, 'a', { exclude: 'w1' }), 3000, 'editing re-checks without itself');

  const s = cycleSummary({ members, ...after }, '2026-09');
  assert.equal(s.poolOut, 2000);
  assert.equal(s.poolCash, 1000);
  assert.equal(s.byId.a.received, 2000);
  assert.equal(s.byId.a.credit, 1000);

  // a also paid b's 4,000 out of pocket: a's credit is 7,000 but the pool only holds 3,000.
  const outOfPocket = { expenses: [...expenses, { amount: 4000, cycle: '2026-09', paid_by: 'a', split: { mode: 'shares', w: { b: 100 } } }], payments };
  assert.equal(balances(outOfPocket).a, 7000);
  assert.equal(withdrawable(outOfPocket, 'a'), 3000, 'never more than the pool holds');
});

test('streaks (one pass) matches the per-member reference on random ledgers', async () => {
  const { streaks, shiftCycle: sc, sharesOf: so, balances: bal } = await import('../public/js/shared/money.js');
  // The original per-member algorithm, kept here as the reference.
  const ref = (data, id, cur, max = 24) => {
    let n = 0;
    for (let i = 1; i <= max; i++) {
      const c = sc(cur, -i);
      if (!data.expenses.some(e => !e.deleted_at && e.cycle === c && so(e.amount, e.split)[id])) break;
      if ((bal(data, { upTo: c })[id] || 0) >= 0) n++; else break;
    }
    return n;
  };
  let seed = 7;
  const rnd = n => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  const ids = ['a', 'b', 'c', 'd'];
  for (let round = 0; round < 40; round++) {
    const expenses = [], payments = [];
    for (let i = 0; i < 60; i++) {
      const cycle = sc('2026-09', -rnd(30));
      const w = {}; ids.forEach(id => { if (rnd(4)) w[id] = 100; });
      if (Object.keys(w).length) expenses.push({ amount: 1000 + rnd(9000), cycle, paid_by: rnd(3) ? POOL : ids[rnd(4)], split: { mode: 'shares', w }, deleted_at: rnd(20) ? null : 1 });
      payments.push({ from_id: ids[rnd(4)], to_id: rnd(5) ? POOL : ids[rnd(4)], amount: 500 + rnd(8000), cycle: sc('2026-09', -rnd(30)), deleted_at: null });
    }
    const data = { expenses, payments };
    const fast = streaks(data, '2026-09');
    for (const id of ids) assert.equal(fast(id), ref(data, id, '2026-09'), `round ${round}, member ${id}`);
  }
});

test('lifetimeSummary: a finished trip adds up across months and matches balances()', async () => {
  const { lifetimeSummary } = await import('../public/js/shared/money.js');
  const members = [M('a'), M('b'), M('c')];
  const all3 = resolveSplit({ mode: 'all' }, members);
  const expenses = [
    { amount: 90000, paid_by: 'a', split: all3, cycle: '2026-09', date: '2026-09-28', category: 'other' }, // hotel
    { amount: 30000, paid_by: 'b', split: all3, cycle: '2026-10', date: '2026-10-02', category: 'food' },  // dinner
    { amount: 99999, paid_by: 'c', split: all3, cycle: '2026-10', date: '2026-10-03', deleted_at: 1 },      // voided
  ];
  const payments = [{ from_id: 'c', to_id: 'a', amount: 40000, cycle: '2026-10', date: '2026-10-05' }];
  const L = lifetimeSummary({ members, expenses, payments });
  assert.equal(L.total, 120000);
  assert.equal(L.first, '2026-09-28');
  assert.equal(L.last, '2026-10-05');
  const net = balances({ expenses, payments });
  for (const m of members) assert.equal(L.byId[m.id].closing, net[m.id] || 0);
  assert.equal(sum(Object.fromEntries(L.rows.map(r => [r.id, r.charges]))), 120000);
  // a paid 90k, owed 40k share, received 40k → +10k; b paid 30k − 40k → −10k; c paid 40k − 40k → 0
  assert.deepEqual(L.rows.map(r => r.closing), [10000, -10000, 0]);
  assert.equal(L.outstanding, 10000);
  assert.equal(L.byId.c.status, 'settled');
  assert.deepEqual(settleUp(L.net), [{ from: 'b', to: 'a', amount: 10000 }]);
  assert.deepEqual(L.byCategory.map(c => c.category), ['other', 'food']);
});

test('foreign currency: rates normalise, conversion is exact and half-up', async () => {
  const { convertMinor, normaliseRate, cycleFor } = await import('../public/js/shared/money.js');
  assert.equal(normaliseRate('٤٫٠٥٠'), '4.05');
  assert.equal(normaliseRate('1,5'), '1.5');
  assert.equal(normaliseRate('0007.25'), '7.25');
  for (const bad of ['0', '-1', 'abc', '', '1.123456789', '1e3']) assert.equal(normaliseRate(bad), null, bad);
  assert.equal(convertMinor(12000, 'EUR', '4.05', 'SAR'), 48600);         // 120 € → 486 SAR
  assert.equal(convertMinor(12050, 'EUR', '4.05', 'SAR'), 48803);         // 488.025 → 488.03
  assert.equal(convertMinor(100000, 'JPY', '0.0251', 'SAR'), 251000);     // yen has no decimals
  assert.equal(convertMinor(1000, 'SAR', '0.0998', 'KWD'), 998);          // dinar has three
  assert.ok(Number.isNaN(convertMinor(100, 'XXX', '1', 'SAR')));
  // Big but safe: no float drift.
  assert.equal(convertMinor(99999999999, 'USD', '3.75', 'SAR'), 374999999996);
  // Trips keep one cycle whatever the date.
  const trip = { period: 'once', fixed_cycle: '2026-09', cycle_day: 1 };
  assert.equal(cycleFor(trip, '2026-11-30'), '2026-09');
  assert.equal(cycleFor({ period: 'monthly', cycle_day: 27 }, '2026-11-28'), '2026-11');
});

test('opening balances: carried into the first month, not counted as money paid', async () => {
  const { lifetimeSummary } = await import('../public/js/shared/money.js');
  const members = [M('a'), M('b')];
  // b already owed the pool 300 (pool → b), a was owed 100 by the pool (a → pool).
  const payments = [
    { from_id: POOL, to_id: 'b', amount: 30000, cycle: '2026-08', date: '2026-08-31', method: 'opening' },
    { from_id: 'a', to_id: POOL, amount: 10000, cycle: '2026-08', date: '2026-08-31', method: 'opening' },
    { from_id: 'b', to_id: POOL, amount: 30000, cycle: '2026-09', date: '2026-09-05', method: 'transfer' },
  ];
  const expenses = [{ amount: 20000, paid_by: POOL, cycle: '2026-09', date: '2026-09-01', split: { mode: 'shares', w: { a: 100, b: 100 } } }];
  const s = cycleSummary({ members, expenses, payments }, '2026-09');
  assert.equal(s.byId.b.opening, -30000);
  assert.equal(s.byId.a.opening, 10000);
  assert.equal(s.byId.b.due, 10000);            // 300 old + 100 share − 300 paid
  assert.equal(s.byId.a.due, 0);                // 100 credit covers the 100 share
  const L = lifetimeSummary({ members, expenses, payments });
  assert.equal(L.byId.b.paid, 30000, 'the opening balance is not a payment');
  assert.equal(L.byId.b.opening, -30000);
  assert.equal(L.first, '2026-09-01', 'the trip/summary range ignores the opening entry');
});

test('pool cash report: start + in − spent − withdrawn = now', () => {
  const members = [M('a'), M('b')];
  const expenses = [
    { amount: 10000, paid_by: POOL, cycle: '2026-09', split: { mode: 'shares', w: { a: 100, b: 100 } } },
    { amount: 4000, paid_by: POOL, cycle: '2026-10', split: { mode: 'shares', w: { a: 100, b: 100 } } },
  ];
  const payments = [
    { from_id: 'a', to_id: POOL, amount: 20000, cycle: '2026-09' },
    { from_id: 'b', to_id: POOL, amount: 5000, cycle: '2026-10' },
    { from_id: POOL, to_id: 'a', amount: 1000, cycle: '2026-10' },
  ];
  const s = cycleSummary({ members, expenses, payments }, '2026-10');
  assert.equal(s.poolCashOpen, 10000);
  assert.equal(s.poolCashOpen + s.poolIn - s.poolSpent - s.poolOut, s.poolCash);
  assert.equal(s.poolCash, 10000);
});

test('pool cash ignores opening balances; withdrawals are capped by real cash', async () => {
  const { poolCash, withdrawable } = await import('../public/js/shared/money.js');
  const members = [M('a'), M('b')];
  const payments = [
    { from_id: POOL, to_id: 'b', amount: 45000, cycle: '2026-08', method: 'opening' },     // b owes the pool 450
    { from_id: 'a', to_id: POOL, amount: 20000, cycle: '2026-08', method: 'opening' },     // the pool owes a 200
    { from_id: 'b', to_id: POOL, amount: 10000, cycle: '2026-09', method: 'transfer' },    // real cash: 100
  ];
  const data = { members, expenses: [], payments };
  assert.equal(poolCash(data), 10000);
  const s = cycleSummary(data, '2026-09');
  assert.equal(s.poolCashOpen, 0);
  assert.equal(s.poolCash, 10000);
  assert.equal(withdrawable(data, 'a'), 10000, 'a is owed 200 but the pool only holds 100');
});
