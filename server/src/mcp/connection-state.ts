/**
 * Technical MCP connection log. Stores only metadata: time, kind, success, sanitised error code,
 * protocol version and the client name/version *as reported by the client* (unverified).
 * Never content, never tokens.
 */
import type { DB } from '../db/database.ts';

export interface McpEvent {
  at: number;
  kind: 'initialize' | 'auth-failed';
  ok: boolean;
  clientId: string | null;
  clientName: string | null;
  clientVersion: string | null;
  protocolVersion: string | null;
  errorCode: string | null;
  selfTest: boolean;
}

// eslint-disable-next-line no-control-regex -- strip control characters on purpose
const clip = (s: unknown, n = 80) => (typeof s === 'string' ? s.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, n) : null);

export function recordEvent(db: DB, e: Omit<McpEvent, 'at'>) {
  db.prepare(
    'INSERT INTO mcp_events (at, kind, ok, client_id, client_name, client_version, protocol_version, error_code, self_test) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
  ).run(Date.now(), e.kind, e.ok ? 1 : 0, clip(e.clientId, 100), clip(e.clientName), clip(e.clientVersion, 40), clip(e.protocolVersion, 20), clip(e.errorCode, 40), e.selfTest ? 1 : 0);
  // Keep the log small.
  db.prepare('DELETE FROM mcp_events WHERE id NOT IN (SELECT id FROM mcp_events ORDER BY id DESC LIMIT 200)').run();
}

export function recentEvents(db: DB, limit = 20): McpEvent[] {
  const rows = db.prepare('SELECT * FROM mcp_events ORDER BY id DESC LIMIT ?').all(limit) as Record<string, unknown>[];
  return rows.map((r) => ({
    at: Number(r.at),
    kind: r.kind as McpEvent['kind'],
    ok: !!r.ok,
    clientId: (r.client_id as string | null) ?? null,
    clientName: (r.client_name as string | null) ?? null,
    clientVersion: (r.client_version as string | null) ?? null,
    protocolVersion: (r.protocol_version as string | null) ?? null,
    errorCode: (r.error_code as string | null) ?? null,
    selfTest: !!r.self_test,
  }));
}

export function lastSuccessfulInitialize(db: DB, selfTest: boolean): McpEvent | null {
  return recentEvents(db, 200).find((e) => e.kind === 'initialize' && e.ok && e.selfTest === selfTest) ?? null;
}
