/**
 * Aline sync + MCP server.
 *
 *   node server/src/main.ts [serve]            start the server
 *   node server/src/main.ts setup-code         issue a new one-time setup code (first device)
 *   node server/src/main.ts reset-access       revoke all devices (data stays), issue a setup code
 *   node server/src/main.ts backup <file>      consistent SQLite backup (safe while running, WAL-aware)
 *   node server/src/main.ts prune-tombstones <days>
 *   node server/src/main.ts mcp-stdio          MCP over stdio for local clients (same server logic)
 *
 * Logs go to stderr. In stdio mode stdout carries only MCP protocol messages.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { loadConfig } from './config.ts';
import { DatabaseSync, getMeta, openDatabase, setMeta } from './db/database.ts';
import { createApp } from './http/app.ts';
import { hasActiveDevices, issueSetupCode, resetAccess } from './auth/setup.ts';
import { pruneTombstones } from './sync/store.ts';
import { newId } from './util/crypto.ts';
import { createToolRegistry } from './mcp/tools/index.ts';
import { createMcpServer } from './mcp/server.ts';
import { recordEvent } from './mcp/connection-state.ts';

const log = (...a: unknown[]) => console.error('[aline]', ...a);

function printSetupCode(code: string, expiresAt: number) {
  log('──────────────────────────────────────────────');
  log('Einmaliger Einrichtungscode für das erste Gerät:');
  log(`    ${code}`);
  log(`Gültig bis ${new Date(expiresAt).toLocaleString('de-DE')}. Nur einmal verwendbar.`);
  log('──────────────────────────────────────────────');
}

async function main() {
  const [cmd = 'serve', arg] = process.argv.slice(2);
  const cfg = loadConfig();
  const db = openDatabase(cfg.dataDir);
  if (!getMeta(db, 'server_id')) setMeta(db, 'server_id', newId());

  switch (cmd) {
    case 'setup-code': {
      if (hasActiveDevices(db)) {
        log('Es gibt bereits gekoppelte Geräte. Neue Geräte über „Gerät hinzufügen“ koppeln, oder bei Verlust aller Geräte: reset-access.');
        process.exitCode = 1;
        return;
      }
      const c = issueSetupCode(db);
      printSetupCode(c.code, c.expiresAt);
      return;
    }
    case 'reset-access': {
      const c = resetAccess(db);
      log('Alle Geräte wurden widerrufen. Die Daten auf dem Server bleiben erhalten.');
      printSetupCode(c.code, c.expiresAt);
      return;
    }
    case 'backup': {
      if (!arg) throw new Error('Zieldatei angeben: backup <datei>');
      const target = resolve(arg);
      if (existsSync(target)) throw new Error('Zieldatei existiert bereits.');
      // VACUUM INTO writes a consistent, self-contained copy (includes WAL content).
      const src = new DatabaseSync(resolve(cfg.dataDir, 'aline.sqlite'));
      src.prepare('VACUUM INTO ?').run(target);
      src.close();
      log(`Sicherung geschrieben: ${target}`);
      return;
    }
    case 'prune-tombstones': {
      const days = Number(arg ?? 180);
      if (!Number.isFinite(days) || days < 30) throw new Error('Mindestens 30 Tage.');
      log(`${pruneTombstones(db, days)} Löschmarkierungen entfernt.`);
      return;
    }
    case 'mcp-stdio': {
      const { StdioServerTransport } = await import('@modelcontextprotocol/sdk/server/stdio.js');
      // Local process access already implies full access to the data directory; no OAuth here.
      const server = createMcpServer(createToolRegistry(), { clientId: 'stdio', scopes: ['mcp:connect'] });
      server.oninitialized = () => {
        const v = server.getClientVersion();
        recordEvent(db, { kind: 'initialize', ok: true, clientId: 'stdio', clientName: v?.name ?? null, clientVersion: v?.version ?? null, protocolVersion: null, errorCode: null, selfTest: false });
      };
      await server.connect(new StdioServerTransport());
      log('MCP (stdio) bereit.');
      return;
    }
    case 'serve':
      break;
    default:
      throw new Error(`Unbekannter Befehl: ${cmd}`);
  }

  let port = cfg.port;
  const app = createApp(db, cfg, () => port);
  const server = app.listen(cfg.port, cfg.host, () => {
    const a = server.address();
    if (a && typeof a === 'object') port = a.port;
    log(`Server läuft auf http://${cfg.host}:${port} (öffentliche Adresse: ${cfg.publicUrl.origin})`);
    if (!cfg.staticDir || !existsSync(resolve(cfg.staticDir, 'index.html'))) log('Hinweis: Kein App-Build gefunden (npm run build). Es läuft nur die API.');
    if (!hasActiveDevices(db)) {
      const c = issueSetupCode(db);
      printSetupCode(c.code, c.expiresAt);
    }
  });
  server.requestTimeout = 30_000;
  server.headersTimeout = 15_000;
  const stop = () => {
    log('Beende …');
    server.close(() => {
      db.close();
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 5000).unref();
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

main().catch((e) => {
  log('Fehler:', e instanceof Error ? e.message : e);
  process.exit(1);
});
