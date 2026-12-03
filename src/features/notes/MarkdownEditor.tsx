/**
 * Markdown editor with live preview (like Obsidian's "Live Preview"), built on CodeMirror 6.
 * The Markdown source stays the note; lines without the caret show their formatting with the
 * markup hidden, the caret's line shows the raw Markdown.
 *
 * Typing `[[` offers notes and tasks; Enter/Tab inserts the link, Esc closes.
 * Enter continues lists and checklists (Enter on an empty item ends the list).
 * Photos (camera, library, paste, drop) and sketches are stored as attachments and
 * embedded as `![[bild-xyz.jpg]]`.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Bold, Brush, Camera, CheckSquare, Code, Heading2, ImagePlus, Italic, Link2, List } from 'lucide-react';
import { EditorState, Annotation } from '@codemirror/state';
import { EditorView, keymap, placeholder } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { LanguageSupport } from '@codemirror/language';
import { acceptCompletion, autocompletion, startCompletion } from '@codemirror/autocomplete';
import type { LinkCandidate } from './MarkdownView';
import { attachmentRefs, listEnter, toggleChecklist, type TextEdit } from '../../domain/markdown';
import { openOrCreateByTitle } from '../../db/services/notes';
import { Dialog } from '../../ui/Dialog';
import { useToast } from '../../ui/Toast';
import { useAttachmentUrls } from './attachmentHooks';
import { importImageFile } from './imageProcessing';
import { hrefFor, type Resolve } from './markdownRender';
import { SketchDialog } from './SketchDialog';
import { noteMarkdown } from './editor/markdownLanguage';
import { livePreview, setPreviewContext, wikiTitle, type PreviewHandlers } from './editor/livePreviewPlugin';
import { toggleBulletList, toggleCode, toggleHeading, toggleTaskDone, toggleWrap } from './editor/formatting';
import { wikiCompletionSource } from './editor/wikiCompletion';
import { isStorageFull } from '../../app/saveErrors';

interface Props {
  value: string;
  onChange: (v: string) => void;
  candidates: LinkCandidate[];
  resolve: Resolve;
  selfId: string;
  folderId: string | null;
  autoFocus?: boolean;
}

type Format = 'bold' | 'italic' | 'heading' | 'list' | 'task' | 'link' | 'code';

/** Marks transactions that mirror an outside change of `value` (not reported back via onChange). */
const External = Annotation.define<boolean>();

function dispatchEdit(view: EditorView, e: TextEdit | null, userEvent = 'input'): boolean {
  if (!e) return false;
  view.dispatch({ changes: { from: e.from, to: e.to, insert: e.insert }, selection: { anchor: e.selStart, head: e.selEnd }, scrollIntoView: true, userEvent });
  return true;
}

function formatEdit(view: EditorView, kind: Format): TextEdit {
  const v = view.state.doc.toString();
  const { from: a, to: b } = view.state.selection.main;
  switch (kind) {
    case 'bold': return toggleWrap(v, a, b, '**');
    case 'italic': return toggleWrap(v, a, b, '*');
    case 'code': return toggleCode(v, a, b);
    case 'link': return toggleWrap(v, a, b, '[[', ']]');
    case 'heading': return toggleHeading(v, a, b);
    case 'list': return toggleBulletList(v, a, b);
    case 'task': return toggleChecklist(v, a, b);
  }
}

function format(view: EditorView, kind: Format) {
  dispatchEdit(view, formatEdit(view, kind));
  view.focus();
  if (kind === 'link' && view.state.selection.main.empty) startCompletion(view);
  return true;
}

export function MarkdownEditor({ value, onChange, candidates, resolve, selfId, folderId, autoFocus }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const [busy, setBusy] = useState(0);
  const [sketchOpen, setSketchOpen] = useState(false);
  const [zoom, setZoom] = useState<{ src: string; name: string } | null>(null);
  const cameraInput = useRef<HTMLInputElement>(null);
  const libraryInput = useRef<HTMLInputElement>(null);
  const toast = useToast();
  const navigate = useNavigate();

  // Latest props for the long-lived editor callbacks.
  const live = useRef({ value, onChange, candidates, resolve, selfId, folderId });
  live.current = { value, onChange, candidates, resolve, selfId, folderId };
  /** The last text reported via onChange (or mirrored from `value`). */
  const emitted = useRef(value);

  const handlers = useRef<PreviewHandlers>({ openWiki: () => undefined, openImage: () => undefined });
  handlers.current = {
    openWiki: (target) => {
      const hit = live.current.resolve({ target, title: wikiTitle(target) });
      if (hit) navigate(hrefFor(hit));
      else void openOrCreateByTitle(wikiTitle(target), live.current.folderId).then((n) => navigate(`/notes/${n.id}`));
    },
    openImage: (src, name) => setZoom({ src, name }),
  };

  const addImagesRef = useRef<(files: File[]) => Promise<void>>(async () => undefined);

  useEffect(() => {
    const imageFiles = (list: FileList | null | undefined) => [...(list ?? [])].filter((f) => f.type.startsWith('image/'));
    const view = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: emitted.current,
        extensions: [
          history(),
          EditorView.lineWrapping,
          new LanguageSupport(noteMarkdown),
          livePreview(handlers),
          autocompletion({ override: [wikiCompletionSource(() => live.current)], icons: false, closeOnBlur: true, interactionDelay: 0 }),
          keymap.of([
            { key: 'Tab', run: acceptCompletion },
            { key: 'Enter', run: (v) => { const { from, to } = v.state.selection.main; return dispatchEdit(v, listEnter(v.state.doc.toString(), from, to)); } },
            { key: 'Mod-Enter', run: (v) => dispatchEdit(v, toggleTaskDone(v.state.doc.toString(), v.state.selection.main.head)), preventDefault: true },
            { key: 'Mod-b', run: (v) => format(v, 'bold'), preventDefault: true },
            { key: 'Mod-i', run: (v) => format(v, 'italic'), preventDefault: true },
            { key: 'Mod-l', run: (v) => format(v, 'task'), preventDefault: true },
          ]),
          keymap.of([...defaultKeymap, ...historyKeymap]),
          placeholder('Schreib einfach los … # Überschrift · **fett** · - [ ] Aufgabe · [[Notiz oder Aufgabe]]'),
          EditorView.contentAttributes.of({ id: 'note-body', 'aria-label': 'Inhalt (Markdown)', spellcheck: 'true', autocorrect: 'on', autocapitalize: 'sentences' }),
          EditorView.updateListener.of((u) => {
            if (!u.docChanged || u.transactions.some((t) => t.annotation(External))) return;
            const text = u.state.doc.toString();
            emitted.current = text;
            live.current.onChange(text);
          }),
          EditorView.domEventHandlers({
            paste(e) {
              const files = imageFiles(e.clipboardData?.files);
              if (!files.length) return false;
              e.preventDefault();
              void addImagesRef.current(files);
              return true;
            },
            dragover(e) {
              if (![...(e.dataTransfer?.items ?? [])].some((i) => i.kind === 'file')) return false;
              e.preventDefault();
              return true;
            },
            drop(e, v) {
              const files = imageFiles(e.dataTransfer?.files);
              if (!files.length) return false;
              e.preventDefault();
              const pos = v.posAtCoords({ x: e.clientX, y: e.clientY });
              if (pos !== null) v.dispatch({ selection: { anchor: pos } });
              void addImagesRef.current(files);
              return true;
            },
          }),
        ],
      }),
    });
    viewRef.current = view;
    if (autoFocus) view.focus();
    return () => {
      viewRef.current = null;
      view.destroy();
    };
    // The editor is created once; later prop changes reach it through refs and effects.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Outside changes (other tab, "Erledigte nach unten", conflict resolution): apply the minimal diff.
  useEffect(() => {
    const view = viewRef.current;
    if (!view || value === emitted.current) return;
    emitted.current = value;
    const cur = view.state.doc.toString();
    if (cur === value) return;
    let start = 0;
    while (start < cur.length && start < value.length && cur[start] === value[start]) start++;
    let endA = cur.length;
    let endB = value.length;
    while (endA > start && endB > start && cur[endA - 1] === value[endB - 1]) {
      endA--;
      endB--;
    }
    view.dispatch({ changes: { from: start, to: endA, insert: value.slice(start, endB) }, annotations: External.of(true) });
  }, [value]);

  const embedded = useMemo(() => attachmentRefs(value).map((r) => r.name), [value]);
  const urls = useAttachmentUrls(embedded);
  useEffect(() => {
    viewRef.current?.dispatch({ effects: setPreviewContext.of({ urls, resolve }) });
  }, [urls, resolve]);

  /** Inserts `![[name]]` embeds on their own lines at the caret. */
  const insertEmbeds = (names: string[]) => {
    if (!names.length) return;
    const view = viewRef.current;
    if (!view) {
      // The editor was closed while the image was processed: append instead of losing it.
      live.current.onChange(`${live.current.value.replace(/\n*$/, '\n\n')}${names.map((n) => `![[${n}]]`).join('\n')}\n`);
      return;
    }
    const pos = view.state.selection.main.head;
    const doc = view.state.doc;
    const before = pos > 0 && doc.sliceString(pos - 1, pos) !== '\n' ? '\n' : '';
    const after = doc.sliceString(pos, pos + 1) === '\n' ? '' : '\n';
    const insert = `${before}${names.map((n) => `![[${n}]]`).join('\n')}${after}`;
    dispatchEdit(view, { from: pos, to: pos, insert, selStart: pos + insert.length, selEnd: pos + insert.length });
  };

  const addImages = async (files: File[]) => {
    const images = files.filter((f) => f.type.startsWith('image/'));
    if (!images.length) return;
    setBusy((n) => n + images.length);
    const names: string[] = [];
    for (const f of images) {
      try {
        names.push((await importImageFile(f)).id);
      } catch (e) {
        toast(isStorageFull(e) ? 'Der Speicher ist voll – das Bild konnte nicht gespeichert werden.' : `Bild „${f.name || 'Foto'}“: ${(e as Error).message}`, { kind: 'error' });
      } finally {
        setBusy((n) => n - 1);
      }
    }
    insertEmbeds(names);
  };
  addImagesRef.current = addImages;

  const tools: { k: Format; label: string; icon: React.ReactNode }[] = [
    { k: 'heading', label: 'Überschrift', icon: <Heading2 size={16} /> },
    { k: 'bold', label: 'Fett (⌘B)', icon: <Bold size={16} /> },
    { k: 'italic', label: 'Kursiv (⌘I)', icon: <Italic size={16} /> },
    { k: 'list', label: 'Aufzählung', icon: <List size={16} /> },
    { k: 'task', label: 'Checkliste (⌘L)', icon: <CheckSquare size={16} /> },
    { k: 'link', label: 'Link zu Notiz oder Aufgabe ([[ ]])', icon: <Link2 size={16} /> },
    { k: 'code', label: 'Code', icon: <Code size={16} /> },
  ];

  return (
    <div className="md-editor">
      <div className="md-toolbar" role="toolbar" aria-label="Formatierung">
        {tools.map((t) => <button key={t.k} type="button" className="icon-btn icon-btn-sm" aria-label={t.label} title={t.label} onMouseDown={(e) => e.preventDefault()} onClick={() => viewRef.current && format(viewRef.current, t.k)}>{t.icon}</button>)}
        <span className="md-toolbar-sep" aria-hidden />
        <button type="button" className="icon-btn icon-btn-sm md-camera" aria-label="Foto aufnehmen" title="Foto aufnehmen" onMouseDown={(e) => e.preventDefault()} onClick={() => cameraInput.current?.click()}><Camera size={16} /></button>
        <button type="button" className="icon-btn icon-btn-sm" aria-label="Bild einfügen" title="Bild einfügen (auch per Einfügen oder Ziehen)" onMouseDown={(e) => e.preventDefault()} onClick={() => libraryInput.current?.click()}><ImagePlus size={16} /></button>
        <button type="button" className="icon-btn icon-btn-sm" aria-label="Skizze zeichnen" title="Skizze zeichnen" onMouseDown={(e) => e.preventDefault()} onClick={() => setSketchOpen(true)}><Brush size={16} /></button>
        {busy > 0 && <span className="md-busy" role="status">Bild wird verarbeitet …</span>}
        <input ref={cameraInput} type="file" accept="image/*" capture="environment" hidden tabIndex={-1} aria-hidden onChange={(e) => { void addImages([...(e.target.files ?? [])]); e.target.value = ''; }} />
        <input ref={libraryInput} type="file" accept="image/*" multiple hidden tabIndex={-1} aria-hidden onChange={(e) => { void addImages([...(e.target.files ?? [])]); e.target.value = ''; }} />
      </div>
      <div ref={host} className="md-cm" />
      <SketchDialog open={sketchOpen} onClose={() => setSketchOpen(false)} onSaved={(name) => insertEmbeds([name])} />
      {zoom && (
        <Dialog open onClose={() => setZoom(null)} title={zoom.name} size="wide" className="note-image-dialog">
          <img src={zoom.src} alt={zoom.name} className="note-image-full" />
        </Dialog>
      )}
    </div>
  );
}
