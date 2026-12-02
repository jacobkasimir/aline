/**
 * Conversion of the former block/field note format (schema ≤ 3) to Markdown + properties.
 * Used by the v4 database migration, when importing old backups and when old-format
 * records arrive from a sync server. Defensive: tolerates partial or malformed content.
 *
 * Mapping:
 *  - text blocks → Markdown (headings, lists, checklists, quotes, callouts as `> [!note]`,
 *    code fences, tables, dividers); sections → `## Title` followed by their content
 *  - fields (anywhere) → properties (YAML frontmatter), keyed by label
 *  - links and reference fields → `[[Title]]` wiki links where the target is a note or task
 */
import type { ItemRef, NoteProperties, PropertyValue } from '../db/types';
import { minorToDecimalString } from './money';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown) => (typeof v === 'string' ? v : '');

export type RefTitle = (ref: ItemRef) => { title: string; linkable: boolean } | null;

function refText(ref: unknown, resolve: RefTitle, label?: string): string {
  if (!isObj(ref) || typeof ref.type !== 'string' || typeof ref.id !== 'string') return label ?? '';
  const r = resolve(ref as unknown as ItemRef);
  if (!r) return label ? `${label} (Eintrag nicht mehr vorhanden)` : '(Eintrag nicht mehr vorhanden)';
  if (!r.linkable) return label ?? r.title;
  return label && label !== r.title ? `[[${r.title}|${label}]]` : `[[${r.title}]]`;
}

function fieldValue(f: Obj, resolve: RefTitle): PropertyValue {
  const v = f.value;
  const options = Array.isArray(f.options) ? (f.options as Obj[]) : [];
  const label = (id: unknown) => str(options.find((o) => o.id === id)?.label);
  if (v === null || v === undefined || v === '') return null;
  switch (f.type) {
    case 'number':
      return typeof v === 'number' ? v : Number(v) || null;
    case 'checkbox':
      return !!v;
    case 'select':
      return label(v) || null;
    case 'multiselect':
      return Array.isArray(v) ? v.map(label).filter(Boolean) : [];
    case 'currency':
      return isObj(v) && typeof v.amountMinor === 'number' && typeof v.currency === 'string' ? `${minorToDecimalString(v.amountMinor, v.currency)} ${v.currency}` : null;
    case 'reference':
      return refText(v, resolve) || null;
    default:
      return typeof v === 'string' || typeof v === 'number' ? String(v) : JSON.stringify(v);
  }
}

export function legacyContentToMarkdown(content: unknown, resolve: RefTitle): { body: string; properties: NoteProperties } {
  const properties: NoteProperties = {};
  const lines: string[] = [];
  const addProperty = (rawLabel: string, value: PropertyValue) => {
    const base = rawLabel.trim().replace(/:/g, '') || 'Feld';
    let key = base;
    for (let i = 2; key in properties; i++) key = `${base} (${i})`;
    properties[key] = value;
  };
  const items = (b: Obj) => (Array.isArray(b.items) ? (b.items as Obj[]) : []);

  const emit = (blocks: unknown[]) => {
    for (const b of blocks) {
      if (!isObj(b)) continue;
      switch (b.type) {
        case 'paragraph':
          lines.push(str(b.text), '');
          break;
        case 'heading':
          lines.push(`${'#'.repeat(Math.min(3, Math.max(1, Number(b.level) || 2)))} ${str(b.text)}`, '');
          break;
        case 'bullet':
          items(b).forEach((i) => lines.push(`- ${str(i.text)}`));
          lines.push('');
          break;
        case 'numbered':
          items(b).forEach((i, n) => lines.push(`${n + 1}. ${str(i.text)}`));
          lines.push('');
          break;
        case 'checklist':
          items(b).forEach((i) => lines.push(`- [${i.checked ? 'x' : ' '}] ${str(i.text)}`));
          lines.push('');
          break;
        case 'quote':
          str(b.text).split('\n').forEach((l) => lines.push(`> ${l}`));
          lines.push('');
          break;
        case 'callout':
          lines.push('> [!note]');
          str(b.text).split('\n').forEach((l) => lines.push(`> ${l}`));
          lines.push('');
          break;
        case 'divider':
          lines.push('---', '');
          break;
        case 'code':
          lines.push('```', str(b.text), '```', '');
          break;
        case 'table': {
          const rows = Array.isArray(b.rows) ? (b.rows as unknown[]).filter(Array.isArray).map((r) => (r as unknown[]).map((c) => str(c).replaceAll('|', '\\|').replace(/\n/g, ' '))) : [];
          rows.forEach((r, i) => {
            lines.push(`| ${r.join(' | ')} |`);
            if (i === 0) lines.push(`|${r.map(() => ' --- ').join('|')}|`);
          });
          lines.push('');
          break;
        }
        case 'field':
          if (isObj(b.field)) addProperty(str(b.field.label), fieldValue(b.field, resolve));
          break;
        case 'link':
          lines.push(refText(b.target, resolve, str(b.label) || undefined), '');
          break;
        case 'section':
          lines.push(`## ${str(b.title)}`, '');
          emit(Array.isArray(b.children) ? b.children : []);
          break;
        default:
          break;
      }
    }
  };
  emit(isObj(content) && Array.isArray(content.blocks) ? content.blocks : []);
  const body = lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return { body: body ? `${body}\n` : '', properties };
}

/**
 * Brings a note-like record (note, template, revision) into the Markdown shape.
 * Records that already have a `body` are returned unchanged (apart from defaults).
 */
export function normaliseNoteRecord<T extends Obj>(rec: T, resolve: RefTitle): T & { body: string; properties: NoteProperties } {
  const r = rec as Obj;
  if (typeof r.body === 'string') {
    const { content: _stale, ...rest } = r;
    return { ...(rest as T), body: r.body, properties: isObj(r.properties) ? (r.properties as NoteProperties) : {} };
  }
  const { body, properties } = legacyContentToMarkdown(r.content, resolve);
  const { content: _legacy, ...rest } = r;
  return { ...(rest as T), body, properties };
}
