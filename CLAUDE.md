# Qtatie (قطة) — Claude operating notes

Shared-place cost tracker: monthly dues, a shared
pool, overpaid credit, a voted wishlist, admin approval, many groups per user.
Arabic-first PWA, planned for public release.

## Layout

| Path | What |
|---|---|
| `public/` | The PWA (static assets). Vanilla ES modules, **no build step**. |
| `public/js/shared/money.js` | **The money engine** — pure functions used by BOTH the Worker and the browser. |
| `src/worker/` | Cloudflare Worker API: `index.js` router, `auth.js`, `groups.js`, `ops.js` (all group mutations + approval inbox). |
| `public/js/shared/categories.js` | Expense types: the ten built-ins plus whatever a group added. Shared by Worker and browser. |
| `migrations/` | D1 schema. Add a new numbered file; never edit an applied one. |
| `tests/` | `money.test.mjs` (unit), `api.smoke.mjs` (end-to-end against `wrangler dev`). |
| `public/js/theme.js` | The six cat coats. A coat only overrides CSS variables; the mascot shares them, so new coats need no SVG work. |
| `public/js/sound.js` | Synthesised cat sounds (Web Audio). No audio assets anywhere in the project. |
| `tools/make-icons.mjs` | Regenerates icons with no deps. |
| `src/worker/push.js` | Web Push with Web Crypto only (VAPID + RFC 8291). The server makes its own VAPID key pair on first use and keeps it in `app_keys`. |
| `src/worker/reminders.js` | Daily cron (09:00 Riyadh): "your share" on cycle day 0, then every 7 days while owed. Monthly groups only; `push_log` makes each reminder fire once. |
| `public/js/statement.js` | Statement as a PNG (canvas) or PDF (print). |
| `public/js/qr.js` | Our own QR encoder (byte mode, level M, v1–10). Third-party code is not vendored into this app. |
| `docs/PLAN.md` | Research, product decisions, roadmap to public launch. |

## Never lose data (learned the hard way, 2026-09-12)

An AI agent deleted live rows twice while "cleaning up after tests", destroying a real
group. Recovered with D1 Time Travel. The rules below are not negotiable:

1. **Never DELETE from the production database.** Not to tidy, not after tests, not
   "it is only test data" — you cannot tell whose row it is. Users delete their own
   data from inside the app; that is the only path.
2. **Tests never touch production.** `api.smoke.mjs` and `api.features.mjs` refuse any
   BASE that isn't localhost. To check the live site use `npm run health` (read-only).
3. **`npm run deploy` backs up first** and stops if the backup looks wrong.
4. **One backup route:** `GET /api/admin/backup` (read-only, key-protected, login tables
   excluded). Scheduled backups and `npm run backup` both use it; keep the files offsite
   and never prune them. See DEPLOY.md §2.
5. **If data goes missing**, do not improvise:
   `npx wrangler@4 d1 time-travel info qtatie --timestamp=<ISO>` then
   `... time-travel restore qtatie --bookmark=<id>`. Restores are reversible — every
   bookmark inside the 30-day window stays reachable, so probe timestamps freely.

## Signing in (why it breaks, and what fixes it)

Sessions are HttpOnly cookies. On iOS the same person has **three separate cookie jars**:
Safari, the home-screen PWA, and the in-app browser WhatsApp opens links in. Opening the
app a different way therefore looks like being logged out — and if they simply type their
name again they create a *second account*, then split the bills with their own duplicate.
That happened for real: one group collected three duplicate members.

- **Permanent code** — `users.recovery_hash` (12 chars, hashed, rotatable). Issued by
  `POST /api/me/recovery`; `POST /api/recover` signs in with it from any browser, repeatedly.
- **Device-link code** — 8 chars, single use, valid one hour.
- **Helping a locked-out member** — `member.signin_link` returns the group's invite link; the
  member claims their seat and an admin approves. The owner's seat can't be claimed, and only
  the owner approves a claim on an admin's.
- The sign-in sheet takes either, and forgives case, spaces and dashes.
- Settings shows a red warning until a permanent code exists; logging out without one warns.
- Never let a locked-out person "just sign up again" — that is how duplicates are born.

## Hard rules

1. **Money is integer minor units** (halalas; fils for KWD/BHD/OMR). Never store or sum floats. Parse user input with `toMinor`.
2. **All balance maths lives in `money.js`.** The server and the client must compute identical numbers — don't reimplement a formula in a view.
3. **Every group mutation is an op in `src/worker/ops.js`** with `role`, `approval`, `validate`, `apply`. Don't add ad-hoc write routes. Approved requests are re-validated before applying.
4. **Every write bumps `groups.rev`** (the dispatcher does it). Clients poll `/rev`; forgetting this makes other members' screens stale.
5. **Soft-delete** expenses/payments/bills/needs (`deleted_at`). Hard deletes break the audit trail and let recurring bills re-post.
6. **Bump `VERSION` in `public/sw.js`** on every frontend change, and add new JS files to its `SHELL` list.
7. **Mixed Arabic/English text** uses `dir="${dirOf(text)}"`; money goes through `money()` (wrapped in `<bdi>`). Use logical CSS (`inset-inline-*`, `text-align: start`), never left/right.
8. **Escape every user string** with `esc()` before putting it in HTML.
9. **Never put secrets under `public/`** — it is the assets directory and ships to the world.
10. New strings go in **both** `ar` and `en` in `public/js/i18n.js`.
11. **The brand is قطاتي / Qtatie; a single group is a قطة.** Copy that says "قطة جديدة" or "ما عندك قطة" means *a group* and must stay — only `i18n.app` is the product name.
12. **Colours come from CSS variables only.** Never hard-code a hex in a view or in the mascot SVG: `--brand`, `--sun`, `--fur`, `--fur-2`, `--eye`, `--whisker`, `--ear` are what the coats swap.
13. **Sound plays only on a user gesture, never on load**, stays under ~0.1 gain, and always respects the off switch (`soundOn()`).
14. **A bill keeps what the user typed** (`unit_amount` + `basis`) and `amount` is the derived per-period total. Always post with `billPeriodAmount(bill, cycle, cycle_day)` — a per-day bill differs between a 28- and a 31-day month.
15. **Never hard-code the category list in a view.** Use `categoriesOf(group)` / `catOf(group, key)`; an unknown key must fall back to 📦 rather than throw. The server validates against the group's own list and refuses to delete a type still in use.
16. **Cycles come from `cycleFor(group, date)`**, never `cycleOf` directly: a one-off group (`period = 'once'`, trips/projects) stamps every entry with `fixed_cycle`.
17. **Foreign-currency expenses** keep `orig_amount`/`orig_currency`/`fx_rate`; `amount` (group currency) is computed on the server with `convertMinor` and is what the ledger uses.
19. **A group's first month is `groups.start_cycle`** (read it through `startOf(group, bills)`; older rows are NULL). It is chosen at creation (24 back … 3 ahead) and moved only by the `group.start` op: earlier re-posts bills lazily, later soft-deletes bill entries before it and is refused if a typed entry sits there.
20. **Opening balances are payments with `method = 'opening'`**, dated the last day of the cycle before the start (they move with `group.start`). They can't be edited, only removed. **Pool cash (`poolCash`) and withdrawal limits exclude them** — a debt is not cash.
21. **Away for a month** lives in `member_away`; bill postings (`ensureBillsPosted`) and the `member.away` op both split bills with `presentIn(members, away, cycle)`. Typed expenses keep their own split.
22. **Restore** (`entry.restore`, admin) brings back expenses, payments, bills and needs deleted in the last 7 days; the snapshot's `deleted` list is admins-only.
18. **Receipts, push subscriptions and `app_keys` are not in the SQL backup** (size / credentials). D1 Time Travel covers them for 30 days.

## Run it

```bash
npm test                       # money engine unit tests
npm run db:local               # apply migrations to the local D1
npm run dev                    # http://localhost:8787
BASE=http://127.0.0.1:8787 npm run test:api   # full API walk-through (needs dev running)
```

Local D1 state lives in `.wrangler/` (git-ignored). On a cloud-synced folder, prefer
`--persist-to` a local, non-synced folder if SQLite files misbehave.

## Deploy

See `DEPLOY.md`. One-time: `wrangler login`, `wrangler d1 create qtatie`, paste the id into `wrangler.jsonc`. Then `npm run deploy`.
