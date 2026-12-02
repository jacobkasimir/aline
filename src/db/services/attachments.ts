/**
 * Note attachments (photos, sketches) in the local `noteAttachments` table.
 *
 * Not synchronised: the sync server only knows the tables listed in shared/sync/schema.ts.
 * On another device a note shows a placeholder for an image that only exists locally.
 */
import { db, now } from '../db';
import type { NoteAttachment } from '../types';
import { attachmentNames } from '../../domain/markdown';
import { newAttachmentName, uniqueAttachmentName } from '../../domain/attachments';

export async function addAttachment(input: { data: Uint8Array; mime: string; ext: string; prefix?: 'bild' | 'skizze'; width?: number; height?: number }): Promise<NoteAttachment> {
  return db.transaction('rw', db.noteAttachments, async () => {
    let name = newAttachmentName(input.prefix ?? 'bild', input.ext);
    while (await db.noteAttachments.get(name)) name = newAttachmentName(input.prefix ?? 'bild', input.ext);
    const a: NoteAttachment = {
      id: name,
      mime: input.mime,
      data: input.data,
      size: input.data.byteLength,
      ...(input.width ? { width: input.width } : {}),
      ...(input.height ? { height: input.height } : {}),
      createdAt: now(),
    };
    await db.noteAttachments.add(a);
    return a;
  });
}

/** A free name for `wanted` (adds `-2`, `-3` … if taken). */
export async function freeAttachmentName(wanted: string, reserved: Set<string> = new Set()): Promise<string> {
  const taken = new Set([...((await db.noteAttachments.toCollection().primaryKeys()) as string[]), ...reserved]);
  return uniqueAttachmentName(wanted, (n) => taken.has(n));
}

/**
 * Names referenced by any note, template or saved revision (revisions count, so restoring
 * an older version still finds its images). Must run inside a transaction that includes
 * notes, noteTemplates and noteRevisions, or outside any transaction.
 */
export async function referencedAttachmentNames(): Promise<Set<string>> {
  const out = new Set<string>();
  const add = (body: unknown) => {
    if (typeof body === 'string' && body.includes('![[')) for (const n of attachmentNames(body)) out.add(n);
  };
  await db.notes.each((n) => add(n.body));
  await db.noteTemplates.each((t) => add(t.body));
  await db.noteRevisions.each((r) => add(r.body));
  return out;
}

/**
 * Deletes attachments no note, template or revision references any more (e.g. the image
 * was removed from the text, or the note was deleted on another device). `minAgeMs`
 * protects attachments that were just added and whose reference may not be saved yet.
 */
export async function pruneOrphanAttachments(minAgeMs = 24 * 60 * 60_000): Promise<number> {
  return db.transaction('rw', [db.noteAttachments, db.notes, db.noteTemplates, db.noteRevisions], async () => {
    const used = await referencedAttachmentNames();
    const cutoff = now() - minAgeMs;
    const orphans = (await db.noteAttachments.where('createdAt').below(cutoff).primaryKeys()).filter((k) => !used.has(k as string)) as string[];
    if (orphans.length) await db.noteAttachments.bulkDelete(orphans);
    return orphans.length;
  });
}
