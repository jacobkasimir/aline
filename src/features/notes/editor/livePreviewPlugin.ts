/**
 * CodeMirror extension for the live preview: turns the items from `collectPreview` into
 * decorations (hidden markup, styled text, checkbox/bullet/rule/image widgets) and handles
 * clicks on rendered links, checkboxes and images.
 */
import { StateEffect, StateField, type Extension, type Range } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from '@codemirror/view';
import { syntaxTree } from '@codemirror/language';
import { toggleTaskDone } from './formatting';
import { collectPreview, revealedLines } from './livePreview';
import type { Resolve } from '../markdownRender';

export interface PreviewContext {
  /** Object URLs of the attachments embedded in the note. */
  urls: ReadonlyMap<string, string>;
  resolve: Resolve | null;
}

export interface PreviewHandlers {
  openWiki: (target: string) => void;
  openImage: (src: string, name: string) => void;
}

export const setPreviewContext = StateEffect.define<PreviewContext>();

export const previewContext = StateField.define<PreviewContext>({
  create: () => ({ urls: new Map(), resolve: null }),
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setPreviewContext)) return e.value;
    return value;
  },
});

/** Title used to resolve a `[[target]]` (last path segment, without `.md`). */
export const wikiTitle = (target: string) => target.split('/').pop()!.replace(/\.md$/i, '').trim();

class BulletWidget extends WidgetType {
  eq() { return true; }
  toDOM() {
    const s = document.createElement('span');
    s.className = 'cm-md-bullet';
    s.textContent = '•';
    s.setAttribute('aria-hidden', 'true');
    return s;
  }
}

class TaskWidget extends WidgetType {
  constructor(readonly checked: boolean) { super(); }
  eq(other: TaskWidget) { return other.checked === this.checked; }
  toDOM(view: EditorView) {
    const wrap = document.createElement('span');
    wrap.className = 'cm-md-task';
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.className = 'cm-md-task-box';
    box.checked = this.checked;
    box.tabIndex = -1;
    box.setAttribute('aria-label', 'Aufgabe abhaken');
    // Toggle the source instead of the box: the new state is drawn from the document.
    box.addEventListener('mousedown', (e) => e.preventDefault());
    box.addEventListener('click', (e) => {
      e.preventDefault();
      const pos = view.posAtDOM(wrap);
      const line = view.state.doc.lineAt(pos);
      const edit = toggleTaskDone(line.text, pos - line.from);
      view.dispatch({ changes: { from: line.from + edit.from, to: line.from + edit.to, insert: edit.insert }, userEvent: 'input.toggle' });
    });
    wrap.appendChild(box);
    return wrap;
  }
}

class HrWidget extends WidgetType {
  eq() { return true; }
  toDOM() {
    const s = document.createElement('span');
    s.className = 'cm-md-hr';
    s.setAttribute('role', 'separator');
    return s;
  }
}

class LabelWidget extends WidgetType {
  constructor(readonly text: string) { super(); }
  eq(other: LabelWidget) { return other.text === this.text; }
  toDOM() {
    const s = document.createElement('span');
    s.className = 'cm-md-callout-label';
    s.textContent = this.text;
    return s;
  }
}

class ImageWidget extends WidgetType {
  constructor(readonly name: string, readonly url: string | null, readonly width: number | undefined, readonly handlers: { current: PreviewHandlers }) { super(); }
  eq(other: ImageWidget) { return other.name === this.name && other.url === this.url && other.width === this.width; }
  toDOM(view: EditorView) {
    const wrap = document.createElement('span');
    wrap.className = 'cm-md-embed';
    if (this.url) {
      const img = document.createElement('img');
      img.src = this.url;
      img.alt = this.name;
      img.className = 'cm-md-image';
      if (this.width) img.style.width = `${this.width}px`;
      img.setAttribute('role', 'button');
      img.setAttribute('aria-label', `Bild ${this.name} vergrößern`);
      img.addEventListener('load', () => view.requestMeasure());
      img.addEventListener('mousedown', (e) => e.preventDefault());
      img.addEventListener('click', (e) => {
        e.preventDefault();
        this.handlers.current.openImage(img.src, this.name);
      });
      wrap.appendChild(img);
    } else {
      const ph = document.createElement('span');
      ph.className = 'md-image-missing';
      ph.setAttribute('role', 'img');
      ph.setAttribute('aria-label', `Bild „${this.name}“ ist auf diesem Gerät nicht vorhanden`);
      ph.textContent = `Bild „${this.name}“ nicht auf diesem Gerät`;
      wrap.appendChild(ph);
    }
    return wrap;
  }
  get estimatedHeight() { return this.url ? 200 : 32; }
}

const bullet = Decoration.replace({ widget: new BulletWidget() });
const hr = Decoration.replace({ widget: new HrWidget() });
const hidden = Decoration.replace({});
const revealedLine = Decoration.line({ class: 'cm-md-revealed' });

function build(view: EditorView, handlers: { current: PreviewHandlers }): DecorationSet {
  const { state } = view;
  const reveal = revealedLines(state, view.hasFocus);
  const ctx = state.field(previewContext);
  const out: Range<Decoration>[] = [];
  for (const n of reveal) out.push(revealedLine.range(state.doc.line(n).from));
  for (const it of collectPreview(state, reveal, view.visibleRanges)) {
    switch (it.type) {
      case 'line': out.push(Decoration.line({ class: it.cls }).range(it.at)); break;
      case 'hide': out.push(hidden.range(it.from, it.to)); break;
      case 'bullet': out.push(bullet.range(it.from, it.to)); break;
      case 'hr': out.push(hr.range(it.from, it.to)); break;
      case 'task': out.push(Decoration.replace({ widget: new TaskWidget(it.checked) }).range(it.from, it.to)); break;
      case 'label': out.push(Decoration.replace({ widget: new LabelWidget(it.text) }).range(it.from, it.to)); break;
      case 'image': {
        const widget = new ImageWidget(it.name, ctx.urls.get(it.name) ?? null, it.width, handlers);
        out.push(it.replace ? Decoration.replace({ widget }).range(it.from, it.to) : Decoration.widget({ widget, side: 1 }).range(it.to));
        break;
      }
      case 'mark': {
        if (it.from >= it.to) break;
        if (it.wiki !== undefined) {
          const target = it.wiki.split('#')[0]!.trim();
          // `[[#Heading]]` points into this note and always resolves.
          const hit = target ? ctx.resolve?.({ target, title: wikiTitle(target) }) : { type: 'note' as const, id: '' };
          const cls = `${it.cls}${!hit ? ' cm-md-unresolved' : hit.type === 'task' ? ' cm-md-wikilink-task' : ''}`;
          out.push(Decoration.mark({ class: cls, attributes: { 'data-wiki': it.wiki } }).range(it.from, it.to));
        } else if (it.href !== undefined) {
          out.push(Decoration.mark({ class: it.cls, attributes: { 'data-href': it.href } }).range(it.from, it.to));
        } else out.push(Decoration.mark({ class: it.cls }).range(it.from, it.to));
        break;
      }
    }
  }
  return Decoration.set(out, true);
}

const SAFE_URL = /^(https?:|mailto:)/i;

/** Live preview extension. `handlers` is a ref so React can swap callbacks without reconfiguring. */
export function livePreview(handlers: { current: PreviewHandlers }): Extension {
  const plugin = ViewPlugin.fromClass(class {
    decorations: DecorationSet;
    constructor(view: EditorView) { this.decorations = build(view, handlers); }
    update(u: ViewUpdate) {
      if (u.docChanged || u.viewportChanged || u.selectionSet || u.focusChanged || syntaxTree(u.state) !== syntaxTree(u.startState) || u.transactions.some((t) => t.effects.some((e) => e.is(setPreviewContext)))) {
        this.decorations = build(u.view, handlers);
      }
    }
  }, { decorations: (v) => v.decorations });

  const clicks = EditorView.domEventHandlers({
    mousedown(e, view) {
      if (e.button !== 0) return false;
      const el = (e.target as HTMLElement).closest?.('[data-wiki], [data-href]') as HTMLElement | null;
      if (!el) return false;
      const pos = view.posAtDOM(el);
      const rendered = !revealedLines(view.state, view.hasFocus).has(view.state.doc.lineAt(pos).number);
      // Rendered links open on click/tap; while their line is being edited only with ⌘/Ctrl.
      if (!rendered && !(e.metaKey || e.ctrlKey)) return false;
      e.preventDefault();
      if (el.dataset.wiki !== undefined) handlers.current.openWiki(el.dataset.wiki);
      else if (el.dataset.href && SAFE_URL.test(el.dataset.href)) window.open(el.dataset.href, '_blank', 'noopener,noreferrer');
      return true;
    },
  });

  return [previewContext, plugin, clicks];
}
