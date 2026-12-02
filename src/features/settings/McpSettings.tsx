/**
 * Settings → Integrationen → Claude / MCP.
 * Distinguishes: configured · server reachable · self-test handshake · real client initialisation.
 * A successful health check or self-test is never shown as "Claude is connected".
 */
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Activity, CheckCircle2, CircleDashed, Copy, Plug, ShieldCheck, Trash2, XCircle } from 'lucide-react';
import { useSettings } from '../../app/context';
import { Callout } from '../../ui/Basics';
import { useConfirm } from '../../ui/Dialog';
import { useToast } from '../../ui/Toast';
import { api, ApiError, isNetworkError } from '../../sync/api';
import { useSyncInfo } from '../../sync/useSync';

interface McpEvent { at: number; kind: string; ok: boolean; clientId: string | null; clientName: string | null; clientVersion: string | null; protocolVersion: string | null; errorCode: string | null; selfTest: boolean }
interface McpStatus {
  enabled: boolean;
  endpoint: string;
  transport: string;
  authentication: string;
  consentText: string;
  toolCount: number;
  clients: { clientId: string; clientName: string; approvedAt: number; lastTokenAt: number | null; activeTokens: number }[];
  pendingRequests: { id: string; clientName: string; redirectHost: string; verifyCode: string; expiresAt: number }[];
  lastInitialize: McpEvent | null;
  lastSelfTest: McpEvent | null;
  events: McpEvent[];
}
interface SelfTest { ok: boolean; protocolVersion: string | null; serverInfo: { name: string; version: string } | null; capabilities: Record<string, unknown> | null; toolCount: number; unknownToolRejected: boolean }

function Section({ title, children, id }: { title: string; children: ReactNode; id: string }) {
  return <section className="card stack" aria-labelledby={id}><h2 id={id} style={{ fontSize: 16 }}>{title}</h2>{children}</section>;
}

function Check({ state, children }: { state: 'ok' | 'no' | 'unknown'; children: ReactNode }) {
  const Icon = state === 'ok' ? CheckCircle2 : state === 'no' ? XCircle : CircleDashed;
  return <li className="row" style={{ alignItems: 'flex-start', justifyContent: 'flex-start', flexWrap: 'nowrap' }}><Icon size={17} style={{ flex: 'none', marginTop: 2, color: state === 'ok' ? 'var(--success)' : 'var(--text-secondary)' }} aria-hidden /><span className="small">{children}</span></li>;
}

export default function McpSettings() {
  const s = useSettings();
  const toast = useToast();
  const confirm = useConfirm();
  const info = useSyncInfo();
  const [st, setSt] = useState<McpStatus | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [reach, setReach] = useState<'unknown' | 'ok' | 'no'>('unknown');
  const [test, setTest] = useState<SelfTest | { ok: false } | null>(null);
  const [busy, setBusy] = useState(false);
  const fmt = (t: number | null | undefined) => (t ? new Intl.DateTimeFormat(s.locale, { dateStyle: 'medium', timeStyle: 'short' }).format(t) : '–');
  const paired = !!info?.config.enabled && !!info.config.initialDone;

  const load = useCallback(() => {
    api<McpStatus>('/mcp/status').then((x) => { setSt(x); setErr(null); }).catch((e) => {
      setErr(isNetworkError(e) ? 'Der Server ist nicht erreichbar.' : e instanceof ApiError && e.status === 401 ? 'Dieses Gerät ist nicht (mehr) mit dem Server gekoppelt.' : 'Status konnte nicht geladen werden.');
    });
  }, []);
  useEffect(() => {
    if (!paired) return;
    load();
    const id = window.setInterval(load, 5000);
    return () => window.clearInterval(id);
  }, [paired, load]);

  if (!info) return null;
  if (!paired) {
    return (
      <div className="stack-lg">
        <Section title="Claude / MCP" id="mcp-off">
          <p className="small">Der MCP-Anschluss läuft im Aline-Server, nicht in der App. Er wird von einem gekoppelten Gerät aus verwaltet.</p>
          <p className="small muted">Richte zuerst unter <Link to="/settings/sync">Synchronisierung & Geräte</Link> die Verbindung zu deinem Server ein. Ohne eigenen Server gibt es keinen MCP-Anschluss.</p>
        </Section>
      </div>
    );
  }

  const checkReach = async () => {
    try {
      await api('/health', { timeoutMs: 8000 });
      setReach('ok');
    } catch {
      setReach('no');
    }
  };

  const selfTest = async () => {
    setBusy(true);
    setTest(null);
    try {
      setTest(await api<SelfTest>('/mcp/self-test', { method: 'POST', timeoutMs: 20_000 }));
    } catch {
      setTest({ ok: false });
    } finally {
      setBusy(false);
      load();
    }
  };

  const toggle = async (enabled: boolean) => {
    if (!enabled && !(await confirm({ title: 'MCP deaktivieren?', body: 'Alle MCP-Anfragen werden abgelehnt, bestehende Tokens funktionieren nicht mehr, solange MCP deaktiviert ist. Autorisierte Clients bleiben gespeichert.', confirmLabel: 'Deaktivieren' }))) return;
    await api('/mcp/enabled', { method: 'POST', body: { enabled } }).catch(() => toast('Änderung fehlgeschlagen', { kind: 'error' }));
    load();
  };

  const decide = async (id: string, approve: boolean) => {
    await api(`/mcp/requests/${encodeURIComponent(id)}/decision`, { method: 'POST', body: { approve } }).catch(() => toast('Die Anfrage ist abgelaufen.', { kind: 'error' }));
    load();
  };

  const revoke = async (clientId: string, name: string) => {
    if (!(await confirm({ title: `„${name}“ widerrufen?`, body: 'Alle Tokens dieses Clients werden sofort ungültig. Eine erneute Verbindung erfordert eine neue Freigabe.', confirmLabel: 'Widerrufen', danger: true }))) return;
    await api(`/mcp/clients/${encodeURIComponent(clientId)}`, { method: 'DELETE' }).catch(() => toast('Widerruf fehlgeschlagen', { kind: 'error' }));
    load();
  };

  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast('Adresse kopiert');
    } catch {
      toast('Kopieren nicht möglich — bitte manuell markieren.', { kind: 'error' });
    }
  };

  return (
    <div className="stack-lg">
      {err && <Callout kind="error">{err}</Callout>}
      {st && (
        <>
          <Section title="Claude / MCP" id="mcp-main">
            <label className="check"><input type="checkbox" checked={st.enabled} onChange={(e) => toggle(e.target.checked)} /> MCP-Anschluss aktiviert</label>
            <dl className="kv">
              <dt>Serveradresse</dt><dd className="row" style={{ gap: 6 }}><span className="mono small">{st.endpoint}</span><button className="btn btn-sm btn-ghost" onClick={() => copy(st.endpoint)} aria-label="Adresse kopieren"><Copy size={14} /></button></dd>
              <dt>Transport</dt><dd>{st.transport}</dd>
              <dt>Anmeldung</dt><dd>{st.authentication}</dd>
              <dt>Registrierte Tools</dt><dd><strong>{st.toolCount}</strong> — Tools werden später hinzugefügt.</dd>
            </dl>
            <Callout kind="info">Eine Verbindung bedeutet derzeit nur, dass Claude den Server erreichen und sich anmelden kann. Es gibt <strong>keine Tools</strong> und <strong>keinen Zugriff</strong> auf Aufgaben, Notizen, Gewohnheiten oder Finanzen.</Callout>
          </Section>

          <Section title="Status" id="mcp-status">
            <ul className="list-plain" style={{ gap: 8 }}>
              <Check state={st.enabled ? 'ok' : 'no'}>{st.enabled ? 'Konfiguriert und aktiviert' : 'Deaktiviert'}</Check>
              <Check state={reach}>{reach === 'unknown' ? 'Erreichbarkeit noch nicht geprüft' : reach === 'ok' ? 'Server von diesem Gerät erreichbar' : 'Server von diesem Gerät nicht erreichbar'}</Check>
              <Check state={st.lastSelfTest ? 'ok' : 'unknown'}>{st.lastSelfTest ? `Protokoll-Selbsttest erfolgreich (${fmt(st.lastSelfTest.at)}, MCP ${st.lastSelfTest.protocolVersion ?? '?'})` : 'Protokoll-Selbsttest noch nicht ausgeführt'}</Check>
              <Check state={st.lastInitialize ? 'ok' : 'unknown'}>
                {st.lastInitialize
                  ? <>Letzte MCP-Initialisierung durch einen Client: {fmt(st.lastInitialize.at)} — „{st.lastInitialize.clientName ?? 'unbekannt'}“ {st.lastInitialize.clientVersion ?? ''} <span className="xs muted">(Angabe des Clients, nicht überprüft)</span></>
                  : 'Noch keine MCP-Initialisierung durch einen echten Client'}
              </Check>
              <Check state="unknown">Über HTTP besteht keine dauerhafte Verbindung; „zuletzt“ ist der letzte bekannte Kontakt.</Check>
            </ul>
            <div className="row-wrap">
              <button className="btn" onClick={checkReach}><Activity size={16} /> Erreichbarkeit prüfen</button>
              <button className="btn" disabled={busy || !st.enabled} onClick={selfTest}><Plug size={16} /> Protokoll testen</button>
            </div>
            {test && (test.ok && 'toolCount' in test ? (
              <Callout kind="success">Handshake erfolgreich: MCP {test.protocolVersion ?? '?'}, Server „{test.serverInfo?.name}“ {test.serverInfo?.version}, Fähigkeiten: {Object.keys(test.capabilities ?? {}).join(', ') || 'keine'}, Tools: {test.toolCount}, unbekannter Tool-Aufruf {test.unknownToolRejected ? 'korrekt abgelehnt' : 'NICHT abgelehnt'}. Das ist ein Test des Servers selbst — kein Nachweis, dass Claude verbunden ist.</Callout>
            ) : <Callout kind="error">Der Protokolltest ist fehlgeschlagen.</Callout>)}
          </Section>

          {st.pendingRequests.length > 0 && (
            <Section title="Offene Verbindungsanfragen" id="mcp-req">
              <p className="small">{st.consentText}</p>
              <ul className="list-plain">
                {st.pendingRequests.map((r) => (
                  <li key={r.id}>
                    <div className="stack-sm" style={{ gap: 2 }}>
                      <strong>„{r.clientName}“ <span className="xs muted">(Angabe des Clients)</span></strong>
                      <span className="xs muted">Rückleitung an {r.redirectHost} · gültig bis {fmt(r.expiresAt)}</span>
                      <span className="small">Prüfnummer: <span className="check-number" style={{ fontSize: 18 }}>{r.verifyCode.replace(/(\d{3})(\d{3})/, '$1 $2')}</span></span>
                    </div>
                    <div className="row"><button className="btn btn-sm btn-primary" onClick={() => decide(r.id, true)}><ShieldCheck size={14} /> Freigeben</button><button className="btn btn-sm" onClick={() => decide(r.id, false)}>Ablehnen</button></div>
                  </li>
                ))}
              </ul>
              <p className="xs muted">Gib nur frei, wenn die Prüfnummer mit der im Browserfenster deiner Claude-Verbindung übereinstimmt.</p>
            </Section>
          )}

          <Section title="Autorisierte Clients" id="mcp-clients">
            {st.clients.length === 0 ? <p className="small muted">Noch kein Client freigegeben.</p> : (
              <ul className="list-plain">
                {st.clients.map((c) => (
                  <li key={c.clientId}>
                    <div className="stack-sm" style={{ gap: 2 }}><strong>{c.clientName}</strong><span className="xs muted">Freigegeben {fmt(c.approvedAt)} · letztes Token {fmt(c.lastTokenAt)} · {c.activeTokens} aktive Tokens</span></div>
                    <button className="btn btn-sm btn-ghost" onClick={() => revoke(c.clientId, c.clientName)}><Trash2 size={14} /> Widerrufen</button>
                  </li>
                ))}
              </ul>
            )}
          </Section>

          <Section title="Verbindungsanleitung" id="mcp-howto">
            <ol className="small stack-sm" style={{ margin: 0, paddingLeft: 18 }}>
              <li>MCP oben aktivieren.</li>
              <li>In Claude einen benutzerdefinierten MCP-Server / Connector mit der Adresse <span className="mono">{st.endpoint}</span> hinzufügen (Transport: Streamable HTTP).</li>
              <li>Claude öffnet eine Anmeldeseite dieses Servers mit einer Prüfnummer.</li>
              <li>Hier unter „Offene Verbindungsanfragen“ die Prüfnummer vergleichen und freigeben.</li>
            </ol>
            <p className="xs muted">Ein entfernt laufender Connector (z. B. Claude im Browser) erreicht nur öffentlich erreichbare HTTPS-Adressen — nicht <span className="mono">localhost</span> und keine reine Heimnetz-Adresse. Details und geprüfte Varianten: <span className="mono">docs/MCP.md</span>.</p>
          </Section>

          <Section title="Diagnose" id="mcp-diag">
            {st.events.length === 0 ? <p className="small muted">Noch keine Ereignisse.</p> : (
              <div style={{ overflowX: 'auto' }}>
                <table className="data">
                  <thead><tr><th>Zeit</th><th>Ereignis</th><th>Client (laut Angabe)</th><th>Protokoll</th><th>Ergebnis</th></tr></thead>
                  <tbody>{st.events.map((e, i) => <tr key={i}><td>{fmt(e.at)}</td><td>{e.kind === 'initialize' ? (e.selfTest ? 'Selbsttest' : 'Initialisierung') : 'Anmeldung fehlgeschlagen'}</td><td>{e.clientName ? `${e.clientName} ${e.clientVersion ?? ''}` : '–'}</td><td>{e.protocolVersion ?? '–'}</td><td>{e.ok ? 'ok' : e.errorCode ?? 'Fehler'}</td></tr>)}</tbody>
                </table>
              </div>
            )}
          </Section>
        </>
      )}
    </div>
  );
}
