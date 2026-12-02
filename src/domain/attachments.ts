/**
 * Note attachments (photos, sketches). Pure helpers, no DOM, no database.
 *
 * Attachments are stored locally (IndexedDB table `noteAttachments`) under their file name
 * and referenced from Markdown Obsidian-style as `![[bild-xyz.jpg]]`.
 */

const MIME: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  bmp: 'image/bmp',
  svg: 'image/svg+xml',
};

export function mimeForName(name: string): string {
  const ext = /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase() ?? '';
  return MIME[ext] ?? 'application/octet-stream';
}

export function extForMime(mime: string): string {
  if (mime === 'image/jpeg') return 'jpg';
  if (mime === 'image/svg+xml') return 'svg';
  return /^image\/([a-z0-9]+)$/.exec(mime)?.[1] ?? 'bin';
}

const ALPHABET = 'abcdefghijkmnpqrstuvwxyz23456789';

/** New, practically unique file name such as `bild-k3m9x2ab.jpg`. */
export function newAttachmentName(prefix: 'bild' | 'skizze', ext: string, random: () => number = Math.random): string {
  let id = '';
  for (let i = 0; i < 10; i++) id += ALPHABET[Math.floor(random() * ALPHABET.length)];
  return `${prefix}-${id}.${ext}`;
}

/** Characters that break `![[…]]` or file systems are replaced (same rules as note file names). */
export function safeAttachmentName(name: string): string {
  // eslint-disable-next-line no-control-regex -- control characters are invalid in file names
  const s = name.replace(/[\\/:*?"<>|#^[\]\u0000-\u001f]/g, '-').replace(/\s+/g, ' ').trim().replace(/^\.+/, '');
  return s.slice(-150) || 'anhang';
}

/** `bild.jpg` → `bild-2.jpg`, `bild-3.jpg` … until `taken` says no. */
export function uniqueAttachmentName(name: string, taken: (n: string) => boolean): string {
  if (!taken(name)) return name;
  const m = /^(.*?)(\.[^.]*)?$/.exec(name)!;
  for (let i = 2; ; i++) {
    const candidate = `${m[1]}-${i}${m[2] ?? ''}`;
    if (!taken(candidate)) return candidate;
  }
}

/** Target size for downscaling: the longer edge is at most `max`, aspect ratio kept, never upscaled. */
export function fitWithin(width: number, height: number, max: number): { width: number; height: number; scaled: boolean } {
  const long = Math.max(width, height);
  if (!(long > max)) return { width, height, scaled: false };
  const f = max / long;
  return { width: Math.max(1, Math.round(width * f)), height: Math.max(1, Math.round(height * f)), scaled: true };
}

export function bytesToBase64(bytes: Uint8Array): string {
  let bin = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  return btoa(bin);
}

export function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64.replace(/\s+/g, ''));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / 1024 / 1024).toFixed(1).replace('.', ',')} MB`;
}
