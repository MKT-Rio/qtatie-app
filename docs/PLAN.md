# قطاتي · Qtatie — research, decisions, roadmap

_Written 2026-09-12._

## 1. The problem

A group shares a place — an istiraha, a shared flat, an office, a family house —
and splits its running costs every month: rent, electricity, the cleaner, internet,
plus one-off purchases ("we need a TV"). Today that lives in a WhatsApp group and one
person's head. Nobody is sure who paid, who's behind, who overpaid, and asking
feels awkward.

A simple trip ledger (cash in from people, spend by category, running
balance) solves this for a single trip run by one owner. Qtatie generalises it:
recurring monthly cycles, many members editing, admin approval, many groups.

## 2. Market scan (Sep 2026)

| App | Strength | Gap for a shared place |
|---|---|---|
| Splitwise | Familiar, recurring bills | Daily cap on free entries + ads since 2024; everyone needs an account |
| Tricount / Splid | No-signup, simple | Trip-focused; **no recurring bills** |
| Settle Up | Web + mobile | Recurring bills are paid-only |
| Flatastic / Flatify | Chores + shopping + pot | Western flat-share focus, no Arabic |
| قطة - Qatta (iOS) | Arabic, trip splitting, smart settle-up | Trips, iOS-only, no monthly dues/approval |
| قطة استراحتي (iOS) | Istiraha monthly subscription + arrears + PDF | Single treasurer's tool — members can't participate |
| قطة بلس, قطه احسب ديونك | Arabic debt tracking | Generic |

**Opening:** nobody combines (1) the Saudi *monthly-dues + pool + treasurer* model,
(2) many-member collaboration with **admin approval**, (3) a **voted wishlist** that
turns into a split expense, (4) many groups, in (5) an install-free Arabic-first web app.

**Name (decided 2026-09-12):** the product is **قطاتي / Qtatie** — "my cats" — and a single group is a **قطة**.
That reads naturally in Saudi Arabic (a قطة is exactly what these groups are called), and it is more
distinctive than the bare "قطة" used by at least four existing App Store apps (Qatta, قطة استراحتي,
قطة بلس, قطه احسب ديونك). A SAIP trademark check is still a pre-launch task. The name lives in
`i18n.app` + `manifest.webmanifest` + `index.html`, so a rename stays cheap.

## 3. Product decisions

| Decision | Choice | Why |
|---|---|---|
| Money model | **Pool (صندوق) or Split** per group | Istirahas run on a treasurer; flats often "whoever pays gets credit". One engine: the pool is just another account. |
| Cycle | Month with a configurable start day (1st or **payday 27th**) | Saudi salaries land ~27th. |
| "What do I owe?" | opening balance + this month's share − paid | Overpayment carries forward as credit automatically. |
| Approval | Strict (default) or Trust | Admin OKs every member change; trust mode lets members edit their own records. |
| Sign-in (v1) | **No signup** — name + device session; link-a-device code; lost phone = rejoin & claim your name, admin approves | Zero friction (Tricount-style) and zero cost. |
| Wishlist | Propose → vote → approve → "bought" creates the split expense | "We need a TV" becomes a decision, then a bill, with no re-typing. |
| Sharing | Invite link/code, WhatsApp summary + nudges, optional read-only public link | WhatsApp is where these groups already live. |
| Fun | Cat mascot with moods you can pet, six cat coats that restyle the app, synthesised meows/purrs, confetti, on-time streaks, Saudi-dialect copy | قطة = cat. A cozy, low-stakes feel makes money talk less awkward — and the coat picker gives people something to own. |

## 4. Architecture

- **Cloudflare Workers + D1 + static assets**. Global, fast, free tier to start.
- **No build step, no runtime dependencies.** Vanilla ES modules; the only third-party request is Google Fonts (Rubik).
- **One money engine** (`public/js/shared/money.js`) imported by both Worker and browser; unit-tested.
- **Integer minor units** everywhere; largest-remainder splits (always sum exactly).
- **Op dispatcher** — one endpoint, one table of ops (role, approval, validate, apply). Pending changes are stored normalised and re-validated on approval.
- **Lazy recurring posting** — first request in a new cycle posts that cycle's bills; a unique `(bill_id, cycle)` index makes it race-safe. No cron needed for correctness.
- **Cheap sync** — clients poll `/rev` (one row) every 15s while visible; full snapshot only on change. Keeps D1 reads far below the free cap.
- **Security** — session token hashed (SHA-256) in D1, HttpOnly/Secure/SameSite=Lax cookie, CSRF header + Origin check, strict CSP, rate limits on unauthenticated endpoints, input validation on every field, CSV formula-injection guard, no ids in the public view.
- **Privacy (PDPL-ready)** — stores only a display name and emoji. In-app account deletion (keeps the name on old records so others' books still balance) and CSV export.

## 5. Roadmap to public launch

**v0.1 — this build (MVP)**
Groups, members (incl. placeholders & weights), recurring bills, expenses with 3 split modes,
payments, pool/split modes, monthly dues + credit, settle-up, wishlist with votes, approval
inbox, invite/join/claim, link device, public link, CSV export, account deletion, AR/EN, dark mode, PWA.

**v0.1.1 — 2026-09-12, after first use**
Setup rebuilt around what people actually know on day one: headcount (seats created automatically),
bill rhythm (monthly → yearly), amount basis (whole period / per month / per day), editable expense types,
and a live "≈ X each per month" figure while filling the form.

**v0.1.2 — 2026-11-01**
Complete a group (read-only, final summary, reopen). Trip/project mode (one period). Foreign-currency
expenses with a typed rate. Receipt photos (D1, compressed in the browser). Web Push reminders and admin
alerts (no third party). Statement as image/PDF. Invite QR. Completed groups folded on home.

**v0.1.3 — 2026-11-25**
Pick the month a group starts in (create form and settings): earlier back-posts the recurring bills,
later retires them. Month navigation stops at the start. Opening balances per member. Trip dates.
Away for a month (no share of that month's bills). Hijri date display (per device). Treasurer's cash
report for pool groups. New-month banner + admin push to send the summary. Restore deletes (7 days).

**v0.2 — before inviting real users**
- Deploy to Cloudflare + custom domain; privacy policy + terms pages (Arabic + English).
- **Passkeys** as an optional "secure my account" step (no third party; Workers Web Crypto).
- **Web Push** reminders ("payday — your قطة is 1,200") and admin alerts for new requests.
- QR code for invites (vetted library, vendored).
- Receipt photos (R2) on expenses.
- Monthly statement as a shareable image/PDF.

**v0.3 — public beta**
- Phone OTP sign-in (Saudi provider, e.g. Unifonic/Authentica) as an alternative to device sessions.
- Offline write queue (client ids already make creates idempotent).
- Hijri date display option; new Saudi Riyal symbol (U+20C1) once fonts support it.
- Analytics (privacy-friendly, aggregate only), error monitoring.
- Store presence: TWA (Google Play) / Capacitor (App Store) wrappers around the PWA.

**Later**
- Bank-transfer deep links / SARIE IPS references; STC Pay links.
- "Qtatie Plus" for big groups: PDF reports, unlimited history, WhatsApp reminders.

## 6. 💼 Business angle

- **Free core, paid convenience.** Keep splitting free (Splitwise's cap is the #1 complaint).
  Charge group admins (not every member) for reports, reminders, receipt storage — SAR 9–15/month per group or a yearly plan.
- **B2B:** istiraha/chalet rental operators and shared-housing managers (workers' housing,
  student housing) need exactly this ledger for many units — a dashboard tier.
- **Distribution:** every invite is a WhatsApp link — the product markets itself inside the groups that use it.
- **Cost:** Cloudflare free tier covers thousands of groups; the Workers Paid plan ($5/month) covers far more.
