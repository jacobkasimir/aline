# Aline — progress log

## Status

The application builds and runs. Every milestone from the brief has a working implementation. The README lists supported features, known limitations and the manual checks that are still needed.

| Milestone | State |
| --- | --- |
| 1 Foundation (tokens, shell, routing, IndexedDB schema v2 + migration, settings, PWA, backup) | Done |
| 2 Vertical slice (task create → Today → edit → complete → offline reload → export/restore) | Done, verified in the browser and covered by e2e tests |
| 3 Habits (groups/subgroups, 4 tracking types, explicit states, metrics, 5 schedules, pauses, history, stats) | Done |
| 4 Structured notes (folders, block editor, 11 inline field types, sections, templates, autosave, revisions, conflicts, links) | Done |
| 5 Finance (integer money, categories, budgets, planned vs. actual recurring, subscriptions, charts, CSV) | Done |
| 6 Cross-app (search, palette, quick capture, reminders inbox + notifications + .ics, focus, planning flow, weekly review, insights, backup centre) | Done |
| 7 Hardening (a11y basics, responsive checks at 360 px, empty/error states, offline, migration test, multi-tab, lint) | Partly done; see open items |
| 8 Premium icon (master SVG, reproducible export, maskable safe zone, versioned assets) | Done, checked by `npm run icons:check` and visually in the browser |
| 9 Optional sync (outbox middleware, conflicts, first transfer) | Done; transport replaced in milestone 12 |
| 11 Obsidian-style notes (Markdown + properties, [[links]] to notes/tasks, sidebar explorer, vault ZIP export/import), one-tap habit status + colour heatmap, user-designed icon | Done; unit, service and browser tests |
| 10 MCP connection (empty tool registry) | Removed in milestone 12 together with the self-hosted server (it exposed no data or tools) |
| 12 Migration to one PWA on Cloudflare Pages + Supabase (2026-12-07): Capacitor/Docker/Node server/Netlify removed; Supabase Auth (guest mode, password, e-mail code, reset), Postgres sync with RLS + Realtime, first-sign-in merge, Web Push via Edge Functions + cron with quiet hours, merge import, update prompt with hourly checks, CSP/cache headers | Done in code; SQL tested in PGlite (RLS, RPCs, merge parity, two devices, push dispatcher). Not yet run against a real Supabase project or deployed – see DEPLOYMENT.md |
| 13 Notes editor upgrade (2026-12-07): `/` menu, tables, larger toolbar, ⌘F search, folding, outline, `>>`/`@` quick links, heading links, note embeds, unlinked mentions, daily note, note colours, sorting (changed/created/title/colour) and colour/tag filters | Done; unit tests and checked in the browser on desktop and phone width |
| 14 Claude connector (2026-12-07): MCP Edge Function (`supabase/functions/mcp`) behind Supabase OAuth server, tools for notes/tasks/links/habits/transactions, consent page `/oauth/consent`, Verbundene Apps in Einstellungen → Konto & Synchronisierung | Done in code and unit-tested; not deployed. Deploy checks and end-to-end checklist in DEPLOYMENT.md step 10 |

## Architectural decisions

1. **Pure domain layer** (`src/domain`) holds all rules: dates, recurrence, money, habit statistics, reminders, insights. UI and services call into it, and it is unit-tested without a DOM or database.
2. **Calendar dates as strings** with UTC-midnight arithmetic. Reminder instants come from wall time plus an IANA zone.
3. **Deterministic or unique keys against duplicates:** `occurrenceKey` unique indexes for tasks, transactions and planned payments, deterministic habit-log IDs, and generation inside read-write transactions.
4. **Notes as Markdown documents** (schema v4; previously block JSON). One record per note = one `.md` file; properties = YAML frontmatter; `[[wiki links]]` maintained into the link index. Optimistic concurrency via `rev`.
5. **No chart library:** small SVG charts with an accessible table and text summary.
6. **Full-replacement import only**, because a correct merge needs identity matching and conflict rules that aren't implemented.
7. **Habit configuration is effective-dated** (`versions`). Edits ask whether they apply from today or to the whole history.

8. **Sync via a Dexie DBCore middleware** that widens write transactions and records operations atomically; services stay unchanged. Server is the ordering authority (revisions), field-level three-way merge, tombstones, idempotent op IDs. See docs/SYNC.md.
9. **Same origin for app, sync and MCP** (cookie sessions, no CORS). Cross-origin hosting (e.g. Netlify + separate API) is intentionally unsupported.
10. **MCP without tools:** connection, OAuth and protocol only; extension point in `server/src/mcp/tools/index.ts`. See docs/MCP.md.

## Open items and ideas

- Test sync with real phones over HTTPS, a real Claude client, and the Docker image.
- MCP connector: `[[wiki links]]` in notes written by Claude are not indexed until the note is edited in the app (`src/sync/apply.ts` does not rebuild the link index for synced notes, and the Function does not maintain it). Acceptable for v1.
- Optional additive habit increments (today: absolute values, concurrent edits become conflicts).

- Inline rich text in note paragraphs, and a folder "database" view with shared field columns.
- Kanban board for tasks.
- Virtualised lists and profiling with very large datasets.
- Extract the remaining inline page prose into `src/i18n`.
- Optional per-tab notification ownership via Web Locks (currently handled by a transactional claim).
- More component-level tests with Testing Library (most coverage is domain, service and e2e).
