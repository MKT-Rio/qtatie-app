// No-signup accounts: a name + a device session. Extra devices sign in with a
// short one-time code. Lost phones are recovered by re-joining a group and
// claiming your old name — an admin approves (see join flow in groups.js).

import { json, bad, forbidden, newId, humanCode, token, sha256, now, str, emoji, oneOf } from './util.js';

const COOKIE = 'qtatie_sid';
const SESSION_DAYS = 400;               // browsers cap cookie lifetime at 400 days
const TOUCH_EVERY = 24 * 3600 * 1000;   // refresh last_seen at most daily — saves D1 writes
const LINK_TTL = 60 * 60 * 1000;   // an hour: people send the code and get to it later

function readCookie(request, name) {
  const h = request.headers.get('Cookie') || '';
  for (const part of h.split(/;\s*/)) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i) === name) return decodeURIComponent(part.slice(i + 1));
  }
  return null;
}

function sessionCookie(value, maxAge) {
  return `${COOKIE}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;
}

async function startSession(env, userId, request) {
  const raw = token(32);
  const id = await sha256(raw);
  const t = now();
  const ua = (request.headers.get('User-Agent') || '').slice(0, 160);
  await env.DB.prepare('INSERT INTO sessions (id, user_id, created_at, last_seen_at, expires_at, ua) VALUES (?,?,?,?,?,?)')
    .bind(id, userId, t, t, t + SESSION_DAYS * 86400000, ua).run();
  return sessionCookie(raw, SESSION_DAYS * 86400);
}

/** Returns { user, sessionId } or null. Never throws for a missing session. */
export async function getSession(env, request) {
  const raw = readCookie(request, COOKIE);
  if (!raw || raw.length > 100) return null;
  const id = await sha256(raw);
  const row = await env.DB.prepare(
    `SELECT s.id AS sid, s.last_seen_at, s.expires_at, u.id, u.name, u.emoji, u.lang, u.recovery_hash
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.id = ? AND u.deleted_at IS NULL`
  ).bind(id).first();
  if (!row) return null;
  const t = now();
  if (row.expires_at < t) {
    await env.DB.prepare('DELETE FROM sessions WHERE id = ?').bind(id).run();
    return null;
  }
  if (t - row.last_seen_at > TOUCH_EVERY) {
    await env.DB.prepare('UPDATE sessions SET last_seen_at = ?, expires_at = ? WHERE id = ?')
      .bind(t, t + SESSION_DAYS * 86400000, id).run();
  }
  return { sessionId: id, user: { id: row.id, name: row.name, emoji: row.emoji, lang: row.lang, has_recovery: !!row.recovery_hash } };
}

export async function requireUser(env, request) {
  const s = await getSession(env, request);
  if (!s) throw forbidden('no_session');
  return s;
}

async function myGroups(env, userId) {
  const { results: groups } = await env.DB.prepare(
    // g.* rather than naming closed_at: works whether or not migration 0005 has run yet.
    `SELECT g.*, m.id AS member_id, m.role
       FROM members m JOIN groups g ON g.id = m.group_id
      WHERE m.user_id = ? AND m.status = 'active' AND g.deleted_at IS NULL
      ORDER BY g.created_at`
  ).bind(userId).all();
  const list = groups.map(g => ({ id: g.id, name: g.name, emoji: g.emoji, kind: g.kind, currency: g.currency, rev: g.rev, closed_at: g.closed_at || null, period: g.period || 'monthly', member_id: g.member_id, role: g.role }));
  const { results: pending } = await env.DB.prepare(
    `SELECT j.id, j.group_id, g.name, g.emoji FROM join_requests j JOIN groups g ON g.id = j.group_id
      WHERE j.user_id = ? AND j.status = 'pending' AND g.deleted_at IS NULL`
  ).bind(userId).all();
  return { groups: list, pendingJoins: pending };
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

export async function getMe(env, request) {
  const s = await getSession(env, request);
  if (!s) return json({ user: null });
  return json({ user: s.user, ...(await myGroups(env, s.user.id)) });
}

/** Create an account on first visit, or update the profile. */
export async function postMe(env, request, body) {
  const s = await getSession(env, request);
  const name = str(body.name, { max: 40, field: 'name' });
  const em = emoji(body.emoji, '🙂');
  const lang = body.lang ? oneOf(body.lang, ['ar', 'en'], 'lang') : 'ar';
  if (s) {
    await env.DB.batch([
      env.DB.prepare('UPDATE users SET name = ?, emoji = ?, lang = ? WHERE id = ?').bind(name, em, lang, s.user.id),
      // Keep member names in sync, except where an admin has renamed the person
      // inside their group — that name wins there.
      env.DB.prepare('UPDATE members SET name = ?, emoji = ? WHERE user_id = ? AND name_locked = 0').bind(name, em, s.user.id),
    ]);
    return json({ user: { ...s.user, name, emoji: em, lang } });
  }
  const id = newId();
  await env.DB.prepare('INSERT INTO users (id, name, emoji, lang, created_at) VALUES (?,?,?,?,?)').bind(id, name, em, lang, now()).run();
  const cookie = await startSession(env, id, request);
  return json({ user: { id, name, emoji: em, lang }, groups: [], pendingJoins: [] }, 201, { 'Set-Cookie': cookie });
}

/** Normalised the way people actually type it: spaces, dashes and case forgiven. */
const normaliseCode = v => String(v || '')
  // An Arabic keyboard types ٤٧٩, not 479 — accept both, plus Persian digits.
  .replace(/[\u0660-\u0669]/g, d => String(d.charCodeAt(0) - 0x0660))
  .replace(/[\u06F0-\u06F9]/g, d => String(d.charCodeAt(0) - 0x06F0))
  .toUpperCase()
  .replace(/[^0-9A-Z]/g, '');

/**
 * A permanent sign-in code. Cookies live in one browser; this gets you back
 * into your own account from any browser, so nobody has to sign up twice and
 * end up splitting the bills with their own duplicate.
 */
export async function createRecoveryCode(env, request) {
  const { user } = await requireUser(env, request);
  const code = humanCode(12);
  await env.DB.prepare('UPDATE users SET recovery_hash = ? WHERE id = ?').bind(await sha256(code), user.id).run();
  return json({ code });   // shown once — only the hash is kept
}

export async function recover(env, request, body) {
  const code = normaliseCode(body.code);
  if (code.length !== 12) throw bad('code_invalid');
  const row = await env.DB.prepare('SELECT id FROM users WHERE recovery_hash = ? AND deleted_at IS NULL').bind(await sha256(code)).first();
  if (!row) throw bad('code_invalid');
  const cookie = await startSession(env, row.id, request);
  return json({ ok: true }, 200, { 'Set-Cookie': cookie });
}

export async function createLinkCode(env, request) {
  const { user } = await requireUser(env, request);
  const code = humanCode(8);
  const expiresAt = now() + LINK_TTL;
  await env.DB.batch([
    env.DB.prepare('DELETE FROM link_codes WHERE user_id = ? OR expires_at < ?').bind(user.id, now()),
    env.DB.prepare('INSERT INTO link_codes (code_hash, user_id, expires_at) VALUES (?,?,?)').bind(await sha256(code), user.id, expiresAt),
  ]);
  return json({ code, expiresAt });
}

export async function redeemLinkCode(env, request, body) {
  const code = normaliseCode(body.code);
  if (code.length !== 8) throw bad('code_invalid');
  const hash = await sha256(code);
  const row = await env.DB.prepare('SELECT user_id, expires_at FROM link_codes WHERE code_hash = ?').bind(hash).first();
  if (!row || row.expires_at < now()) throw bad('code_invalid');
  await env.DB.prepare('DELETE FROM link_codes WHERE code_hash = ?').bind(hash).run();
  const cookie = await startSession(env, row.user_id, request);
  return json({ ok: true }, 200, { 'Set-Cookie': cookie });
}

export async function logout(env, request) {
  const s = await getSession(env, request);
  if (s) await env.DB.prepare('DELETE FROM sessions WHERE id = ?').bind(s.sessionId).run();
  return json({ ok: true }, 200, { 'Set-Cookie': sessionCookie('', 0) });
}

/**
 * Account deletion (PDPL / app-store requirement). The person's name stays on
 * past group records as a placeholder so everyone else's books still balance,
 * but the account, sessions and every link to it are removed.
 */
export async function deleteMe(env, request) {
  const { user } = await requireUser(env, request);
  const { results: owned } = await env.DB.prepare(
    `SELECT m.group_id FROM members m JOIN groups g ON g.id = m.group_id
      WHERE m.user_id = ? AND m.role = 'owner' AND g.deleted_at IS NULL`
  ).bind(user.id).all();
  const stmts = [];
  for (const { group_id } of owned) {
    const heir = await env.DB.prepare(
      `SELECT id FROM members WHERE group_id = ? AND status = 'active' AND user_id IS NOT NULL AND user_id != ?
        ORDER BY CASE role WHEN 'admin' THEN 0 ELSE 1 END, joined_at LIMIT 1`
    ).bind(group_id, user.id).first();
    if (heir) stmts.push(env.DB.prepare(`UPDATE members SET role = 'owner' WHERE id = ?`).bind(heir.id));
    else stmts.push(env.DB.prepare('UPDATE groups SET deleted_at = ? WHERE id = ?').bind(now(), group_id));
  }
  stmts.push(
    env.DB.prepare(`UPDATE members SET user_id = NULL, role = 'member' WHERE user_id = ?`).bind(user.id),
    env.DB.prepare(`DELETE FROM join_requests WHERE user_id = ?`).bind(user.id),
    env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(user.id),
    env.DB.prepare('DELETE FROM link_codes WHERE user_id = ?').bind(user.id),
    env.DB.prepare('DELETE FROM push_subs WHERE user_id = ?').bind(user.id),
    env.DB.prepare(`UPDATE users SET name = '—', emoji = '👤', recovery_hash = NULL, deleted_at = ? WHERE id = ?`).bind(now(), user.id),
  );
  await env.DB.batch(stmts);
  return json({ ok: true }, 200, { 'Set-Cookie': sessionCookie('', 0) });
}

/** Nightly housekeeping from the cron trigger. */
export async function cleanup(env) {
  const t = now();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(t),
    env.DB.prepare('DELETE FROM link_codes WHERE expires_at < ?').bind(t),
  ]);
}
