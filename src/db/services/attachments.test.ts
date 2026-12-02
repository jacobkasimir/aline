import { beforeEach, describe, expect, it } from 'vitest';
import Dexie from 'dexie';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { AlineDB, __setDb, db, SCHEMA_V3, SCHEMA_VERSION } from '../db';
import { SYNC_TABLE_NAMES } from '../../../shared/sync/schema.ts';
import { addAttachment, pruneOrphanAttachments } from './attachments';
import { createBackup, restoreBackup, validateBackup } from './backup';
import { createNote, deleteFolder, createFolder, deleteNote, restoreDeletedNote, saveNote } from './notes';
import { applyMarkdownImport, exportVault, planImport, BACKUP_PATH } from './vault';

beforeEach(async () => {
  __setDb(new AlineDB(`att-${Math.random()}`));
  await db.open();
});

const bytes = (...xs: number[]) => new Uint8Array(xs);
/** IndexedDB (fake-indexeddb) clones into another realm's Uint8Array: compare contents. */
const arr = (x: Uint8Array) => Array.from(x);
const asFile = (name: string, data: Uint8Array | string) => new File([data], name);
const img = (data = bytes(1, 2, 3)) => addAttachment({ data, mime: 'image/jpeg', ext: 'jpg' });

describe('schema v5', () => {
  it('upgrades a v4 database without touching notes; attachments are not synced', async () => {
    const name = `v4-${Math.random()}`;
    const v4 = new Dexie(name);
    v4.version(4).stores(SCHEMA_V3);
    await v4.open();
    const n = { id: 'n1', title: 'Alt', folderId: null, tags: ['a'], pinned: true, favorite: false, archived: false, body: '- [ ] x', properties: { s: 1 }, rev: 3, createdAt: 1, updatedAt: 2 };
    await v4.table('notes').add(n);
    v4.close();
    const v5 = new AlineDB(name);
    await v5.open();
    expect(SCHEMA_VERSION).toBe(5);
    expect(v5.verno).toBe(5);
    expect(await v5.notes.get('n1')).toEqual(n);
    expect(await v5.noteAttachments.count()).toBe(0);
    expect(v5.tables.map((t) => t.name)).toContain('noteAttachments');
    expect(SYNC_TABLE_NAMES).not.toContain('noteAttachments');
    // Writing an attachment queues nothing for sync.
    await v5.noteAttachments.add({ id: 'bild-x.jpg', mime: 'image/jpeg', data: bytes(1), size: 1, createdAt: 1 });
    expect(await v5.syncOutbox.count()).toBe(0);
    v5.close();
  });
});

describe('attachment lifecycle', () => {
  it('stores binary data under a unique file name', async () => {
    const a = await img(bytes(9, 8, 7));
    expect(a.id).toMatch(/^bild-[a-z0-9]{10}\.jpg$/);
    const back = await db.noteAttachments.get(a.id);
    expect(arr(back!.data)).toEqual([9, 8, 7]);
    expect(back!.size).toBe(3);
  });

  it('deleting a note deletes the attachments only it used; undo brings them back', async () => {
    const own = await img();
    const shared = await img();
    const n = await createNote({ title: 'Mit Bildern', body: `![[${own.id}]]\n![[${shared.id}]]` });
    await createNote({ title: 'Andere', body: `![[${shared.id}]]` });
    const deleted = await deleteNote(n.id);
    expect(deleted!.attachments.map((a) => a.id)).toEqual([own.id]);
    expect(await db.noteAttachments.get(own.id)).toBeUndefined();
    expect(await db.noteAttachments.get(shared.id)).toBeDefined();
    await restoreDeletedNote(deleted!);
    expect((await db.notes.get(n.id))!.title).toBe('Mit Bildern');
    expect(await db.noteAttachments.get(own.id)).toBeDefined();
  });

  it('an image still referenced by a saved revision is kept', async () => {
    const a = await img();
    const n = await createNote({ title: 'x', body: `![[${a.id}]]` });
    const other = await createNote({ title: 'y', body: `![[${a.id}]]` });
    await saveNote(other.id, other.rev, { body: 'Bild entfernt' }); // revision keeps the old body
    await deleteNote(n.id);
    expect(await db.noteAttachments.get(a.id)).toBeDefined();
  });

  it('deleting a folder with its notes removes their attachments', async () => {
    const f = await createFolder('F', null);
    const a = await img();
    await createNote({ title: 'a', folderId: f.id, body: `![[${a.id}]]` });
    await createNote({ title: 'b', folderId: f.id, body: `![[${a.id}]]` });
    await deleteFolder(f.id, 'delete');
    expect(await db.noteAttachments.count()).toBe(0);
  });

  it('prunes old unreferenced attachments but keeps fresh and used ones', async () => {
    const used = await img();
    const orphan = await img();
    const fresh = await img();
    await db.noteAttachments.update(used.id, { createdAt: 1 });
    await db.noteAttachments.update(orphan.id, { createdAt: 1 });
    await createNote({ title: 'n', body: `![[${used.id}]]` });
    expect(await pruneOrphanAttachments()).toBe(1);
    expect((await db.noteAttachments.toCollection().primaryKeys()).sort()).toEqual([fresh.id, used.id].sort());
  });
});

describe('backup', () => {
  it('contains attachments as base64 and restores the bytes', async () => {
    const a = await img(bytes(0, 255, 128, 7));
    await createNote({ title: 'n', body: `![[${a.id}]]` });
    const backup = await createBackup();
    expect(backup.attachments).toBe('inline');
    const row = backup.data.noteAttachments![0] as { id: string; data: string };
    expect(row).toMatchObject({ id: a.id, data: 'AP+ABw==' });
    const report = validateBackup(JSON.stringify(backup));
    expect(report.ok).toBe(true);
    await db.noteAttachments.clear();
    await restoreBackup(report);
    expect(arr((await db.noteAttachments.get(a.id))!.data)).toEqual(arr(bytes(0, 255, 128, 7)));
  });

  it('rejects broken attachment rows', () => {
    const file = { format: 'aline-backup', formatVersion: 1, schemaVersion: 5, data: { noteAttachments: [{ id: '../x.jpg', data: 'AA==' }, { id: 'ok.exe', data: 'AA==' }] } };
    const r = validateBackup(JSON.stringify(file));
    expect(r.ok).toBe(false);
    expect(r.errors.join(' ')).toContain('ungültiger Dateiname');
  });

  it('older backups (schema 4) without attachments still validate', async () => {
    const b = await createBackup();
    delete (b.data as Record<string, unknown>).noteAttachments;
    const r = validateBackup(JSON.stringify({ ...b, schemaVersion: 4 }));
    expect(r.ok).toBe(true);
    expect(r.counts.noteAttachments).toBe(0);
  });
});

describe('vault export / import', () => {
  it('writes attachments to Anhänge/ (not into the JSON) and restores them from the ZIP', async () => {
    const a = await img(bytes(5, 6, 7));
    await createNote({ title: 'Foto', body: `Hier: ![[${a.id}]]` });
    const { data, attachments } = await exportVault();
    expect(attachments).toBe(1);
    const files = unzipSync(data);
    expect(files[`Anhänge/${a.id}`]).toEqual(bytes(5, 6, 7));
    const json = JSON.parse(strFromU8(files[BACKUP_PATH]!));
    expect(json.attachments).toBe('vault');
    expect(json.data.noteAttachments).toBeUndefined();
    expect(strFromU8(files['Notizen/Foto.md']!)).toContain(`![[${a.id}]]`);

    __setDb(new AlineDB(`att-restore-${Math.random()}`));
    await db.open();
    const plan = await planImport([asFile('aline.zip', data)]);
    expect(plan.kind).toBe('backup');
    if (plan.kind !== 'backup') return;
    expect(plan.report.counts.noteAttachments).toBe(1);
    await restoreBackup(plan.report);
    expect(arr((await db.noteAttachments.get(a.id))!.data)).toEqual(arr(bytes(5, 6, 7)));
    expect((await db.notes.toArray())[0]!.body).toContain(a.id);
  });

  it('imports images embedded by Obsidian notes; same name with other content gets a new name', async () => {
    await db.noteAttachments.add({ id: 'foto.png', mime: 'image/png', data: bytes(1), size: 1, createdAt: 1 });
    await db.noteAttachments.add({ id: 'gleich.png', mime: 'image/png', data: bytes(4, 4), size: 2, createdAt: 1 });
    const zip = zipSync({
      'Vault/Reise.md': strToU8('![[foto.png]]\n![[Bilder/karte.jpg|400]]\n![[gleich.png]]\n![[fehlt.png]]'),
      'Vault/Bilder/karte.jpg': bytes(2, 2),
      'Vault/Bilder/foto.png': bytes(3, 3, 3),
      'Vault/gleich.png': bytes(4, 4),
      'Vault/unbenutzt.png': bytes(9),
    });
    const plan = await planImport([asFile('vault.zip', zip)]);
    if (plan.kind !== 'markdown') throw new Error('expected markdown');
    expect(plan.attachments.map((a) => a.name).sort()).toEqual(['foto.png', 'gleich.png', 'karte.jpg']);
    const res = await applyMarkdownImport(plan);
    expect(res.attachments).toBe(2); // karte.jpg + renamed foto; gleich.png is identical and reused
    const note = (await db.notes.toArray()).find((n) => n.title === 'Reise')!;
    expect(note.body).toBe('![[foto-2.png]]\n![[Bilder/karte.jpg|400]]\n![[gleich.png]]\n![[fehlt.png]]');
    expect(arr((await db.noteAttachments.get('foto-2.png'))!.data)).toEqual(arr(bytes(3, 3, 3)));
    expect(arr((await db.noteAttachments.get('foto.png'))!.data)).toEqual(arr(bytes(1)));
    expect((await db.noteAttachments.get('karte.jpg'))!.mime).toBe('image/jpeg');
    expect(await db.noteAttachments.get('unbenutzt.png')).toBeUndefined();
  });
});
