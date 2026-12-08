// UI helpers: escaping, money/date formatting, bottom sheets, toasts,
// confetti and the cat mascot. No framework — views return HTML strings and
// app.js wires events by delegation.

import { t, getLang } from './i18n.js';
import { CURRENCIES, shiftCycle, fromMinor, minorUnits } from './shared/money.js';
import { play } from './sound.js';
import { BUILT_IN as BUILT_IN_KEYS, catMeta as catMetaRaw } from './shared/categories.js';

export const $ = (s, el = document) => el.querySelector(s);
export const $$ = (s, el = document) => [...el.querySelectorAll(s)];

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ESC[c]);

/** Direction for user text that may be Arabic or English. */
export const dirOf = s => (/[؀-ۿ]/.test(s || '') ? 'rtl' : 'ltr');

// ---------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------

export function num(amount, cur = 'SAR') {
  const v = fromMinor(amount, cur);
  const whole = Number.isInteger(v);
  return new Intl.NumberFormat('en-US', {
    minimumFractionDigits: whole ? 0 : minorUnits(cur),
    maximumFractionDigits: minorUnits(cur),
  }).format(v);
}

/** Money as isolated HTML so bidi never scrambles "1,250 ر.س". */
export function money(amount, cur = 'SAR', cls = '') {
  const c = CURRENCIES[cur] || CURRENCIES.SAR;
  const n = num(Math.abs(amount), cur);
  const body = getLang() === 'ar' ? `${n} <small>${c.ar}</small>` : `<small>${c.en}</small> ${n}`;
  return `<bdi class="money ${cls}">${body}</bdi>`;
}

export function moneyText(amount, cur = 'SAR') {
  const c = CURRENCIES[cur] || CURRENCIES.SAR;
  const n = num(Math.abs(amount), cur);
  return getLang() === 'ar' ? `${n} ${c.ar}` : `${c.en} ${n}`;
}

/** Amount shown in an <input>: plain digits, no grouping. */
export const inputAmount = (amount, cur) => (amount ? String(fromMinor(amount, cur)) : '');

const locale = () => (getLang() === 'ar' ? 'ar-SA-u-ca-gregory-nu-latn' : 'en-GB');

export const hijriOn = () => { try { return localStorage.getItem('qtatie:hijri') === '1'; } catch { return false; } };
export const setHijri = on => { try { localStorage.setItem('qtatie:hijri', on ? '1' : '0'); } catch {} };

export function fdate(ymd, opts = { day: 'numeric', month: 'short' }) {
  if (!ymd) return '';
  const [y, m, d] = ymd.split('-').map(Number);
  const o = { ...opts, timeZone: 'UTC' };
  if (hijriOn()) o.calendar = 'islamic-umalqura';
  return new Intl.DateTimeFormat(locale(), o).format(new Date(Date.UTC(y, m - 1, d)));
}

/**
 * <option>s for "the group starts in": `back` cycles before `current` up to
 * `ahead` after, newest first, each named like the month header.
 */
export function startOptions(current, cycleDay, selected, back = 12, ahead = 3) {
  const out = [];
  for (let i = ahead; i >= -back; i--) {
    const c = shiftCycle(current, i);
    const tag = i === 0 ? ` · ${t('this_month')}` : '';
    out.push(`<option value="${c}" ${c === selected ? 'selected' : ''}>${esc(fcycle(c, cycleDay))}${tag}</option>`);
  }
  if (selected && !out.some(o => o.includes(`value="${selected}"`))) out.push(`<option value="${selected}" selected>${esc(fcycle(selected, cycleDay))}</option>`);
  return out.join('');
}

/** Cycle name. A cycle keyed by its start month is named after the month it ends in when it starts after the 1st. */
export function fcycle(cycle, cycleDay = 1) {
  const [y, m] = (cycleDay > 1 ? shiftCycle(cycle, 1) : cycle).split('-').map(Number);
  return new Intl.DateTimeFormat(locale(), { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(Date.UTC(y, m - 1, 1)));
}

export function ago(ms) {
  const s = Math.max(1, Math.round((Date.now() - ms) / 1000));
  const rtf = new Intl.RelativeTimeFormat(getLang() === 'ar' ? 'ar' : 'en', { numeric: 'auto' });
  if (s < 60) return rtf.format(-s, 'second');
  if (s < 3600) return rtf.format(-Math.round(s / 60), 'minute');
  if (s < 86400) return rtf.format(-Math.round(s / 3600), 'hour');
  return rtf.format(-Math.round(s / 86400), 'day');
}

// Categories come from the group (it may have added or removed some), with the
// built-in list as the fallback. Built-ins are translated; custom ones carry
// the label the group typed.
export { DEFAULT_CATEGORIES, PALETTE, BUILT_IN, categoriesOf, catMeta, newCategoryKey, normaliseCategories } from './shared/categories.js';

export function catLabel(c) {
  if (!c) return '';
  return BUILT_IN_KEYS.has(c.k) ? t('cat_' + c.k) : (c.label || '—');
}
export const catOf = (group, key) => {
  const c = catMetaRaw(group, key);
  return { ...c, label: catLabel(c) };
};
export const KIND_EMOJI = { istiraha: '🏕️', apartment: '🏠', office: '💼', family: '👨‍👩‍👧', trip: '✈️', project: '🧩', other: '✨' };
export const FACES = [
  '🙂', '😎', '🤠', '🧔', '👳', '🧕', '👩', '👴',
  '🦁', '🐯', '🐱', '🐈‍⬛', '🦊', '🐼', '🐻', '🐨',
  '🐦', '🦅', '🦜', '🐧', '🦉', '🐪', '🐎', '🦄',
  '☕', '🥛', '🍵', '🧃', '🍯', '🌙', '⭐', '🔥',
  '⚽', '🏀', '🎣', '🎸', '🚗', '✈️', '🌵', '👑',
];

/**
 * Emoji picker: a grid of suggestions plus a box the phone's own emoji
 * keyboard can type into — anything Unicode calls an emoji is accepted.
 * The chosen value lives in a hidden input, so forms read it as before.
 */
export function emojiField(name, value, list = FACES) {
  const preset = list.includes(value);
  return `<div class="emoji-field" data-emoji-field>
    <input type="hidden" name="${name}" value="${esc(value)}">
    <div class="faces">
      ${list.map(f => `<button type="button" class="face ${f === value ? 'on' : ''}" data-pick="${esc(f)}" aria-label="${esc(f)}">${f}</button>`).join('')}
      <label class="face custom ${!preset && value ? 'on' : ''}">
        <input type="text" class="emoji-input" maxlength="12" autocomplete="off" autocorrect="off" spellcheck="false"
          value="${!preset && value ? esc(value) : ''}" placeholder="➕" aria-label="${esc(t('emoji_any'))}">
      </label>
    </div>
    <small class="muted">${t('emoji_any')}</small>
  </div>`;
}

export function bindEmojiFields(root) {
  root.querySelectorAll('[data-emoji-field]').forEach(field => {
    const hidden = field.querySelector('input[type=hidden]');
    const custom = field.querySelector('.emoji-input');
    const tiles = [...field.querySelectorAll('.face')];
    const light = on => tiles.forEach(t2 => t2.classList.toggle('on', t2 === on));
    field.querySelectorAll('[data-pick]').forEach(b => b.onclick = () => {
      hidden.value = b.dataset.pick;
      custom.value = '';
      light(b);
    });
    custom.oninput = () => {
      const v = custom.value.trim();
      if (!v) return;
      hidden.value = v;
      light(custom.closest('.face'));
    };
  });
}

// ---------------------------------------------------------------------------
// Toast
// ---------------------------------------------------------------------------

let toastTimer;
export function toast(msg, kind = '') {
  const root = $('#toast-root');
  root.innerHTML = `<div class="toast ${kind}" role="status">${esc(msg)}</div>`;
  if (kind === 'err') play('sad');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { root.innerHTML = ''; }, 2600);
}

// ---------------------------------------------------------------------------
// Bottom sheet. `open({ title, body, onSubmit, onMount })` — the body is HTML;
// if it contains a <form>, submitting it calls onSubmit(form). Returning
// false keeps the sheet open (e.g. validation error).
// ---------------------------------------------------------------------------

let sheetStack = [];

export function openSheet({ title, body, onSubmit, onMount, wide = false }) {
  const root = $('#sheet-root');
  const el = document.createElement('div');
  el.className = 'sheet-wrap';
  el.innerHTML = `
    <div class="sheet-bg" data-close></div>
    <div class="sheet ${wide ? 'wide' : ''}" role="dialog" aria-modal="true" aria-label="${esc(title || '')}">
      <div class="sheet-grab"></div>
      <div class="sheet-head"><h2>${esc(title || '')}</h2><button class="icon-btn" data-close aria-label="${esc(t('cancel'))}">✕</button></div>
      <div class="sheet-body">${body}</div>
    </div>`;
  root.appendChild(el);
  sheetStack.push(el);
  document.body.classList.add('no-scroll');
  requestAnimationFrame(() => el.classList.add('in'));

  const close = () => closeSheet(el);
  el.addEventListener('click', e => { if (e.target.closest('[data-close]')) close(); });
  const form = el.querySelector('form');
  if (form && onSubmit) {
    form.addEventListener('submit', async e => {
      e.preventDefault();
      const btn = form.querySelector('[type=submit]');
      if (btn) btn.disabled = true;
      try {
        const keep = await onSubmit(form, close);
        if (keep !== false) close();
      } finally {
        if (btn) btn.disabled = false;
      }
    });
  }
  onMount && onMount(el, close);
  const first = el.querySelector('[autofocus]');
  if (first) setTimeout(() => first.focus(), 250);
  return { el, close };
}

export function closeSheet(el) {
  el = el || sheetStack[sheetStack.length - 1];
  if (!el) return;
  sheetStack = sheetStack.filter(x => x !== el);
  el.classList.remove('in');
  setTimeout(() => el.remove(), 220);
  if (!sheetStack.length) document.body.classList.remove('no-scroll');
}

export const closeAllSheets = () => [...sheetStack].forEach(closeSheet);

document.addEventListener('keydown', e => { if (e.key === 'Escape') closeSheet(); });

export function confirmSheet(message, { danger = false, ok = t('yes') } = {}) {
  return new Promise(resolve => {
    let done = false;
    const s = openSheet({
      title: '',
      body: `<p class="confirm-msg">${esc(message)}</p>
        <div class="row gap"><button class="btn ${danger ? 'danger' : 'primary'} grow" data-yes>${esc(ok)}</button>
        <button class="btn ghost grow" data-close>${esc(t('cancel'))}</button></div>`,
      onMount: el => {
        el.querySelector('[data-yes]').onclick = () => { done = true; resolve(true); s.close(); };
        new MutationObserver((_, obs) => { if (!el.isConnected) { obs.disconnect(); if (!done) resolve(false); } }).observe(el.parentNode, { childList: true });
      },
    });
  });
}

// ---------------------------------------------------------------------------
// Confetti — tiny canvas burst, respects reduced motion.
// ---------------------------------------------------------------------------

export function confetti() {
  play('happy');
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const c = $('#confetti');
  const ctx = c.getContext('2d');
  const W = (c.width = innerWidth * devicePixelRatio), H = (c.height = innerHeight * devicePixelRatio);
  c.style.display = 'block';
  const colors = ['#FF8A3D', '#FFC93C', '#22C55E', '#6366F1', '#EC4899', '#0EA5E9'];
  const parts = Array.from({ length: 140 }, () => ({
    x: W / 2 + (Math.random() - 0.5) * W * 0.3, y: H * 0.35,
    vx: (Math.random() - 0.5) * 22 * devicePixelRatio, vy: (-Math.random() * 22 - 6) * devicePixelRatio,
    s: (6 + Math.random() * 8) * devicePixelRatio, r: Math.random() * 6, vr: (Math.random() - 0.5) * 0.4,
    c: colors[(Math.random() * colors.length) | 0],
  }));
  let frame = 0;
  (function tick() {
    ctx.clearRect(0, 0, W, H);
    for (const p of parts) {
      p.vy += 0.8 * devicePixelRatio; p.vx *= 0.99; p.x += p.vx; p.y += p.vy; p.r += p.vr;
      ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.r); ctx.fillStyle = p.c;
      ctx.fillRect(-p.s / 2, -p.s / 4, p.s, p.s / 2); ctx.restore();
    }
    if (++frame < 110) requestAnimationFrame(tick);
    else { ctx.clearRect(0, 0, W, H); c.style.display = 'none'; }
  })();
  if (navigator.vibrate) navigator.vibrate(30);
}

// ---------------------------------------------------------------------------
// The cat. Moods: happy | ok | hungry | sleepy
// ---------------------------------------------------------------------------

export function cat(mood = 'ok', size = 96) {
  const eyes = {
    happy: '<path d="M38 60q7-9 14 0M68 60q7-9 14 0" class="stroke" stroke-width="4" fill="none" stroke-linecap="round"/>',
    ok: '<g class="blink"><ellipse cx="45" cy="60" rx="5.5" ry="7" class="ink"/><ellipse cx="75" cy="60" rx="5.5" ry="7" class="ink"/><circle cx="47" cy="57" r="2" fill="#fff"/><circle cx="77" cy="57" r="2" fill="#fff"/></g>',
    hungry: '<ellipse cx="45" cy="61" rx="8" ry="9" class="ink"/><ellipse cx="75" cy="61" rx="8" ry="9" class="ink"/><circle cx="48" cy="57" r="3.2" fill="#fff"/><circle cx="78" cy="57" r="3.2" fill="#fff"/><circle cx="43" cy="64" r="1.5" fill="#fff"/><circle cx="73" cy="64" r="1.5" fill="#fff"/><path d="M34 47l14 4M86 47l-14 4" class="stroke" stroke-width="3" stroke-linecap="round"/>',
    sleepy: '<path d="M38 62q7 5 14 0M68 62q7 5 14 0" class="stroke" stroke-width="4" fill="none" stroke-linecap="round"/>',
  }[mood] || '';
  const mouth = {
    happy: '<path d="M52 78q4 7 8 0q4 7 8 0" class="stroke" stroke-width="3" fill="#FF6B81" stroke-linejoin="round"/>',
    ok: '<path d="M53 77q3.5 4 7 0q3.5 4 7 0" class="stroke" stroke-width="3" fill="none" stroke-linecap="round"/>',
    hungry: '<ellipse cx="60" cy="80" rx="4.5" ry="5.5" class="ink"/>',
    sleepy: '<path d="M55 79h10" class="stroke" stroke-width="3" stroke-linecap="round"/>',
  }[mood] || '';
  const extra = mood === 'sleepy'
    ? '<text x="92" y="30" class="zz" font-size="16" font-weight="800">z</text><text x="102" y="18" class="zz d2" font-size="12" font-weight="800">z</text>'
    : mood === 'happy' ? '<circle cx="34" cy="72" r="6" fill="#FF8FA3" opacity=".55"/><circle cx="86" cy="72" r="6" fill="#FF8FA3" opacity=".55"/>' : '';
  return `<svg class="cat cat-${mood}" width="${size}" height="${size}" viewBox="0 0 120 120" aria-hidden="true">
    <path d="M22 50L26 12L52 32Z" class="fur"/><path d="M98 50L94 12L68 32Z" class="fur"/>
    <path d="M28 38L30 20L44 32Z" fill="#FFB3C1"/><path d="M92 38L90 20L76 32Z" fill="#FFB3C1"/>
    <ellipse cx="60" cy="66" rx="46" ry="40" class="fur"/>
    <path d="M60 30q-6 8 0 14q6-6 0-14" class="stripe"/><path d="M44 32q-2 8 4 12M76 32q2 8-4 12" class="stripe-l" stroke-width="4" fill="none" stroke-linecap="round"/>
    ${eyes}
    <path d="M56 70h8l-4 5z" fill="#FF6B81"/>
    ${mouth}
    <path d="M16 70l20 2M16 80l20-3M104 70l-20 2M104 80l-20-3" class="whisker" stroke-width="2" stroke-linecap="round"/>
    ${extra}
  </svg>`;
}

// ---------------------------------------------------------------------------
// Misc
// ---------------------------------------------------------------------------

export async function copyText(text) {
  try { await navigator.clipboard.writeText(text); toast(t('copied')); }
  catch { prompt('', text); }
}

export function whatsapp(text) {
  window.open('https://wa.me/?text=' + encodeURIComponent(text), '_blank', 'noopener');
}

export async function shareOrWhatsapp(text, url) {
  if (navigator.share) {
    try { await navigator.share({ text, url }); return; } catch (e) { if (e && e.name === 'AbortError') return; }
  }
  whatsapp(url ? `${text}\n${url}` : text);
}

export const avatar = (m, cls = '') => `<span class="av ${cls}" aria-hidden="true">${esc(m?.emoji || '🙂')}</span>`;
