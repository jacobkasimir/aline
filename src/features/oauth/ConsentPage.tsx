/** Zustimmungsseite für OAuth-Apps (z. B. Claude als MCP-Connector). Supabase leitet hierher weiter. */
import { lazy, Suspense, useEffect, useState } from 'react';
import { Callout, Loading } from '../../ui/Basics';
import { useAuth } from '../../cloud/auth';
import { approveConsent, denyConsent, getConsent, type ConsentDetails } from '../../cloud/oauth';

const AccountSettings = lazy(() => import('../settings/AccountSettings'));

const PERMISSIONS = 'Notizen, Aufgaben, Projekte und Habits lesen, anlegen, ändern und löschen. Buchungen nur anlegen, nicht lesen.';

export default function ConsentPage() {
  const auth = useAuth();
  const authorizationId = new URLSearchParams(location.search).get('authorization_id');
  const signedIn = !!auth.user;
  const [details, setDetails] = useState<Extract<ConsentDetails, { kind: 'consent' }> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => auth.ensureLoaded(), [auth]);

  useEffect(() => {
    if (!authorizationId || !signedIn) return;
    let cancelled = false;
    getConsent(authorizationId).then(
      (r) => {
        if (cancelled) return;
        if (r.kind === 'redirect') location.assign(r.url);
        else setDetails(r);
      },
      () => { if (!cancelled) setError('Die Anfrage konnte nicht geladen werden. Sie ist möglicherweise abgelaufen — starte die Verbindung in der App erneut.'); },
    );
    return () => { cancelled = true; };
  }, [authorizationId, signedIn]);

  const decide = async (fn: (id: string) => Promise<string>) => {
    if (!authorizationId) return;
    setBusy(true);
    setError(null);
    try {
      location.assign(await fn(authorizationId));
    } catch {
      setError('Das hat nicht geklappt. Bitte versuche es erneut.');
      setBusy(false);
    }
  };

  if (!authorizationId) return <div className="page page-narrow"><Callout kind="error">Ungültiger Link. Starte die Verbindung noch einmal in der App, die Zugriff möchte.</Callout></div>;
  if (!auth.available) return <div className="page page-narrow"><Callout kind="error">Die Cloud-Anbindung ist in dieser Version nicht eingerichtet.</Callout></div>;
  if (!auth.ready) return <div className="page page-narrow"><Loading /></div>;
  if (!auth.user) {
    return (
      <div className="page page-narrow stack-lg">
        <Callout kind="info">Melde dich bei Aline an, um den Zugriff für eine App zu erlauben.</Callout>
        <Suspense fallback={<Loading />}><AccountSettings /></Suspense>
      </div>
    );
  }
  if (!details) return <div className="page page-narrow">{error ? <Callout kind="error">{error}</Callout> : <Loading />}</div>;
  return (
    <div className="page page-narrow">
      <section className="card stack">
        <h1 style={{ fontSize: 22 }}>Zugriff erlauben?</h1>
        <p><strong>{details.clientName}</strong> möchte auf dein Aline-Konto ({auth.user.email}) zugreifen.</p>
        <p className="small muted">Weiterleitung an: <strong className="mono">{details.redirectHost}</strong></p>
        <p>{PERMISSIONS}</p>
        <p className="small muted">Du kannst den Zugriff jederzeit in den Konto-Einstellungen wieder entziehen.</p>
        {error && <Callout kind="error">{error}</Callout>}
        <div className="row">
          <button className="btn btn-primary" disabled={busy} onClick={() => decide(approveConsent)}>Erlauben</button>
          <button className="btn" disabled={busy} onClick={() => decide(denyConsent)}>Ablehnen</button>
        </div>
      </section>
    </div>
  );
}
