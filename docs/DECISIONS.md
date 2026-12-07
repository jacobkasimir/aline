> **Superseded in part (2026-12-07):** the self-hosted sync/MCP server, same-origin cookie sessions, Netlify hosting and the Capacitor native apps described below were replaced by one PWA on Cloudflare Pages with Supabase (Auth, Postgres + RLS, Realtime, Edge Functions, Cron). The client-side sync design (outbox middleware, field-level merge, tombstones, idempotent operations) is unchanged. See [MIGRATION.md](MIGRATION.md) and [SYNC.md](SYNC.md).

# Extension: icon, synchronization, MCP – inventory and decisions

As of: 2026-12-01. This document describes the starting point and the decisions made before any code was changed.

## 1. Inventory

| Area | Finding |
| --- | --- |
| Name / branding | "Aline", tagline „Ein ruhiger, geordneter Ort für deinen Alltag.“ ("A calm, orderly place for your everyday life.") Indigo accent `#5B5BD6`, background `#F7F8FA`. Stays unchanged. |
| Frontend | React 18, React Router 6, Vite 5, TypeScript strict. German as the UI language. |
| PWA | `vite-plugin-pwa` (generateSW, `registerType: 'prompt'`). Manifest without an explicit `id`; `start_url` and `scope` = `/`. |
| Icons | `public/icon.svg` (three bars), PNGs from `scripts/make-icons.mjs` (custom minimal rasterizer). The maskable variant is only scaled. No `.ico`. |
| Local DB | Dexie 4 on IndexedDB, database `aline`, schema version 2, 20 tables, migration pattern in place (`version(n).upgrade`). |
| IDs | UUID v4 as strings. Deterministic: habit logs (`habitId|kind|date`), budgets (`month|category|currency`), days (date). |
| Recurrence | Task series and finance templates generate occurrences with a unique `occurrenceKey` index, but **random IDs** and random checklist IDs. Default categories are created with random IDs. |
| Notes | One JSON document per note, local counter `rev` for multi-tab conflicts, revisions in `noteRevisions`. |
| Deletion | Hard deletes; undo via in-memory snapshots. The `tombstones` table exists but is not written to. |
| Backup | JSON export of all tables, import only as a full replacement (validated). |
| Settings | A single record `settings/app`; user-wide and device-specific values are mixed. |
| Reminders | Business state (`status`, `nextAt`, `snoozedUntil`) and delivery state (`notifiedAt`) in the same record. |
| Backend | None. |
| Hosting | Local (`vite preview`), and as of today also static on Netlify (`aline-178943.netlify.app`, protected by team login, no user data yet). |
| Tests | Vitest (87 tests, fake-indexeddb), Playwright (12 E2E tests against the production build). |
| Runtime | Node 26 (LTS) locally. `node:sqlite` and TypeScript type stripping are available without flags. |

## 2. What stays unchanged

- Data model, tables, IDs of existing records, domain logic, all pages and flows.
- Local operation without a server remains the default. Synchronization is optional.
- Manifest `start_url`, `scope`, name. No `id` is added retroactively, so that existing installations do not turn into a second PWA.
- JSON backup (remains a backup; it does not become synchronization).

## 3. Required changes

1. **Icon**: new master SVG, reproducible export (SVG → PNG/ICO), manifest and HTML references.
2. **Dexie schema v3**: three new, local-only tables `syncOutbox`, `syncState`, `syncConflicts`. No changes to existing tables, no data rewriting → no risky migration. The new tables are not part of backup/reset.
3. **Outbox in the same transaction scope**: a Dexie DBCore middleware extends every write transaction on synchronized tables to include `syncOutbox` and writes the operation in the same IndexedDB transaction. The existing services stay unchanged.
4. **Deterministic IDs for newly generated recurrences** (task occurrences, planned payments, transactions booked from them, default categories, links). Existing IDs are not changed.
5. **Sync server** (`server/`): Node + TypeScript (native type stripping, no build step), Express 5, SQLite via `node:sqlite`, migrations, persistent data directory.
6. **MCP endpoint** in the same server process, separate module, separate tokens.
7. **UI**: Settings → „Synchronisierung & Geräte“ (Synchronization & devices) and „Integrationen → Claude / MCP“ (Integrations → Claude / MCP), unobtrusive sync indicator.

## 4. Migrations

| Layer | Migration | Risk |
| --- | --- | --- |
| IndexedDB v2 → v3 | New tables only | No data restructuring. Way back: backup export (remains available, unchanged). |
| Server SQLite | Numbered migrations in `server/src/db/migrations.ts`, table `schema_migrations` | New data set, no legacy data. |

## 5. Origin decision (important for existing data)

IndexedDB belongs to exactly one origin (scheme + host + port). For synchronization, **the sync server serves the PWA itself** (one shared HTTPS origin for the app, `/api` and `/mcp`). This is the safest variant: session cookies with `SameSite=Strict`, no CORS, no third-party cookies.

Consequence: the app at the server address is a **new origin** with its own, initially empty database and its own PWA installation. Existing data (e.g. at `localhost:4173`) is not carried over automatically. Migration path: export a backup at the old address → import it at the new address → set up synchronization (server empty, device has data). The setup page points this out explicitly.

Separate origins (e.g. app on Netlify, API on your own server) are **not supported** in this version. Netlify remains usable as a pure offline variant without sync.

## 6. New dependencies

| Package | Where | Why |
| --- | --- | --- |
| `express` 5 | Server | Small, maintained HTTP framework; required by the MCP SDK for the auth router. |
| `@modelcontextprotocol/sdk` | Server | Official SDK: Streamable HTTP transport, protocol lifecycle, OAuth endpoints (PKCE, DCR, metadata, bearer verification). |
| `express-rate-limit` | Server | Maintained rate limiting for setup, pairing, OAuth. |
| `qrcode` | Client | QR code for device pairing. |
| `@resvg/resvg-js` (dev) | Build | Reproducible SVG→PNG export of the icons. |

SQLite comes from Node itself (`node:sqlite`); no additional native module.

## 7. Security boundaries

- No unauthenticated endpoints except: health (without details), setup with a one-time code, pairing claim with a one-time secret, OAuth discovery.
- Sync devices: server-side sessions, cookie `HttpOnly`, `Secure` (over HTTPS), `SameSite=Strict`, `Path=/api`, mandatory header + origin check against CSRF. No token is stored in the browser.
- MCP: OAuth 2.1 (authorization code + PKCE) via the SDK, separate tables, access token 1 h, audience = `<origin>/mcp`. MCP tokens are not valid for `/api/sync`, device sessions are not valid for `/mcp`.
- MCP provides **no** tools, resources or prompts containing app data. `tools/list` is empty, unknown calls are rejected.
- The server sees content in plain text (TLS for transport, no end-to-end encryption). This is documented as such.
- A local server binds to `127.0.0.1` by default. Host header and origin checks against DNS rebinding.
- No ports, tunnels or forwarding rules are set up automatically.

## 8. Synchronized and local data

Synchronized: `settings` (user-wide fields only), `days`, `projects`, `tasks`, `taskSeries`, `reminders` (without `notifiedAt`), `habitGroups`, `habits`, `habitLogs`, `noteFolders`, `notes` (without the local `rev`), `noteTemplates`, `categories`, `transactions`, `recurring`, `planned`, `budgets`, `links`.

Local only: `noteRevisions` (local history), `tombstones`, the sync tables, `settings.notificationsEnabled`, `settings.lastBackupAt`, `settings.backupReminderDays`, `settings.onboardingDone`, `reminders.notifiedAt`, `collapsed` on habit groups and note folders (UI state), `notes.rev`.

## 9. Deliberately not implemented

- Merging two data sets that were each populated independently (initial reconciliation, case C): the app requires a deliberate decision with a prior export.
- Additive merging of parallel habit increments: the client stores absolute values; concurrent changes to the same measurement are reported as a conflict, never summed.
- End-to-end encryption, real-time push (WebSocket/SSE), background sync on iOS.
