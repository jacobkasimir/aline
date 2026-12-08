# Deploying Aline

Aline is one static PWA (Cloudflare Pages) plus an optional Supabase project (accounts, sync,
Web Push). Without Supabase the app runs fully in guest mode: all data stays in the browser.

> **Status of this repository:** everything below is prepared in code (migrations, Edge
> Functions, headers, manifest). No Cloudflare account, Supabase project, DNS record or secret
> has been created by the migration work. You do the steps below yourself, once.

What you need: a GitHub account with this repository, Node.js 20+, and about 45 minutes.
Commands are run in the repository folder. Placeholders look like `<project-ref>`.

| Piece | Where | Public? |
| --- | --- | --- |
| `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`, `VITE_VAPID_PUBLIC_KEY` | Cloudflare Pages build variables | yes, compiled into the JS bundle |
| `VAPID_PRIVATE_KEY`, `VAPID_PUBLIC_KEY`, `VAPID_SUBJECT`, `CRON_SECRET`, `ALLOWED_ORIGINS` | Supabase Edge Function secrets | no |
| `aline_project_url`, `aline_cron_secret` | Supabase Vault (read by the cron job) | no |
| service-role / secret key | only inside Supabase (injected into Edge Functions automatically) | **never** put it anywhere else |

---

## 1. Create a Cloudflare account

1. Go to <https://dash.cloudflare.com/sign-up>, sign up with e-mail and password, and confirm the e-mail.
2. Enable two-factor authentication (*My Profile → Authentication*). The account will control your
   production domain.
3. No paid plan is needed: Cloudflare Pages' free plan covers this app (static files, unlimited
   requests, 500 builds/month).

## 2. Connect the GitHub repository

Two ways; pick one. **This deployment uses option B** (project `aline`, https://aline-3kg.pages.dev).

**A – Cloudflare Git integration:** *Workers & Pages → Create → Pages → Connect to Git*, authorise
the *Cloudflare Workers and Pages* GitHub app for this repository only. Builds then run on
Cloudflare. (A project created this way cannot later switch to direct upload, and vice versa.)

**B – GitHub Actions + direct upload** ([`.github/workflows/deploy.yml`](.github/workflows/deploy.yml)):
the workflow runs typecheck, lint, tests and the build, then uploads `dist/` with Wrangler.
1. Create the Pages project once (direct upload): `npx wrangler pages project create aline --production-branch main`.
2. Cloudflare dashboard → *My Profile → API Tokens → Create Token → Custom token*: permission
   **Account · Cloudflare Pages · Edit**, account resources: only your account. Copy the token.
3. In the repository folder (with `gh auth login` done):
   ```bash
   gh secret set CLOUDFLARE_API_TOKEN          # paste the token when asked
   gh secret set CLOUDFLARE_ACCOUNT_ID --body <account-id>
   gh variable set VITE_SUPABASE_URL --body https://<project-ref>.supabase.co
   gh variable set VITE_SUPABASE_PUBLISHABLE_KEY --body sb_publishable_…
   gh variable set VITE_VAPID_PUBLIC_KEY --body <vapid-public-key>
   ```

Result: every push to `main` deploys production; every pull request from this repository gets a
preview URL (`https://<branch>.<project>.pages.dev`). Preview deployments are not indexed by
search engines.

## 3. Deploy the frontend

Build settings in the "Set up builds and deployments" screen:

| Setting | Value |
| --- | --- |
| Framework preset | *None* (or *Vite*) |
| Build command | `npm run build` |
| Build output directory | `dist` |
| Root directory | *(empty)* |
| Environment variable `NODE_VERSION` | `22` |

With option A, set the three `VITE_*` build variables in the Pages project (*Settings → Variables
and Secrets*, for **Production** and **Preview**); with option B they are GitHub repository
variables (step 2). Leave them empty for a guest-only build. They are build-time values, so
deploy again after changing them.

Click **Save and Deploy**. After about a minute the app is live at `https://<project>.pages.dev`.

What the repository already configures:

- **SPA routing:** there is no `404.html`, so Cloudflare Pages serves `index.html` for unknown
  paths (e.g. `/notes/123`). Inside the installed app the service worker does the same offline.
- **Headers:** [`public/_headers`](public/_headers) sets a Content-Security-Policy (only your own
  origin and `*.supabase.co` may be contacted), HSTS, `nosniff`, a strict referrer policy, and
  caching (`/assets/*` immutable, `sw.js` / `index.html` / manifest always revalidated so updates
  reach installed apps).
- **HTTPS:** Pages always serves HTTPS; the service worker, Web Push and installation require it.
- `wrangler.toml` documents the output folder. A manual deployment without Git is possible with
  `npm run deploy:preview` (runs `wrangler pages deploy dist`, asks you to log in).

**Custom domain (optional):** *Pages project → Custom domains → Set up a domain*. If the domain is
on Cloudflare DNS the record is created for you. Afterwards update the Supabase URLs (step 5) and
`ALLOWED_ORIGINS` (step 7) to the new origin.

**Moving from the old Netlify site:** browser storage belongs to an origin, so data does not move
by itself. On the old URL open *Einstellungen → Sicherung & Daten → Alles exportieren*, then on the
new URL import the file (*Zusammenführen*) – or sign in on both and let sync carry it. Details in
[docs/MIGRATION.md](docs/MIGRATION.md).

## 4. Create the Supabase project

1. Sign up at <https://supabase.com/dashboard>, enable two-factor authentication.
2. **New project**: pick a name (e.g. `aline`), a strong database password (store it in a password
   manager – you need it for `supabase link`), and the region closest to you (e.g. *Frankfurt* /
   `eu-central-1` for Germany).
3. When the project is ready, open *Project Settings → API* (or *API Keys*) and note:
   - **Project URL** `https://<project-ref>.supabase.co` → `VITE_SUPABASE_URL`
   - **Publishable key** (`sb_publishable_…`; older projects: the *anon* key) →
     `VITE_SUPABASE_PUBLISHABLE_KEY`

   Do **not** copy the *secret* / *service_role* key anywhere: it bypasses row-level security.
4. Install the CLI and link this folder:

   ```bash
   npx supabase login
   npx supabase link --project-ref <project-ref>
   ```

## 5. Configure authentication

In the dashboard under **Authentication**:

1. **URL Configuration**
   - *Site URL*: `https://<project>.pages.dev` (or your custom domain).
   - *Redirect URLs*: add `https://<project>.pages.dev/**`, your custom domain with `/**`, and –
     if you want to sign in on preview deployments – `https://*.<project>.pages.dev/**`. For local
     development also `http://localhost:5173/**` and `http://localhost:4173/**`.
2. **Sign In / Providers → Email**: enabled; *Confirm email* **on**; *Secure email change* on.
   Minimum password length 8 (the app enforces letters and digits).
3. **Emails → Templates.** Aline lets users type a 6-digit code instead of clicking a link. This
   matters on iPhone: a link opens Safari, whose storage is separate from the installed app.
   German templates with the code (`{{ .Token }}`) are in [`supabase/templates`](supabase/templates)
   and referenced from `supabase/config.jsonc`. **Supabase allows custom templates only with your
   own SMTP server (step 4)**; on the free plan with the built-in mailer the default English
   templates (link only) stay active. Until then use e-mail + password in the installed app: confirm
   the address once via the link (in any browser), then sign in with the password in the app.
   Set *E-mail OTP length* to 6 (the app's code field expects 6 digits).
4. **SMTP (strongly recommended for production):** Supabase's built-in mailer only sends a few
   messages per hour and only to team members. Under *Authentication → Emails → SMTP Settings*
   connect a provider (e.g. Postmark, Resend, Amazon SES, Brevo) with a sender on your domain.
5. *Rate Limits*: the defaults are fine; keep *e-mails per hour* above the number of sign-ups you
   expect.

Local development uses [`supabase/config.jsonc`](supabase/config.jsonc) (`npx supabase start`);
it mirrors these settings for `localhost`.

## 6. Apply the database migrations

```bash
npx supabase db push --remote
```

(Newer CLI versions target a local Docker stack by default; `--remote` uses the linked project
from `npx supabase link --project-ref <project-ref>`. The CLI asks for confirmation before it
changes the hosted project.)

This applies, in order, the files in [`supabase/migrations`](supabase/migrations):

| Migration | Contents |
| --- | --- |
| `…100000_sync.sql` | devices, `sync_entities` (one row per record, JSON + revision), idempotency log, conflicts; RLS on every table; the `sync_push` / `sync_pull` / conflict RPCs |
| `…100100_push.sql` | push subscriptions, notification settings (quiet hours, time zone), delivery log; dispatcher functions callable only by the service role |
| `…100200_realtime.sql` | adds the content-free `sync_state` table to Realtime (devices are only told "something changed") |
| `…100300_cron.sql` | enables `pg_cron` + `pg_net`, schedules the push dispatcher (every minute) and weekly cleanup |
| `…100400_search_path.sql` | pins `search_path` on the sync helper functions (Supabase security advisor) |
| `20261208100000_mcp.sql` | Claude connector (step 10): finance lock for OAuth tokens (restrictive RLS on `sync_entities` and `sync_conflicts`), `devices.oauth_client_id`, and `mcp_create_transaction` (create-only entry for transactions) |
| `20261208100100_mcp_devices.sql` | Claude connector: an OAuth token only sees and changes its own device row; `mcp_create_transaction` only accepts that device |

Check afterwards: *Database → Tables* shows RLS **enabled** on every table, and *Advisors →
Security* reports no errors. The repository tests the same SQL against a real Postgres
(`npm run test:sql`): RLS isolation between users, idempotency, merges, conflicts, push claims.

## 7. Configure the secrets

Generate a random cron secret (any 32+ random characters):

```bash
openssl rand -hex 32
```

Set the Edge Function secrets (VAPID values come from step 8; you can set them together):

```bash
npx supabase secrets set \
  CRON_SECRET=<random-hex> \
  ALLOWED_ORIGINS=https://<project>.pages.dev,https://<your-domain> \
  VAPID_SUBJECT=mailto:<your-address> \
  VAPID_PUBLIC_KEY=<public-key> \
  VAPID_PRIVATE_KEY=<private-key>
```

`SUPABASE_URL`, `SUPABASE_ANON_KEY` and `SUPABASE_SERVICE_ROLE_KEY` are injected into Edge
Functions by Supabase; do not set them yourself.

Store the same cron secret and the project URL in **Vault** (SQL editor in the dashboard):

```sql
select vault.create_secret('https://<project-ref>.supabase.co', 'aline_project_url');
select vault.create_secret('<the same random-hex>', 'aline_cron_secret');
```

Deploy the Edge Functions:

```bash
npx supabase functions deploy push-dispatch --no-verify-jwt --use-api   # called by cron with CRON_SECRET
npx supabase functions deploy push-test --use-api                       # requires a signed-in user
npx supabase functions deploy delete-account --use-api                  # requires a signed-in user
```

`--use-api` bundles the functions on Supabase's servers. Without it the CLI pulls the
`edge-runtime` Docker image (about 1 GB) and bundles locally; Aline needs no Docker at all.

Finally add the build variables in Cloudflare Pages (*Settings → Variables and Secrets*, both
Production and Preview) and redeploy (*Deployments → … → Retry deployment*, or push a commit):

```
VITE_SUPABASE_URL=https://<project-ref>.supabase.co
VITE_SUPABASE_PUBLISHABLE_KEY=sb_publishable_…
VITE_VAPID_PUBLIC_KEY=<public-key>
```

For local development copy [`.env.example`](.env.example) to `.env.local` and fill in the same
three values (`.env.local` is git-ignored).

## 8. Configure Web Push and VAPID keys

Web Push needs one key pair per deployment ("VAPID"). Generate it once:

```bash
npx web-push generate-vapid-keys
```

- Public key → `VAPID_PUBLIC_KEY` (function secret) **and** `VITE_VAPID_PUBLIC_KEY` (Pages build
  variable). Both must be identical.
- Private key → `VAPID_PRIVATE_KEY` (function secret only).
- `VAPID_SUBJECT` → `mailto:` address or `https://` URL where push services can reach you.

Keep the pair stable. If you ever replace it, every device's subscription becomes invalid; the app
detects the changed key and re-subscribes the next time the user opens *Einstellungen →
Benachrichtigungen* and taps *Auf diesem Gerät aktivieren*.

Platform notes users see in the app:

- **iPhone / iPad (iOS 16.4+):** push works only after *Teilen → Zum Home-Bildschirm* and opening
  Aline from the home screen. The app shows these steps and never asks for permission in a
  Safari tab.
- **Android, Windows, macOS (Chrome, Edge, Firefox, Safari 16+):** works in the browser and in the
  installed app.
- Permission is requested only after the user taps *Aktivieren* on that device.
- Guests (no account) get notifications only while Aline is open; the app says so.

## 9. Activate scheduled reminders

The cron migration already scheduled the jobs; they start working as soon as both Vault secrets
(step 7) exist. Verify in the SQL editor:

```sql
select jobname, schedule, active from cron.job;                       -- aline-push-dispatch, aline-prune
select status, return_message, start_time from cron.job_run_details
  order by start_time desc limit 5;                                   -- should be "succeeded"
select status_code, created from net._http_response order by created desc limit 5;  -- 200
```

How it works: reminders sync to the server like any other record. Every minute the dispatcher
claims reminders whose time has come (idempotently – each occurrence is sent at most once, with
up to 3 retries), skips users in their quiet hours (evaluated in the user's IANA time zone, so DST
is handled), sends one push per enabled device and removes subscriptions the push service
reports as expired. Notifications therefore arrive within about a minute of the due time.

To pause all push delivery: `select cron.unschedule('aline-push-dispatch');`
(re-enable by running the `cron.schedule` statement from the migration again).

## 10. Connect Claude (MCP connector)

Optional. Lets Claude (claude.ai, Claude app) work with Aline as a custom connector: create
tasks and notes, link them, log habits, and add finance transactions. Claude **cannot read
spending totals or budgets**; it only creates transactions. Access goes through Supabase's OAuth
server, so every Claude connection is a grant you can revoke in the app.

**a) Signing keys.** *Project Settings → JWT Keys*: the project must use **asymmetric signing
keys** (tokens carry a `kid`). The function rejects legacy HS256 tokens. New projects have this by
default; on older ones use *Migrate JWT secret*, then rotate to an ECC (P-256) or RSA key.

**b) OAuth server.** *Authentication → OAuth Server* (hosted dashboard; `supabase/config.jsonc`
only affects local development):
1. Enable the OAuth server.
2. Enable **dynamic client registration** (Claude registers itself).
3. Set the authorization path / URL to `https://<app-domain>/oauth/consent`.

**c) Migration.**

```bash
npx supabase db push --remote   # applies 20261208100000_mcp.sql and 20261208100100_mcp_devices.sql
```

This adds the finance lock for OAuth tokens (restrictive RLS on `sync_entities` and
`sync_conflicts`), the column `devices.oauth_client_id` with the rule that an OAuth token only
sees its own device, and `mcp_create_transaction`.

If `db push` refuses because the remote migration history lists versions that are not in
`supabase/migrations` (or the other way round, e.g. migrations applied by hand in the SQL
editor), compare with `npx supabase migration list --remote` and mark each version that is already
applied remotely:

```bash
npx supabase migration repair --remote --status applied <version>   # e.g. 20261207100400
```

Then run `db push --remote` again. Only mark versions whose SQL really is in the database.

**API row limit.** *Project Settings → Data API → Max rows* must be **at least 1000**: the
connector reads lists in pages of 1000 rows and stops at the first shorter page.

**d) Deploy the function.** It validates OAuth tokens itself, so the gateway must not require a
JWT for the unauthenticated discovery request (this is also set in `supabase/config.jsonc`):

```bash
npx supabase functions deploy mcp --no-verify-jwt --use-api
```

Do not deploy with a frozen lockfile (`--frozen`): `supabase/functions/deno.lock` does not yet
list the MCP dependencies. The function imports `shared/sync` via a relative path; the CLI
bundles it on deploy. If the deploy fails to resolve it, mirror the folder into
`supabase/functions/_shared/sync` and re-run the sync tests. Optionally run
`deno check supabase/functions/mcp/index.ts` first (watch for duplicate `SupabaseClient` type
errors).

The Edge runtime must provide `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` (or
`SUPABASE_PUBLISHABLE_KEYS`); Supabase injects them. If they are missing, requests fail with a
500 before reaching the handler: check *Edge Functions → mcp → Logs*.

**e) Verify from the command line:**

```bash
# 1. Unauthenticated call must be 401 with a resource_metadata hint on the public origin
curl -i -X POST https://<project-ref>.supabase.co/functions/v1/mcp
#    → HTTP/2 401, www-authenticate: Bearer resource_metadata="https://<project-ref>.supabase.co/functions/v1/mcp/oauth-protected-resource"

# 2. Protected-resource metadata
curl -s https://<project-ref>.supabase.co/functions/v1/mcp/oauth-protected-resource
#    → "resource": ".../functions/v1/mcp", "authorization_servers": ["https://<project-ref>.supabase.co/auth/v1"]

# 3. Authorization server metadata exists
curl -s https://<project-ref>.supabase.co/auth/v1/.well-known/oauth-authorization-server
```

**f) Add it in Claude.** claude.ai → *Settings → Connectors → Add custom connector*, URL
`https://<project-ref>.supabase.co/functions/v1/mcp`. Claude opens Aline's consent page
(`/oauth/consent`). Sign in there with **e-mail + password**; magic-link and e-mail-confirmation
flows lose the pending `authorization_id`. Signing in on that page also registers this browser as
a sync device. Approve. The first tool call creates one device named "Claude" in the device list.

**g) Revoke access.** In Aline: *Einstellungen → Konto & Synchronisierung → Verbundene Apps* →
*Zugriff entziehen*. This revokes the grant (Claude gets no new tokens) and removes Claude's
device. Access ends **at the latest when Claude's current access token expires** (about an hour,
the project's JWT expiry); calls within that window still work and may register a "Claude"
device again. Such a leftover device, whose app no longer has a grant, shows the normal remove
button in the device list. While the grant exists, Claude's device is managed under *Verbundene
Apps* instead.

**h) Account protection.** Connector tokens are refused by `delete-account` and `push-test`
(403). Supabase Auth itself also accepts them for `PUT /auth/v1/user` (change e-mail or
password) unless reauthentication is required: enable *Authentication → Providers → Email →
Secure password change* (and *Secure email change*) so a token alone can't take over the
account.

**Known limitations (v1)**
- `[[wikilinks]]` in notes written by Claude become links only after the note is edited once in
  the app (synced notes do not rebuild the link index).
- Renaming a task through Claude does not update `[[old title]]` links in notes.
- Only tokens issued through the OAuth server work; Aline's own session tokens are answered with 403.

**End-to-end check** (after deploying; needs a phone or second device for the sync part)
- [ ] The three `curl` checks in (e) return the expected results.
- [ ] The connector only works with OAuth tokens: the successful tool call in Claude proves the
      OAuth token is accepted, and an app session token is refused with 403
      `oauth-client-required`:
      ```bash
      # access_token of a signed-in Aline session: DevTools → Application → Local Storage →
      # sb-<project-ref>-auth-token → "access_token"
      curl -s -X POST -H "Authorization: Bearer <app access_token>" \
        https://<project-ref>.supabase.co/functions/v1/mcp
      ```
      (To look at the claims of any token, decode its middle part:
      `cut -d. -f2 <<<"$TOKEN" | tr '_-' '/+' | base64 -d` — append `=` until it decodes; an OAuth
      token has `client_id` and `"role":"authenticated"`.)
- [ ] Exactly one device "Claude" appears after the first tool call (not one per call).
- [ ] In claude.ai: "I want to apply to Company X, deadline Friday" → a task and a note are
      created and linked, and both appear on the phone after sync.
- [ ] "How much did I spend this month?" → Claude cannot answer (no read access to finance).
- [ ] "Log 12.50 EUR lunch" → the transaction appears in Aline.
- [ ] Revoke under *Verbundene Apps*. Note how long Claude keeps working (expected: until its
      access token expires, at most about an hour) and whether a "Claude" device comes back in
      that window; if it does, it can be removed with the normal remove button. After that
      Claude needs to reconnect.
- [ ] A connector token is refused by `delete-account` (403 `oauth-client-forbidden`). Without
      the token at hand, this is covered by the function code and `tests/mcp/oauth-claims.test.ts`.
- [ ] With *Secure password change* on (h), changing the password with a connector token
      (`PUT /auth/v1/user`) asks for reauthentication instead of succeeding.

## 11. Test the production application

Work through this list on the production URL after each significant release.

**PWA**
- [ ] Chrome DevTools → *Application → Manifest*: no errors, icons shown, "Installable".
- [ ] Install on desktop (address-bar install icon) and on Android (*App installieren*); on iPhone
      via *Teilen → Zum Home-Bildschirm*. The app opens standalone, without browser UI.
- [ ] Airplane mode → open the installed app: it starts and shows your data.
- [ ] Push a trivial commit; within an hour (or on the next app start) the app shows *„Eine neue
      Version von Aline ist verfügbar“*; *Später* keeps working, *Jetzt aktualisieren* reloads
      without losing a note being edited.

**Accounts and sync** (use two devices, e.g. phone + computer)
- [ ] Register with e-mail + password; the confirmation e-mail arrives; the code works in the
      installed iPhone app.
- [ ] Sign in with an e-mail code only (passwordless); sign out; *Passwort vergessen* → reset.
- [ ] First sign-in on a device that already has data: the dialog offers *Zusammenführen*,
      *Nur Kontodaten verwenden* (asks for an export first) and *Sicherung exportieren*; after
      merging there are no duplicates.
- [ ] Create a task on the phone → it appears on the computer within seconds (Realtime) without
      reloading. Complete it on the computer → the phone updates.
- [ ] Phone offline: edit a note → the status shows *Offline* / *Änderungen warten*; back online it
      syncs by itself.
- [ ] Edit the same note on both devices while one is offline → a conflict appears in *Konto &
      Synchronisierung*; both versions are shown; choosing one resolves it on both devices.
- [ ] Data isolation: sign in with a second account in a private window – it sees none of the
      first account's data.

**Notifications**
- [ ] *Einstellungen → Benachrichtigungen → Auf diesem Gerät aktivieren* on each device; *Test senden*
      arrives on all enabled devices.
- [ ] A reminder 3 minutes ahead, then close the app completely → notification arrives; tapping it
      opens the reminder.
- [ ] Quiet hours covering "now" → no notification until they end.

**Data**
- [ ] *Sicherung & Daten → Alles exportieren* downloads a ZIP; *Nur Sicherung (.json)* a JSON;
      *Finanzen → CSV* a CSV.
- [ ] Import the JSON again → preview shows "0 neue Einträge … identisch"; nothing is duplicated.
- [ ] *Konto löschen* asks for an export, then removes the account; signing in again fails, and the
      local data remains on the device as a guest.

**Security spot checks**
- [ ] `curl -sI https://<project>.pages.dev | grep -i content-security` shows the CSP.
- [ ] Search the deployed JS for `service_role` / `sb_secret_` → no match.

---

## Operations

- **Rollback:** Cloudflare Pages → *Deployments* → pick an older deployment → *Rollback*. Database
  migrations are additive; there is no automatic down-migration.
- **Backups:** Supabase takes daily backups on paid plans. Users can always export everything
  themselves.
- **Logs:** Edge Functions log only counts (sent / failed / removed), never reminder text or
  financial data.
- **Costs:** Cloudflare Pages free plan; Supabase free plan suffices for personal use (note: free
  projects pause after a week without activity – sync then reports "Server nicht erreichbar" until
  you resume the project in the dashboard; local data is unaffected).
