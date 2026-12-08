/** „Verbundene Apps“: OAuth grants (e.g. Claude via MCP) with revoke, plus the device-row control for app-owned devices. */
import { useCallback, useEffect, useState } from 'react';
import { Trash2 } from 'lucide-react';
import { useSettings } from '../../app/context';
import { disconnectApp, listConnectedApps, type ConnectedApp } from '../../cloud/oauth';
import { useConfirm } from '../../ui/Dialog';
import { useToast } from '../../ui/Toast';

const fmtDate = (locale: string, t: string) => new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(new Date(t));

/**
 * Delete button for a device row. A device created by a connected app shows a hint instead while the app still has
 * access (or while the grants are unknown); once the grant is gone, a leftover device can be removed like any other.
 */
export function DeviceRemoveControl({ name, oauthClientId, grantClientIds, onRemove }: {
  name: string;
  oauthClientId: string | null;
  /** Client ids of the current grants; null while not loaded. */
  grantClientIds: ReadonlySet<string> | null;
  onRemove: () => void;
}) {
  if (oauthClientId && (!grantClientIds || grantClientIds.has(oauthClientId))) return <span className="xs muted">Verwaltet unter Verbundene Apps</span>;
  return <button className="icon-btn" aria-label={`${name} entfernen`} onClick={onRemove}><Trash2 size={16} /></button>;
}

export default function ConnectedApps({ onChanged, onGrants }: { onChanged: () => void; /** Current grant client ids, null when unknown. */ onGrants?: (ids: ReadonlySet<string> | null) => void }) {
  const s = useSettings();
  const toast = useToast();
  const confirm = useConfirm();
  const [apps, setApps] = useState<ConnectedApp[] | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(() => {
    listConnectedApps().then((a) => { setApps(a); setErr(null); }).catch(() => { setApps(null); setErr('Verbundene Apps konnten nicht geladen werden.'); });
  }, []);
  useEffect(load, [load]);
  useEffect(() => onGrants?.(apps ? new Set(apps.map((a) => a.clientId)) : null), [apps, onGrants]);

  async function disconnect(a: ConnectedApp) {
    const ok = await confirm({
      title: `Zugriff für „${a.name}“ entziehen?`,
      body: 'Die App erhält keine neuen Zugangsschlüssel mehr; spätestens wenn ihr aktueller abläuft (etwa nach einer Stunde), endet der Zugriff. Ihr Gerät wird aus der Geräteliste entfernt — taucht es in dieser Zeit wieder auf, kannst du es dort entfernen. Du kannst die App jederzeit erneut verbinden.',
      confirmLabel: 'Zugriff entziehen',
      danger: true,
    });
    if (!ok) return;
    try {
      await disconnectApp(a.clientId);
      setApps((cur) => (cur ?? []).filter((x) => x.clientId !== a.clientId));
      toast('Zugriff entzogen');
    } catch {
      toast('Zugriff konnte nicht vollständig entzogen werden. Bitte versuche es erneut.', { kind: 'error' });
      load();
    }
    onChanged(); // not atomic: the device list may have changed either way
  }

  return (
    <section className="card stack" aria-labelledby="ac-apps">
      <div className="card-head" style={{ marginBottom: 0 }}><h2 id="ac-apps" style={{ fontSize: 16 }}>Verbundene Apps</h2></div>
      {err && <p className="small muted">{err}</p>}
      {!apps && !err && <p className="small muted">Lade verbundene Apps …</p>}
      {apps && apps.length === 0 && <p className="small muted">Keine verbundenen Apps.</p>}
      {apps && apps.length > 0 && (
        <ul className="list-plain">
          {apps.map((a) => (
            <li key={a.clientId}>
              <div className="stack-sm" style={{ gap: 2, minWidth: 0 }}>
                <strong>{a.name}</strong>
                <span className="xs muted">verbunden seit {fmtDate(s.locale, a.grantedAt)}</span>
              </div>
              <button className="btn btn-sm" onClick={() => void disconnect(a)} aria-label={`Zugriff entziehen für ${a.name}`}>Zugriff entziehen</button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
