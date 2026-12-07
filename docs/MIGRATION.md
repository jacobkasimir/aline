# Migration: one PWA on Cloudflare Pages + optional Supabase account

As of 2026-12-07. This records the audit and the strategy used for the move to a single PWA
architecture. It supersedes the architecture parts of [DECISIONS.md](DECISIONS.md).

## 1. Audit (starting point)

| Area | Finding | Decision |
| --- | --- | --- |
| Frontend | React 18 + Vite 5 + TypeScript strict, react-router 6, German UI | Kept unchanged |
| Local data | Dexie 4 / IndexedDB `aline`, schema v5, 21 tables, versioned migrations | Kept; one additive schema bump is **not** needed (sync tables already exist) |
| IDs | UUID v4 strings; deterministic IDs for recurrences, habit logs, budgets, default categories | Kept: the cloud uses the same IDs, so merging never needs remapping |
| Timestamps | `createdAt` / `updatedAt` (epoch ms) on every entity | Kept |
| Deletions | Hard deletes locally; the sync outbox records deletes, the server keeps tombstones | Kept |
| Sync client | Dexie DBCore outbox middleware (atomic queueing), pull + rebase, Web Locks, backoff, conflict UI | **Kept**; only the transport is replaced |
| Conflict rules | `shared/sync/merge.ts` field-level three-way merge, unit-tested | Kept; ported 1:1 to PL/pgSQL and checked against the TS version by a differential test |
| Self-hosted server (`server/`) | Express + SQLite sync API, device pairing via QR, MCP endpoint with **no tools** | **Removed**: replaced by Supabase (auth, Postgres, RLS, Realtime, Edge Functions). The MCP endpoint exposed no data and depended on the server's own store |
| Native apps | Capacitor 9 iOS/Android projects, native haptics, native local notifications, back button, status bar | **Removed** (single PWA). Web fallbacks (Vibration API, iOS switch tick) stay |
| Hosting | Netlify (`netlify.toml`), Docker image for the server | **Removed**; Cloudflare Pages (`public/_headers`, `wrangler.toml`) |
| PWA | `vite-plugin-pwa` (Workbox `generateSW`, prompt-to-update), manifest, maskable icons, apple-touch icon | Kept and extended (Web Push handler, periodic update checks, offline fallback) |
| Notifications | In-app inbox + best-effort notifications while open | Kept, plus real Web Push for signed-in users |
| Backup | JSON / ZIP export, validated full-replacement import, finance CSV | Kept, plus a non-destructive **merge import** with preview |

## 2. What was removed (and why it is safe)

- `android/`, `ios/`, `capacitor.config.ts`, `src/platform/` native modules, `scripts/make-native-icons.mjs`,
  `docs/NATIVE.md` and the `@capacitor/*` packages. No web code path depended on them except through
  `isNative()` checks, which were always `false` in the browser.
- `server/`, `tsconfig.server.json`, `Dockerfile`, `compose.yaml`, `.dockerignore`, `docs/SERVER.md`,
  `docs/MCP.md`, `playwright.sync.config.ts`, `tests/e2e-sync/`, the pairing UI and the MCP settings, and the
  packages `express`, `express-rate-limit`, `@modelcontextprotocol/sdk`, `qrcode`.
- `netlify.toml`, `docs/NETLIFY.md`.

All of it remains in Git history (commit before this migration: `adccb7a`).

## 3. User data

- **Local data is never rewritten** by this migration. The IndexedDB schema is unchanged.
- **Origin change:** IndexedDB belongs to one origin. The Cloudflare Pages URL is a new origin, so data used at
  the old Netlify address (or `localhost`) is not there automatically. Path: open the old address → *Einstellungen →
  Sicherung & Daten → Alles exportieren* → open the new address → import (or, on the new address, sign in and
  choose **Zusammenführen** after importing). This is described in [DEPLOYMENT.md](../DEPLOYMENT.md).
- **Old self-hosted sync server data** can be carried over the same way: export a backup from a device that was
  synced, import it at the new address.

## 4. Sync architecture after the migration

```
 device (IndexedDB)                         Supabase
 ┌───────────────────────────┐   push RPC   ┌─────────────────────────────────────────────┐
 │ services → Dexie          │ ───────────▶ │ sync_push(): validate, idempotency (sync_ops),│
 │ outbox middleware (atomic)│              │ merge (PL/pgSQL port of merge.ts), conflicts │
 │ engine: push → pull → …   │ ◀─────────── │ sync_pull(since): rev-ordered changes         │
 │ apply + rebase pending    │   pull RPC   │ sync_entities (RLS: own rows only)           │
 └───────────────────────────┘              │ sync_state.last_rev  ── Realtime ──▶ "pull now" │
                                            └─────────────────────────────────────────────┘
```

- One generic `sync_entities` table (`user_id, tbl, id, data jsonb, deleted, rev`) mirrors exactly the 18 tables
  in `shared/sync/schema.ts`. Every write gets a per-user monotonically increasing revision from a trigger;
  pulls are incremental (`rev > cursor`).
- Realtime only carries the tiny `sync_state` row (`last_rev`), never note or finance content. It wakes the engine,
  which then pulls; a catch-up pull also runs on start, reconnect, focus and every 60 s while visible.
- Retries are safe because every operation has a stable `opId` recorded in `sync_ops` inside the same transaction.

## 5. Rollback

The frontend can be rolled back on Cloudflare Pages to any previous deployment. Supabase migrations are additive;
local IndexedDB data is untouched by both. A JSON backup restores everything on any version ≥ schema 5.
