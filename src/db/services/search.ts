import { db } from '../db';
import { markdownPlainText } from '../../domain/markdown';
import { minorToDecimalString } from '../../domain/money';

export type SearchType = 'task' | 'habit' | 'note' | 'transaction' | 'folder' | 'tag';

export interface SearchDoc {
  type: SearchType;
  id: string;
  title: string;
  subtitle: string;
  path: string;
  /** Normalized searchable text. */
  hay: string;
  archived?: boolean;
}

export function normalize(s: string): string {
  return s.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/ß/g, 'ss');
}

/** Loads a compact in-memory index. Called on open and when data changes — not on every keystroke. */
export async function buildIndex(): Promise<SearchDoc[]> {
  const [tasks, habits, notes, txs, projects, groups, folders, categories] = await Promise.all([
    db.tasks.toArray(),
    db.habits.toArray(),
    db.notes.toArray(),
    db.transactions.orderBy('date').reverse().limit(5000).toArray(),
    db.projects.toArray(),
    db.habitGroups.toArray(),
    db.noteFolders.toArray(),
    db.categories.toArray(),
  ]);
  const catName = new Map(categories.map((c) => [c.id, c.name]));
  const docs: SearchDoc[] = [];
  const tags = new Set<string>();
  for (const t of tasks) {
    t.tags.forEach((x) => tags.add(x));
    docs.push({ type: 'task', id: t.id, title: t.title, subtitle: [t.status === 'done' ? 'Erledigt' : '', t.dueDate ?? '', ...t.tags.map((x) => `#${x}`)].filter(Boolean).join(' · '), path: `/tasks?task=${t.id}`, hay: normalize(`${t.title} ${t.description} ${t.tags.join(' ')} ${t.checklist.map((c) => c.text).join(' ')}`) });
  }
  for (const h of habits) docs.push({ type: 'habit', id: h.id, title: h.name, subtitle: h.description, path: `/habits/${h.id}`, hay: normalize(`${h.name} ${h.description}`), archived: h.archived });
  for (const n of notes) {
    n.tags.forEach((x) => tags.add(x));
    const text = markdownPlainText(n.body);
    const props = Object.entries(n.properties ?? {}).filter(([, v]) => v !== null && v !== '').map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(', ') : String(v)}`);
    docs.push({ type: 'note', id: n.id, title: n.title || 'Ohne Titel', subtitle: props.slice(0, 2).join(' · ') || text.slice(0, 80), path: `/notes/${n.id}`, hay: normalize(`${n.title} ${text} ${props.join(' ')} ${n.tags.join(' ')}`), archived: n.archived });
  }

  for (const t of txs) {
    const amt = minorToDecimalString(t.amountMinor, t.currency, ',');
    docs.push({ type: 'transaction', id: t.id, title: t.title, subtitle: `${t.date} · ${t.type === 'income' ? '+' : '−'}${amt} ${t.currency}${t.categoryId ? ` · ${catName.get(t.categoryId) ?? ''}` : ''}`, path: `/finance/transactions?tx=${t.id}`, hay: normalize(`${t.title} ${t.notes ?? ''} ${t.paymentMethod ?? ''} ${amt} ${t.categoryId ? catName.get(t.categoryId) ?? '' : ''}`) });
  }
  for (const p of projects) docs.push({ type: 'folder', id: p.id, title: p.name, subtitle: 'Aufgabenprojekt', path: `/tasks?view=project:${p.id}`, hay: normalize(p.name), archived: p.archived });
  for (const g of groups) docs.push({ type: 'folder', id: g.id, title: g.name, subtitle: 'Gewohnheitsgruppe', path: `/habits?group=${g.id}`, hay: normalize(g.name), archived: g.archived });
  for (const f of folders) docs.push({ type: 'folder', id: f.id, title: f.name, subtitle: 'Notizordner', path: `/notes?folder=${f.id}`, hay: normalize(f.name), archived: f.archived });
  for (const tag of tags) docs.push({ type: 'tag', id: tag, title: `#${tag}`, subtitle: 'Schlagwort', path: `/tasks?tag=${encodeURIComponent(tag)}`, hay: normalize(tag) });
  return docs;
}

export function searchIndex(docs: SearchDoc[], query: string, types?: SearchType[], limitPerType = 8): SearchDoc[] {
  const terms = normalize(query).split(/\s+/).filter(Boolean);
  if (!terms.length) return [];
  const scored: { d: SearchDoc; s: number }[] = [];
  for (const d of docs) {
    if (types?.length && !types.includes(d.type)) continue;
    if (!terms.every((t) => d.hay.includes(t))) continue;
    const title = normalize(d.title);
    let s = 0;
    for (const t of terms) s += title.startsWith(t) ? 3 : title.includes(t) ? 2 : 1;
    if (d.archived) s -= 2;
    scored.push({ d, s });
  }
  scored.sort((a, b) => b.s - a.s);
  const perType = new Map<string, number>();
  const out: SearchDoc[] = [];
  for (const { d } of scored) {
    const c = perType.get(d.type) ?? 0;
    if (c >= limitPerType) continue;
    perType.set(d.type, c + 1);
    out.push(d);
  }
  return out;
}
