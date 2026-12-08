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

### 2. `.sql` dumps in `backups/` — kept forever (keep the folder somewhere synced/offsite)
```bash
npm run backup          # production → backups/qtatie-<timestamp>.sql
npm run backup:local    # the dev database
```
Runs automatically as the first step of `npm run deploy`, and refuses to report
success unless the dump really contains tables (exit 2 warns loudly on an empty DB).
`backups/STATUS.txt` is the log of every successful run. Nothing in `backups/` is ever
pruned — the files are ~13 KB.

To restore a dump into an empty database:
```bash
npx wrangler@4 d1 execute qtatie --remote --file=backups/qtatie-<timestamp>.sql
```

### 3. Scheduled daily backup — ⚠️ not working via Windows Task Scheduler
A Windows scheduled task was tried and **disabled again**:
wrangler crashes with `0xC0000409` under Task Scheduler no matter how it is launched
(cmd, conhost, Git Bash, stdin redirected). A backup that fails silently is worse than
none, so it stays off until one of these replaces it:

- **Best:** enable R2 once in the dashboard (free tier), then the Worker cron that already
  runs daily can write a snapshot to a bucket — no PC involved, no secrets on disk.
- Or: a key-protected export endpoint on the Worker that a plain `fetch` can pull daily.

Until then: Time Travel covers the last 30 days automatically, and every deploy writes a dump.

## Never delete production data

Tests refuse to run against anything but localhost (`api.smoke.mjs`, `api.features.mjs`).
For the live site use `npm run health` — it only reads. Nobody deletes rows from the live
database to "clean up"; users delete their own data inside the app.
