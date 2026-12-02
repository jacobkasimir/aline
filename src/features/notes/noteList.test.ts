import { describe, expect, it } from 'vitest';
import { daysAgo, groupNotes, notePreview, relativeNoteDate } from './noteList';
import { renderMarkdown } from './markdownRender';

const now = new Date(2026, 11, 2, 15, 0); // Wed 2 Dec 2026, 15:00 local
const at = (y: number, m: number, d: number, h = 12) => new Date(y, m, d, h).getTime();
const note = (id: string, updatedAt: number, pinned = false) => ({ id, updatedAt, pinned });

describe('date grouping', () => {
  it('puts pinned first, then Heute, Gestern, 7 and 30 days, months of this year, then years', () => {
    const notes = [
      note('old', at(2024, 4, 1)),
      note('today', at(2026, 11, 2, 0)),
      note('pin', at(2025, 0, 1), true),
      note('yesterday', at(2026, 11, 1, 23)),
      note('week', at(2026, 10, 25)),
      note('month', at(2026, 10, 3)),
      note('sep', at(2026, 8, 10)),
      note('sep2', at(2026, 8, 20)),
      note('y25', at(2025, 11, 31)),
    ];
    const sections = groupNotes(notes, now);
    expect(sections.map((s) => [s.label, s.notes.map((n) => n.id)])).toEqual([
      ['Angeheftet', ['pin']],
      ['Heute', ['today']],
      ['Gestern', ['yesterday']],
      ['Letzte 7 Tage', ['week']],
      ['Letzte 30 Tage', ['month']],
      ['September', ['sep2', 'sep']],
      ['2025', ['y25']],
      ['2024', ['old']],
    ]);
  });

  it('counts calendar days, not 24-hour periods; future dates are today', () => {
    expect(daysAgo(at(2026, 11, 1, 23), new Date(2026, 11, 2, 0, 30))).toBe(1);
    expect(daysAgo(at(2026, 11, 5), now)).toBeLessThan(0);
    expect(groupNotes([note('f', at(2026, 11, 5))], now)[0]!.label).toBe('Heute');
  });

  it('no sections for an empty list', () => {
    expect(groupNotes([], now)).toEqual([]);
  });
});

describe('row text', () => {
  it('relative date: time today, Gestern, weekday this week, else date', () => {
    expect(relativeNoteDate(new Date(2026, 11, 2, 9, 5).getTime(), now)).toBe('09:05');
    expect(relativeNoteDate(at(2026, 11, 1), now)).toBe('Gestern');
    expect(relativeNoteDate(at(2026, 10, 28), now)).toBe('Samstag');
    expect(relativeNoteDate(at(2026, 10, 2), now)).toBe('02.11.26');
  });

  it('preview: plain text, title heading skipped, images hidden', () => {
    expect(notePreview({ title: 'Einkauf', body: '# Einkauf\n![[bild-a.jpg]]\n- [ ] **Milch**\n- [x] Brot' })).toBe('Milch · Brot');
    expect(notePreview({ title: 'x', body: 'a'.repeat(300) }, 50)).toHaveLength(50);
  });
});

describe('image embeds in the read view', () => {
  it('renders our object URL, or a placeholder when the image is not on this device', () => {
    const html = renderMarkdown('![[bild-a.jpg|200]] ![[fehlt.png]]', () => null, (n) => (n === 'bild-a.jpg' ? 'blob:http://localhost/123' : null));
    const div = document.createElement('div');
    div.innerHTML = html;
    const img = div.querySelector('img')!;
    expect(img.getAttribute('src')).toBe('blob:http://localhost/123');
    expect(img.getAttribute('width')).toBe('200');
    expect(div.querySelector('.md-image-missing')!.textContent).toContain('fehlt.png');
  });

  it('never accepts other URLs for attachments and still renders note embeds as links', () => {
    const html = renderMarkdown('![[bild-a.jpg]] ![[Notiz]]', () => null, () => 'javascript:alert(1)');
    expect(html).not.toContain('javascript:');
    expect(html).toContain('md-image-missing');
    expect(html).toContain('data-create="Notiz"');
  });
});
