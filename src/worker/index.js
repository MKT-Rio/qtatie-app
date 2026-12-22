// Qtatie Worker — JSON API under /api. Everything else is static assets
// (see wrangler.jsonc: run_worker_first only for /api/*).

import { json, HttpError, readJson, bad } from './util.js';
import { getMe, postMe, createLinkCode, redeemLinkCode, logout, deleteMe, getSession, cleanup, createRecoveryCode, recover } from './auth.js';
import { createGroup, getSnapshot, getRev, joinPreview, joinGroup, publicStatement, exportCsv, getReceipt } from './groups.js';
import { runOp, RECEIPT_MAX } from './ops.js';
import { backup } from './backup.js';
import { pushKey, subscribe, unsubscribe, testPush } from './push.js';
import { dailyReminders } from './reminders.js';

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Frame-Options': 'DENY',
};

async function limited(env, key) {
  if (!env.LIMITER) return false;
  try {
    const { success } = await env.LIMITER.limit({ key });
    return !success;
  } catch { return false; }
}

async function route(request, env, exec) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, '');
  const method = request.method;
  const ip = request.headers.get('CF-Connecting-IP') || 'local';

  // CSRF: state-changing calls must come from our own page. The custom header
  // can't be sent cross-site without a CORS preflight, which we never allow.
  if (method !== 'GET' && method !== 'HEAD') {
    if (request.headers.get('X-Qtatie') !== '1') throw new HttpError(403, 'csrf');
    const origin = request.headers.get('Origin');
    if (origin && origin !== url.origin) throw new HttpError(403, 'csrf');
  }

  let m;
  if (path === '/api/health') return json({ ok: true });

  if (path === '/api/me') {
    if (method === 'GET') return getMe(env, request);
    if (method === 'POST') {
      if (await limited(env, 'me:' + ip)) throw new HttpError(429, 'rate_limited');
      return postMe(env, request, await readJson(request));
    }
    if (method === 'DELETE') return deleteMe(env, request);
  }
  if (path === '/api/me/link-code' && method === 'POST') return createLinkCode(env, request);
  if (path === '/api/me/recovery' && method === 'POST') return createRecoveryCode(env, request);
  if (path === '/api/recover' && method === 'POST') {
    if (await limited(env, 'recover:' + ip)) throw new HttpError(429, 'rate_limited');
    return recover(env, request, await readJson(request));
  }
  if (path === '/api/link' && method === 'POST') {
    if (await limited(env, 'link:' + ip)) throw new HttpError(429, 'rate_limited');
    return redeemLinkCode(env, request, await readJson(request));
  }
  if (path === '/api/logout' && method === 'POST') return logout(env, request);

  if (path === '/api/admin/backup' && method === 'GET') {
    if (await limited(env, 'backup:' + ip)) throw new HttpError(429, 'rate_limited');
    return backup(env, request);
  }

  if (path === '/api/push/key' && method === 'GET') return pushKey(env);
  if (path === '/api/push/subscribe' && method === 'POST') {
    if (await limited(env, 'psub:' + ip)) throw new HttpError(429, 'rate_limited');
    return subscribe(env, request);
  }
  if (path === '/api/push/unsubscribe' && method === 'POST') return unsubscribe(env, request);
  if (path === '/api/push/test' && method === 'POST') {
    if (await limited(env, 'ptest:' + ip)) throw new HttpError(429, 'rate_limited');
    return testPush(env, request);
  }

  if (path === '/api/groups' && method === 'POST') return createGroup(env, request);
  if ((m = path.match(/^\/api\/groups\/([0-9a-z]{16})$/)) && method === 'GET') return getSnapshot(env, request, m[1]);
  if ((m = path.match(/^\/api\/groups\/([0-9a-z]{16})\/rev$/)) && method === 'GET') return getRev(env, request, m[1]);
  // Only a receipt photo may be large (base64 ≈ 4/3 of the bytes); every other op is small.
  if ((m = path.match(/^\/api\/groups\/([0-9a-z]{16})\/op$/)) && method === 'POST') {
    const big = Math.ceil(RECEIPT_MAX * 1.4) + 4096;
    const body = await readJson(request, big, b => (b.op === 'receipt.add' ? big : 64 * 1024));
    if (body.op === 'receipt.add' && await limited(env, 'receipt:' + ip)) throw new HttpError(429, 'rate_limited');
    return runOp(env, request, m[1], body, exec);
  }
  if ((m = path.match(/^\/api\/groups\/([0-9a-z]{16})\/receipts\/([0-9a-z]{16})$/)) && method === 'GET') return getReceipt(env, request, m[1], m[2]);
  if ((m = path.match(/^\/api\/groups\/([0-9a-z]{16})\/export\.csv$/)) && method === 'GET') return exportCsv(env, request, m[1]);

  if ((m = path.match(/^\/api\/join\/([0-9A-Za-z-]{4,20})$/))) {
    if (await limited(env, 'join:' + ip)) throw new HttpError(429, 'rate_limited');
    if (method === 'GET') return joinPreview(env, request, m[1], await getSession(env, request));
    if (method === 'POST') return joinGroup(env, request, m[1], exec);
  }
  if ((m = path.match(/^\/api\/public\/([A-Za-z0-9_-]{20,64})$/)) && method === 'GET') {
    if (await limited(env, 'pub:' + ip)) throw new HttpError(429, 'rate_limited');
    return publicStatement(env, m[1]);
  }

  throw new HttpError(404, 'not_found');
}

export default {
  async fetch(request, env, exec) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);
    let res;
    try {
      res = await route(request, env, exec);
    } catch (err) {
      if (err instanceof HttpError) {
        res = json({ error: err.code, ...(err.extra || {}) }, err.status);
      } else {
        console.error('unhandled', err && err.stack || err);
        res = json({ error: 'server_error' }, 500);
      }
    }
    const h = new Headers(res.headers);
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) h.set(k, v);
    return new Response(res.body, { status: res.status, headers: h });
  },

  // Once a day (09:00 Riyadh): tidy expired sign-ins, then send due reminders.
  async scheduled(event, env, exec) {
    await cleanup(env);
    exec.waitUntil(dailyReminders(env).catch(e => console.error('reminders', e && e.stack || e)));
  },
};

export { bad };
