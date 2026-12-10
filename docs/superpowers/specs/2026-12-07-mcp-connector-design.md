# Aline als Claude-Connector (MCP) – Entwurf

Stand: 2026-12-07 · Status: Entwurf, wartet auf Freigabe

## Wozu

Jacob erzählt Claude im Chat (claude.ai, Desktop oder Handy) nebenbei etwas, zum Beispiel „Ich bewerbe mich bei Firma X“ oder „Dieses Buch klingt interessant“. Claude macht daraus selbständig passende Einträge in Aline: eine Aufgabe („Bei X einlesen“), eine Notiz („Will mich bei X bewerben“, später „Beworben am …“), einen Buch-Eintrag und so weiter. Die Einträge erscheinen wenige Sekunden später auf allen Geräten, genauso wie Änderungen von einem anderen Gerät.

Heute gibt es keinen Weg dafür. Den alten MCP-Endpunkt hatte der selbst gehostete Server, und er stellte keine Werkzeuge bereit. Er wurde beim Umzug auf Supabase entfernt (siehe `docs/MIGRATION.md`).

## Ziele

- Ein Custom Connector in claude.ai, angemeldet mit dem bestehenden Aline-Konto (Supabase Auth, OAuth 2.1).
- Claude darf **Notizen, Notizordner, Aufgaben, Projekte, Habits und Habit-Einträge lesen, anlegen, ändern und löschen**.
- Claude darf **Buchungen (Finanzen) nur anlegen**. Beträge, Buchungen, Daueraufträge und Budgets kann Claude nicht lesen. Claude sieht nur die Namen und IDs der Kategorien, damit eine Buchung in der richtigen Kategorie landet.
- Claudes Einträge sehen aus wie von Hand angelegte. Claude nutzt vorhandene Ordner, Vorlagen und Felder (Properties), Projekte und Tags.
- Claude sucht vor dem Anlegen nach Vorhandenem und ergänzt es, statt Doppelungen zu erzeugen. Das steht in den Werkzeugbeschreibungen.
- Den Zugriff kann man jederzeit in Aline wieder entziehen.

## Nicht-Ziele (erste Version)

Alles Folgende ist Ermessensentscheidung von Claude Code, Jacob kann es umstellen:

- Erinnerungen (`reminders`), wiederkehrende Aufgaben (`taskSeries`), Tagesfokus (`days`), Notizvorlagen und Habit-Gruppen *bearbeiten*. Lesen über die Übersicht reicht. Diese Werkzeuge kommen später dazu.
- Anhänge, Notiz-Versionsverlauf.
- Daten, die nur lokal liegen. Der Connector sieht nur, was über die Supabase-Synchronisierung in der Cloud liegt.
- Andere KI-Clients gezielt unterstützen. Alles, was MCP mit OAuth spricht, funktioniert wahrscheinlich, getestet wird mit Claude.

## Anti-Ziele (wäre ein Fehlschlag, auch wenn es technisch läuft)

- Claude kann Finanzdaten lesen, auf irgendeinem Weg: direkt, über `sync_pull`, über gespeicherte Ergebnisse in `sync_ops` oder über Snapshots in `sync_conflicts`.
- Claudes Schreibvorgänge erzeugen kaputte Datensätze, Sync-Konflikte im Normalfall oder Daten, die die App anders darstellt als selbst angelegte.
- Jemand anderes als Jacob kommt über den Connector an Jacobs Daten.

## Rahmenbedingungen

- Supabase im kostenlosen Tarif. Der OAuth-2.1-Server samt dynamischer Client-Registrierung ist dort ohne Aufpreis enthalten (geprüft am 2026-12-07, supabase.com/pricing). Anmeldung nur per Passwort, eigene Auth-Mails gibt es ohne SMTP nicht.
- Die App ist eine PWA auf Cloudflare Pages und speichert lokal in IndexedDB (Dexie). Die Synchronisierung läuft über `sync_push` und `sync_pull` (`supabase/migrations/20261207100000_sync.sql`, Protokoll in `shared/sync/protocol.ts`).
- Schreiben geht nur mit einem registrierten Gerät (`devices`). `sync_push` wirft `revoked`, wenn es fehlt.
- Bestehende Edge Functions nutzen Deno und `npm:@supabase/supabase-js@2`, gemeinsame Helfer liegen in `supabase/functions/_shared`.

## Ansätze

1. **Supabase Edge Function plus Supabase-OAuth** – gewählt.
   Der Server liegt dort, wo schon die Datenbank-Logik liegt. Supabase liefert die OAuth-Bausteine (`@supabase/server`: `withOAuthProtectedResource`, `withSupabase({ auth: 'user' })`). Es entstehen keine Zusatzkosten. Der Haken: Ein OAuth-Token hat dieselben Datenbankrechte wie Jacob selbst. Deshalb kommt eine Absicherung der Finanzen in die Datenbank (siehe unten).
2. **Cloudflare Worker statt Edge Function.** Gleiche Anmeldung, nur ein zweiter Ort für Server-Code und Geheimnisse, ohne inhaltlichen Vorteil. Verworfen.
3. **Geheimer Token in der Connector-URL statt OAuth.** Schneller gebaut, aber wer die URL hat, hat alle Daten, und Tokens landen leicht in Logs. Verworfen.

Jacob hat Ansatz 1 gewählt.

## Was entschieden ist

### Anmeldung und Zustimmung

- Im Supabase-Projekt wird der OAuth-2.1-Server aktiviert, zusammen mit der dynamischen Client-Registrierung, damit Claude sich selbst registrieren kann. Die Autorisierungsseite zeigt auf die App: `https://<app-domain>/oauth/consent`.
- Die App bekommt die Route `/oauth/consent`:
  - Ist man nicht angemeldet, erscheint zuerst die normale Anmeldung, danach geht es zurück zur Zustimmung.
  - Die Seite zeigt den Client-Namen, also das, was der Client bei der Registrierung angibt, und in Klartext, was er darf: „Notizen, Aufgaben, Projekte und Habits lesen, anlegen, ändern und löschen. Buchungen nur anlegen, nicht lesen.“
  - Dazu die Knöpfe „Erlauben“ und „Ablehnen“.
- In den Einstellungen unter „Synchronisierung & Geräte“ (oder einem eigenen Abschnitt „Verbundene Apps“) stehen die erteilten OAuth-Freigaben, jeweils mit „Zugriff entziehen“.

### Server

- Neue Edge Function `supabase/functions/mcp`. MCP über Streamable HTTP, zustandslos. Jeder Aufruf trägt das OAuth-Token, und alle Datenbankzugriffe laufen mit dem Token des Nutzers, also unter RLS, nie mit dem Service-Key.
- **Claude als Gerät** (Ermessensentscheidung von Claude Code): Beim ersten schreibenden Aufruf legt die Function ein Gerät „Claude“ an, eines pro Nutzer und OAuth-Client (`client_id`), und verwendet es danach immer wieder. Dafür bekommt `devices` eine neue Spalte `oauth_client_id` (nullable).
  - Den Zugriff entzieht man an genau einer Stelle, unter „Verbundene Apps“. Das widerruft die OAuth-Freigabe und löscht das zugehörige Gerät. Claude bekommt danach keine neuen Tokens mehr; der Zugriff endet spätestens, wenn das aktuelle Access-Token abläuft (etwa nach einer Stunde). Bis dahin kann die Function ein Gerät „Claude“ neu anlegen; ein solches Gerät ohne aktive Freigabe lässt sich in der Geräteliste normal entfernen.
  - In der normalen Geräteliste erscheinen Claude-Geräte, solange ihre Freigabe besteht, nicht zum Löschen, sondern mit Verweis auf „Verbundene Apps“.
  - Registriert sich Claude beim erneuten Verbinden mit einer neuen `client_id`, entsteht ein neues Gerät. Das alte verschwindet, sobald seine Freigabe widerrufen wird. Freigaben ohne aktives Token räumt die Liste mit auf.
- **Schreiben** geht immer als `SyncOp` über `sync_push`, nie direkt in `sync_entities`. Revisionen, Feld-für-Feld-Zusammenführung, Idempotenz und Realtime-Signal bleiben dadurch unverändert. Bei Änderungen liest die Function vorher den aktuellen Stand (`data`, `rev`) und schickt dann `fields`, `base` und `baseRev` mit, damit die normale Konfliktlogik greift.
- **Lesen** geht per `select` auf `sync_entities` (unter RLS), gefiltert nach `tbl` und `deleted = false`.
- Neue Datensätze halten dieselben Regeln ein wie die App, insbesondere:
  - Habit-Einträge bekommen die ID `logId(habitId, kind, date)`.
  - `createdAt` und `updatedAt` werden gesetzt.
  - Neue Aufgaben ohne Projekt landen in der Inbox (`projectId: null`).
  - Pflichtfelder bekommen dieselben Standardwerte wie in `src/db/services/*`.

### Werkzeuge (erste Version)

Die Werkzeuge sind allgemein gehalten, nicht pro Situation. Claude setzt Fälle wie „Bewerbung“ oder „Buch“ aus ihnen zusammen. Jede Beschreibung sagt Claude, wann das Werkzeug passt, und dass Claude vor dem Anlegen suchen soll.

| Bereich | Werkzeuge |
|---|---|
| Überblick | `get_overview`: Notizordner, Notizvorlagen (Name, Felder), Projekte, Habit-Gruppen, Habits (Name, ID), Finanzkategorien (nur Name, ID, Typ), häufige Tags. Damit weiß Claude, wohin etwas gehört. |
| Notizen | `search_notes` (Text, Ordner, Tag, archiviert ja/nein), `get_note`, `create_note` (Titel, Text als Markdown, Ordner, Vorlage, Felder, Tags, Farbe), `update_note` (einzelne Felder ändern, Text ersetzen oder anhängen, verschieben, archivieren, anheften), `delete_note`, `create_note_folder` |
| Aufgaben | `list_tasks` (Status, Projekt, Fälligkeitszeitraum, Text), `get_task`, `create_task` (Titel, Beschreibung, Priorität, Fälligkeit, Uhrzeit, Projekt, Tags, Checkliste), `update_task` (inkl. erledigen und wieder öffnen), `delete_task`, `create_project`, `update_project` |
| Habits | `list_habits` (mit Stand für ein Datum: erledigt, Wert), `log_habit` (Datum, erledigt oder Wert pro Kennzahl, Notiz), `create_habit` (Name, Beschreibung, Gruppe, Art: abhaken oder Zahl mit Einheit, Rhythmus: täglich, an Wochentagen oder x-mal pro Woche), `update_habit` (Name, Beschreibung, Gruppe, archivieren), `delete_habit` |
| Verknüpfungen | `link_items`: Notiz mit Aufgabe oder Habit verbinden (`links`), zum Beispiel die Bewerbungsnotiz mit der Aufgabe „Einlesen“ |
| Finanzen | `create_transaction` (Einnahme oder Ausgabe, Betrag, Währung, Titel, Kategorie, Datum, Zahlungsart, Notiz). Kein Lese-, Änderungs- oder Löschwerkzeug. |

Löschen ist erlaubt, Jacobs Entscheidung. Es läuft als normaler Lösch-Vorgang (Tombstone) über `sync_push`.

### Finanzen in der Datenbank absichern

Tokens vom OAuth-Server tragen den Claim `client_id`, App-Sitzungen nicht. Das prüft die Umsetzung zuerst. Ein OAuth-Token funktioniert auch direkt gegen die Datenbank-API, nicht nur über die Function. Eine echte Grenze ist deshalb nur das, was die Datenbank selbst durchsetzt. Grenzen auf Werkzeug-Ebene, etwa „Erinnerungen nur lesen“, sind Komfort, kein Schutz. Das ist in Ordnung, denn dort geht es nicht um Vertraulichkeit.

Eine Migration ergänzt **restriktive** RLS-Policies: Ist `auth.jwt() ->> 'client_id'` gesetzt, gilt Folgendes:

- `sync_entities`: Zeilen mit `tbl in ('transactions', 'recurring', 'planned', 'budgets')` lassen sich weder lesen noch einfügen oder ändern.
- `sync_conflicts`: Zeilen zu diesen Tabellen sind nicht lesbar, denn die Snapshots enthalten Beträge.
- `sync_ops` bleibt ungefiltert (Ermessensentscheidung von Claude Code). Die gespeicherten Ergebnisse enthalten nur opId, Status und Revision, keine Beträge, und die Tabelle hat keine Spalte `tbl`.
- `sync_pull` läuft als SECURITY INVOKER und filtert dadurch automatisch mit.
- **Buchungen anlegen** (Ermessensentscheidung von Claude Code): Der normale Weg über `sync_process_op` funktioniert unter diesen Policies nicht, denn er liest die bestehende Zeile und schreibt mit `on conflict … returning`. Deshalb gibt es eine eigene, schmale SECURITY-DEFINER-Funktion `mcp_create_transaction(p_device uuid, p_id text, p_data jsonb)`. Sie nimmt den Nutzer aus `auth.uid()`, prüft das Gerät und die Felder, lehnt eine schon vorhandene ID ab und legt die Buchung über dieselbe interne Logik an, also mit Revision, Realtime-Signal und Eintrag in `sync_ops`. Sie gibt nur Status und Revision zurück. Am bestehenden Sync-Code für alle Geräte ändert sich nichts.
- **Bewusst nicht gesperrt** (Jacobs Entscheidung): Geldbeträge in Notizfeldern (z. B. Gehalt in einer Bewerbungsnotiz) und Verknüpfungen (`links`) von Notizen zu Buchungen. Die Verknüpfungen zeigen nur IDs, keine Beträge. Ebenso finanzbezogene Einstellungen in `settings`.
- Ein SQL-Test unter `tests/sql/` prüft:
  - Ein Token mit `client_id` sieht keine Finanzzeilen, auch nicht direkt über die API und nicht über `sync_pull`.
  - Es kann trotzdem eine Buchung anlegen.
  - Ein normales App-Token sieht unverändert alles.

### Erfolg

Jacob schreibt in claude.ai „Ich will mich bei Firma X bewerben, Frist Freitag“. Danach gibt es in Aline eine Aufgabe mit Fälligkeit Freitag und eine Notiz im passenden Ordner. Beide sind miteinander verknüpft und erscheinen ohne weiteres Zutun auf dem Handy. Fragt er Claude danach, wie viel er diesen Monat ausgegeben hat, kann Claude es nicht beantworten.

## Was der Umsetzung überlassen ist

- Aufteilung des Codes, also wie viel Domain-Logik aus `src/domain` und `shared/` die Function wiederverwendet und wie (Import über relative Pfade oder Kopie in `_shared`). Ziel: keine zweite, abweichende Regelquelle.
- Wahl der MCP-Server-Bibliothek für Deno sowie genaue Werkzeug-Schemas, Namen und Beschreibungen.
- Ob die Notizfunktionen in der App (Wikilinks → `links`) beim Eintreffen von Claudes Notizen nachgezogen werden oder ob die Function sie selbst pflegt.
- Gestaltung der Zustimmungsseite und der Liste „Verbundene Apps“ im bestehenden Stil.
- Begrenzungen wie maximale Suchergebnisse, Textlängen und Paginierung.
- Doku für Jacob: Einrichtung im Supabase-Dashboard und Connector in claude.ai hinzufügen (in `DEPLOYMENT.md`).
