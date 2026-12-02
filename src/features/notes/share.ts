import type { Note } from '../../db/types';
import { shareableText } from '../../domain/markdown';

export type ShareResult = 'shared' | 'copied' | 'cancelled' | 'failed';

async function copy(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* fall through to the legacy path */
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

/**
 * "Teilen": the system share sheet (Web Share API) with title and Markdown text;
 * where that is not available, the Markdown is copied to the clipboard.
 * Images are local attachments and are referenced by name only.
 */
export async function shareNote(n: Pick<Note, 'title' | 'body'>): Promise<ShareResult> {
  const title = n.title.trim() || 'Ohne Titel';
  const text = shareableText(n.title, n.body);
  if (typeof navigator.share === 'function') {
    try {
      await navigator.share({ title, text });
      return 'shared';
    } catch (e) {
      if ((e as Error).name === 'AbortError') return 'cancelled';
      // NotAllowedError etc.: fall back to the clipboard.
    }
  }
  return (await copy(text)) ? 'copied' : 'failed';
}

export const SHARE_MESSAGES: Record<ShareResult, string | null> = {
  shared: null,
  cancelled: null,
  copied: 'Notiz als Markdown in die Zwischenablage kopiert',
  failed: 'Teilen ist in diesem Browser nicht möglich.',
};
