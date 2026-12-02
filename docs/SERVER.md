# Aline server: operations

The server is **optional**. It serves the PWA, synchronizes devices and provides the MCP connection — all under **one** HTTPS address. Without a server, Aline works purely locally as before.

- Runtime: Node.js ≥ 22.18 (tested with Node 26). TypeScript runs directly (type stripping); no build step for the server.
- Database: SQLite via the `node:sqlite` module included in Node, WAL mode, migrations in `server/src/db/migrations.ts`.
- No cloud dependency, no telemetry.

## Quick start (local, this Mac only)

```bash
npm install
npm run build          # build the PWA (served by the server)
npm run server         # http://localhost:8787
```

On first start, the server prints a **one-time setup code** to the console. Open `http://localhost:8787`, go to **Einstellungen → Synchronisierung & Geräte** (Settings → Synchronization & devices) and enter the code. New code: `npm run server -- setup-code`.

`localhost` is reachable from this Mac only. For the smartphone, see below.

## Environment variables

| Variable | Default | Meaning |
| --- | --- | --- |
| `ALINE_PUBLIC_URL` | `http://localhost:<port>` | Address at which devices and Claude reach the server. For anything other than localhost it **must** be HTTPS (otherwise the server will not start). Determines cookie `Secure`, OAuth issuer and MCP resource. |
| `ALINE_HOST` | `127.0.0.1` | Bind address. Default is loopback only. Use `0.0.0.0` only behind a reverse proxy or in a container. |
| `ALINE_PORT` | `8787` | Port. |
| `ALINE_DATA_DIR` | `./server-data` | Persistent data directory (permissions 0700). |
| `ALINE_STATIC_DIR` | `./dist` | Built PWA. Empty = API only. |
| `ALINE_TRUST_PROXY` | `0` | Number of trusted proxy hops (for client IPs in rate limits). |
| `ALINE_EXTRA_HOSTS` | – | Additional allowed host names (DNS rebinding protection). |
| `ALINE_SERVER_NAME` | `Aline` | Display name when pairing and in the consent step. |
| `ALINE_MCP_ALLOWED_ORIGINS` | – | Additional browser origins for `/mcp` (normally empty). |
| `ALINE_ALLOW_INSECURE_HTTP` | – | `1` allows an HTTP address outside localhost. **For isolated tests only.** |

Template: `server/.env.example`. There are no configured secrets; credentials are created at runtime and stored only as a SHA-256 hash.

## Commands

```bash
npm run server                               # start the server
npm run server -- setup-code                 # setup code for the first device
npm run server -- reset-access               # revoke all devices (data stays), new setup code
npm run server -- backup /pfad/aline.sqlite  # consistent backup, also while running
npm run server -- prune-tombstones 180       # remove deletion markers older than 180 days
npm run server -- mcp-stdio                  # MCP over stdio for local clients
```

## Deployment options

### A. Server on the Mac

- Aline runs on the Mac at the server address; the smartphone synchronizes when it can reach the Mac.
- While the Mac is off or asleep, nothing is synchronized. Both devices remain fully usable locally and reconcile later.
- The smartphone needs an **HTTPS address with a trusted certificate**. A LAN IP such as `http://192.168.1.20:8787` does not work: the phone does not treat it as a secure context (no service worker, no installation), and the server refuses insecure non-localhost addresses.
- Practical routes (deliberately to be set up yourself; Aline does not set anything up automatically):
  - **Private network with HTTPS**, e.g. Tailscale with `tailscale serve` (provides `https://<mac>.<tailnet>.ts.net` with a valid certificate, only for devices in your own tailnet). Then set `ALINE_PUBLIC_URL=https://<mac>.<tailnet>.ts.net`.
  - Your own domain + reverse proxy (Caddy) on the Mac with a certificate.

### B. Permanently running server (NAS, Raspberry Pi, home server, VPS)

Recommended if both devices should be able to synchronize at any time. Run the server behind a reverse proxy with TLS, e.g. with `compose.yaml` and Caddy:

```
aline.example.org {
  reverse_proxy 127.0.0.1:8787
}
```

Also set `ALINE_PUBLIC_URL=https://aline.example.org`, `ALINE_TRUST_PROXY=1`. The proxy must pass the `Host` header through unchanged.

**Firewall:** Open only 443 (or the proxy port) to the outside, never 8787 directly. Being publicly reachable is a deliberate decision: the server is protected by pairing/OAuth, but the data is stored there in plain text (see privacy).

## Container

`Dockerfile` and `compose.yaml` are included: multi-stage build, runs as user `node` (not root), data in the volume `/data`, read-only root file system, no secrets in the image, port bound only to the host's loopback.

> Honest status: The container files were written but **not built or started** in this environment (the Docker daemon was not running). Please run `docker compose up --build` once before production use.

## Backup and restore (server)

SQLite runs in WAL mode. **Do not simply copy the file `aline.sqlite`** — changes not yet written back from `aline.sqlite-wal` may be missing.

- Consistent backup while running: `npm run server -- backup /backup/aline-$(date +%F).sqlite` (uses `VACUUM INTO`).
- Alternatively: stop the server, then copy the whole data directory.
- Restore: stop the server, place the backup as `<ALINE_DATA_DIR>/aline.sqlite` (remove any existing `-wal`/`-shm` files), start the server. Devices then synchronize with the restored state; changes that existed only on the server after the backup are missing.
- Backups contain all synchronized content in plain text. Store them with appropriate protection.

Independently of this, the JSON export in the app (per device) remains available.

## Updating

```bash
git pull && npm install && npm run build
# restart the server (migrations run automatically at startup)
```

Create a server backup first. If the sync protocol changes, older clients report „Inkompatible Version“ (Incompatible version) instead of processing data incorrectly; they update themselves via the service worker the next time they are opened.

## Recovery after losing all devices

Run `npm run server -- reset-access` on the server: all devices are revoked, the data stays, and a new setup code is printed. Use it to set up a device again (case "server has data, device empty" → download the data).

## Security features (overview)

- Devices: server-side sessions, cookie `HttpOnly`, `Secure` (over HTTPS), `SameSite=Strict`, `Path=/api`; CSRF protection via mandatory header and origin check; revocation takes effect immediately.
- Initial setup only with a one-time code from the server console; pairing with a 10-minute one-time secret (~158 bits) plus confirmation by verification number on an existing device.
- Rate limits on setup, pairing, API, OAuth and MCP; body limits (API 5 MB, MCP 1 MB); timeouts.
- Host header check against DNS rebinding; default bind to loopback.
- Error responses contain only codes, no stack traces, tokens or content. Health endpoint without content.
- Stored secrets only as SHA-256 hashes (exception: client secrets of confidential OAuth clients, which the MCP SDK compares in plain text; the usual MCP clients are public clients without a secret).
