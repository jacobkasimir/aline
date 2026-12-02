import { beforeEach, describe, expect, it } from 'vitest';
import { strFromU8, unzipSync, zipSync, strToU8 } from 'fflate';
import { AlineDB, __setDb, db } from '../db';
import { createFolder, createNote } from './notes';
import { createTask } from './tasks';
import { applyMarkdownImport, exportVault, parseMarkdownFile, planImport, BACKUP_PATH } from './vault';

beforeEach(async () => {
  __setDb(new AlineDB(`vault-${Math.random()}`));
  await db.open();
});

const asFile = (name: string, data: Uint8Array | string) => new File([data], name);

describe('vault export', () => {
  it('writes one .md per note and task (Obsidian layout) plus the complete backup', async () => {
    const f = await createFolder('Uni', null);
    await createNote({ title: 'Plan: Woche', folderId: f.id, body: 'Mit [[Steuer]]', properties: { status: 'offen', zahl: 3 }, tags: ['x'] });
    await createTask({ title: 'Steuer', checklist: [{ id: 'c', text: 'Belege', done: false }] });
    const { data, notes, tasks } = await exportVault();
    expect([notes, tasks]).toEqual([1, 1]);
    const files = unzipSync(data);
    const note = strFromU8(files['Notizen/Uni/Plan- Woche.md']!);
    expect(note).toMatch(/^---\nstatus: offen\nzahl: 3\ntags:\n {2}- x\naline-id: /);
    expect(note.endsWith('---\n\nMit [[Steuer]]')).toBe(true);
    expect(strFromU8(files['Aufgaben/Steuer.md']!)).toContain('- [ ] Belege');
    expect(JSON.parse(strFromU8(files[BACKUP_PATH]!)).data.notes).toHaveLength(1);
  });
});

describe('vault import', () => {
  it('an Aline ZIP is recognised as a complete backup', async () => {
    await createNote({ title: 'a' });
    const { data } = await exportVault();
    const plan = await planImport([asFile('aline.zip', data)]);
    expect(plan.kind).toBe('backup');
    if (plan.kind === 'backup') expect(plan.report.ok).toBe(true);
  });

  it('adds notes from an Obsidian vault, creates folders, keeps properties, skips known ids', async () => {
    await createNote({ title: 'Schon da' });
    const existing = (await db.notes.toArray())[0]!;
    const zip = zipSync({
      'Mein Vault/Projekte/Website.md': strToU8('---\nstatus: aktiv\ntags: [web, "#arbeit"]\n---\nSiehe [[Ideen]]'),
      'Mein Vault/Ideen.md': strToU8('Nur Text'),
      'Mein Vault/.obsidian/workspace.md': strToU8('ignorieren'),
      'Mein Vault/Doppelt.md': strToU8(`---\naline-id: ${existing.id}\n---\nx`),
      'Mein Vault/Aufgaben/Zahnarzt.md': strToU8('---\ntyp: aufgabe\nstatus: erledigt\nfällig: 2026-12-03\n---\n- [x] Termin'),
    });
    const plan = await planImport([asFile('vault.zip', zip)]);
    expect(plan.kind).toBe('markdown');
    if (plan.kind !== 'markdown') return;
    expect([plan.notes.length, plan.tasks.length, plan.skipped]).toEqual([2, 1, 1]);
    await applyMarkdownImport(plan);
    const site = (await db.notes.toArray()).find((n) => n.title === 'Website')!;
    expect(site).toMatchObject({ body: 'Siehe [[Ideen]]', properties: { status: 'aktiv' }, tags: ['web', 'arbeit'] });
    expect((await db.noteFolders.get(site.folderId!))!.name).toBe('Projekte');
    const ideen = (await db.notes.toArray()).find((n) => n.title === 'Ideen')!;
    expect(await db.links.where('fromKey').equals(`note:${site.id}`).first()).toMatchObject({ toKey: `note:${ideen.id}` });
    expect((await db.tasks.toArray())[0]).toMatchObject({ title: 'Zahnarzt', status: 'done', dueDate: '2026-12-03', checklist: [{ text: 'Termin', done: true }] });
  });

  it('keeps a file with broken YAML as plain text', () => {
    expect(parseMarkdownFile('a/b.md', '---\n: : [\n---\nText')).toMatchObject({ title: 'b', body: '---\n: : [\n---\nText', meta: {} });
  });
});
