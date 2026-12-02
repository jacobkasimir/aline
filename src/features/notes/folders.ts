import type { NoteFolder } from '../../db/types';

export function folderPath(folders: NoteFolder[], id: string | null): NoteFolder[] {
  const byId = new Map(folders.map((f) => [f.id, f]));
  const out: NoteFolder[] = [];
  const seen = new Set<string>();
  let cur = id ? byId.get(id) : undefined;
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    out.unshift(cur);
    cur = cur.parentId ? byId.get(cur.parentId) : undefined;
  }
  return out;
}
