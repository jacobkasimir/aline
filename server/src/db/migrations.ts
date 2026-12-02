/**
 * Numbered, append-only migrations. Never edit a released migration; add a new one.
 * Secrets (session tokens, codes, OAuth tokens) are stored only as SHA-256 hashes.
 */
export const MIGRATIONS: { version: number; sql: string }[] = [
  {
    version: 1,
    sql: `
      CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);

      CREATE TABLE setup_codes (
        code_hash TEXT PRIMARY KEY,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        used_at INTEGER
      );

      CREATE TABLE devices (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        last_seen_at INTEGER,
        last_sync_at INTEGER,
        revoked_at INTEGER
      );

      CREATE TABLE sessions (
        token_hash TEXT PRIMARY KEY,
        device_id TEXT NOT NULL REFERENCES devices(id),
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        last_used_at INTEGER NOT NULL
      );
      CREATE INDEX sessions_device ON sessions(device_id);

      CREATE TABLE pairings (
        id TEXT PRIMARY KEY,
        secret_hash TEXT NOT NULL UNIQUE,
        created_by TEXT NOT NULL REFERENCES devices(id),
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        status TEXT NOT NULL,           -- open | claimed | approved | completed | rejected
        claim_hash TEXT,
        device_name TEXT,
        verify_code TEXT,
        device_id TEXT,
        attempts INTEGER NOT NULL DEFAULT 0
      );

      -- Current state of every synced entity (tombstones keep deleted = 1).
      CREATE TABLE entities (
        tbl TEXT NOT NULL,
        id TEXT NOT NULL,
        data TEXT,
        deleted INTEGER NOT NULL DEFAULT 0,
        rev INTEGER NOT NULL,
        updated_by TEXT,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (tbl, id)
      );
      CREATE UNIQUE INDEX entities_rev ON entities(rev);

      -- Processed operations (idempotency). Result is replayed on retry.
      CREATE TABLE ops (
        op_id TEXT PRIMARY KEY,
        device_id TEXT NOT NULL,
        received_at INTEGER NOT NULL,
        result TEXT NOT NULL
      );

      CREATE TABLE conflicts (
        id TEXT PRIMARY KEY,
        tbl TEXT NOT NULL,
        entity_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        fields TEXT NOT NULL,
        snapshot TEXT,
        device_id TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        resolved_at INTEGER,
        resolution TEXT
      );
      CREATE INDEX conflicts_open ON conflicts(resolved_at);

      CREATE TABLE oauth_clients (
        client_id TEXT PRIMARY KEY,
        info TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        approved_at INTEGER,
        revoked_at INTEGER
      );

      -- Pending owner consent for an MCP authorization request.
      CREATE TABLE oauth_requests (
        id TEXT PRIMARY KEY,
        client_id TEXT NOT NULL REFERENCES oauth_clients(client_id),
        params TEXT NOT NULL,
        verify_code TEXT NOT NULL,
        status TEXT NOT NULL,           -- pending | approved | denied | used
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL
      );

      CREATE TABLE oauth_codes (
        code_hash TEXT PRIMARY KEY,
        client_id TEXT NOT NULL,
        params TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        used_at INTEGER
      );

      CREATE TABLE oauth_tokens (
        token_hash TEXT PRIMARY KEY,
        kind TEXT NOT NULL,             -- access | refresh
        client_id TEXT NOT NULL,
        scopes TEXT NOT NULL,
        resource TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        revoked_at INTEGER
      );
      CREATE INDEX oauth_tokens_client ON oauth_tokens(client_id);

      -- Technical MCP connection metadata only (no content, no tokens).
      CREATE TABLE mcp_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        at INTEGER NOT NULL,
        kind TEXT NOT NULL,             -- initialize | auth-failed | request
        ok INTEGER NOT NULL,
        client_id TEXT,
        client_name TEXT,
        client_version TEXT,
        protocol_version TEXT,
        error_code TEXT,
        self_test INTEGER NOT NULL DEFAULT 0
      );
    `,
  },
];
