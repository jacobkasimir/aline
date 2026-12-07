/**
 * Structure of a Markdown note: its headings (outline, `[[Note#Heading]]` targets) and plain
 * mentions of other notes' titles (Obsidian's "unlinked mentions"). Pure string functions.
 */
import { extractWikiLinks } from './markdown';

export interface NoteHeading {
  level: number;
  /** Heading text as written, without the `#` markers. */
  text: string;
  /** Unique anchor within the note (`h-…`), the same one the reading view puts on the heading. */
  slug: string;
  /** Offset of the heading line in the Markdown. */
  from: number;
}

/** Ranges of fenced code blocks (``` / ~~~). Headings and mentions inside them don't count. */
function fenceRanges(md: string): [number, number][] {
  const out: [number, number][] = [];
  const fence = /^(```|~~~)[^\n]*\n[\s\S]*?(?:^\1[^\n]*$|(?![\s\S]))/gm;
  for (const m of md.matchAll(fence)) out.push([m.index!, m.index! + m[0].length]);
  return out;
}

/**
 * Anchor for a heading text. Markdown markup (`**`, `[[ ]]`, `==` …) is dropped, so the raw
 * heading and its rendered text give the same anchor.
 */
export function headingSlug(text: string): string {
  const base = text
    .toLocaleLowerCase('de')
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .trim()
    .replace(/\s+/g, '-');
  return base || 'abschnitt';
}

/** Hands out unique anchors in document order: `ziele`, `ziele-2`, … */
export function slugger(): (text: string) => string {
  const seen = new Map<string, number>();
  return (text) => {
    const base = headingSlug(text);
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return n === 1 ? `h-${base}` : `h-${base}-${n}`;
  };
}

/** ATX headings (`# …` to `###### …`) outside code blocks, in document order. */
export function noteHeadings(md: string): NoteHeading[] {
  const fences = fenceRanges(md);
  const slug = slugger();
  const out: NoteHeading[] = [];
  for (const m of md.matchAll(/^(#{1,6})[ \t]+(.+?)[ \t]*#*[ \t]*$/gm)) {
    const from = m.index!;
    if (fences.some(([a, b]) => from >= a && from < b)) continue;
    const text = m[2]!.trim();
    if (!text) continue;
    out.push({ level: m[1]!.length, text, slug: slug(text), from });
  }
  return out;
}

/** The heading a `[[…#heading]]` link means: by text (case-insensitive) or by anchor. */
export function findHeading(md: string, heading: string): NoteHeading | null {
  const want = heading.trim().toLocaleLowerCase('de');
  if (!want) return null;
  const all = noteHeadings(md);
  const slug = `h-${headingSlug(heading)}`;
  return all.find((h) => h.text.toLocaleLowerCase('de') === want) ?? all.find((h) => h.slug === slug || h.slug === heading.trim()) ?? null;
}

// ---------------------------------------------------------------------------
// Unlinked mentions
// ---------------------------------------------------------------------------

/** Spans that never count as a mention: code, links, embeds, URLs and frontmatter. */
function protectedRanges(md: string): [number, number][] {
  const out = fenceRanges(md);
  const add = (re: RegExp) => { for (const m of md.matchAll(re)) out.push([m.index!, m.index! + m[0].length]); };
  add(/`[^`\n]+`/g);
  add(/!?\[\[[^\]\n]*\]\]/g);
  add(/\[[^\]\n]*\]\([^)\n]*\)/g);
  add(/\b(?:https?:\/\/|www\.)\S+/g);
  add(/^---\n[\s\S]*?\n---(?:\n|$)/g);
  return out;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Title mentions shorter than this are too likely to be ordinary words. */
export const MIN_MENTION_LENGTH = 3;

/**
 * First plain-text mention of `title` in `md` (case-insensitive, whole words), or null.
 * Mentions inside code, links or URLs are skipped.
 */
export function findUnlinkedMention(md: string, title: string): { start: number; end: number } | null {
  const t = title.trim();
  if (t.length < MIN_MENTION_LENGTH) return null;
  const re = new RegExp(`(?<![\\p{L}\\p{N}_])${escapeRe(t)}(?![\\p{L}\\p{N}_])`, 'giu');
  const skip = protectedRanges(md);
  for (const m of md.matchAll(re)) {
    const start = m.index!;
    const end = start + m[0].length;
    if (!skip.some(([a, b]) => start < b && end > a)) return { start, end };
  }
  return null;
}

/** Does `md` already link to the note called `title`? */
export function linksToTitle(md: string, title: string): boolean {
  const key = title.trim().toLocaleLowerCase('de');
  return extractWikiLinks(md).some((l) => l.title.toLocaleLowerCase('de') === key);
}

/**
 * Turns the first unlinked mention of `title` into a link. Written differently (case),
 * the text stays as it was: `[[Title|text]]`.
 */
export function linkFirstMention(md: string, title: string): string | null {
  const hit = findUnlinkedMention(md, title);
  if (!hit) return null;
  const text = md.slice(hit.start, hit.end);
  const t = title.trim();
  const link = text === t ? `[[${t}]]` : `[[${t}|${text}]]`;
  return md.slice(0, hit.start) + link + md.slice(hit.end);
}

/** A short line of context around a mention, for the list of unlinked mentions. */
export function mentionContext(md: string, hit: { start: number; end: number }, radius = 60): string {
  const lineStart = md.lastIndexOf('\n', hit.start - 1) + 1;
  let lineEnd = md.indexOf('\n', hit.end);
  if (lineEnd < 0) lineEnd = md.length;
  const from = Math.max(lineStart, hit.start - radius);
  const to = Math.min(lineEnd, hit.end + radius);
  return `${from > lineStart ? '…' : ''}${md.slice(from, to).trim()}${to < lineEnd ? '…' : ''}`;
}
