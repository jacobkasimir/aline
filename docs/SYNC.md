# Synchronization

Every device stores everything locally (IndexedDB) and stays fully usable offline. An optional, self-hosted server ([SERVER.md](SERVER.md)) reconciles the devices.

Note: the app UI is in German. UI labels are quoted in German below, with the English meaning in parentheses the first time they appear.

## Setup

### 1. Local only (default)

Do nothing. Without a server, Aline behaves as before. The page **Einstellungen → Synchronisierung & Geräte** (Settings → Synchronization & devices) then shows „Nur lokal“ (local only) and explains that no server is running at this address.

### 2. Sync server on the Mac and first device

1. Start the server (see [SERVER.md](SERVER.md)) and open Aline **at the server address**.
2. **Important — existing data:** IndexedDB belongs to exactly one address. If you have used Aline at, say, `http://localhost:4173` so far, that data is not present at the server address. In that case, first use **Sicherung exportieren** (export backup) there and import it here under **Sicherung & Daten** (Backup & data). An empty app is not data loss.
3. **Einstellungen → Synchronisierung & Geräte**: enter a device name and the setup code from the server console.
4. First reconciliation: if the server is empty, all of the device's data is uploaded with unchanged IDs.

### 3. Pair a smartphone

1. On the Mac: **Synchronisierung & Geräte → Gerät hinzufügen** (Add device). A QR code and a pairing code appear (valid for 10 minutes, single use).
2. On the smartphone, scan the QR code. It opens Aline at the server address; the code is only in the URL fragment and is removed from the address bar immediately. Alternatively, open Aline at the server address and type in the code.
3. Check the device name and tap **Koppeln** (Pair). Both devices show a six-digit verification number.
4. On the Mac, check that the numbers match and choose **Ja, Gerät freigeben** (Yes, approve device).
5. The smartphone receives its own revocable credentials (an HttpOnly cookie) and takes over the server data.
6. Optional: add Aline to the smartphone's home screen (Safari → Share → Zum Home-Bildschirm, i.e. "Add to Home Screen").

### 4. Permanently hosted server

Same as 2./3., but with the server's fixed HTTPS address (NAS, VPS, …). Both devices synchronize whenever they can reach the server.

## When synchronization happens

At startup, shortly after every local change, when the connection is restored, when returning to the app, every 60 s while the app is visible, and via **Jetzt synchronisieren** (Sync now). There is no background synchronization while the app is closed (iOS offers no reliable way to do this).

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
| Anmeldung erforderlich / Gerät wurde widerrufen (Sign-in required / device was revoked) | No server access anymore; local data unchanged. Pair again. |
| Inkompatible Version (Incompatible version) | App and server speak different protocol versions. Update both. |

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

Deletions are stored as deletion markers (tombstones). If the operator removes old markers (`prune-tombstones`), the server detects devices that have not reconciled since then (`cursor-expired`); these reload the full state instead of writing old data back.

Notes in the old block format (before schema 4) that still arrive from a server or device are automatically converted to Markdown on receipt. If a device with active synchronization performed the conversion locally, it transmits it as a normal change.

## First reconciliation

| Case | Behavior |
| --- | --- |
| Server empty, device has data | Summary, then upload with unchanged IDs and relations. |
| Server has data, device empty | Download and adopt locally and atomically (replaces only starter data such as default categories and templates). |
| Both have their own data | No automatic merging. The only options offered: export a backup (mandatory) and then replace the device data with the server data — or cancel and keep working locally. |

## Backups while synchronization is active

Import and „Alle Daten löschen“ (Delete all data) are blocked while synchronization is active; otherwise they would trigger mass deletions on all devices. Procedure: disconnect (local data stays), then import; on reconnecting, the first reconciliation applies, with a deliberate choice. Backups contain neither device ID nor sync state or credentials.

## Managing and revoking devices

**Synchronisierung & Geräte → Gekoppelte Geräte** (Paired devices) shows name, date added, last seen, and last synchronization. **Entfernen** (Remove) immediately blocks the device's server access. Data already stored on the device is **not** deleted remotely by this.

**Verbindung trennen** (Disconnect) ends synchronization on this device and gives up its access; local data stays. Deleting locally is a separate, separately confirmed action under „Sicherung & Daten“.

## Privacy

- Local: data is stored unencrypted in the browser profile.
- Transport: TLS (when running over HTTPS).
- Server: stores and processes all synchronized content **in plain text**. This is **not end-to-end encryption**. Protect the server, data directory and backups accordingly.
- True end-to-end encryption was deliberately not added. It would require key management, device approval, recovery and rotation — and future MCP tools on the server could not read encrypted content without an explicitly authorized decryption path.
