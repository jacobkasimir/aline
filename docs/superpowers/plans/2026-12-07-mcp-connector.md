# Aline-MCP-Connector – Umsetzungsplan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Ziel:** Eine Supabase Edge Function `mcp`, mit der Claude (claude.ai Custom Connector, OAuth) in Aline Notizen, Aufgaben, Projekte und Habits liest, anlegt, ändert und löscht und Buchungen nur anlegt. Dazu eine Zustimmungsseite und „Verbundene Apps“ in der PWA.

**Architektur:** Die Function hat eine reine, in Node testbare Logikschicht (`supabase/functions/mcp/lib/`). Sie übersetzt Werkzeugaufrufe in `SyncOp`s und schickt sie über `sync_push` als eigenes Gerät „Claude“. Gelesen wird aus `sync_entities` unter RLS. Eine Migration sperrt Finanzdaten für Tokens mit `client_id`-Claim und stellt `mcp_create_transaction` bereit. Die Werkzeuge werden gegen echtes Postgres getestet (PGlite mit den echten Migrationen), über dieselbe `Store`-Schnittstelle, die in Produktion supabase-js nutzt.

**Tech-Stack:** Deno Edge Function, `@modelcontextprotocol/sdk` (Streamable HTTP, zustandslos), `zod`, `@supabase/server` und `@supabase/middleware` (OAuth Protected Resource), `@supabase/supabase-js@2`. Tests mit Vitest und PGlite. App: React 18, react-router 6, supabase-js `auth.oauth.*`.

**Spec:** `docs/superpowers/specs/2026-12-07-mcp-connector-design.md`

## Global Constraints

- Schreiben nur über `sync_push` (Ausnahme: Buchungen über `mcp_create_transaction`), nie direkt in `sync_entities`.
- Alle DB-Zugriffe der Function laufen mit dem Nutzer-Token (RLS), nie mit dem Service-Key.
- Finanztabellen: `transactions`, `recurring`, `planned`, `budgets`. Für Tokens mit `client_id`-Claim weder lesbar noch per `sync_push` schreibbar. Kategorien (`categories`) bleiben lesbar.
- Neue Datensätze haben dieselben Felder und Standardwerte wie `src/db/services/{tasks,notes,habits,finance,links}.ts`, inklusive `createdAt` und `updatedAt` (ms) und `order: now`.
- Habit-Log-ID ist `${habitId}|${kind}|${date}`, Link-ID ist `stableId('link', fromKey, toKey)` mit `fromKey = \`${type}:${id}\``.
- Datumswerte sind `YYYY-MM-DD` in Jacobs Ortszeit. Die Function errät nie „heute“, Claude gibt Daten immer explizit mit.
- Ein Gerät „Claude“ pro (Nutzer, `client_id`), Spalte `devices.oauth_client_id`.
- Werkzeugnamen, -beschreibungen und Fehlermeldungen sind englisch, weil Claude sie liest. UI-Texte in der App sind deutsch.
- Supabase im kostenlosen Tarif, keine neuen kostenpflichtigen Dienste.

## Review Focus

- **Gleichzeitiges Bearbeiten:** Jacob tippt in einer Notiz, während Claude etwas anhängt. Das darf nichts überschreiben. `update_note` liest direkt vor dem Push und sendet `base` und `baseRev`, dann greift die normale Feld-Zusammenführung bzw. ein Konflikt. Test in Task 4.
- **Mehr als 1000 Einträge pro Tabelle:** PostgREST liefert höchstens 1000 Zeilen. `list()` muss seitenweise lesen, sonst fehlen bei der Suche alte Notizen. Test in Task 3.
- **Umlaute und Groß-/Kleinschreibung beim Suchen:** „bewerbung müller“ findet „Bewerbung bei Müller GmbH“. Test in Task 4.
- **Beträge mit Nachkommastellen:** 19.99 EUR wird zu 1999 Cent (nicht 1998.9999). Negative Beträge oder 0 werden abgelehnt. Test in Task 6.
- **Unbekannte oder gelöschte IDs:** Projekt, Ordner oder Habit existiert nicht bzw. ist gelöscht: klare Fehlermeldung, keine verwaisten Verweise. Gelöschtes taucht in Suche und Listen nicht auf. Tests in Tasks 4–6.

---

## Dateistruktur

| Datei | Zweck |
|---|---|
| `supabase/migrations/20261208100000_mcp.sql` | `devices.oauth_client_id`, Finanz-Policies, `mcp_create_transaction` |
| `tests/sql/db.ts` (ändern) | `asUser` mit optionalen Zusatz-Claims |
| `tests/sql/mcp-finance.test.ts` | SQL-Tests der Sperre |
| `supabase/functions/mcp/lib/ops.ts` | `SyncOp`-Bau für Anlegen, Ändern, Löschen |
| `supabase/functions/mcp/lib/records.ts` | Neue Datensätze mit App-Standardwerten |
| `supabase/functions/mcp/lib/store.ts` | `Store`-Schnittstelle plus supabase-js-Implementierung |
| `supabase/functions/mcp/lib/text.ts` | Suchnormalisierung, Snippets |
| `supabase/functions/mcp/lib/tools/{overview,notes,tasks,habits,links,finance}.ts` | Werkzeug-Definitionen |
| `supabase/functions/mcp/lib/tools/index.ts` | Liste aller Werkzeuge |
| `supabase/functions/mcp/lib/server.ts` | Registriert die Werkzeuge an einem `McpServer` |
| `supabase/functions/mcp/index.ts` | `Deno.serve`, OAuth-Middleware, Transport |
| `supabase/functions/deno.json` (ändern) | Import-Map für `zod` und `@modelcontextprotocol/sdk` |
| `supabase/config.jsonc` (ändern) | `"mcp": { "verify_jwt": false }`, OAuth-Server lokal |
| `tests/mcp/pgliteStore.ts` | `Store` gegen PGlite für Tests |
| `tests/mcp/*.test.ts` | Tests der Logik und der Werkzeuge |
| `vite.config.ts` (ändern) | `tests/mcp/**/*.test.ts` in `include` |
| `src/cloud/oauth.ts` | Zustimmung, Freigaben auflisten und widerrufen |
| `src/features/oauth/ConsentPage.tsx` | Route `/oauth/consent` |
| `src/app/App.tsx` (ändern) | Route vor dem Onboarding-Gate |
| `src/features/settings/ConnectedApps.tsx` | Abschnitt „Verbundene Apps“ |
| `src/features/settings/AccountSettings.tsx`, `src/cloud/account.ts` (ändern) | Claude-Geräte in der Geräteliste |
| `DEPLOYMENT.md` (ändern) | Einrichtung Supabase und claude.ai |

---

### Task 1: Datenbank – Claude-Gerät, Finanzsperre, `mcp_create_transaction`

**Files:**
- Create: `supabase/migrations/20261208100000_mcp.sql`
- Modify: `tests/sql/db.ts` (`asUser`)
- Test: `tests/sql/mcp-finance.test.ts`

**Interfaces:**
- Produces:
  - `devices.oauth_client_id text null`, eindeutig pro `(user_id, oauth_client_id)`.
  - SQL `public.mcp_create_transaction(p_device uuid, p_op jsonb) returns jsonb` (OpResult: `opId`, `status`, `rev?`, `reason?`), ausführbar für `authenticated`.
  - `asUser(db, uid, fn, role?, extraClaims?: Record<string, unknown>)`.

- [ ] **Step 1: `asUser` um `extraClaims` erweitern.** Die Claims werden in `request.jwt.claims` gemischt (`{ sub, role, ...extraClaims }`). Bestehende Aufrufe bleiben unverändert.

- [ ] **Step 2: Failing Tests schreiben** in `tests/sql/mcp-finance.test.ts`. Setup wie in `sync-api.test.ts`: Nutzer A, App-Gerät `DEV_A1`, Claude-Gerät `DEV_C` mit `oauth_client_id = 'client-1'`, eingefügt als A mit Claims `{ client_id: 'client-1' }`. A legt per App-Token eine Buchung `tx-1` und eine Aufgabe `t-1` an.
  - `claude cannot read finance rows`: Als Claude liefert `select tbl from sync_entities` `t-1`, aber keine Zeile mit `tbl in ('transactions','recurring','planned','budgets')`.
  - `claude pull hides finance`: `sync_pull(0)` als Claude enthält keine Änderung mit einer dieser Tabellen.
  - `claude cannot push finance`: `sync_push(DEV_C, [create('tx-2', {...}, 'transactions')])` liefert `status: 'rejected'`, und als App-Token ist `tx-2` danach nicht vorhanden.
  - `claude creates a transaction`: `mcp_create_transaction(DEV_C, op)` mit `table: 'transactions'`, `kind: 'put'`, `baseRev: null` liefert `{ status: 'applied', rev > 0 }`. Als App-Token ist die Buchung mit `updated_by = DEV_C` lesbar, und `sync_state.last_rev` ist gestiegen.
  - `mcp_create_transaction rejects existing id`: zweiter Aufruf mit `id: 'tx-1'` und neuer opId ergibt `{ status: 'rejected', reason: 'exists' }`. Gleiche opId ergibt `status: 'duplicate'`.
  - `mcp_create_transaction rejects other tables and app tokens`: `table: 'tasks'` ergibt `rejected`. Aufruf ohne `client_id`-Claim wirft `42501`.
  - `mcp_create_transaction checks device`: fremdes oder gelöschtes Gerät wirft `revoked`.
  - `claude cannot read finance conflicts`: eine `sync_conflicts`-Zeile mit `tbl = 'transactions'` ist als Claude unsichtbar, als App-Token sichtbar.
  - `app token unchanged`: als App-Token sind alle vier Finanztabellen weiterhin les- und schreibbar (bestehende Tests in `tests/sql` bleiben grün).
  - `one claude device per client`: ein zweites Gerät mit gleicher `oauth_client_id` scheitert an der Eindeutigkeit.

- [ ] **Step 3: Tests laufen lassen.** `npx vitest run tests/sql/mcp-finance.test.ts` muss FAIL ergeben (Spalte bzw. Funktion fehlt).

- [ ] **Step 4: Migration schreiben.**
  - Spalte und Unique-Index: `create unique index devices_oauth_client_idx on public.devices (user_id, oauth_client_id) where oauth_client_id is not null`.
  - Hilfsfunktion `public.mcp_is_oauth() returns boolean`: `(auth.jwt() ->> 'client_id') is not null`, stable. Im Test-Stub fehlt `auth.jwt()`: in `tests/sql/db.ts` im `SUPABASE_STUB` ergänzen, als `current_setting('request.jwt.claims', true)::jsonb`.
  - Restriktive Policies (`as restrictive`) auf `sync_entities` für select, insert und update: `not (public.mcp_is_oauth() and tbl in (…4 Tabellen…))`.
  - Dieselbe Policy für select auf `sync_conflicts`.
  - `mcp_create_transaction`: `security definer`, `set search_path = ''`.
    - Erst: `uid := sync_require_user()`, `mcp_is_oauth()` muss wahr sein (sonst `42501`), das Gerät gehört `uid` (sonst `revoked`, `42501`) und `last_sync_at` wird aktualisiert.
    - Dann `sync_lock_state(uid)`.
    - Ist `p_op.opId` schon in `sync_ops`: gespeichertes Ergebnis mit `status: 'duplicate'`.
    - `table` muss `'transactions'` sein, `kind` `'put'`, `baseRev` null, und es darf keine Zeile mit dieser ID geben (sonst `rejected` mit `reason: 'exists'` bzw. `'invalid'`).
    - Sonst `sync_process_op(uid, p_device::text, p_op)` und dessen Ergebnis zurückgeben, auf `opId`, `status`, `rev` und `reason` reduziert.
    - `revoke … from public, anon; grant execute … to authenticated`.

- [ ] **Step 5: Tests laufen lassen.** `npm run test:sql` muss PASS ergeben (neue und alle bestehenden SQL-Tests).

- [ ] **Step 6: Commit.** `git add supabase/migrations/20261208100000_mcp.sql tests/sql/db.ts tests/sql/mcp-finance.test.ts && git commit -m "Lock finance data for OAuth clients and add mcp_create_transaction"`

---

### Task 2: Datensätze und Sync-Operationen (reine Logik)

**Files:**
- Create: `supabase/functions/mcp/lib/ops.ts`, `supabase/functions/mcp/lib/records.ts`
- Modify: `package.json` (devDependencies `zod@^3.25`, `@modelcontextprotocol/sdk@^1.25`), `supabase/functions/deno.json` (`"imports": { "zod": "npm:zod@^3.25", "@modelcontextprotocol/sdk/": "npm:/@modelcontextprotocol/sdk@^1.25/" }`), `vite.config.ts` (`include` um `'tests/mcp/**/*.test.ts'`)
- Test: `tests/mcp/ops.test.ts`, `tests/mcp/records.test.ts`

**Interfaces:**
- Consumes: `SyncOp`, `UNSET`, `PROTOCOL_VERSION`, `FieldMap` aus `shared/sync/protocol.ts`, `tableConfig` aus `shared/sync/schema.ts` (relative Importe mit `.ts`-Endung, so wie in `shared/`).
- Produces (`ops.ts`):
  - `createOp(table: SyncTable, id: string, data: FieldMap, opId: string, now: number): SyncOp` mit `fields = data` ohne lokale Felder, `base` = alle Schlüssel auf `UNSET`, `snapshot = fields`, `baseRev: null`.
  - `updateOp(table, current: Entity, patch: FieldMap, opId, now): SyncOp | null`: nur tatsächlich geänderte Felder, `base` = deren aktuelle Werte (fehlend = `UNSET`), `snapshot` = aktueller Stand plus Patch, `baseRev = current.rev`. `null`, wenn sich nichts ändert.
  - `deleteOp(table, current: Entity, opId, now): SyncOp`.
  - `type Entity = { id: string; rev: number; data: FieldMap }`.
- Produces (`records.ts`): `newTask(input, ids)`, `newProject(name, ids)`, `newNote(input, ids)`, `newNoteFolder(name, parentId, ids)`, `newHabit(input, ids)`, `habitLogId(habitId, kind, date)`, `newLink(from: ItemRef, to: ItemRef, now)`, `newTransaction(input, ids)`, `toMinor(amount: number, currency: string): number`. Dabei gilt `ids = { id: string; now: number }`. Rückgabe sind jeweils die Datensätze ohne lokale Felder. Eingabetypen spiegeln die Werkzeug-Parameter aus Tasks 4–6.

- [ ] **Step 1: Failing Tests schreiben.**
  - `createOp strips local fields`: `notes` mit `rev: 3` erzeugt ein Op ohne `rev` in `fields` und `snapshot`. `base` hat für jeden Schlüssel `UNSET`.
  - `updateOp sends only changed fields with base`: aktuell `{title:'A', tags:['x']}`, Patch `{title:'B', tags:['x']}` ergibt `fields: {title:'B', updatedAt}`, `base: {title:'A', updatedAt: <alt>}`, `baseRev: current.rev`.
  - `updateOp returns null for a no-op patch`.
  - `updateOp unsets fields`: Patch `{dueDate: undefined}` bei vorhandenem `dueDate` ergibt `fields.dueDate = UNSET`.
  - `newTask defaults`: `{title:'  X  '}` ergibt `{title:'X', description:'', status:'open', priority:'medium', projectId:null, tags:[], checklist:[], order:now, createdAt:now, updatedAt:now}`. `dueTime` ohne `dueDate` wird weggelassen.
  - `newNote defaults`: `pinned:false, favorite:false, archived:false, body:'', properties:{}, folderId:null`, Titel auf 500 Zeichen gekürzt.
  - `newHabit binary daily`: `trackingType:'binary', metrics:[], versions:[{effectiveFrom:start, schedule:{kind:'daily'}, targets:{}, completionMode:'all'}], pauses:[], milestones:[], archived:false, icon:'✓'`.
  - `newHabit numeric`: eine Metrik `{id, name:unit, kind:'number', unit, countsForCompletion:true}`, `targets:{[metricId]: target}`.
  - `habitLogId`: `('h1','day','2026-12-07')` ergibt `'h1|day|2026-12-07'`.
  - `newLink id`: `stableId('link','note:n1','task:t1')` ergibt `'link_note:n1_task:t1'`.
  - `toMinor`: `(19.99,'EUR')` ergibt 1999, `(0.1+0.2,'EUR')` ergibt 30, `(1500,'JPY')` ergibt 1500. `0`, `-5` und `NaN` werfen.

- [ ] **Step 2: Tests laufen lassen.** `npx vitest run tests/mcp` muss FAIL ergeben.

- [ ] **Step 3: Implementieren.** `toMinor` nimmt die Nachkommastellen aus `new Intl.NumberFormat('en', {style:'currency', currency}).resolvedOptions().maximumFractionDigits` und rundet mit `Math.round`. `stableId` als kleine Kopie aus `src/domain/ids.ts`, mit Verweis-Kommentar, denn `src/` nutzt Importe ohne Endung, die Deno nicht auflöst.

- [ ] **Step 4: Tests laufen lassen.** `npx vitest run tests/mcp` muss PASS ergeben, `npm run typecheck` PASS.

- [ ] **Step 5: Commit.**

---

### Task 3: Store – Lesen, Schreiben, Claude-Gerät

**Files:**
- Create: `supabase/functions/mcp/lib/store.ts`, `tests/mcp/pgliteStore.ts`
- Test: `tests/mcp/store.test.ts`

**Interfaces:**
- Consumes: `Entity`, `SyncOp`, `OpResult`.
- Produces:
  ```ts
  export interface Store {
    list(table: SyncTable): Promise<Entity[]>;            // nur nicht gelöschte
    get(table: SyncTable, id: string): Promise<Entity | null>;
    push(ops: SyncOp[]): Promise<OpResult[]>;              // legt Claude-Gerät bei Bedarf an
    createTransaction(op: SyncOp): Promise<OpResult>;
    newId(): string;
    now(): number;
  }
  export function supabaseStore(client: SupabaseClient, clientId: string): Store;
  export class ToolError extends Error {}
  ```
  - `pgliteStore(db: Db, uid: string, clientId: string): Store` in `tests/mcp/pgliteStore.ts`. Alle Queries laufen über `asUser(db, uid, …, 'authenticated', { client_id: clientId })`.

- [ ] **Step 1: Failing Tests schreiben** (gegen `pgliteStore`).
  - `ensures one Claude device`: zwei `push`-Aufrufe ergeben genau eine `devices`-Zeile mit `name: 'Claude'` und `oauth_client_id: clientId`.
  - `push applies ops`: `push([createOp('tasks', …)])` ergibt `applied`, und `get('tasks', id)` liefert die Daten.
  - `list skips tombstones`.
  - `list pages beyond 1000 rows`: 1205 Aufgaben anlegen, `list('tasks')` liefert 1205. In `pgliteStore` gilt dasselbe Seitenlimit von 1000 wie in PostgREST, damit der Test die Seitenlogik in `supabaseStore` spiegelt.
  - `finance list is empty for Claude`: `list('transactions')` liefert `[]`, auch wenn per App-Token eine Buchung existiert.
  - `push rejected op becomes ToolError`: ein `rejected`-Ergebnis wirft `ToolError` mit `reason`.
  - `revoked device`: Geräte-Zeile per App-Token löschen, dann `push` legt ein neues Gerät an. Das ist laut Spec gewollt, das Token gilt dann bis zum Widerruf der Freigabe.

- [ ] **Step 2: Tests laufen lassen.** `npx vitest run tests/mcp/store.test.ts` muss FAIL ergeben.

- [ ] **Step 3: `supabaseStore` und `pgliteStore` implementieren.**
  - Seitenweise mit `.range(from, from+999)` lesen, sortiert nach `id`, bis weniger als 1000 Zeilen kommen.
  - Das Gerät wird pro Store-Instanz einmal ermittelt: `select id from devices where oauth_client_id = $1`, sonst `insert`. Bei Unique-Verletzung erneut lesen.
  - `opId` = `mcp-${newId()}`.
  - `rejected` wird zu `ToolError(\`sync rejected: ${reason}\`)`, `conflict` gilt als Erfolg (die App zeigt den Konflikt an).

- [ ] **Step 4: Tests laufen lassen.** PASS.

- [ ] **Step 5: Commit.**

---

### Task 4: Werkzeuge – Überblick, Notizen, Ordner

**Files:**
- Create: `supabase/functions/mcp/lib/tools/types.ts`, `…/tools/overview.ts`, `…/tools/notes.ts`, `supabase/functions/mcp/lib/text.ts`
- Test: `tests/mcp/tools-notes.test.ts`, `tests/mcp/helpers.ts` (DB plus Store plus `call(name, args)`)

**Interfaces:**
- Produces (`types.ts`):
  ```ts
  export interface ToolDef<S extends z.ZodRawShape = z.ZodRawShape> {
    name: string; title: string; description: string; input: S;
    annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean; idempotentHint?: boolean };
    run(args: z.infer<z.ZodObject<S>>, store: Store): Promise<unknown>;
  }
  ```
- `text.ts`: `norm(s: string): string` (NFC, `toLocaleLowerCase('de')`), `matches(haystack: string[], query: string): boolean` (alle Wörter der Anfrage kommen irgendwo vor), `snippet(body: string, query: string, len = 160): string`.
- Werkzeuge: `get_overview`, `search_notes`, `get_note`, `create_note`, `update_note`, `delete_note`, `create_note_folder`.
  - `get_overview` liefert:
    - `noteFolders` (`{id, name, parentId, defaultTemplateId?}`, ohne archivierte)
    - `noteTemplates` (`{id, name, propertyNames}`)
    - `projects` (`{id, name}`, ohne archivierte)
    - `habitGroups` (`{id, name}`)
    - `habits` (`{id, name, trackingType, archived}`)
    - `financeCategories` (`{id, name, kind}`, ohne archivierte)
    - `topTags` (höchstens 30, nach Häufigkeit über Notizen und Aufgaben)
    - `currency` aus `settings` (`id: 'app'`), Standard `'EUR'`
    - `reminders`, nur lesend (`{id, title, …}`, soweit vorhanden)
  - `search_notes({query?, folderId?, tag?, includeArchived=false, limit=20 (max 50)})` liefert `[{id,title,folderId,tags,updatedAt,snippet}]`, sortiert nach `updatedAt` absteigend.
  - `get_note({id})` liefert den vollständigen Datensatz plus `links` (verknüpfte Elemente mit Titel).
  - `create_note({title, body?, folderId?, templateId?, tags?, properties?, color?})`: Gibt es `templateId` (oder einen Ordner mit `defaultTemplateId`) und keinen `body`, werden Body und Properties wie in `fromTemplate` aus `src/db/services/notes.ts` übernommen. Liefert `{id}`.
  - `update_note({id, title?, body?, append?, tags?, properties?, folderId?, pinned?, archived?, color?})`: `body` und `append` zusammen ergibt `ToolError`. `append` hängt mit `\n\n` an den *gerade gelesenen* Body an. `properties` wird pro Schlüssel gemischt (`null` entfernt den Schlüssel).
  - `delete_note({id})`: Tombstone für die Notiz und für alle `links` mit `fromKey` oder `toKey = note:<id>`, in einem `push`.
  - `create_note_folder({name, parentId?})`.
  - Unbekannte `folderId`, `templateId` oder `id` ergeben `ToolError('note folder not found: …')` o. ä.
  - Wikilinks (`[[…]]`) im Body pflegt die Function nicht selbst. Zuerst `src/sync/apply.ts` prüfen. Baut die App beim Eintreffen synchronisierter Notizen die Wikilinks neu auf, reicht das. Wenn nicht, ist das für v1 hinnehmbar (die Links entstehen beim nächsten Bearbeiten in der App) und kommt als Hinweis in `PROGRESS.md`.
  - Jede Beschreibung nennt den Zweck und den Hinweis „Search first (search_notes) and update an existing note instead of creating a duplicate.“

- [ ] **Step 1: Failing Tests schreiben.**
  - `overview hides finance amounts`: `financeCategories` enthält nur `id`, `name` und `kind`, in der Ausgabe kommt kein `amountMinor` vor.
  - `search is case and umlaut insensitive`: Notiz „Bewerbung bei Müller GmbH“, Anfrage `'bewerbung müller'`, Treffer.
  - `search excludes deleted and archived by default`.
  - `create_note in folder with default template`: Ordner mit Vorlage (Body `'## Firma\n'`, Property `status`) ergibt eine Notiz mit diesem Body, Properties und `templateId`.
  - `create_note unknown folder fails`.
  - `update_note append keeps concurrent app edit`: Store A (Claude) liest die Notiz. Danach ändert die App (anderes Gerät per `sync_push`) den Titel. Dann `update_note({id, append:'Neu'})`. Ergebnis: Titel der App bleibt, Body endet auf `\n\nNeu`, kein Konflikt.
  - `update_note body+append fails`.
  - `update_note properties merge`: `{status:'beworben'}` auf `{status:'offen', firma:'X'}` ergibt `{status:'beworben', firma:'X'}`.
  - `delete_note removes its links`.

- [ ] **Step 2: Tests laufen lassen.** FAIL.
- [ ] **Step 3: Implementieren.**
- [ ] **Step 4: Tests laufen lassen.** PASS.
- [ ] **Step 5: Commit.**

---

### Task 5: Werkzeuge – Aufgaben, Projekte, Verknüpfungen

**Files:**
- Create: `supabase/functions/mcp/lib/tools/tasks.ts`, `…/tools/links.ts`
- Test: `tests/mcp/tools-tasks.test.ts`

**Interfaces:**
- Consumes: `ToolDef`, `Store`, `newTask`, `newProject`, `newLink`, `updateOp`, `deleteOp`.
- Werkzeuge:
  - `list_tasks({status='open'|'done'|'all' (Standard 'open'), projectId?, dueFrom?, dueTo?, query?, limit=50 (max 200)})`: Inbox über `projectId: 'inbox'`. Sortiert nach `dueDate` (ohne Datum zuletzt), dann `order`.
  - `get_task({id})` mit `links`.
  - `create_task({title, description?, priority?, dueDate?, dueTime?, projectId?, tags?, checklist?: string[]})`: Checklisteneinträge werden zu `{id, text, done:false}` (Feldnamen wie `ChecklistItem` in `src/db/types.ts`).
  - `update_task({id, title?, description?, priority?, dueDate? (null entfernt), dueTime? (null entfernt), projectId?, tags?, status?})`: `status:'done'` setzt `completedAt: now`, `'open'` entfernt `completedAt`. Ist `seriesId` gesetzt, wird zusätzlich `detached: true` gesetzt, wie in der App bei Einzeländerungen (in `updateTask` prüfen).
  - `delete_task({id})` mit Links, wie bei `delete_note`.
  - `create_project({name})`, `update_project({id, name?, archived?})`.
  - `link_items({from:{type,id}, to:{type,id}})` mit `type ∈ note|task|habit`. Beide müssen existieren. Ein bereits vorhandener Link (gleiche ID) ist kein Fehler. Liefert `{id}`.
  - `unlink_items({id})`.

- [ ] **Step 1: Failing Tests schreiben.**
  - `create_task defaults and inbox`: kein Projekt ergibt `projectId: null`, `list_tasks({projectId:'inbox'})` findet die Aufgabe.
  - `create_task unknown project fails`.
  - `complete and reopen`: `completedAt` wird gesetzt bzw. entfernt (`UNSET`).
  - `update_task clears dueDate with null`.
  - `list_tasks due range and order`: drei Aufgaben (07.12., ohne Datum, 05.12.), `dueTo:'2026-12-07'` ergibt `[05.12., 07.12.]`.
  - `link_items is idempotent and checks existence`.
  - `application scenario`: Note anlegen, Task anlegen, verknüpfen. `get_note` zeigt den Link mit dem Titel der Aufgabe.

- [ ] **Step 2–5:** FAIL, implementieren, PASS, Commit.

---

### Task 6: Werkzeuge – Habits und Buchungen

**Files:**
- Create: `supabase/functions/mcp/lib/tools/habits.ts`, `…/tools/finance.ts`, `…/tools/index.ts`
- Test: `tests/mcp/tools-habits.test.ts`, `tests/mcp/tools-finance.test.ts`

**Interfaces:**
- Produces: `tools: ToolDef[]` aus `tools/index.ts` (alle Werkzeuge der Tasks 4–6).
- Werkzeuge:
  - `list_habits({date, includeArchived=false})` liefert `[{id, name, trackingType, groupId, completed, values, note}]` aus dem Tageslog `habitLogId(id,'day',date)`.
  - `log_habit({habitId, date, completed?, values?: Record<metricName|metricId, number|string>, note?})`:
    - Metriknamen werden auf IDs abgebildet, eine unbekannte Metrik ergibt `ToolError`.
    - Gibt es noch kein Log, wird eines angelegt (`{id, habitId, kind:'day', date, values:{}, updatedAt}`). Sonst `updateOp`, wobei `values` als Map gemischt wird. Policy `map`: nur geänderte Schlüssel senden.
  - `create_habit({name, description?, groupId?, icon?, kind: 'check'|'number', unit?, target?, schedule: {type:'daily'} | {type:'weekdays', days:number[]} | {type:'timesPerWeek', times:number}, startDate})`: `kind:'number'` verlangt `unit`, `days` nutzt dieselbe Wochentag-Kodierung wie `HabitSchedule` in `src/domain/habits.ts` (in der Beschreibung nennen).
  - `update_habit({id, name?, description?, groupId?, archived?})`, `delete_habit({id})`. `delete_habit` löscht auch alle Logs des Habits und seine Links.
  - `create_transaction({type:'income'|'expense', amount, currency?, title, categoryId?, date, paymentMethod?, notes?})` über `store.createTransaction`.
    - Kategorie muss existieren und zum `type` passen.
    - Standardwährung aus `settings`.
    - Die Beschreibung sagt ausdrücklich, dass Claude Buchungen nicht lesen, ändern oder löschen kann.

- [ ] **Step 1: Failing Tests schreiben.**
  - `log_habit binary creates day log with logId`.
  - `log_habit numeric merges values`: zuerst `{Seiten: 10}`, dann `{Minuten: 5}` (zweite Metrik) ergibt beide Werte im Log.
  - `log_habit unknown metric fails`.
  - `create_habit weekdays version`: Version mit `schedule:{kind:'weekdays', days}` und `effectiveFrom: startDate`.
  - `delete_habit removes logs`.
  - `create_transaction converts amount`: `amount: 19.99` ergibt `amountMinor: 1999`. Per App-Token ist die Buchung sichtbar, per Claude-Store `list('transactions')` leer.
  - `create_transaction rejects 0, negative and wrong-kind category`.
  - `no finance read tool exists`: in `tools` gibt es kein Werkzeug, dessen Name `transaction|budget|recurring` enthält, außer `create_transaction`.

- [ ] **Step 2–5:** FAIL, implementieren, PASS, Commit.

---

### Task 7: Edge Function – MCP-Server und OAuth

**Files:**
- Create: `supabase/functions/mcp/lib/server.ts`, `supabase/functions/mcp/index.ts`
- Modify: `supabase/config.jsonc` (`functions.mcp.verify_jwt = false`, `auth.oauth_server.enabled = true`, `allow_dynamic_registration = true`, `authorization_url_path = "/oauth/consent"`, Feldnamen nach Supabase-CLI-Schema prüfen)
- Test: `tests/mcp/server.test.ts`

**Interfaces:**
- Consumes: `tools`, `supabaseStore`, `ToolError`.
- Produces: `buildServer(store: Store): McpServer` (`server.ts`). `index.ts` ist nur der Einstiegspunkt.

- [ ] **Step 1: Failing Test schreiben.** `server.test.ts` verbindet `buildServer(pgliteStore(…))` über `InMemoryTransport.createLinkedPair()` mit einem SDK-`Client`.
  - `lists all tools`: `listTools()` enthält jeden Namen aus `tools`, jeweils mit `annotations`.
  - `tool result is JSON text plus structuredContent`.
  - `ToolError becomes isError result`, ein unerwarteter Fehler wird zu `isError` mit „internal error“, ohne Stacktrace.
  - `invalid args are rejected by schema`.

- [ ] **Step 2–4:** FAIL, `buildServer` implementieren (jedes `ToolDef` über `server.registerTool`), PASS.

- [ ] **Step 5: `index.ts` schreiben.**
  - `Deno.serve(pipeline([withOAuthProtectedResource(), withSupabase({ auth: 'user' })], handler))`.
  - Im Handler: `client_id` aus dem bereits geprüften Bearer-Token lesen. Fehlt der Claim, gibt es 403 `{error:'oauth-client-required'}`, damit normale App-Tokens die Function nicht nutzen.
  - Dann `buildServer(supabaseStore(supabase, clientId))` mit `WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined })` pro Anfrage.
  - CORS wie in `_shared/http.ts`.
  - Keine Inhalte loggen.

- [ ] **Step 6: Prüfen.**
  - `deno check supabase/functions/mcp/index.ts` muss fehlerfrei durchlaufen.
  - Dann `supabase start` und `supabase functions serve mcp`.
  - Dann `curl -i -X POST http://127.0.0.1:54321/functions/v1/mcp`: erwartet wird `401` mit `WWW-Authenticate: Bearer resource_metadata="…"`.
  - `curl http://127.0.0.1:54321/functions/v1/mcp/.well-known/oauth-protected-resource` (bzw. der von `withOAuthProtectedResource` veröffentlichte Pfad) liefert JSON mit `authorization_servers`.
  - Lässt sich der Import aus `shared/` nicht bündeln: `shared/sync/{protocol,schema}.ts` per Skript nach `supabase/functions/_shared/sync/` spiegeln. Ein Test in `tests/sql/schema.test.ts`-Art prüft dann die Gleichheit.

- [ ] **Step 7: Commit.**

---

### Task 8: App – Zustimmungsseite `/oauth/consent`

**Files:**
- Create: `src/cloud/oauth.ts`, `src/features/oauth/ConsentPage.tsx`
- Modify: `src/app/App.tsx` (im `Gate` *vor* der Onboarding-Prüfung: `if (location.pathname === '/oauth/consent') return <ConsentPage />`)
- Test: `src/features/oauth/ConsentPage.test.tsx`

**Interfaces:**
- Produces (`oauth.ts`):
  - `getConsent(authorizationId: string): Promise<{ kind: 'consent'; clientName: string; clientUri: string; clientId: string } | { kind: 'redirect'; url: string }>`
  - `approveConsent(id: string): Promise<string>`, `denyConsent(id: string): Promise<string>` (liefern `redirect_url` und nutzen `skipBrowserRedirect: true`)
  - `listConnectedApps(): Promise<{ clientId: string; name: string; grantedAt: string }[]>`
  - `disconnectApp(clientId: string): Promise<void>`: zuerst `revokeGrant({ clientId })`, dann `devices` mit `oauth_client_id = clientId` löschen.

- [ ] **Step 1: Failing Tests schreiben** (Testing Library, `oauth.ts` gemockt, `useAuth` gemockt).
  - `asks to sign in when signed out`: Es wird das Anmeldeformular aus `AccountSettings` angezeigt, kein „Erlauben“.
  - `shows client and permissions`: Der Text enthält den Client-Namen und wörtlich „Notizen, Aufgaben, Projekte und Habits lesen, anlegen, ändern und löschen. Buchungen nur anlegen, nicht lesen.“
  - `approve redirects`: Klick auf „Erlauben“ ruft `approveConsent(id)` auf und dann `location.assign(url)`.
  - `deny redirects`.
  - `already consented redirects immediately`.
  - `missing authorization_id shows error`: „Ungültiger Link“.

- [ ] **Step 2–4:** FAIL, implementieren (bestehende Bausteine `Callout`, `btn`-Klassen, `page page-narrow`), PASS.
- [ ] **Step 5: Commit.**

---

### Task 9: App – „Verbundene Apps“ und Claude in der Geräteliste

**Files:**
- Create: `src/features/settings/ConnectedApps.tsx`
- Modify: `src/cloud/account.ts` (`DeviceRow.oauthClientId: string | null`, in `listDevices` mitlesen), `src/features/settings/AccountSettings.tsx` (Abschnitt einbinden, Löschknopf bei Claude-Geräten ersetzen)
- Test: `src/features/settings/ConnectedApps.test.tsx`

**Interfaces:**
- Consumes: `listConnectedApps`, `disconnectApp` aus Task 8.

- [ ] **Step 1: Failing Tests schreiben.**
  - `lists grants`: Name und „verbunden seit {Datum}“ werden angezeigt.
  - `disconnect asks and revokes`: „Zugriff entziehen“ öffnet den Bestätigungsdialog (`useConfirm`). Nach dem Bestätigen wird `disconnectApp(clientId)` aufgerufen, und der Eintrag verschwindet.
  - `empty state`: „Keine verbundenen Apps.“
  - `claude device has no delete button`: Die Geräteliste zeigt beim Gerät mit `oauthClientId` statt des Löschknopfs den Hinweis „Verwaltet unter Verbundene Apps“.

- [ ] **Step 2–4:** FAIL, implementieren, PASS. Der Abschnitt ist nur sichtbar, wenn man angemeldet ist.
- [ ] **Step 5: Commit.**

---

### Task 10: Einrichtung, Doku und Ende-zu-Ende-Prüfung

**Files:**
- Modify: `DEPLOYMENT.md` (Abschnitt „Claude-Connector (MCP)“), `PROGRESS.md` (Meilenstein-Zeile)

- [ ] **Step 1: Doku schreiben.**
  - Im Supabase-Dashboard unter Authentication → OAuth Server: aktivieren, dynamische Registrierung einschalten, Authorization-Pfad `https://<app-domain>/oauth/consent`.
  - Migration anwenden. Vorher `migration repair` laut Projektnotiz, falls nötig.
  - Deploy mit `supabase functions deploy mcp`.
  - In claude.ai unter Einstellungen → Connectors → Custom Connector die URL `https://<project-ref>.supabase.co/functions/v1/mcp` eintragen.
  - Zugriff entziehen unter Aline → Einstellungen → Verbundene Apps.

- [ ] **Step 2: Alles prüfen.** `npm run typecheck && npm run lint && npm test` muss PASS ergeben.

- [ ] **Step 3: Manuelle Ende-zu-Ende-Prüfung mit Jacob.** Erst nach seiner Freigabe für das Deployment.
  - In claude.ai „Ich will mich bei Firma X bewerben, Frist Freitag“: Aufgabe und Notiz sind verknüpft und erscheinen am Handy.
  - „Wie viel habe ich diesen Monat ausgegeben?“: Claude kann es nicht beantworten.
  - „Trag 12,50 € Mittagessen ein“: Die Buchung erscheint in Aline.
  - Zugriff entziehen: Danach schlägt der nächste Aufruf in Claude fehl.

- [ ] **Step 4: Commit.**
