# قطاتي · Qtatie

**Split the monthly costs of any shared place — an istiraha, a flat, an office — without the awkwardness.**

### 👉 [Try it now — qtatie.m-althawani.workers.dev](https://qtatie.m-althawani.workers.dev)
Free, no download, no email or phone number. Open it on your phone and tap "Add to Home Screen".

<div dir="rtl">

**قسّم مصاريف الاستراحة أو الشقة أو المكتب بدون إحراج.** كم عليّ؟ مين ما دفع؟ وش نحتاج نشتري؟ — قطاتي يجاوب. مجاني، بدون تحميل، بدون رقم جوال أو إيميل.

</div>

Qtatie answers the three questions a shared place argues about every month:
**how much do I owe, who hasn't paid, and what do we still need to buy?**

🐱 Every group is a **قطة**; all of them together are your **قطاتي**.
Arabic-first, works in English. Installable web app — nothing to download, no account to create.

---

## What it does

- **This month, at a glance.** Your share, what you've paid, what's left — and overpayment carries forward as credit automatically.
- **Set up in one screen.** Say how many of you there are and قطاتي creates a seat per person, so every amount divides correctly from minute one — invitees claim their seat later.
- **Recurring bills, any rhythm.** Monthly, quarterly, every six months or yearly. Enter the amount the way you actually think about it — *for the whole period*, *per month*, or *per day* (the cleaner at 50/day follows the length of each month) — and see "≈ X each per month" as you type.
- **Your own expense types.** Start from ten built-ins, add what your place needs (شاليه, ماء صحي, ديزل…), drop what it doesn't. A type in use can't be deleted by accident.
- **Two ways to run the money.** A shared pool with a treasurer (the istiraha model), or everyone pays and the app settles up in the fewest transfers.
- **Everyone takes part, an admin decides.** Any member can add an expense or record a payment; it waits in the admin's inbox until approved. Or switch the group to "trust" mode.
- **Needs 🎯.** Propose "we need a TV", everyone votes, the admin approves — and when it's bought it becomes a split expense with no re-typing.
- **Many groups.** The istiraha, the flat, and the office — separate books, one app.
- **Fair splits.** Equal, by shares (someone who uses the place more pays 1.5×), or exact amounts. Splits always add up to the exact total, to the halala.
- **Share it.** Invite by link or code, send the month's summary to the WhatsApp group, nudge whoever is behind, or publish a read-only statement.
- **Six cat coats 🐈.** Apricot, Grey, Tuxedo, Calico, Siamese, Midnight — each one restyles the whole app *and* the mascot, right down to her eye colour (the tuxedo and midnight cats have gold eyes; the siamese has blue).
- **She talks back 🔊.** A pleased meow-and-purr when money lands, a chirp on approvals, a soft paw tap as you move around, and a grumpy meow when something is wrong. All synthesised in the browser — no audio files, nothing to download — and one switch turns it off.
- **Pet the cat.** Tap her anywhere she appears. That is the whole feature.
- **Your data.** CSV export any time; delete your account from inside the app. Only a display name and an emoji are ever stored — no phone number, no email, no ads.

## Running it

```bash
npm test                      # money engine unit tests
npm run db:local              # create the local database
npm run dev                   # http://localhost:8787
npm run test:api              # full API walk-through, against a running dev server
```

Needs Node 20+.
The demo data created during development lives in a separate store — `npm run dev:demo`.

Deploying to Cloudflare: see [DEPLOY.md](DEPLOY.md).
Research, product decisions and the roadmap: see [docs/PLAN.md](docs/PLAN.md).
Notes for AI coding agents (and humans): see [CLAUDE.md](CLAUDE.md).

## Contributing

Issues and pull requests are welcome — bug reports, translations, and ideas for shared-place use cases (istirahas, flats, offices, family houses). Please run `npm test` before opening a PR.

## License

[MIT](LICENSE). Fonts: Rubik, under the SIL Open Font License (`public/fonts/OFL.txt`).

## How it's built

Cloudflare Worker + D1, vanilla ES modules, **no build step and no runtime dependencies**.
One money engine (`public/js/shared/money.js`) runs on both the server and the phone, so
the numbers can never disagree. Money is stored as integer halalas; every group mutation
goes through a single op dispatcher that decides whether it applies now or waits for an admin.

Status: **v0.1.3** — live at https://qtatie.m-althawani.workers.dev
