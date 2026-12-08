// Daily push reminders, run by the cron trigger (09:00 Riyadh).
//
// For each open monthly group, members who still owe hear about it on the
// first day of the cycle ("your share is …") and every 7 days after while it
// stays unpaid. Trips and completed groups get no automatic reminders — an
// admin taps "Remind" instead. push_log makes each reminder fire once.

import { todayIn, cycleOf, cycleRange, cycleSummary } from '../../public/js/shared/money.js';
import { ensureBillsPosted } from './groups.js';
import { notifyUsers, pushText, fmtMoney } from './push.js';

const parse = s => { try { return JSON.parse(s); } catch { return null; } };
const DAY = 86400000;

export async function dailyReminders(env) {
  const { results: groups } = await env.DB.prepare(
    `SELECT g.* FROM groups g
      WHERE g.deleted_at IS NULL AND g.closed_at IS NULL AND COALESCE(g.period, 'monthly') = 'monthly'
        AND EXISTS (SELECT 1 FROM members m JOIN push_subs s ON s.user_id = m.user_id
                     WHERE m.group_id = g.id AND m.status = 'active' AND s.fails < 3)`
  ).all();

  let sent = 0;
  for (const g of groups) {
    const today = todayIn(g.tz);
    const cycle = cycleOf(today, g.cycle_day);
    const start = cycleRange(cycle, g.cycle_day).start;
    const day = Math.round((Date.parse(today) - Date.parse(start)) / DAY);
    if (day < 0 || day % 7 !== 0 || day > 21) continue;

    const { results: members } = await env.DB.prepare('SELECT * FROM members WHERE group_id = ? ORDER BY joined_at').bind(g.id).all();
    g.categories = parse(g.categories);
    await ensureBillsPosted(env, g, members);         // the new month's bills, before counting
    const [e, p] = await env.DB.batch([
      env.DB.prepare('SELECT amount, paid_by, split, cycle FROM expenses WHERE group_id = ? AND deleted_at IS NULL').bind(g.id),
      env.DB.prepare('SELECT from_id, to_id, amount, cycle FROM payments WHERE group_id = ? AND deleted_at IS NULL').bind(g.id),
    ]);
    const s = cycleSummary({ members, expenses: e.results.map(x => ({ ...x, split: parse(x.split) })), payments: p.results }, cycle);

    // First day of the month: admins get a nudge to send the month's summary.
    if (day === 0) {
      const admins = members.filter(m => m.status === 'active' && m.user_id && (m.role === 'owner' || m.role === 'admin')).map(m => m.user_id);
      if (admins.length) sent += await notifyUsers(env, admins, g.id, `summary:${cycle}`, lang => ({
        title: `${g.emoji} ${g.name}`,
        body: pushText(lang, 'month_summary'),
        url: `/g/${g.id}`,
      }));
    }

    for (const m of members) {
      if (m.status !== 'active' || !m.user_id) continue;
      const due = s.byId[m.id]?.due || 0;
      if (!due) continue;
      const key = day === 0 ? 'due_start' : 'due_left';
      sent += await notifyUsers(env, [m.user_id], g.id, `${key}:${today}`, lang => ({
        title: `${g.emoji} ${g.name}`,
        body: pushText(lang, key, { a: fmtMoney(due, g.currency, lang) }),
        url: `/g/${g.id}`,
      }));
    }
  }
  return sent;
}
