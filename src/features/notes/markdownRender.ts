/**
 * Markdown → sanitised HTML in Obsidian flavour: GFM (tables, task lists, strikethrough),
 * single line breaks kept, `[[wiki links]]` (also `[[Note#Heading]]`, `[[#Heading]]`), `==highlight==`,
 * callouts (`> [!note] Title`, foldable with `[!note]-` / `[!note]+`), embedded notes (`![[Note]]`).
 * Headings get anchors (`h-…`, see noteStructure.ts) so links and the outline can jump to them.
 * Output is always passed through DOMPurify; links to other sites open in a new tab.
 */
import { Marked, type TokenizerAndRendererExtension, type Tokens } from 'marked';
import DOMPurify from 'dompurify';
import { attachmentBaseName, isImageFileName, type LinkTarget, type WikiLink } from '../../domain/markdown';
import { CALLOUT_LABEL } from './editor/callouts';
import { findHeading, slugger } from '../../domain/noteStructure';

export type Resolve = (link: Pick<WikiLink, 'target' | 'title'>) => LinkTarget | null;
/** Object URL of a locally stored attachment, or null when it is not on this device. */
export type AttachmentUrl = (name: string) => string | null;
/** The note an `![[Note]]` embed shows, or null when there is none. */
export type EmbedNote = (title: string) => { id: string; title: string; body: string } | null;

/** Embedded notes may embed notes again, but only this deep (and never themselves). */
const MAX_EMBED_DEPTH = 2;

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export function hrefFor(t: LinkTarget): string {
  return t.type === 'note' ? `/notes/${encodeURIComponent(t.id)}` : `/tasks?task=${encodeURIComponent(t.id)}`;
}

/** The part of a note under `heading`, up to the next heading of the same or a higher level. */
function section(body: string, heading: string): string | null {
  const h = findHeading(body, heading);
  if (!h) return null;
  const rest = body.slice(h.from);
  const next = new RegExp(`\\n#{1,${h.level}}[ \\t]`).exec(rest);
  return next ? rest.slice(0, next.index) : rest;
}

function makeMarked(resolve: Resolve, embedNote: EmbedNote | undefined, depth: number, seen: ReadonlySet<string>, attachmentUrl: AttachmentUrl) {
  // `![[bild.jpg]]` / `![[bild.jpg|300]]`: an image attachment. The src is filled in after sanitising.
  // `![[Note]]` / `![[Note#Heading]]`: the content of another note, rendered in a frame.
  const embed: TokenizerAndRendererExtension = {
    name: 'embed',
    level: 'inline',
    start: (src: string) => src.indexOf('![['),
    tokenizer(src: string) {
      const m = /^!\[\[([^\]\n|#]+)(?:#([^\]\n|]*))?(?:\|([^\]\n]*))?\]\]/.exec(src);
      if (!m) return undefined;
      if (isImageFileName(m[1]!)) {
        const w = Number.parseInt(m[3] ?? '', 10);
        return { type: 'embed', raw: m[0], name: attachmentBaseName(m[1]!), width: Number.isFinite(w) && w > 0 ? w : undefined };
      }
      // Inside running text a note embed is shown as a link; on its own line it is a block (noteEmbed).
      return { type: 'embed', raw: m[0], note: m[1]!.split('/').pop()!.replace(/\.md$/i, '').trim(), heading: m[2]?.trim(), inline: true };
    },
    renderer: (token: Tokens.Generic) => {
      if (token.name) return `<img data-attachment="${esc(String(token.name))}" alt="${esc(String(token.name))}"${token.width ? ` width="${Number(token.width)}"` : ''} loading="lazy">`;
      return noteEmbedHtml(token);
    },
  };
  const noteEmbed: TokenizerAndRendererExtension = {
    name: 'noteEmbed',
    level: 'block',
    start: (src: string) => src.match(/^!\[\[/m)?.index,
    tokenizer(src: string) {
      const m = /^!\[\[([^\]\n|#]+)(?:#([^\]\n|]*))?(?:\|[^\]\n]*)?\]\][ \t]*(?:\n|$)/.exec(src);
      if (!m || isImageFileName(m[1]!)) return undefined;
      return { type: 'noteEmbed', raw: m[0], note: m[1]!.split('/').pop()!.replace(/\.md$/i, '').trim(), heading: m[2]?.trim() };
    },
    renderer: (token: Tokens.Generic) => noteEmbedHtml(token),
  };
  function noteEmbedHtml(token: Tokens.Generic): string {
    const title = String(token.note);
    const heading = token.heading ? String(token.heading) : '';
    const label = esc(heading ? `${title} › ${heading}` : title);
    const n = embedNote?.(title);
    if (!n) return `<a href="#" class="wikilink unresolved" data-create="${esc(title)}" title="Notiz „${esc(title)}“ anlegen">${label}</a>`;
    const href = `/notes/${encodeURIComponent(n.id)}${heading ? `#${encodeURIComponent(heading)}` : ''}`;
    const head = `<a href="${href}" class="note-embed-title wikilink" data-internal="1">${label}</a>`;
    if (token.inline || depth >= MAX_EMBED_DEPTH || seen.has(n.id)) return head.replace('note-embed-title ', '');
    const part = heading ? section(n.body, heading) : n.body;
    const inner = part === null ? '<p class="muted">Abschnitt nicht gefunden.</p>' : renderInner(part, resolve, attachmentUrl, embedNote, depth + 1, new Set([...seen, n.id]));
    return `<div class="note-embed" role="group" aria-label="Eingebettet: ${esc(title)}">${head}<div class="note-embed-body">${inner}</div></div>`;
  }
  const wikilink: TokenizerAndRendererExtension = {
    name: 'wikilink',
    level: 'inline',
    start: (src: string) => src.indexOf('[['),
    tokenizer(src: string) {
      const m = /^\[\[([^\]\n|#]*)(?:#([^\]\n|]*))?(?:\|([^\]\n]*))?\]\]/.exec(src);
      if (!m || (!m[1]!.trim() && !m[2]?.trim())) return undefined;
      const target = m[1]!.trim();
      return { type: 'wikilink', raw: m[0], target, title: target.split('/').pop()!.replace(/\.md$/i, '').trim(), heading: m[2]?.trim(), alias: m[3]?.trim() };
    },
    renderer(token: Tokens.Generic) {
      const label = esc(token.alias || (token.heading ? (token.title ? `${token.title} › ${token.heading}` : token.heading) : token.title));
      // `[[#Heading]]`: a jump within this note.
      if (!token.target) return `<a href="#${encodeURIComponent(String(token.heading))}" class="wikilink" data-heading="${esc(String(token.heading))}">${label}</a>`;
      const hit = resolve({ target: token.target, title: token.title });
      if (!hit) return `<a href="#" class="wikilink unresolved" data-create="${esc(token.title)}" title="Notiz „${esc(token.title)}“ anlegen">${label}</a>`;
      const anchor = hit.type === 'note' && token.heading ? `#${encodeURIComponent(String(token.heading))}` : '';
      return `<a href="${hrefFor(hit)}${anchor}" class="wikilink${hit.type === 'task' ? ' wikilink-task' : ''}" data-internal="1">${label}</a>`;
    },
  };
  const highlight: TokenizerAndRendererExtension = {
    name: 'highlight',
    level: 'inline',
    start: (src: string) => src.indexOf('=='),
    tokenizer(src: string) {
      const m = /^==([^=\n]+)==/.exec(src);
      return m ? { type: 'highlight', raw: m[0], text: m[1] } : undefined;
    },
    renderer: (token: Tokens.Generic) => `<mark>${esc(String(token.text))}</mark>`,
  };
  return new Marked({ gfm: true, breaks: true }).use({ extensions: [noteEmbed, embed, wikilink, highlight] });
}

/** Renders the Markdown of a note or of an embedded part of one (not yet post-processed). */
function renderInner(md: string, resolve: Resolve, attachmentUrl: AttachmentUrl, embedNote: EmbedNote | undefined, depth: number, seen: ReadonlySet<string>): string {
  return makeMarked(resolve, embedNote, depth, seen, attachmentUrl).parse(md, { async: false }) as string;
}


/** Renders Markdown to safe HTML. Task checkboxes get `data-task` with their index in document order. */
export function renderMarkdown(md: string, resolve: Resolve, attachmentUrl: AttachmentUrl = () => null, embedNote?: EmbedNote, selfId?: string): string {
  const raw = renderInner(md, resolve, attachmentUrl, embedNote, 0, new Set(selfId ? [selfId] : []));
  const clean = DOMPurify.sanitize(raw, { ADD_ATTR: ['target', 'data-create', 'data-internal', 'data-task', 'data-attachment', 'data-heading', 'loading'], FORBID_TAGS: ['style', 'form'], FORBID_ATTR: ['style'] });
  const doc = new DOMParser().parseFromString(`<div>${clean}</div>`, 'text/html');
  const root = doc.body.firstElementChild!;
  // Anchors for this note's own headings (not those of embedded notes), in document order.
  const slug = slugger();
  root.querySelectorAll('h1, h2, h3, h4, h5, h6').forEach((h) => {
    if (h.closest('.note-embed')) return;
    h.id = slug(h.textContent ?? '');
  });
  // Checkboxes of embedded notes are shown, but only this note's own can be ticked.
  let task = 0;
  root.querySelectorAll('input[type="checkbox"]').forEach((el) => {
    if (el.closest('.note-embed')) {
      el.setAttribute('disabled', '');
      return;
    }
    const i = task++;
    el.removeAttribute('disabled');
    el.setAttribute('data-task', String(i));
    el.setAttribute('aria-label', 'Aufgabe abhaken');
  });
  root.querySelectorAll('img[data-attachment]').forEach((img) => {
    const name = img.getAttribute('data-attachment')!;
    // Only our own blob: URLs are set here (after DOMPurify, which would drop them).
    const url = attachmentUrl(name);
    img.removeAttribute('src');
    if (url && url.startsWith('blob:')) {
      img.setAttribute('src', url);
      img.setAttribute('tabindex', '0');
      img.setAttribute('role', 'button');
      img.setAttribute('aria-label', `Bild ${name} vergrößern`);
      img.classList.add('md-image');
    } else {
      const ph = doc.createElement('span');
      ph.className = 'md-image-missing';
      ph.setAttribute('role', 'img');
      ph.setAttribute('aria-label', `Bild „${name}“ ist auf diesem Gerät nicht vorhanden`);
      ph.textContent = `Bild „${name}“ nicht auf diesem Gerät`;
      img.replaceWith(ph);
    }
  });
  root.querySelectorAll('a[href]').forEach((a) => {
    if (a.getAttribute('data-internal') || a.getAttribute('data-create')) return;
    a.setAttribute('target', '_blank');
    a.setAttribute('rel', 'noopener noreferrer');
  });
  root.querySelectorAll('blockquote').forEach((q) => {
    const first = q.firstElementChild;
    if (!first) return;
    // Only the marker line counts: with single line breaks kept, the next line follows a <br>.
    let head = '';
    for (const n of first.childNodes) {
      if (n.nodeName === 'BR') break;
      head += n.textContent ?? '';
    }
    const m = head.split('\n')[0]!.match(/^\[!(\w+)\]([+-]?)[ \t]*(.*)$/);
    if (!m) return;
    const kind = m[1]!.toLowerCase();
    const fold = m[2];
    q.classList.add('callout', `callout-${kind}`);
    const title = doc.createElement(fold ? 'summary' : 'div');
    title.className = 'callout-title';
    title.textContent = m[3]?.trim() || CALLOUT_LABEL[kind] || kind;
    // Remove the marker line from the first paragraph.
    first.innerHTML = first.innerHTML.replace(/^\[!\w+\][+-]?[^\n<]*(<br>)?\n?/, '');
    if (!first.textContent?.trim() && !first.querySelector('*')) first.remove();
    if (!fold) {
      q.prepend(title);
      return;
    }
    // `[!note]-` starts collapsed, `[!note]+` open (Obsidian's foldable callouts).
    const details = doc.createElement('details');
    details.className = q.className;
    if (fold === '+') details.setAttribute('open', '');
    details.append(title, ...q.childNodes);
    q.replaceWith(details);
  });
  return root.innerHTML;
}
