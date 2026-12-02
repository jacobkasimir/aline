# MCP-Anschluss für Claude

**Stand: Verbindung ja, fachlicher Zugriff nein.** Der Aline-Server spricht echtes MCP (offizielles SDK `@modelcontextprotocol/sdk` 1.32). Es sind **keine Tools, keine Resources und keine Prompts** registriert. Claude kann sich verbinden und anmelden, aber keine Aufgaben, Notizen, Gewohnheiten oder Finanzen lesen oder ändern.

## Überblick

| Punkt | Umsetzung |
| --- | --- |
| Endpunkt | `<ALINE_PUBLIC_URL>/mcp` |
| Transport | Streamable HTTP (zustandslos: jede Anfrage authentifiziert sich selbst; keine Session-IDs, die Neustarts überdauern müssten). Kein veralteter HTTP+SSE-Transport. |
| Lokal | `npm run server -- mcp-stdio` — dieselbe Serverdefinition über stdio; Protokoll auf stdout, Logs auf stderr. |
| Fähigkeiten | `tools` (`listChanged: false`). `tools/list` liefert `[]`, jeder `tools/call` wird mit „Unknown tool“ abgelehnt. `resources`/`prompts` werden nicht angekündigt. |
| Anmeldung | OAuth 2.1 Authorization Code + PKCE (S256), Dynamic Client Registration, Metadaten nach RFC 8414 / RFC 9728, Token-Widerruf. Protokollteile aus dem SDK, Speicherung und Zustimmung in `server/src/mcp/auth.ts`. |
| Tokens | Access-Token 1 h, Audience/Ressource = `<origin>/mcp` (wird geprüft); Refresh-Token 30 Tage, rotierend, Wiederverwendung widerruft den Client. |
| Trennung | MCP-Tokens öffnen nicht `/api/sync`; Geräte-Cookies (Pfad `/api`) öffnen nicht `/mcp`. |
| Standard | MCP ist **deaktiviert**, bis es in der App eingeschaltet wird. |

## Zustimmung

Beim Verbinden öffnet Claude eine Anmeldeseite des Servers mit dem Text:

> Claude darf sich mit diesem MCP-Server verbinden. Derzeit sind keine Tools und keine Zugriffe auf persönliche App-Daten freigegeben. Werden später Tools ergänzt, wird über deren Berechtigungen gesondert entschieden.

Die Seite selbst gibt nichts frei. Freigegeben wird in Aline auf einem **gekoppelten Gerät** unter **Einstellungen → Integrationen (Claude / MCP) → Offene Verbindungsanfragen**, nach Vergleich einer sechsstelligen Prüfnummer. Erst dann stellt der Server einen einmaligen Autorisierungscode (5 min) aus. Der angezeigte Client-Name stammt vom Client selbst und ist **nicht überprüft**.

Die heutige Zustimmung umfasst nur den Scope `mcp:connect`. Spätere Tools müssen eigene Scopes bekommen; eine bestehende Freigabe gilt nicht automatisch für sie.

## Erreichbarkeit — was wirklich geht

- Ein **lokaler** Client auf dem Mac (stdio oder `http://localhost:8787/mcp`) erreicht einen lokal laufenden Server.
- Ein **entfernt laufender Connector** (z. B. Claude im Browser, dessen MCP-Verbindungen von Anthropics Servern ausgehen) kann `localhost` auf deinem Mac **nicht** erreichen und auch keine reine Heimnetz-Adresse.
- Ein privates Netzwerk (z. B. Tailscale) hilft nur Clients, die selbst in diesem Netzwerk sind.
- Ein Remote-Connector braucht eine für ihn **öffentlich erreichbare HTTPS-Adresse**. Das muss bewusst eingerichtet werden (Reverse Proxy, Domain, Firewall — siehe [SERVER.md](SERVER.md)). Aline öffnet keine Ports und startet keine Tunnel.

## Clients verbinden

> **Prüfstand:** Getestet wurde die Protokollverbindung mit dem offiziellen MCP-SDK-Client (HTTP inkl. vollständigem OAuth-Ablauf sowie stdio) und mit dem eingebauten Selbsttest. **Kein Claude-Client wurde in dieser Umgebung getestet.** Die folgenden Schritte entsprechen dem dokumentierten Verhalten der Clients, sind aber **nicht verifiziert** und manuell zu bestätigen.

### Claude Code (nicht verifiziert)

```bash
claude mcp add --transport http aline https://aline.example.org/mcp
```

Beim ersten Zugriff (z. B. `/mcp` in Claude Code) öffnet sich die Anmeldeseite im Browser; dort die Prüfnummer notieren und in Aline freigeben. Lokal (Server auf demselben Mac) funktioniert auch `http://localhost:8787/mcp`.

### Claude Desktop (nicht verifiziert)

- Entfernt: Einstellungen → Connectors → benutzerdefinierten Connector mit der HTTPS-Adresse `…/mcp` hinzufügen (erfordert öffentliche Erreichbarkeit, siehe oben).
- Lokal über stdio, Eintrag in `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "aline": {
      "command": "node",
      "args": ["/Pfad/zu/aline/server/src/main.ts", "mcp-stdio"],
      "env": { "ALINE_DATA_DIR": "/Pfad/zu/aline/server-data" }
    }
  }
}
```

stdio benötigt keine OAuth-Freigabe: Wer den Prozess lokal starten kann, hat ohnehin Zugriff auf das Datenverzeichnis. Auch hier gibt es keine Tools.

### Claude im Browser / Remote-Connector (nicht verifiziert)

Benutzerdefinierten Connector mit der öffentlichen HTTPS-Adresse `…/mcp` hinzufügen. Der Connector registriert sich per Dynamic Client Registration (seine HTTPS-Rückleitungsadresse wird akzeptiert) und öffnet die Anmeldeseite.

Falls ein Client einen Server ohne Tools nicht als nutzbaren Connector anzeigt, ist das so zu erwarten; die Protokollverbindung lässt sich dann über die Diagnose in Aline nachweisen („Letzte MCP-Initialisierung durch einen Client“).

## Status in der App

**Einstellungen → Integrationen** unterscheidet: konfiguriert/aktiviert · Server erreichbar · Protokoll-Selbsttest (ein echter MCP-Handshake des Servers mit sich selbst über Loopback, 60-Sekunden-Token, nichts davon geht an den Browser) · letzte Initialisierung durch einen **echten** Client (mit Zeitpunkt und unbestätigtem Client-Namen). Ein Selbsttest oder Health-Check wird nie als „Claude verbunden“ angezeigt; über HTTP gibt es keinen dauerhaften Live-Status.

Aktionen: Endpunkt kopieren, Erreichbarkeit prüfen, Protokoll testen, Anfragen freigeben/ablehnen, Clients widerrufen, MCP deaktivieren. Die Diagnose zeigt nur Zeit, Ereignis, Client-Angabe, Protokollversion und einen bereinigten Fehlercode — nie Inhalte oder Tokens.

## Widerrufen

- Einzelner Client: **Autorisierte Clients → Widerrufen**. Alle Tokens werden sofort ungültig.
- Alles: MCP deaktivieren. Solange es aus ist, lehnt `/mcp` jede Anfrage ab und keine Token-Prüfung gelingt.

## Tools ergänzen (später)

Erweiterungsstelle: `server/src/mcp/tools/index.ts` und `server/src/mcp/tool-registry.ts`.

```
server/src/mcp/
  server.ts            MCP-Serverdefinition (Capabilities, Handler) – für HTTP und stdio
  transport.ts         Streamable HTTP (zustandslos)
  auth.ts              OAuth-Provider (Speicherung, Zustimmung, Tokens)
  consent.ts           Anmeldeseite
  connection-state.ts  technisches Verbindungsprotokoll
  tool-registry.ts     zentrale Registry (Validierung, Scope-Prüfung)
  tools/index.ts       Registrierung – heute leer
  configuration.ts     An/Aus, Endpunkte, Token-Laufzeiten
```

Vorgehen für ein Tool:

1. Datei in `server/src/mcp/tools/` mit einer `ToolDefinition` (Name, Beschreibung, JSON-Schema, `requiredScopes`, `handler`).
2. Eingaben im Handler validieren (z. B. mit `zod`, bereits als SDK-Abhängigkeit vorhanden).
3. Eigenen Scope festlegen (z. B. `aline:tasks.read`), in `scopesSupported` aufnehmen und die Zustimmungsseite um die konkrete Freigabe erweitern. Bestehende Tokens erhalten neue Scopes nicht automatisch.
4. Fachliche Dienste verwenden (lesen über die Entitäten des Sync-Stores bzw. einen eigenen Service), keine freien SQL-Abfragen.
5. In `tools/index.ts` registrieren; `listChanged` bleibt `false`, solange Tools sich zur Laufzeit nicht ändern.
6. Tests ergänzen; der bestehende Test „keine Tools“ muss bewusst angepasst werden.

Hinweis zur Verschlüsselung: Weil der Server Inhalte im Klartext hält, können künftige Tools sie lesen — mit genau den Freigaben, die dafür eingeführt werden. Eine spätere Ende-zu-Ende-Verschlüsselung würde dies verhindern, solange es keinen ausdrücklich autorisierten Entschlüsselungsweg gibt.
