# Synchronization

Every device stores everything locally (IndexedDB) and stays fully usable offline, with or without an account. When you sign in (Supabase Auth), Aline synchronizes automatically through your Supabase project. Setup of the backend: [DEPLOYMENT.md](../DEPLOYMENT.md).

## Using sync

1. **Guest mode (default).** No account, nothing leaves the device. **Einstellungen → Konto & Synchronisierung** (Settings → Account & sync) shows „Nur lokal“ (local only). A build without Supabase configuration offers guest mode only.
2. **Sign in or register** on that page: e-mail + password, or passwordless with a 6-digit e-mail code (the code also works in an installed iPhone app, whose storage is separate from Safari). Password reset and e-mail confirmation are included.
3. **First sign-in on a device** – Aline compares the device with the account:

| Case | Behavior |
| --- | --- |
| Both empty | Nothing to do. |
| Account empty, device has data | Summary, then upload with unchanged IDs and relations (progress shown). |
| Account has data, device empty | Download and adopt (replaces only starter data such as default categories). |
| Both have data | Three choices: **Zusammenführen** (merge, with a dry-run preview: identical records are skipped, records only on one side are added, records that exist on both sides with different content become conflicts that keep both versions), **Nur Kontodaten verwenden** (use only the account data – requires an export of this device first and typing `ERSETZEN`), or **Sicherung exportieren** (export first, decide later). Nothing is deleted silently. |

4. **Further devices:** install Aline, sign in with the same account, done. Changes reach other open devices within seconds (Realtime) and closed ones the next time they open.

## Architecture

- **Server storage:** one Postgres table `sync_entities` (user, table, id, JSON data, deleted flag, revision). Row-level security restricts every row to `auth.uid()`; all writes go through `SECURITY INVOKER` RPCs (`sync_push`, `sync_pull`, conflict functions) which run the same merge rules as the client – ported to PL/pgSQL and checked against the TypeScript implementation by a 1,500-case differential test (`tests/sql/merge.test.ts`).
- **Revisions:** a per-user counter (row-locked `sync_state`) gives each change a consecutive revision; devices pull "everything after revision X" in pages.
- **Realtime:** only `sync_state` (a counter, no content) is published. A device that sees the counter move pulls the changes through the RLS-protected RPC. After reconnecting it always catches up by revision, so missed Realtime events lose nothing.
- **Devices:** each browser profile registers a device row (name, last seen). Removing a device under *Konto & Synchronisierung → Geräte* blocks its pushes (`revoked`); its local data is not deleted remotely.

## When synchronization happens

At startup, shortly after every local change, when the connection is restored, when returning to the app, every 60 s while the app is visible, and via **Jetzt synchronisieren** (Sync now). Realtime notifications trigger a sync within about a second while the app is open. There is no background synchronization while the app is closed (browsers offer no reliable way to do this); reminders still reach closed apps via Web Push.

## Status indicator

| Status | Meaning |
| --- | --- |
| Nur lokal (Local only) | Synchronization is not set up. |
| Noch nicht eingerichtet (Not set up yet) | Connected; first reconciliation is pending. |
| Synchronisierung läuft (Syncing) | A reconciliation is in progress. |
| Aktuell (Up to date) | Last reconciliation succeeded, nothing pending. Shown **only** after a reconciliation that actually succeeded. |
| Änderungen warten (Changes waiting) | Saved locally, not yet transmitted. |
| Offline / Server nicht erreichbar (Offline / server unreachable) | No connection; changes stay saved and are transmitted later. |
| Konflikte vorhanden (Conflicts present) | A decision is needed (see below). |
| Anmeldung erforderlich / Gerät wurde widerrufen (Sign-in required / device was revoked) | Session expired or device removed; local data unchanged. Sign in again. |
| Inkompatible Version (Incompatible version) | The database migrations are missing or older than the app. Apply them (DEPLOYMENT.md, step 6). |
| Fehler bei der Synchronisierung (Sync failed) | An unexpected error; retried automatically with backoff. Details under *Diagnose*. |

## What is synchronized

Synchronized: tasks (including checklists), projects, task series and their occurrences, reminders (business state: done, snoozed), habits with groups, measurements, history and pauses, notes with fields, folders, templates, links, transactions, categories, budgets, recurring and planned payments, day planning, and user-wide settings.

Only on the respective device: notification permission and delivery (`notifiedAt`), backup timestamp and reminder, onboarding status, collapsed groups/folders, local note history (revisions), **note attachments (photos and sketches)**, device ID, session, queue, diagnostics.

Note attachments live in the local IndexedDB table `noteAttachments` (schema v5), which is deliberately not in `SYNC_TABLES`. The note text with its `![[bild-xyz.jpg]]` embed is synchronized, but the image itself is not: another device shows a placeholder „Bild nicht auf diesem Gerät“. Attachments are included in JSON backups (base64) and in the vault ZIP export (`Anhänge/`), so they can be moved to another device by export/import while sync is off.

A reminder marked **done** on the phone is also done on the Mac. The fact that the phone has already **shown a notification**, however, stays the phone's own business — the Mac shows its own.

## How data integrity is ensured

- **Local first, queued atomically:** Every change is saved in the same IndexedDB transaction and written to the queue as an operation (Dexie middleware). There is no state of "saved but never queued". The UI never waits for the server.
- **Operations** carry a unique ID, device, entity, kind, changed fields with their previous value, the last seen server revision, and the protocol version. Client timestamps are for diagnostics only.
- **Idempotency:** The server records processed operation IDs in the same transaction as the change. If the response is lost, the same operation is sent again and takes effect only once (no duplicate transactions, no double-counted values, no duplicate notes).
- **Ordering:** The server assigns consecutive revisions. Devices fetch "everything after revision X" in pages and store data and progress atomically. Failures are retried with exponential backoff and jitter; only one tab synchronizes at a time (Web Locks).
- **No overwriting of pending changes:** If an older server state arrives while fetching, the still-pending local field changes are re-applied on top of it.
- **Recurrences:** Newly generated task occurrences, planned payments, transactions booked from them, default categories and links receive **deterministic IDs** (e.g. from series + date). Two devices that generate the same recurrence offline produce the same record. Existing records keep their IDs.

## Conflict rules

Implemented centrally in `shared/sync/merge.ts` (field semantics in `shared/sync/schema.ts`):

| Situation | Result |
| --- | --- |
| Different fields changed (e.g. title and priority) | Both changes are applied. |
| Same field, same new value | No conflict. |
| Same field, different values | Conflict. Until a decision is made, the value that arrived first applies everywhere; the other one is stored in the conflict. Choice: keep the current version or take the other one. |
| Note content changed on two devices | Conflict; additionally „Beide behalten“ (Keep both): creates a conflict copy with the other version, for manual merging. |
| Amount, currency, kind, date of a transaction | Ordinary fields: concurrent changes are conflicts, never sums or double bookings. |
| Note properties (YAML properties) | Merged per property; the same property changed differently = conflict. The Markdown text is one field: concurrent changes = conflict with „Beide behalten“. |
| Habit measurements | Merged per measurement. The same measurement set differently on two devices = conflict. Values are **never added up** (Aline stores absolute values). |
| `updatedAt`, "generated until" | Bookkeeping fields: the larger value wins, no conflict, never decides over content. |
| Deleted vs. changed | The deletion applies; the changed version stays in the conflict and can be restored. |
| Changed after being deleted elsewhere | The deletion stays (no silent resurrection); the change stays in the conflict and can be restored. |
| Folder deleted with contents | The app deletes or moves contents itself as before; each of these individual changes is synchronized. |
| Orphaned links | Removed on deletion as before; references to nonexistent entries are shown as missing by the app. |

Deletions are stored as deletion markers (tombstones). A weekly cron job removes markers older than 180 days (`sync_prune_tombstones`); the server detects devices that have not reconciled since then (`cursor-expired`); these reload the full state instead of writing old data back.

Notes in the old block format (before schema 4) that still arrive from a server or device are automatically converted to Markdown on receipt. If a device with active synchronization performed the conversion locally, it transmits it as a normal change.

## Backups while synchronization is active

Importing a backup with **Zusammenführen** (merge) is allowed: it only adds records this device lacks, and those additions sync like any new entry. **Ersetzen** (replace) and „Alle Daten löschen“ (Delete all data) are blocked while signed in; otherwise they would trigger mass deletions on all devices. Procedure: sign out on this device (local data stays), then replace; on signing in again, the first-sign-in choice applies. Backups contain neither device ID nor sync state or credentials.

## Signing out, devices, account deletion

- **Abmelden** (sign out) ends synchronization on this device; local data stays. **Abmelden und lokale Daten entfernen** additionally wipes this device (confirmation required).
- **Geräte:** rename or remove devices; removal blocks that device's pushes immediately.
- **Konto löschen** (delete account) first offers an export, then deletes the account via the `delete-account` Edge Function; all server records (sync data, devices, push subscriptions, notification settings) are removed by foreign-key cascade. Data on the devices stays until you remove it there.

## Privacy

- Local: data is stored unencrypted in the browser profile.
- Transport: TLS. Only the publishable Supabase key is in the app; the service-role key exists only inside Supabase Edge Functions.
- Server: your Supabase project stores synchronized content as JSON, encrypted at rest by Supabase, isolated per user by row-level security. This is **not end-to-end encryption**; whoever administers the Supabase project can read it.
- Push messages contain the reminder title (to show it on the lock screen) and pass through the browser vendor's push service (Apple, Google, Mozilla, Microsoft), encrypted end to end per the Web Push standard.
- Edge Functions log counts only, never content.
