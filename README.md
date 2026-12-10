# Aline

*Ein ruhiger, geordneter Ort für deinen Alltag.* (A calm, orderly place for your everyday life.)

Aline is a local-first life-management PWA: daily dashboard, tasks and reminders, habit tracking, Markdown notes, and manual personal finance. Everything is stored in the browser (IndexedDB) and works offline, without an account. **Optionally** you can create an account (Supabase Auth) and your data then synchronises automatically between all your devices – phone, tablet, computer – with real push notifications for reminders. One codebase, installed from the browser on iPhone, Android, Windows and macOS; hosted as static files on Cloudflare Pages. No analytics, no third-party tracking, no runtime CDN. **The user interface is in German**; this documentation is in English and quotes German UI labels with their English meaning in parentheses.

## Quick start

```bash
npm install
npm run dev          # development server on http://localhost:5173 (no service worker)
npm run build        # type-check + production build into dist/
npm run preview      # serve the production build on http://localhost:4173 (service worker active)
```

### Optional: accounts, sync and push

Copy `.env.example` to `.env.local` and fill in a Supabase project URL, its publishable key and a
VAPID public key. Without these values the build is guest-only (everything else works).
Setting up Supabase and Cloudflare Pages step by step: **[DEPLOYMENT.md](DEPLOYMENT.md)**.
Sync design and conflict rules: [docs/SYNC.md](docs/SYNC.md). What changed in the migration from
the earlier self-hosted server / native wrappers: [docs/MIGRATION.md](docs/MIGRATION.md).
Decisions: [docs/DECISIONS.md](docs/DECISIONS.md).

### Quality checks

```bash
npm run typecheck    # tsc, strict mode (app and tooling)
npm run lint         # ESLint (typescript-eslint + react-hooks)
npm test             # Vitest: domain, IndexedDB services, sync engine, and the Supabase SQL (see below)
npm run test:sql     # only the database tests: migrations in PGlite (real Postgres in WASM) –
                     # RLS isolation, sync RPCs, merge parity with the TypeScript rules,
                     # two simulated devices end to end, push dispatcher
npm run build && npm run e2e        # Playwright browser tests against the production build
npm run build && npm run icons:check  # manifest, icon sizes, maskable safe zone, precaching
```

The Playwright tests need a Chromium build once: `npx playwright install chromium`.

## Architecture

```
src/
  domain/      Pure, tested business logic — no React, no database
    dates.ts         calendar dates (YYYY-MM-DD), wall times, IANA time-zone conversion, DST policy
    recurrence.ts    recurrence rules, anchored month-end behaviour, occurrence keys
    money.ts         integer minor units, locale-aware parsing, Intl formatting, per-currency sums
    habits.ts        habit states, periods, streaks, completion rates (single source of truth)
    tasks.ts         overdue rules, views, filters, sorting
    finance.ts       totals, budgets, subscription estimates, trends
    reminders.ts     reminder due/snooze/acknowledge semantics, .ics export
    noteContent.ts   block/field model, template cloning, sanitisation, Markdown export
    insights.ts      deterministic suggestions and weekly review
    csv.ts, safeUrl.ts, dateParse.ts, ids.ts
  db/
    types.ts         entity types
    db.ts            Dexie schema (versioned, with migrations)
    services/        application services: atomic multi-record writes, deletion policies,
                     recurrence generation, backup/restore, search index, demo data
  app/           shell, routing, context (settings, "today"), background jobs, PWA update, notifications
  ui/            shared components (dialogs with focus trap, menus, toasts with undo, charts, inputs …)
  features/      screens: today, tasks, reminders, habits, notes, finance, insights, settings, palette, capture
  i18n/de.ts     shared German strings and enum labels
  styles/        design tokens (light/dark, accents) and component CSS
  sync/          sync client: outbox middleware, engine, apply/rebase, first-sign-in transfer, Supabase transport
  cloud/         Supabase client (lazy-loaded), auth provider, account actions
shared/sync/     protocol types, synced-table field semantics, conflict rules (mirrored in SQL)
supabase/
  migrations/    schema, RLS policies, sync RPCs, push tables, Realtime, cron jobs
  functions/     Edge Functions: push-dispatch (cron), push-test, delete-account
tests/sql/       PGlite tests for the migrations
public/_headers  Cloudflare Pages security and cache headers
design/icon/     icon master SVG, concepts, preview page
```

UI components read data with Dexie `useLiveQuery` (which also propagates changes between open tabs) and write only through `db/services`. Statistics, overdue rules, budget maths and similar rules live in `domain/` and are shared by the dashboard and the feature screens.

### Key technical decisions

- **Stack:** React 18, strict TypeScript, Vite, Dexie 4 (IndexedDB), react-router 6, lucide icons, `vite-plugin-pwa` (Workbox). Charts are small hand-written SVG components with text summaries and hidden data tables, so no chart library is needed.
- **Font:** Inter Variable, bundled through `@fontsource-variable/inter` (no remote font requests).
- **Dates:** calendar dates are `YYYY-MM-DD` strings. All arithmetic uses UTC-midnight values, so DST can't shift a date. Reminders store a local date and wall time plus their IANA zone. A time that doesn't exist (spring-forward) moves forward. An ambiguous time (fall-back) resolves to the earlier instant.
- **Money:** integer minor units plus an ISO currency code, with safe-integer checks. Input like `1.234,56` is parsed with string operations and no floats. Totals are always grouped by currency and never converted.
- **Recurrence:** each occurrence is computed from the anchor date, never from the previous occurrence, so a task anchored on the 31st goes 31 → 28/29 → 31. Occurrences are materialised with a unique `occurrenceKey` index and checked for existence inside a single read-write transaction, so reloads, imports, month boundaries and multiple tabs don't create duplicates.
- **Recurring tasks:** templates (`taskSeries`) are separate from occurrences (`tasks`). "This occurrence" edits detach one task. "This and future" ends the old series and starts a new one.
- **Planned vs. actual money:** recurring templates create `planned` occurrences. A real `transaction` exists only after confirmation, or after auto-posting if the user explicitly enabled it.
- **Habits:** logs are keyed deterministically (`habitId|day|date`, `habitId|week|weekStart`). Measurements (`completed`, `values`) and explicit outcome overrides (`outcome`) are stored separately, so undoing completion never erases measurements. Schedules and targets are effective-dated (`versions`).
- **Notes as Markdown:** each note is a Markdown document with YAML properties, like one `.md` file in an Obsidian vault. Source editor with toolbar and `[[` autocompletion for notes *and tasks*; read view with clickable `[[wiki links]]` (unresolved links create the note), tickable `- [ ]` checkboxes and callouts. Links feed the link index (backlinks also on tasks) and follow renames. Nested folders, always-visible notes explorer in the sidebar, pinned/favourite notes, tags, templates with `{{date}}`/`{{time}}`/`{{title}}`, opened as a dialog over the current page and saved on close or with „Speichern“ (not while typing), conflict detection, revisions, reminders, single-note `.md` export. Notes from before v4 (block editor) were converted automatically; the original is kept as a revision.
- **Note colours, sorting and filters:** each note can get one of eight colours (editor header or the note's menu in the list). The list shows a coloured bar and tint, the gallery a coloured frame. Notes sort by last change, creation date, title (A–Z) or colour, and chips under the search field filter by colour or tag. The colour is synced and exported as `farbe:` in the Markdown file (and read back on import).
- **Note editing like Notion/Obsidian:** `/` menu for blocks (headings, checklist, lists, table, callout, foldable section, divider, code, image, camera, sketch, date/time); tables with Tab between cells and buttons for rows/columns; toolbar with strikethrough, numbered list, quote, indent, undo/redo; search and replace in the note (⌘F); foldable heading sections; outline menu that jumps to a heading. Quick links with `[[`, `>>` or `@`; links to a heading (`[[Note#Heading]]`, `[[#Heading]]`); embedded notes or sections (`![[Note]]`, `![[Note#Heading]]`); foldable callouts (`> [!note]-`); "unlinked mentions" turn plain mentions into links with one click; a daily note (`YYYY-MM-DD` in the folder „Tagesnotizen“, template „Tagesnotiz“ if present) from the notes page or the command palette.
- **Concurrent edits:** notes carry a `rev` counter. A save with a stale base revision is rejected and the editor shows a conflict banner with explicit choices. Revisions are kept roughly every 10 minutes (up to 20 per note).

## Habit statistics rules

- Future periods never count as missed. Dates before the start or after the end don't count.
- Paused dates don't count. Partially paused weeks prorate weekly goals.
- Skipped periods are excluded from the completion-rate denominator and shown separately.
- Unscheduled days don't break a streak. Missed and explicitly failed scheduled periods do.
- The current, unfinished period never breaks a streak and is shown as provisional progress.
- Completion rate = done ÷ (done + missed + failed) over closed periods. With no closed periods it shows "Noch nicht genug Daten" ("Not enough data yet").
- "N days per week" counts days, not sessions. Weekly totals are judged when the week closes, and individual days are never marked as failures.

## Data storage, backup and recovery

- All data lives in IndexedDB for this browser profile and origin. Clearing site data, switching browsers or opening Aline under a different address means the data isn't available there. Data isn't encrypted by Aline.
- *Einstellungen → Sicherung & Daten* (Settings → Backup & data) shows the persistent-storage status, lets you request persistent storage, and shows usage and quota where the browser reports them.
- **Export everything (.zip):** one ZIP with every note under `Notizen/<Ordner>/<Titel>.md` ("Notes/<folder>/<title>.md"), every task under `Aufgaben/<Titel>.md` ("Tasks/<title>.md"; opens directly as an Obsidian vault), plus `.aline/aline-backup.json` with all data. The plain JSON backup is still available.
- **Import:** an Aline ZIP or JSON is either *merged* (missing records added, nothing overwritten or deleted) or restores everything (full replacement, see below); an Obsidian vault ZIP or single `.md` files are *added* as notes (folders from paths, properties and links kept, known `aline-id`s skipped).
- **JSON backup format:** a full JSON backup with format version, schema version, app version, timestamp and record counts. It includes archived records and note revisions. Aline records when it *started* the download, but it can't verify that the browser saved the file.
- **Import:** the file is parsed, validated (structure, versions, dates, money, unique keys, references) and summarised, with an optional export of the current data offered first. The preview also shows what a merge would do (new / identical / differing records). **Zusammenführen** (merge) adds only records this device does not have; identical ones are skipped, differing ones keep the local version, settings are untouched – so re-importing the same file never creates duplicates, and it is allowed while sync is on. **Ersetzen** (replace) requires typing `ERSETZEN` and is blocked while sync is on (it would delete data on every device). Both run as a single transaction, so if anything fails the database is unchanged; replacement verifies record counts afterwards.
- **Finance CSV:** columns `date` (ISO), `type`, `title`, `category`, `amount` (positive decimal, no grouping), `currency` (ISO 4217), `payment_method`, `notes`, `recurring` (`yes`/`no`), `id`. Two formats are available: German (`;` and decimal comma) and international (`,` and decimal point). Text starting with `= + - @` or a tab is prefixed with `'` to block spreadsheet formula injection. A UTF-8 BOM is added for Excel.
- **Notes Markdown export** is lossy. JSON backups are the complete format.

## Reminders and notifications

- **With an account (Web Push):** reminders sync to Supabase; a cron job runs the `push-dispatch` Edge Function every minute, which sends a push to every device where the user enabled notifications – also when Aline is closed. Delivery is idempotent (each occurrence at most once), respects quiet hours in the user's time zone, and removes expired subscriptions. On iPhone/iPad this needs iOS 16.4+ and the app added to the home screen; the app explains this instead of asking for permission in a Safari tab. The permission prompt only ever follows a tap.
- **Guest mode:** a browser cannot schedule notifications for a closed web app without a server. Aline shows system notifications only while it is open, and says so.
- Always: due and missed reminders appear in the in-app inbox (sidebar badge, Today widget, `/reminders`); an `.ics` export puts reminders into a real calendar; Aline states that it shouldn't be the only reminder mechanism for medication or other time-critical obligations.

## Supported features (summary)

- **Today:** date, greeting, editable daily intention, up to 3 focus tasks (references, reorderable, with explicit overdue actions), habits summarised by top-level group (unfold in place, or open all in a dialog with one tab per group) with quick increments and timers, monthly cash-flow snapshot, upcoming items, due reminders, explainable suggestions, hide/reorder widgets, density, optional daily planning flow.
- **Tasks:** inbox, today, upcoming, all, completed, projects, calendar month view, filters (priority, tags, text), sorting, subtasks/checklist, tags, reminders, links, recurring series (daily, weekly with weekdays, monthly, yearly, every N), project create/rename/reorder/archive/delete with an explicit move-or-delete policy, undo for deletions.
- **Habits (Habo-style):** one card per habit with a week or month calendar; tap a day to check/clear (quantity habits: add one step), long press or right-click for the menu (clear, done, add value, in progress, missed, skip, comment); comment dots, progress rings, streak badge, optional two-day rule and habit loop (cue, routine, reward, sanction, accountability partner) with reward/sanction messages; a setting swaps tap and long press; five-week colour heatmap; groups and subgroups (create, rename, move with cycle prevention, keyboard reorder, collapse, archive, delete without losing habits), binary/quantity/duration/target tracking, decimal quantities, additional metrics with all/any completion, timer reconstructed from timestamps, explicit states (Offen, In Arbeit, Geschafft, Nicht geschafft, Übersprungen — open, in progress, done, not done, skipped), pauses, five schedule types, day/week/month overviews, detail page with streaks, rate, calendar history editing, 30-day metric chart, observations and milestones.
- **Notes:** Markdown notes with YAML properties in the Obsidian convention, `[[links]]` to notes and tasks with autocompletion, backlinks, rename-following links, read/edit modes, notes explorer always visible in the sidebar, nested folders with move/delete policies, pinned and favourite notes, tags, templates with `{{date}}`, opened as a dialog over the current page and saved on close or with „Speichern“ (not while typing), conflict detection, revisions, reminders, `.md` export per note and a vault ZIP for all notes.
- **Finance:** income and expenses with categories, payment method and notes; month/year/all views; search and filters; duplicate; delete with undo; per-currency totals; spending by category; trend chart; overall and category budgets with warnings, zero-budget handling and carry-over; recurring payments with confirm/skip/reschedule and optional auto-posting; subscription overview with labelled estimates; CSV export.
- **Cross-app:** command palette (`⌘K` / `Strg+K`) with grouped, highlighted, type-filtered local search and commands; quick capture for six item types with a local German date-phrase preview; internal links and backlinks that handle missing targets; weekly review saved as an editable note; insights; privacy blur mode; light/dark themes and four accent colours; configurable mobile navigation; onboarding with optional starter templates and removable demo data (`demo-` ID prefix).

## Known limitations

- Sync stores your records as JSON in your Supabase project (TLS in transit, encryption at rest by Supabase, row-level security per user; no end-to-end encryption). Note image attachments stay on the device where they were added. Concurrent habit increments are not added up (absolute values; reported as a conflict).
- Guests get system notifications only while Aline is open (see above). Push timing has about one minute resolution.
- Notes are edited as Markdown source (with a rendered read view), not in a WYSIWYG editor.
- No drag-and-drop. Reordering is done with explicit up/down actions, which are keyboard and screen-reader accessible.
- Lists aren't virtualised. Search indexes the 5,000 most recent transactions. Very large datasets (tens of thousands of records) haven't been profiled.
- Kanban view and a folder "database" view with field columns aren't implemented.
- Shared labels and enums live in `src/i18n/de.ts`, but much page-level prose is still written inline in components. Adding a second language needs that prose extracted first.
- The time-format preference exists in the data model but isn't exposed, because native time inputs follow the OS setting.
- After a long absence, recurring task catch-up creates at most the 60 most recent past occurrences per series.

## App icon

Master: `design/icon/aline-icon.svg` — the user's design (an abstract „A“ of an arch and a rising wave, ink on warm cream) as a flat vector without the paper shadow; tiny sizes use an enlarged symbol. `npm run icons` renders every asset reproducibly (favicon SVG/ICO, 192/512 any + maskable, apple-touch 180, notification badge) into `public/` with versioned file names; `design/icon/preview.html` shows all sizes, masks and backgrounds. Installed PWAs pick up a new icon with a delay that depends on the platform (Chrome/Android on its next manifest check, often within a day; iOS only after removing and re-adding the home-screen icon).

## Manual verification still required

- A real Supabase project and Cloudflare Pages deployment (DEPLOYMENT.md, section 10): sign-up e-mails, Realtime, cron-driven Web Push to real devices. Tested here: the SQL in PGlite (incl. RLS and two simulated devices) and the UI in a local production build without a backend.
- The new icon on real home screens / docks and in the PWA install dialog.

- Installation and offline cold start on a real Android device (Chrome) and on iOS/iPadOS (Safari → Share → Add to Home Screen; in the German UI „Zum Home-Bildschirm“).
- Notification behaviour on each platform, including iOS home-screen web apps.
- Behaviour under real storage pressure or quota errors, and browsers that refuse persistent storage.
- Screen-reader passes (VoiceOver, TalkBack, NVDA) and full WCAG 2.2 AA contrast audits for every colour pairing.
- Time-zone change while the app is open on a real device.

## License

MIT — see [LICENSE](LICENSE).
