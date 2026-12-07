/** „Verbundene Apps“: OAuth grants (e.g. Claude via MCP) with revoke, plus the device-row control for app-owned devices. */
import { useCallback, useEffect, useState } from 'react';
import { Trash2 } from 'lucide-react';
import { useSettings } from '../../app/context';
import { disconnectApp, listConnectedApps, type ConnectedApp } from '../../cloud/oauth';
import { useConfirm } from '../../ui/Dialog';
import { useToast } from '../../ui/Toast';

const fmtDate = (locale: string, t: string) => new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(new Date(t));

/** Delete button for a device row, or a hint for devices created by a connected app. */
export function DeviceRemoveControl({ name, oauthClientId, onRemove }: { name: string; oauthClientId: string | null; onRemove: () => void }) {
  if (oauthClientId) return <span className="xs muted">Verwaltet unter Verbundene Apps</span>;
  return <button className="icon-btn" aria-label={`${name} entfernen`} onClick={onRemove}><Trash2 size={16} /></button>;
}

export default function ConnectedApps({ onChanged }: { onChanged: () => void }) {
  const s = useSettings();
  const toast = useToast();
  const confirm = useConfirm();
  const [apps, setApps] = useState<ConnectedApp[] | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(() => {
    listConnectedApps().then((a) => { setApps(a); setErr(null); }).catch(() => setErr('Verbundene Apps konnten nicht geladen werden.'));
  }, []);
  useEffect(load, [load]);

  async function disconnect(a: ConnectedApp) {
    const ok = await confirm({
      title: `Zugriff für „${a.name}“ entziehen?`,
      body: 'Die App kann danach nicht mehr auf deine Daten zugreifen. Ihr Gerät wird aus der Geräteliste entfernt. Du kannst sie jederzeit erneut verbinden.',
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
