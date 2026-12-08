# Deploying Qtatie to Cloudflare

Runs on Cloudflare Workers + D1. The free tier is
enough to start (D1: 5M row reads + 100K writes per day; enforced since
1 Sep 2026 — the app polls a single `rev` row to stay well under it).

**Live:** https://qtatie.m-althawani.workers.dev

## One-time setup

```bash
npx wrangler@4 login                 # opens the browser — you sign in, not Claude
npx wrangler@4 d1 create qtatie       # prints a database_id
```

Paste that `database_id` into `wrangler.jsonc`, replacing the existing one.

## Every deploy

**Code changes:** the live app deploys with Cloudflare Workers Builds on every push to
`main`: it runs `npm test`, then `npx wrangler deploy`. Failing tests = no deploy. It does **not** back up and does **not**
apply migrations.

**Database changes (a new file in `migrations/`):** never through a push alone — run the
full script below from a machine that can back up first, *before* pushing code that needs
the new schema.

```bash
npm run deploy
```

That runs the unit tests, applies any new migrations to the remote D1, then
`wrangler deploy`. Live at `https://qtatie.<your-subdomain>.workers.dev`.

Before deploying a frontend change, bump `VERSION` in `public/sw.js`.

## Custom domain

To serve from your own domain: buy the domain in dash.cloudflare.com → Domain Registration (at-cost, WHOIS privacy on),
then add to `wrangler.jsonc`:

```jsonc
"routes": [
  { "pattern": "qtatie.com", "custom_domain": true },
  { "pattern": "www.qtatie.com", "custom_domain": true }
]
```

and `npm run deploy` — the certificate is issued automatically and the workers.dev URL keeps working.
Invite and share links use `location.origin`, so they follow the new domain with no code change.

As of 2026-09-12 `qtatie.com` (~$10.44/yr) and `qtatie.app` (~$14.18/yr) were both unregistered.

## Backups & recovery

Three layers, in order of how fast they save you:

### 1. D1 Time Travel — automatic, always on, 30 days
Cloudflare keeps a continuous write-ahead log. Any minute in the last 30 days can be
restored, and **restores are themselves reversible** (every bookmark stays reachable),
so it is safe to probe timestamps until you find the right one.

```bash
# what bookmark corresponds to a moment?
npx wrangler@4 d1 time-travel info qtatie --timestamp=2026-09-12T11:00:00Z
# go there
npx wrangler@4 d1 time-travel restore qtatie --timestamp=2026-09-12T11:00:00Z
# check what came back
npx wrangler@4 d1 execute qtatie --remote --json --command "SELECT name FROM groups"
```

This has already been used once to recover a group after live rows were deleted by mistake.

### 2. One backup route: `GET /api/admin/backup`
Every production backup — weekly, manual and pre-deploy — goes through the same
read-only Worker endpoint (`src/worker/backup.js`). It returns schema + data as SQL,
never the login tables (`sessions`, `link_codes`), and needs the bearer key whose
SHA-256 you set as `BACKUP_KEY_SHA256` (in `wrangler.jsonc` vars). Without it the route returns 404.

- **Weekly, automatic:** any scheduler can download it, test-restore it into SQLite, and
  store it offsite. It needs the key in a secret such as `QTATIE_BACKUP_KEY`.
- **Manual / before `npm run deploy`:** `QTATIE_BACKUP_KEY=… npm run backup` writes
  `backups/qtatie-<timestamp>.sql` and checks the row count against the endpoint's header.
- `npm run backup:local` still exports the dev database with wrangler.

Not in the dump: `sessions`, `link_codes`, `receipts` (photos — too large), `push_subs`,
`push_log`, `app_keys` (the VAPID key; if lost, the server makes a new one and every
device has to turn notifications on again). D1 Time Travel covers all of them for 30 days.

Nothing in `backups/` is ever pruned. To restore a dump into an empty database:
```bash
npx wrangler@4 d1 execute qtatie --remote --file=backups/qtatie-<timestamp>.sql
```

## Never delete production data

Tests refuse to run against anything but localhost (`api.smoke.mjs`, `api.features.mjs`).
For the live site use `npm run health` — it only reads. Nobody deletes rows from the live
database to "clean up"; users delete their own data inside the app.
