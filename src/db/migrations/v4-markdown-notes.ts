/**
 * Schema v4: block notes → Markdown notes (Obsidian convention).
 *
 * Runs once inside the IndexedDB upgrade transaction (all-or-nothing):
 *  - notes, templates and revisions get `body` + `properties`; `content` is removed
 *  - every converted note keeps its original block content in a revision (reason 'migration'),
 *    so nothing is lost and it stays restorable from the note history
 *  - the wiki-link index is built from the new bodies
 *  - if synchronisation is active, the conversion is queued for the server (the outbox
 *    middleware deliberately ignores upgrade transactions)
 */
import type { Transaction } from 'dexie';
import type { EntityLink, ItemRef, NoteContent } from '../types';
import { legacyContentToMarkdown, type RefTitle } from '../../domain/legacyNotes';
import { extractWikiLinks, wikiResolver } from '../../domain/markdown';
import { stableId, uuid } from '../../domain/ids';
import { entityKey } from '../../../shared/sync/schema.ts';
import { PROTOCOL_VERSION, UNSET, type FieldMap } from '../../../shared/sync/protocol.ts';
import { sanitize } from '../../../shared/sync/merge.ts';

type Rec = Record<string, unknown> & { id: string };

export async function migrateNotesToMarkdown(tx: Transaction): Promise<void> {
  const notes = (await tx.table('notes').toArray()) as Rec[];
  const tasks = (await tx.table('tasks').toArray()) as Rec[];
  const habits = (await tx.table('habits').toArray()) as Rec[];
  const txs = (await tx.table('transactions').toArray()) as Rec[];
  const titleOf = new Map<string, { title: string; linkable: boolean }>();
  for (const n of notes) titleOf.set(`note:${n.id}`, { title: String(n.title || 'Ohne Titel'), linkable: true });
  for (const t of tasks) titleOf.set(`task:${t.id}`, { title: String(t.title), linkable: true });
  for (const h of habits) titleOf.set(`habit:${h.id}`, { title: `Gewohnheit: ${String(h.name)}`, linkable: false });
  for (const t of txs) titleOf.set(`transaction:${t.id}`, { title: `Buchung: ${String(t.title)}`, linkable: false });
  const resolve: RefTitle = (ref: ItemRef) => titleOf.get(`${ref.type}:${ref.id}`) ?? null;

  const syncCfg = (await tx.table('syncState').get('config')) as { enabled?: boolean; initialDone?: boolean } | undefined;
  const queueForSync = !!syncCfg?.enabled && !!syncCfg.initialDone;
  const outbox: Record<string, unknown>[] = [];
  const queue = async (table: 'notes' | 'noteTemplates', before: Rec, after: Rec) => {
    if (!queueForSync) return;
    const revRow = (await tx.table('syncRevs').get(entityKey(table, after.id))) as { rev: number } | undefined;
    const fields: FieldMap = { body: after.body, properties: after.properties, content: UNSET };
    const base: FieldMap = { body: UNSET, properties: UNSET, content: before.content ?? UNSET };
    outbox.push({
      opId: uuid(), protocol: PROTOCOL_VERSION, table, id: after.id, kind: 'put', fields, base,
      snapshot: sanitize(table, after), baseRev: revRow?.rev ?? null, clientTime: Date.now(), entityKey: entityKey(table, after.id), sentAt: null,
    });
  };

  const converted: Rec[] = [];
  for (const n of notes) {
    if (typeof n.body === 'string') continue;
    const { body, properties } = legacyContentToMarkdown(n.content, resolve);
    const { content, ...rest } = n;
    const next: Rec = { ...rest, body, properties, rev: (Number(n.rev) || 1) + 1 };
    await tx.table('noteRevisions').add({
      id: uuid(), noteId: n.id, rev: Number(n.rev) || 1, title: String(n.title ?? ''), body, properties,
      savedAt: Date.now(), reason: 'migration', legacyContent: content as NoteContent,
    });
    await tx.table('notes').put(next);
    await queue('notes', n, next);
    converted.push(next);
  }

  for (const t of (await tx.table('noteTemplates').toArray()) as Rec[]) {
    if (typeof t.body === 'string') continue;
    const { body, properties } = legacyContentToMarkdown(t.content, resolve);
    const { content: _c, ...rest } = t;
    const next = { ...rest, body, properties };
    await tx.table('noteTemplates').put(next);
    await queue('noteTemplates', t, next);
  }

  for (const r of (await tx.table('noteRevisions').toArray()) as Rec[]) {
    if (typeof r.body === 'string') continue;
    const { body, properties } = legacyContentToMarkdown(r.content, resolve);
    const { content, ...rest } = r;
    await tx.table('noteRevisions').put({ ...rest, body, properties, legacyContent: content });
  }

  // Wiki-link index for the converted notes.
  const resolveLink = wikiResolver(
    notes.map((n) => ({ id: n.id, title: String(n.title ?? '') })),
    tasks.map((t) => ({ id: t.id, title: String(t.title ?? '') })),
  );
  for (const n of converted) {
    const from: ItemRef = { type: 'note', id: n.id };
    for (const l of extractWikiLinks(String(n.body))) {
      const to = resolveLink(l);
      if (!to || (to.type === 'note' && to.id === n.id)) continue;
      const fromKey = `note:${n.id}`;
      const toKey = `${to.type}:${to.id}`;
      const id = stableId('link', fromKey, toKey);
      if (await tx.table('links').get(id)) continue;
      const link: EntityLink = { id, from, to, fromKey, toKey, createdAt: Date.now(), origin: 'wikilink' };
      await tx.table('links').put(link);
      if (queueForSync)
        outbox.push({
          opId: uuid(), protocol: PROTOCOL_VERSION, table: 'links', id, kind: 'put',
          fields: { from, to, fromKey, toKey, createdAt: link.createdAt, origin: 'wikilink' },
          base: { from: UNSET, to: UNSET, fromKey: UNSET, toKey: UNSET, createdAt: UNSET, origin: UNSET },
          snapshot: { ...link }, baseRev: null, clientTime: Date.now(), entityKey: entityKey('links', id), sentAt: null,
        });
    }
  }
  if (outbox.length) await tx.table('syncOutbox').bulkAdd(outbox);
}
