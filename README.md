# lead-finder

Finds businesses on Google Maps that need a website:

| Status | Meaning |
|---|---|
| `NO_WEBSITE` | No website listed on Google |
| `SOCIAL_ONLY` | "Website" is Facebook / Instagram / Linktree / dead `business.site` etc. |
| `BROKEN` | Site is down, errors, or is a parked/expired domain |
| `OUTDATED` | Footer copyright <= cutoff year (default: last year), or 2+ old-tech signals (no HTTPS, not mobile-friendly, old jQuery/WordPress, Flash...) |

Output is a CSV sorted by lead score (best leads first; established businesses with more reviews rank higher).

## Setup

1. Google Cloud Console → create a project → enable **Places API (New)** → create an API key.
2. `copy .env.example .env` and paste the key in.

## Run

```
node lead-finder.mjs -c "plumber,electrician,hair salon,auto body shop" -l "Raleigh NC,Cary NC"
node lead-finder.mjs -q "dentist in Garner NC"
node lead-finder.mjs --queries-file queries.txt -o raleigh.csv
node lead-finder.mjs --check-url https://somebusiness.com   # test one site
```

Google returns at most 60 results per query, so use narrow queries (neighborhoods, nearby towns, specific trades) for more coverage. Duplicates across queries are removed.

## Viewing leads

Open `viewer.html` in your browser (double-click it) and drop in one or more CSVs. You can search, filter by status, category or outcome, and sort by any column. Phone numbers are click-to-call. Log each call's outcome, a follow-up date and notes; rows whose follow-up date has arrived are highlighted.

Notes are saved in your browser, but use **Export all** regularly as a backup. Loading an exported file back in restores your notes.

## Website with a database (Supabase)

`web/` is **Nerve**, a dashboard backed by Supabase. Its home page has one card per area. The **Health** card is a turning sphere with one patch on its outside for each website, and nothing else out there. A patch turns red when its site has an issue; click it to open the site. Give sites a category (e.g. Auto repair) and, once there are two or more, the sphere shows one patch per category instead: click one to zoom in to its sites, and **All websites** (or Esc) to go back. A category shows at most 12 sites per patch; past that it splits into "Auto repair 2" and so on. Patches keep their place when sites are added. Under the sphere are only the things that need you: a chip for each category (click it for a searchable list of its sites), each failing site (the first 8, then "+N more"), and each lead stage with follow-ups due. Drag the sphere to turn it. The **Leads** card counts leads by stage and opens the board. The **Websites** card lists the client sites you look after. Click one to log problems and edits, tick them off, and keep notes such as logins and hosting. You can also add a site from the Leads board: paste the address of the site you built into a lead's **New site link**, and it appears in Websites with the lead's name and Google category, already being checked. A site is an issue when it has an open problem, something past its due date, or its check fails. The check-sites function (below) visits every site every 5 minutes, even when Nerve is closed, and saves the status code: 200 is fine, while a 404, a 500, no answer in 10 seconds, an SSL problem or a refused connection turns the site red. Until that function is set up, Nerve checks from your browser while it is open, which can only tell whether a site answers at all.

| Folder | What it holds |
|---|---|
| `web/index.html`, `dash.js`, `dash.css` | The dashboard home |
| `web/cards/` | Dashboard cards. `core.js` is the Health sphere |
| `web/leads/` | The lead board |
| `web/shared/` | What every page uses: Supabase settings, fonts, colours, and the sign-in |

Signing in on one page signs you in on all of them. An open dashboard tab updates by itself when you change something on the board.

The board (`web/leads/`): sign in, import CSVs, and each business becomes a card you drag from Not called to Won. Click a card for its details, notes and follow-up date. Not interested leads leave the active stages but can be restored from the **Not interested** column, which is folded away after Won. Importing a business again updates its details and keeps its stage and notes.

1. Create a project at supabase.com.
2. SQL Editor → New query → paste `supabase/schema.sql` → Run. If you set this up before the Websites card existed, run `supabase/add-sites.sql` the same way instead. It only adds the two website tables. To add categories to an existing setup, run `supabase/add-categories-and-links.sql` too.
3. Authentication → Users → Add user → create your email and password (tick auto-confirm).
4. Authentication → Sign In / Providers → turn off "Allow new users to sign up".
5. Put the project URL and **publishable** key in `web/shared/config.js`. Never use the secret key there.
6. To use it locally in VS Code, install the Live Server extension and click **Go Live** in the status bar. This project tells it to serve only the `web` folder, so Nerve opens at http://127.0.0.1:5500/ and the board at /leads/.
7. To put it online with GitHub Pages: push this project to a GitHub repo on the `main` branch, then set Settings → Pages → Source to **GitHub Actions**. Every push to `main` then publishes the `web` folder. `.gitignore` keeps `.env` and all CSVs out of the repo; don't upload files through the GitHub website, which ignores it.

### Site status checks (check-sites)

One-time setup, all in the Supabase dashboard:

1. SQL Editor: run `supabase/add-site-checks.sql`. It adds the columns the results are saved in.
2. Edge Functions → Deploy a new function → Via Editor. Name it `check-sites`, replace the sample code with all of `supabase/functions/check-sites/index.ts`, and deploy.
3. In the function's settings, turn **off** JWT verification (the switch may be called "Verify JWT with legacy secret" or "Enforce JWT verification"). The function checks who is calling it itself, so the schedule can reach it.
4. Edge Functions → Secrets: add `CHECK_SECRET` with a long random value, such as a password from your password manager.
5. SQL Editor: open `supabase/schedule-site-checks.sql`, replace `PASTE-THE-SAME-SECRET-HERE` with that same value, and run it. Don't commit the file with the secret in it.

From then on every site is checked every 5 minutes. In Nerve, **Check now** asks the function to check that site straight away. With the Supabase CLI, `supabase functions deploy check-sites --no-verify-jwt` does steps 2 and 3.

Answers from 200 to 399 count as fine. A site behind bot protection (such as Cloudflare) may answer 403 to automated visits; if that happens, the error shows in the site's panel.

To bring over notes from the old `viewer.html`, use its **Export all** and import that CSV on the site.

## Staying free

Google gives 1,000 free Text Search Enterprise requests per month, then charges $35 per 1,000. Google doesn't let you lower the daily Text Search quota, so the script enforces its own limit:

- It stops at **500 requests per month**, half the free allowance (change with `--monthly-limit`). The count is stored in `usage.json` and resets each month.
- `node lead-finder.mjs --usage` shows how many you've used.
- The count only covers this script on this computer. Don't use the same API key anywhere else.
- Backup warning: in Cloud Console, Billing → Budgets & alerts, set a $1 budget so you get an email if any charge appears.

## Raleigh, NC presets

Trades that often have no site or an old one (PowerShell; in Command Prompt use ^ instead of ` at line ends):

```
node lead-finder.mjs -o raleigh-trades.csv `
  -c "plumber,electrician,HVAC contractor,roofer,handyman,painter,pressure washing,tree service,landscaping,lawn care" `
  -l "Downtown Raleigh NC,North Raleigh NC,North Hills Raleigh NC,Garner NC,Knightdale NC,Wake Forest NC"

node lead-finder.mjs -o raleigh-local.csv `
  -c "barber shop,hair salon,nail salon,auto repair,auto body shop,house cleaning,tailor,florist,food truck,daycare" `
  -l "Raleigh NC,Cary NC,Apex NC,Morrisville NC,Fuquay-Varina NC,Holly Springs NC"
```

Each command above is 60 searches. At the default 3 pages per search that's up to 180 API requests, so running both uses up to 360 of the script's 500-per-month limit. Add `--pages 1` to stretch the free allowance (up to 20 results per search instead of 60).
