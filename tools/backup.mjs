// Exports the live D1 database to backups/ and refuses to stay quiet about it.
//
//   npm run backup            → remote (production)
//   npm run backup -- --local → the local dev database
//
// A backup that silently writes nothing is worse than no backup, so this
// verifies the dump has real rows before calling it a success, and it never
// deletes an older backup — they are ~15 KB each.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const local = process.argv.includes('--local');
const root = fileURLToPath(new URL('..', import.meta.url));   // handles spaces in the path
const dir = path.join(root, 'backups');
fs.mkdirSync(dir, { recursive: true });

const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 16) + 'Z';
const name = `qtatie-${local ? 'local-' : ''}${stamp}.sql`;
const file = path.join(dir, name);
// Pass wrangler a RELATIVE path: the absolute one may contain spaces, and a
// space loses its quoting on the way through the Windows shell.
const rel = `backups/${name}`;

console.log(`↓ exporting ${local ? 'local' : 'PRODUCTION'} → ${rel}`);
if (local) {
  // Dev database only: no endpoint to call, so wrangler exports it directly.
  try {
    execFileSync('npx', ['-y', 'wrangler@4', 'd1', 'export', 'qtatie', '--local', '--output', rel],
      { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, CI: '1' }, shell: true, encoding: 'utf8' });
  } catch (e) { fail('wrangler exited with an error — ' + (e.status ?? e.message)); }
} else {
  // Production: the same read-only endpoint the weekly scheduled backup uses
  // (src/worker/backup.js). One backup route, no wrangler login needed.
  const key = process.env.QTATIE_BACKUP_KEY;
  if (!key) fail('QTATIE_BACKUP_KEY is not set (the key in the weekly backup task\'s environment)');
  let res;
  try {
    res = await fetch('https://qtatie.m-althawani.workers.dev/api/admin/backup', { headers: { Authorization: 'Bearer ' + key } });
  } catch (e) { fail('could not reach the Worker — ' + e.message); }
  if (res.status !== 200) fail(`backup endpoint answered ${res.status} (401 = wrong key, 404 = not deployed)`);
  const want = Number(res.headers.get('x-qtatie-rows'));
  const body = await res.text();
  fs.writeFileSync(file, body);
  const got = (body.match(/^INSERT INTO/gm) || []).length;
  if (got !== want) fail(`row count mismatch: header says ${want}, file has ${got}`);
}

// --- verify, loudly ---------------------------------------------------------
if (!fs.existsSync(file)) fail('wrangler produced no file');
const sql = fs.readFileSync(file, 'utf8');
const inserts = (sql.match(/^INSERT INTO/gm) || []).length;
const tables = (sql.match(/^CREATE TABLE/gm) || []).length;
if (tables < 12) fail(`only ${tables} tables in the dump — schema looks wrong`);

const line = `${new Date().toISOString()}  ${local ? 'local ' : 'remote'}  ${inserts} inserts  ${(sql.length / 1024).toFixed(1)} KB  ${name}`;
fs.appendFileSync(path.join(dir, 'STATUS.txt'), line + '\n');

if (inserts === 0) {
  console.warn('\n⚠️  The database is EMPTY — 0 rows exported.');
  console.warn('   Kept the file anyway, but if you expected data, stop and check');
  console.warn('   before deploying:  npx wrangler@4 d1 time-travel info qtatie\n');
  process.exit(2);
}

const kept = fs.readdirSync(dir).filter(f => f.endsWith('.sql')).length;
console.log(`✅ ${inserts} rows across ${tables} tables · ${(sql.length / 1024).toFixed(1)} KB · ${kept} backups kept in backups/`);

function fail(msg) {
  console.error('\n❌ BACKUP FAILED: ' + msg);
  console.error('   Nothing was deployed. Fix this before touching production.\n');
  process.exit(1);
}
