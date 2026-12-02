/**
 * Markdown → sanitised HTML in Obsidian flavour: GFM (tables, task lists, strikethrough),
 * single line breaks kept, `[[wiki links]]`, `==highlight==`, callouts (`> [!note] Title`).
 * Output is always passed through DOMPurify; links to other sites open in a new tab.
 */
import { Marked, type TokenizerAndRendererExtension, type Tokens } from 'marked';
import DOMPurify from 'dompurify';
import { attachmentBaseName, isImageFileName, type LinkTarget, type WikiLink } from '../../domain/markdown';

export type Resolve = (link: Pick<WikiLink, 'target' | 'title'>) => LinkTarget | null;
/** Object URL of a locally stored attachment, or null when it is not on this device. */
export type AttachmentUrl = (name: string) => string | null;

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export function hrefFor(t: LinkTarget): string {
  return t.type === 'note' ? `/notes/${encodeURIComponent(t.id)}` : `/tasks?task=${encodeURIComponent(t.id)}`;
}

function makeMarked(resolve: Resolve) {
  // `![[bild.jpg]]` / `![[bild.jpg|300]]`: an image attachment. The src is filled in after sanitising.
  const embed: TokenizerAndRendererExtension = {
    name: 'embed',
    level: 'inline',
    start: (src: string) => src.indexOf('![['),
    tokenizer(src: string) {
      const m = /^!\[\[([^\]\n|#]+)(?:\|([^\]\n]*))?\]\]/.exec(src);
      if (!m || !isImageFileName(m[1]!)) return undefined;
      const w = Number.parseInt(m[2] ?? '', 10);
      return { type: 'embed', raw: m[0], name: attachmentBaseName(m[1]!), width: Number.isFinite(w) && w > 0 ? w : undefined };
    },
    renderer: (token: Tokens.Generic) => `<img data-attachment="${esc(String(token.name))}" alt="${esc(String(token.name))}"${token.width ? ` width="${Number(token.width)}"` : ''} loading="lazy">`,
  };
  const wikilink: TokenizerAndRendererExtension = {
    name: 'wikilink',
    level: 'inline',
    start: (src: string) => src.indexOf('[['),
    tokenizer(src: string) {
      const m = /^\[\[([^\]\n|#]+)(?:#([^\]\n|]*))?(?:\|([^\]\n]*))?\]\]/.exec(src);
      if (!m) return undefined;
      const target = m[1]!.trim();
      return { type: 'wikilink', raw: m[0], target, title: target.split('/').pop()!.replace(/\.md$/i, '').trim(), heading: m[2]?.trim(), alias: m[3]?.trim() };
    },
    renderer(token: Tokens.Generic) {
      const label = esc(token.alias || (token.heading ? `${token.title} › ${token.heading}` : token.title));
      const hit = resolve({ target: token.target, title: token.title });
      if (!hit) return `<a href="#" class="wikilink unresolved" data-create="${esc(token.title)}" title="Notiz „${esc(token.title)}“ anlegen">${label}</a>`;
      return `<a href="${hrefFor(hit)}" class="wikilink${hit.type === 'task' ? ' wikilink-task' : ''}" data-internal="1">${label}</a>`;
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
  return new Marked({ gfm: true, breaks: true }).use({ extensions: [embed, wikilink, highlight] });
}

const CALLOUT_LABEL: Record<string, string> = { note: 'Notiz', info: 'Info', tip: 'Tipp', hint: 'Tipp', important: 'Wichtig', warning: 'Achtung', caution: 'Achtung', danger: 'Gefahr', question: 'Frage', todo: 'Zu erledigen', quote: 'Zitat', example: 'Beispiel', success: 'Erledigt', abstract: 'Zusammenfassung', summary: 'Zusammenfassung' };

/** Renders Markdown to safe HTML. Task checkboxes get `data-task` with their index in document order. */
export function renderMarkdown(md: string, resolve: Resolve, attachmentUrl: AttachmentUrl = () => null): string {
  const raw = makeMarked(resolve).parse(md, { async: false }) as string;
  const clean = DOMPurify.sanitize(raw, { ADD_ATTR: ['target', 'data-create', 'data-internal', 'data-task', 'data-attachment', 'loading'], FORBID_TAGS: ['style', 'form'], FORBID_ATTR: ['style'] });
  const doc = new DOMParser().parseFromString(`<div>${clean}</div>`, 'text/html');
  const root = doc.body.firstElementChild!;
  root.querySelectorAll('input[type="checkbox"]').forEach((el, i) => {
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
    const m = first?.textContent?.match(/^\[!(\w+)\][+-]?\s*([^\n]*)/);
    if (!first || !m) return;
    const kind = m[1]!.toLowerCase();
    q.classList.add('callout', `callout-${kind}`);
    const title = doc.createElement('div');
    title.className = 'callout-title';
    title.textContent = m[2]?.trim() || CALLOUT_LABEL[kind] || kind;
    // Remove the marker line from the first paragraph.
    first.innerHTML = first.innerHTML.replace(/^\[!\w+\][+-]?[^\n<]*(<br>)?\n?/, '');
    if (!first.textContent?.trim() && !first.querySelector('*')) first.remove();
    q.prepend(title);
  });
  return root.innerHTML;
}
