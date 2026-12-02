import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Download, Laptop, Pencil, QrCode, RefreshCw, Trash2, Unplug } from 'lucide-react';
import { db } from '../../db/db';
import { backupFileName, createBackup, markBackupDone } from '../../db/services/backup';
import { useSettings } from '../../app/context';
import { updateSettings } from '../../db/services/settings';
import { Callout } from '../../ui/Basics';
import { Dialog, useConfirm } from '../../ui/Dialog';
import { PromptDialog } from '../../ui/PromptDialog';
import { useToast } from '../../ui/Toast';
import { downloadFile } from './storage';
import { api, ApiError, isNetworkError } from '../../sync/api';
import { getConfig, patchConfig, suggestDeviceName } from '../../sync/state';
import { runSync } from '../../sync/engine';
import { assessInitial, disconnectLocally, replaceLocalWithServer, startUpload, type InitialCase, type LocalSummary } from '../../sync/initial';
import { effectiveStatus, StatusIcon, STATUS_LABEL, useSyncInfo, type SyncInfo } from '../../sync/useSync';
import type { HealthResponse, SyncStatusResponse } from '../../../shared/sync/protocol.ts';
import { ConflictList } from './SyncConflicts';

function Section({ title, children, id, actions }: { title: string; children: ReactNode; id: string; actions?: ReactNode }) {
  return (
    <section className="card stack" aria-labelledby={id}>
      <div className="card-head" style={{ marginBottom: 0 }}><h2 id={id} style={{ fontSize: 16 }}>{title}</h2>{actions}</div>
      {children}
    </section>
  );
}

const fmtTime = (locale: string, t: number | null | undefined) => (t ? new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(t) : '–');

function errorText(e: unknown): string {
  if (isNetworkError(e)) return 'Der Server ist nicht erreichbar. Prüfe die Verbindung.';
  if (e instanceof ApiError) {
    switch (e.code) {
      case 'invalid-code': return 'Der Code ist ungültig oder wurde bereits verwendet.';
      case 'expired': return 'Der Code ist abgelaufen. Erzeuge auf dem anderen Gerät einen neuen.';
      case 'rate-limited': return 'Zu viele Versuche. Bitte warte einige Minuten.';
      case 'setup-done': return 'Dieser Server ist bereits eingerichtet. Koppele das Gerät über ein bestehendes Gerät.';
      case 'no-server': return 'Unter dieser Adresse läuft kein Aline-Sync-Server.';
      case 'revoked': return 'Dieses Gerät wurde widerrufen.';
      default: return `Der Server hat die Anfrage abgelehnt (${e.status}).`;
    }
  }
  return 'Unerwarteter Fehler.';
}

/** Reads `#pair=<secret>` once and removes it from the address bar and history immediately. */
function takePairingSecretFromUrl(): string | null {
  const m = location.hash.match(/(?:^#|&)pair=([^&]+)/);
  if (!m) return null;
  history.replaceState(history.state, '', location.pathname + location.search);
  return decodeURIComponent(m[1]!);
}

type Health = { state: 'checking' } | { state: 'none' } | { state: 'error'; message: string } | { state: 'ok'; health: HealthResponse };

function useHealth(): [Health, () => void] {
  const [h, setH] = useState<Health>({ state: 'checking' });
  const check = useCallback(() => {
    setH({ state: 'checking' });
    api<HealthResponse>('/health', { timeoutMs: 8000 })
      .then((health) => setH(health.service === 'aline-sync' ? { state: 'ok', health } : { state: 'none' }))
      .catch((e) => setH(e instanceof ApiError && (e.code === 'no-server' || e.status === 404) ? { state: 'none' } : { state: 'error', message: errorText(e) }));
  }, []);
  useEffect(check, [check]);
  return [h, check];
}

export default function SyncSettings() {
  const info = useSyncInfo();
  const [pairSecret] = useState(takePairingSecretFromUrl);
  if (!info) return null;
  const c = info.config;
  return (
    <div className="stack-lg">
      {!c.enabled ? <Connect initialSecret={pairSecret} /> : !c.initialDone ? <InitialTransfer /> : <Connected info={info} />}
      <Section title="So funktioniert die Synchronisierung" id="sy-about">
        <ul className="small stack-sm" style={{ margin: 0, paddingLeft: 18 }}>
          <li>Jedes Gerät speichert alles lokal und bleibt offline voll nutzbar. Änderungen werden übertragen, sobald der Server erreichbar ist.</li>
          <li>Der Sync-Server ist ein eigener Dienst (z. B. auf deinem Mac, einem NAS oder einem eigenen Server). Es gibt keine Cloud von Aline.</li>
          <li>Die Übertragung ist per TLS geschützt. Der Server speichert deine Daten <strong>unverschlüsselt im Klartext</strong> — es ist keine Ende-zu-Ende-Verschlüsselung. Schütze den Server und seine Sicherungen entsprechend.</li>
          <li>Gleichzeitige Änderungen am selben Feld werden nicht still überschrieben, sondern als Konflikt zur Entscheidung angezeigt.</li>
        </ul>
      </Section>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Not connected: set up the server (first device) or pair this device
// ---------------------------------------------------------------------------

function Connect({ initialSecret }: { initialSecret: string | null }) {
  const [health, recheck] = useHealth();
  const [name, setName] = useState(suggestDeviceName());
  const [secret, setSecret] = useState(initialSecret ?? '');
  const [setupCode, setSetupCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [claim, setClaim] = useState<{ token: string; verifyCode: string; serverName: string; serverId: string | null; expiresAt: number } | null>(null);
  const [claimState, setClaimState] = useState<'waiting' | 'rejected' | 'expired' | null>(null);

  const enable = async (h: HealthResponse | null, deviceId: string) => {
    // The first-run flow is skipped on a connected device: its content comes from the server.
    await updateSettings({ onboardingDone: true });
    await patchConfig({ enabled: true, initialDone: false, deviceId, deviceName: name.trim() || suggestDeviceName(), serverId: h?.serverId ?? null, serverName: h?.serverName ?? null, origin: location.origin, cursor: 0, status: 'connecting', lastError: null, pairedAt: Date.now() });
  };

  useEffect(() => {
    if (!claim) return;
    let stop = false;
    const tick = async () => {
      try {
        const r = await api<{ state: string; deviceId?: string }>('/pair/finish', { method: 'POST', body: { claimToken: claim.token } });
        if (stop) return;
        if (r.state === 'completed' && r.deviceId) {
          await enable(health.state === 'ok' ? health.health : null, r.deviceId);
          return;
        }
        if (r.state === 'rejected' || r.state === 'expired') {
          setClaimState(r.state);
          return;
        }
      } catch (e) {
        if (e instanceof ApiError && e.status === 400) {
          setClaimState('expired');
          return;
        }
      }
      if (!stop) window.setTimeout(tick, 2000);
    };
    const id = window.setTimeout(tick, 1500);
    return () => {
      stop = true;
      window.clearTimeout(id);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [claim]);

  const doSetup = async () => {
    setBusy(true);
    setErr(null);
    try {
      const r = await api<{ deviceId: string }>('/setup', { method: 'POST', body: { code: setupCode, deviceName: name } });
      await enable(health.state === 'ok' ? health.health : null, r.deviceId);
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const doClaim = async () => {
    setBusy(true);
    setErr(null);
    try {
      const r = await api<{ claimToken: string; verifyCode: string; serverName: string; serverId: string | null; expiresAt: number }>('/pair/claim', { method: 'POST', body: { secret, deviceName: name } });
      setClaim({ token: r.claimToken, verifyCode: r.verifyCode, serverName: r.serverName, serverId: r.serverId, expiresAt: r.expiresAt });
      setClaimState('waiting');
      setSecret('');
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const status = (
    <div className="row" style={{ gap: 10 }}>
      <span className="status-pill muted"><StatusIcon status="local-only" /> {STATUS_LABEL['local-only']}</span>
    </div>
  );

  const originNote = (
    <Callout kind="info">
      Lokale Daten gehören zu genau dieser Adresse (<span className="mono">{location.origin}</span>). Hast du Aline bisher unter einer anderen Adresse genutzt (z. B. <span className="mono">localhost</span>), sind die Daten hier nicht automatisch vorhanden: Exportiere dort eine Sicherung und importiere sie hier unter <Link to="/settings/backup">Sicherung & Daten</Link>, <strong>bevor</strong> du die Synchronisierung einrichtest. Eine leere App bedeutet also nicht, dass Daten verloren sind.
    </Callout>
  );

  if (claim) {
    return (
      <Section title="Gerät koppeln" id="sy-claim">
        <dl className="kv"><dt>Server</dt><dd>{claim.serverName} <span className="mono xs muted">({location.host})</span></dd><dt>Dieses Gerät</dt><dd>{name}</dd></dl>
        {claimState === 'waiting' && (
          <>
            <p className="small">Vergleiche diese Prüfnummer mit der Anzeige auf dem anderen Gerät und bestätige dort die Kopplung:</p>
            <div className="check-number" aria-label="Prüfnummer">{claim.verifyCode.replace(/(\d{3})(\d{3})/, '$1 $2')}</div>
            <p className="small muted" role="status"><RefreshCw size={14} className="spin-slow" style={{ verticalAlign: '-2px' }} /> Warte auf Bestätigung …</p>
          </>
        )}
        {claimState === 'rejected' && <Callout kind="error">Die Kopplung wurde auf dem anderen Gerät abgelehnt.</Callout>}
        {claimState === 'expired' && <Callout kind="error">Die Kopplung ist abgelaufen. Starte auf dem anderen Gerät „Gerät hinzufügen“ erneut.</Callout>}
        {claimState !== 'waiting' && <button className="btn" style={{ alignSelf: 'flex-start' }} onClick={() => { setClaim(null); setClaimState(null); }}>Zurück</button>}
      </Section>
    );
  }

  return (
    <>
      <Section title="Synchronisierung & Geräte" id="sy-state">
        {status}
        {health.state === 'checking' && <p className="small muted">Prüfe, ob unter dieser Adresse ein Sync-Server läuft …</p>}
        {health.state === 'none' && (
          <>
            <p className="small">Unter dieser Adresse läuft <strong>kein Aline-Sync-Server</strong>. Aline funktioniert hier vollständig lokal.</p>
            <p className="small muted">Für die Synchronisierung zwischen Mac und Smartphone brauchst du einen eigenen Sync-Server, der die App und die Synchronisierung unter einer gemeinsamen HTTPS-Adresse ausliefert. Öffne Aline dann unter dieser Adresse. Die Anleitung steht in <span className="mono">docs/SYNC.md</span> im Projekt.</p>
          </>
        )}
        {health.state === 'error' && <><Callout kind="error">{health.message}</Callout><button className="btn" style={{ alignSelf: 'flex-start' }} onClick={recheck}>Erneut prüfen</button></>}
        {health.state === 'ok' && <dl className="kv"><dt>Server</dt><dd>{health.health.serverName} <span className="mono xs muted">({location.host})</span></dd></dl>}
      </Section>

      {health.state === 'ok' && (
        <Section title={health.health.setupRequired ? 'Server einrichten (erstes Gerät)' : 'Dieses Gerät koppeln'} id="sy-connect">
          {originNote}
          <div className="field"><label htmlFor="sy-name">Gerätename</label><input id="sy-name" className="input" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} /><span className="hint">Wird in der Geräteliste angezeigt, z. B. „MacBook“ oder „iPhone“.</span></div>
          {health.health.setupRequired ? (
            <>
              <p className="small">Der Server wurde noch nicht eingerichtet. Beim ersten Start hat er einen <strong>einmaligen Einrichtungscode</strong> in seiner Konsole ausgegeben (neu erzeugen: <span className="mono">npm run server -- setup-code</span>).</p>
              <div className="field"><label htmlFor="sy-setup">Einrichtungscode</label><input id="sy-setup" className="input mono" autoComplete="off" spellCheck={false} value={setupCode} onChange={(e) => setSetupCode(e.target.value)} placeholder="XXXX-XXXX-XXXX-XXXX-XXXX-XXXX" /></div>
              {err && <Callout kind="error">{err}</Callout>}
              <button className="btn btn-primary" style={{ alignSelf: 'flex-start' }} disabled={busy || setupCode.replace(/[^A-Za-z0-9]/g, '').length < 20} onClick={doSetup}>Einrichten</button>
            </>
          ) : (
            <>
              <p className="small">Öffne auf einem bereits verbundenen Gerät <strong>Einstellungen → Synchronisierung & Geräte → Gerät hinzufügen</strong> und scanne den QR-Code oder gib den Kopplungscode hier ein.</p>
              <div className="field"><label htmlFor="sy-secret">Kopplungscode</label><input id="sy-secret" className="input mono" autoComplete="off" spellCheck={false} value={secret} onChange={(e) => setSecret(e.target.value)} placeholder="XXXX-XXXX-…" />{initialSecret && <span className="hint">Aus dem QR-Code übernommen.</span>}</div>
              {err && <Callout kind="error">{err}</Callout>}
              <button className="btn btn-primary" style={{ alignSelf: 'flex-start' }} disabled={busy || secret.replace(/[^A-Za-z0-9]/g, '').length < 20} onClick={doClaim}>Koppeln</button>
            </>
          )}
        </Section>
      )}
    </>
  );
}

// ---------------------------------------------------------------------------
// First transfer
// ---------------------------------------------------------------------------

function summaryText(l: LocalSummary): string {
  const c = l.counts;
  const parts = [
    [c.tasks, 'Aufgaben'],
    [c.habits, 'Gewohnheiten'],
    [c.notes, 'Notizen'],
    [c.transactions, 'Buchungen'],
    [c.reminders, 'Erinnerungen'],
  ].filter(([n]) => (n as number) > 0).map(([n, l2]) => `${n} ${l2}`);
  return parts.length ? parts.join(' · ') : 'keine eigenen Einträge (nur Startdaten wie Kategorien und Vorlagen)';
}

function InitialTransfer() {
  const toast = useToast();
  const confirm = useConfirm();
  const [a, setA] = useState<{ kind: InitialCase; local: LocalSummary; server: SyncStatusResponse } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [exported, setExported] = useState(false);

  const load = useCallback(() => {
    setErr(null);
    assessInitial().then(setA).catch((e) => setErr(errorText(e)));
  }, []);
  useEffect(load, [load]);

  const finish = async (work: () => Promise<unknown>, done: string) => {
    setBusy(true);
    try {
      await work();
      await runSync(true);
      toast(done);
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const exportBackup = async () => {
    const b = await createBackup();
    downloadFile(backupFileName(), JSON.stringify(b, null, 1), 'application/json');
    await markBackupDone();
    setExported(true);
  };

  return (
    <Section title="Erste Synchronisierung" id="sy-init">
      <p className="small">Das Gerät ist mit dem Server verbunden. Bevor Änderungen übertragen werden, wird der Datenbestand einmal abgeglichen.</p>
      {err && <><Callout kind="error">{err}</Callout><button className="btn" style={{ alignSelf: 'flex-start' }} onClick={load}>Erneut versuchen</button></>}
      {!a && !err && <p className="small muted">Prüfe Datenbestände …</p>}
      {a && (
        <>
          <dl className="kv">
            <dt>Dieses Gerät</dt><dd>{summaryText(a.local)}</dd>
            <dt>Server</dt><dd>{a.server.entityCount ? `${a.server.entityCount} Einträge` : 'leer'}</dd>
          </dl>
          {a.kind === 'both-empty' && <button className="btn btn-primary" style={{ alignSelf: 'flex-start' }} disabled={busy} onClick={() => finish(() => patchConfig({ initialDone: true }), 'Synchronisierung gestartet')}>Synchronisierung starten</button>}
          {a.kind === 'upload' && (
            <>
              <p className="small">Der Server ist leer. Alle Daten dieses Geräts werden hochgeladen; Einträge und Verknüpfungen behalten ihre Kennungen.</p>
              <button className="btn btn-primary" style={{ alignSelf: 'flex-start' }} disabled={busy} onClick={() => finish(startUpload, 'Daten werden hochgeladen')}>Daten hochladen</button>
            </>
          )}
          {a.kind === 'download' && (
            <>
              <p className="small">Der Server enthält bereits Daten, dieses Gerät noch keine eigenen. Die Serverdaten werden heruntergeladen und ersetzen die lokalen Startdaten (Standardkategorien, Vorlagen). Danach ist alles auch offline verfügbar.</p>
              <button className="btn btn-primary" style={{ alignSelf: 'flex-start' }} disabled={busy} onClick={() => finish(replaceLocalWithServer, 'Daten vom Server übernommen')}>Serverdaten übernehmen</button>
            </>
          )}
          {a.kind === 'both-have-data' && (
            <>
              <Callout kind="warn">Sowohl dieses Gerät als auch der Server enthalten eigene Daten. Zwei unabhängig entstandene Bestände lassen sich nicht sicher automatisch zusammenführen — es würden Duplikate oder Widersprüche entstehen.</Callout>
              <p className="small">Möglich ist: die Daten dieses Geräts durch die Serverdaten ersetzen. Exportiere dafür zuerst eine Sicherung dieses Geräts, damit nichts verloren geht. Alternativ trennst du die Verbindung und arbeitest lokal weiter.</p>
              <div className="row-wrap">
                <button className="btn" disabled={busy} onClick={exportBackup}><Download size={16} /> 1. Sicherung dieses Geräts exportieren</button>
                <button className="btn btn-danger" disabled={busy || !exported} onClick={async () => {
                  if (await confirm({ title: 'Lokale Daten durch Serverdaten ersetzen?', body: 'Alle Aufgaben, Gewohnheiten, Notizen und Finanzen auf diesem Gerät werden durch den Serverbestand ersetzt. Deine exportierte Sicherung bleibt erhalten.', confirmLabel: 'Ersetzen', danger: true, requireText: 'ERSETZEN' })) await finish(replaceLocalWithServer, 'Serverdaten übernommen');
                }}>2. Durch Serverdaten ersetzen</button>
              </div>
              {!exported && <p className="xs muted">Schritt 2 wird nach dem Export freigeschaltet.</p>}
            </>
          )}
          <DisconnectButton label="Abbrechen und nur lokal weiterarbeiten" />
        </>
      )}
    </Section>
  );
}

// ---------------------------------------------------------------------------
// Connected
// ---------------------------------------------------------------------------

interface DeviceRow { id: string; name: string; createdAt: number; lastSeenAt: number | null; lastSyncAt: number | null; current: boolean }

function Connected({ info }: { info: SyncInfo }) {
  const s = useSettings();
  const toast = useToast();
  const confirm = useConfirm();
  const st = effectiveStatus(info);
  const [devices, setDevices] = useState<DeviceRow[] | null>(null);
  const [devErr, setDevErr] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [diag, setDiag] = useState(false);
  const c = info.config;

  const loadDevices = useCallback(() => {
    api<{ devices: DeviceRow[] }>('/devices').then((r) => { setDevices(r.devices); setDevErr(null); }).catch((e) => setDevErr(errorText(e)));
  }, []);
  useEffect(loadDevices, [loadDevices, c.lastSuccessAt]);

  const tone = st === 'up-to-date' ? 'ok' : ['conflicts', 'revoked', 'auth-required', 'incompatible', 'error', 'unreachable'].includes(st) ? 'warn' : 'muted';

  const [renaming, setRenaming] = useState<DeviceRow | null>(null);
  const rename = async (d: DeviceRow, name: string) => {
    try {
      await api(`/devices/${encodeURIComponent(d.id)}`, { method: 'PATCH', body: { name } });
      if (d.current) await patchConfig({ deviceName: name.trim() });
      loadDevices();
    } catch (e) {
      toast(errorText(e), { kind: 'error' });
    }
  };

  const remove = async (d: DeviceRow) => {
    const ok = await confirm({
      title: `„${d.name}“ entfernen?`,
      body: 'Das Gerät kann danach nicht mehr mit dem Server synchronisieren. Bereits auf dem Gerät gespeicherte Daten werden dadurch nicht gelöscht — eine Fernlöschung ist nicht möglich.',
      confirmLabel: 'Entfernen',
      danger: true,
    });
    if (!ok) return;
    try {
      await api(`/devices/${encodeURIComponent(d.id)}`, { method: 'DELETE' });
      toast('Gerät entfernt');
      loadDevices();
    } catch (e) {
      toast(errorText(e), { kind: 'error' });
    }
  };

  return (
    <>
      <Section title="Synchronisierung & Geräte" id="sy-state" actions={<button className="btn btn-sm" disabled={st === 'syncing'} onClick={() => void runSync(true)}><RefreshCw size={14} /> Jetzt synchronisieren</button>}>
        <span className={`status-pill ${tone}`} role="status"><StatusIcon status={st} /> {STATUS_LABEL[st]}</span>
        {c.lastError && st !== 'up-to-date' && <p className="small muted" style={{ marginTop: -8 }}>{c.lastError}</p>}
        {(st === 'revoked' || st === 'auth-required') && (
          <Callout kind="warn">Dieses Gerät hat keinen Zugang mehr zum Server. Deine lokalen Daten sind unverändert. Trenne die Verbindung und kopple das Gerät neu, um wieder zu synchronisieren. Noch nicht übertragene Änderungen ({info.pending}) gehen dabei nicht verloren, werden aber erst nach dem Neu-Koppeln über den Erstabgleich berücksichtigt.</Callout>
        )}
        <dl className="kv">
          <dt>Server</dt><dd>{c.serverName ?? 'Aline'} <span className="mono xs muted">{c.origin}</span></dd>
          <dt>Dieses Gerät</dt><dd>{c.deviceName || '–'}</dd>
          <dt>Zuletzt erfolgreich</dt><dd>{fmtTime(s.locale, c.lastSuccessAt)}</dd>
          <dt>Ausstehend</dt><dd>{info.pending === 0 ? 'keine Änderungen' : `${info.pending} ${info.pending === 1 ? 'Änderung' : 'Änderungen'}`}</dd>
          <dt>Konflikte</dt><dd>{info.conflicts || 'keine'}</dd>
        </dl>
        <div className="row-wrap">
          <button className="btn" onClick={() => setAdding(true)}><QrCode size={16} /> Gerät hinzufügen</button>
          <button className="btn btn-ghost" onClick={() => setDiag((x) => !x)} aria-expanded={diag}>Diagnose {diag ? 'ausblenden' : 'anzeigen'}</button>
          <DisconnectButton />
        </div>
        {diag && <Diagnostics info={info} />}
      </Section>

      {info.conflicts > 0 && <ConflictList />}

      <Section title="Gekoppelte Geräte" id="sy-dev">
        {devErr && <p className="small muted">{devErr}</p>}
        {!devices && !devErr && <p className="small muted">Lade Geräte …</p>}
        {devices && (
          <ul className="list-plain">
            {devices.map((d) => (
              <li key={d.id}>
                <div className="row" style={{ alignItems: 'flex-start', gap: 12, minWidth: 0 }}>
                  <Laptop size={18} style={{ flex: 'none', marginTop: 2 }} aria-hidden />
                  <div className="stack-sm" style={{ gap: 2, minWidth: 0 }}>
                    <strong>{d.name} {d.current && <span className="badge badge-accent">Dieses Gerät</span>}</strong>
                    <span className="xs muted">Hinzugefügt {fmtTime(s.locale, d.createdAt)} · zuletzt gesehen {fmtTime(s.locale, d.lastSeenAt)} · letzte Synchronisierung {fmtTime(s.locale, d.lastSyncAt)}</span>
                  </div>
                </div>
                <div className="row">
                  <button className="btn btn-sm btn-ghost" onClick={() => setRenaming(d)} aria-label={`${d.name} umbenennen`}><Pencil size={14} /></button>
                  {!d.current && <button className="btn btn-sm btn-ghost" onClick={() => remove(d)} aria-label={`${d.name} entfernen`}><Trash2 size={14} /></button>}
                </div>
              </li>
            ))}
          </ul>
        )}
      </Section>
      <AddDeviceDialog open={adding} onClose={() => { setAdding(false); loadDevices(); }} />
      <PromptDialog open={!!renaming} title="Gerät umbenennen" label="Gerätename" initial={renaming?.name ?? ''} onClose={() => setRenaming(null)} onSubmit={(v) => (renaming ? rename(renaming, v) : undefined)} />
    </>
  );
}

function Diagnostics({ info }: { info: SyncInfo }) {
  const s = useSettings();
  const c = info.config;
  return (
    <dl className="kv xs">
      <dt>Protokoll</dt><dd>Version 1</dd>
      <dt>Status (intern)</dt><dd className="mono">{c.status}</dd>
      <dt>Cursor</dt><dd className="mono">{c.cursor}</dd>
      <dt>Letzter Versuch</dt><dd>{fmtTime(s.locale, c.lastAttemptAt)}</dd>
      <dt>Gekoppelt seit</dt><dd>{fmtTime(s.locale, c.pairedAt)}</dd>
      <dt>Geräte-ID</dt><dd className="mono">{c.deviceId ?? '–'}</dd>
      <dt>Server-ID</dt><dd className="mono">{c.serverId ?? '–'}</dd>
      <dt>Vom Server abgelehnt</dt><dd>{info.rejected}</dd>
      <dt>Online (Browser)</dt><dd>{navigator.onLine ? 'ja' : 'nein'}</dd>
    </dl>
  );
}

function DisconnectButton({ label = 'Verbindung trennen' }: { label?: string }) {
  const confirm = useConfirm();
  const toast = useToast();
  return (
    <button className="btn btn-ghost" style={{ alignSelf: 'flex-start' }} onClick={async () => {
      const cfg = await getConfig();
      const pending = await db.syncOutbox.count();
      const ok = await confirm({
        title: 'Synchronisierung auf diesem Gerät beenden?',
        body: `Dieses Gerät gibt seinen Serverzugang auf und arbeitet danach nur lokal weiter. Alle lokalen Daten bleiben erhalten.${pending ? ` ${pending} noch nicht übertragene Änderungen bleiben lokal gespeichert, werden aber nicht mehr übertragen.` : ''} Lokale Daten löschst du bei Bedarf separat unter „Sicherung & Daten“.`,
        confirmLabel: 'Verbindung trennen',
      });
      if (!ok) return;
      let serverOk = true;
      if (cfg.status !== 'revoked') await api('/session/disconnect', { method: 'POST' }).catch(() => { serverOk = false; });
      await disconnectLocally();
      toast(serverOk ? 'Verbindung getrennt. Lokale Daten sind erhalten.' : 'Lokal getrennt. Der Server war nicht erreichbar — entferne das Gerät bei Bedarf auf einem anderen Gerät.');
    }}><Unplug size={16} /> {label}</button>
  );
}

// ---------------------------------------------------------------------------
// Pairing a new device (on an authorised device)
// ---------------------------------------------------------------------------

interface Pairing { id: string; secret: string; url: string; qrSvg: string; expiresAt: number }
interface PairingView { status: 'open' | 'claimed' | 'approved' | 'completed' | 'rejected' | 'expired'; deviceName: string | null; verifyCode: string | null; expiresAt: number }

function AddDeviceDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [p, setP] = useState<Pairing | null>(null);
  const [view, setView] = useState<PairingView | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());
  const qrUrl = useRef<string | null>(null);

  useEffect(() => {
    if (!open) {
      setP(null);
      setView(null);
      setErr(null);
      return;
    }
    api<Pairing>('/devices/pairings', { method: 'POST' }).then(setP).catch((e) => setErr(errorText(e)));
  }, [open]);

  useEffect(() => {
    if (!p) return;
    const blob = new Blob([p.qrSvg], { type: 'image/svg+xml' });
    qrUrl.current = URL.createObjectURL(blob);
    setNow(Date.now());
    let stop = false;
    const tick = async () => {
      setNow(Date.now());
      try {
        const v = await api<PairingView>(`/devices/pairings/${encodeURIComponent(p.id)}`);
        if (stop) return;
        setView(v);
        if (['completed', 'rejected', 'expired'].includes(v.status)) return;
      } catch { /* keep polling */ }
      if (!stop) window.setTimeout(tick, 2000);
    };
    void tick();
    return () => {
      stop = true;
      if (qrUrl.current) URL.revokeObjectURL(qrUrl.current);
    };
  }, [p]);

  const decide = async (approve: boolean) => {
    if (!p) return;
    try {
      await api(`/devices/pairings/${encodeURIComponent(p.id)}/decision`, { method: 'POST', body: { approve } });
    } catch (e) {
      setErr(errorText(e));
    }
  };

  const remaining = p ? Math.max(0, Math.round((p.expiresAt - now) / 60000)) : 0;
  const status = view?.status ?? 'open';
  return (
    <Dialog open={open} onClose={onClose} title="Gerät hinzufügen" footer={<button className="btn" onClick={onClose}>{status === 'completed' ? 'Fertig' : 'Schließen'}</button>}>
      <div className="stack">
        {err && <Callout kind="error">{err}</Callout>}
        {!p && !err && <p className="small muted">Erzeuge Kopplungscode …</p>}
        {p && (status === 'open' || status === 'approved') && (
          <>
            <p className="small">Öffne auf dem neuen Gerät die Kamera und scanne den Code. Er öffnet Aline unter <span className="mono">{location.host}</span> mit dem Kopplungscode.</p>
            {qrUrl.current && <div className="qr-box"><img src={qrUrl.current} alt="QR-Code zum Koppeln" /></div>}
            <p className="small">Oder auf dem neuen Gerät Aline unter <span className="mono">{location.origin}</span> öffnen, <strong>Einstellungen → Synchronisierung & Geräte</strong>, und diesen Code eingeben:</p>
            <p className="mono" style={{ fontSize: 15 }}>{p.secret}</p>
            <p className="xs muted">Einmalig verwendbar, gültig noch etwa {remaining} {remaining === 1 ? 'Minute' : 'Minuten'}. Der Code enthält keinen dauerhaften Zugang.</p>
          </>
        )}
        {status === 'claimed' && view && (
          <>
            <p className="small"><strong>{view.deviceName}</strong> möchte gekoppelt werden. Stimmt die Prüfnummer mit der Anzeige auf dem neuen Gerät überein?</p>
            <div className="check-number">{(view.verifyCode ?? '').replace(/(\d{3})(\d{3})/, '$1 $2')}</div>
            <div className="row-wrap"><button className="btn btn-primary" onClick={() => decide(true)}>Ja, Gerät freigeben</button><button className="btn" onClick={() => decide(false)}>Nein, ablehnen</button></div>
          </>
        )}
        {status === 'completed' && <Callout kind="success">„{view?.deviceName}“ ist gekoppelt und erhält eigene, widerrufbare Zugangsdaten.</Callout>}
        {status === 'rejected' && <Callout kind="neutral">Kopplung abgelehnt.</Callout>}
        {status === 'expired' && <Callout kind="error">Der Kopplungscode ist abgelaufen.</Callout>}
      </div>
    </Dialog>
  );
}
