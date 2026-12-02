/**
 * Plain-text Markdown editor (the source is the note, as in Obsidian's source mode).
 * Typing `[[` opens a list of notes and tasks; Enter/Tab inserts the link, Esc closes.
 * Enter continues lists and checklists (Enter on an empty item ends the list).
 * Photos (camera, library, paste, drop) and sketches are stored as attachments and
 * embedded as `![[bild-xyz.jpg]]`.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Bold, Brush, Camera, CheckSquare, Code, Heading2, ImagePlus, Italic, Link2, List } from 'lucide-react';
import type { LinkCandidate } from './MarkdownView';
import { applyTextEdit, attachmentRefs, listEnter, toggleChecklist, type TextEdit } from '../../domain/markdown';
import { useToast } from '../../ui/Toast';
import { useAttachmentUrls } from './attachmentHooks';
import { importImageFile } from './imageProcessing';
import { SketchDialog } from './SketchDialog';

interface Props {
  value: string;
  onChange: (v: string) => void;
  candidates: LinkCandidate[];
  selfId: string;
  autoFocus?: boolean;
}

const norm = (s: string) => s.toLocaleLowerCase('de');

/** Pixel position of the caret inside a textarea (mirror-element technique). */
function caretXY(ta: HTMLTextAreaElement, pos: number): { left: number; top: number } {
  const div = document.createElement('div');
  const cs = getComputedStyle(ta);
  for (const p of ['boxSizing', 'width', 'fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'letterSpacing', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'borderTopWidth', 'borderLeftWidth', 'whiteSpace', 'wordWrap', 'tabSize'] as const) {
    (div.style as unknown as Record<string, string>)[p] = cs[p] as string;
  }
  div.style.position = 'absolute';
  div.style.visibility = 'hidden';
  div.style.whiteSpace = 'pre-wrap';
  div.style.overflowWrap = 'break-word';
  div.textContent = ta.value.slice(0, pos);
  const span = document.createElement('span');
  span.textContent = '​';
  div.appendChild(span);
  document.body.appendChild(div);
  const r = { left: span.offsetLeft, top: span.offsetTop + span.offsetHeight - ta.scrollTop };
  div.remove();
  return r;
}

export function MarkdownEditor({ value, onChange, candidates, selfId, autoFocus }: Props) {
  const ta = useRef<HTMLTextAreaElement>(null);
  const [ac, setAc] = useState<{ start: number; query: string; left: number; top: number } | null>(null);
  const [sel, setSel] = useState(0);
  const [busy, setBusy] = useState(0);
  const [sketchOpen, setSketchOpen] = useState(false);
  const cameraInput = useRef<HTMLInputElement>(null);
  const libraryInput = useRef<HTMLInputElement>(null);
  const toast = useToast();
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const valueRef = useRef(value);
  valueRef.current = value;

  /**
   * Applies an edit through the browser's editing command where possible, so it is part of
   * the native undo history (⌘Z); otherwise sets the value directly.
   */
  const applyEdit = (edit: TextEdit, native = true) => {
    const el = ta.current;
    if (!el) return;
    const expected = applyTextEdit(el.value, edit);
    let ok = false;
    if (native) {
      el.focus();
      el.setSelectionRange(edit.from, edit.to);
      try {
        ok = edit.insert ? document.execCommand('insertText', false, edit.insert) : edit.from === edit.to || document.execCommand('delete');
      } catch {
        ok = false;
      }
      ok = ok && el.value === expected;
    }
    if (!ok) onChangeRef.current(expected);
    el.setSelectionRange(edit.selStart, edit.selEnd);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(edit.selStart, edit.selEnd);
    });
  };

  // Android keyboards often send no usable keydown for Enter; the line break arrives as beforeinput.
  useEffect(() => {
    const el = ta.current;
    if (!el) return;
    const onBeforeInput = (e: InputEvent) => {
      if (e.inputType !== 'insertLineBreak' && e.inputType !== 'insertParagraph') return;
      const edit = listEnter(el.value, el.selectionStart, el.selectionEnd);
      if (!edit) return;
      e.preventDefault();
      applyEdit(edit, false);
    };
    el.addEventListener('beforeinput', onBeforeInput);
    return () => el.removeEventListener('beforeinput', onBeforeInput);
  }, []);

  /** Inserts `![[name]]` embeds on their own lines at the caret. */
  const insertEmbeds = (names: string[]) => {
    const el = ta.current;
    if (!names.length) return;
    if (!el) {
      // The editor was closed while the image was processed: append instead of losing it.
      onChangeRef.current(`${valueRef.current.replace(/\n*$/, '\n\n')}${names.map((n) => `![[${n}]]`).join('\n')}\n`);
      return;
    }
    const pos = el.selectionEnd;
    const v = el.value;
    const before = pos > 0 && v[pos - 1] !== '\n' ? '\n' : '';
    const after = v[pos] === '\n' ? '' : '\n';
    const insert = `${before}${names.map((n) => `![[${n}]]`).join('\n')}${after}`;
    const caret = pos + insert.length;
    applyEdit({ from: pos, to: pos, insert, selStart: caret, selEnd: caret });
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
        toast((e as Error).name === 'QuotaExceededError' ? 'Der Speicher ist voll – das Bild konnte nicht gespeichert werden.' : `Bild „${f.name || 'Foto'}“: ${(e as Error).message}`, { kind: 'error' });
      } finally {
        setBusy((n) => n - 1);
      }
    }
    insertEmbeds(names);
  };

  // Grow with content.
  useLayoutEffect(() => {
    const el = ta.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.max(el.scrollHeight, 320)}px`;
  }, [value]);

  const options = useMemo(() => {
    if (!ac) return [];
    const q = norm(ac.query.trim());
    const noteTitles = new Set(candidates.filter((c) => c.type === 'note').map((c) => norm(c.title)));
    const list = candidates
      .filter((c) => c.id !== selfId && (!q || norm(c.title).includes(q)))
      .sort((a, b) => Number(norm(b.title).startsWith(q)) - Number(norm(a.title).startsWith(q)) || (a.type === b.type ? a.title.localeCompare(b.title, 'de') : a.type === 'note' ? -1 : 1))
      .slice(0, 8)
      .map((c) => ({ ...c, insert: c.type === 'task' && noteTitles.has(norm(c.title)) ? `Aufgaben/${c.title}` : c.title }));
    const exact = candidates.some((c) => norm(c.title) === q);
    if (q && !exact) list.push({ type: 'note', id: '', title: ac.query.trim(), insert: ac.query.trim(), done: false });
    return list;
  }, [ac, candidates, selfId]);

  useEffect(() => setSel(0), [ac?.query]);

  const detect = (el: HTMLTextAreaElement) => {
    const pos = el.selectionStart;
    const before = el.value.slice(0, pos);
    const m = /\[\[([^\]\n|#]*)$/.exec(before);
    if (!m || el.selectionEnd !== pos) return setAc(null);
    const xy = caretXY(el, pos);
    setAc({ start: pos - m[1]!.length, query: m[1]!, left: Math.min(xy.left, el.clientWidth - 240), top: xy.top + 4 });
  };

  const insertLink = (text: string) => {
    const el = ta.current;
    if (!el || !ac) return;
    const after = el.value.slice(el.selectionStart);
    const closing = after.startsWith(']]') ? '' : ']]';
    const next = el.value.slice(0, ac.start) + text + closing + after;
    const caret = ac.start + text.length + 2;
    onChange(next);
    setAc(null);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(caret, caret);
    });
  };

  /** Wraps the selection (or inserts a line prefix) like a small formatting toolbar. */
  const format = (kind: 'bold' | 'italic' | 'heading' | 'list' | 'task' | 'link' | 'code') => {
    const el = ta.current;
    if (!el) return;
    const { selectionStart: a, selectionEnd: b, value: v } = el;
    const selected = v.slice(a, b);
    let next = v;
    let caretA = a;
    let caretB = b;
    const wrap = (l: string, r = l) => {
      next = v.slice(0, a) + l + selected + r + v.slice(b);
      caretA = a + l.length;
      caretB = b + l.length;
    };
    const prefix = (p: string) => {
      const lineStart = v.lastIndexOf('\n', a - 1) + 1;
      next = v.slice(0, lineStart) + p + v.slice(lineStart);
      caretA = a + p.length;
      caretB = b + p.length;
    };
    if (kind === 'bold') wrap('**');
    else if (kind === 'italic') wrap('*');
    else if (kind === 'code') wrap(selected.includes('\n') ? '```\n' : '`', selected.includes('\n') ? '\n```' : '`');
    else if (kind === 'heading') prefix('## ');
    else if (kind === 'list') prefix('- ');
    else if (kind === 'task') return applyEdit(toggleChecklist(v, a, b));
    else if (kind === 'link') wrap('[[', ']]');
    onChange(next);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(caretA, caretB);
      if (kind === 'link') detect(el);
    });
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    const mod = e.metaKey || e.ctrlKey;
    if (ac && options.length) {
      if (e.key === 'ArrowDown') return (e.preventDefault(), setSel((i) => (i + 1) % options.length));
      if (e.key === 'ArrowUp') return (e.preventDefault(), setSel((i) => (i - 1 + options.length) % options.length));
      if (e.key === 'Enter' || e.key === 'Tab') return (e.preventDefault(), insertLink(options[sel]!.insert));
      if (e.key === 'Escape') return (e.preventDefault(), e.stopPropagation(), setAc(null));
    }
    if (mod && e.key.toLowerCase() === 'b') return (e.preventDefault(), format('bold'));
    if (mod && e.key.toLowerCase() === 'i') return (e.preventDefault(), format('italic'));
    if (mod && e.key.toLowerCase() === 'l') return (e.preventDefault(), format('task'));
    if (e.key === 'Enter' && !e.shiftKey && !mod && !e.altKey && !e.nativeEvent.isComposing) {
      const el = e.currentTarget;
      const edit = listEnter(el.value, el.selectionStart, el.selectionEnd);
      if (edit) {
        e.preventDefault();
        applyEdit(edit);
      }
    }
  };

  const embedded = useMemo(() => [...new Set(attachmentRefs(value).map((r) => r.name))], [value]);
  const thumbs = useAttachmentUrls(embedded);

  const tools: { k: Parameters<typeof format>[0]; label: string; icon: React.ReactNode }[] = [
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
        {tools.map((t) => <button key={t.k} type="button" className="icon-btn icon-btn-sm" aria-label={t.label} title={t.label} onMouseDown={(e) => e.preventDefault()} onClick={() => format(t.k)}>{t.icon}</button>)}
        <span className="md-toolbar-sep" aria-hidden />
        <button type="button" className="icon-btn icon-btn-sm md-camera" aria-label="Foto aufnehmen" title="Foto aufnehmen" onMouseDown={(e) => e.preventDefault()} onClick={() => cameraInput.current?.click()}><Camera size={16} /></button>
        <button type="button" className="icon-btn icon-btn-sm" aria-label="Bild einfügen" title="Bild einfügen (auch per Einfügen oder Ziehen)" onMouseDown={(e) => e.preventDefault()} onClick={() => libraryInput.current?.click()}><ImagePlus size={16} /></button>
        <button type="button" className="icon-btn icon-btn-sm" aria-label="Skizze zeichnen" title="Skizze zeichnen" onMouseDown={(e) => e.preventDefault()} onClick={() => setSketchOpen(true)}><Brush size={16} /></button>
        {busy > 0 && <span className="md-busy" role="status">Bild wird verarbeitet …</span>}
        <input ref={cameraInput} type="file" accept="image/*" capture="environment" hidden tabIndex={-1} aria-hidden onChange={(e) => { void addImages([...(e.target.files ?? [])]); e.target.value = ''; }} />
        <input ref={libraryInput} type="file" accept="image/*" multiple hidden tabIndex={-1} aria-hidden onChange={(e) => { void addImages([...(e.target.files ?? [])]); e.target.value = ''; }} />
      </div>
      <div style={{ position: 'relative' }}>
        <label htmlFor="note-body" className="sr-only">Inhalt (Markdown)</label>
        <textarea
          id="note-body"
          ref={ta}
          className="md-source"
          value={value}
          spellCheck
          autoFocus={autoFocus}
          placeholder={'Schreibe in Markdown …\n\n# Überschrift · **fett** · - [ ] Aufgabe · [[Notiz oder Aufgabe]]'}
          aria-autocomplete="list"
          aria-expanded={!!ac && options.length > 0}
          aria-controls="wikilink-options"
          onChange={(e) => { onChange(e.target.value); detect(e.target); }}
          onKeyDown={onKeyDown}
          onClick={(e) => detect(e.currentTarget)}
          onKeyUp={(e) => { if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) detect(e.currentTarget); }}
          onBlur={() => window.setTimeout(() => setAc(null), 150)}
          onPaste={(e) => {
            const files = [...e.clipboardData.files].filter((f) => f.type.startsWith('image/'));
            if (!files.length) return;
            e.preventDefault();
            void addImages(files);
          }}
          onDragOver={(e) => { if ([...e.dataTransfer.items].some((i) => i.kind === 'file')) e.preventDefault(); }}
          onDrop={(e) => {
            const files = [...e.dataTransfer.files].filter((f) => f.type.startsWith('image/'));
            if (!files.length) return;
            e.preventDefault();
            void addImages(files);
          }}
        />
        {ac && options.length > 0 && (
          <ul id="wikilink-options" className="md-suggest" role="listbox" aria-label="Verlinken mit" style={{ left: Math.max(0, ac.left), top: ac.top }}>
            {options.map((o, i) => (
              <li key={`${o.type}:${o.id || 'new'}`} role="option" aria-selected={i === sel} className={i === sel ? 'active' : ''} onMouseDown={(e) => { e.preventDefault(); insertLink(o.insert); }} onMouseEnter={() => setSel(i)}>
                <span className="md-suggest-title">{o.title}</span>
                <span className="md-suggest-type">{!o.id ? 'Neue Notiz' : o.type === 'task' ? (o.done ? 'Aufgabe · erledigt' : 'Aufgabe') : 'Notiz'}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
      {embedded.length > 0 && (
        <ul className="md-attachments" aria-label="Bilder in dieser Notiz">
          {embedded.map((n) => (
            <li key={n}>{thumbs.get(n) ? <img src={thumbs.get(n)} alt={n} title={n} /> : <span className="md-image-missing" title={n}>{n}</span>}</li>
          ))}
        </ul>
      )}
      <SketchDialog open={sketchOpen} onClose={() => setSketchOpen(false)} onSaved={(name) => insertEmbeds([name])} />
    </div>
  );
}
