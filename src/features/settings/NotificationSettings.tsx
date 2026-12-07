/**
 * Benachrichtigungen: local notifications while Aline is open (everyone) and Web Push from the
 * server while it is closed (signed-in users, where the platform supports it).
 */
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { BellRing, Share, PlusSquare, Smartphone, Trash2 } from 'lucide-react';
import { useSettings } from '../../app/context';
import { updateSettings } from '../../db/services/settings';
import { Callout } from '../../ui/Basics';
import { useToast } from '../../ui/Toast';
import { isIos, isStandalone, notificationSupport, requestNotificationPermission } from '../../app/notifications';
import { useAuth } from '../../cloud/auth';
import { listDevices, type DeviceRow } from '../../cloud/account';
import {
  currentSubscription, disablePushOnThisDevice, enablePushOnThisDevice, listSubscriptions, loadPrefs, pushCapability, removeSubscription, savePrefs, sendTestPush,
  setSubscriptionEnabled, type DeviceSubscription, type NotificationPrefs,
} from '../../app/push';
import { deviceTimeZone } from '../../domain/dates';
import { getConfig } from '../../sync/state';

function Section({ title, children, id }: { title: string; children: ReactNode; id: string }) {
  return <section className="card stack" aria-labelledby={id}><h2 id={id} className="card-title">{title}</h2>{children}</section>;
}

export default function NotificationSettings() {
  const auth = useAuth();
  useEffect(() => auth.ensureLoaded(), [auth]);
  return (
    <div className="stack-lg">
      <Callout kind="warn">Benachrichtigungen hängen von Gerät und Browser ab und können verspätet oder gar nicht ankommen (Energiesparmodus, Fokus, gelöschte Website-Daten). Verlass dich bei Medikamenten oder anderen zeitkritischen Dingen nicht allein auf Aline. Fällige Erinnerungen stehen immer zuverlässig in der App unter <Link to="/reminders">Erinnerungen</Link>.</Callout>
      {auth.user ? <PushSection /> : <PushNeedsAccount available={auth.available} />}
      <LocalSection />
    </div>
  );
}

function PushNeedsAccount({ available }: { available: boolean }) {
  return (
    <Section title="Push bei geschlossener App" id="n-push">
      <p className="small">Ohne Konto kann Aline nur benachrichtigen, solange die App geöffnet ist — ein Browser darf ohne Server keine Benachrichtigungen planen.</p>
      {available ? <p className="small">Mit einem <Link to="/settings/account">Konto</Link> verschickt der Server deine Erinnerungen als Push-Benachrichtigung, auch wenn Aline geschlossen ist.</p> : <p className="small muted">In dieser Installation ist kein Cloud-Konto eingerichtet.</p>}
    </Section>
  );
}

function IosInstallSteps() {
  return (
    <div className="stack-sm">
      <p className="small"><strong>Auf iPhone und iPad gibt es Push nur für die installierte App</strong> (ab iOS/iPadOS 16.4), nicht in einem Safari-Tab:</p>
      <ol className="small stack-sm" style={{ margin: 0, paddingLeft: 20 }}>
        <li>Öffne Aline in <strong>Safari</strong>.</li>
        <li>Tippe auf <Share size={14} aria-label="Teilen" style={{ verticalAlign: '-2px' }} /> <strong>Teilen</strong> und dann <PlusSquare size={14} aria-hidden style={{ verticalAlign: '-2px' }} /> <strong>Zum Home-Bildschirm</strong>.</li>
        <li>Öffne Aline über das neue Symbol auf dem Home-Bildschirm und melde dich dort an.</li>
        <li>Komm hierher zurück und tippe auf „Auf diesem Gerät aktivieren“.</li>
      </ol>
    </div>
  );
}

function PushSection() {
  const s = useSettings();
  const toast = useToast();
  const cap = pushCapability();
  const [subscribed, setSubscribed] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [prefs, setPrefs] = useState<NotificationPrefs | null>(null);
  const [subs, setSubs] = useState<DeviceSubscription[] | null>(null);
  const [devices, setDevices] = useState<DeviceRow[]>([]);
  const [thisDevice, setThisDevice] = useState<string | null>(null);
  const [endpoint, setEndpoint] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const reload = useCallback(() => {
    void currentSubscription().then((sub) => {
      setSubscribed(!!sub);
      setEndpoint(sub?.endpoint ?? null);
    });
    void getConfig().then((c) => setThisDevice(c.deviceId));
    Promise.all([loadPrefs(), listSubscriptions(), listDevices()])
      .then(([p, l, d]) => { setPrefs(p); setSubs(l); setDevices(d); setErr(null); })
      .catch(() => setErr('Einstellungen konnten nicht geladen werden. Bist du online?'));
  }, []);
  useEffect(reload, [reload]);

  const save = async (patch: Partial<NotificationPrefs>) => {
    if (!prefs) return;
    const next = { ...prefs, ...patch };
    setPrefs(next);
    try {
      await savePrefs(patch);
    } catch {
      toast('Konnte nicht gespeichert werden. Bitte später erneut versuchen.', { kind: 'error' });
      reload();
    }
  };

  const enable = async () => {
    setBusy(true);
    const r = await enablePushOnThisDevice();
    setBusy(false);
    if (r === 'ok') {
      await updateSettings({ notificationsEnabled: true });
      toast('Push-Benachrichtigungen auf diesem Gerät aktiv');
    } else if (r === 'denied') toast(isIos() ? 'Benachrichtigungen wurden nicht erlaubt. Du kannst sie in den iOS-Einstellungen unter Mitteilungen → Aline erlauben.' : 'Benachrichtigungen wurden nicht erlaubt. Du kannst sie in den Website-Einstellungen des Browsers erlauben.', { kind: 'error' });
    else toast('Push konnte auf diesem Gerät nicht eingerichtet werden.', { kind: 'error' });
    reload();
  };

  const deviceName = (id: string | null) => devices.find((d) => d.id === id)?.name ?? 'Unbekanntes Gerät';

  return (
    <>
      <Section title="Push bei geschlossener App" id="n-push">
        {cap === 'not-configured' && <p className="small muted">In dieser Installation sind keine Push-Schlüssel (VAPID) hinterlegt. Erinnerungen erscheinen weiterhin in der App.</p>}
        {cap === 'ios-needs-install' && <IosInstallSteps />}
        {cap === 'unsupported' && <p className="small muted">Dieser Browser unterstützt keine Web-Push-Benachrichtigungen.{isIos() ? ' Auf iPhone/iPad ist dafür iOS 16.4 oder neuer nötig.' : ''}</p>}
        {cap === 'denied' && <Callout kind="warn">Benachrichtigungen sind für Aline blockiert. {isIos() ? 'Erlaube sie in den iOS-Einstellungen unter Mitteilungen → Aline.' : 'Erlaube sie in den Website-Einstellungen des Browsers (Schloss-Symbol in der Adressleiste) und lade die Seite neu.'}</Callout>}
        {cap === 'ok' && (
          <>
            <div className="row" style={{ gap: 12, alignItems: 'flex-start' }}>
              <Smartphone size={20} aria-hidden style={{ flex: 'none', marginTop: 2 }} />
              <div className="stack-sm" style={{ flex: 1 }}>
                <strong>Dieses Gerät</strong>
                <span className="small muted" role="status">{subscribed === null ? 'Prüfe …' : subscribed ? 'Empfängt Push-Benachrichtigungen.' : 'Empfängt noch keine Push-Benachrichtigungen.'}</span>
              </div>
            </div>
            <div className="row-wrap">
              {subscribed ? (
                <>
                  <button className="btn" disabled={busy} onClick={async () => { setBusy(true); try { const r = await sendTestPush(endpoint ?? undefined); toast(r.sent ? 'Test gesendet — die Benachrichtigung sollte gleich erscheinen.' : 'Kein Test zugestellt. Aktiviere Push erneut.', { kind: r.sent ? 'info' : 'error' }); } catch { toast('Test fehlgeschlagen. Ist die Push-Funktion bereitgestellt?', { kind: 'error' }); } finally { setBusy(false); } }}><BellRing size={16} /> Test senden</button>
                  <button className="btn btn-ghost" disabled={busy} onClick={async () => { setBusy(true); await disablePushOnThisDevice().catch(() => undefined); setBusy(false); toast('Push auf diesem Gerät deaktiviert'); reload(); }}>Auf diesem Gerät deaktivieren</button>
                </>
              ) : (
                <button className="btn btn-primary" disabled={busy} onClick={enable}><BellRing size={16} /> Auf diesem Gerät aktivieren</button>
              )}
            </div>
            {isIos() && <p className="xs muted">Auf iPhone/iPad funktioniert das nur in der installierten Home-Bildschirm-App.</p>}
          </>
        )}
        {err && <p className="small muted">{err}</p>}
      </Section>

      {prefs && (
        <Section title="Für alle Geräte" id="n-acc">
          <label className="check"><input type="checkbox" checked={prefs.push_enabled} onChange={(e) => save({ push_enabled: e.target.checked })} /> Push-Benachrichtigungen für Erinnerungen senden</label>
          <label className="check"><input type="checkbox" checked={prefs.quiet_hours_enabled} disabled={!prefs.push_enabled} onChange={(e) => save({ quiet_hours_enabled: e.target.checked })} /> Ruhezeiten</label>
          {prefs.quiet_hours_enabled && (
            <div className="form-grid">
              <div className="field"><label htmlFor="q-start">Von</label><input id="q-start" type="time" className="input" value={prefs.quiet_start} onChange={(e) => e.target.value && save({ quiet_start: e.target.value })} /></div>
              <div className="field"><label htmlFor="q-end">Bis</label><input id="q-end" type="time" className="input" value={prefs.quiet_end} onChange={(e) => e.target.value && save({ quiet_end: e.target.value })} /></div>
            </div>
          )}
          <p className="xs muted">Während der Ruhezeit fällige Erinnerungen werden direkt danach zugestellt. Zeitzone: <span className="mono">{prefs.time_zone}</span>{prefs.time_zone !== deviceTimeZone() && <> · <button type="button" className="link-btn" onClick={() => save({ time_zone: deviceTimeZone() })}>auf {deviceTimeZone()} umstellen</button></>}. Die Uhrzeit einer Erinnerung bleibt bei Sommer-/Winterzeit gleich.</p>
        </Section>
      )}

      {subs && subs.length > 0 && (
        <Section title="Geräte mit Push" id="n-dev">
          <ul className="list-plain">
            {subs.map((x) => (
              <li key={x.id}>
                <label className="check" style={{ flex: 1, minWidth: 0 }}>
                  <input type="checkbox" checked={x.enabled} onChange={async (e) => { await setSubscriptionEnabled(x.id, e.target.checked).catch(() => toast('Konnte nicht gespeichert werden.', { kind: 'error' })); reload(); }} />
                  <span>{deviceName(x.device_id)}{x.device_id === thisDevice && x.endpoint === endpoint && <span className="badge badge-accent" style={{ marginLeft: 6 }}>Dieses Gerät</span>}<br /><span className="xs muted">Zuletzt zugestellt: {x.last_success_at ? new Intl.DateTimeFormat(s.locale, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(x.last_success_at)) : '–'}</span></span>
                </label>
                <button className="icon-btn" aria-label={`Push für ${deviceName(x.device_id)} entfernen`} onClick={async () => { await removeSubscription(x.id).catch(() => undefined); reload(); }}><Trash2 size={16} /></button>
              </li>
            ))}
          </ul>
        </Section>
      )}
    </>
  );
}

function LocalSection() {
  const s = useSettings();
  const toast = useToast();
  const [notif, setNotif] = useState(notificationSupport());
  return (
    <Section title="Während Aline geöffnet ist" id="n-local">
      {notif === 'unsupported' ? <p className="small muted">Dieser Browser unterstützt keine Benachrichtigungen.</p> : notif === 'denied' ? <p className="small muted">Benachrichtigungen sind in den Browser-Einstellungen für diese Seite blockiert.</p> : (
        <label className="check"><input type="checkbox" checked={s.notificationsEnabled && notif === 'granted'} onChange={async (e) => {
          if (!e.target.checked) return updateSettings({ notificationsEnabled: false });
          const r = await requestNotificationPermission();
          setNotif(r);
          if (r === 'granted') await updateSettings({ notificationsEnabled: true });
          else toast('Die Berechtigung wurde nicht erteilt.', { kind: 'error' });
        }} /> Systembenachrichtigung zeigen, wenn eine Erinnerung fällig wird</label>
      )}
      <p className="xs muted">Funktioniert in jedem Modus, auch ohne Konto — aber nur, solange Aline in einem Tab oder als App geöffnet ist.{isIos() && !isStandalone() ? ' Unter iOS nur in der installierten Home-Bildschirm-App.' : ''}</p>
    </Section>
  );
}
