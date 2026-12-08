// A shareable statement of a group: who's share, who paid, who owes whom.
// As an image (drawn on a canvas, shared to WhatsApp or saved) or as a PDF
// (the phone's own print → "Save as PDF"). No libraries; colours come from
// the app's CSS variables so the active cat coat carries over.

import { t, getLang } from './i18n.js';
import { esc, moneyText, fdate, fcycle, dirOf } from './ui.js';
import { settleUp, todayIn, POOL } from './shared/money.js';
import { who } from './core.js';

/** Everything both formats show, already worded. */
export function statementData(d) {
  const g = d.snap.group;
  const whole = d.closed || d.once;                 // all-time vs this month
  const src = whole ? d.lifetime : d.summary;
  const rows = src.rows
    .filter(x => d.memberById[x.id].status === 'active' || x.charges || x.paid || x.closing)
    .map(x => ({ name: `${d.memberById[x.id].emoji} ${d.memberById[x.id].name}`, share: x.charges, paid: x.paid - x.received, balance: x.closing }));
  let transfers = d.transfers;
  if (whole) {
    const open = Object.fromEntries(Object.entries(d.lifetime.net).filter(([k, v]) => v && (k !== POOL || g.mode === 'split')));
    transfers = d.lifetime.outstanding ? settleUp(open) : [];
  }
  const period = whole
    ? (d.lifetime.first ? t('final_period', { a: fdate(d.lifetime.first), b: fdate(d.lifetime.last) }) : '')
    : fcycle(d.cycle, g.cycle_day);
  return {
    title: `${g.emoji} ${g.name}`,
    subtitle: [d.closed ? t('closed_banner', { d: fdate(todayIn(g.tz, new Date(g.closed_at)), { day: 'numeric', month: 'long', year: 'numeric' }) }) : t('statement_title'), period].filter(Boolean).join(' · '),
    total: src.total,
    cur: d.cur,
    rows,
    transfers: transfers.map(tr => ({ from: who(d, tr.from), to: who(d, tr.to), amount: tr.amount })),
    footer: t('st_footer', { d: fdate(todayIn(g.tz), { day: 'numeric', month: 'long', year: 'numeric' }) }),
  };
}

const css = name => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const signed = (v, cur) => (v < 0 ? '−' : v > 0 ? '+' : '') + moneyText(Math.abs(v), cur);

// ---------------------------------------------------------------------------
// Image
// ---------------------------------------------------------------------------

export async function statementPng(d) {
  const s = statementData(d);
  const rtl = getLang() === 'ar';
  const W = 1080, pad = 64, rowH = 76;
  const H = 360 + s.rows.length * rowH + (s.transfers.length ? 90 + s.transfers.length * 64 : 70) + 110;
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const x = c.getContext('2d');
  await document.fonts?.ready;
  const font = (w, px) => `${w} ${px}px Rubik, system-ui, sans-serif`;
  const col = { bg: css('--bg') || 'white', card: css('--card') || 'white', ink: css('--ink') || 'black', muted: css('--muted') || 'gray', brand: css('--brand') || 'orange', ok: css('--ok') || 'green', bad: css('--bad') || 'red', line: css('--line') || 'lightgray' };

  x.fillStyle = col.bg; x.fillRect(0, 0, W, H);
  x.fillStyle = col.card;
  x.beginPath(); x.roundRect ? x.roundRect(28, 28, W - 56, H - 56, 36) : x.rect(28, 28, W - 56, H - 56); x.fill();
  x.direction = rtl ? 'rtl' : 'ltr';
  // Names sit on the reading side; numbers line up on the far side in fixed columns.
  const nameAt = rtl ? [W - pad, 'right'] : [pad, 'left'];
  const numAt = i => (rtl ? [pad + i * 255, 'left'] : [W - pad - i * 255, 'right']);
  const text = (str, [at, align], y, f, color, dir) => {
    x.font = f; x.fillStyle = color; x.textAlign = align;
    x.direction = dir || (rtl ? 'rtl' : 'ltr');
    x.fillText(str, at, y);
    return x.measureText(str).width;
  };
  // Amounts always read left-to-right ("+1,250.50 ر.س"), whatever the language.
  const amount = (str, at, y, f, color) => text(str, at, y, f, color, 'ltr');
  // "Saad → MKT": laid out piece by piece so mixed Arabic/Latin names can't flip the arrow.
  const transfer = (from, to, y, f, color) => {
    const gap = 14, step = rtl ? -1 : 1;
    let at = nameAt[0];
    at += step * (text(from, [at, nameAt[1]], y, f, color, dirOf(from)) + gap);
    at += step * (text(rtl ? '←' : '→', [at, nameAt[1]], y, f, color) + gap);
    text(to, [at, nameAt[1]], y, f, color, dirOf(to));
  };

  text(s.title, nameAt, 120, font(800, 52), col.ink);
  text(s.subtitle, nameAt, 170, font(400, 30), col.muted);
  text(t('final_total'), nameAt, 240, font(500, 30), col.muted);
  amount(moneyText(s.total, s.cur), numAt(0), 240, font(800, 40), col.brand);

  // Table: member | share | paid | balance (balance on the outer edge).
  let y = 320;
  text(t('st_member'), nameAt, y, font(500, 26), col.muted);
  text(t('final_balance'), numAt(0), y, font(500, 26), col.muted);
  text(t('final_paid'), numAt(1), y, font(500, 26), col.muted);
  text(t('final_share'), numAt(2), y, font(500, 26), col.muted);
  for (const r of s.rows) {
    y += rowH;
    x.fillStyle = col.line; x.fillRect(pad, y - rowH + 22, W - pad * 2, 2);
    const name = r.name.length > 20 ? r.name.slice(0, 19) + '…' : r.name;
    text(name, nameAt, y, font(500, 32), col.ink);
    amount(moneyText(r.share, s.cur), numAt(2), y, font(400, 28), col.ink);
    amount(moneyText(r.paid, s.cur), numAt(1), y, font(400, 28), col.ink);
    amount(signed(r.balance, s.cur), numAt(0), y, font(700, 30), r.balance < 0 ? col.bad : r.balance > 0 ? col.ok : col.ink);
  }

  y += 90;
  if (s.transfers.length) {
    text(`🤝 ${t('final_left')}`, nameAt, y, font(700, 32), col.ink);
    for (const tr of s.transfers) {
      y += 64;
      transfer(tr.from, tr.to, y, font(500, 30), col.ink);
      amount(moneyText(tr.amount, s.cur), numAt(0), y, font(700, 30), col.ink);
    }
  } else text(t('final_all_settled'), nameAt, y, font(700, 32), col.ok);

  text(s.footer, [W / 2, 'center'], H - 70, font(400, 24), col.muted);
  return new Promise(res => c.toBlob(res, 'image/png'));
}

export async function shareImage(d) {
  const blob = await statementPng(d);
  const name = `qtatie-${d.snap.group.name.replace(/[^\p{L}\p{N}]+/gu, '-')}.png`;
  const file = new File([blob], name, { type: 'image/png' });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    await navigator.share({ files: [file], title: d.snap.group.name });
    return;
  }
  const url = URL.createObjectURL(blob);
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

// ---------------------------------------------------------------------------
// PDF — a print-only copy of the statement; the phone saves it as PDF.
// ---------------------------------------------------------------------------

export function printStatement(d) {
  const s = statementData(d);
  document.getElementById('print-root')?.remove();
  const root = document.createElement('section');
  root.id = 'print-root';
  root.dir = getLang() === 'ar' ? 'rtl' : 'ltr';
  root.innerHTML = `<h1 dir="${dirOf(s.title)}">${esc(s.title)}</h1><p class="muted">${esc(s.subtitle)}</p>
    <p><b>${esc(t('final_total'))}:</b> ${esc(moneyText(s.total, s.cur))}</p>
    <table><thead><tr><th>${esc(t('st_member'))}</th><th>${esc(t('final_share'))}</th><th>${esc(t('final_paid'))}</th><th>${esc(t('final_balance'))}</th></tr></thead>
    <tbody>${s.rows.map(r => `<tr><td dir="${dirOf(r.name)}">${esc(r.name)}</td><td><bdi>${esc(moneyText(r.share, s.cur))}</bdi></td><td><bdi>${esc(moneyText(r.paid, s.cur))}</bdi></td><td dir="ltr">${esc(signed(r.balance, s.cur))}</td></tr>`).join('')}</tbody></table>
    ${s.transfers.length ? `<h2>${esc(t('final_left'))}</h2><ul>${s.transfers.map(tr => `<li><bdi>${esc(tr.from)}</bdi> ${getLang() === 'ar' ? '←' : '→'} <bdi>${esc(tr.to)}</bdi>: <b><bdi>${esc(moneyText(tr.amount, s.cur))}</bdi></b></li>`).join('')}</ul>` : `<p>${esc(t('final_all_settled'))}</p>`}
    <p class="muted">${esc(s.footer)}</p>`;
  document.body.appendChild(root);
  const done = () => { root.remove(); window.removeEventListener('afterprint', done); };
  window.addEventListener('afterprint', done);
  window.print();
}
