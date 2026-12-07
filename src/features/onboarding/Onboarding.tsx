import { useState } from 'react';
import { Bell, HardDrive, RefreshCcwDot, ShieldCheck } from 'lucide-react';
import { Logo } from '../../ui/Basics';
import { updateSettings } from '../../db/services/settings';
import { ensureDefaultCategories } from '../../db/services/finance';
import { installNoteTemplates, installStarterHabits, loadDemoData, STARTER_HABITS, STARTER_NOTE_TEMPLATES } from '../../db/services/starter';
import { useToday } from '../../app/context';
import { requestPersistence } from '../settings/storage';
import { cloudAvailable } from '../../cloud/client';

export function Onboarding() {
  const today = useToday();
  const [step, setStep] = useState(0);
  const [name, setName] = useState('');
  const [habits, setHabits] = useState<string[]>([]);
  const [templates, setTemplates] = useState<string[]>(['journal', 'meeting', 'project']);
  const [demo, setDemo] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const finish = async (skip = false) => {
    setBusy(true);
    setError(null);
    try {
      await ensureDefaultCategories();
      if (!skip) {
        if (habits.length) await installStarterHabits(habits, today);
        if (templates.length) await installNoteTemplates(templates);
        if (demo) await loadDemoData(today);
      }
      void requestPersistence();
      await updateSettings({ displayName: name.trim(), onboardingDone: true });
    } catch (e) {
      setError(`Einrichtung fehlgeschlagen: ${(e as Error).message}`);
      setBusy(false);
    }
  };

  const toggle = (arr: string[], set: (v: string[]) => void, k: string) => set(arr.includes(k) ? arr.filter((x) => x !== k) : [...arr, k]);

  return (
    <main className="onboarding">
      <div className="row" style={{ marginBottom: 24 }}><Logo size={32} /><strong style={{ fontSize: 20 }}>Aline</strong><span className="spacer" /><button className="btn btn-ghost" onClick={() => finish(true)} disabled={busy}>Überspringen</button></div>
      <div className="steps" aria-hidden><span className="on" /><span className={step >= 1 ? 'on' : ''} /><span className={step >= 2 ? 'on' : ''} /></div>
      {error && <div className="callout error" role="alert" style={{ marginBottom: 16 }}>{error}</div>}
      {step === 0 && (
        <section className="stack-lg" aria-labelledby="ob-1">
          <div className="stack-sm">
            <h1 id="ob-1">Ein ruhiger, geordneter Ort für deinen Alltag.</h1>
            <p className="muted">Aufgaben, Gewohnheiten, Notizen und Finanzen — an einem Ort. Vier Dinge solltest du vorher wissen:</p>
          </div>
          <ul className="list stack">
            <li className="row" style={{ alignItems: 'flex-start' }}><ShieldCheck size={20} color="var(--accent)" style={{ flex: 'none', marginTop: 2 }} /><div><strong>Deine Daten gehören dir.</strong><p className="muted small">Kein Tracking, keine Analyse. Ohne Konto bleibt alles auf diesem Gerät; mit Konto werden deine Daten nur für deine eigenen Geräte synchronisiert. Export ist jederzeit möglich.</p></div></li>
            <li className="row" style={{ alignItems: 'flex-start' }}><RefreshCcwDot size={20} color="var(--accent)" style={{ flex: 'none', marginTop: 2 }} /><div><strong>Ein Konto ist optional.</strong><p className="muted small">Du kannst sofort ohne Registrierung loslegen. Mit einem Konto siehst du auf Handy und Computer dieselben Daten (Einstellungen → Konto & Synchronisierung).</p></div></li>
            <li className="row" style={{ alignItems: 'flex-start' }}><HardDrive size={20} color="var(--accent)" style={{ flex: 'none', marginTop: 2 }} /><div><strong>Sicherungen sind wichtig.</strong><p className="muted small">Ohne Konto liegen deine Einträge nur in diesem Browser. Browser-Speicher ist nicht garantiert dauerhaft: Exportiere regelmäßig eine Sicherung — oder melde dich optional an, dann werden deine Daten zusätzlich mit deinem Konto synchronisiert.</p></div></li>
            <li className="row" style={{ alignItems: 'flex-start' }}><Bell size={20} color="var(--accent)" style={{ flex: 'none', marginTop: 2 }} /><div><strong>Erinnerungen hängen von der Plattform ab.</strong><p className="muted small">Ohne Konto erscheinen Benachrichtigungen nur, solange Aline geöffnet ist. Mit Konto sind Push-Benachrichtigungen auch bei geschlossener App möglich (auf dem iPhone nur als installierte Home-Bildschirm-App). Verlass dich bei Medikamenten oder anderen zeitkritischen Dingen nicht allein auf Aline.</p></div></li>
          </ul>
          <div className="row-wrap">
            {cloudAvailable() && <a className="btn btn-lg" href="/settings/account">Ich habe schon ein Konto</a>}
            <span className="spacer" />
            <button className="btn btn-primary btn-lg" onClick={() => setStep(1)}>{cloudAvailable() ? 'Ohne Konto starten' : 'Weiter'}</button>
          </div>
        </section>
      )}
      {step === 1 && (
        <section className="stack-lg" aria-labelledby="ob-2">
          <h1 id="ob-2">Wie dürfen wir dich nennen?</h1>
          <div className="field">
            <label htmlFor="ob-name">Name (optional, nur für die Begrüßung)</label>
            <input id="ob-name" className="input" value={name} onChange={(e) => setName(e.target.value)} autoFocus maxLength={60} />
          </div>
          <div className="row"><button className="btn" onClick={() => setStep(0)}>Zurück</button><span className="spacer" /><button className="btn btn-primary btn-lg" onClick={() => setStep(2)}>Weiter</button></div>
        </section>
      )}
      {step === 2 && (
        <section className="stack-lg" aria-labelledby="ob-3">
          <div className="stack-sm">
            <h1 id="ob-3">Womit möchtest du starten?</h1>
            <p className="muted">Alles optional — du kannst später jederzeit eigene anlegen.</p>
          </div>
          <fieldset className="stack-sm" style={{ border: 0, padding: 0, margin: 0 }}>
            <legend className="label" style={{ marginBottom: 8 }}>Gewohnheiten</legend>
            {STARTER_HABITS.map((h) => <label key={h.key} className="option-card"><input type="checkbox" checked={habits.includes(h.key)} onChange={() => toggle(habits, setHabits, h.key)} /><span>{h.name} <span className="muted small">· {h.group}</span></span></label>)}
          </fieldset>
          <fieldset className="stack-sm" style={{ border: 0, padding: 0, margin: 0 }}>
            <legend className="label" style={{ marginBottom: 8 }}>Notizvorlagen</legend>
            <div className="grid-2" style={{ gap: 8 }}>
              {STARTER_NOTE_TEMPLATES.map((n) => <label key={n.key} className="option-card"><input type="checkbox" checked={templates.includes(n.key)} onChange={() => toggle(templates, setTemplates, n.key)} /><span>{n.name}</span></label>)}
            </div>
          </fieldset>
          <label className="option-card"><input type="checkbox" checked={demo} onChange={(e) => setDemo(e.target.checked)} /><span><strong>Beispieldaten laden</strong><br /><span className="small muted">Mit „Demo:“ gekennzeichnete Beispieleinträge zum Ausprobieren. In den Einstellungen mit einem Klick wieder entfernbar.</span></span></label>
          <div className="row"><button className="btn" onClick={() => setStep(1)}>Zurück</button><span className="spacer" /><button className="btn btn-primary btn-lg" onClick={() => finish(false)} disabled={busy}>{busy ? 'Richte ein …' : 'Los geht’s'}</button></div>
        </section>
      )}
    </main>
  );
}
