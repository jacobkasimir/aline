import { haptic } from '../../app/haptics';
import { Fragment, Suspense, lazy, useEffect, useRef, useState } from 'react';
import { Link, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import { Download, HardDrive, Upload, Smartphone, ShieldAlert } from 'lucide-react';
import { db } from '../../db/db';
import type { Accent, NavSection, ThemePref } from '../../db/types';
import { updateSettings } from '../../db/services/settings';
import { backupFileName, createBackup, markBackupDone, mergeBackup, planMergeImport, resetAllData, restoreBackup, SYNC_ACTIVE_MESSAGE, type MergeImportPlan, type ValidationReport } from '../../db/services/backup';
import { loadDemoData, removeDemoData } from '../../db/services/starter';
import { updateProject } from '../../db/services/tasks';
import { updateGroup, updateHabit } from '../../db/services/habits';
import { updateFolder, updateNoteMeta } from '../../db/services/notes';
import { updateCategory } from '../../db/services/finance';
import { SUPPORTED_CURRENCIES } from '../../domain/money';
import { useSettings, useToday } from '../../app/context';
import { Callout, PageHeader } from '../../ui/Basics';
import { Dialog, useConfirm } from '../../ui/Dialog';
import { useToast } from '../../ui/Toast';
import { NAV, NAV_ORDER } from '../../app/nav';
import { isIos, isStandalone } from '../../app/notifications';
import { canPromptInstall, onInstallAvailabilityChange, promptInstall } from '../../app/install';
import { exportVault, vaultFileName, planImport, applyMarkdownImport, type ImportPlan } from '../../db/services/vault';
import { downloadFile, formatBytes, requestPersistence, storageStatus, type StorageStatus } from './storage';
import { weekdayNames } from '../../domain/dates';
import { t } from '../../i18n/de';

const TABS = [
  { path: '/settings', label: 'Allgemein' },
  { path: '/settings/account', label: 'Konto & Synchronisierung' },
  { path: '/settings/notifications', label: 'Benachrichtigungen' },
  { path: '/settings/backup', label: 'Sicherung & Daten' },
  { path: '/settings/archive', label: 'Archiv' },
];

/** Readable names for backup contents. */
const TABLE_LABEL: Record<string, string> = {
  settings: 'Einstellungen', days: 'Tagesplanung', projects: 'Projekte', tasks: 'Aufgaben', taskSeries: 'Aufgabenserien', reminders: 'Erinnerungen',
  habitGroups: 'Gewohnheitsgruppen', habits: 'Gewohnheiten', habitLogs: 'Gewohnheitseinträge', noteFolders: 'Notizordner', notes: 'Notizen',
  noteTemplates: 'Notizvorlagen', noteRevisions: 'Notizversionen', noteAttachments: 'Bilder & Skizzen', categories: 'Kategorien',
  transactions: 'Buchungen', recurring: 'Wiederkehrende Zahlungen', planned: 'Geplante Zahlungen', budgets: 'Budgets', links: 'Verknüpfungen',
};

const AccountSettings = lazy(() => import('./AccountSettings'));
const NotificationSettings = lazy(() => import('./NotificationSettings'));

export default function SettingsPage() {
  const { pathname } = useLocation();
  return (
    <div className="page settings-page">
      <PageHeader title={t.nav.settings} />
      <div className="settings-layout">
        <nav className="tabs" aria-label="Einstellungsbereiche">{TABS.map((x) => <Link key={x.path} to={x.path} aria-current={pathname === x.path ? 'page' : undefined}>{x.label}</Link>)}</nav>
        <div className="settings-body">
          <Routes>
            <Route index element={<General />} />
            <Route path="account" element={<Suspense fallback={null}><AccountSettings /></Suspense>} />
            <Route path="sync" element={<Navigate to="/settings/account" replace />} />
            <Route path="notifications" element={<Suspense fallback={null}><NotificationSettings /></Suspense>} />
            <Route path="backup" element={<BackupCenter />} />
            <Route path="archive" element={<ArchiveView />} />
          </Routes>
        </div>
      </div>
    </div>
  );
}

function Section({ title, children, id }: { title: string; children: React.ReactNode; id: string }) {
  return <section className="card stack" aria-labelledby={id}><h2 id={id} className="card-title">{title}</h2>{children}</section>;
}

function General() {
  const s = useSettings();
  const today = useToday();
  const toast = useToast();
  const confirm = useConfirm();
  const [installable, setInstallable] = useState(canPromptInstall());
  useEffect(() => onInstallAvailabilityChange(() => setInstallable(canPromptInstall())), []);
  const [name, setName] = useState(s.displayName);
  const toggleNav = (k: NavSection) => {
    const cur = s.mobileNav;
    if (cur.includes(k)) void updateSettings({ mobileNav: cur.filter((x) => x !== k) });
    else if (cur.length < 4) void updateSettings({ mobileNav: [...cur, k] });
    else toast('Maximal vier Bereiche plus „Mehr“.');
  };
  return (
    <div className="stack-lg">
      <Section title="Profil" id="s-prof">
        <div className="field"><label htmlFor="s-name">Anzeigename (für die Begrüßung)</label><input id="s-name" className="input" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} onBlur={() => name !== s.displayName && updateSettings({ displayName: name.trim() })} /></div>
      </Section>
      <Section title="Darstellung" id="s-look">
        <div className="field"><span className="label">Design</span><div className="segmented" role="group" aria-label="Design">{(['system', 'light', 'dark'] as ThemePref[]).map((th) => <button key={th} type="button" aria-pressed={s.theme === th} onClick={() => updateSettings({ theme: th })}>{t.theme[th]}</button>)}</div></div>
        <div className="field"><span className="label">Akzentfarbe</span><div className="segmented" role="group" aria-label="Akzentfarbe">{(['indigo', 'teal', 'plum', 'slate'] as Accent[]).map((a) => <button key={a} type="button" aria-pressed={s.accent === a} onClick={() => updateSettings({ accent: a })}>{t.accent[a]}</button>)}</div></div>
        <div className="field"><span className="label">Dichte</span><div className="segmented" role="group" aria-label="Dichte"><button type="button" aria-pressed={s.density === 'comfortable'} onClick={() => updateSettings({ density: 'comfortable' })}>Komfortabel</button><button type="button" aria-pressed={s.density === 'compact'} onClick={() => updateSettings({ density: 'compact' })}>Kompakt</button></div></div>
        <label className="check"><input type="checkbox" checked={s.privacyMode} onChange={(e) => updateSettings({ privacyMode: e.target.checked })} /> Beträge unscharf darstellen (z. B. beim Bildschirmteilen)</label>
        <p className="xs muted" style={{ marginTop: -8 }}>Nur eine Anzeigehilfe: Beträge werden verwischt und beim Darüberfahren sichtbar. Das ist keine Verschlüsselung und kein Zugriffsschutz.</p>
      </Section>
      <Section title="Region & Formate" id="s-reg">
        <div className="form-grid">
          <div className="field"><label htmlFor="s-loc">Zahlen- und Datumsformat</label><select id="s-loc" className="select" value={s.locale} onChange={(e) => updateSettings({ locale: e.target.value })}><option value="de-DE">Deutschland (1.234,56 · 30.11.2026)</option><option value="de-AT">Österreich</option><option value="en-GB">Englisch (UK)</option><option value="en-US">Englisch (US)</option></select><span className="hint">Bestimmt auch, wie Beträge bei der Eingabe gelesen werden.</span></div>
          <div className="field"><label htmlFor="s-ws">Wochenbeginn</label><select id="s-ws" className="select" value={s.weekStart} onChange={(e) => updateSettings({ weekStart: Number(e.target.value) })}>{weekdayNames(s.locale, 0, 'long').map((n, i) => <option key={i} value={i}>{n}</option>)}</select><span className="hint">Beeinflusst Wochenansichten und Wochenziele von Gewohnheiten.</span></div>
          <div className="field"><label htmlFor="s-cur">Standardwährung für neue Einträge</label><select id="s-cur" className="select" value={s.currency} onChange={(e) => updateSettings({ currency: e.target.value })}>{SUPPORTED_CURRENCIES.map((c) => <option key={c} value={c}>{c}</option>)}</select><span className="hint">Bestehende Beträge behalten ihre Währung. Summen werden nie über Währungen hinweg gebildet.</span></div>
        </div>
      </Section>
      <Section title="Gewohnheiten" id="s-hab">
        <div className="field"><span className="label">Tippen auf einen Kalendertag</span>
          <div className="segmented" role="group" aria-label="Tippen auf einen Kalendertag">
            <button type="button" aria-pressed={s.habitOneTapCheck} onClick={() => updateSettings({ habitOneTapCheck: true })}>Hakt ab</button>
            <button type="button" aria-pressed={!s.habitOneTapCheck} onClick={() => updateSettings({ habitOneTapCheck: false })}>Öffnet Menü</button>
          </div>
          <span className="hint">{s.habitOneTapCheck ? 'Tippen hakt ab oder leert, langes Drücken öffnet Geschafft / In Arbeit / Nicht geschafft / Überspringen / Kommentar.' : 'Tippen öffnet das Menü, langes Drücken hakt ab oder leert.'}</span>
        </div>
        <label className="check"><input type="checkbox" checked={s.haptics} onChange={(e) => { updateSettings({ haptics: e.target.checked }); if (e.target.checked) haptic('success'); }} /> Haptisches Feedback (Vibration)</label>
        <span className="hint">Kurze Vibration beim Abhaken. Auf iPhones funktioniert das in Web-Apps nur teilweise oder gar nicht.</span>
      </Section>
      <Section title="Mobile Navigation" id="s-nav">
        <p className="small muted">Wähle bis zu vier Bereiche für die untere Leiste. Alles andere findest du unter „Mehr“.</p>
        <div className="chips">{[...NAV_ORDER, 'settings' as const].map((k) => <button key={k} type="button" className="chip" aria-pressed={s.mobileNav.includes(k)} onClick={() => toggleNav(k)}>{NAV[k].label}</button>)}</div>
      </Section>
      <Section title="Benachrichtigungen" id="s-notif">
        <p className="small">Erinnerungen als Systembenachrichtigung — während Aline geöffnet ist, und mit Konto auch als Push bei geschlossener App.</p>
        <Link className="btn" style={{ alignSelf: 'flex-start' }} to="/settings/notifications">Benachrichtigungen einrichten</Link>
      </Section>
      <Section title="Installation" id="s-inst">
        {isStandalone() ? <p className="small">Aline läuft als installierte App.</p> : installable ? (
          <div className="row"><Smartphone size={18} /><span className="small" style={{ flex: 1 }}>Aline kann als App installiert werden und startet dann auch offline.</span><button className="btn" onClick={async () => { const r = await promptInstall(); if (r === 'accepted') toast('Aline wurde installiert'); }}>Installieren</button></div>
        ) : isIos() ? (
          <p className="small">Auf iPhone/iPad: In Safari auf <strong>Teilen</strong> tippen und <strong>„Zum Home-Bildschirm“</strong> wählen.</p>
        ) : (
          <p className="small muted">Je nach Browser findest du die Installation im Browsermenü (z. B. „App installieren“ oder „Zum Startbildschirm hinzufügen“). Manche Browser unterstützen keine Installation; Aline funktioniert dort trotzdem im Tab.</p>
        )}
      </Section>
      <Section title="Sicherungserinnerung" id="s-bk">
        <div className="field"><label htmlFor="s-bkd">Erinnern, wenn die letzte Sicherung älter ist als</label><select id="s-bkd" className="select" value={s.backupReminderDays} onChange={(e) => updateSettings({ backupReminderDays: Number(e.target.value) })}><option value={0}>Nie erinnern</option><option value={7}>7 Tage</option><option value={14}>14 Tage</option><option value={30}>30 Tage</option></select></div>
        <Link to="/settings/backup" className="btn" style={{ alignSelf: 'flex-start' }}>Zur Sicherung</Link>
      </Section>
      <Section title="Beispieldaten" id="s-demo">
        {s.demoData ? (
          <div className="row"><span className="small" style={{ flex: 1 }}>Beispieldaten sind geladen (mit „Demo:“ markiert).</span><button className="btn" onClick={async () => { await removeDemoData(); toast('Beispieldaten entfernt'); }}>Beispieldaten entfernen</button></div>
        ) : (
          <div className="row"><span className="small" style={{ flex: 1 }}>Lädt gekennzeichnete Beispieleinträge, die du jederzeit wieder entfernen kannst. Eigene Einträge bleiben unberührt.</span><button className="btn" onClick={async () => { if (await confirm({ title: 'Beispieldaten laden?', body: 'Es werden Beispielaufgaben, -gewohnheiten, -notizen und -buchungen mit der Kennzeichnung „Demo:“ angelegt.', confirmLabel: 'Laden' })) { await loadDemoData(today); toast('Beispieldaten geladen'); } }}>Laden</button></div>
        )}
      </Section>
    </div>
  );
}

function BackupCenter() {
  const s = useSettings();
  const syncOn = useLiveQuery(async () => !!(await db.syncState.get('config'))?.enabled, []) ?? false;
  const toast = useToast();
  const confirm = useConfirm();
  const fileRef = useRef<HTMLInputElement>(null);
  const [status, setStatus] = useState<StorageStatus | null>(null);
  const [report, setReport] = useState<(ValidationReport & { fileName: string }) | null>(null);
  const [mdPlan, setMdPlan] = useState<Extract<ImportPlan, { kind: 'markdown' }> | null>(null);
  const [mergePlan, setMergePlan] = useState<MergeImportPlan | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setMergePlan(null);
    if (!report?.ok) return;
    let cancelled = false;
    planMergeImport(report).then((p) => { if (!cancelled) setMergePlan(p); }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [report]);
  const counts = useLiveQuery(async () => ({ tasks: await db.tasks.count(), habits: await db.habits.count(), notes: await db.notes.count(), transactions: await db.transactions.count() }), []);
  const refresh = () => void storageStatus().then(setStatus);
  useEffect(refresh, []);

  /** Everything in one ZIP: Obsidian-compatible .md files plus the complete backup. */
  const exportNow = async () => {
    setBusy(true);
    try {
      const v = await exportVault();
      downloadFile(vaultFileName(), v.data, 'application/zip');
      await markBackupDone();
      toast(`Export erstellt (${v.notes} Notizen, ${v.tasks} Aufgaben als .md plus vollständige Sicherung). Bitte prüfe, ob die Datei gespeichert wurde.`);
    } catch (e) {
      toast(`Export fehlgeschlagen: ${(e as Error).message}`, { kind: 'error' });
    } finally {
      setBusy(false);
    }
  };
  const exportJson = async () => {
    setBusy(true);
    try {
      const b = await createBackup();
      downloadFile(backupFileName(), JSON.stringify(b, null, 1), 'application/json');
      await markBackupDone();
      toast('Sicherung erstellt und Download gestartet.');
    } catch (e) {
      toast(`Export fehlgeschlagen: ${(e as Error).message}`, { kind: 'error' });
    } finally {
      setBusy(false);
    }
  };

  const onFiles = async (list: FileList | null) => {
    const files = [...(list ?? [])];
    if (fileRef.current) fileRef.current.value = '';
    if (!files.length) return;
    if (files.some((f) => f.size > 500 * 1024 * 1024)) return toast('Die Datei ist zu groß für einen Aline-Import.', { kind: 'error' });
    try {
      const plan = await planImport(files);
      if (plan.kind === 'backup') setReport(plan.report);
      else if (!plan.notes.length && !plan.tasks.length) toast(plan.skipped ? `Alle ${plan.skipped} Dateien sind bereits vorhanden.` : 'Keine Markdown-Dateien gefunden.');
      else setMdPlan(plan);
    } catch (e) {
      toast(`Datei konnte nicht gelesen werden: ${(e as Error).message}`, { kind: 'error' });
    }
  };

  const merge = async () => {
    if (!report?.ok) return;
    setBusy(true);
    try {
      const r = await mergeBackup(report);
      setReport(null);
      toast(r.add ? `${r.add} Einträge hinzugefügt${r.kept ? `, ${r.kept} abweichende behielten deine aktuelle Fassung` : ''}.` : 'Nichts hinzuzufügen – alles ist bereits vorhanden.');
    } catch (e) {
      toast(`Import fehlgeschlagen — es wurde nichts verändert. (${(e as Error).message})`, { kind: 'error' });
    } finally {
      setBusy(false);
    }
  };

  const apply = async () => {
    if (!report?.ok) return;
    const ok = await confirm({ title: 'Alle aktuellen Daten ersetzen?', body: 'Alle Daten in diesem Browser werden durch den Inhalt der Sicherung ersetzt. Das kann nicht rückgängig gemacht werden, außer du hast vorher eine Sicherung exportiert.', confirmLabel: 'Ersetzen', danger: true, requireText: 'ERSETZEN' });
    if (!ok) return;
    setBusy(true);
    try {
      await restoreBackup(report);
      setReport(null);
      toast('Sicherung wiederhergestellt und überprüft');
    } catch (e) {
      toast(`Wiederherstellung fehlgeschlagen — deine bisherigen Daten sind unverändert. (${(e as Error).message})`, { kind: 'error' });
    } finally {
      setBusy(false);
    }
  };

  const total = (r: Record<string, number>) => Object.values(r).reduce((a, b) => a + b, 0);
  return (
    <div className="stack-lg">
      <Section title="Alles exportieren" id="b-exp">
        <p className="small">Eine ZIP-Datei mit <strong>allem</strong>: jede Notiz und jede Aufgabe als eigene <span className="mono">.md</span>-Datei (direkt in Obsidian als Vault zu öffnen) und dazu die vollständige Sicherung aller Daten — Gewohnheiten samt Verlauf, Finanzen, Erinnerungen, Vorlagen, Einstellungen und Archiv.</p>
        <dl className="kv">
          <dt>Letzter Export</dt><dd>{s.lastBackupAt ? new Intl.DateTimeFormat(s.locale, { dateStyle: 'medium', timeStyle: 'short' }).format(s.lastBackupAt) : 'noch nie'}</dd>
          {counts && <><dt>Aktueller Bestand</dt><dd>{counts.tasks} Aufgaben · {counts.habits} Gewohnheiten · {counts.notes} Notizen · {counts.transactions} Buchungen</dd></>}
        </dl>
        <p className="xs muted">„Letzter Export“ ist der Zeitpunkt, zu dem Aline den Download gestartet hat. Der Browser meldet nicht zurück, ob die Datei tatsächlich gespeichert wurde.</p>
        <div className="row-wrap">
          <button className="btn btn-primary" disabled={busy} onClick={exportNow}><Download size={16} /> Alles exportieren (.zip)</button>
          <button className="btn btn-ghost" disabled={busy} onClick={exportJson}>Nur Sicherung (.json)</button>
        </div>
      </Section>
      <Section title="Importieren" id="b-imp">
        <ul className="small stack-sm" style={{ margin: 0, paddingLeft: 18 }}>
          <li><strong>Aline-Export (.zip) oder Sicherung (.json):</strong> die Datei wird zuerst geprüft und du siehst eine Vorschau; vor der Bestätigung ändert sich nichts. Du wählst dann: <strong>Zusammenführen</strong> (fehlende Einträge hinzufügen, nichts überschreiben oder löschen) oder <strong>Ersetzen</strong> (die Daten in diesem Browser vollständig durch die Sicherung ersetzen).</li>
          <li><strong>Obsidian-Vault (.zip) oder einzelne .md-Dateien:</strong> Notizen (und Aline-Aufgabendateien) werden <strong>hinzugefügt</strong>; Ordner entstehen aus den Pfaden, Eigenschaften und [[Links]] bleiben erhalten. Bereits vorhandene Einträge werden übersprungen, nichts wird überschrieben.</li>
        </ul>
        {syncOn && <Callout kind="info">Die Synchronisierung ist aktiv: Zusammenführen und das Hinzufügen von .md-Dateien sind möglich und werden auf deine anderen Geräte übertragen. Vollständiges Ersetzen ist gesperrt.</Callout>}
        <input ref={fileRef} type="file" multiple accept=".zip,.json,.md,application/zip,application/json,text/markdown" className="sr-only" id="b-file" onChange={(e) => onFiles(e.target.files)} />
        <label htmlFor="b-file" className="btn" style={{ alignSelf: 'flex-start' }}><Upload size={16} /> Dateien auswählen …</label>
        <p className="xs muted">Hinweis: Manueller Export/Import ist eine Datenübertragung, keine automatische Synchronisierung.</p>
      </Section>
      <Section title="Speicher" id="b-store">
        {!status ? <p className="small muted">Prüfe Speicher …</p> : !status.supported ? <p className="small muted">Der Browser gibt keine Auskunft über den Speicher.</p> : (
          <>
            <dl className="kv">
              <dt>Dauerhafter Speicher</dt><dd>{status.persisted === true ? 'Gewährt — der Browser löscht die Daten nicht bei Platzmangel.' : status.persisted === false ? 'Nicht gewährt — der Browser darf Daten bei Platzmangel löschen.' : 'Unbekannt'}</dd>
              {status.usage !== null && <><dt>Belegt</dt><dd className="num">{formatBytes(status.usage)}{status.quota ? ` von etwa ${formatBytes(status.quota)}` : ''}</dd></>}
            </dl>
            {status.persisted === false && <button className="btn" style={{ alignSelf: 'flex-start' }} onClick={async () => { const r = await requestPersistence(); refresh(); toast(r ? 'Dauerhafter Speicher gewährt' : 'Der Browser hat dauerhaften Speicher nicht gewährt. Regelmäßige Sicherungen sind besonders wichtig.'); }}><HardDrive size={16} /> Dauerhaften Speicher anfragen</button>}
          </>
        )}
        <Callout>Daten liegen nur in diesem Browserprofil unter dieser Adresse. Werden Website-Daten gelöscht, wechselst du den Browser oder öffnest Aline unter einer anderen Adresse, sind sie dort nicht verfügbar. Lokale Daten sind nicht automatisch verschlüsselt.</Callout>
      </Section>
      <Section title="Alle Daten löschen" id="b-reset">
        <p className="small">Entfernt alle Einträge und Einstellungen aus diesem Browser. Exportiere vorher eine Sicherung.</p>
        {syncOn && <Callout kind="warn">{SYNC_ACTIVE_MESSAGE}</Callout>}
        <button className="btn btn-danger" style={{ alignSelf: 'flex-start' }} disabled={syncOn} onClick={async () => {
          if (await confirm({ title: 'Wirklich alle Daten löschen?', body: 'Alle Aufgaben, Gewohnheiten, Notizen, Finanzen und Einstellungen in diesem Browser werden endgültig gelöscht.', confirmLabel: 'Alles löschen', danger: true, requireText: 'LÖSCHEN' })) {
            await resetAllData();
            window.location.assign('/');
          }
        }}><ShieldAlert size={16} /> Alle Daten löschen …</button>
      </Section>

      {mdPlan && (
        <Dialog open onClose={() => setMdPlan(null)} title="Markdown importieren"
          footer={<><button className="btn" onClick={() => setMdPlan(null)}>{t.common.cancel}</button><button className="btn btn-primary" disabled={busy} onClick={async () => {
            setBusy(true);
            try {
              const r = await applyMarkdownImport(mdPlan);
              toast(`${r.notes} Notizen und ${r.tasks} Aufgaben hinzugefügt.`);
              setMdPlan(null);
            } catch (e) {
              toast(`Import fehlgeschlagen: ${(e as Error).message}`, { kind: 'error' });
            } finally {
              setBusy(false);
            }
          }}>Hinzufügen</button></>}>
          <p className="small muted">Datei: {mdPlan.fileName}</p>
          <dl className="kv"><dt>Neue Notizen</dt><dd>{mdPlan.notes.length}</dd><dt>Neue Aufgaben</dt><dd>{mdPlan.tasks.length}</dd>{mdPlan.skipped > 0 && <><dt>Übersprungen</dt><dd>{mdPlan.skipped} (bereits vorhanden)</dd></>}</dl>
          <p className="small">Bestehende Einträge bleiben unverändert. Ordner werden aus den Dateipfaden angelegt.</p>
        </Dialog>
      )}
      {report && (
        <Dialog open onClose={() => setReport(null)} title="Sicherung prüfen" size="wide"
          footer={<><button className="btn" onClick={() => setReport(null)}>{t.common.cancel}</button>{report.ok && <><button className="btn" disabled={busy} onClick={exportNow}><Download size={15} /> Aktuelle Daten vorher sichern</button><button className="btn btn-danger" disabled={busy || syncOn} title={syncOn ? SYNC_ACTIVE_MESSAGE : undefined} onClick={apply}>Ersetzen …</button><button className="btn btn-primary" disabled={busy || !mergePlan || mergePlan.add === 0} onClick={merge}>{mergePlan ? `Zusammenführen (${mergePlan.add} hinzufügen)` : 'Zusammenführen'}</button></>}</>}>
          <p className="small muted">Datei: {report.fileName}</p>
          {report.ok ? <Callout kind="success">Die Sicherung ist gültig.</Callout> : <Callout kind="error">Die Sicherung kann nicht importiert werden. Deine Daten bleiben unverändert.</Callout>}
          {report.meta && <dl className="kv"><dt>Erstellt</dt><dd>{report.meta.exportedAt ? new Intl.DateTimeFormat(s.locale, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(report.meta.exportedAt)) : '–'}</dd><dt>App-Version</dt><dd>{report.meta.appVersion}</dd><dt>Schema</dt><dd>{report.meta.schemaVersion}</dd></dl>}
          {report.ok && (
            <>
              <p className="label">Inhalt ({total(report.counts)} Datensätze)</p>
              <dl className="kv small">{Object.entries(report.counts).filter(([, n]) => n > 0).map(([k, n]) => <Fragment key={k}><dt>{TABLE_LABEL[k] ?? k}</dt><dd className="num">{n}</dd></Fragment>)}</dl>
              <p className="label">Vorschau „Zusammenführen“ (empfohlen)</p>
              {!mergePlan ? <p className="small muted">Vergleiche mit deinen aktuellen Daten …</p> : (
                <>
                  <ul className="small" style={{ margin: 0, paddingLeft: 18 }}>
                    <li><strong>{mergePlan.add}</strong> neue Einträge werden hinzugefügt.</li>
                    <li><strong>{mergePlan.identical}</strong> sind bereits identisch vorhanden und werden übersprungen (keine Duplikate).</li>
                    {mergePlan.kept > 0 && <li><strong>{mergePlan.kept}</strong> gibt es hier bereits in einer anderen Fassung – deine aktuelle Fassung bleibt unverändert.</li>}
                  </ul>
                  {mergePlan.add > 0 && <dl className="kv small">{Object.entries(mergePlan.tables).filter(([, c]) => c.add > 0).map(([k, c]) => <Fragment key={k}><dt>{TABLE_LABEL[k] ?? k}</dt><dd className="num">+{c.add}</dd></Fragment>)}</dl>}
                  <p className="xs muted">Beim Zusammenführen wird nichts gelöscht oder überschrieben; Einstellungen bleiben wie sie sind.</p>
                </>
              )}
              <Callout kind="warn">„Ersetzen“ löscht alle aktuellen Daten in diesem Browser und ersetzt sie durch die Sicherung (nur ohne aktive Synchronisierung). Schlägt etwas fehl, bleibt der bisherige Stand vollständig erhalten.</Callout>
            </>
          )}
          {report.errors.length > 0 && <div><p className="label">Fehler</p><ul className="small" style={{ color: 'var(--error)' }}>{report.errors.map((e, i) => <li key={i}>{e}</li>)}</ul></div>}
          {report.warnings.length > 0 && <div><p className="label">Hinweise</p><ul className="small muted">{report.warnings.map((e, i) => <li key={i}>{e}</li>)}</ul></div>}
        </Dialog>
      )}
    </div>
  );
}

function ArchiveView() {
  const data = useLiveQuery(async () => ({
    projects: (await db.projects.toArray()).filter((x) => x.archived),
    groups: (await db.habitGroups.toArray()).filter((x) => x.archived),
    habits: (await db.habits.toArray()).filter((x) => x.archived),
    folders: (await db.noteFolders.toArray()).filter((x) => x.archived),
    notes: (await db.notes.toArray()).filter((x) => x.archived),
    categories: (await db.categories.toArray()).filter((x) => x.archived),
  }), []);
  if (!data) return null;
  const sections: { title: string; items: { id: string; name: string; restore: () => void; link?: string }[] }[] = [
    { title: 'Aufgabenprojekte', items: data.projects.map((x) => ({ id: x.id, name: x.name, restore: () => updateProject(x.id, { archived: false }) })) },
    { title: 'Gewohnheitsgruppen', items: data.groups.map((x) => ({ id: x.id, name: x.name, restore: () => updateGroup(x.id, { archived: false }) })) },
    { title: 'Gewohnheiten', items: data.habits.map((x) => ({ id: x.id, name: x.name, link: `/habits/${x.id}`, restore: () => updateHabit(x.id, { archived: false }) })) },
    { title: 'Notizordner', items: data.folders.map((x) => ({ id: x.id, name: x.name, restore: () => updateFolder(x.id, { archived: false }) })) },
    { title: 'Notizen', items: data.notes.map((x) => ({ id: x.id, name: x.title || 'Ohne Titel', link: `/notes/${x.id}`, restore: () => updateNoteMeta(x.id, { archived: false }) })) },
    { title: 'Finanzkategorien', items: data.categories.map((x) => ({ id: x.id, name: x.name, restore: () => updateCategory(x.id, { archived: false }) })) },
  ];
  const empty = sections.every((s) => !s.items.length);
  return (
    <div className="stack-lg">
      <p className="small muted">Archivierte Einträge bleiben vollständig erhalten (inklusive Verlauf) und werden in Sicherungen exportiert. Sie erscheinen nur nicht mehr in den normalen Listen.</p>
      {empty && <p className="muted">Nichts archiviert.</p>}
      {sections.filter((s) => s.items.length).map((sec) => (
        <section key={sec.title}>
          <h2 className="group-label">{sec.title}</h2>
          <ul className="list card card-flush">{sec.items.map((it) => <li key={it.id} className="list-row"><span style={{ flex: 1 }}>{it.link ? <Link to={it.link}>{it.name}</Link> : it.name}</span><button className="btn btn-sm" onClick={it.restore}>{t.common.unarchive}</button></li>)}</ul>
        </section>
      ))}
    </div>
  );
}
