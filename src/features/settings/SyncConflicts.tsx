/**
 * Conflict resolution. Every conflict keeps both versions until the user decides.
 * Notes can additionally be kept twice (a copy with the other version) for manual merging.
 */
import { useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../../db/db';
import { createNote } from '../../db/services/notes';
import { useSettings } from '../../app/context';
import { useToast } from '../../ui/Toast';
import { formatMoney } from '../../domain/money';
import { markdownPlainText } from '../../domain/markdown';
import type { NoteProperties } from '../../db/types';
import { api } from '../../sync/api';
import { runSync } from '../../sync/engine';
import { isUnset, type SyncConflict } from '../../../shared/sync/protocol.ts';
import type { SyncTable } from '../../../shared/sync/schema.ts';

const TABLE_LABEL: Record<SyncTable, string> = {
  settings: 'Einstellungen', days: 'Tagesplanung', projects: 'Projekt', tasks: 'Aufgabe', taskSeries: 'Wiederkehrende Aufgabe', reminders: 'Erinnerung',
  habitGroups: 'Gewohnheitsgruppe', habits: 'Gewohnheit', habitLogs: 'Gewohnheitseintrag', noteFolders: 'Notizordner', notes: 'Notiz', noteTemplates: 'Notizvorlage',
  categories: 'Kategorie', transactions: 'Buchung', recurring: 'Wiederkehrende Zahlung', planned: 'Geplante Zahlung', budgets: 'Budget', links: 'Verknüpfung',
};

const FIELD_LABEL: Record<string, string> = {
  title: 'Titel', name: 'Name', description: 'Beschreibung', body: 'Inhalt', properties: 'Eigenschaften', status: 'Status', priority: 'Priorität', dueDate: 'Fällig am', dueTime: 'Uhrzeit',
  amountMinor: 'Betrag', currency: 'Währung', type: 'Art', date: 'Datum', categoryId: 'Kategorie', notes: 'Notiz', tags: 'Schlagwörter', checklist: 'Checkliste',
  projectId: 'Projekt', folderId: 'Ordner', completed: 'Erledigt', outcome: 'Ergebnis', note: 'Notiz', archived: 'Archiviert', pinned: 'Angeheftet',
};

function fieldLabel(path: string): string {
  const [f, k] = path.split('.');
  if (f === 'values') return `Messwert${k ? ` (${k.slice(0, 6)}…)` : ''}`;
  return FIELD_LABEL[f!] ?? f!;
}

function show(v: unknown, field: string, locale: string, currency: string | undefined): string {
  if (v === undefined || v === null || isUnset(v)) return '(leer)';
  if (field === 'body' && typeof v === 'string') return markdownPlainText(v).slice(0, 1200) || '(leerer Inhalt)';
  if (field === 'amountMinor' && typeof v === 'number') return formatMoney(v, currency ?? 'EUR', locale);
  if (typeof v === 'boolean') return v ? 'ja' : 'nein';
  if (typeof v === 'string' || typeof v === 'number') return String(v).slice(0, 600);
  if (Array.isArray(v) && v.every((x) => typeof x === 'string')) return v.join(', ');
  return JSON.stringify(v).slice(0, 600);
}

function useEntityTitle(c: SyncConflict): string {
  return (
    useLiveQuery(async () => {
      const rec = (await db.table(c.table).get(c.entityId)) as Record<string, unknown> | undefined;
      const src = rec ?? c.snapshot ?? {};
      const t = src.title ?? src.name ?? src.date ?? src.month;
      return typeof t === 'string' && t ? t : 'ohne Titel';
    }, [c.table, c.entityId, c.snapshot]) ?? ''
  );
}

function ConflictItem({ c }: { c: SyncConflict }) {
  const s = useSettings();
  const toast = useToast();
  const title = useEntityTitle(c);
  const [busy, setBusy] = useState(false);
  const currency = typeof c.snapshot?.currency === 'string' ? c.snapshot.currency : undefined;

  const resolve = async (choice: 'server' | 'device' | 'restore' | 'discard', copyNote = false) => {
    setBusy(true);
    try {
      if (copyNote) {
        const dev = c.fields.body?.device ?? c.snapshot?.body;
        const devTitle = (c.fields.title?.device ?? c.snapshot?.title ?? title) as string;
        await createNote({ title: `${devTitle} (Konfliktkopie von ${c.deviceName})`, body: typeof dev === 'string' ? dev : '', properties: (c.snapshot?.properties as NoteProperties | undefined) ?? {}, folderId: (c.snapshot?.folderId as string | null | undefined) ?? null });
      }
      await api(`/sync/conflicts/${encodeURIComponent(c.id)}/resolve`, { method: 'POST', body: { choice } });
      await db.syncConflicts.delete(c.id);
      toast('Konflikt gelöst');
      void runSync(true);
    } catch {
      toast('Konflikt konnte nicht gelöst werden. Bitte später erneut versuchen.', { kind: 'error' });
    } finally {
      setBusy(false);
    }
  };

  const when = new Intl.DateTimeFormat(s.locale, { dateStyle: 'medium', timeStyle: 'short' }).format(c.createdAt);
  return (
    <li style={{ flexDirection: 'column', alignItems: 'stretch' }}>
      <div><strong>{TABLE_LABEL[c.table]}: {title}</strong><div className="xs muted">Gemeldet {when} durch „{c.deviceName}“</div></div>
      {c.kind === 'field' && (
        <>
          {Object.entries(c.fields).map(([path, f]) => (
            <div key={path} className="stack-sm">
              <span className="small"><strong>{fieldLabel(path)}</strong> wurde auf zwei Geräten unterschiedlich geändert:</span>
              <div className="conflict-values">
                <div><span className="xs muted">Aktuell gespeichert</span><br />{show(f.server, path, s.locale, currency)}</div>
                <div><span className="xs muted">Von „{c.deviceName}“</span><br />{show(f.device, path, s.locale, currency)}</div>
              </div>
            </div>
          ))}
          <div className="row-wrap">
            <button className="btn btn-sm" disabled={busy} onClick={() => resolve('server')}>Aktuelle Version behalten</button>
            <button className="btn btn-sm" disabled={busy} onClick={() => resolve('device')}>Version von „{c.deviceName}“ übernehmen</button>
            {c.table === 'notes' && 'body' in c.fields && <button className="btn btn-sm" disabled={busy} onClick={() => resolve('server', true)}>Beide behalten (Kopie anlegen)</button>}
          </div>
        </>
      )}
      {c.kind === 'delete-edit' && (
        <>
          <p className="small">„{c.deviceName}“ hat diesen Eintrag gelöscht, während er auf einem anderen Gerät geändert wurde. Die geänderte Fassung ist aufbewahrt.</p>
          <div className="row-wrap"><button className="btn btn-sm" disabled={busy} onClick={() => resolve('restore')}>Wiederherstellen</button><button className="btn btn-sm" disabled={busy} onClick={() => resolve('discard')}>Löschung bestätigen</button></div>
        </>
      )}
      {c.kind === 'edit-deleted' && (
        <>
          <p className="small">„{c.deviceName}“ hat diesen Eintrag geändert, nachdem er auf einem anderen Gerät gelöscht wurde. Die Änderung ist aufbewahrt.</p>
          <div className="row-wrap"><button className="btn btn-sm" disabled={busy} onClick={() => resolve('restore')}>Mit Änderung wiederherstellen</button><button className="btn btn-sm" disabled={busy} onClick={() => resolve('discard')}>Gelöscht lassen</button></div>
        </>
      )}
    </li>
  );
}

export function ConflictList() {
  const conflicts = useLiveQuery(() => db.syncConflicts.orderBy('id').toArray(), []);
  if (!conflicts?.length) return null;
  return (
    <section className="card stack" aria-labelledby="sy-conf" id="konflikte">
      <h2 id="sy-conf" style={{ fontSize: 16 }}>Konflikte ({conflicts.length})</h2>
      <p className="small muted">Bis zur Entscheidung gilt überall die aktuell gespeicherte Version. Die andere Version geht nicht verloren.</p>
      <ul className="list-plain">{conflicts.sort((a, b) => a.createdAt - b.createdAt).map((c) => <ConflictItem key={c.id} c={c} />)}</ul>
    </section>
  );
}
