import { AlertTriangle } from 'lucide-react';

const TEXT = {
  'no-indexeddb': {
    title: 'Lokaler Speicher ist nicht verfügbar',
    body: 'Dieser Browser erlaubt Aline keinen Zugriff auf IndexedDB (z. B. in manchen privaten Fenstern oder wenn Website-Daten blockiert sind). Aline speichert nichts in einem flüchtigen Ersatzspeicher, damit du dich nicht auf verlorene Daten verlässt.',
    next: 'Öffne Aline in einem normalen Browserfenster oder erlaube das Speichern von Website-Daten für diese Seite.',
  },
  open: {
    title: 'Die Datenbank konnte nicht geöffnet werden',
    body: 'Deine Daten wurden nicht verändert. Möglicherweise ist der Speicher voll oder der Browser blockiert den Zugriff.',
    next: 'Lade die Seite neu. Wenn das Problem bleibt, prüfe den freien Speicher und die Website-Einstellungen.',
  },
  version: {
    title: 'Eine neuere Version von Aline ist geöffnet',
    body: 'Die gespeicherten Daten stammen aus einer neueren App-Version. Um sie nicht zu beschädigen, wird diese ältere Version nicht gestartet.',
    next: 'Lade die Seite neu, um die aktuelle Version zu laden.',
  },
  migration: {
    title: 'Die Datenaktualisierung ist fehlgeschlagen',
    body: 'Beim Aktualisieren des Datenbankschemas ist ein Fehler aufgetreten. Die Aktualisierung wurde abgebrochen; der vorherige Datenstand bleibt erhalten.',
    next: 'Lade die Seite neu. Wenn das Problem bleibt, exportiere deine Daten mit der vorherigen Version.',
  },
} as const;

export function FatalError({ kind, detail }: { kind: keyof typeof TEXT; detail?: string }) {
  const t = TEXT[kind];
  return (
    <div className="fatal card" role="alert">
      <div className="stack">
        <AlertTriangle size={28} color="var(--warning)" />
        <h1 style={{ fontSize: 22 }}>{t.title}</h1>
        <p>{t.body}</p>
        <p className="muted">{t.next}</p>
        {detail && <details><summary className="small muted">Technische Details</summary><pre className="small" style={{ whiteSpace: 'pre-wrap' }}>{detail}</pre></details>}
        <div><button className="btn btn-primary" onClick={() => window.location.reload()}>Neu laden</button></div>
      </div>
    </div>
  );
}
