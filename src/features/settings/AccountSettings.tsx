/**
 * Konto & Synchronisierung: optional account (Supabase), first connection with an explicit data
 * migration choice, sync status, devices, sign-out and account deletion.
 * Without an account Aline stays fully usable (guest mode).
 */
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { CloudUpload, Download, KeyRound, Laptop, LogOut, Mail, Pencil, RefreshCw, Trash2, UserRound, Merge, CloudDownload } from 'lucide-react';
import { db } from '../../db/db';
import { backupFileName, createBackup, markBackupDone } from '../../db/services/backup';
import { ensureDefaultCategories } from '../../db/services/finance';
import { useSettings } from '../../app/context';
import { Callout, Loading } from '../../ui/Basics';
import { useConfirm } from '../../ui/Dialog';
import { PromptDialog } from '../../ui/PromptDialog';
import { useToast } from '../../ui/Toast';
import { downloadFile } from './storage';
import { useAuth } from '../../cloud/auth';
import {
  authErrorText, deleteAccount, listDevices, relinkDevice, removeDevice, renameDevice, requestPasswordReset, resendConfirmation, sendLoginCode, signIn, signOut, signUp,
  updatePassword, verifyCode, type AccountUser, type DeviceRow,
} from '../../cloud/account';
import { runSync } from '../../sync/engine';
import { ApiError, isNetworkError } from '../../sync/errors';
import { patchConfig } from '../../sync/state';
import { assessInitial, replaceLocalWithServer, startMerge, startUpload, type InitialCase, type LocalSummary, type MergePlan } from '../../sync/initial';
import { effectiveStatus, StatusIcon, STATUS_LABEL, useSyncInfo, type SyncInfo } from '../../sync/useSync';
import { ConflictList } from './SyncConflicts';
import ConnectedApps, { DeviceRemoveControl } from './ConnectedApps';

function Section({ title, children, id, actions }: { title: string; children: ReactNode; id: string; actions?: ReactNode }) {
  return (
    <section className="card stack" aria-labelledby={id}>
      <div className="card-head" style={{ marginBottom: 0 }}><h2 id={id} style={{ fontSize: 16 }}>{title}</h2>{actions}</div>
      {children}
    </section>
  );
}

const fmtTime = (locale: string, t: number | string | null | undefined) => (t ? new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(t)) : '–');

function syncErrorText(e: unknown): string {
  if (isNetworkError(e)) return 'Der Cloud-Dienst ist nicht erreichbar. Prüfe die Verbindung.';
  if (e instanceof ApiError) {
    if (e.status === 401) return 'Die Anmeldung ist abgelaufen. Bitte melde dich erneut an.';
    if (e.code === 'revoked') return 'Dieses Gerät wurde aus dem Konto entfernt. Verbinde es erneut.';
    if (e.code === 'no-server') return 'Die Cloud-Datenbank ist noch nicht eingerichtet (Migrationen fehlen).';
  }
  return authErrorText(e);
}

export default function AccountSettings() {
  const auth = useAuth();
  const info = useSyncInfo();
  useEffect(() => auth.ensureLoaded(), [auth]);

  if (!auth.available) return <GuestOnly />;
  if (!auth.ready || !info) return <Loading />;
  if (auth.recovery && auth.user) return <SetNewPassword onDone={auth.clearRecovery} />;
  if (!auth.user) {
    return (
      <div className="stack-lg">
        {info.config.enabled && info.config.status === 'auth-required' && (
          <Callout kind="warn">Deine Anmeldung ist abgelaufen. Melde dich mit <strong>{info.config.serverName || 'deinem Konto'}</strong> erneut an — {info.pending ? `${info.pending} noch nicht übertragene Änderungen bleiben erhalten und` : 'deine lokalen Daten bleiben erhalten und'} werden danach synchronisiert.</Callout>
        )}
        <SignIn />
        <GuestInfo />
      </div>
    );
  }
  return (
    <div className="stack-lg">
      {auth.linkError && <Callout kind="error">{auth.linkError} <button className="btn btn-sm" onClick={auth.retryLink}>Erneut versuchen</button></Callout>}
      {info.config.enabled && !info.config.initialDone ? <InitialTransfer user={auth.user} /> : info.config.enabled ? <Connected info={info} user={auth.user} /> : !auth.linkError && <Loading />}
      <AccountActions user={auth.user} info={info} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Guest mode
// ---------------------------------------------------------------------------

function GuestOnly() {
  return (
    <div className="stack-lg">
      <Section title="Konto & Synchronisierung" id="ac-none">
        <span className="status-pill muted"><StatusIcon status="local-only" /> {STATUS_LABEL['local-only']}</span>
        <p className="small">Diese Installation von Aline ist ohne Cloud-Konto eingerichtet. Alles funktioniert lokal und offline; deine Daten bleiben in diesem Browser.</p>
        <p className="small muted">Für die Synchronisierung zwischen Geräten muss beim Bereitstellen ein Supabase-Projekt hinterlegt werden (siehe DEPLOYMENT.md). Bis dahin überträgst du Daten mit <Link to="/settings/backup">Sicherung & Daten</Link>.</p>
      </Section>
    </div>
  );
}

function GuestInfo() {
  return (
    <Section title="Ohne Konto weiterarbeiten" id="ac-guest">
      <ul className="small stack-sm" style={{ margin: 0, paddingLeft: 18 }}>
        <li>Ein Konto ist freiwillig. Ohne Konto bleibt alles lokal in diesem Browser und funktioniert auch offline.</li>
        <li>Mit Konto werden deine Daten automatisch zwischen Handy, Tablet und Computer synchronisiert. Jedes Gerät behält eine vollständige Offline-Kopie.</li>
        <li>Du kannst jederzeit alles exportieren — mit und ohne Konto (<Link to="/settings/backup">Sicherung & Daten</Link>).</li>
        <li>Die Cloud speichert Inhalte verschlüsselt übertragen (TLS), aber ohne Ende-zu-Ende-Verschlüsselung; jeder Zugriff ist auf dein eigenes Konto beschränkt.</li>
      </ul>
    </Section>
  );
}

// ---------------------------------------------------------------------------
// Sign in / sign up / code / reset
// ---------------------------------------------------------------------------

type Mode = 'signin' | 'signup' | 'code' | 'reset';

function SignIn() {
  const toast = useToast();
  const [mode, setMode] = useState<Mode>('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  /** An e-mail with a link and a code was sent; `type` is how to verify the code. */
  const [sent, setSent] = useState<null | { type: 'email' | 'recovery' | 'signup' }>(null);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setErr(null);
    try {
      await fn();
    } catch (e) {
      setErr(authErrorText(e));
    } finally {
      setBusy(false);
    }
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const mail = email.trim();
    if (sent) {
      return run(async () => {
        await verifyCode(mail, code, sent.type);
        if (sent.type !== 'recovery') toast('Angemeldet');
      });
    }
    if (mode === 'signin') return run(() => signIn(mail, password));
    if (mode === 'signup') {
      return run(async () => {
        const r = await signUp(mail, password);
        if (r === 'confirm-email') setSent({ type: 'signup' });
      });
    }
    if (mode === 'code') return run(async () => { await sendLoginCode(mail); setSent({ type: 'email' }); });
    return run(async () => { await requestPasswordReset(mail); setSent({ type: 'recovery' }); });
  };

  const switchMode = (m: Mode) => {
    setMode(m);
    setErr(null);
    setSent(null);
    setCode('');
  };

  const sentText = sent?.type === 'signup'
    ? 'Wir haben dir eine Bestätigungs-E-Mail geschickt.'
    : sent?.type === 'recovery'
      ? 'Wir haben dir eine E-Mail zum Zurücksetzen des Passworts geschickt.'
      : 'Wir haben dir eine E-Mail mit einem Anmeldecode geschickt.';

  return (
    <Section title="Konto" id="ac-auth">
      <p className="small">Melde dich an, um deine Daten automatisch zwischen deinen Geräten zu synchronisieren.</p>
      <div className="segmented segmented-fill" role="tablist" aria-label="Anmeldeart">
        {([['signin', 'Anmelden'], ['signup', 'Registrieren'], ['code', 'E-Mail-Code']] as [Mode, string][]).map(([m, l]) => (
          <button key={m} type="button" role="tab" aria-selected={mode === m} aria-pressed={mode === m} onClick={() => switchMode(m)}>{l}</button>
        ))}
      </div>
      <form className="stack auth-form" onSubmit={submit} noValidate={false}>
        <div className="field">
          <label htmlFor="ac-mail">E-Mail-Adresse</label>
          <input id="ac-mail" className="input" type="email" inputMode="email" autoComplete="email" autoCapitalize="none" spellCheck={false} required value={email} disabled={!!sent} onChange={(e) => setEmail(e.target.value)} />
        </div>
        {!sent && (mode === 'signin' || mode === 'signup') && (
          <div className="field">
            <label htmlFor="ac-pw">Passwort</label>
            <input id="ac-pw" className="input" type="password" autoComplete={mode === 'signup' ? 'new-password' : 'current-password'} required minLength={mode === 'signup' ? 8 : undefined} value={password} onChange={(e) => setPassword(e.target.value)} />
            {mode === 'signup' && <span className="hint">Mindestens 8 Zeichen, mit Buchstaben und Ziffern.</span>}
          </div>
        )}
        {sent && (
          <>
            <Callout kind="info" icon={<Mail size={16} />}>{sentText} Öffne den Link <strong>in diesem Browser</strong> oder gib den Code aus der E-Mail hier ein. Auf dem iPhone mit installierter App ist der Code der zuverlässige Weg.</Callout>
            <div className="field">
              <label htmlFor="ac-code">Code aus der E-Mail</label>
              <input id="ac-code" className="input mono" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9 ]{6,12}" required value={code} onChange={(e) => setCode(e.target.value)} />
            </div>
          </>
        )}
        {err && <Callout kind="error">{err}</Callout>}
        <div className="row-wrap">
          <button className="btn btn-primary" type="submit" disabled={busy || !email.trim() || (sent ? code.replace(/\s/g, '').length < 6 : (mode === 'signin' || mode === 'signup') && !password)}>
            {busy ? 'Bitte warten …' : sent ? 'Code bestätigen' : mode === 'signin' ? 'Anmelden' : mode === 'signup' ? 'Konto erstellen' : mode === 'code' ? 'Code senden' : 'Link zum Zurücksetzen senden'}
          </button>
          {sent && <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => run(async () => {
            const mail = email.trim();
            if (sent.type === 'signup') await resendConfirmation(mail);
            else if (sent.type === 'recovery') await requestPasswordReset(mail);
            else await sendLoginCode(mail);
            toast('E-Mail erneut gesendet');
          })}>Erneut senden</button>}
          {sent && <button type="button" className="btn btn-ghost" onClick={() => switchMode(mode)}>Andere E-Mail-Adresse</button>}
          {!sent && mode === 'signin' && <button type="button" className="btn btn-ghost" onClick={() => switchMode('reset')}>Passwort vergessen?</button>}
        </div>
      </form>
    </Section>
  );
}

function SetNewPassword({ onDone }: { onDone: () => void }) {
  const toast = useToast();
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  return (
    <Section title="Neues Passwort festlegen" id="ac-newpw">
      <form className="stack auth-form" onSubmit={async (e) => {
        e.preventDefault();
        if (pw !== pw2) return setErr('Die beiden Passwörter stimmen nicht überein.');
        setBusy(true);
        setErr(null);
        try {
          await updatePassword(pw);
          toast('Passwort geändert');
          onDone();
        } catch (x) {
          setErr(authErrorText(x));
        } finally {
          setBusy(false);
        }
      }}>
        <div className="field"><label htmlFor="np1">Neues Passwort</label><input id="np1" className="input" type="password" autoComplete="new-password" minLength={8} required value={pw} onChange={(e) => setPw(e.target.value)} /><span className="hint">Mindestens 8 Zeichen, mit Buchstaben und Ziffern.</span></div>
        <div className="field"><label htmlFor="np2">Wiederholen</label><input id="np2" className="input" type="password" autoComplete="new-password" required value={pw2} onChange={(e) => setPw2(e.target.value)} /></div>
        {err && <Callout kind="error">{err}</Callout>}
        <div className="row-wrap"><button className="btn btn-primary" type="submit" disabled={busy || pw.length < 8}>Passwort speichern</button><button type="button" className="btn btn-ghost" onClick={onDone}>Abbrechen</button></div>
      </form>
    </Section>
  );
}

// ---------------------------------------------------------------------------
// First connection: data migration
// ---------------------------------------------------------------------------

function summaryText(l: LocalSummary): string {
  const c = l.counts;
  const parts = [
    c.tasks ? `${c.tasks} Aufgaben` : null,
    c.habits ? `${c.habits} Gewohnheiten` : null,
    c.notes ? `${c.notes} Notizen` : null,
    c.transactions ? `${c.transactions} Buchungen` : null,
    c.reminders ? `${c.reminders} Erinnerungen` : null,
  ].filter(Boolean);
  return parts.length ? parts.join(', ') : l.total ? 'nur Startdaten (Kategorien, Vorlagen)' : 'leer';
}

function InitialTransfer({ user }: { user: AccountUser }) {
  const toast = useToast();
  const confirm = useConfirm();
  const [a, setA] = useState<{ kind: InitialCase; local: LocalSummary; server: { entityCount: number } } | null>(null);
  const [plan, setPlan] = useState<MergePlan | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [exported, setExported] = useState(false);

  const load = useCallback(() => {
    setErr(null);
    setPlan(null);
    assessInitial()
      .then(async (r) => {
        setA(r);
        if (r.kind === 'both-have-data') setPlan(await startMerge(true));
      })
      .catch((e) => setErr(syncErrorText(e)));
  }, []);
  useEffect(load, [load]);

  const finish = async (work: () => Promise<unknown>, done: string) => {
    setBusy(true);
    try {
      await work();
      await runSync(true);
      if (!(await db.categories.count())) await ensureDefaultCategories();
      toast(done);
    } catch (e) {
      setErr(syncErrorText(e));
    } finally {
      setBusy(false);
    }
  };

  const exportBackup = async () => {
    const b = await createBackup();
    downloadFile(backupFileName(), JSON.stringify(b, null, 1), 'application/json');
    await markBackupDone();
    setExported(true);
    toast('Sicherung exportiert');
  };

  return (
    <Section title="Daten mit deinem Konto verbinden" id="ac-init">
      <p className="small">Angemeldet als <strong>{user.email}</strong>. Bevor synchronisiert wird, entscheidest du, wie die Daten auf diesem Gerät und im Konto zusammenkommen. Nichts wird ohne deine Bestätigung ersetzt oder gelöscht.</p>
      {err && <><Callout kind="error">{err}</Callout><button className="btn" style={{ alignSelf: 'flex-start' }} onClick={load}>Erneut versuchen</button></>}
      {!a && !err && <p className="small muted" role="status">Prüfe Datenbestände …</p>}
      {a && (
        <>
          <dl className="kv">
            <dt>Dieses Gerät</dt><dd>{summaryText(a.local)}</dd>
            <dt>Konto</dt><dd>{a.server.entityCount ? `${a.server.entityCount} Einträge` : 'noch leer'}</dd>
          </dl>
          {a.kind === 'both-empty' && <button className="btn btn-primary" style={{ alignSelf: 'flex-start' }} disabled={busy} onClick={() => finish(() => patchConfig({ initialDone: true }), 'Synchronisierung aktiv')}>Synchronisierung starten</button>}
          {a.kind === 'upload' && (
            <>
              <p className="small">Dein Konto ist noch leer. Die Daten dieses Geräts werden hochgeladen — alle Einträge und Verknüpfungen behalten ihre Kennungen und Erstellungsdaten.</p>
              <div className="row-wrap">
                <button className="btn btn-primary" disabled={busy} onClick={() => finish(startUpload, 'Daten werden ins Konto übertragen')}><CloudUpload size={16} /> Daten ins Konto übernehmen</button>
                <button className="btn" disabled={busy} onClick={exportBackup}><Download size={16} /> Vorher Sicherung exportieren</button>
              </div>
            </>
          )}
          {a.kind === 'download' && (
            <>
              <p className="small">Dein Konto enthält bereits Daten, dieses Gerät noch keine eigenen. Die Kontodaten werden geladen und ersetzen nur die Startdaten (Standardkategorien, Vorlagen). Danach ist alles auch offline verfügbar.</p>
              <button className="btn btn-primary" style={{ alignSelf: 'flex-start' }} disabled={busy} onClick={() => finish(replaceLocalWithServer, 'Daten aus dem Konto geladen')}><CloudDownload size={16} /> Kontodaten laden</button>
            </>
          )}
          {a.kind === 'both-have-data' && (
            <div className="stack migration-options">
              <p className="small">Sowohl dieses Gerät als auch dein Konto enthalten eigene Daten. Wähle:</p>
              <div className="option-card">
                <div className="stack-sm">
                  <strong><Merge size={16} aria-hidden /> Zusammenführen (empfohlen)</strong>
                  <p className="small muted">Alles von diesem Gerät kommt ins Konto, alles aus dem Konto auf dieses Gerät. Einträge werden über ihre Kennung zugeordnet, deshalb entstehen keine Duplikate. Wurde derselbe Eintrag auf beiden Seiten unterschiedlich geändert, bleiben beide Fassungen erhalten und du entscheidest unter „Konflikte“.</p>
                  {plan && <p className="xs muted">Vorschau: {plan.upload} neu hochladen · {plan.download} neu herunterladen · {plan.identical} bereits identisch · {plan.differing} unterschiedlich (→ Konflikt){plan.duplicates ? ` · ${plan.duplicates} doppelte Vorlagen zusammengelegt` : ''}. Kontoweite Einstellungen (Design, Währung …) kommen aus dem Konto.</p>}
                </div>
                <button className="btn btn-primary" disabled={busy || !plan} onClick={() => finish(() => startMerge(false), 'Daten werden zusammengeführt')}>Zusammenführen</button>
              </div>
              <div className="option-card">
                <div className="stack-sm">
                  <strong><CloudDownload size={16} aria-hidden /> Nur die Kontodaten verwenden</strong>
                  <p className="small muted">Die Daten dieses Geräts werden <strong>nicht</strong> übernommen, sondern durch die Kontodaten ersetzt. Exportiere vorher eine Sicherung, damit nichts verloren geht.</p>
                </div>
                <button className="btn btn-danger" disabled={busy || !exported} title={exported ? undefined : 'Zuerst eine Sicherung exportieren'} onClick={async () => {
                  if (await confirm({ title: 'Lokale Daten durch Kontodaten ersetzen?', body: 'Aufgaben, Gewohnheiten, Notizen und Finanzen auf diesem Gerät werden durch den Stand deines Kontos ersetzt. Deine exportierte Sicherung bleibt erhalten und kann später wieder importiert werden.', confirmLabel: 'Ersetzen', danger: true, requireText: 'ERSETZEN' })) await finish(replaceLocalWithServer, 'Kontodaten übernommen');
                }}>Kontodaten verwenden</button>
              </div>
              <div className="option-card">
                <div className="stack-sm">
                  <strong><Download size={16} aria-hidden /> Sicherung exportieren</strong>
                  <p className="small muted">Speichert alle Daten dieses Geräts als JSON-Datei — unabhängig von deiner Wahl jederzeit empfehlenswert.{exported ? ' ✓ Exportiert.' : ''}</p>
                </div>
                <button className="btn" disabled={busy} onClick={exportBackup}>Exportieren</button>
              </div>
            </div>
          )}
          <p className="xs muted">Du kannst die Entscheidung aufschieben: Bis dahin arbeitet dieses Gerät lokal weiter, es wird nichts übertragen.</p>
        </>
      )}
    </Section>
  );
}

// ---------------------------------------------------------------------------
// Connected
// ---------------------------------------------------------------------------

function TransferProgress({ info }: { info: SyncInfo }) {
  const total = info.config.transferTotal ?? 0;
  if (!total || info.pending === 0) return null;
  const done = Math.max(0, total - info.pending);
  return (
    <div className="stack-sm" role="status" aria-live="polite">
      <span className="small">Erstübertragung: {done} von {total} Einträgen</span>
      <progress max={total} value={done} style={{ width: '100%' }} aria-label="Fortschritt der Erstübertragung" />
    </div>
  );
}

function Connected({ info, user }: { info: SyncInfo; user: AccountUser }) {
  const s = useSettings();
  const toast = useToast();
  const confirm = useConfirm();
  const st = effectiveStatus(info);
  const c = info.config;
  const [devices, setDevices] = useState<DeviceRow[] | null>(null);
  const [grantClientIds, setGrantClientIds] = useState<ReadonlySet<string> | null>(null);
  const [devErr, setDevErr] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<DeviceRow | null>(null);
  const [diag, setDiag] = useState(false);

  const loadDevices = useCallback(() => {
    listDevices().then((d) => { setDevices(d); setDevErr(null); }).catch((e) => setDevErr(syncErrorText(e)));
  }, []);
  useEffect(loadDevices, [loadDevices, c.lastSuccessAt]);

  const tone = st === 'up-to-date' ? 'ok' : ['conflicts', 'revoked', 'auth-required', 'incompatible', 'error', 'unreachable'].includes(st) ? 'warn' : 'muted';

  return (
    <>
      <Section title="Synchronisierung" id="ac-sync" actions={<button className="btn btn-sm" disabled={st === 'syncing'} onClick={() => void runSync(true)}><RefreshCw size={14} /> Jetzt synchronisieren</button>}>
        <span className={`status-pill ${tone}`} role="status"><StatusIcon status={st} /> {st === 'pending' ? `${info.pending} ${info.pending === 1 ? 'Änderung wartet' : 'Änderungen warten'}` : STATUS_LABEL[st]}</span>
        {c.lastError && st !== 'up-to-date' && <p className="small muted" style={{ marginTop: -8 }}>{c.lastError}</p>}
        <TransferProgress info={info} />
        {st === 'revoked' && (
          <Callout kind="warn">Dieses Gerät wurde auf einem anderen Gerät aus deinem Konto entfernt. Deine lokalen Daten sind unverändert. <button className="btn btn-sm" onClick={async () => { await relinkDevice(user); toast('Gerät wird neu verbunden'); }}>Erneut verbinden</button></Callout>
        )}
        <dl className="kv">
          <dt>Konto</dt><dd>{user.email}</dd>
          <dt>Dieses Gerät</dt><dd>{c.deviceName || '–'}</dd>
          <dt>Zuletzt erfolgreich</dt><dd>{fmtTime(s.locale, c.lastSuccessAt)}</dd>
          <dt>Ausstehend</dt><dd>{info.pending === 0 ? 'keine Änderungen' : `${info.pending} ${info.pending === 1 ? 'Änderung' : 'Änderungen'}`}</dd>
          <dt>Konflikte</dt><dd>{info.conflicts || 'keine'}</dd>
        </dl>
        <p className="xs muted">Änderungen werden sofort lokal gespeichert und im Hintergrund übertragen. Andere Geräte erhalten sie automatisch, sobald sie online sind — ohne neu zu laden.</p>
        <button className="btn btn-ghost" style={{ alignSelf: 'flex-start' }} onClick={() => setDiag((x) => !x)} aria-expanded={diag}>Diagnose {diag ? 'ausblenden' : 'anzeigen'}</button>
        {diag && (
          <dl className="kv xs">
            <dt>Status (intern)</dt><dd className="mono">{c.status}</dd>
            <dt>Cursor</dt><dd className="mono">{c.cursor}</dd>
            <dt>Letzter Versuch</dt><dd>{fmtTime(s.locale, c.lastAttemptAt)}</dd>
            <dt>Verbunden seit</dt><dd>{fmtTime(s.locale, c.pairedAt)}</dd>
            <dt>Geräte-ID</dt><dd className="mono">{c.deviceId ?? '–'}</dd>
            <dt>Abgelehnte Änderungen</dt><dd>{info.rejected}</dd>
            <dt>Online (Browser)</dt><dd>{navigator.onLine ? 'ja' : 'nein'}</dd>
          </dl>
        )}
      </Section>

      {info.conflicts > 0 && <ConflictList />}

      <Section title="Geräte" id="ac-dev">
        {devErr && <p className="small muted">{devErr}</p>}
        {!devices && !devErr && <p className="small muted">Lade Geräte …</p>}
        {devices && (
          <ul className="list-plain">
            {devices.map((d) => {
              const current = d.id === c.deviceId;
              return (
                <li key={d.id}>
                  <div className="row" style={{ alignItems: 'flex-start', gap: 12, minWidth: 0 }}>
                    <Laptop size={18} style={{ flex: 'none', marginTop: 2 }} aria-hidden />
                    <div className="stack-sm" style={{ gap: 2, minWidth: 0 }}>
                      <strong>{d.name} {current && <span className="badge badge-accent">Dieses Gerät</span>}</strong>
                      <span className="xs muted">Hinzugefügt {fmtTime(s.locale, d.created_at)} · letzte Synchronisierung {fmtTime(s.locale, d.last_sync_at)}</span>
                    </div>
                  </div>
                  <div className="row">
                    <button className="icon-btn" onClick={() => setRenaming(d)} aria-label={`${d.name} umbenennen`}><Pencil size={16} /></button>
                    {!current && <DeviceRemoveControl name={d.name} oauthClientId={d.oauthClientId} grantClientIds={grantClientIds} onRemove={async () => {
                      const ok = await confirm({ title: `„${d.name}“ entfernen?`, body: 'Das Gerät kann danach nicht mehr synchronisieren und erhält keine Push-Benachrichtigungen mehr. Bereits darauf gespeicherte Daten werden nicht gelöscht (keine Fernlöschung). Wer dort angemeldet ist, kann es erneut verbinden — ändere bei Verdacht dein Passwort.', confirmLabel: 'Entfernen', danger: true });
                      if (!ok) return;
                      try {
                        await removeDevice(d.id);
                        toast('Gerät entfernt');
                        loadDevices();
                      } catch (e) {
                        toast(syncErrorText(e), { kind: 'error' });
                      }
                    }} />}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
        <p className="xs muted">Ein weiteres Gerät fügst du hinzu, indem du Aline dort öffnest und dich mit demselben Konto anmeldest.</p>
      </Section>
      <ConnectedApps onChanged={loadDevices} onGrants={setGrantClientIds} />
      <PromptDialog open={!!renaming} title="Gerät umbenennen" label="Gerätename" initial={renaming?.name ?? ''} onClose={() => setRenaming(null)} onSubmit={async (v) => {
        if (!renaming) return;
        try {
          await renameDevice(renaming.id, v);
          loadDevices();
        } catch (e) {
          toast(syncErrorText(e), { kind: 'error' });
        }
      }} />
    </>
  );
}

// ---------------------------------------------------------------------------
// Account: password, sign out, delete
// ---------------------------------------------------------------------------

function AccountActions({ user, info }: { user: AccountUser; info: SyncInfo }) {
  const toast = useToast();
  const confirm = useConfirm();
  const [changing, setChanging] = useState(false);
  const [busy, setBusy] = useState(false);

  const exportFirst = async () => {
    const b = await createBackup();
    downloadFile(backupFileName(), JSON.stringify(b, null, 1), 'application/json');
    await markBackupDone();
  };

  return (
    <Section title="Konto verwalten" id="ac-manage">
      <div className="row" style={{ gap: 10 }}><UserRound size={18} aria-hidden /><span className="small">{user.email}</span></div>
      {changing ? <SetNewPassword onDone={() => setChanging(false)} /> : (
        <div className="row-wrap">
          <button className="btn" onClick={() => setChanging(true)}><KeyRound size={16} /> Passwort ändern</button>
          <button className="btn" disabled={busy} onClick={async () => {
            const pending = info.pending;
            const ok = await confirm({
              title: 'Auf diesem Gerät abmelden?',
              body: `Die Synchronisierung auf diesem Gerät endet, Push-Benachrichtigungen für dieses Gerät werden abgeschaltet. Deine lokalen Daten bleiben auf diesem Gerät erhalten.${pending ? ` Es werden zuerst ${pending} ausstehende Änderungen übertragen, falls eine Verbindung besteht.` : ''}`,
              confirmLabel: 'Abmelden',
            });
            if (!ok) return;
            setBusy(true);
            try {
              await signOut();
              toast('Abgemeldet. Lokale Daten sind erhalten.');
            } catch (e) {
              toast(authErrorText(e), { kind: 'error' });
            } finally {
              setBusy(false);
            }
          }}><LogOut size={16} /> Abmelden</button>
          <button className="btn btn-ghost" disabled={busy} onClick={async () => {
            const ok = await confirm({
              title: 'Abmelden und lokale Daten entfernen?',
              body: 'Für geteilte Computer: Nach dem Abmelden werden alle Aline-Daten in diesem Browser gelöscht. Im Konto bleiben sie erhalten. Noch nicht übertragene Änderungen gehen verloren, wenn keine Verbindung besteht.',
              confirmLabel: 'Abmelden und entfernen',
              danger: true,
              requireText: 'ENTFERNEN',
            });
            if (!ok) return;
            setBusy(true);
            try {
              await signOut({ wipeLocal: true });
              window.location.assign('/');
            } catch (e) {
              toast(authErrorText(e), { kind: 'error' });
              setBusy(false);
            }
          }}>Abmelden und Daten von diesem Gerät entfernen</button>
        </div>
      )}
      <details className="danger-zone">
        <summary className="small">Konto löschen</summary>
        <div className="stack" style={{ marginTop: 12 }}>
          <p className="small">Löscht dein Konto und <strong>alle Daten in der Cloud</strong> (Einträge, Geräte, Push-Anmeldungen) endgültig. Die Daten auf diesem Gerät bleiben erhalten und Aline läuft danach ohne Konto weiter. Exportiere vorher eine Sicherung, wenn du die Daten behalten möchtest.</p>
          <div className="row-wrap">
            <button className="btn" onClick={async () => { await exportFirst(); toast('Sicherung exportiert'); }}><Download size={16} /> Sicherung exportieren</button>
            <button className="btn btn-danger" disabled={busy} onClick={async () => {
              const ok = await confirm({ title: 'Konto endgültig löschen?', body: `Das Konto ${user.email} und alle zugehörigen Cloud-Daten werden gelöscht. Das kann nicht rückgängig gemacht werden.`, confirmLabel: 'Konto löschen', danger: true, requireText: 'KONTO LÖSCHEN' });
              if (!ok) return;
              setBusy(true);
              try {
                await deleteAccount();
                toast('Konto gelöscht. Deine lokalen Daten sind erhalten.');
              } catch (e) {
                toast(`Das Konto konnte nicht gelöscht werden. ${authErrorText(e)}`, { kind: 'error' });
              } finally {
                setBusy(false);
              }
            }}><Trash2 size={16} /> Konto löschen</button>
          </div>
        </div>
      </details>
    </Section>
  );
}
