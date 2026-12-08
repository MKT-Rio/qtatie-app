// Home (my groups), create-group sheet, join-by-code sheet, settings.

import { S, ACTIONS, render, nav, loadMe, loadSnap, derive, showError, clearLocal } from '../core.js';
import { api } from '../api.js';
import { t, getLang, setLang } from '../i18n.js';
import { esc, cat, money, openSheet, toast, KIND_EMOJI, FACES, copyText, confirmSheet, dirOf, catLabel, DEFAULT_CATEGORIES, PALETTE, newCategoryKey, emojiField, bindEmojiFields } from '../ui.js';
import { toMinor, CURRENCIES, monthlyEquivalent } from '../shared/money.js';
import { newTypeSheet } from './forms.js';
import { COATS, getCoat, setCoat } from '../theme.js';
import { soundOn, setSound, play } from '../sound.js';

// ---------------------------------------------------------------------------
// Home
// ---------------------------------------------------------------------------

export function homeView() {
  const cards = S.groups.map(g => {
    const d = derive(g.id);
    let status = '<span class="pill soft">…</span>';
    if (d && d.myRow) {
      const r = d.myRow;
      status = r.due ? `<span class="pill bad">${t('st_owes')} ${money(r.due, d.cur)}</span>`
        : r.credit ? `<span class="pill ok">${t('st_credit')} ${money(r.credit, d.cur)}</span>`
        : `<span class="pill ok">✓ ${t('all_clear')}</span>`;
    }
    const badge = d && d.isAdmin && d.approvalsCount ? `<span class="badge" title="${esc(t('pending_n', { n: d.approvalsCount }))}">${d.approvalsCount}</span>` : '';
    return `<a class="group-card" href="/g/${g.id}" data-link>
      <span class="g-emoji">${esc(g.emoji)}</span>
      <span class="grow"><span class="g-name" dir="${dirOf(g.name)}">${esc(g.name)}</span>
        <span class="muted small">${t('kind_' + g.kind)}${g.role !== 'member' ? ' · ' + t('role_' + g.role) : ''}</span></span>
      ${badge}${status}</a>`;
  }).join('');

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
    <h1 class="page-title">${t('my_groups')}</h1>
    ${S.offline ? `<div class="banner warn">${t('offline')}</div>` : ''}
    ${empty}
    <div class="group-list">${cards}${pending}</div>
    <div class="row gap wrap">
      <button class="btn primary grow lg" data-act="new-group">＋ ${t('new_group')}</button>
      <button class="btn ghost grow lg" data-act="join-code">🔑 ${t('join_code')}</button>
    </div>
  </main>`;
}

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
  other: [],
};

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

      <div class="field"><span>${t('mode')}</span>
        <label class="option on"><input type="radio" name="mode" value="pool" checked><span class="grow"><b>🏦 ${t('mode_pool')}</b><small class="muted block">${t('mode_pool_s')}</small></span></label>
        <label class="option"><input type="radio" name="mode" value="split"><span class="grow"><b>🤝 ${t('mode_split')}</b><small class="muted block">${t('mode_split_s')}</small></span></label>
      </div>
      <div class="row gap">
        <label class="field grow"><span>${t('cycle_day')}</span><select name="cycle_day">
          <option value="1">${t('cycle_1')}</option><option value="27">${t('cycle_27')}</option>
          ${Array.from({ length: 28 }, (_, i) => i + 1).filter(d => d !== 1 && d !== 27).map(d => `<option value="${d}">${d}</option>`).join('')}
        </select></label>
        <label class="field"><span>${t('currency')}</span><select name="currency">${Object.keys(CURRENCIES).map(c => `<option ${c === 'SAR' ? 'selected' : ''}>${c}</option>`).join('')}</select></label>
      </div>

      <div class="field"><span>${t('starter_bills')}</span>
        <div class="bills-box" data-rows>${rows.map(rowHtml).join('')}</div>
        <button type="button" class="btn ghost block sm" data-add-row>${t('add_row')}</button>
      </div>
      <p class="hint" data-preview></p>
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

      el.querySelectorAll('[data-kind]').forEach(b => b.onclick = () => {
        kind = b.dataset.kind;
        el.querySelectorAll('[data-kind]').forEach(x => x.classList.toggle('on', x === b));
        rows = TEMPLATES[kind].map(([k, every, basis, variable]) => ({ k, amount: '', every, basis, variable: !!variable }));
        redraw();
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
      const bills = rows.map(r => {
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
          cycle_day: Number(form.cycle_day.value), mode: form.mode.value,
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

export function bindSettings() {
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
