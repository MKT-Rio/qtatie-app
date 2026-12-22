// Web Push with nothing but Web Crypto: VAPID (RFC 8292) + aes128gcm payload
// encryption (RFC 8291). No third-party service and no secret in git — the
// server makes its own VAPID key pair the first time it is needed and keeps
// it in `app_keys` (never exported by the backup route).
//
// iPhone: notifications only reach the app once it is added to the Home Screen
// (iOS 16.4+). The settings screen says so.

import { json, bad, now, sha256, readJson } from './util.js';
import { requireUser } from './auth.js';
import { CURRENCIES } from '../../public/js/shared/money.js';

const enc = new TextEncoder();
const SUBJECT = 'https://qtatie.pages.dev';
const MAX_FAILS = 3;                 // after this many hard failures a subscription is skipped
const MAX_DEVICES = 10;              // live subscriptions per person; the oldest beyond this are retired
const SEND_TIMEOUT = 8000;           // ms to wait for one push service

export const b64u = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export const unb64u = s => Uint8Array.from(atob(String(s).replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((String(s).length + 3) % 4)), c => c.charCodeAt(0));
const concat = (...parts) => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; } return out; };

// ---------------------------------------------------------------------------
// Keys
// ---------------------------------------------------------------------------

let cached = null;
export async function vapidKeys(env) {
  if (cached) return cached;
  let row = await env.DB.prepare(`SELECT value FROM app_keys WHERE name='vapid'`).first();
  if (!row) {
    const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
    const jwk = await crypto.subtle.exportKey('jwk', kp.privateKey);
    const pub = b64u(await crypto.subtle.exportKey('raw', kp.publicKey));
    // Two first-callers racing: whoever inserts first wins, both read it back.
    await env.DB.prepare(`INSERT OR IGNORE INTO app_keys (name, value) VALUES ('vapid', ?)`).bind(JSON.stringify({ jwk, pub })).run();
    row = await env.DB.prepare(`SELECT value FROM app_keys WHERE name='vapid'`).first();
  }
  const { jwk, pub } = JSON.parse(row.value);
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  cached = { key, pub };
  return cached;
}

async function vapidHeader(env, endpoint) {
  const { key, pub } = await vapidKeys(env);
  const head = b64u(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const body = b64u(enc.encode(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(now() / 1000) + 12 * 3600, sub: SUBJECT })));
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(`${head}.${body}`));
  return `vapid t=${head}.${body}.${b64u(sig)}, k=${pub}`;
}

// ---------------------------------------------------------------------------
// RFC 8291 encryption (single record, aes128gcm)
// ---------------------------------------------------------------------------

async function hmac(key, data) {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, data));
}

/** Exported for tests: `opts` can pin the salt and the sender key pair. */
export async function encryptPayload(p256dh, auth, plaintext, opts = {}) {
  const uaPublic = unb64u(p256dh);
  const authSecret = unb64u(auth);
  const as = opts.keyPair || await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const asPublic = new Uint8Array(await crypto.subtle.exportKey('raw', as.publicKey));
  const uaKey = await crypto.subtle.importKey('raw', uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const ecdh = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, as.privateKey, 256));
  const salt = opts.salt || crypto.getRandomValues(new Uint8Array(16));

  const prkKey = await hmac(authSecret, ecdh);
  const ikm = await hmac(prkKey, concat(enc.encode('WebPush: info\0'), uaPublic, asPublic, new Uint8Array([1])));
  const prk = await hmac(salt, ikm);
  const cek = (await hmac(prk, concat(enc.encode('Content-Encoding: aes128gcm\0'), new Uint8Array([1])))).slice(0, 16);
  const nonce = (await hmac(prk, concat(enc.encode('Content-Encoding: nonce\0'), new Uint8Array([1])))).slice(0, 12);

  const key = await crypto.subtle.importKey('raw', cek, { name: 'AES-GCM' }, false, ['encrypt']);
  const data = concat(typeof plaintext === 'string' ? enc.encode(plaintext) : plaintext, new Uint8Array([2]));
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, data));
  const rs = new Uint8Array([0, 0, 0x10, 0]);                     // record size 4096
  return concat(salt, rs, new Uint8Array([asPublic.length]), asPublic, cipher);
}

async function send(env, sub, payload) {
  const body = await encryptPayload(sub.p256dh, sub.auth, JSON.stringify(payload));
  const res = await fetch(sub.endpoint, {
    method: 'POST',
    headers: {
      Authorization: await vapidHeader(env, sub.endpoint),
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
      TTL: '86400',
      Urgency: 'normal',
    },
    body,
    redirect: 'manual',
    signal: AbortSignal.timeout(SEND_TIMEOUT),
  });
  return res.status;
}

// ---------------------------------------------------------------------------
// Fan-out with a once-per-key guard
// ---------------------------------------------------------------------------

/**
 * Sends `build(lang)` to every device of every user in `userIds`, skipping a
 * user who already got `key` in this group. Returns how many devices accepted.
 */
export async function notifyUsers(env, userIds, groupId, key, build) {
  const ids = [...new Set(userIds.filter(Boolean))].slice(0, 90);
  if (!ids.length) return 0;
  const qs = ids.map(() => '?').join(',');
  const { results: subs } = await env.DB.prepare(
    `SELECT s.*, u.lang FROM push_subs s JOIN users u ON u.id = s.user_id
      WHERE s.user_id IN (${qs}) AND s.fails < ${MAX_FAILS} AND u.deleted_at IS NULL`
  ).bind(...ids).all();
  if (!subs.length) return 0;

  let sent = 0;
  const byUser = new Map();
  for (const s of subs) { if (!byUser.has(s.user_id)) byUser.set(s.user_id, []); byUser.get(s.user_id).push(s); }
  for (const [uid, list] of byUser) {
    // Claim the key first: a second worker racing on the same reminder loses here.
    const claim = await env.DB.prepare('INSERT OR IGNORE INTO push_log (user_id, group_id, key, created_at) VALUES (?,?,?,?)').bind(uid, groupId, key, now()).run();
    if (!claim.meta.changes) continue;
    const payload = build(list[0].lang === 'en' ? 'en' : 'ar');
    for (const s of list) {
      try {
        const st = await send(env, s, payload);
        if (st >= 200 && st < 300) { sent++; if (s.fails) await env.DB.prepare('UPDATE push_subs SET fails=0 WHERE id=?').bind(s.id).run(); }
        // 404/410: the browser dropped this subscription for good.
        else if (st === 404 || st === 410) await env.DB.prepare('UPDATE push_subs SET fails=? WHERE id=?').bind(MAX_FAILS, s.id).run();
        else await env.DB.prepare('UPDATE push_subs SET fails=fails+1 WHERE id=?').bind(s.id).run();
      } catch (e) {
        console.error('push failed', e && e.message);
        await env.DB.prepare('UPDATE push_subs SET fails=fails+1 WHERE id=?').bind(s.id).run();
      }
    }
  }
  return sent;
}

// ---------------------------------------------------------------------------
// Text (the server speaks the recipient's language)
// ---------------------------------------------------------------------------

const TEXT = {
  ar: {
    req_new: '{x} طلب موافقة — افتح القطة',
    join_new: '{x} يبي ينضم للقطة',
    nudge: '{x} يذكّرك بالقطة 🐱',
    nudge_amount: '{x} يذكّرك: باقي عليك {a}',
    due_start: 'بدأ شهر جديد — حصتك {a}',
    month_summary: 'بدأ شهر جديد 📅 ملخص الشهر جاهز — أرسله للقروب بضغطة',
    due_left: 'تذكير: باقي عليك {a}',
    approved: 'تمت الموافقة على طلبك ✅',
    rejected: 'انرفض طلبك',
    test: 'التنبيهات شغالة 🎉',
  },
  en: {
    req_new: '{x} needs your approval — open the group',
    join_new: '{x} wants to join',
    nudge: '{x} sent you a reminder 🐱',
    nudge_amount: '{x} reminds you: {a} left to pay',
    due_start: 'New month — your share is {a}',
    month_summary: 'New month 📅 The summary is ready — send it to the group in one tap',
    due_left: 'Reminder: {a} left to pay',
    approved: 'Your request was approved ✅',
    rejected: 'Your request was rejected',
    test: 'Notifications are on 🎉',
  },
};

export function pushText(lang, key, vars = {}) {
  return (TEXT[lang][key] || TEXT.en[key] || key).replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? '');
}

export function fmtMoney(amount, cur, lang = 'ar') {
  const c = CURRENCIES[cur] || CURRENCIES.SAR;
  const v = (amount / 10 ** c.minor).toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: c.minor });
  return `${v} ${lang === 'ar' ? c.ar : c.en}`;
}

// ---------------------------------------------------------------------------
// Routes: /api/push/key, /api/push/subscribe, /api/push/test
// ---------------------------------------------------------------------------

export async function pushKey(env) {
  return json({ key: (await vapidKeys(env)).pub });
}

export async function subscribe(env, request) {
  const { user } = await requireUser(env, request);
  const body = await readJson(request);
  const endpoint = typeof body.endpoint === 'string' ? body.endpoint : '';
  let host;
  try { host = new URL(endpoint); } catch { throw bad('endpoint_invalid'); }
  if (host.protocol !== 'https:' || endpoint.length > 1000) throw bad('endpoint_invalid');
  const p256dh = body.keys?.p256dh, auth = body.keys?.auth;
  if (typeof p256dh !== 'string' || typeof auth !== 'string' || p256dh.length > 200 || auth.length > 64) throw bad('keys_invalid');
  try {
    if (unb64u(p256dh).length !== 65 || unb64u(auth).length !== 16) throw 0;
    // Must be a real P-256 point, or every later send would fail.
    await crypto.subtle.importKey('raw', unb64u(p256dh), { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  } catch { throw bad('keys_invalid'); }
  const id = await sha256(endpoint);
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO push_subs (id, user_id, endpoint, p256dh, auth, created_at) VALUES (?,?,?,?,?,?)
       ON CONFLICT(id) DO UPDATE SET user_id=excluded.user_id, p256dh=excluded.p256dh, auth=excluded.auth, created_at=excluded.created_at, fails=0`
    ).bind(id, user.id, endpoint, p256dh, auth, now()),
    env.DB.prepare(
      `UPDATE push_subs SET fails=? WHERE user_id=? AND fails < ? AND id NOT IN
        (SELECT id FROM push_subs WHERE user_id=? AND fails < ? ORDER BY created_at DESC, rowid DESC LIMIT ?)`
    ).bind(MAX_FAILS, user.id, MAX_FAILS, user.id, MAX_FAILS, MAX_DEVICES),
  ]);
  return json({ ok: true });
}

/** Turning notifications off on this device: the subscription stops being used. */
export async function unsubscribe(env, request) {
  const { user } = await requireUser(env, request);
  const body = await readJson(request);
  if (typeof body.endpoint !== 'string') throw bad('endpoint_invalid');
  await env.DB.prepare('UPDATE push_subs SET fails=? WHERE id=? AND user_id=?').bind(MAX_FAILS, await sha256(body.endpoint), user.id).run();
  return json({ ok: true });
}

export async function testPush(env, request) {
  const { user } = await requireUser(env, request);
  const sent = await notifyUsers(env, [user.id], 'self', `test:${now()}`, lang => ({ title: 'قطاتي · Qtatie', body: pushText(lang, 'test'), url: '/' }));
  return json({ sent });
}
