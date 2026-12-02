/**
 * Only http(s) and mailto links are rendered as clickable. Everything else
 * (javascript:, data:, vbscript:, file:, relative paths) is treated as text.
 */
export function safeExternalUrl(raw: string): string | null {
  const s = raw.trim();
  if (!s) return null;
  // Strip control characters and whitespace that browsers ignore in schemes.
  // eslint-disable-next-line no-control-regex -- stripping control characters is the point
  const cleaned = s.replace(/[\u0000-\u001f\u007f\s]/g, '');
  let url: URL;
  try {
    url = new URL(cleaned);
  } catch {
    return null;
  }
  if (url.protocol === 'http:' || url.protocol === 'https:' || url.protocol === 'mailto:') return url.href;
  return null;
}

/** Strips any HTML tags from imported text. Content is always rendered as text nodes, never as HTML. */
export function stripHtml(text: string): string {
  return text.replace(/<\/?[a-zA-Z][^>]*>/g, '');
}
