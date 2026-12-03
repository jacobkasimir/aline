/**
 * Long press for touch and pen (450 ms, cancelled by movement, scrolling or lifting early).
 *
 * Fallbacks: the `contextmenu` event (right click, or the platform's own long press) and the
 * ContextMenu key / Shift+F10 trigger the same callback, so mouse and keyboard users reach it too.
 * The click that follows a fired long press is swallowed.
 */
import { useCallback, useEffect, useRef } from 'react';
import { haptic } from '../../app/haptics';
import { LONG_PRESS_MS, LONG_PRESS_TOLERANCE, movedBeyond } from './math';

export interface LongPressInfo {
  x: number;
  y: number;
  source: 'touch' | 'contextmenu' | 'keyboard';
}

export interface LongPressOptions {
  delay?: number;
  tolerance?: number;
  /** Also run on right click / contextmenu (default true). When false the native menu stays. */
  contextMenu?: boolean;
  /** Also run on the ContextMenu key and Shift+F10 (default true). */
  keyboard?: boolean;
  enabled?: boolean;
}

export interface LongPressHandlers {
  onPointerDown: (e: React.PointerEvent) => void;
  onPointerMove: (e: React.PointerEvent) => void;
  onPointerUp: (e: React.PointerEvent) => void;
  onPointerCancel: (e: React.PointerEvent) => void;
  onPointerLeave: (e: React.PointerEvent) => void;
  onContextMenu: (e: React.MouseEvent) => void;
  onClickCapture: (e: React.MouseEvent) => void;
  onKeyDown: (e: React.KeyboardEvent) => void;
}

export function useLongPress(cb: (info: LongPressInfo) => void, opts: LongPressOptions = {}): LongPressHandlers {
  const { delay = LONG_PRESS_MS, tolerance = LONG_PRESS_TOLERANCE, contextMenu = true, keyboard = true, enabled = true } = opts;
  const cbRef = useRef(cb);
  cbRef.current = cb;
  const timer = useRef<number | undefined>(undefined);
  const start = useRef<{ x: number; y: number; id: number } | null>(null);
  const fired = useRef(false);
  const touchSeen = useRef(false);

  const cancel = useCallback(() => {
    window.clearTimeout(timer.current);
    timer.current = undefined;
    start.current = null;
  }, []);
  useEffect(() => cancel, [cancel]);

  const onPointerDown = (e: React.PointerEvent) => {
    fired.current = false;
    touchSeen.current = e.pointerType !== 'mouse';
    if (!enabled || e.pointerType === 'mouse' || !e.isPrimary) return;
    start.current = { x: e.clientX, y: e.clientY, id: e.pointerId };
    const { clientX: x, clientY: y } = e;
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      timer.current = undefined;
      start.current = null;
      fired.current = true;
      haptic('light');
      cbRef.current({ x, y, source: 'touch' });
    }, delay);
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const s = start.current;
    if (s && s.id === e.pointerId && movedBeyond(s, { x: e.clientX, y: e.clientY }, tolerance)) cancel();
  };

  return {
    onPointerDown,
    onPointerMove,
    onPointerUp: cancel,
    onPointerCancel: cancel,
    onPointerLeave: cancel,
    onContextMenu: (e) => {
      if (!enabled) return;
      // The touch long press already ran: only suppress the native menu / callout.
      if (fired.current) {
        e.preventDefault();
        return;
      }
      if (!contextMenu) {
        if (touchSeen.current) e.preventDefault();
        return;
      }
      e.preventDefault();
      cancel();
      fired.current = touchSeen.current; // a following click on touch belongs to this gesture
      cbRef.current({ x: e.clientX, y: e.clientY, source: 'contextmenu' });
    },
    onClickCapture: (e) => {
      if (fired.current) {
        fired.current = false;
        e.preventDefault();
        e.stopPropagation();
      }
    },
    onKeyDown: (e) => {
      if (!enabled || !keyboard) return;
      if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
        e.preventDefault();
        const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
        cbRef.current({ x: r.left + r.width / 2, y: r.bottom, source: 'keyboard' });
      }
    },
  };
}
