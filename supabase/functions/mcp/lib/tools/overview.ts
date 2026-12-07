import { defineTool } from './types.ts';

const str = (v: unknown, fallback = ''): string => (typeof v === 'string' ? v : fallback);
const notArchived = (d: Record<string, unknown>) => d.archived !== true;

export const overviewTools = [
  defineTool({
    name: 'get_overview',
    title: 'Get overview',
    description:
      'Start here. Returns the structure of the user\'s Aline data: note folders, note templates, projects, habit groups, habits, finance category names, the most used tags, the currency and reminders (read-only). ' +
      'Use the ids it returns for folderId, templateId, projectId and similar arguments. Finance amounts are never included.',
    input: {},
    annotations: { readOnlyHint: true },
    async run(_args, store) {
      const [folders, templates, projects, groups, habits, categories, notes, tasks, settings, reminders] = await Promise.all(
        (['noteFolders', 'noteTemplates', 'projects', 'habitGroups', 'habits', 'categories', 'notes', 'tasks', 'settings', 'reminders'] as const).map((t) => store.list(t)),
      );
      const counts = new Map<string, number>();
      for (const e of [...notes!, ...tasks!]) {
        const tags = e.data.tags;
        if (Array.isArray(tags)) for (const t of tags) if (typeof t === 'string' && t) counts.set(t, (counts.get(t) ?? 0) + 1);
      }
      const topTags = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 30).map(([t]) => t);
      const app = settings!.find((s) => s.id === 'app');
      return {
        noteFolders: folders!.filter((f) => notArchived(f.data)).map((f) => ({
          id: f.id, name: str(f.data.name), parentId: (f.data.parentId as string | null | undefined) ?? null,
          ...(typeof f.data.defaultTemplateId === 'string' ? { defaultTemplateId: f.data.defaultTemplateId } : {}),
        })),
        noteTemplates: templates!.map((t) => ({
          id: t.id, name: str(t.data.name), propertyNames: Object.keys((t.data.properties as Record<string, unknown> | undefined) ?? {}),
        })),
        projects: projects!.filter((p) => notArchived(p.data)).map((p) => ({ id: p.id, name: str(p.data.name) })),
        habitGroups: groups!.map((g) => ({ id: g.id, name: str(g.data.name) })),
        habits: habits!.map((h) => ({ id: h.id, name: str(h.data.name), trackingType: str(h.data.trackingType), archived: h.data.archived === true })),
        financeCategories: categories!.filter((c) => notArchived(c.data)).map((c) => ({ id: c.id, name: str(c.data.name), kind: str(c.data.kind) })),
        topTags,
        currency: str(app?.data.currency, 'EUR') || 'EUR',
        reminders: reminders!.map((r) => ({
          id: r.id, title: str(r.data.title), date: r.data.date, time: r.data.time, status: r.data.status,
          sourceType: r.data.sourceType, ...(r.data.sourceId ? { sourceId: r.data.sourceId } : {}),
        })),
      };
    },
  }),
];

