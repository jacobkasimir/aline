import { describe, expect, it } from 'vitest';
import { isTypingTarget, resolveShortcut, shortcutGroups } from './shortcuts';

const key = (k: string, mods: Partial<Record<'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey', boolean>> = {}) => ({ key: k, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...mods });
const idle = { pendingG: false };
const free = { typing: false, modal: false };

describe('resolveShortcut', () => {
  it('handles g-sequences', () => {
    const first = resolveShortcut(key('g'), idle, free);
    expect(first.command).toBeNull();
    expect(first.state.pendingG).toBe(true);
    expect(resolveShortcut(key('h'), first.state, free).command).toEqual({ type: 'go', path: '/' });
    expect(resolveShortcut(key('a'), first.state, free).command).toEqual({ type: 'go', path: '/tasks' });
    expect(resolveShortcut(key('g'), first.state, free).command).toEqual({ type: 'go', path: '/habits' });
    expect(resolveShortcut(key('s'), first.state, free).command).toEqual({ type: 'go', path: '/settings' });
    const unknown = resolveShortcut(key('x'), first.state, free);
    expect(unknown.command).toBeNull();
    expect(unknown.state.pendingG).toBe(false);
  });

  it('maps single keys', () => {
    expect(resolveShortcut(key('n'), idle, free).command).toEqual({ type: 'capture' });
    expect(resolveShortcut(key('/'), idle, free).command).toEqual({ type: 'search' });
    expect(resolveShortcut(key('?', { shiftKey: true }), idle, free).command).toEqual({ type: 'help' });
  });

  it('ignores single keys while typing or with a dialog open, but keeps ⌘K', () => {
    expect(resolveShortcut(key('n'), idle, { typing: true, modal: false }).command).toBeNull();
    expect(resolveShortcut(key('n'), idle, { typing: false, modal: true }).command).toBeNull();
    expect(resolveShortcut(key('k', { metaKey: true }), idle, { typing: true, modal: true }).command).toEqual({ type: 'search', toggle: true });
    expect(resolveShortcut(key('n', { ctrlKey: true }), idle, free).command).toBeNull();
  });
});

describe('isTypingTarget', () => {
  it('detects text fields, contenteditable and CodeMirror', () => {
    const input = document.createElement('input');
    expect(isTypingTarget(input)).toBe(true);
    const box = document.createElement('input');
    box.type = 'checkbox';
    expect(isTypingTarget(box)).toBe(false);
    expect(isTypingTarget(document.createElement('textarea'))).toBe(true);
    const cm = document.createElement('div');
    cm.className = 'cm-content';
    const line = document.createElement('div');
    cm.appendChild(line);
    document.body.appendChild(cm);
    expect(isTypingTarget(line)).toBe(true);
    expect(isTypingTarget(document.createElement('button'))).toBe(false);
    cm.remove();
  });
});

describe('shortcutGroups', () => {
  it('lists every go-target destination once', () => {
    const go = shortcutGroups('⌘').find((g) => g.title === 'Gehe zu')!;
    const labels = go.items.map((i) => i.label);
    expect(new Set(labels).size).toBe(labels.length);
    expect(labels).toContain('Heute');
  });
});
