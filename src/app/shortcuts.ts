import { useEffect, useRef } from 'react';

/**
 * Global keyboard shortcuts (desktop and tablets with a keyboard).
 *
 * - `g` followed by a letter jumps to a section (see GO_TARGETS)
 * - `n` quick capture, `/` or ⌘K / Ctrl+K search, `?` the shortcut overview, `[` collapses the sidebar
 *
 * Single-key shortcuts never fire while the user types (inputs, textareas, selects, contenteditable,
 * CodeMirror) or while a modal dialog is open. ⌘K / Ctrl+K works everywhere because it carries a modifier.
 */

export interface GoTarget { key: string; path: string; label: string }

export const GO_TARGETS: GoTarget[] = [
  { key: 'h', path: '/', label: 'Heute' },
  { key: 'a', path: '/tasks', label: 'Aufgaben' },
  { key: 't', path: '/tasks', label: 'Aufgaben' },
  { key: 'g', path: '/habits', label: 'Gewohnheiten' },
  { key: 'n', path: '/notes', label: 'Notizen' },
  { key: 'f', path: '/finance', label: 'Finanzen' },
  { key: 'e', path: '/insights', label: 'Einblicke' },
  { key: 'r', path: '/reminders', label: 'Erinnerungen' },
  { key: 's', path: '/settings', label: 'Einstellungen' },
];

export type ShortcutCommand =
  | { type: 'go'; path: string }
  | { type: 'capture' }
  | { type: 'search'; toggle?: boolean }
  | { type: 'help' }
  | { type: 'toggleSidebar' };

export interface ShortcutGroup { title: string; items: { keys: string[][]; label: string }[] }

export const isMac = (): boolean => typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/.test(navigator.platform || navigator.userAgent);
export const modKeyLabel = (): string => (isMac() ? '⌘' : 'Strg');

/** Everything the overview dialog lists. `keys` is a sequence of chords; each chord is a list of keys pressed together. */
export function shortcutGroups(mod = modKeyLabel()): ShortcutGroup[] {
  const seen = new Set<string>();
  const go = GO_TARGETS.filter((g) => (seen.has(g.path) ? false : (seen.add(g.path), true)));
  return [
    {
      title: 'Allgemein',
      items: [
        { keys: [['N']], label: 'Schnell erfassen' },
        { keys: [['/']], label: 'Suchen' },
        { keys: [[mod, 'K']], label: 'Suche und Befehle' },
        { keys: [['[']], label: 'Seitenleiste ein- oder ausklappen' },
        { keys: [['?']], label: 'Diese Übersicht' },
        { keys: [['Esc']], label: 'Dialog oder Menü schließen' },
      ],
    },
    {
      title: 'Gehe zu',
      items: go.map((g) => ({ keys: [['G'], [g.key.toUpperCase()]], label: g.label })),
    },
  ];
}

/** True when the key event comes from somewhere the user is typing text. */
export function isTypingTarget(target: EventTarget | null): boolean {
  if (!target || !(target as Element).closest) return false;
  const el = target as HTMLElement;
  if (el.isContentEditable) return true;
  const tag = el.tagName;
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') {
    const type = ((el as HTMLInputElement).type || 'text').toLowerCase();
    return !['checkbox', 'radio', 'button', 'submit', 'reset', 'range', 'color', 'file', 'image'].includes(type);
  }
  return !!el.closest('[contenteditable=""], [contenteditable="true"], .cm-editor, .cm-content, [role="textbox"], [role="combobox"]');
}

const modalOpen = () => typeof document !== 'undefined' && !!document.querySelector('[aria-modal="true"], .menu[role="menu"], .day-menu');

export interface ShortcutState { pendingG: boolean }

/**
 * Pure resolver: maps one keydown to a command, given whether `g` was just pressed.
 * Returns the command (or null) and the next pending state.
 */
export function resolveShortcut(
  e: Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'>,
  state: ShortcutState,
  ctx: { typing: boolean; modal: boolean },
): { command: ShortcutCommand | null; state: ShortcutState; consume: boolean } {
  const key = e.key;
  if ((e.metaKey || e.ctrlKey) && !e.altKey && key.toLowerCase() === 'k') return { command: { type: 'search', toggle: true }, state: { pendingG: false }, consume: true };
  if (e.metaKey || e.ctrlKey || e.altKey || ctx.typing || ctx.modal) return { command: null, state: { pendingG: false }, consume: false };
  if (state.pendingG) {
    const target = GO_TARGETS.find((g) => g.key === key.toLowerCase());
    return target ? { command: { type: 'go', path: target.path }, state: { pendingG: false }, consume: true } : { command: null, state: { pendingG: false }, consume: false };
  }
  switch (key) {
    case 'g': return { command: null, state: { pendingG: true }, consume: true };
    case 'n': return { command: { type: 'capture' }, state, consume: true };
    case '/': return { command: { type: 'search' }, state, consume: true };
    case '?': return { command: { type: 'help' }, state, consume: true };
    case '[': return { command: { type: 'toggleSidebar' }, state, consume: true };
    default: return { command: null, state, consume: false };
  }
}

/** Installs the global handler. `onCommand` may change between renders without re-binding. */
export function useGlobalShortcuts(onCommand: (c: ShortcutCommand) => void) {
  const cb = useRef(onCommand);
  cb.current = onCommand;
  useEffect(() => {
    let state: ShortcutState = { pendingG: false };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.repeat) return;
      const res = resolveShortcut(e, state, { typing: isTypingTarget(e.target), modal: modalOpen() });
      state = res.state;
      clearTimeout(timer);
      if (state.pendingG) timer = setTimeout(() => { state = { pendingG: false }; }, 1500);
      if (res.consume) e.preventDefault();
      if (res.command) cb.current(res.command);
    };
    window.addEventListener('keydown', onKey);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('keydown', onKey);
    };
  }, []);
}
