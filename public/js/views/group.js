// The group screen: Month · Ledger · Needs · More.

import { S, ACTIONS, render, nav, derive, doOp, who, loadSnap, loadMe, showError } from '../core.js';
import { t } from '../i18n.js';
import { newId } from '../api.js';
import {
  esc, cat, money, moneyText, fcycle, fdate, ago, dirOf, avatar, openSheet, confirmSheet, toast,
  catOf, categoriesOf, copyText, whatsapp, shareOrWhatsapp, closeAllSheets,
} from '../ui.js';
import { POOL, shiftCycle, cycleIndex, cycleRange, byCategory, perPerson, sharesOf, isWithdrawal } from '../shared/money.js';
import { play } from '../sound.js';
import { statusChip } from './start.js';
import { expenseSheet, paymentSheet, quickPaySheet, needSheet, buySheet, billSheet, memberSheet, groupSettingsSheet, requestSummary } from './forms.js';

const gidNow = () => S.route.params.gid;

export function groupView() {
  const gid = gidNow();
  const d = derive(gid);
  if (!d) return `<main class="page center-page">${cat('ok', 100)}</main>`;
  const { snap } = d;
  const tab = S.route.params.tab;
  const body = { month: monthTab, ledger: ledgerTab, needs: needsTab, more: moreTab }[tab](d);
  const tabs = [['month', '📅'], ['ledger', '🧾'], ['needs', '🎯'], ['more', '⚙️']];
  return `
  <main class="page group has-tabbar">
    <header class="topbar sticky">
      <a href="/" data-link class="icon-btn" aria-label="back">‹</a>
      <div class="grow title-wrap"><span class="g-emoji sm">${esc(snap.group.emoji)}</span><h1 class="g-title" dir="${dirOf(snap.group.name)}">${esc(snap.group.name)}</h1></div>
      ${d.isAdmin && d.approvalsCount ? `<a class="icon-btn bell" href="/g/${gid}/more#approvals" data-link aria-label="${esc(t('approvals'))}">🔔<span class="badge">${d.approvalsCount}</span></a>` : ''}
      <button class="icon-btn" data-act="invite" aria-label="${esc(t('invite'))}">👋</button>
    </header>
    ${S.offline ? `<div class="banner warn">${t('offline')}</div>` : ''}
    ${body}
    ${tab === 'ledger' || tab === 'month' ? `<button class="fab" data-act="add-menu" aria-label="${esc(t('add'))}">＋</button>` : ''}
    ${tab === 'needs' ? `<button class="fab" data-act="need-new" aria-label="${esc(t('propose'))}">＋</button>` : ''}
    <nav class="tabbar">${tabs.map(([k, ic]) => `<a href="/g/${gid}/${k}" data-link class="${k === tab ? 'on' : ''}"><span>${ic}</span><small>${t('tab_' + k)}</small>${k === 'more' && d.isAdmin && d.approvalsCount ? `<i class="dot"></i>` : ''}</a>`).join('')}</nav>
  </main>`;
}

// ---------------------------------------------------------------------------
// Month
// ---------------------------------------------------------------------------

function cycleSwitcher(d) {
  const { snap, cycle } = d;
  const r = cycleRange(cycle, snap.group.cycle_day);
  const atNow = cycle === snap.group.current_cycle;
  return `<div class="cycle-bar">
    <button class="icon-btn" data-act="cycle" data-d="-1" aria-label="previous">‹</button>
    <div class="grow center"><div class="cycle-name">${fcycle(cycle, snap.group.cycle_day)}</div><div class="muted small">${fdate(r.start)} – ${fdate(r.end)}</div></div>
    <button class="icon-btn" data-act="cycle" data-d="1" ${atNow ? 'disabled' : ''} aria-label="next">›</button>
  </div>`;
}

ACTIONS.cycle = ds => {
  const gid = gidNow();
  const d = derive(gid);
  const next = shiftCycle(d.cycle, Number(ds.d));
  if (cycleIndex(next) > cycleIndex(d.snap.group.current_cycle)) return;
  S.cycle[gid] = next;
  render();
};

function monthTab(d) {
  const { snap, summary: s, myRow: r, cur } = d;
  const catLine = { happy: t('cat_happy'), ok: t('cat_ok'), hungry: t('cat_hungry', { a: moneyText(s.outstanding, cur) }), sleepy: t('cat_sleepy') }[d.mood];

  let hero;
  if (!r) hero = '';
  else {
    const lines = [];
    if (r.opening > 0) lines.push([t('carried_credit'), '−' + money(r.opening, cur), 'ok']);
    if (r.opening < 0) lines.push([t('carried_debt'), money(-r.opening, cur), 'bad']);
    lines.push([t('your_share'), money(r.charges, cur), '']);
    if (r.paid) lines.push([t('you_paid'), '−' + money(r.paid, cur), 'ok']);
    if (r.received) lines.push([snap.group.mode === 'pool' ? t('you_withdrew') : t('you_received'), money(r.received, cur), '']);
    const big = r.due
      ? `<div class="muted">${t('your_due')}</div><div class="due bad">${money(r.due, cur)}</div>`
      : r.credit
        ? `<div class="muted">${t('you_have_credit')}</div><div class="due ok">${money(r.credit, cur)}</div>`
        : `<div class="due ok clear">${t('you_are_clear')}</div>`;
    const st = d.streakOf(r.id);
    const avail = d.withdrawableOf(r.id);
    hero = `<section class="hero-card ${r.due ? 'owes' : 'clear'}">
      <div class="cat-row"><div class="cat-box" data-act="pet-cat" role="button" tabindex="0" aria-label="${esc(t('purr_hint'))}">${cat(d.mood, 78)}</div><div class="bubble">${esc(catLine)}</div></div>
      ${big}
      ${st >= 2 ? `<div class="streak">${t('streak', { n: st })}</div>` : ''}
      <div class="breakdown">${lines.map(([k, v, c]) => `<div class="bl"><span>${k}</span><span class="${c}">${v}</span></div>`).join('')}</div>
      <div class="row gap">
        ${r.due ? `<button class="btn primary grow lg" data-act="i-paid">${t('i_paid')}</button>` : ''}
        <button class="btn ${r.due ? 'ghost' : 'primary'} grow" data-act="share-summary">📤 ${t('share_summary')}</button>
      </div>
      ${avail ? `<button class="btn ghost block" data-act="withdraw">🏧 ${t('withdraw')} · ${money(avail, cur)}</button>` : ''}
    </section>`;
  }

  const adminNote = d.isAdmin && d.approvalsCount
    ? `<a class="banner warn" href="/g/${snap.group.id}/more#approvals" data-link>${t('approvals_waiting', { n: d.approvalsCount })}</a>`
    : '';
  const pendingNote = d.myPending.length ? `<a class="banner info" href="/g/${snap.group.id}/ledger" data-link>${t('your_pending', { n: d.myPending.length })}</a>` : '';

  const pct = s.target ? Math.min(100, Math.round((s.collected / s.target) * 100)) : 100;
  const owing = s.rows.filter(x => x.due > 0).length;
  const pool = snap.group.mode === 'pool' ? `<section class="card">
    <div class="stat-row">
      <div><div class="muted small">${s.poolCash < 0 ? t('pool_short') : t('in_pool')}</div><div class="h2 ${s.poolCash < 0 ? 'neg' : ''}">${s.poolCash < 0 ? '−' : ''}${money(s.poolCash, cur)}</div></div>
      <div class="end"><div class="muted small">${t('total')}</div><div class="h3">${money(s.total, cur)}</div></div>
    </div>
    <div class="progress" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100"><i style="width:${pct}%"></i></div>
    <div class="row between small"><span class="muted">${t('collected_of', { a: money(s.collected, cur), b: money(s.target, cur) })}</span>
      <span>${owing ? t('left_with', { a: money(s.outstanding, cur), n: owing }) : t('everyone_paid')}</span></div>
  </section>` : '';

  const rows = s.rows.filter(x => d.memberById[x.id].status === 'active' || x.charges || x.paid || x.closing);
  const members = `<section class="card list">
    <div class="sec-title">${t('members')}</div>
    ${rows.map(x => {
      const m = d.memberById[x.id];
      const badges = (m.role === 'owner' ? ' 👑' : m.role === 'admin' ? ' ⭐' : '') + (snap.group.mode === 'pool' && snap.group.treasurer_id === m.id ? ' 🏦' : '');
      return `<button class="li btn-li" data-act="member-card" data-id="${m.id}">
        ${avatar(m)}<span class="grow"><span dir="${dirOf(m.name)}">${esc(m.name)}</span>${badges}
        ${!m.linked ? `<small class="muted block">${t('not_linked')}</small>` : m.name_locked ? `<small class="muted block">${t('renamed_note')}</small>` : ''}</span>
        ${statusChip(x, cur, m.id === snap.me.member_id)}</button>`;
    }).join('')}
  </section>`;

  let settle = '';
  if (snap.group.mode === 'split') {
    settle = `<section class="card list"><div class="sec-title">🤝 ${t('settle_title')}</div>
      ${d.transfers.length ? d.transfers.map(tr => `<div class="li"><span class="grow"><b>${esc(who(d, tr.from))}</b> ← <b>${esc(who(d, tr.to))}</b></span>
        ${money(tr.amount, cur)}
        ${tr.from === snap.me.member_id || d.isAdmin ? `<button class="btn sm" data-act="record-transfer" data-from="${tr.from}" data-to="${tr.to}" data-a="${tr.amount}">${t('record_it')}</button>` : ''}</div>`).join('')
        : `<div class="muted pad">${t('settle_none')}</div>`}
    </section>`;
  }

  const cats = byCategory(s.expenses);
  const catTotal = cats.reduce((a, c) => a + c.amount, 0);
  const spend = `<section class="card">
    <div class="sec-title">${t('month_spend')}</div>
    ${cats.length ? `<div class="catbar">${cats.map(c => `<i style="width:${(c.amount / catTotal) * 100}%;background:${catOf(snap.group, c.category).color}"></i>`).join('')}</div>
      <div class="catkey">${cats.map(c => { const cm = catOf(snap.group, c.category); return `<span><i style="background:${cm.color}"></i>${cm.emoji} ${esc(cm.label)} ${money(c.amount, cur)}</span>`; }).join('')}</div>`
      : `<div class="muted">${t('no_spend')}</div>`}
  </section>`;

  return `${cycleSwitcher(d)}${adminNote}${pendingNote}${hero}${pool}${settle}${members}${spend}<div class="fab-space"></div>`;
}

ACTIONS['i-paid'] = () => {
  const d = derive(gidNow());
  const g = d.snap.group;
  quickPaySheet(g.id, {
    from_id: d.snap.me.member_id,
    to_id: g.mode === 'pool' ? POOL : (d.transfers.find(x => x.from === d.snap.me.member_id)?.to || POOL),
    amount: d.myRow.due,
  });
};

ACTIONS.withdraw = () => {
  const d = derive(gidNow());
  const me = d.snap.me.member_id;
  quickPaySheet(d.snap.group.id, { to_id: me, amount: d.withdrawableOf(me), withdraw: true });
};

ACTIONS['record-transfer'] = ds => quickPaySheet(gidNow(), { from_id: ds.from, to_id: ds.to, amount: Number(ds.a) });

function summaryText(d) {
  const { snap, summary: s, cur } = d;
  const lines = [t('wa_summary_head', { g: snap.group.name, c: fcycle(d.cycle, snap.group.cycle_day) }), t('wa_total', { a: moneyText(s.total, cur) })];
  if (snap.group.mode === 'pool') lines.push(t('wa_pool', { a: (s.poolCash < 0 ? '−' : '') + moneyText(s.poolCash, cur) }));
  lines.push('');
  for (const r of s.rows) {
    const m = d.memberById[r.id];
    if (m.status !== 'active' && !r.closing) continue;
    if (r.status === 'settled') lines.push(t('wa_paid', { x: m.name }));
    else if (r.status === 'credit') lines.push(t('wa_credit', { x: m.name, a: moneyText(r.credit, cur) }));
    else if (r.status === 'partial') lines.push(t('wa_left', { x: m.name, a: moneyText(r.due, cur) }));
    else lines.push(t('wa_owes', { x: m.name, a: moneyText(r.due, cur) }));
  }
  lines.push('', t('wa_footer'));
  return lines.join('\n');
}

ACTIONS['share-summary'] = () => shareOrWhatsapp(summaryText(derive(gidNow())));

ACTIONS['member-card'] = ds => {
  const gid = gidNow();
  const d = derive(gid);
  const m = d.memberById[ds.id];
  const r = d.summary.byId[m.id];
  const cur = d.cur;
  const st = d.streakOf(m.id);
  const mine = d.summary.payments.filter(p => p.from_id === m.id || (p.to_id === m.id && isWithdrawal(p)));
  const avail = d.withdrawableOf(m.id);
  const lines = [
    [r.opening >= 0 ? t('carried_credit') : t('carried_debt'), money(Math.abs(r.opening), cur)],
    [t('your_share'), money(r.charges, cur)],
    [t('you_paid'), money(r.paid, cur)],
    [t('remaining'), money(r.due, cur)],
  ];
  openSheet({
    title: `${m.emoji} ${m.name}`,
    body: `<div class="center">${statusChip(r, cur, m.id === d.snap.me.member_id)}${st >= 2 ? `<div class="streak">${t('streak', { n: st })}</div>` : ''}</div>
      ${r.status === 'none' && d.summary.total ? `<p class="hint">🙈 ${t('not_in_split')}</p>` : ''}
      <div class="breakdown">${lines.map(([k, v]) => `<div class="bl"><span>${k}</span><span>${v}</span></div>`).join('')}</div>
      ${mine.length ? `<div class="sec-title">${t('their_payments')}</div>
        <div class="card list">${mine.map(p => `<div class="li">${isWithdrawal(p) ? '<span class="av pay out">🏧</span>' : '<span class="av pay">💸</span>'}
          <span class="grow">${isWithdrawal(p) ? `<span class="warn-ink">−${money(p.amount, cur)}</span> · ${t('withdrawal')}` : money(p.amount, cur)}<small class="muted block">${t('m_' + p.method)} · ${fdate(p.date)}</small></span>
          ${d.isAdmin || p.created_by === d.snap.me.member_id ? `<button class="btn sm ghost" data-void="${p.id}" aria-label="${esc(t('void_payment'))}">✕</button>` : ''}</div>`).join('')}</div>` : ''}
      <div class="stack">
        ${r.due && m.id !== d.snap.me.member_id ? `<button class="btn primary block" data-nudge>🔔 ${t('remind')} (${t('whatsapp')})</button>` : ''}
        ${d.isAdmin && r.due > 0 ? `<button class="btn primary block" data-paid>✅ ${t('mark_paid')} · ${money(r.due, cur)}<small class="muted block">${t('mark_paid_hint')}</small></button>` : ''}
        ${d.isAdmin && avail && m.id !== d.snap.me.member_id ? `<button class="btn ghost block" data-withdraw>🏧 ${t('withdraw_for', { x: esc(m.name) })} · ${money(avail, cur)}</button>` : ''}
        ${d.isAdmin && m.id !== d.snap.me.member_id ? `<button class="btn ghost block" data-record>💸 ${t('record_received')}</button>` : ''}
        ${d.isAdmin && r.status === 'none' && d.summary.total ? `<button class="btn ghost block" data-include>➕ ${t('include_in_month')}</button>` : ''}
        ${d.isAdmin ? `<button class="btn ghost block" data-signin>🔑 ${t('send_signin')}</button>` : ''}
        ${d.isAdmin ? `<button class="btn ghost block" data-edit>✏️ ${t('edit')}</button>` : ''}
      </div>`,
    onMount: (el, close) => {
      const nudge = el.querySelector('[data-nudge]');
      if (nudge) nudge.onclick = () => whatsapp(t('wa_nudge', { x: m.name, a: moneyText(r.due, cur), g: d.snap.group.name }));
      const rec = el.querySelector('[data-record]');
      if (rec) rec.onclick = () => { close(); quickPaySheet(gid, { from_id: m.id, to_id: d.snap.group.mode === 'pool' ? POOL : d.snap.me.member_id, amount: r.due, received: true }); };
      const wd = el.querySelector('[data-withdraw]');
      if (wd) wd.onclick = () => { close(); quickPaySheet(gid, { to_id: m.id, amount: avail, withdraw: true }); };
      const sl = el.querySelector('[data-signin]');
      if (sl) sl.onclick = async () => {
        const r = await doOp(gid, 'member.signin_link', { id: m.id }, { silent: true });
        if (!r) return;
        close();
        const url = r.invite_code ? `${location.origin}/j/${r.invite_code}` : `${location.origin}/l/${r.code}`;
        const note = r.invite_code ? t('signin_link_invite', { x: m.name }) : t('signin_link_sub', { x: m.name });
        openSheet({
          title: t('signin_link_title', { x: m.name }),
          body: `<p class="hint">⚠️ ${esc(note)}</p>
            <div class="link-box" dir="ltr">${esc(url)}</div>
            <button class="btn primary block" data-wa>📤 ${t('whatsapp')}</button>
            <button class="btn ghost block" data-cp>🔗 ${t('copy')}</button>`,
          onMount: el2 => {
            el2.querySelector('[data-wa]').onclick = () => whatsapp(`${note}\n${url}`);
            el2.querySelector('[data-cp]').onclick = () => copyText(url);
          },
        });
      };
      const ed = el.querySelector('[data-edit]');
      if (ed) ed.onclick = () => { close(); memberSheet(gid, m); };
      const paid = el.querySelector('[data-paid]');
      if (paid) paid.onclick = () => {
        close();
        doOp(gid, 'payment.add', { id: newId(), from_id: m.id, to_id: d.snap.group.mode === 'pool' ? POOL : d.snap.me.member_id, amount: r.due, date: d.snap.group.today, method: 'cash' }, { ok: '✅', celebrate: true });
      };
      el.querySelectorAll('[data-void]').forEach(b => b.onclick = async () => {
        if (!(await confirmSheet(t('void_payment') + '?', { danger: true, ok: t('delete') }))) return;
        close();
        doOp(gid, 'payment.remove', { id: b.dataset.void });
      });
      const inc = el.querySelector('[data-include]');
      if (inc) inc.onclick = async () => {
        const n = d.snap.members.filter(x => x.status === 'active').length;
        if (!(await confirmSheet(t('include_confirm', { n })))) return;
        close();
        doOp(gid, 'cycle.resplit', { cycle: d.cycle }, { ok: t('resplit_done'), celebrate: true });
      };
    },
  });
};

ACTIONS['add-menu'] = () => {
  const gid = gidNow();
  openSheet({
    title: t('add'),
    body: `<div class="add-grid">
      <button class="add-tile" data-k="expense"><span>🧾</span><b>${t('add_expense')}</b></button>
      <button class="add-tile" data-k="payment"><span>💸</span><b>${t('add_payment')}</b></button>
    </div>`,
    onMount: (el, close) => el.querySelectorAll('[data-k]').forEach(b => b.onclick = () => {
      close();
      const d = derive(gid);
      if (b.dataset.k === 'expense') expenseSheet(gid);
      else quickPaySheet(gid, { from_id: d.snap.me.member_id, to_id: d.snap.group.mode === 'pool' ? POOL : undefined, amount: d.myRow?.due || 0 });
    }),
  });
};

// ---------------------------------------------------------------------------
// Ledger
// ---------------------------------------------------------------------------

function pendingBlock(d) {
  if (!d.pending.length) return '';
  return `<section class="card list pending-card"><div class="sec-title">⏳ ${t('pending_changes')}</div>
    ${d.pending.map(r => requestRow(d, r)).join('')}</section>`;
}

function requestRow(d, r) {
  const mine = r.created_by === d.snap.me.member_id;
  return `<div class="li req">
    <div class="grow"><b>${t('op_' + r.op.replace('.', '_'))}</b> · ${requestSummary(d, r)}
      <small class="muted block">${t('req_by', { x: esc(who(d, r.created_by)) })} · ${ago(r.created_at)}</small></div>
    <div class="row gap-sm">
      ${d.isAdmin ? `<button class="btn sm ok" data-act="req-approve" data-id="${r.id}" aria-label="${esc(t('approve'))}">✓</button><button class="btn sm bad" data-act="req-reject" data-id="${r.id}" aria-label="${esc(t('reject'))}">✕</button>` : ''}
      ${mine && !d.isAdmin ? `<button class="btn sm ghost" data-act="req-cancel" data-id="${r.id}">${t('cancel_req')}</button>` : ''}
    </div></div>`;
}

ACTIONS['req-approve'] = ds => doOp(gidNow(), 'request.approve', { id: ds.id }, { ok: '✓ ' + t('approve'), celebrate: true });
ACTIONS['req-reject'] = ds => openSheet({
  title: t('reject'),
  body: `<form class="form"><label class="field"><span>${t('note')} <small class="muted">(${t('optional')})</small></span><input name="reason" maxlength="200"></label>
    <button class="btn danger block" type="submit">${t('reject')}</button></form>`,
  onSubmit: async form => { await doOp(gidNow(), 'request.reject', { id: ds.id, reason: form.reason.value || undefined }, { ok: t('reject') }); },
});
ACTIONS['req-cancel'] = ds => doOp(gidNow(), 'request.cancel', { id: ds.id }, { ok: t('done') });

// A cycle is named after the month it starts in, so with payday 27 an item
// dated 1 Oct sits under "September"; the range makes that visible.
function rangeText(cycle, cycleDay) {
  const r = cycleRange(cycle, cycleDay);
  return `<bdi>${fdate(r.start)} – ${fdate(r.end)}</bdi>`;
}

function ledgerTab(d) {
  const { snap, cur } = d;
  const f = S.ledgerFilter;
  const items = [];
  if (f === 'all' || f === 'expenses') snap.expenses.forEach(e => items.push({ kind: 'e', date: e.date, cycle: e.cycle, at: e.created_at, x: e }));
  if (f !== 'expenses') snap.payments.forEach(p => { if (f !== 'withdrawals' || isWithdrawal(p)) items.push({ kind: 'p', date: p.date, cycle: p.cycle, at: p.created_at, x: p }); });
  items.sort((a, b) => (b.date > a.date ? 1 : b.date < a.date ? -1 : b.at - a.at));

  const byCycle = new Map();
  for (const it of items) { if (!byCycle.has(it.cycle)) byCycle.set(it.cycle, []); byCycle.get(it.cycle).push(it); }
  const cycles = [...byCycle.keys()].sort().reverse();

  const row = it => {
    if (it.kind === 'e') {
      const e = it.x;
      return `<button class="li btn-li" data-act="expense-open" data-id="${e.id}">
        <span class="av cat" style="--c:${catOf(snap.group, e.category).color}">${catOf(snap.group, e.category).emoji}</span>
        <span class="grow"><span dir="${dirOf(e.title)}">${esc(e.title)}</span>
          <small class="muted block">${e.paid_by === POOL ? t('from_pool') : t('paid_by_x', { x: esc(who(d, e.paid_by)) })} · ${fdate(e.date)}
          ${e.bill_id ? ` · <span class="tag">${t('recurring')}</span>` : ''}${e.estimated ? ` · <span class="tag warn">${t('estimated')}</span>` : ''}${e.need_id ? ' · 🎯' : ''}</small></span>
        ${money(e.amount, cur)}</button>`;
    }
    const p = it.x;
    if (isWithdrawal(p) && snap.group.mode === 'pool') return `<button class="li btn-li" data-act="payment-open" data-id="${p.id}">
      <span class="av pay out">🏧</span>
      <span class="grow"><b>${esc(who(d, p.to_id))}</b> · ${t('withdrawal')}
        <small class="muted block">${t('m_' + p.method)} · ${fdate(p.date)}${p.note ? ' · ' + esc(p.note) : ''}</small></span>
      <span class="warn-ink">−${money(p.amount, cur)}</span></button>`;
    return `<button class="li btn-li" data-act="payment-open" data-id="${p.id}">
      <span class="av pay">💸</span>
      <span class="grow"><b>${esc(who(d, p.from_id))}</b> ← ${esc(who(d, p.to_id))}
        <small class="muted block">${t('m_' + p.method)} · ${fdate(p.date)}${p.note ? ' · ' + esc(p.note) : ''}</small></span>
      ${money(p.amount, cur, 'ok')}</button>`;
  };

  return `
    ${pendingBlock(d)}
    <div class="seg filter">${['all', 'expenses', 'payments', ...(snap.group.mode === 'pool' && snap.payments.some(isWithdrawal) ? ['withdrawals'] : [])].map(k => `<button class="${f === k ? 'on' : ''}" data-act="ledger-filter" data-k="${k}">${t(k)}</button>`).join('')}</div>
    ${cycles.length ? cycles.map(c => `<section class="card list"><div class="sec-title">${fcycle(c, snap.group.cycle_day)}${snap.group.cycle_day > 1 ? ` <small class="muted">· ${rangeText(c, snap.group.cycle_day)}</small>` : ''}</div>${byCycle.get(c).map(row).join('')}</section>`).join('')
      : `<div class="empty">${cat('sleepy', 100)}<p class="muted">${t('empty_ledger')}</p></div>`}
    <div class="fab-space"></div>`;
}

ACTIONS['ledger-filter'] = ds => { S.ledgerFilter = ds.k; render(); };

ACTIONS['expense-open'] = ds => {
  const gid = gidNow();
  const d = derive(gid);
  const e = d.snap.expenses.find(x => x.id === ds.id);
  if (!e) return;
  const sh = sharesOf(e.amount, e.split);
  openSheet({
    title: `${catOf(d.snap.group, e.category).emoji} ${e.title}`,
    body: `<div class="center"><div class="due">${money(e.amount, d.cur)}</div>
      <div class="muted">${e.paid_by === POOL ? t('from_pool') : t('paid_by_x', { x: esc(who(d, e.paid_by)) })} · ${fdate(e.date, { day: 'numeric', month: 'long', year: 'numeric' })}</div>
      ${e.note ? `<p dir="${dirOf(e.note)}">${esc(e.note)}</p>` : ''}</div>
      <div class="sec-title">${t('shares')}</div>
      <div class="breakdown">${Object.entries(sh).map(([id, v]) => `<div class="bl"><span>${esc(d.memberById[id]?.emoji || '')} ${esc(who(d, id))}</span><span>${money(v, d.cur)}</span></div>`).join('')}</div>
      <div class="row gap"><button class="btn ghost grow" data-edit>✏️ ${t('edit')}</button><button class="btn danger-ghost grow" data-del>🗑️ ${t('delete')}</button></div>`,
    onMount: (el, close) => {
      el.querySelector('[data-edit]').onclick = () => { close(); expenseSheet(gid, e); };
      el.querySelector('[data-del]').onclick = async () => {
        if (!(await confirmSheet(t('confirm_delete'), { danger: true, ok: t('delete') }))) return;
        close();
        doOp(gid, 'expense.remove', { id: e.id });
      };
    },
  });
};

ACTIONS['payment-open'] = ds => {
  const gid = gidNow();
  const p = derive(gid).snap.payments.find(x => x.id === ds.id);
  if (p) paymentSheet(gid, p);
};

// ---------------------------------------------------------------------------
// Needs
// ---------------------------------------------------------------------------

function needsTab(d) {
  const { snap, cur } = d;
  const votes = {};
  snap.votes.forEach(v => { (votes[v.need_id] ||= []).push(v); });
  const order = { approved: 0, open: 1, bought: 2, rejected: 3 };
  const score = n => (votes[n.id] || []).reduce((s, v) => s + v.value, 0);
  const needs = [...snap.needs].sort((a, b) => order[a.status] - order[b.status] || score(b) - score(a) || b.created_at - a.created_at);
  const active = snap.members.filter(m => m.status === 'active');

  const card = n => {
    const vs = votes[n.id] || [];
    const up = vs.filter(v => v.value > 0).length, down = vs.filter(v => v.value < 0).length;
    const mine = vs.find(v => v.member_id === snap.me.member_id)?.value || 0;
    const each = n.est_amount ? perPerson(n.est_amount, active)[snap.me.member_id] ?? Math.round(n.est_amount / Math.max(1, active.length)) : 0;
    const canVote = n.status === 'open' || n.status === 'approved';
    const pctUp = active.length ? Math.round((up / active.length) * 100) : 0;
    return `<article class="need ${n.status}">
      <div class="need-top"><span class="need-emoji">${esc(n.emoji)}</span>
        <div class="grow"><div class="h3" dir="${dirOf(n.title)}">${esc(n.title)}</div>
          <div class="muted small">${n.est_amount ? money(n.est_amount, cur) + ' · ' + t('about_each', { a: money(each, cur) }) : ''}</div></div>
        <span class="pill ${n.status === 'approved' ? 'ok' : n.status === 'bought' ? 'fun' : n.status === 'rejected' ? 'bad' : 'soft'}">${t('need_' + n.status)}</span></div>
      ${n.note ? `<p class="small" dir="${dirOf(n.note)}">${esc(n.note)}</p>` : ''}
      ${n.url ? `<a class="small" href="${esc(n.url)}" target="_blank" rel="noopener noreferrer">🔗 ${esc(new URL(n.url).hostname)}</a>` : ''}
      ${canVote ? `<div class="vote-bar"><i style="width:${pctUp}%"></i></div>` : ''}
      <div class="row gap-sm wrap">
        ${canVote ? `<button class="vote ${mine > 0 ? 'on' : ''}" data-act="vote" data-id="${n.id}" data-v="${mine > 0 ? 0 : 1}">👍 ${up}</button>
          <button class="vote ${mine < 0 ? 'on bad' : ''}" data-act="vote" data-id="${n.id}" data-v="${mine < 0 ? 0 : -1}">👎 ${down}</button>` : ''}
        ${(d.isAdmin || (n.created_by === snap.me.member_id && n.status === 'open')) && n.status !== 'bought' ? `<button class="btn sm ghost" data-act="need-edit" data-id="${n.id}" aria-label="${esc(t('edit'))}">✏️</button>` : ''}
        <span class="grow"></span>
        ${d.isAdmin && n.status === 'open' ? `<button class="btn sm ok" data-act="need-decide" data-id="${n.id}" data-s="approved">${t('approve')}</button><button class="btn sm ghost" data-act="need-decide" data-id="${n.id}" data-s="rejected">${t('reject')}</button>` : ''}
        ${d.isAdmin && n.status === 'rejected' ? `<button class="btn sm ghost" data-act="need-decide" data-id="${n.id}" data-s="open">${t('reopen')}</button>` : ''}
        ${n.status === 'approved' ? `<button class="btn sm primary" data-act="need-buy" data-id="${n.id}">🛒 ${t('mark_bought')}</button>` : ''}
      </div>
    </article>`;
  };

  return `<section class="needs-head"><h2>${t('needs_title')}</h2><p class="muted">${t('needs_sub')}</p></section>
    ${needs.length ? `<div class="needs">${needs.map(card).join('')}</div>` : `<div class="empty">${cat('ok', 100)}<p class="muted">${t('empty_needs')}</p></div>`}
    <div class="fab-space"></div>`;
}

ACTIONS.vote = ds => { play('chirp'); return doOp(gidNow(), 'need.vote', { id: ds.id, value: Number(ds.v) }, { silent: true }); };
ACTIONS['need-decide'] = ds => doOp(gidNow(), 'need.decide', { id: ds.id, status: ds.s }, { ok: t('need_' + ds.s), celebrate: ds.s === 'approved' });
ACTIONS['need-new'] = () => needSheet(gidNow());
ACTIONS['need-edit'] = ds => needSheet(gidNow(), derive(gidNow()).snap.needs.find(n => n.id === ds.id));
ACTIONS['need-buy'] = ds => buySheet(gidNow(), derive(gidNow()).snap.needs.find(n => n.id === ds.id));

// ---------------------------------------------------------------------------
// More
// ---------------------------------------------------------------------------

/** "4,000 / month" or "250 / day", so the period is never a mystery. */
function basisNote(b, cur) {
  if (b.basis === 'month') return `${moneyText(b.unit_amount, cur)} / ${t('per_month')}`;
  if (b.basis === 'day') return `${moneyText(b.unit_amount, cur)} / ${t('per_day')}`;
  return t('per_period');
}

const inviteUrl = code => `${location.origin}/j/${code}`;

function moreTab(d) {
  const { snap, cur } = d;
  const g = snap.group;
  const invite = `<section class="card invite-box">
    <div class="row"><div class="grow"><div class="h3">👋 ${t('invite')}</div><div class="muted small">${g.join_approval ? t('invite_sub') : t('invite_sub_open')}</div></div></div>
    <div class="code-box" dir="ltr">${esc(g.invite_code.slice(0, 4))} ${esc(g.invite_code.slice(4))}</div>
    <div class="row gap"><button class="btn primary grow" data-act="invite">📤 ${t('whatsapp')}</button><button class="btn ghost grow" data-act="copy-invite">🔗 ${t('copy')}</button>
    ${d.isAdmin ? `<button class="btn ghost" data-act="rotate-invite" aria-label="${esc(t('new_code'))}">🔄</button>` : ''}</div>
  </section>`;

  const approvals = d.isAdmin ? `<section class="card list" id="approvals"><div class="sec-title">🔔 ${t('approvals')}</div>
    ${snap.group.approval === 'strict' ? `<div class="li small muted">${t('approval_on')}</div>` : ''}
    ${snap.joins.map(j => `<div class="li"><span class="av">${esc(j.emoji)}</span><span class="grow"><b dir="${dirOf(j.name)}">${esc(j.name)}</b>
      <small class="muted block">${j.claim_id ? t('claims_as', { x: esc(who(d, j.claim_id)) }) : t('join_requests')} · ${ago(j.created_at)}</small></span>
      <button class="btn sm ok" data-act="join-approve" data-id="${j.id}">✓</button><button class="btn sm bad" data-act="join-reject" data-id="${j.id}">✕</button></div>`).join('')}
    ${d.pending.map(r => requestRow(d, r)).join('')}
    ${!snap.joins.length && !d.pending.length ? `<div class="muted pad">${t('no_approvals')}</div>` : ''}
  </section>` : '';

  const members = `<section class="card list"><div class="row between"><div class="sec-title">👥 ${t('members')}</div>
      ${d.isAdmin ? `<button class="btn sm ghost" data-act="member-new">＋ ${t('add_member')}</button>` : ''}</div>
    ${snap.members.map(m => `<button class="li btn-li ${m.status === 'left' ? 'dim' : ''}" ${d.isAdmin ? `data-act="member-edit" data-id="${m.id}"` : ''}>
      ${avatar(m)}<span class="grow"><span dir="${dirOf(m.name)}">${esc(m.name)}</span>
      <small class="muted block">${t('role_' + m.role)}${m.weight !== 100 ? ` · ${t('weight')} ${m.weight / 100}` : ''}${!m.linked ? ' · ' + t('not_linked') : ''}${m.status === 'left' ? ' · ' + t('left') : ''}</small></span>
      ${d.isAdmin ? '<span class="chev">›</span>' : ''}</button>`).join('')}
  </section>`;

  const bills = `<section class="card list"><div class="row between"><div><div class="sec-title">🔁 ${t('bills')}</div><small class="muted">${t('bills_sub')}</small></div>
      ${d.isAdmin ? `<button class="btn sm ghost" data-act="bill-new">＋ ${t('add_bill')}</button>` : ''}</div>
    ${snap.bills.length ? snap.bills.map(b => `<button class="li btn-li ${b.active ? '' : 'dim'}" ${d.isAdmin ? `data-act="bill-edit" data-id="${b.id}"` : ''}>
      <span class="av cat" style="--c:${catOf(snap.group, b.category).color}">${catOf(snap.group, b.category).emoji}</span>
      <span class="grow">${esc(b.title)}<small class="muted block">${b.every === 1 ? t('monthly') : t('every_n', { n: b.every })} · ${basisNote(b, cur)}${b.variable ? ' · ' + t('estimated') : ''}</small></span>
      ${money(b.amount, cur)}</button>`).join('') : `<div class="muted pad">—</div>`}
  </section>`;

  const acts = snap.activity.slice(0, 25).map(a => {
    const m = d.memberById[a.member_id];
    const x = a.data || {};
    const detail = x.title || x.name || (x.from ? `${x.from} ← ${x.to || ''}` : '');
    return `<div class="li small"><span class="av sm">${esc(m?.emoji || '🐱')}</span><span class="grow"><b>${esc(m?.name || '')}</b> ${t('act_' + a.kind.replace('.', '_'))} ${detail ? `<span dir="${dirOf(detail)}">«${esc(detail)}»</span>` : ''}
      ${x.amount ? money(x.amount, cur) : ''}<small class="muted block">${ago(a.created_at)}</small></span></div>`;
  }).join('');

  const settings = `<section class="card list">
    ${d.isAdmin ? `<button class="li btn-li" data-act="group-settings">⚙️ <span class="grow">${t('group_settings')}</span><span class="chev">›</span></button>` : ''}
    ${d.isAdmin ? `<div class="li"><span>🌐</span><span class="grow">${t('public_link')}<small class="muted block">${g.share_token ? t('public_on') : t('public_off')}</small></span>
      ${g.share_token ? `<button class="btn sm ghost" data-act="copy-public">${t('copy')}</button>` : ''}
      <label class="switch"><input type="checkbox" data-act="toggle-public" ${g.share_token ? 'checked' : ''}><span></span></label></div>` : ''}
    <a class="li btn-li" href="/api/groups/${g.id}/export.csv" download>📊 <span class="grow">${t('export_csv')}</span></a>
    ${snap.me.role !== 'owner' ? `<button class="li btn-li danger-text" data-act="leave-group">🚪 <span class="grow">${t('leave_group')}</span></button>` : ''}
  </section>`;

  return `${invite}${approvals}${members}${bills}${settings}
    <section class="card list"><div class="sec-title">🕘 ${t('activity')}</div>${acts || '<div class="muted pad">—</div>'}</section>`;
}

ACTIONS.invite = () => {
  const d = derive(gidNow());
  shareOrWhatsapp(t('wa_invite', { g: d.snap.group.name, u: inviteUrl(d.snap.group.invite_code) }));
};
ACTIONS['copy-invite'] = () => copyText(inviteUrl(derive(gidNow()).snap.group.invite_code));
ACTIONS['rotate-invite'] = async () => { if (await confirmSheet(t('new_code') + '?')) doOp(gidNow(), 'group.invite', {}, { ok: t('new_code') + ' ✅' }); };
ACTIONS['join-approve'] = ds => doOp(gidNow(), 'join.approve', { id: ds.id }, { ok: '✓', celebrate: true });
ACTIONS['join-reject'] = ds => doOp(gidNow(), 'join.reject', { id: ds.id }, { ok: t('reject') });
ACTIONS['member-new'] = () => memberSheet(gidNow());
ACTIONS['member-edit'] = ds => memberSheet(gidNow(), derive(gidNow()).memberById[ds.id]);
ACTIONS['bill-new'] = () => billSheet(gidNow());
ACTIONS['bill-edit'] = ds => billSheet(gidNow(), derive(gidNow()).snap.bills.find(b => b.id === ds.id));
ACTIONS['group-settings'] = () => groupSettingsSheet(gidNow());
ACTIONS['toggle-public'] = (ds, el) => doOp(gidNow(), 'group.share', { enabled: el.checked });
ACTIONS['copy-public'] = () => copyText(`${location.origin}/s/${derive(gidNow()).snap.group.share_token}`);
ACTIONS['leave-group'] = async () => {
  if (!(await confirmSheet(t('leave_group') + '?', { danger: true, ok: t('leave_group') }))) return;
  const gid = gidNow();
  const r = await doOp(gid, 'member.leave', {}, { ok: '👋', reload: false });
  if (r) { delete S.snaps[gid]; await loadMe(); nav('/', { replace: true }); }
};

export { closeAllSheets, loadSnap, showError, toast };
