// Home (my groups), create-group sheet, join-by-code sheet, settings.

import { S, ACTIONS, render, nav, loadMe, loadSnap, derive, showError, clearLocal, doOp, orderedGroups, moveGroup } from '../core.js';
import { api } from '../api.js';
import { t, getLang, setLang } from '../i18n.js';
import { esc, cat, money, openSheet, toast, KIND_EMOJI, FACES, copyText, confirmSheet, dirOf, catLabel, DEFAULT_CATEGORIES, PALETTE, newCategoryKey, emojiField, bindEmojiFields, startOptions, hijriOn, setHijri } from '../ui.js';
import { toMinor, CURRENCIES, monthlyEquivalent, cycleOf, todayIn, cycleIndex, shiftCycle } from '../shared/money.js';
import { newTypeSheet } from './forms.js';
import { COATS, getCoat, setCoat } from '../theme.js';
import { soundOn, setSound, play } from '../sound.js';
import { pushState, enablePush, disablePush, testPush } from '../push.js';

// ---------------------------------------------------------------------------
// Home
// ---------------------------------------------------------------------------

export function homeView() {
  const all = orderedGroups();
  // Completed groups (a finished trip or project) sit in their own section below.
  const list = all.filter(g => !g.closed_at);
  const done = all.filter(g => g.closed_at);
  const edit = !!S.homeEdit;
  const card = (g, i, list) => {
    const d = derive(g.id);
    let status = '<span class="pill soft">…</span>';
    if (g.closed_at) status = `<span class="pill fun">🏁 ${t('completed')}</span>`;
    else if (d && d.myRow) {
      const r = d.myRow;
      status = r.due ? `<span class="pill bad">${t('st_owes')} ${money(r.due, d.cur)}</span>`
        : r.credit ? `<span class="pill ok">${t('st_credit')} ${money(r.credit, d.cur)}</span>`
        : `<span class="pill ok">✓ ${t('all_clear')}</span>`;
    }
    const badge = d && d.isAdmin && d.approvalsCount ? `<span class="badge" title="${esc(t('pending_n', { n: d.approvalsCount }))}">${d.approvalsCount}</span>` : '';
    const inner = `<span class="g-emoji">${esc(g.emoji)}</span>
      <span class="grow"><span class="g-name" dir="${dirOf(g.name)}">${esc(g.name)}</span>
        <span class="muted small">${t('kind_' + g.kind)}${g.role !== 'member' ? ' · ' + t('role_' + g.role) : ''}</span></span>`;
    if (edit) return `<div class="group-card editing">${inner}
      <span class="g-tools">
        <button class="icon-btn sm" data-act="group-up" data-id="${g.id}" aria-label="${esc(t('move_up'))}" ${i === 0 ? 'disabled' : ''}>▲</button>
        <button class="icon-btn sm" data-act="group-down" data-id="${g.id}" aria-label="${esc(t('move_down'))}" ${i === list.length - 1 ? 'disabled' : ''}>▼</button>
        ${g.role === 'owner' ? `<button class="icon-btn sm danger" data-act="group-delete" data-id="${g.id}" aria-label="${esc(t('delete_group'))}">🗑️</button>` : ''}
      </span></div>`;
    return `<a class="group-card${g.closed_at ? ' closed' : ''}" href="/g/${g.id}" data-link>${inner}${g.closed_at ? '' : badge}${status}</a>`;
  };
  const cards = list.map((g, i) => card(g, i, list)).join('');
  const doneCards = done.map((g, i) => card(g, i, done)).join('');

  const pending = S.pendingJoins.map(j => `<div class="group-card dim"><span class="g-emoji">${esc(j.emoji)}</span>
    <span class="grow"><span class="g-name">${esc(j.name)}</span><span class="muted small">${t('waiting_approval')}</span></span></div>`).join('');

  const empty = !S.groups.length && !S.pendingJoins.length ? `
    <div class="empty">${cat('sleepy', 120)}<h2>${t('no_groups_t')}</h2><p class="muted">${t('no_groups_s')}</p></div>` : '';

  return `
  <main class="page">
    <header class="topbar">
      <div class="brand-sm cat-box" data-act="pet-cat" role="button" tabindex="0" aria-label="${esc(t('purr_hint'))}">${cat('happy', 34)}</div><div class="grow"></div>
      <a class="me-btn" href="/settings" data-link aria-label="${esc(t('settings'))}"><span class="av">${esc(S.me.emoji)}</span></a>
    </header>
    <div class="row between"><h1 class="page-title">${t('my_groups')}</h1>
      ${all.length ? `<button class="btn ghost sm" data-act="home-edit">${edit ? '✓ ' + t('done') : '↕ ' + t('arrange')}</button>` : ''}</div>
    ${S.offline ? `<div class="banner warn">${t('offline')}</div>` : ''}
    ${!S.me.has_recovery ? `<button class="banner warn block-btn" data-act="recovery-code">🔑 <b>${t('recovery_nudge_t')}</b> — ${t('recovery_create')} ›</button>` : ''}
    ${empty}
    <div class="group-list">${cards}${pending}</div>
    ${done.length ? `<details class="done-list" ${doneOpen() || edit || !list.length ? 'open' : ''}><summary class="sec-title done-title">🏁 ${t('completed_groups')} · <bdi>${done.length}</bdi></summary><div class="group-list">${doneCards}</div></details>` : ''}
    <div class="row gap wrap">
      <button class="btn primary grow lg" data-act="new-group">＋ ${t('new_group')}</button>
      <button class="btn ghost grow lg" data-act="join-code">🔑 ${t('join_code')}</button>
    </div>
  </main>`;
}

ACTIONS['home-edit'] = () => { S.homeEdit = !S.homeEdit; render(); };

// Completed groups stay folded away unless this device opened them last time.
const doneOpen = () => { try { return localStorage.getItem('qtatie:done-open') === '1'; } catch { return false; } };
document.addEventListener('toggle', e => {
  if (!e.target.matches?.('details.done-list')) return;
  try { localStorage.setItem('qtatie:done-open', e.target.open ? '1' : '0'); } catch {}
}, true);
ACTIONS['group-up'] = ds => { moveGroup(ds.id, -1); render(); };
ACTIONS['group-down'] = ds => { moveGroup(ds.id, 1); render(); };
ACTIONS['group-delete'] = ds => {
  const g = S.groups.find(x => x.id === ds.id);
  if (!g) return;
  openSheet({
    title: t('delete_group'),
    body: `<form class="form"><p>${t('type_name_to_delete')}: <b dir="${dirOf(g.name)}">${esc(g.name)}</b></p><input name="confirm" required autocomplete="off">
      <button class="btn danger block" type="submit">${t('delete_group')}</button></form>`,
    onSubmit: async form => {
      const r = await doOp(g.id, 'group.delete', { confirm: form.confirm.value }, { reload: false });
      if (!r) return false;
      delete S.snaps[g.id];
      S.homeEdit = false;
      await loadMe();
      render();
      return true;
    },
  });
};

export async function refreshHome() {
  await loadMe();
  await Promise.all(S.groups.filter(g => !S.snaps[g.id] || S.snaps[g.id].group.rev !== g.rev).map(g => loadSnap(g.id).catch(() => {})));
  render();
}

// ---------------------------------------------------------------------------
// Create a قطة: how many people, what it costs, how often, and which types.
// ---------------------------------------------------------------------------

const TEMPLATES = {
  istiraha: [['rent', 1, 'period'], ['electricity', 1, 'period', true], ['cleaning', 1, 'period'], ['internet', 1, 'period']],
  apartment: [['rent', 1, 'period'], ['electricity', 1, 'period', true], ['water', 1, 'period', true], ['internet', 1, 'period']],
  office: [['rent', 1, 'period'], ['internet', 1, 'period'], ['cleaning', 1, 'period'], ['groceries', 1, 'period']],
  family: [['groceries', 1, 'period'], ['electricity', 1, 'period', true], ['internet', 1, 'period']],
  trip: [],
  project: [],
  other: [],
};
// Trips and projects are one period from start to finish.
const ONCE_KINDS = new Set(['trip', 'project']);

const EVERY_OPTS = () => [[1, t('monthly')], [3, t('quarterly')], [6, t('half_yearly')], [12, t('yearly')]];
const BASIS_OPTS = () => [['period', t('per_period')], ['month', t('per_month')], ['day', t('per_day')]];

ACTIONS['new-group'] = () => {
  let kind = 'istiraha';
  let people = 4;
  let cats = DEFAULT_CATEGORIES.slice();
  let rows = TEMPLATES[kind].map(([k, every, basis, variable]) => ({ k, amount: '', every, basis, variable: !!variable }));
  let currency = 'SAR';

  const catOpts = sel => cats.map(c => `<option value="${c.k}" ${c.k === sel ? 'selected' : ''}>${c.emoji} ${esc(catLabel(c))}</option>`).join('');

  const rowHtml = (r, i) => `<div class="bill-card" data-row="${i}">
    <div class="row gap-sm">
      <select class="grow" data-f="k">${catOpts(r.k)}<option value="__new">${t('new_type')}</option></select>
      <button type="button" class="icon-btn sm" data-del-row="${i}" aria-label="${esc(t('remove'))}">✕</button>
    </div>
    <div class="row gap-sm wrap">
      <input class="amt-sm" data-f="amount" inputmode="decimal" dir="ltr" placeholder="0" value="${esc(r.amount)}" aria-label="${esc(t('amount'))}">
      <label class="inline-sel"><small>${t('per')}</small><select data-f="basis">${BASIS_OPTS().map(([v, l]) => `<option value="${v}" ${v === r.basis ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <label class="inline-sel"><small>${t('repeat_every')}</small><select data-f="every">${EVERY_OPTS().map(([v, l]) => `<option value="${v}" ${v === r.every ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
    </div>
    <label class="check sm"><input type="checkbox" data-f="variable" ${r.variable ? 'checked' : ''}> <small>${t('variable')}</small></label>
  </div>`;

  // Monthly-equivalent total ÷ heads — the number people actually care about.
  const perHead = () => {
    const monthly = rows.reduce((sum, r) => {
      const v = toMinor(r.amount || '0', currency) || 0;
      return sum + monthlyEquivalent({ unit_amount: v, amount: v, basis: r.basis, every: Number(r.every) });
    }, 0);
    return Math.round(monthly / Math.max(1, people));
  };

  openSheet({
    title: t('new_group'),
    body: `<form class="form">
      <div class="field"><span>${t('kind')}</span>
        <div class="chips" role="radiogroup">${Object.keys(KIND_EMOJI).map(k => `<button type="button" class="chip ${k === kind ? 'on' : ''}" data-kind="${k}">${KIND_EMOJI[k]} ${t('kind_' + k)}</button>`).join('')}</div></div>
      <label class="field"><span>${t('group_name')}</span><input name="name" required maxlength="50" placeholder="${esc(t('group_name_ph'))}" autofocus></label>

      <div class="field"><span>${t('people_count')}</span>
        <div class="stepper"><button type="button" data-people="-1" aria-label="minus">−</button>
          <b data-people-n>${people}</b>
          <button type="button" data-people="1" aria-label="plus">＋</button></div>
        <small class="muted">${t('people_hint')}</small></div>

      <div class="field" data-period-field><span>${t('period')}</span>
        <label class="option on"><input type="radio" name="period" value="monthly" checked><span class="grow"><b>📅 ${t('period_monthly')}</b><small class="muted block">${t('period_monthly_s')}</small></span></label>
        <label class="option"><input type="radio" name="period" value="once"><span class="grow"><b>✈️ ${t('period_once')}</b><small class="muted block">${t('period_once_s')}</small></span></label>
      </div>
      <div class="field"><span>${t('mode')}</span>
        <label class="option on"><input type="radio" name="mode" value="pool" checked><span class="grow"><b>🏦 ${t('mode_pool')}</b><small class="muted block">${t('mode_pool_s')}</small></span></label>
        <label class="option"><input type="radio" name="mode" value="split"><span class="grow"><b>🤝 ${t('mode_split')}</b><small class="muted block">${t('mode_split_s')}</small></span></label>
      </div>
      <div class="row gap">
        <label class="field grow" data-monthly-only><span>${t('cycle_day')}</span><select name="cycle_day">
          <option value="1">${t('cycle_1')}</option><option value="27">${t('cycle_27')}</option>
          ${Array.from({ length: 28 }, (_, i) => i + 1).filter(d => d !== 1 && d !== 27).map(d => `<option value="${d}">${d}</option>`).join('')}
        </select></label>
        <label class="field"><span>${t('currency')}</span><select name="currency">${Object.keys(CURRENCIES).map(c => `<option ${c === 'SAR' ? 'selected' : ''}>${c}</option>`).join('')}</select></label>
      </div>
      <label class="field" data-monthly-only><span>📅 ${t('group_start')}</span>
        <select name="start_cycle" data-cur="${cycleOf(todayIn(), 1)}">${startOptions(cycleOf(todayIn(), 1), 1, cycleOf(todayIn(), 1))}</select>
        <small class="muted">${t('group_start_hint')}</small></label>

      <div class="field" data-monthly-only><span>${t('starter_bills')}</span>
        <div class="bills-box" data-rows>${rows.map(rowHtml).join('')}</div>
        <button type="button" class="btn ghost block sm" data-add-row>${t('add_row')}</button>
      </div>
      <p class="hint" data-preview data-monthly-only></p>
      <button class="btn primary block lg" type="submit">${t('create')} 🐱</button>
    </form>`,

    onMount: (el) => {
      const form = el.querySelector('form');
      const box = el.querySelector('[data-rows]');

      const readRows = () => {
        box.querySelectorAll('[data-row]').forEach(node => {
          const r = rows[Number(node.dataset.row)];
          if (!r) return;
          r.k = node.querySelector('[data-f=k]').value;
          r.amount = node.querySelector('[data-f=amount]').value;
          r.basis = node.querySelector('[data-f=basis]').value;
          r.every = Number(node.querySelector('[data-f=every]').value);
          r.variable = node.querySelector('[data-f=variable]').checked;
        });
      };
      const preview = () => {
        const each = perHead();
        el.querySelector('[data-preview]').innerHTML = each ? `👥 ${t('per_each_month', { a: money(each, currency) })}` : '';
      };
      const redraw = () => { box.innerHTML = rows.map(rowHtml).join(''); preview(); };
      // One-off groups have no month day and no recurring bills.
      const setPeriod = p => {
        el.querySelectorAll('input[name=period]').forEach(x => { x.checked = x.value === p; x.closest('.option').classList.toggle('on', x.checked); });
        el.querySelectorAll('[data-monthly-only]').forEach(n => n.classList.toggle('hidden', p === 'once'));
      };
      const pickMode = m => el.querySelectorAll('input[name=mode]').forEach(x => { x.checked = x.value === m; x.closest('.option').classList.toggle('on', x.checked); });

      el.querySelectorAll('[data-kind]').forEach(b => b.onclick = () => {
        kind = b.dataset.kind;
        el.querySelectorAll('[data-kind]').forEach(x => x.classList.toggle('on', x === b));
        rows = TEMPLATES[kind].map(([k, every, basis, variable]) => ({ k, amount: '', every, basis, variable: !!variable }));
        redraw();
        setPeriod(ONCE_KINDS.has(kind) ? 'once' : 'monthly');
        if (ONCE_KINDS.has(kind)) pickMode('split');     // a trip: whoever paid is owed
      });

      el.querySelectorAll('[data-people]').forEach(b => b.onclick = () => {
        people = Math.min(50, Math.max(1, people + Number(b.dataset.people)));
        el.querySelector('[data-people-n]').textContent = people;
        readRows();
        preview();
      });

      el.querySelector('[data-add-row]').onclick = () => {
        readRows();
        rows.push({ k: 'other', amount: '', every: 1, basis: 'period', variable: false });
        redraw();
      };

      form.addEventListener('click', e => {
        const del = e.target.closest('[data-del-row]');
        if (!del) return;
        readRows();
        rows.splice(Number(del.dataset.delRow), 1);
        redraw();
      });

      form.addEventListener('input', () => { readRows(); preview(); });
      form.addEventListener('change', e => {
        if (e.target.name === 'currency') currency = e.target.value;
        if (e.target.name === 'mode') el.querySelectorAll('input[name=mode]').forEach(x => x.closest('.option').classList.toggle('on', x.checked));
        if (e.target.name === 'period') setPeriod(e.target.value);
        // A new month day can move "this month": keep the same offset from it.
        if (e.target.name === 'cycle_day') {
          const sel = form.start_cycle;
          const off = cycleIndex(sel.value) - cycleIndex(sel.dataset.cur || sel.value);
          const cur = cycleOf(todayIn(), Number(e.target.value));
          sel.innerHTML = startOptions(cur, Number(e.target.value), shiftCycle(cur, off));
          sel.dataset.cur = cur;
        }
        // "New type" inside a row's dropdown: name it, and it joins the list.
        if (e.target.dataset.f === 'k' && e.target.value === '__new') {
          const idx = Number(e.target.closest('[data-row]').dataset.row);
          e.target.value = rows[idx].k;
          readRows();
          newTypeSheet(cats, c => { cats = cats.concat([c]); rows[idx].k = c.k; redraw(); });
          return;
        }
        readRows();
        preview();
      });
      preview();
    },

    onSubmit: async form => {
      const cur = form.currency.value;
      const period = form.querySelector('input[name=period]:checked')?.value || 'monthly';
      const bills = period === 'once' ? [] : rows.map(r => {
        const amount = toMinor(r.amount || '0', cur);
        if (!amount || Number.isNaN(amount)) return null;
        const c = cats.find(x => x.k === r.k);
        return { title: catLabel(c), category: r.k, amount, every: Number(r.every), basis: r.basis, variable: !!r.variable };
      }).filter(Boolean);
      const seats = Array.from({ length: Math.max(0, people - 1) }, (_, i) => t('member_n', { n: i + 2 }));
      const untouched = cats.length === DEFAULT_CATEGORIES.length && cats.every((c, i) => c.k === DEFAULT_CATEGORIES[i].k);
      try {
        const r = await api.createGroup({
          name: form.name.value, kind, emoji: KIND_EMOJI[kind], currency: cur,
          cycle_day: Number(form.cycle_day.value), mode: form.mode.value, period,
          start_cycle: period === 'once' ? undefined : form.start_cycle.value,
          members: seats, bills, categories: untouched ? null : cats,
        });
        await loadMe();
        await loadSnap(r.id);
        nav(`/g/${r.id}/more`);
        toast('🎉');
      } catch (e) { showError(e); return false; }
    },
  });
};

ACTIONS['join-code'] = () => openSheet({
  title: t('join_code'),
  body: `<form class="form"><label class="field"><span>${t('enter_code')}</span>
    <input name="code" required maxlength="12" class="code-input" dir="ltr" autocapitalize="characters" placeholder="${t('code_ph')}" autofocus></label>
    <button class="btn primary block" type="submit">${t('join_title')}</button></form>`,
  onSubmit: form => { nav('/j/' + form.code.value.toUpperCase().replace(/[^0-9A-Z]/g, '')); },
});

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

export function settingsView() {
  const me = S.me;
  return `
  <main class="page">
    <header class="topbar"><a href="/" data-link class="icon-btn" aria-label="back">‹</a><h1 class="grow">${t('settings')}</h1></header>
    <form class="card form" id="profile-form">
      <div class="sec-title">${t('profile')}</div>
      <label class="field"><span>${t('name')}</span><input name="name" required maxlength="40" value="${esc(me.name)}"></label>
      <div class="field"><span>${t('emoji')}</span>${emojiField('emoji', me.emoji)}</div>
      <div class="field"><span>${t('language')}</span><div class="seg">
        <label><input type="radio" name="lang" value="ar" ${getLang() === 'ar' ? 'checked' : ''}><span>العربية</span></label>
        <label><input type="radio" name="lang" value="en" ${getLang() === 'en' ? 'checked' : ''}><span>English</span></label></div></div>
      <button class="btn primary block" type="submit">${t('save')}</button>
    </form>
    <section class="card" id="notif-card">
      <div class="sec-title">🔔 ${t('notif')}</div>
      <p class="muted small">${t('notif_sub')}</p>
      <div data-notif><div class="muted">…</div></div>
    </section>
    <section class="card">
      <div class="sec-title">🐾 ${t('appearance')}</div>
      <div class="field"><span>${t('coat')}</span>
        <div class="coats">${COATS.map(c => `<label class="coat-opt">
          <input type="radio" name="coat" value="${c.id}" ${c.id === getCoat() ? 'checked' : ''} data-act="pick-coat" data-id="${c.id}">
          <span class="face-mini">${c.emoji}</span>
          <span class="stripes">${c.swatch.map(x => `<i style="background:${x}"></i>`).join('')}</span>
          <small>${t('coat_' + c.id)}</small></label>`).join('')}</div>
        <small class="muted">${t('coat_sub')}</small></div>
      <div class="li"><span>🔊</span><span class="grow"><b>${t('sounds')}</b><br><small class="muted">${t('sounds_sub')}</small></span>
        <label class="switch"><input type="checkbox" data-act="toggle-sound" ${soundOn() ? 'checked' : ''}><span></span></label></div>
      <div class="li"><span>🌙</span><span class="grow"><b>${t('hijri')}</b><br><small class="muted">${t('hijri_sub')}</small></span>
        <label class="switch"><input type="checkbox" data-act="toggle-hijri" ${hijriOn() ? 'checked' : ''}><span></span></label></div>
    </section>
    <div class="card list">
      <button class="li btn-li" data-act="recovery-code">🔑 <span class="grow"><b>${t('recovery')}</b><br><small class="${me.has_recovery ? 'muted' : 'danger-text'}">${me.has_recovery ? t('recovery_ok') : t('recovery_missing')}</small></span><span class="chev">›</span></button>
      <button class="li btn-li" data-act="new-device">📱 <span class="grow">${t('new_device')}</span><span class="chev">›</span></button>
      <div class="li"><span>🔒</span><span class="grow"><b>${t('privacy')}</b><br><small class="muted">${t('privacy_s')}</small></span></div>
      <button class="li btn-li" data-act="logout">🚪 <span class="grow">${t('logout')}</span></button>
      <button class="li btn-li danger-text" data-act="delete-account">🗑️ <span class="grow">${t('delete_account')}</span></button>
    </div>
    <p class="center small muted">🐱 ${t('app')} · ${t('version')} ${t('app_version')}</p>
  </main>`;
}

async function drawNotif() {
  const box = document.querySelector('[data-notif]');
  if (!box) return;
  let st;
  try { st = await pushState(); } catch { st = 'unsupported'; }
  box.innerHTML = {
    on: `<p class="ok-ink">${t('notif_enabled')}</p><div class="row gap"><button class="btn ghost grow" data-act="notif-test">${t('notif_test')}</button><button class="btn ghost grow" data-act="notif-off">${t('notif_off')}</button></div>`,
    off: `<button class="btn primary block" data-act="notif-on">${t('notif_on')}</button>`,
    denied: `<p class="hint">${t('notif_denied')}</p>`,
    'ios-install': `<p class="hint">📲 ${t('notif_ios')}</p>`,
    unsupported: `<p class="hint">${t('notif_unsupported')}</p>`,
  }[st];
}
ACTIONS['notif-on'] = async () => {
  try { const st = await enablePush(); if (st === 'on') { toast(t('notif_enabled')); play('chirp'); } } catch (e) { showError(e); }
  drawNotif();
};
ACTIONS['notif-off'] = async () => { try { await disablePush(); toast(t('notif_disabled')); } catch (e) { showError(e); } drawNotif(); };
ACTIONS['notif-test'] = async () => { try { await testPush(); toast(t('notif_sent')); } catch (e) { showError(e); } };

export function bindSettings() {
  drawNotif();
  const form = document.getElementById('profile-form');
  if (!form) return;
  bindEmojiFields(form);
  form.onsubmit = async e => {
    e.preventDefault();
    try {
      const r = await api.saveMe({ name: form.name.value, emoji: form.emoji.value, lang: form.lang.value });
      S.me = r.user;
      setLang(r.user.lang);
      await loadMe();
      toast(t('saved'));
      render();
    } catch (err) { showError(err); }
  };
}

ACTIONS['pick-coat'] = ds => { setCoat(ds.id); play('chirp'); render(); };
ACTIONS['toggle-sound'] = (ds, el) => setSound(el.checked);
ACTIONS['toggle-hijri'] = (ds, el) => { setHijri(el.checked); render(); };

/** Accepts a permanent recovery code or a device-link code — people should
    not have to know which one they were given. */
ACTIONS['sign-in'] = () => openSheet({
  title: t('sign_in_title'),
  body: `<form class="form"><p class="muted">${t('sign_in_sub')}</p>
    <label class="field"><span>${t('enter_code')}</span>
      <input name="code" required maxlength="20" class="code-input" dir="ltr" autocapitalize="characters" autocomplete="one-time-code" placeholder="${t('code_ph')}" autofocus></label>
    <button class="btn primary block lg" type="submit">${t('sign_in_btn')}</button></form>`,
  onSubmit: async form => {
    const code = form.code.value.trim();
    try {
      // 12 characters is a permanent code, 8 is a device link. Try the likely
      // one first, then the other, so either works.
      const clean = code.toUpperCase().replace(/[^0-9A-Z]/g, '');
      if (clean.length === 12) await api.recover(code);
      else if (clean.length === 8) await api.link(code);
      else { await api.recover(code).catch(() => api.link(code)); }
      await loadMe();
      play('happy');
      toast('🎉');
      nav('/', { replace: true });
    } catch (e) { showError(e); return false; }
  },
});

ACTIONS['new-device'] = async () => {
  try {
    const { code } = await api.linkCode();
    openSheet({
      title: t('new_device'),
      body: `<p class="muted">${t('new_device_sub')}</p><div class="big-code" dir="ltr">${code.slice(0, 4)} ${code.slice(4)}</div>
        <button class="btn ghost block" data-copy="${code}">${t('copy')}</button>`,
      onMount: el => { el.querySelector('[data-copy]').onclick = () => copyText(code); },
    });
  } catch (e) { showError(e); }
};

ACTIONS['recovery-code'] = async () => {
  const first = !S.me.has_recovery;
  if (!first && !(await confirmSheet(t('recovery_new') + '?'))) return;
  try {
    const { code } = await api.recoveryCode();
    const pretty = code.replace(/(.{4})/g, '$1 ').trim();
    openSheet({
      title: t('recovery'),
      body: `<p class="muted">${t('recovery_sub')}</p>
        <div class="big-code" dir="ltr">${pretty}</div>
        <p class="hint">⚠️ ${t('recovery_saved')}</p>
        <button class="btn primary block" data-copy>${t('copy')}</button>`,
      onMount: el => { el.querySelector('[data-copy]').onclick = () => copyText(code); },
    });
    await loadMe();
    render();
  } catch (e) { showError(e); }
};

ACTIONS['logout'] = async () => {
  if (!(await confirmSheet(S.me.has_recovery ? t('logout_warn') : t('recovery_missing') + '\n\n' + t('logout_warn'), { danger: !S.me.has_recovery }))) return;
  await api.logout().catch(() => {});
  clearLocal();
  nav('/', { replace: true });
};

ACTIONS['delete-account'] = async () => {
  if (!(await confirmSheet(t('delete_account_warn'), { danger: true, ok: t('delete_account') }))) return;
  try { await api.deleteMe(); clearLocal(); nav('/', { replace: true }); }
  catch (e) { showError(e); }
};
