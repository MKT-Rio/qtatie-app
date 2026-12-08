// GET /api/admin/backup — a full SQL dump for scheduled offsite backups.
//
// Read-only. Auth is a bearer key whose SHA-256 lives in the BACKUP_KEY_SHA256
// var (wrangler.jsonc); the key itself is kept only by whoever runs the backup. Without
// the var the route does not exist (404). Login tables (sessions, link_codes)
// are never exported: a backup must not carry sign-in tokens.

import { HttpError, sha256 } from './util.js';

// Receipt photos are too large for a SQL dump (D1 Time Travel covers them); push
// subscriptions and server keys are credentials, like sessions.
const SKIP = new Set(['sessions', 'link_codes', 'receipts', 'push_subs', 'push_log', 'app_keys']);
// Insert order that satisfies foreign keys; unknown new tables go last.
const ORDER = ['users', 'groups', 'members', 'join_requests', 'bills', 'needs', 'need_votes', 'expenses', 'payments', 'requests', 'activity'];

function sameHex(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function backup(env, request) {
  const want = (env.BACKUP_KEY_SHA256 || '').toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(want)) throw new HttpError(404, 'not_found');
  const auth = request.headers.get('Authorization') || '';
  const key = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  if (!key || !sameHex(await sha256(key), want)) throw new HttpError(401, 'unauthorized');

  const db = env.DB;
  const objs = (await db.prepare(
    `SELECT type, name, sql FROM sqlite_master
     WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name NOT LIKE 'd1_%'
     ORDER BY CASE type WHEN 'table' THEN 0 WHEN 'index' THEN 1 ELSE 2 END, name`
  ).all()).results;

  const tables = objs.filter(o => o.type === 'table' && !SKIP.has(o.name)).map(o => o.name)
    .sort((a, b) => (ORDER.indexOf(a) + 1 || 99) - (ORDER.indexOf(b) + 1 || 99));

  const out = [
    `-- Qtatie backup ${new Date().toISOString()} (GET /api/admin/backup). Excludes sessions, link_codes, receipts, push_subs, push_log, app_keys.`,
    'PRAGMA defer_foreign_keys=TRUE;',
  ];
  for (const o of objs) out.push(o.sql + ';');   // full schema, incl. the empty login tables

  let rows = 0;
  for (const t of tables) {
    const cols = (await db.prepare(`SELECT name FROM pragma_table_info(?)`).bind(t).all()).results.map(r => r.name);
    if (!cols.length) continue;
    const list = cols.map(c => `"${c}"`).join(',');
    const expr = cols.map(c => `quote("${c}")`).join(`||','||`);
    const res = (await db.prepare(`SELECT 'INSERT INTO "${t}" (${list}) VALUES('||${expr}||');' AS s FROM "${t}" ORDER BY rowid`).all()).results;
    out.push(`-- ${t}: ${res.length} rows`);
    for (const r of res) out.push(r.s);
    rows += res.length;
  }

  return new Response(out.join('\n') + '\n', {
    headers: {
      'Content-Type': 'application/sql; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Qtatie-Rows': String(rows),
      'X-Qtatie-Tables': String(tables.length),
    },
  });
}
