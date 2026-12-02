import { db, now } from '../db';
import type { EntityLink, ItemRef } from '../types';
import { stableId } from '../../domain/ids';

export const refKey = (r: ItemRef) => `${r.type}:${r.id}`;

export async function addLink(from: ItemRef, to: ItemRef): Promise<void> {
  const fromKey = refKey(from);
  const toKey = refKey(to);
  if (fromKey === toKey) return;
  await db.transaction('rw', db.links, async () => {
    const exists = (await db.links.where('fromKey').equals(fromKey).toArray()).some((l) => l.toKey === toKey);
    if (!exists) await db.links.add({ id: stableId('link', fromKey, toKey), from, to, fromKey, toKey, createdAt: now() } satisfies EntityLink);
  });
}

export async function removeLink(id: string): Promise<void> {
  await db.links.delete(id);
}

export async function deleteLinksFor(ref: ItemRef): Promise<void> {
  const k = refKey(ref);
  await db.links.where('fromKey').equals(k).delete();
  await db.links.where('toKey').equals(k).delete();
}

export async function linksOf(ref: ItemRef): Promise<{ outgoing: EntityLink[]; incoming: EntityLink[] }> {
  const k = refKey(ref);
  const [outgoing, incoming] = await Promise.all([db.links.where('fromKey').equals(k).toArray(), db.links.where('toKey').equals(k).toArray()]);
  return { outgoing, incoming };
}

export interface ResolvedRef {
  ref: ItemRef;
  title: string;
  exists: boolean;
  archived: boolean;
  path: string;
}

export async function resolveRef(ref: ItemRef): Promise<ResolvedRef> {
  const base = { ref, exists: false, archived: false, title: '', path: '' };
  if (!ref.id) return base;
  switch (ref.type) {
    case 'note': {
      const n = await db.notes.get(ref.id);
      return n ? { ref, exists: true, archived: n.archived, title: n.title || 'Ohne Titel', path: `/notes/${n.id}` } : base;
    }
    case 'task': {
      const t = await db.tasks.get(ref.id);
      return t ? { ref, exists: true, archived: false, title: t.title, path: `/tasks?task=${t.id}` } : base;
    }
    case 'habit': {
      const h = await db.habits.get(ref.id);
      return h ? { ref, exists: true, archived: h.archived, title: h.name, path: `/habits/${h.id}` } : base;
    }
    case 'transaction': {
      const t = await db.transactions.get(ref.id);
      return t ? { ref, exists: true, archived: false, title: t.title, path: `/finance/transactions?tx=${t.id}` } : base;
    }
  }
}
