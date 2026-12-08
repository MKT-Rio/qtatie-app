// Read-only check against the live site. Creates nothing, deletes nothing.
//   node tests/prod.health.mjs

const BASE = process.env.BASE || 'https://qtatie.m-althawani.workers.dev';
let bad = 0;
const ok = (name, cond, extra = "") => { console.log(`  ${cond ? "✔" : "✖"} ${name}${extra ? " — " + extra : ""}`); if (!cond) bad++; };

console.log(`Qtatie health → ${BASE}`);

const health = await fetch(BASE + '/api/health');
ok('API answers', health.status === 200);
ok('JSON is sane', JSON.stringify(await health.json()) === '{"ok":true}');

const page = await fetch(BASE + '/');
const html = await page.text();
ok('App shell loads', page.status === 200 && html.includes('id="app"'));
ok('Security headers', !!page.headers.get('content-security-policy') && page.headers.get('x-content-type-options') === 'nosniff');

for (const asset of ['/js/app.js', '/js/shared/money.js', '/css/app.css', '/manifest.webmanifest']) {
  const r = await fetch(BASE + asset);
  ok(`asset ${asset}`, r.status === 200);
}

// An anonymous visitor must see nothing.
const me = await fetch(BASE + '/api/me');
ok('No session leaks data', JSON.stringify(await me.json()) === '{"user":null}');

console.log(bad ? `\n${bad} check(s) failed ❌` : "\nAll health checks passed ✅");
process.exit(bad ? 1 : 0);
