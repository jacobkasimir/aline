# Aline-Server: Betrieb

Der Server ist **optional**. Er liefert die PWA aus, synchronisiert Geräte und stellt den MCP-Anschluss bereit — alles unter **einer** HTTPS-Adresse. Ohne Server funktioniert Aline wie bisher rein lokal.

- Laufzeit: Node.js ≥ 22.18 (getestet mit Node 26). TypeScript läuft direkt (Typ-Stripping), kein Build-Schritt für den Server.
- Datenbank: SQLite über das in Node enthaltene `node:sqlite`, WAL-Modus, Migrationen in `server/src/db/migrations.ts`.
- Keine Cloud-Abhängigkeit, keine Telemetrie.

## Schnellstart (lokal, nur dieser Mac)

```bash
npm install
npm run build          # PWA bauen (wird vom Server ausgeliefert)
npm run server         # http://localhost:8787
```

Beim ersten Start gibt der Server einen **einmaligen Einrichtungscode** in der Konsole aus. Öffne `http://localhost:8787`, gehe zu **Einstellungen → Synchronisierung & Geräte** und gib den Code ein. Neuer Code: `npm run server -- setup-code`.

`localhost` ist nur von diesem Mac aus erreichbar. Für das Smartphone siehe unten.

## Umgebungsvariablen

| Variable | Standard | Bedeutung |
| --- | --- | --- |
| `ALINE_PUBLIC_URL` | `http://localhost:<port>` | Adresse, unter der Geräte und Claude den Server erreichen. Für alles außer localhost **muss** sie HTTPS sein (der Server startet sonst nicht). Bestimmt Cookie-`Secure`, OAuth-Issuer und MCP-Ressource. |
| `ALINE_HOST` | `127.0.0.1` | Bind-Adresse. Standard nur Loopback. `0.0.0.0` nur hinter Reverse Proxy oder im Container. |
| `ALINE_PORT` | `8787` | Port. |
| `ALINE_DATA_DIR` | `./server-data` | Persistentes Datenverzeichnis (Rechte 0700). |
| `ALINE_STATIC_DIR` | `./dist` | Gebaute PWA. Leer = nur API. |
| `ALINE_TRUST_PROXY` | `0` | Anzahl vertrauenswürdiger Proxy-Hops (für Client-IPs in Rate-Limits). |
| `ALINE_EXTRA_HOSTS` | – | Weitere erlaubte Host-Namen (DNS-Rebinding-Schutz). |
| `ALINE_SERVER_NAME` | `Aline` | Anzeigename bei Kopplung und Zustimmung. |
| `ALINE_MCP_ALLOWED_ORIGINS` | – | Zusätzliche Browser-Origins für `/mcp` (normalerweise leer). |
| `ALINE_ALLOW_INSECURE_HTTP` | – | `1` erlaubt eine HTTP-Adresse außerhalb von localhost. **Nur für isolierte Tests.** |

Vorlage: `server/.env.example`. Es gibt keine konfigurierten Geheimnisse; Zugangsdaten entstehen zur Laufzeit und werden nur als SHA-256-Hash gespeichert.

## Befehle

```bash
npm run server                               # Server starten
npm run server -- setup-code                 # Einrichtungscode für das erste Gerät
npm run server -- reset-access               # alle Geräte widerrufen (Daten bleiben), neuer Einrichtungscode
npm run server -- backup /pfad/aline.sqlite  # konsistente Sicherung, auch im laufenden Betrieb
npm run server -- prune-tombstones 180       # Löschmarkierungen älter als 180 Tage entfernen
npm run server -- mcp-stdio                  # MCP über stdio für lokale Clients
```

## Betriebsvarianten

### A. Server auf dem Mac

- Aline läuft auf dem Mac unter der Server-Adresse; das Smartphone synchronisiert, wenn es den Mac erreicht.
- Ist der Mac aus oder schläft er, wird nicht synchronisiert. Beide Geräte bleiben lokal voll nutzbar und gleichen später ab.
- Für das Smartphone wird eine **HTTPS-Adresse mit vertrauenswürdigem Zertifikat** benötigt. Eine LAN-IP wie `http://192.168.1.20:8787` funktioniert nicht: Das Handy behandelt sie nicht als sicheren Kontext (kein Service Worker, keine Installation) und der Server verweigert ungesicherte Nicht-localhost-Adressen.
- Praktikable Wege (bewusst selbst einzurichten, Aline richtet nichts automatisch ein):
  - **Privates Netzwerk mit HTTPS**, z. B. Tailscale mit `tailscale serve` (liefert `https://<mac>.<tailnet>.ts.net` mit gültigem Zertifikat, nur für Geräte im eigenen Tailnet). Dann `ALINE_PUBLIC_URL=https://<mac>.<tailnet>.ts.net` setzen.
  - Eigene Domain + Reverse Proxy (Caddy) auf dem Mac mit Zertifikat.

### B. Dauerhaft laufender Server (NAS, Raspberry Pi, Heimserver, VPS)

Empfohlen, wenn beide Geräte jederzeit synchronisieren sollen. Server hinter einem Reverse Proxy mit TLS betreiben, z. B. mit `compose.yaml` und Caddy:

```
aline.example.org {
  reverse_proxy 127.0.0.1:8787
}
```

Dazu `ALINE_PUBLIC_URL=https://aline.example.org`, `ALINE_TRUST_PROXY=1`. Der Proxy muss den `Host`-Header unverändert weiterreichen.

**Firewall:** Nur 443 (bzw. der Proxy-Port) nach außen öffnen, nie 8787 direkt. Öffentlich erreichbar zu sein ist eine bewusste Entscheidung: Der Server ist durch Kopplung/OAuth geschützt, die Daten liegen dort aber im Klartext (siehe Datenschutz).

## Container

`Dockerfile` und `compose.yaml` liegen bei: mehrstufiger Build, Ausführung als Benutzer `node` (nicht root), Daten im Volume `/data`, schreibgeschütztes Root-Dateisystem, keine Geheimnisse im Image, Port nur an Loopback des Hosts gebunden.

> Ehrlicher Stand: Die Container-Dateien wurden geschrieben, aber in dieser Umgebung **nicht gebaut oder gestartet** (Docker-Daemon lief nicht). Bitte vor produktivem Einsatz einmal `docker compose up --build` prüfen.

## Sicherung und Wiederherstellung (Server)

SQLite läuft im WAL-Modus. **Nicht einfach die Datei `aline.sqlite` kopieren** — dabei können noch nicht zurückgeschriebene Änderungen aus `aline.sqlite-wal` fehlen.

- Konsistente Sicherung im laufenden Betrieb: `npm run server -- backup /backup/aline-$(date +%F).sqlite` (nutzt `VACUUM INTO`).
- Alternativ: Server stoppen, dann das ganze Datenverzeichnis kopieren.
- Wiederherstellen: Server stoppen, Sicherung als `<ALINE_DATA_DIR>/aline.sqlite` ablegen (vorhandene `-wal`/`-shm`-Dateien entfernen), Server starten. Geräte synchronisieren danach mit dem wiederhergestellten Stand; Änderungen, die nach der Sicherung nur auf dem Server lagen, fehlen.
- Sicherungen enthalten alle synchronisierten Inhalte im Klartext. Entsprechend geschützt aufbewahren.

Unabhängig davon bleibt der JSON-Export in der App (pro Gerät) erhalten.

## Aktualisieren

```bash
git pull && npm install && npm run build
# Server neu starten (Migrationen laufen beim Start automatisch)
```

Vorher eine Serversicherung anlegen. Ändert sich das Sync-Protokoll, melden ältere Clients „Inkompatible Version“, statt Daten falsch zu verarbeiten; sie aktualisieren sich über den Service Worker beim nächsten Öffnen.

## Wiederherstellung bei Verlust aller Geräte

Auf dem Server `npm run server -- reset-access` ausführen: Alle Geräte werden widerrufen, die Daten bleiben, ein neuer Einrichtungscode wird ausgegeben. Damit ein Gerät neu einrichten (Fall „Server hat Daten, Gerät leer“ → Daten herunterladen).

## Sicherheitsmerkmale (Überblick)

- Geräte: serverseitige Sessions, Cookie `HttpOnly`, `Secure` (bei HTTPS), `SameSite=Strict`, `Path=/api`; CSRF-Schutz über Pflicht-Header und Origin-Prüfung; Widerruf sofort wirksam.
- Ersteinrichtung nur mit Einmalcode aus der Serverkonsole; Kopplung mit 10-Minuten-Einmalgeheimnis (~158 Bit) plus Bestätigung per Prüfnummer am bestehenden Gerät.
- Rate-Limits auf Einrichtung, Kopplung, API, OAuth und MCP; Body-Limits (API 5 MB, MCP 1 MB); Timeouts.
- Host-Header-Prüfung gegen DNS-Rebinding; Standard-Bind an Loopback.
- Fehlerantworten enthalten nur Codes, keine Stacktraces, Tokens oder Inhalte. Health-Endpunkt ohne Inhalte.
- Gespeicherte Geheimnisse nur als SHA-256-Hash (Ausnahme: Client-Secrets vertraulicher OAuth-Clients, die das MCP-SDK im Klartext vergleicht; die üblichen MCP-Clients sind öffentliche Clients ohne Secret).
