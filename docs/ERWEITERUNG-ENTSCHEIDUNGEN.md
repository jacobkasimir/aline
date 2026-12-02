# Erweiterung: Icon, Synchronisierung, MCP – Bestandsaufnahme und Entscheidungen

Stand: 2026-12-01. Dieses Dokument beschreibt die Ausgangslage und die Entscheidungen, bevor Code geändert wurde.

## 1. Bestandsaufnahme

| Bereich | Befund |
| --- | --- |
| Name / Branding | „Aline“, Claim „Ein ruhiger, geordneter Ort für deinen Alltag.“ Akzent Indigo `#5B5BD6`, Hintergrund `#F7F8FA`. Bleibt unverändert. |
| Frontend | React 18, React Router 6, Vite 5, TypeScript strict. Deutsch als UI-Sprache. |
| PWA | `vite-plugin-pwa` (generateSW, `registerType: 'prompt'`). Manifest ohne explizite `id`; `start_url` und `scope` = `/`. |
| Icons | `public/icon.svg` (drei Balken), PNGs aus `scripts/make-icons.mjs` (eigener Mini-Rasterer). Maskable-Variante ist nur skaliert. Kein `.ico`. |
| Lokale DB | Dexie 4 auf IndexedDB, Datenbank `aline`, Schema-Version 2, 20 Tabellen, Migrationsmuster vorhanden (`version(n).upgrade`). |
| IDs | UUID v4 als Strings. Deterministisch: Habit-Logs (`habitId|kind|date`), Budgets (`monat|kategorie|währung`), Tage (Datum). |
| Wiederholungen | Aufgabenserien und Finanzvorlagen erzeugen Vorkommen mit eindeutigem `occurrenceKey`-Index, aber **zufälligen IDs** und zufälligen Checklisten-IDs. Standardkategorien werden mit zufälligen IDs angelegt. |
| Notizen | Ein JSON-Dokument pro Notiz, lokaler Zähler `rev` für Mehr-Tab-Konflikte, Revisionen in `noteRevisions`. |
| Löschen | Harte Löschungen; Undo über Snapshots im Speicher. Tabelle `tombstones` existiert, wird aber nicht beschrieben. |
| Backup | JSON-Export aller Tabellen, Import nur als vollständiger Ersatz (validiert). |
| Einstellungen | Ein Datensatz `settings/app`; enthält benutzerweite und gerätespezifische Werte gemischt. |
| Erinnerungen | Fachlicher Zustand (`status`, `nextAt`, `snoozedUntil`) und Zustellstatus (`notifiedAt`) im selben Datensatz. |
| Backend | Keins. |
| Hosting | Lokal (`vite preview`), seit heute zusätzlich statisch auf Netlify (`aline-178943.netlify.app`, durch Team-Login geschützt, noch ohne Nutzerdaten). |
| Tests | Vitest (87 Tests, fake-indexeddb), Playwright (12 E2E-Tests gegen den Production-Build). |
| Laufzeit | Node 26 (LTS) lokal. `node:sqlite` und TypeScript-Typ-Stripping sind ohne Flags verfügbar. |

## 2. Was bleibt unverändert

- Datenmodell, Tabellen, IDs bestehender Datensätze, Domänenlogik, alle Seiten und Abläufe.
- Lokaler Betrieb ohne Server bleibt der Standard. Synchronisierung ist optional.
- Manifest-`start_url`, `scope`, Name. Es wird keine `id` nachträglich gesetzt, damit bestehende Installationen nicht zu einer zweiten PWA werden.
- JSON-Backup (bleibt Sicherung, wird keine Synchronisierung).

## 3. Erforderliche Änderungen

1. **Icon**: neues Master-SVG, reproduzierbarer Export (SVG → PNG/ICO), Manifest- und HTML-Referenzen.
2. **Dexie-Schema v3**: drei neue, nur lokale Tabellen `syncOutbox`, `syncState`, `syncConflicts`. Keine Änderung an bestehenden Tabellen, keine Datenumschreibung → keine riskante Migration. Die neuen Tabellen sind nicht Teil von Backup/Reset.
3. **Outbox im selben Transaktionsrahmen**: eine Dexie-DBCore-Middleware erweitert jede Schreibtransaktion auf synchronisierte Tabellen um `syncOutbox` und schreibt die Operation in derselben IndexedDB-Transaktion. Die bestehenden Services bleiben unverändert.
4. **Deterministische IDs für neu erzeugte Wiederholungen** (Aufgabenvorkommen, geplante Zahlungen, daraus gebuchte Transaktionen, Standardkategorien, Verknüpfungen). Bestehende IDs werden nicht geändert.
5. **Sync-Server** (`server/`): Node + TypeScript (natives Typ-Stripping, kein Build-Schritt), Express 5, SQLite über `node:sqlite`, Migrationen, persistentes Datenverzeichnis.
6. **MCP-Endpunkt** im selben Serverprozess, eigenes Modul, eigene Tokens.
7. **Oberflächen**: Einstellungen → „Synchronisierung & Geräte“ und „Integrationen → Claude / MCP“, dezenter Sync-Indikator.

## 4. Migrationen

| Ebene | Migration | Risiko |
| --- | --- | --- |
| IndexedDB v2 → v3 | Nur neue Tabellen | Kein Datenumbau. Rückweg: Backup-Export (unverändert verfügbar). |
| Server-SQLite | Nummerierte Migrationen in `server/src/db/migrations.ts`, Tabelle `schema_migrations` | Neuer Bestand, keine Altdaten. |

## 5. Origin-Entscheidung (wichtig für bestehende Daten)

IndexedDB gehört zu genau einer Origin (Schema + Host + Port). Für die Synchronisierung liefert **der Sync-Server die PWA selbst aus** (eine gemeinsame HTTPS-Origin für App, `/api`, `/mcp`). Das ist die sicherste Variante: Session-Cookies mit `SameSite=Strict`, kein CORS, keine Drittanbieter-Cookies.

Folge: Die App unter der Server-Adresse ist eine **neue Origin** mit eigener, zunächst leerer Datenbank und eigener PWA-Installation. Bisherige Daten (z. B. unter `localhost:4173`) werden nicht automatisch übernommen. Umzug: Backup auf der alten Adresse exportieren → auf der neuen Adresse importieren → Synchronisierung einrichten (Server leer, Gerät hat Daten). Die Einrichtungsseite weist ausdrücklich darauf hin.

Getrennte Origins (z. B. App auf Netlify, API auf eigenem Server) werden in dieser Version **nicht unterstützt**. Netlify bleibt als reine Offline-Variante ohne Sync nutzbar.

## 6. Neue Abhängigkeiten

| Paket | Wo | Warum |
| --- | --- | --- |
| `express` 5 | Server | Kleines, gepflegtes HTTP-Framework; vom MCP-SDK für den Auth-Router vorausgesetzt. |
| `@modelcontextprotocol/sdk` | Server | Offizielles SDK: Streamable-HTTP-Transport, Protokoll-Lifecycle, OAuth-Endpunkte (PKCE, DCR, Metadaten, Bearer-Prüfung). |
| `express-rate-limit` | Server | Gepflegte Rate-Limits für Einrichtung, Kopplung, OAuth. |
| `qrcode` | Client | QR-Code für die Gerätekopplung. |
| `@resvg/resvg-js` (dev) | Build | Reproduzierbarer SVG→PNG-Export der Icons. |

SQLite kommt aus Node selbst (`node:sqlite`), kein natives Zusatzmodul.

## 7. Sicherheitsgrenzen

- Keine Endpunkte ohne Authentifizierung außer: Health (ohne Details), Einrichtung mit Einmalcode, Kopplungs-Claim mit Einmalgeheimnis, OAuth-Discovery.
- Sync-Geräte: serverseitige Sessions, Cookie `HttpOnly`, `Secure` (bei HTTPS), `SameSite=Strict`, `Path=/api`, Pflicht-Header + Origin-Prüfung gegen CSRF. Im Browser wird kein Token gespeichert.
- MCP: OAuth 2.1 (Authorization Code + PKCE) über das SDK, eigene Tabellen, Access-Token 1 h, Audience = `<origin>/mcp`. MCP-Tokens gelten nicht für `/api/sync`, Gerätesessions nicht für `/mcp`.
- MCP liefert **keine** Tools, Resources oder Prompts mit App-Daten. `tools/list` ist leer, unbekannte Aufrufe werden abgelehnt.
- Server sieht Inhalte im Klartext (TLS für den Transport, keine Ende-zu-Ende-Verschlüsselung). Das wird so dokumentiert.
- Lokaler Server bindet standardmäßig an `127.0.0.1`. Host-Header- und Origin-Prüfung gegen DNS-Rebinding.
- Keine Ports, Tunnel oder Weiterleitungen werden automatisch eingerichtet.

## 8. Synchronisierte und lokale Daten

Synchronisiert: `settings` (nur benutzerweite Felder), `days`, `projects`, `tasks`, `taskSeries`, `reminders` (ohne `notifiedAt`), `habitGroups`, `habits`, `habitLogs`, `noteFolders`, `notes` (ohne lokalen `rev`), `noteTemplates`, `categories`, `transactions`, `recurring`, `planned`, `budgets`, `links`.

Nur lokal: `noteRevisions` (lokaler Verlauf), `tombstones`, die Sync-Tabellen, `settings.notificationsEnabled`, `settings.lastBackupAt`, `settings.backupReminderDays`, `settings.onboardingDone`, `reminders.notifiedAt`, `collapsed` bei Habit-Gruppen und Notizordnern (UI-Zustand), `notes.rev`.

## 9. Bewusst nicht umgesetzt

- Zusammenführen zweier bereits unabhängig befüllter Datenbestände (Erstabgleich Fall C): Die App verlangt eine bewusste Entscheidung mit vorherigem Export.
- Additive Zusammenführung paralleler Habit-Inkremente: Der Client speichert absolute Werte; gleichzeitige Änderungen desselben Messwerts werden als Konflikt gemeldet, nie summiert.
- Ende-zu-Ende-Verschlüsselung, Echtzeit-Push (WebSocket/SSE), Hintergrund-Sync unter iOS.
