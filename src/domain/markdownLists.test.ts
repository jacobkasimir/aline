import { describe, expect, it } from 'vitest';
import {
  applyTextEdit,
  attachmentNames,
  attachmentRefs,
  extractWikiLinks,
  firstAttachmentName,
  listEnter,
  markdownPlainText,
  moveCheckedToBottom,
  renameAttachmentRefs,
  setAllTasks,
  shareableText,
  toggleChecklist,
  type TextEdit,
} from './markdown';
import { base64ToBytes, bytesToBase64, fitWithin, newAttachmentName, uniqueAttachmentName, mimeForName, safeAttachmentName } from './attachments';

/** Applies listEnter at the `|` marker and returns the text with the new caret as `|`. */
function enter(src: string): string | null {
  const pos = src.indexOf('|');
  const text = src.replace('|', '');
  const e = listEnter(text, pos);
  if (!e) return null;
  const out = applyTextEdit(text, e);
  return out.slice(0, e.selStart) + '|' + out.slice(e.selStart);
}

const show = (text: string, e: TextEdit) => {
  const out = applyTextEdit(text, e);
  return out.slice(0, e.selStart) + '|' + out.slice(e.selStart);
};

describe('list continuation (Enter)', () => {
  it('continues checklists with an open item, also after a checked one', () => {
    expect(enter('- [ ] Milch|')).toBe('- [ ] Milch\n- [ ] |');
    expect(enter('- [x] Brot|\n- [ ] Käse')).toBe('- [x] Brot\n- [ ] |\n- [ ] Käse');
  });

  it('continues bullets and numbered lists (with the next number)', () => {
    expect(enter('* eins|')).toBe('* eins\n* |');
    expect(enter('1. eins|')).toBe('1. eins\n2. |');
    expect(enter('9) neun|')).toBe('9) neun\n10) |');
    expect(enter('  - verschachtelt|')).toBe('  - verschachtelt\n  - |');
  });

  it('splits an item when the caret is in the middle', () => {
    expect(enter('- [ ] Äpfel |Birnen')).toBe('- [ ] Äpfel\n- [ ] |Birnen');
  });

  it('an empty item ends the list', () => {
    expect(enter('- [ ] Milch\n- [ ] |')).toBe('- [ ] Milch\n|');
    expect(enter('- a\n- |\nweiter')).toBe('- a\n|\nweiter');
    expect(enter('1. a\n2. |')).toBe('1. a\n|');
    expect(enter('- [ ]|')).toBe('|');
  });

  it('an empty nested item moves one level out', () => {
    expect(enter('- a\n  - b\n  - |')).toBe('- a\n  - b\n- |');
    expect(enter('- [ ] a\n\t- [ ] |')).toBe('- [ ] a\n- [ ] |');
  });

  it('does nothing outside lists, in the marker, in code or with a selection', () => {
    expect(enter('Nur Text|')).toBeNull();
    expect(enter('-| [ ] a')).toBeNull();
    expect(enter('```\n- a|\n```')).toBeNull();
    expect(listEnter('- abc', 3, 5)).toBeNull();
    expect(enter('-kein Abstand|')).toBeNull();
  });
});

describe('checklist button', () => {
  it('turns a plain line or a bullet into an open item, keeping the caret in the text', () => {
    expect(show('Milch', toggleChecklist('Milch', 2))).toBe('- [ ] Mi|lch');
    expect(show('- Milch', toggleChecklist('- Milch', 7))).toBe('- [ ] Milch|');
    expect(show('', toggleChecklist('', 0))).toBe('- [ ] |');
  });

  it('removes the checklist marker when the line is already an item', () => {
    expect(show('- [x] Milch', toggleChecklist('- [x] Milch', 8))).toBe('Mi|lch');
    expect(show('  - [ ] a', toggleChecklist('  - [ ] a', 1))).toBe('  |a');
  });

  it('converts all selected lines, skipping empty ones', () => {
    const text = 'a\n\n- b\nc';
    const e = toggleChecklist(text, 0, text.length);
    expect(applyTextEdit(text, e)).toBe('- [ ] a\n\n- [ ] b\n- [ ] c');
    const back = applyTextEdit(applyTextEdit(text, e), toggleChecklist(applyTextEdit(text, e), 0, 25));
    expect(back).toBe('a\n\nb\nc');
  });
});

describe('Erledigte nach unten', () => {
  it('moves checked items below open ones in each list, keeping order and sub-items', () => {
    const md = ['# Einkauf', '- [x] Brot', '- [ ] Milch', '  - fettarm', '- [x] Käse', '- [ ] Eier', '', 'Text', '', '1. [x] eins', '2. [ ] zwei'].join('\n');
    expect(moveCheckedToBottom(md)).toBe(['# Einkauf', '- [ ] Milch', '  - fettarm', '- [ ] Eier', '- [x] Brot', '- [x] Käse', '', 'Text', '', '2. [ ] zwei', '1. [x] eins'].join('\n'));
  });

  it('sorts nested checklists too and leaves code blocks alone', () => {
    const md = ['- [ ] Projekt', '  - [x] fertig', '  - [ ] offen', '```', '- [x] a', '- [ ] b', '```'].join('\n');
    expect(moveCheckedToBottom(md)).toBe(['- [ ] Projekt', '  - [ ] offen', '  - [x] fertig', '```', '- [x] a', '- [ ] b', '```'].join('\n'));
  });

  it('is a no-op without checked items', () => {
    const md = '- [ ] a\n- [ ] b\n';
    expect(moveCheckedToBottom(md)).toBe(md);
  });

  it('checks / unchecks everything', () => {
    expect(setAllTasks('- [ ] a\n- [x] b\n`- [ ] c`', true)).toBe('- [x] a\n- [x] b\n`- [ ] c`');
    expect(setAllTasks('- [x] a\n* [X] b', false)).toBe('- [ ] a\n* [ ] b');
  });
});

describe('attachment references', () => {
  const md = 'Foto:\n![[bild-abc.jpg]]\n![[Anhänge/skizze-1.png|300]]\n![[Andere Notiz]]\n`![[code.jpg]]`\n[[Link]]';

  it('finds image embeds (basename, width), not note embeds or code', () => {
    expect(attachmentRefs(md).map((r) => [r.name, r.width])).toEqual([['bild-abc.jpg', undefined], ['skizze-1.png', 300]]);
    expect([...attachmentNames(md)]).toEqual(['bild-abc.jpg', 'skizze-1.png']);
    expect(firstAttachmentName(md)).toBe('bild-abc.jpg');
    expect(firstAttachmentName('nichts')).toBeNull();
  });

  it('image embeds are not wiki links; note embeds still are', () => {
    expect(extractWikiLinks(md).map((l) => l.title)).toEqual(['Andere Notiz', 'Link']);
  });

  it('are hidden in plain-text previews', () => {
    expect(markdownPlainText('![[bild-abc.jpg]]\nHallo')).toBe('Hallo');
  });

  it('can be renamed (import collisions), keeping the size', () => {
    expect(renameAttachmentRefs(md, new Map([['skizze-1.png', 'skizze-1-2.png']]))).toContain('![[skizze-1-2.png|300]]');
  });

  it('share text lists images by name', () => {
    expect(shareableText('Titel', 'A\n![[bild-abc.jpg]]')).toBe('Titel\n\nA\n[Bild: bild-abc.jpg]');
    expect(shareableText('', 'nur Text')).toBe('nur Text');
  });
});

describe('attachment helpers', () => {
  it('downscales the longer edge, never upscales', () => {
    expect(fitWithin(4032, 3024, 2000)).toEqual({ width: 2000, height: 1500, scaled: true });
    expect(fitWithin(1000, 3000, 2000)).toEqual({ width: 667, height: 2000, scaled: true });
    expect(fitWithin(800, 600, 2000)).toEqual({ width: 800, height: 600, scaled: false });
  });

  it('names, mime types and collisions', () => {
    expect(newAttachmentName('bild', 'jpg', () => 0)).toBe('bild-aaaaaaaaaa.jpg');
    expect(mimeForName('x.JPEG')).toBe('image/jpeg');
    expect(mimeForName('x.unknown')).toBe('application/octet-stream');
    const taken = new Set(['a.png', 'a-2.png']);
    expect(uniqueAttachmentName('a.png', (n) => taken.has(n))).toBe('a-3.png');
    expect(safeAttachmentName('ord/ner:bild[1].png')).toBe('ord-ner-bild-1-.png');
  });

  it('base64 round trip (also for large data)', () => {
    const bytes = new Uint8Array(100_000).map((_, i) => (i * 31) % 256);
    expect(base64ToBytes(bytesToBase64(bytes))).toEqual(bytes);
  });
});
