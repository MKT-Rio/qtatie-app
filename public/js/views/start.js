// Welcome (no account yet), join by invite, link a device, public statement.

import { S, ACTIONS, render, nav, loadMe, loadSnap, showError } from '../core.js';
import { api } from '../api.js';
import { t, getLang, setLang, errText } from '../i18n.js';
import { esc, cat, confirmSheet, FACES, KIND_EMOJI, money, fcycle, fdate, toast, dirOf, catOf, emojiField, bindEmojiFields } from '../ui.js';

let pickedFace = FACES[0];
let joinInfo = null;      // preview for /j/CODE
let joinClaim = null;     // member id the joiner claims to be
let publicData = null;

// ---------------------------------------------------------------------------
// Welcome
// ---------------------------------------------------------------------------

export function welcomeView() {
  const invite = S.route.name === 'join' && joinInfo ? `
    <div class="card invite-card">
      <div class="big-emoji">${esc(joinInfo.group.emoji)}</div>
      <div><div class="muted small">${t('invited_to')}</div><div class="h3">${esc(joinInfo.group.name)}</div>
      <div class="muted small">${t('members_n', { n: joinInfo.group.members })}</div></div>
    </div>` : '';
  return `
  <main class="welcome">
    <div class="top-right"><button class="chip" data-act="toggle-lang">${t('lang_toggle')}</button></div>
    <div class="hero">
      <div class="hero-cat cat-box" data-act="pet-cat" role="button" tabindex="0" aria-label="${esc(t('purr_hint'))}">${cat('happy', 132)}</div>
      <h1 class="brand">${t('app')}</h1>
      <p class="tagline">${t('tagline')}</p>
    </div>
    ${invite}
    <form class="card form" id="welcome-form">
      <h2>${t('welcome_title')}</h2>
      <p class="muted">${t('welcome_sub')}</p>
      <label class="field"><span>${t('your_name')}</span>
        <input name="name" required maxlength="40" autocomplete="nickname" placeholder="${esc(t('name_ph'))}" autofocus></label>
      <div class="field"><span>${t('pick_emoji')}</span>${emojiField('emoji', pickedFace)}</div>
      <button class="btn primary block" type="submit">${t('start')}</button>
    </form>
    <ul class="features">
      <li>${t('f1')}</li><li>${t('f2')}</li><li>${t('f3')}</li>
    </ul>
    <button class="btn ghost block lg" data-act="sign-in">🔑 ${t('have_account_btn')}</button>
  </main>`;
}

ACTIONS['pick-face'] = ds => { pickedFace = ds.f; document.querySelectorAll('.face').forEach(b => b.classList.toggle('on', b.dataset.f === ds.f)); };
ACTIONS['toggle-lang'] = async () => {
  setLang(getLang() === 'ar' ? 'en' : 'ar');
  if (S.me) { try { await api.saveMe({ name: S.me.name, emoji: S.me.emoji, lang: getLang() }); S.me.lang = getLang(); } catch {} }
  render();
};

export function bindWelcome() {
  const form = document.getElementById('welcome-form');
  if (!form) return;
  bindEmojiFields(form);
  form.onsubmit = async e => {
    e.preventDefault();
    const name = form.name.value.trim();
    if (!name) return;
    const btn = form.querySelector('[type=submit]');
    btn.disabled = true;
    try {
      await api.saveMe({ name, emoji: form.emoji.value || pickedFace, lang: getLang() });
      await loadMe();
      if (S.route.name === 'join') { render(); await refreshJoin(); }
      else nav('/', { replace: true });
    } catch (err) { showError(err); btn.disabled = false; }
  };
}

// ---------------------------------------------------------------------------
// Join
// ---------------------------------------------------------------------------

export async function refreshJoin() {
  try {
    joinInfo = await api.joinPreview(S.route.params.code);
    if (joinInfo.state === 'member') { nav('/g/' + joinInfo.group.id, { replace: true }); return; }
  } catch (e) {
    joinInfo = { error: e.code };
  }
  render();
}

export function joinView() {
  if (!joinInfo) return `<main class="page center-page">${cat('ok', 100)}</main>`;
  if (joinInfo.error) return `<main class="page center-page">${cat('hungry', 110)}<h2>${errText(joinInfo.error)}</h2><a class="btn primary" href="/" data-link>${t('my_groups')}</a></main>`;
  if (!S.me) return welcomeView();
  const g = joinInfo.group;
  if (joinInfo.state === 'pending') {
    return `<main class="page center-page">${cat('ok', 110)}<div class="big-emoji">${esc(g.emoji)}</div><h2>${esc(g.name)}</h2>
      <p class="muted">${t('request_sent')}</p><a class="btn primary" href="/" data-link>${t('my_groups')}</a></main>`;
  }
  if (g.closed) {
    return `<main class="page center-page">${cat('sleepy', 110)}<div class="big-emoji">${esc(g.emoji)}</div><h2 dir="${dirOf(g.name)}">${esc(g.name)}</h2>
      <p class="muted">🏁 ${t('join_closed')}</p><a class="btn primary" href="/" data-link>${t('my_groups')}</a></main>`;
  }
  const claimable = joinInfo.claimable || [];
  return `
  <main class="page">
    <header class="topbar"><a href="/" data-link class="icon-btn" aria-label="back">‹</a><div class="grow"></div></header>
    <div class="center"><div class="big-emoji xl">${esc(g.emoji)}</div><h1>${esc(g.name)}</h1>
      <p class="muted">${t('members_n', { n: g.members })} · ${t('kind_' + (g.kind || 'other'))}</p></div>
    <div class="card">
      <button class="option ${!joinClaim ? 'on' : ''}" data-act="join-claim" data-id="">
        <span class="av">${esc(S.me.emoji)}</span><span class="grow">${t('join_as_new')} — <b>${esc(S.me.name)}</b></span><span class="radio"></span></button>
      ${claimable.length ? `<div class="sec-title">${t('im_already')}</div>
        <div class="claim-list">${claimable.map(m => `<button class="option ${joinClaim === m.id ? 'on' : ''}" data-act="join-claim" data-id="${m.id}">
          <span class="av">${esc(m.emoji)}</span><span class="grow" dir="${dirOf(m.name)}">${esc(m.name)}</span><span class="radio"></span></button>`).join('')}</div>` : ''}
    </div>
    <button class="btn primary block lg" data-act="join-send">${g.join_approval || joinClaim ? t('send_request') : t('join_now')}</button>
  </main>`;
}

ACTIONS['join-claim'] = ds => { joinClaim = ds.id || null; render(); };
ACTIONS['join-send'] = async (ds, el) => {
  el.disabled = true;
  try {
    const r = await api.join(S.route.params.code, joinClaim ? { claim_id: joinClaim } : {});
    await loadMe();
    if (r.state === 'member') { await loadSnap(r.group_id); nav('/g/' + r.group_id, { replace: true }); toast('🎉'); }
    else { joinInfo.state = 'pending'; toast(t('request_sent')); render(); }
  } catch (e) { showError(e); el.disabled = false; }
};

export function resetJoin() { joinInfo = null; joinClaim = null; }

// ---------------------------------------------------------------------------
// Tap-to-sign-in (/r/CODE and /l/CODE)
// ---------------------------------------------------------------------------

let signinError = null;

export function signinView() {
  if (signinError) {
    return `<main class="page center-page">${cat('hungry', 110)}
      <h2>${errText(signinError)}</h2>
      <p class="muted">${t('sign_in_sub')}</p>
      <button class="btn primary" data-act="sign-in">🔑 ${t('sign_in_btn')}</button></main>`;
  }
  return `<main class="page center-page">${cat('ok', 110)}<h2>${t('signing_in')}</h2></main>`;
}

export async function doSignin() {
  signinError = null;
  const { code, kind } = S.route.params;
  // Already signed in: ask before switching accounts.
  if (S.me && !(await confirmSheet(t('signin_switch', { x: S.me.name }), { danger: true, ok: t('sign_in_btn') }))) {
    nav('/', { replace: true });
    return;
  }
  try {
    if (kind === 'recover') await api.recover(code);
    else await api.link(code);
    await loadMe();
    nav('/', { replace: true });
    toast('🎉');
  } catch (e) {
    signinError = e.code || 'server_error';
    render();
  }
}

export function resetSignin() { signinError = null; }

// ---------------------------------------------------------------------------
// Link a device
// ---------------------------------------------------------------------------

export function linkView() {
  return `
  <main class="page">
    <header class="topbar"><a href="/" data-link class="icon-btn" aria-label="back">‹</a><h1 class="grow">${t('link_title')}</h1></header>
    <div class="center">${cat('ok', 96)}</div>
    <form class="card form" id="link-form">
      <p class="muted">${t('link_sub')}</p>
      <label class="field"><span>${t('enter_code')}</span>
        <input name="code" required maxlength="12" autocomplete="one-time-code" autocapitalize="characters" class="code-input" placeholder="${t('code_ph')}" dir="ltr" autofocus></label>
      <button class="btn primary block" type="submit">${t('link_btn')}</button>
    </form>
  </main>`;
}

export function bindLink() {
  const form = document.getElementById('link-form');
  if (!form) return;
  form.onsubmit = async e => {
    e.preventDefault();
    try {
      await api.link(form.code.value);
      await loadMe();
      toast('🎉');
      nav('/', { replace: true });
    } catch (err) { showError(err); }
  };
}

// ---------------------------------------------------------------------------
// Public read-only statement
// ---------------------------------------------------------------------------

export async function loadPublic() {
  try { publicData = await api.publicView(S.route.params.token); }
  catch (e) { publicData = { error: e.code }; }
  render();
}

export function publicView() {
  const p = publicData;
  if (!p) return `<main class="page center-page">${cat('ok', 100)}</main>`;
  if (p.error) return `<main class="page center-page">${cat('sleepy', 110)}<h2>${errText('group_not_found')}</h2></main>`;
  const cur = p.group.currency;
  const pct = p.target ? Math.min(100, Math.round((p.collected / p.target) * 100)) : 100;
  return `
  <main class="page">
    <div class="top-right"><button class="chip" data-act="toggle-lang">${t('lang_toggle')}</button></div>
    <div class="center"><div class="big-emoji xl">${esc(p.group.emoji)}</div><h1>${esc(p.group.name)}</h1>
      ${p.group.period === 'once' ? '' : `<p class="muted">${fcycle(p.group.cycle, p.group.cycle_day)} · ${fdate(p.group.range.start)} – ${fdate(p.group.range.end)}</p>`}
      <span class="chip soft">👀 ${t('public_note')}</span></div>
    <section class="card">
      <div class="stat-row"><div><div class="muted small">${t('total')}</div><div class="h2">${money(p.total, cur)}</div></div>
      ${p.group.mode === 'pool' ? `<div><div class="muted small">${p.poolCash < 0 ? t('pool_short') : t('in_pool')}</div>
        <div class="h2 ${p.poolCash < 0 ? 'neg' : ''}">${p.poolCash < 0 ? '−' : ''}${money(p.poolCash, cur)}</div></div>` : ''}</div>
      <div class="progress"><i style="width:${pct}%"></i></div>
      <div class="muted small">${t('collected_of', { a: money(p.collected, cur), b: money(p.target, cur) })}</div>
    </section>
    <section class="card list">
      ${p.rows.map(r => `<div class="li"><span class="av">${esc(r.emoji)}</span><span class="grow" dir="${dirOf(r.name)}">${esc(r.name)}</span>${statusChip(r, cur)}</div>`).join('')}
    </section>
    ${p.needs.length ? `<section class="card list"><div class="sec-title">🎯 ${t('tab_needs')}</div>
      ${p.needs.map(n => `<div class="li"><span class="av">${esc(n.emoji)}</span><span class="grow">${esc(n.title)}</span>${n.est_amount ? money(n.est_amount, cur, 'muted') : ''}</div>`).join('')}</section>` : ''}
    ${p.expenses.length ? `<section class="card list"><div class="sec-title">${t('month_spend')}</div>
      ${p.expenses.map(e => `<div class="li"><span class="av sm">${catOf(p.group, e.category).emoji}</span><span class="grow">${esc(e.title)}</span>${money(e.amount, cur)}</div>`).join('')}</section>` : ''}
    <p class="center small muted">🐱 ${t('app')}</p>
  </main>`;
}

export function statusChip(r, cur, self = false) {
  if (r.status === 'none') return `<span class="pill soft">${t('st_none')}</span>`;
  if (r.status === 'credit') return `<span class="pill ok">${t('st_credit')} ${money(r.credit, cur)}</span>`;
  if (r.status === 'settled') return `<span class="pill ok">✓ ${t('st_settled')}</span>`;
  if (r.status === 'partial') return `<span class="pill warn">${t('st_partial')} ${money(r.due, cur)}</span>`;
  return `<span class="pill bad">${self ? t('st_owes') : t('st_owes_3')} ${money(r.due, cur)}</span>`;
}

export { KIND_EMOJI };
