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

`web/` is **Nerve**, a dashboard backed by Supabase. Its home page has one card per area. The **Health** card is a turning sphere: each section has its own patch, and a patch turns red when that section has a problem (for now, a lead stage with follow-ups due). Click a red patch, or its name under the sphere, to open what needs doing. The **Leads** card counts leads by stage and opens the board. The **Websites** card lists the client sites you look after. Click one to log problems and edits, tick them off, and keep notes such as logins and hosting. A site is an issue when it has an open problem, something past its due date, or it doesn't respond. While the dashboard is open it checks each site every 5 minutes. The browser can only tell whether a site answers, not whether its pages look right.

| Folder | What it holds |
|---|---|
| `web/index.html`, `dash.js`, `dash.css` | The dashboard home |
| `web/cards/` | Dashboard cards. `core.js` is the Health sphere |
| `web/leads/` | The lead board |
| `web/shared/` | What every page uses: Supabase settings, fonts, colours, and the sign-in |

Signing in on one page signs you in on all of them. An open dashboard tab updates by itself when you change something on the board.

The board (`web/leads/`): sign in, import CSVs, and each business becomes a card you drag from Not called to Won. Click a card for its details, notes and follow-up date. Not interested leads leave the active stages but can be restored from the **Not interested** column, which is folded away after Won. Importing a business again updates its details and keeps its stage and notes.

1. Create a project at supabase.com.
2. SQL Editor → New query → paste `supabase/schema.sql` → Run. If you set this up before the Websites card existed, run `supabase/add-sites.sql` the same way instead. It only adds the two website tables.
3. Authentication → Users → Add user → create your email and password (tick auto-confirm).
4. Authentication → Sign In / Providers → turn off "Allow new users to sign up".
5. Put the project URL and **publishable** key in `web/shared/config.js`. Never use the secret key there.
6. To use it locally in VS Code, install the Live Server extension and click **Go Live** in the status bar. This project tells it to serve only the `web` folder, so Nerve opens at http://127.0.0.1:5500/ and the board at /leads/.
7. To put it online with GitHub Pages: push this project to a GitHub repo on the `main` branch, then set Settings → Pages → Source to **GitHub Actions**. Every push to `main` then publishes the `web` folder. `.gitignore` keeps `.env` and all CSVs out of the repo; don't upload files through the GitHub website, which ignores it.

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
