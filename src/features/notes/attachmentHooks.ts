import { useEffect, useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../../db/db';

/**
 * Object URLs for the named attachments (live). URLs are created per loaded record and
 * revoked when the set changes or the component unmounts. Missing names are absent from the map.
 */
export function useAttachmentUrls(names: readonly string[]): Map<string, string> {
  const key = [...new Set(names)].sort().join('\n');
  const rows = useLiveQuery(async () => (key ? (await db.noteAttachments.bulkGet(key.split('\n'))).filter((a) => !!a) : []), [key]);
  const [urls, setUrls] = useState<Map<string, string>>(() => new Map());
  useEffect(() => {
    const next = new Map<string, string>();
    for (const a of rows ?? []) next.set(a.id, URL.createObjectURL(new Blob([a.data], { type: a.mime })));
    setUrls(next);
    return () => {
      for (const u of next.values()) URL.revokeObjectURL(u);
    };
  }, [rows]);
  return urls;
}

export function useAttachmentUrl(name: string | null): string | null {
  const names = useMemo(() => (name ? [name] : []), [name]);
  const urls = useAttachmentUrls(names);
  return name ? urls.get(name) ?? null : null;
}
