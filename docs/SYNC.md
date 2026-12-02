# Synchronisierung

Jedes Gerät speichert alles lokal (IndexedDB) und bleibt offline voll nutzbar. Ein optionaler, selbst betriebener Server ([SERVER.md](SERVER.md)) gleicht die Geräte ab.

## Einrichtung

### 1. Nur lokal (Standard)

Nichts tun. Ohne Server verhält sich Aline wie bisher. Die Seite **Einstellungen → Synchronisierung & Geräte** zeigt dann „Nur lokal“ und erklärt, dass unter dieser Adresse kein Server läuft.

### 2. Sync-Server auf dem Mac und erstes Gerät

1. Server starten (siehe [SERVER.md](SERVER.md)) und Aline **unter der Server-Adresse** öffnen.
2. **Wichtig — bestehende Daten:** IndexedDB gehört zu genau einer Adresse. Hast du Aline bisher z. B. unter `http://localhost:4173` genutzt, sind die Daten unter der Server-Adresse nicht vorhanden. Dann zuerst dort **Sicherung exportieren** und hier unter **Sicherung & Daten** importieren. Eine leere App ist kein Datenverlust.
3. **Einstellungen → Synchronisierung & Geräte**: Gerätename und den Einrichtungscode aus der Serverkonsole eingeben.
4. Erster Abgleich: Ist der Server leer, werden alle Daten des Geräts mit unveränderten IDs hochgeladen.

### 3. Smartphone koppeln

1. Auf dem Mac: **Synchronisierung & Geräte → Gerät hinzufügen**. Es erscheinen ein QR-Code und ein Kopplungscode (10 Minuten gültig, einmalig).
2. Auf dem Smartphone den QR-Code scannen. Er öffnet Aline unter der Server-Adresse; der Code steht nur im URL-Fragment und wird sofort aus der Adresszeile entfernt. Alternativ Aline unter der Server-Adresse öffnen und den Code eintippen.
3. Gerätenamen prüfen, **Koppeln** tippen. Beide Geräte zeigen eine sechsstellige Prüfnummer.
4. Auf dem Mac prüfen, ob die Nummern übereinstimmen, und **Ja, Gerät freigeben** wählen.
5. Das Smartphone erhält eigene, widerrufbare Zugangsdaten (ein HttpOnly-Cookie) und übernimmt die Serverdaten.
6. Optional: Aline auf dem Smartphone zum Home-Bildschirm hinzufügen (Safari → Teilen → Zum Home-Bildschirm).

### 4. Dauerhaft gehosteter Server

Wie 2./3., nur mit der festen HTTPS-Adresse des Servers (NAS, VPS …). Beide Geräte synchronisieren, sobald sie den Server erreichen.

## Wann synchronisiert wird

Beim Start, kurz nach jeder lokalen Änderung, bei wiederhergestellter Verbindung, beim Zurückkehren in die App, alle 60 s während die App sichtbar ist, und über **Jetzt synchronisieren**. Hintergrund-Synchronisierung bei geschlossener App gibt es nicht (iOS bietet dafür keine verlässliche Möglichkeit).

## Statusanzeige

| Status | Bedeutung |
| --- | --- |
| Nur lokal | Synchronisierung nicht eingerichtet. |
| Noch nicht eingerichtet | Verbunden, erster Abgleich steht aus. |
| Synchronisierung läuft | Ein Abgleich läuft gerade. |
| Aktuell | Letzter Abgleich erfolgreich, nichts ausstehend. Wird **nur** nach einem tatsächlich erfolgreichen Abgleich angezeigt. |
| Änderungen warten | Lokal gespeichert, noch nicht übertragen. |
| Offline / Server nicht erreichbar | Keine Verbindung; Änderungen bleiben gespeichert und werden später übertragen. |
| Konflikte vorhanden | Entscheidung nötig (siehe unten). |
| Anmeldung erforderlich / Gerät wurde widerrufen | Kein Serverzugang mehr; lokale Daten unverändert. Neu koppeln. |
| Inkompatible Version | App und Server sprechen verschiedene Protokollversionen. Beide aktualisieren. |

## Was synchronisiert wird

Synchronisiert: Aufgaben (inkl. Checklisten), Projekte, Aufgabenserien und ihre Vorkommen, Erinnerungen (fachlicher Zustand: erledigt, verschoben), Gewohnheiten mit Gruppen, Messwerten, Verlauf und Pausen, Notizen mit Feldern, Ordner, Vorlagen, Verknüpfungen, Buchungen, Kategorien, Budgets, wiederkehrende und geplante Zahlungen, Tagesplanung sowie benutzerweite Einstellungen.

Nur auf dem jeweiligen Gerät: Benachrichtigungs-Berechtigung und -Zustellung (`notifiedAt`), Sicherungszeitpunkt und -erinnerung, Onboarding-Status, eingeklappte Gruppen/Ordner, lokaler Notiz-Verlauf (Revisionen), Geräte-ID, Sitzung, Warteschlange, Diagnose.

Eine Erinnerung, die auf dem Handy als **erledigt** markiert wird, ist auch auf dem Mac erledigt. Dass das Handy bereits eine **Benachrichtigung gezeigt** hat, bleibt dagegen Handy-Sache — der Mac zeigt seine eigene.

## Wie Datenintegrität gesichert wird

- **Lokal zuerst, atomar vorgemerkt:** Jede Änderung wird in derselben IndexedDB-Transaktion gespeichert und als Operation in die Warteschlange geschrieben (Dexie-Middleware). Es gibt keinen Zustand „gespeichert, aber nie vorgemerkt“. Die Oberfläche wartet nie auf den Server.
- **Operationen** tragen eine eindeutige ID, Gerät, Entität, Art, geänderte Felder mit ihrem vorherigen Wert, die zuletzt gesehene Serverrevision und die Protokollversion. Client-Zeitstempel dienen nur der Diagnose.
- **Idempotenz:** Der Server merkt sich verarbeitete Operations-IDs in derselben Transaktion wie die Änderung. Geht die Antwort verloren, wird dieselbe Operation erneut gesendet und nur einmal wirksam (keine doppelten Buchungen, keine doppelt gezählten Werte, keine Notiz-Duplikate).
- **Reihenfolge:** Der Server vergibt fortlaufende Revisionen. Geräte holen „alles nach Revision X“ in Seiten und speichern Daten und Fortschritt atomisch. Abbrüche werden mit exponentiellem Backoff und Zufallsanteil wiederholt; nur ein Tab synchronisiert gleichzeitig (Web Locks).
- **Kein Überschreiben ausstehender Änderungen:** Kommt beim Abholen ein älterer Serverstand an, werden die noch ausstehenden lokalen Feldänderungen darauf erneut angewendet.
- **Wiederholungen:** Neu erzeugte Aufgabenvorkommen, geplante Zahlungen, daraus gebuchte Transaktionen, Standardkategorien und Verknüpfungen erhalten **deterministische IDs** (z. B. aus Serie + Datum). Zwei Geräte, die dieselbe Wiederholung offline erzeugen, erzeugen denselben Datensatz. Bestehende Datensätze behalten ihre IDs.

## Konfliktregeln

Zentral implementiert in `shared/sync/merge.ts` (Feldsemantik in `shared/sync/schema.ts`):

| Situation | Ergebnis |
| --- | --- |
| Verschiedene Felder geändert (z. B. Titel und Priorität) | Beide Änderungen werden übernommen. |
| Gleiches Feld, gleicher neuer Wert | Kein Konflikt. |
| Gleiches Feld, verschiedene Werte | Konflikt. Bis zur Entscheidung gilt überall der zuerst angekommene Wert; der andere ist im Konflikt gespeichert. Auswahl: aktuelle Version behalten oder die andere übernehmen. |
| Notizinhalt auf zwei Geräten geändert | Konflikt; zusätzlich „Beide behalten“: legt eine Konfliktkopie mit der anderen Version an, zum manuellen Zusammenführen. |
| Betrag, Währung, Art, Datum einer Buchung | Normale Felder: gleichzeitige Änderungen sind Konflikte, nie Summen oder Doppelbuchungen. |
| Notiz-Eigenschaften (YAML-Properties) | Pro Eigenschaft getrennt zusammengeführt; dieselbe Eigenschaft unterschiedlich geändert = Konflikt. Der Markdown-Text ist ein Feld: gleichzeitige Änderungen = Konflikt mit „Beide behalten“. |
| Habit-Messwerte | Pro Messwert getrennt zusammengeführt. Derselbe Messwert auf zwei Geräten unterschiedlich gesetzt = Konflikt. Werte werden **nie addiert** (Aline speichert absolute Werte). |
| `updatedAt`, „generiert bis“ | Buchhaltungsfelder: der größere Wert gilt, kein Konflikt, entscheidet nie über Inhalte. |
| Gelöscht vs. geändert | Löschung gilt; die geänderte Fassung bleibt im Konflikt und kann wiederhergestellt werden. |
| Geändert, nachdem anderswo gelöscht | Löschung bleibt (kein stilles Wiederauferstehen); die Änderung bleibt im Konflikt und kann wiederhergestellt werden. |
| Ordner mit Inhalt gelöscht | Die App löscht bzw. verschiebt Inhalte wie bisher selbst; jede dieser Einzeländerungen wird synchronisiert. |
| Verwaiste Verknüpfungen | Werden wie bisher beim Löschen mit entfernt; Verweise auf nicht vorhandene Einträge zeigt die App als fehlend an. |

Löschungen werden als Löschmarkierungen (Tombstones) gespeichert. Entfernt der Betreiber alte Markierungen (`prune-tombstones`), erkennt der Server Geräte, die seitdem nicht abgeglichen haben (`cursor-expired`); diese laden den vollständigen Stand neu, statt alte Daten zurückzuschreiben.

Notizen im alten Block-Format (vor Schema 4), die noch von einem Server oder Gerät kommen, werden beim Empfang automatisch in Markdown umgewandelt. Hat ein Gerät mit aktiver Synchronisierung die Umstellung lokal durchgeführt, überträgt es sie als normale Änderung.

## Erster Abgleich

| Fall | Verhalten |
| --- | --- |
| Server leer, Gerät hat Daten | Zusammenfassung, dann Hochladen mit unveränderten IDs und Beziehungen. |
| Server hat Daten, Gerät leer | Herunterladen und lokal atomar übernehmen (ersetzt nur Startdaten wie Standardkategorien und Vorlagen). |
| Beide haben eigene Daten | Kein automatisches Zusammenführen. Angeboten wird nur: Sicherung exportieren (Pflicht) und dann die Gerätedaten durch die Serverdaten ersetzen — oder abbrechen und lokal weiterarbeiten. |

## Backups bei aktiver Synchronisierung

Import und „Alle Daten löschen“ sind gesperrt, solange die Synchronisierung aktiv ist; sie würden sonst auf allen Geräten Massenlöschungen auslösen. Vorgehen: Verbindung trennen (lokale Daten bleiben), dann importieren; beim erneuten Verbinden greift der erste Abgleich mit bewusster Auswahl. Sicherungen enthalten weder Geräte-ID noch Sync-Zustand oder Zugangsdaten.

## Geräte verwalten und widerrufen

**Synchronisierung & Geräte → Gekoppelte Geräte** zeigt Name, Hinzufügedatum, zuletzt gesehen und letzte Synchronisierung. **Entfernen** sperrt den Serverzugang des Geräts sofort. Bereits auf dem Gerät gespeicherte Daten werden dadurch **nicht** aus der Ferne gelöscht.

**Verbindung trennen** beendet die Synchronisierung auf diesem Gerät und gibt dessen Zugang auf; lokale Daten bleiben. Lokales Löschen ist eine eigene, separat bestätigte Aktion unter „Sicherung & Daten“.

## Datenschutz

- Lokal: Daten liegen unverschlüsselt im Browserprofil.
- Übertragung: TLS (bei HTTPS-Betrieb).
- Server: speichert und verarbeitet alle synchronisierten Inhalte **im Klartext**. Das ist **keine Ende-zu-Ende-Verschlüsselung**. Server, Datenverzeichnis und Sicherungen entsprechend schützen.
- Eine echte Ende-zu-Ende-Verschlüsselung wurde bewusst nicht ergänzt. Sie bräuchte Schlüsselverwaltung, Gerätefreigabe, Wiederherstellung und Rotation — und spätere MCP-Tools auf dem Server könnten verschlüsselte Inhalte ohne ausdrücklich autorisierten Entschlüsselungsweg nicht lesen.
