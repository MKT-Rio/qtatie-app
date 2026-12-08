// Bottom-sheet forms. Each one submits a single op; the server decides whether
// it applies now or waits for an admin.

import { S, derive, doOp, who } from '../core.js';
import { newId } from '../api.js';
import { t, errText, getLang } from '../i18n.js';
import { esc, money, openSheet, confirmSheet, toast, inputAmount, catOf, categoriesOf, catLabel, FACES, dirOf, avatar, moneyText, DEFAULT_CATEGORIES, PALETTE, newCategoryKey, BUILT_IN, emojiField, bindEmojiFields, startOptions } from '../ui.js';
import { POOL, toMinor, sharesOf, shiftCycle, monthlyEquivalent, minorUnits as minorUnitsOf, CURRENCIES, convertMinor, normaliseRate } from '../shared/money.js';
import { play } from '../sound.js';

const opt = (v, label, sel) => `<option value="${esc(v)}" ${sel ? 'selected' : ''}>${esc(label)}</option>`;
const activeMembers = d => d.snap.members.filter(m => m.status === 'active');

function accountSelect(d, name, value, { allowPool = true } = {}) {
  const list = activeMembers(d);
  const cur = d.memberById[value];
  if (cur && cur.status !== 'active') list.push(cur);
  return `<select name="${name}">
    ${allowPool ? opt(POOL, t('pool_label'), value === POOL) : ''}
    ${list.map(m => opt(m.id, `${m.emoji} ${m.name}`, m.id === value)).join('')}
  </select>`;
}

function amountField(d, name, value, label = t('amount')) {
  return `<label class="field"><span>${label}</span>
    <div class="amount-wrap"><input name="${name}" inputmode="decimal" required autocomplete="off" value="${esc(inputAmount(value, d.cur))}" placeholder="0" dir="ltr" class="amount-input">
    <span class="cur">${esc(d.cur)}</span></div></label>`;
}

function readAmount(form, name, d) {
  const v = toMinor(form[name].value, d.cur);
  if (!(v > 0)) { toast(errText('amount_invalid'), 'err'); form[name].focus(); return null; }
  return v;
}

// ---------------------------------------------------------------------------
// Split picker
// ---------------------------------------------------------------------------

function splitWidget(d, existing) {
  const members = activeMembers(d);
  const extra = existing ? Object.keys(existing.w || existing.a || {}).map(id => d.memberById[id]).filter(m => m && m.status !== 'active') : [];
  const people = [...members, ...extra];
  let mode = existing ? 'keep' : 'all';
  const initialSome = existing?.mode === 'shares' ? Object.keys(existing.w) : members.map(m => m.id);
  const initialExact = existing?.mode === 'exact' ? existing.a : {};

  const html = `<div class="field split"><span>${t('split')}</span>
    <div class="seg" data-seg>
      ${existing ? `<button type="button" data-m="keep" class="on">${t('shares')}</button>` : ''}
      <button type="button" data-m="all" class="${mode === 'all' ? 'on' : ''}">${t('split_all')}</button>
      <button type="button" data-m="some">${t('split_some')}</button>
      <button type="button" data-m="exact">${t('split_exact')}</button>
    </div>
    <div class="split-pane" data-pane="some" hidden>${people.map(m => `<label class="check"><input type="checkbox" name="some" value="${m.id}" ${initialSome.includes(m.id) ? 'checked' : ''}>${avatar(m, 'sm')}<span dir="${dirOf(m.name)}">${esc(m.name)}</span></label>`).join('')}</div>
    <div class="split-pane" data-pane="exact" hidden>${people.map(m => `<label class="exact-row">${avatar(m, 'sm')}<span class="grow" dir="${dirOf(m.name)}">${esc(m.name)}</span>
      <input name="ex_${m.id}" inputmode="decimal" dir="ltr" class="amt-sm" placeholder="0" value="${esc(inputAmount(initialExact[m.id], d.cur))}"></label>`).join('')}
      <div class="muted small" data-left></div></div>
  </div>`;

  function mount(el, form) {
    const seg = el.querySelector('[data-seg]');
    const show = () => {
      seg.querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.m === mode));
      el.querySelectorAll('.split-pane').forEach(p => { p.hidden = p.dataset.pane !== mode; });
      updateLeft();
    };
    const updateLeft = () => {
      if (mode !== 'exact') return;
      const total = toMinor(form.amount.value || '0', d.cur) || 0;
      const used = people.reduce((s, m) => s + (toMinor(form['ex_' + m.id].value || '0', d.cur) || 0), 0);
      el.querySelector('[data-left]').innerHTML = t('split_left', { a: money(total - used, d.cur) });
    };
    seg.onclick = e => { const b = e.target.closest('button'); if (b) { mode = b.dataset.m; show(); } };
    form.addEventListener('input', updateLeft);
    show();
  }

  function read(form, amount) {
    if (mode === 'keep') return existing;
    if (mode === 'all') return { mode: 'all' };
    if (mode === 'some') {
      const ids = [...form.querySelectorAll('input[name=some]:checked')].map(i => i.value);
      if (!ids.length) throw 'split_empty';
      return { mode: 'members', ids };
    }
    const a = {};
    let sum = 0;
    for (const m of people) {
      const v = toMinor(form['ex_' + m.id].value || '0', d.cur);
      if (Number.isNaN(v)) throw 'amount_invalid';
      if (v > 0) { a[m.id] = v; sum += v; }
    }
    if (!Object.keys(a).length) throw 'split_empty';
    if (sum !== amount) throw 'split_sum_mismatch';
    return { mode: 'exact', a };
  }
  return { html, mount, read };
}

// ---------------------------------------------------------------------------
// Expense
// ---------------------------------------------------------------------------

export function expenseSheet(gid, e = null) {
  const d = derive(gid);
  const g = d.snap.group;
  const x = e || { title: '', category: 'other', amount: 0, date: g.today, paid_by: g.mode === 'pool' ? POOL : d.snap.me.member_id, note: '' };
  const split = splitWidget(d, e ? e.split : null);
  // Paid in another currency? Default to the last one this group used on this device.
  const gcur = d.cur;
  let lastCur = null;
  try { lastCur = localStorage.getItem('qtatie:fx-cur:' + gid); } catch {}
  const startCur = e ? (e.orig_currency || gcur) : (lastCur && CURRENCIES[lastCur] ? lastCur : gcur);
  const lastRate = c => (e && e.orig_currency === c && e.fx_rate) || d.snap.expenses.find(x => x.orig_currency === c && x.fx_rate)?.fx_rate || '';
  const startAmount = e && e.orig_currency ? e.orig_amount : x.amount;
  openSheet({
    title: e ? t('edit') : t('add_expense'),
    body: `<form class="form">
      <div class="cat-picker">${categoriesOf(d.snap.group).map(c => `<label class="cat-opt ${c.k === x.category ? 'on' : ''}"><input type="radio" name="category" value="${c.k}" ${c.k === x.category ? 'checked' : ''}><span>${c.emoji}</span><small>${esc(catLabel(c))}</small></label>`).join('')}</div>
      <label class="field"><span>${t('title')}</span><input name="title" required maxlength="80" value="${esc(x.title)}" placeholder="${esc(catOf(d.snap.group, x.category).label)}" ${e ? '' : 'autofocus'}></label>
      <div class="row gap">
        <label class="field grow"><span>${t('amount')}</span>
          <div class="amount-wrap"><input name="amount" inputmode="decimal" required autocomplete="off" value="${esc(inputAmount(startAmount, startCur))}" placeholder="0" dir="ltr" class="amount-input"></div></label>
        <label class="field"><span>${t('paid_in')}</span><select name="orig_currency">${Object.keys(CURRENCIES).map(c => `<option ${c === startCur ? 'selected' : ''}>${c}</option>`).join('')}</select></label>
      </div>
      <div class="fx-row ${startCur === gcur ? 'hidden' : ''}" data-fx>
        <label class="field"><span data-fx-label>${t('fx_hint', { f: startCur, g: gcur })}</span>
          <input name="fx_rate" inputmode="decimal" dir="ltr" autocomplete="off" value="${esc(lastRate(startCur))}" placeholder="0.00"></label>
        <p class="hint" data-fx-out></p>
      </div>
      <div class="row gap">
        <label class="field grow"><span>${t('paid_by')}</span>${accountSelect(d, 'paid_by', x.paid_by)}</label>
        <label class="field"><span>${t('date')}</span><input type="date" name="date" required value="${esc(x.date)}"></label>
      </div>
      ${split.html}
      <label class="field"><span>${t('note')} <small class="muted">(${t('optional')})</small></span><input name="note" maxlength="300" value="${esc(x.note || '')}"></label>
      ${e ? '' : receiptPicker(t('receipt_after_save'))}
      <button class="btn primary block lg" type="submit">${t('save')}</button>
    </form>`,
    onMount: el => {
      const form = el.querySelector('form');
      split.mount(el, form);
      const fxBox = el.querySelector('[data-fx]');
      const showFx = () => {
        const c = form.orig_currency.value;
        fxBox.classList.toggle('hidden', c === gcur);
        el.querySelector('[data-fx-label]').textContent = t('fx_hint', { f: c, g: gcur });
        const conv = groupAmount(form, gcur);
        el.querySelector('[data-fx-out]').innerHTML = c !== gcur && conv > 0 ? t('fx_result', { a: money(conv, gcur) }) : '';
      };
      form.orig_currency.onchange = () => { if (!form.fx_rate.value) form.fx_rate.value = lastRate(form.orig_currency.value); showFx(); };
      form.amount.addEventListener('input', showFx);
      form.fx_rate.addEventListener('input', showFx);
      showFx();
      el.querySelectorAll('input[name=category]').forEach(r => r.onchange = () => {
        el.querySelectorAll('.cat-opt').forEach(o => o.classList.toggle('on', o.querySelector('input').checked));
        form.title.placeholder = catOf(d.snap.group, r.value).label;
      });
    },
    onSubmit: async form => {
      const c = form.orig_currency.value;
      let fx = {};
      let amount;
      if (c === gcur) {
        amount = readAmount(form, 'amount', d);
        if (!amount) return false;
      } else {
        const orig = toMinor(form.amount.value, c);
        if (!(orig > 0)) { toast(errText('amount_invalid'), 'err'); form.amount.focus(); return false; }
        const rate = normaliseRate(form.fx_rate.value);
        if (!rate) { toast(errText('fx_rate_invalid'), 'err'); form.fx_rate.focus(); return false; }
        amount = convertMinor(orig, c, rate, gcur);
        if (!(amount > 0)) { toast(errText('amount_invalid'), 'err'); return false; }
        fx = { orig_currency: c, orig_amount: orig, fx_rate: rate };
      }
      try { localStorage.setItem('qtatie:fx-cur:' + gid, c); } catch {}
      let sp;
      try { sp = split.read(form, amount); } catch (code) { toast(errText(code), 'err'); return false; }
      const data = {
        title: form.title.value.trim() || catOf(d.snap.group, form.category.value).label,
        category: form.category.value, amount, date: form.date.value, paid_by: form.paid_by.value, split: sp,
        note: form.note.value.trim() || undefined, ...fx,
      };
      const id = e ? e.id : newId();
      const photo = !e && form.querySelector('[data-receipt-input]')?.files?.[0];
      const r = e ? await doOp(gid, 'expense.edit', { id, ...data }) : await doOp(gid, 'expense.add', { id, ...data });
      if (r && photo) { toast(t('receipt_uploading')); await uploadReceipt(gid, id, photo); }
      return r ? true : false;
    },
  });
}

// ---------------------------------------------------------------------------
// Payment
// ---------------------------------------------------------------------------

export function paymentSheet(gid, p = null, preset = {}) {
  const d = derive(gid);
  const g = d.snap.group;
  const x = p || {
    from_id: preset.from_id || d.snap.me.member_id,
    to_id: preset.to_id || (g.mode === 'pool' ? POOL : activeMembers(d).find(m => m.id !== d.snap.me.member_id)?.id || POOL),
    amount: preset.amount || 0, date: g.today, method: 'transfer', note: '',
  };
  const treasurer = g.mode === 'pool' && g.treasurer_id ? d.memberById[g.treasurer_id] : null;
  openSheet({
    title: p ? t('edit') : t('add_payment'),
    body: `<form class="form">
      ${amountField(d, 'amount', x.amount)}
      <div class="row gap">
        <label class="field grow"><span>${t('from')}</span>${accountSelect(d, 'from_id', x.from_id)}</label>
        <label class="field grow"><span>${t('to')}</span>${accountSelect(d, 'to_id', x.to_id)}</label>
      </div>
      ${treasurer && !p ? `<p class="hint">🏦 ${t('treasurer')}: <b>${esc(treasurer.name)}</b></p>` : ''}
      <div class="row gap">
        <div class="field grow"><span>${t('method')}</span><div class="seg">${['transfer', 'cash', 'other'].map(m => `<label><input type="radio" name="method" value="${m}" ${m === x.method ? 'checked' : ''}><span>${t('m_' + m)}</span></label>`).join('')}</div></div>
        <label class="field"><span>${t('date')}</span><input type="date" name="date" required value="${esc(x.date)}"></label>
      </div>
      <label class="field"><span>${t('note')} <small class="muted">(${t('optional')})</small></span><input name="note" maxlength="300" value="${esc(x.note || '')}"></label>
      <button class="btn primary block lg" type="submit">${t('save')} 💸</button>
      ${p ? `<button class="btn danger-ghost block" type="button" data-del>🗑️ ${t('delete')}</button>` : ''}
    </form>`,
    onMount: (el, close) => {
      const del = el.querySelector('[data-del]');
      if (del) del.onclick = async () => {
        if (!(await confirmSheet(t('confirm_delete'), { danger: true, ok: t('delete') }))) return;
        close();
        doOp(gid, 'payment.remove', { id: p.id });
      };
    },
    onSubmit: async form => {
      const amount = readAmount(form, 'amount', d);
      if (!amount) return false;
      const data = { from_id: form.from_id.value, to_id: form.to_id.value, amount, date: form.date.value, method: form.method.value, note: form.note.value.trim() || undefined };
      const mine = data.from_id === d.snap.me.member_id;
      const r = p ? await doOp(gid, 'payment.edit', { id: p.id, ...data }) : await doOp(gid, 'payment.add', { id: newId(), ...data }, { ok: mine ? '🎉' : t('saved'), celebrate: mine });
      return r ? true : false;
    },
  });
}

// ---------------------------------------------------------------------------
// Needs
// ---------------------------------------------------------------------------

const NEED_EMOJI = ['🎁', '📺', '❄️', '🛋️', '☕', '🍳', '🎮', '🔊', '💡', '🧊', '🪑', '🧹', '📶', '🔥', '⛺', '🎱'];

export function needSheet(gid, n = null) {
  const d = derive(gid);
  const x = n || { title: '', emoji: '🎁', est_amount: 0, url: '', note: '' };
  openSheet({
    title: n ? t('edit') : t('propose'),
    body: `<form class="form">
      ${emojiField('emoji', x.emoji, NEED_EMOJI)}
      <label class="field"><span>${t('title')}</span><input name="title" required maxlength="80" value="${esc(x.title)}" placeholder="📺 …" autofocus></label>
      <label class="field"><span>${t('est_price')} <small class="muted">(${t('optional')})</small></span>
        <div class="amount-wrap"><input name="est" inputmode="decimal" dir="ltr" class="amount-input" value="${esc(inputAmount(x.est_amount, d.cur))}" placeholder="0"><span class="cur">${esc(d.cur)}</span></div></label>
      <p class="hint" data-each></p>
      <label class="field"><span>${t('link')} <small class="muted">(${t('optional')})</small></span><input name="url" type="url" maxlength="500" dir="ltr" value="${esc(x.url || '')}" placeholder="https://"></label>
      <label class="field"><span>${t('note')} <small class="muted">(${t('optional')})</small></span><input name="note" maxlength="300" value="${esc(x.note || '')}"></label>
      <button class="btn primary block lg" type="submit">${n ? t('save') : t('propose')} 🎯</button>
      ${n ? `<button class="btn danger-ghost block" type="button" data-del>🗑️ ${t('delete')}</button>` : ''}
    </form>`,
    onMount: (el, close) => {
      const form = el.querySelector('form');
      const each = () => {
        const v = toMinor(form.est.value || '0', d.cur) || 0;
        const n2 = activeMembers(d).length || 1;
        el.querySelector('[data-each]').innerHTML = v ? `${t('per_head')}: ${money(Math.round(v / n2), d.cur)}` : '';
      };
      form.est.oninput = each; each();
      bindEmojiFields(form);
      const del = el.querySelector('[data-del]');
      if (del) del.onclick = async () => {
        if (!(await confirmSheet(t('confirm_delete'), { danger: true, ok: t('delete') }))) return;
        close();
        doOp(gid, 'need.remove', { id: n.id });
      };
    },
    onSubmit: async form => {
      const est = form.est.value ? toMinor(form.est.value, d.cur) : 0;
      if (Number.isNaN(est)) { toast(errText('amount_invalid'), 'err'); return false; }
      const data = { title: form.title.value, emoji: form.emoji.value, est_amount: est || undefined, url: form.url.value || undefined, note: form.note.value || undefined };
      const r = n ? await doOp(gid, 'need.edit', { id: n.id, ...data }) : await doOp(gid, 'need.add', { id: newId(), ...data }, { ok: '🎯' });
      return r ? true : false;
    },
  });
}

export function buySheet(gid, n) {
  const d = derive(gid);
  const g = d.snap.group;
  const split = splitWidget(d, null);
  openSheet({
    title: `${n.emoji} ${n.title}`,
    body: `<form class="form">
      ${amountField(d, 'amount', n.est_amount)}
      <div class="row gap">
        <label class="field grow"><span>${t('paid_by')}</span>${accountSelect(d, 'paid_by', g.mode === 'pool' ? POOL : d.snap.me.member_id)}</label>
        <label class="field"><span>${t('date')}</span><input type="date" name="date" required value="${esc(g.today)}"></label>
      </div>
      ${split.html}
      <button class="btn primary block lg" type="submit">🛒 ${t('mark_bought')}</button>
    </form>`,
    onMount: el => split.mount(el, el.querySelector('form')),
    onSubmit: async form => {
      const amount = readAmount(form, 'amount', d);
      if (!amount) return false;
      let sp;
      try { sp = split.read(form, amount); } catch (code) { toast(errText(code), 'err'); return false; }
      const r = await doOp(gid, 'need.buy', { need_id: n.id, expense_id: newId(), amount, paid_by: form.paid_by.value, date: form.date.value, split: sp }, { ok: t('need_bought'), celebrate: true });
      return r ? true : false;
    },
  });
}

// ---------------------------------------------------------------------------
// Recurring bill (admin)
// ---------------------------------------------------------------------------

export function billSheet(gid, b = null) {
  const d = derive(gid);
  const g = d.snap.group;
  const x = b || { title: '', category: 'rent', amount: 0, unit_amount: 0, basis: 'period', every: 1, start_cycle: g.current_cycle, paid_by: POOL, split: { mode: 'all' }, variable: 0, active: 1 };
  const members = activeMembers(d);
  const someIds = x.split?.mode === 'members' ? x.split.ids : members.map(m => m.id);
  const cycles = Array.from({ length: 7 }, (_, i) => shiftCycle(g.current_cycle, i - 2));
  if (!cycles.includes(x.start_cycle)) cycles.unshift(x.start_cycle);
  openSheet({
    title: b ? t('edit') : t('add_bill'),
    body: `<form class="form">
      <div class="cat-picker">${categoriesOf(d.snap.group).map(c => `<label class="cat-opt ${c.k === x.category ? 'on' : ''}"><input type="radio" name="category" value="${c.k}" ${c.k === x.category ? 'checked' : ''}><span>${c.emoji}</span><small>${esc(catLabel(c))}</small></label>`).join('')}</div>
      <label class="field"><span>${t('title')}</span><input name="title" required maxlength="60" value="${esc(x.title)}" placeholder="${esc(catOf(d.snap.group, x.category).label)}"></label>
      ${amountField(d, 'amount', x.unit_amount ?? x.amount)}
      <div class="field"><span>${t('per')}</span><div class="seg">
        ${[['period', t('per_period')], ['month', t('per_month')], ['day', t('per_day')]].map(([v, l]) => `<label><input type="radio" name="basis" value="${v}" ${v === (x.basis || 'period') ? 'checked' : ''}><span>${l}</span></label>`).join('')}
      </div></div>
      <label class="check"><input type="checkbox" name="variable" ${x.variable ? 'checked' : ''}> ${t('variable')}</label>
      <p class="hint" data-bill-preview></p>
      <div class="row gap">
        <label class="field grow"><span>${t('every')}</span><select name="every">${[1, 2, 3, 6, 12].map(n => opt(n, n === 1 ? t('monthly') : t('every_n', { n }), n === x.every)).join('')}</select></label>
        <label class="field grow"><span>${t('start_from')}</span><select name="start_cycle">${cycles.map(c => opt(c, c, c === x.start_cycle)).join('')}</select></label>
      </div>
      <label class="field"><span>${t('paid_by')}</span>${accountSelect(d, 'paid_by', x.paid_by)}</label>
      <div class="field"><span>${t('split')}</span>
        <div class="seg"><label><input type="radio" name="smode" value="all" ${x.split?.mode !== 'members' ? 'checked' : ''}><span>${t('split_all')}</span></label>
        <label><input type="radio" name="smode" value="members" ${x.split?.mode === 'members' ? 'checked' : ''}><span>${t('split_some')}</span></label></div>
        <div class="split-pane" data-some ${x.split?.mode === 'members' ? '' : 'hidden'}>${members.map(m => `<label class="check"><input type="checkbox" name="some" value="${m.id}" ${someIds.includes(m.id) ? 'checked' : ''}>${avatar(m, 'sm')}${esc(m.name)}</label>`).join('')}</div>
      </div>
      ${b ? `<label class="check"><input type="checkbox" name="active" ${x.active ? 'checked' : ''}> ${t('active')}</label>` : ''}
      <button class="btn primary block lg" type="submit">${t('save')}</button>
      ${b ? `<button class="btn danger-ghost block" type="button" data-del>🗑️ ${t('delete')}</button>` : ''}
    </form>`,
    onMount: (el, close) => {
      const form = el.querySelector('form');
      form.addEventListener('change', e => {
        if (e.target.name === 'smode') el.querySelector('[data-some]').hidden = e.target.value !== 'members';
        if (e.target.name === 'category') {
          el.querySelectorAll('.cat-opt').forEach(o => o.classList.toggle('on', o.querySelector('input').checked));
          form.title.placeholder = catOf(d.snap.group, e.target.value).label;
        }
      });
      const preview = () => {
        const unit = toMinor(form.amount.value || '0', d.cur) || 0;
        const perMonth = monthlyEquivalent({ unit_amount: unit, amount: unit, basis: form.basis.value, every: Number(form.every.value) });
        const heads = Math.max(1, activeMembers(d).length);
        el.querySelector('[data-bill-preview]').innerHTML = unit ? t('per_each_month', { a: money(Math.round(perMonth / heads), d.cur) }) : '';
      };
      form.addEventListener('input', preview);
      form.addEventListener('change', preview);
      preview();
      const del = el.querySelector('[data-del]');
      if (del) del.onclick = async () => {
        if (!(await confirmSheet(t('confirm_delete'), { danger: true, ok: t('delete') }))) return;
        close();
        doOp(gid, 'bill.remove', { id: b.id });
      };
    },
    onSubmit: async form => {
      const amount = readAmount(form, 'amount', d);
      if (!amount) return false;
      const smode = form.smode.value;
      const ids = [...form.querySelectorAll('input[name=some]:checked')].map(i => i.value);
      if (smode === 'members' && !ids.length) { toast(errText('split_empty'), 'err'); return false; }
      const data = {
        title: form.title.value.trim() || catOf(d.snap.group, form.category.value).label, category: form.category.value, amount,
        every: Number(form.every.value), basis: form.basis.value, start_cycle: form.start_cycle.value, paid_by: form.paid_by.value,
        split: smode === 'members' ? { mode: 'members', ids } : { mode: 'all' },
        variable: form.variable.checked, active: b ? form.active.checked : true,
      };
      const r = b ? await doOp(gid, 'bill.edit', { id: b.id, ...data }) : await doOp(gid, 'bill.add', { id: newId(), ...data });
      return r ? true : false;
    },
  });
}

// ---------------------------------------------------------------------------
// Member (admin)
// ---------------------------------------------------------------------------

export function memberSheet(gid, m = null) {
  const d = derive(gid);
  const isOwner = d.snap.me.role === 'owner';
  const x = m || { name: '', emoji: '🙂', weight: 100, role: 'member', linked: false, status: 'active' };
  const canName = true;   // admins may rename anyone, account or not
  const canRole = m && m.linked && m.role !== 'owner' && (m.role !== 'admin' || isOwner) && m.status === 'active';
  openSheet({
    title: m ? `${m.emoji} ${m.name}` : t('add_member'),
    body: `<form class="form">
      ${!m ? `<p class="hint">${t('add_member_sub')}</p>` : `<p class="hint">${t('rename_hint')}</p>`}
      ${canName ? `<label class="field"><span>${t('name')}</span><input name="name" required maxlength="40" value="${esc(x.name)}" autofocus></label>
        ${emojiField('emoji', x.emoji)}` : ''}
      <label class="field"><span>${t('weight')}</span><select name="weight">${[50, 100, 150, 200, 300].concat(x.weight && ![50, 100, 150, 200, 300].includes(x.weight) ? [x.weight] : []).map(w => opt(w, String(w / 100), w === x.weight)).join('')}</select>
        <small class="muted">${t('weight_hint')}</small></label>
      ${canRole ? `<label class="field"><span>${t('role')}</span><select name="role">${opt('member', t('role_member'), x.role === 'member')}${opt('admin', t('role_admin'), x.role === 'admin')}</select></label>` : ''}
      <button class="btn primary block lg" type="submit">${t('save')}</button>
      ${m && isOwner && m.linked && m.role !== 'owner' && m.status === 'active' ? `<button class="btn ghost block" type="button" data-transfer>👑 ${t('act_group_transfer')} ${esc(m.name)}</button>` : ''}
      ${m && m.role !== 'owner' && m.status === 'active' && (m.role !== 'admin' || isOwner) ? `<button class="btn danger-ghost block" type="button" data-remove>🚪 ${t('delete')}</button>` : ''}
      ${m && m.status === 'left' ? `<button class="btn ghost block" type="button" data-restore>↩️ ${t('reopen')}</button>` : ''}
    </form>`,
    onMount: (el, close) => {
      const form = el.querySelector('form');
      bindEmojiFields(form);
      const on = (sel, fn) => { const b = el.querySelector(sel); if (b) b.onclick = fn; };
      on('[data-remove]', async () => { if (await confirmSheet(`${t('delete')} ${m.name}?`, { danger: true, ok: t('delete') })) { close(); doOp(gid, 'member.remove', { id: m.id }); } });
      on('[data-restore]', () => { close(); doOp(gid, 'member.restore', { id: m.id }); });
      on('[data-transfer]', async () => { if (await confirmSheet(`${t('act_group_transfer')} ${m.name}?`, { danger: true })) { close(); doOp(gid, 'group.transfer', { member_id: m.id }); } });
    },
    onSubmit: async form => {
      const data = { weight: Number(form.weight.value) };
      if (canName) { data.name = form.name.value; data.emoji = form.emoji?.value || '🙂'; }
      if (canRole) data.role = form.role.value;
      const r = m ? await doOp(gid, 'member.edit', { id: m.id, ...data }) : await doOp(gid, 'member.add', { id: newId(), ...data });
      return r ? true : false;
    },
  });
}

// ---------------------------------------------------------------------------
// Group settings (admin)
// ---------------------------------------------------------------------------

export function groupSettingsSheet(gid) {
  const d = derive(gid);
  const g = d.snap.group;
  const isOwner = d.snap.me.role === 'owner';
  openSheet({
    title: t('group_settings'),
    body: `<form class="form">
      <label class="field"><span>${t('group_name')}</span><input name="name" required maxlength="50" value="${esc(g.name)}"></label>
      <div class="field"><span>${t('period')}</span><div class="seg">
        <label><input type="radio" name="period" value="monthly" ${g.period !== 'once' ? 'checked' : ''}><span>📅 ${t('period_monthly')}</span></label>
        <label><input type="radio" name="period" value="once" ${g.period === 'once' ? 'checked' : ''}><span>✈️ ${t('period_once')}</span></label></div>
        <small class="muted">${g.period === 'once' ? t('period_once_s') : t('period_monthly_s')}</small></div>
      <div class="field"><span>${t('mode')}</span><div class="seg">
        <label><input type="radio" name="mode" value="pool" ${g.mode === 'pool' ? 'checked' : ''}><span>🏦 ${t('mode_pool')}</span></label>
        <label><input type="radio" name="mode" value="split" ${g.mode === 'split' ? 'checked' : ''}><span>🤝 ${t('mode_split')}</span></label></div></div>
      <label class="field"><span>🏦 ${t('treasurer')}</span><select name="treasurer_id">${opt('', '—', !g.treasurer_id)}${activeMembers(d).map(m => opt(m.id, `${m.emoji} ${m.name}`, m.id === g.treasurer_id)).join('')}</select></label>
      <div class="field"><span>${t('approval_mode')}</span><div class="seg">
        <label><input type="radio" name="approval" value="strict" ${g.approval === 'strict' ? 'checked' : ''}><span>🔒 ${t('approval_strict')}</span></label>
        <label><input type="radio" name="approval" value="trust" ${g.approval === 'trust' ? 'checked' : ''}><span>🤝 ${t('approval_trust')}</span></label></div></div>
      <label class="check"><input type="checkbox" name="join_approval" ${g.join_approval ? 'checked' : ''}> ${t('join_approval')}</label>
      <label class="field"><span>${t('cycle_day')}</span><select name="cycle_day">${Array.from({ length: 28 }, (_, i) => i + 1).map(n => opt(n, n === 1 ? t('cycle_1') : n === 27 ? t('cycle_27') : String(n), n === g.cycle_day)).join('')}</select></label>
      ${g.period === 'once' ? `<div class="field"><span>✈️ ${t('trip_dates')}</span><div class="row gap">
        <label class="field grow"><small>${t('trip_start')}</small><input type="date" name="trip_start" value="${esc(g.trip_start || '')}"></label>
        <label class="field grow"><small>${t('trip_end')}</small><input type="date" name="trip_end" value="${esc(g.trip_end || '')}"></label></div></div>` : ''}
      ${g.period !== 'once' && g.start_cycle ? `<label class="field"><span>📅 ${t('group_start')}</span>
        <select name="start_cycle">${startOptions(g.current_cycle, g.cycle_day, g.start_cycle, 24, 3)}</select>
        <small class="muted">${t('group_start_hint')}</small></label>` : ''}
      <button class="btn primary block lg" type="submit">${t('save')}</button>
      <button class="btn ghost block" type="button" data-cats>🏷️ ${t('categories')}</button>
      ${isOwner ? `<button class="btn danger-ghost block" type="button" data-delete>🗑️ ${t('delete_group')}</button>` : ''}
    </form>`,
    onMount: (el, close) => {
      el.querySelector('[data-cats]').onclick = () => { close(); categoriesSheet(gid); };
      const del = el.querySelector('[data-delete]');
      if (del) del.onclick = () => {
        close();
        openSheet({
          title: t('delete_group'),
          body: `<form class="form"><p>${t('type_name_to_delete')}: <b>${esc(g.name)}</b></p><input name="confirm" required autocomplete="off">
            <button class="btn danger block" type="submit">${t('delete_group')}</button></form>`,
          onSubmit: async form => {
            const r = await doOp(gid, 'group.delete', { confirm: form.confirm.value }, { reload: false });
            if (!r) return false;
            delete S.snaps[gid];
            location.assign('/');
          },
        });
      };
    },
    onSubmit: async form => {
      const r = await doOp(gid, 'group.edit', {
        name: form.name.value, mode: form.mode.value, approval: form.approval.value, join_approval: form.join_approval.checked,
        cycle_day: Number(form.cycle_day.value), treasurer_id: form.treasurer_id.value || null,
        period: form.querySelector('input[name=period]:checked')?.value || 'monthly',
        ...(form.trip_start ? { trip_start: form.trip_start.value || null, trip_end: form.trip_end.value || null } : {}),
      });
      if (!r) return false;
      // Moving the start is its own op: it can post or retire bill months.
      const sc = form.start_cycle;
      if (sc && sc.value !== g.start_cycle && g.period !== 'once') {
        const s = await doOp(gid, 'group.start', { start_cycle: sc.value }, { ok: t('group_start_moved') });
        if (!s) return false;
      }
      return true;
    },
  });
}

/** Add or drop the expense types this group uses. */
export function categoriesSheet(gid) {
  const d = derive(gid);
  let list = categoriesOf(d.snap.group).map(c => ({ ...c }));
  const render = () => list.map((c, i) => `<div class="li">
    <span class="av sm" style="background:${c.color}22">${c.emoji}</span>
    <span class="grow" dir="${dirOf(catLabel(c))}">${esc(catLabel(c))}</span>
    ${c.k === 'other' ? '' : `<button class="btn sm ghost" data-drop="${i}" aria-label="${esc(t('remove'))}">✕</button>`}
  </div>`).join('');

  openSheet({
    title: t('categories'),
    body: `<p class="muted">${t('categories_sub')}</p>
      <div class="card list" data-list>${render()}</div>
      <button class="btn ghost block" data-add>${t('new_type')}</button>
      <button class="btn primary block lg" data-save>${t('save')}</button>`,
    onMount: (el, close) => {
      const redraw = () => { el.querySelector('[data-list]').innerHTML = render(); };
      el.addEventListener('click', e => {
        const drop = e.target.closest('[data-drop]');
        if (drop) { list.splice(Number(drop.dataset.drop), 1); redraw(); }
      });
      el.querySelector('[data-add]').onclick = () => newTypeSheet(list, c => { list.push(c); redraw(); });
      el.querySelector('[data-save]').onclick = async () => {
        const untouched = JSON.stringify(list) === JSON.stringify(DEFAULT_CATEGORIES);
        const r = await doOp(gid, 'group.categories', { categories: untouched ? null : list });
        if (r) close();
      };
    },
  });
}

// ---------------------------------------------------------------------------
// One-line description of a pending request, for the approval inbox.
// ---------------------------------------------------------------------------

export function requestSummary(d, r) {
  const p = r.payload || {};
  const cur = d.cur;
  if (r.op.startsWith('payment')) {
    if (r.op === 'payment.withdraw') return `🏧 ${esc(who(d, p.to_id))} · ${money(p.amount, cur)}`;
    if (r.op === 'payment.remove') return `${esc(who(d, p.from_id))} · ${money(p.amount, cur)}`;
    const prev = r.op === 'payment.edit' ? d.snap.payments.find(x => x.id === p.id) : null;
    return `${esc(who(d, p.from_id))} ← ${esc(who(d, p.to_id))} · ${money(p.amount, cur)}${prev && prev.amount !== p.amount ? ` <s class="muted">${money(prev.amount, cur)}</s>` : ''}`;
  }
  if (r.op === 'need.buy') return `🎯 ${esc(p.title)} · ${money(p.amount, cur)}`;
  const prev = r.op === 'expense.edit' ? d.snap.expenses.find(x => x.id === p.id) : null;
  const who2 = p.paid_by ? ` · ${p.paid_by === POOL ? t('from_pool') : esc(who(d, p.paid_by))}` : '';
  return `${catOf(d.snap.group, p.category).emoji} ${esc(p.title || '')} · ${money(p.amount || 0, cur)}${prev && prev.amount !== p.amount ? ` <s class="muted">${money(prev.amount, cur)}</s>` : ''}${who2}`;
}

// ---------------------------------------------------------------------------
// Quick pay: a number pad and two chips. Logging a payment — the thing people
// do most — should take two taps, not a form. "More options" reopens the full
// sheet for the rare case (a different date, paying another member, a note).
// ---------------------------------------------------------------------------

export function quickPaySheet(gid, { from_id, to_id, amount = 0, received = false, withdraw = false } = {}) {
  const d = derive(gid);
  const g = d.snap.group;
  // Withdraw mode: cash leaves the pool to a member, capped at `amount`.
  const from = withdraw ? POOL : from_id || d.snap.me.member_id;
  const to = to_id || (g.mode === 'pool' ? POOL : d.snap.me.member_id);
  const due = Math.max(0, amount);
  const forOther = withdraw && to !== d.snap.me.member_id;
  const cur = d.cur;

  let buf = '';                       // what the pad has typed, as text
  let method = 'transfer';
  const parsed = () => (buf ? toMinor(buf, cur) || 0 : 0);

  const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '.', '0', '⌫'];
  const who = received ? (d.memberById[from]?.name || '') : '';

  openSheet({
    title: withdraw ? (forOther ? t('withdraw_for', { x: d.memberById[to]?.name || '' }) : t('withdraw_title')) : received ? t('received_from', { x: who }) : t('quick_pay'),
    body: `<div class="quickpay">
      <div class="pay-amount" data-amount dir="ltr">0</div>
      <div class="muted center small">${withdraw ? t('withdraw_avail', { a: money(due, cur) }) : to === POOL ? t('to_pool') : t('to_x', { x: esc(d.memberById[to]?.name || '') })}</div>
      ${withdraw ? `<div class="hint center small bad" data-over hidden>${t('err_withdraw_over')}</div>` : ''}
      ${due ? `<div class="chips center-chips">
        <button type="button" class="chip" data-quick="${due}">${t('full_amount')} · ${money(due, cur)}</button>
        <button type="button" class="chip" data-quick="${Math.round(due / 2)}">${t('half')}</button>
      </div>` : ''}
      <div class="seg pay-method">
        ${[['transfer', '🏦 ' + t('m_transfer')], ['cash', '💵 ' + t('m_cash')]].map(([v, l]) => `<label><input type="radio" name="method" value="${v}" ${v === method ? 'checked' : ''}><span>${l}</span></label>`).join('')}
      </div>
      <div class="keypad">${KEYS.map(k => `<button type="button" class="key ${k === '⌫' ? 'back' : ''}" data-key="${k}">${k}</button>`).join('')}</div>
      <button class="btn primary block lg" data-save disabled>${withdraw ? t('withdraw') + ' 🏧' : t('save') + ' 💸'}</button>
      ${withdraw ? '' : `<button class="btn ghost block sm" data-more>${t('more_options')}</button>`}
    </div>`,

    onMount: (el, close) => {
      const amountEl = el.querySelector('[data-amount]');
      const saveBtn = el.querySelector('[data-save]');
      const paint = () => {
        const v = parsed();
        const sym = getLang() === 'ar' ? (CURRENCIES[cur] || CURRENCIES.SAR).ar : cur;
        amountEl.innerHTML = `${esc(buf || '0')} <small>${esc(sym)}</small>`;
        amountEl.classList.toggle('lit', v > 0);
        const over = withdraw && v > due;
        if (withdraw) el.querySelector('[data-over]').hidden = !over;
        saveBtn.disabled = !(v > 0) || over;
      };

      el.querySelectorAll('[data-key]').forEach(b => b.onclick = () => {
        const k = b.dataset.key;
        if (k === '⌫') buf = buf.slice(0, -1);
        else if (k === '.') { if (!buf.includes('.')) buf = (buf || '0') + '.'; }
        else if (buf.split('.')[1]?.length >= 2) return;      // two decimals is plenty
        else if (buf.replace('.', '').length < 9) buf += k;
        play('tap');
        paint();
      });

      el.querySelectorAll('[data-quick]').forEach(b => b.onclick = () => {
        buf = String(fromMinorPlain(Number(b.dataset.quick), cur));
        play('chirp');
        paint();
      });

      el.querySelectorAll('input[name=method]').forEach(r => r.onchange = () => { method = r.value; });

      const more = el.querySelector('[data-more]');
      if (more) more.onclick = () => {
        close();
        paymentSheet(gid, null, { from_id: from, to_id: to, amount: parsed() || due });
      };

      saveBtn.onclick = async () => {
        const value = parsed();
        if (!(value > 0) || (withdraw && value > due)) return;
        saveBtn.disabled = true;
        const mine = from === d.snap.me.member_id;
        const r = withdraw
          ? await doOp(gid, 'payment.withdraw',
            { id: newId(), ...(forOther ? { member_id: to } : {}), amount: value, date: g.today, method },
            { ok: '🏧 ' + t('saved') })
          : await doOp(gid, 'payment.add',
            { id: newId(), from_id: from, to_id: to, amount: value, date: g.today, method },
            { ok: mine ? '🎉' : t('saved'), celebrate: mine });
        if (r) close(); else saveBtn.disabled = false;
      };

      paint();
    },
  });
}

/** Minor units → a plain "1234.5" string the pad can keep typing on. */
function fromMinorPlain(amount, cur) {
  const v = amount / 10 ** minorUnitsOf(cur);
  return Number.isInteger(v) ? String(v) : String(Number(v.toFixed(3)));
}

/** Small sheet to name a new expense type. */
export function newTypeSheet(existing, onAdd) {
  const EMOJI = ['📦', '🏖️', '🚗', '⛽', '🧺', '🍖', '🧊', '🪴', '🔌', '🛠️', '🎁', '📱', '🐑', '☕', '🎈', '🧯'];
  let pick = EMOJI[0];
  openSheet({
    title: t('new_type'),
    body: `<form class="form">
      ${emojiField('emoji', pick, EMOJI)}
      <label class="field"><span>${t('type_name')}</span><input name="label" required maxlength="30" autofocus></label>
      <button class="btn primary block" type="submit">${t('add')}</button>
    </form>`,
    onMount: el => bindEmojiFields(el),
    onSubmit: form => {
      const label = form.label.value.trim();
      if (!label) return false;
      onAdd({ k: newCategoryKey(), label, emoji: form.emoji.value || pick, color: PALETTE[existing.length % PALETTE.length] });
    },
  });
}

export { sharesOf, moneyText };


// ---------------------------------------------------------------------------
// Foreign amounts and receipt photos
// ---------------------------------------------------------------------------

/** What the expense form's amount comes to in the group currency (0 if not yet valid). */
function groupAmount(form, gcur) {
  const c = form.orig_currency.value;
  const orig = toMinor(form.amount.value || '', c);
  if (!(orig > 0)) return 0;
  if (c === gcur) return orig;
  const v = convertMinor(orig, c, form.fx_rate.value, gcur);
  return Number.isFinite(v) ? v : 0;
}

/** The camera / photo button. The file is read when the form is saved. */
export function receiptPicker(hint = '') {
  return `<label class="btn ghost block receipt-pick"><input type="file" accept="image/*" data-receipt-input hidden>
    <span>${t('add_receipt')}</span></label>${hint ? `<small class="muted block center">${hint}</small>` : ''}`;
}

const RECEIPT_MAX = 600 * 1024;

/** Phone photos are several MB: shrink to ≤1280 px JPEG before upload. */
async function shrink(file) {
  if (!/^image\//.test(file.type)) throw 'image_invalid';
  const bmp = await createImageBitmap(file).catch(() => { throw 'image_invalid'; });
  const scale = Math.min(1, 1280 / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * scale);
  c.height = Math.round(bmp.height * scale);
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  for (const q of [0.72, 0.6, 0.45]) {
    const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', q));
    if (blob && blob.size <= RECEIPT_MAX) return blob;
  }
  throw 'image_too_large';
}

const toBase64 = blob => new Promise((res, rej) => {
  const r = new FileReader();
  r.onload = () => res(String(r.result).split(',')[1]);
  r.onerror = rej;
  r.readAsDataURL(blob);
});

export async function uploadReceipt(gid, expenseId, file) {
  try {
    const blob = await shrink(file);
    return await doOp(gid, 'receipt.add', { id: newId(), expense_id: expenseId, mime: 'image/jpeg', data: await toBase64(blob) }, { silent: true });
  } catch (code) {
    if (typeof code === 'string') toast(errText(code), 'err');
    return null;
  }
}
