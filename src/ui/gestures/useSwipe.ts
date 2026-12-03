/**
 * Horizontal swipe on a row (touch and pen only; the mouse never starts a swipe).
 *
 *   swipe right past the threshold      → start action commits (e.g. "Erledigen")
 *   swipe left                           → reveals the action tray; release snaps it open
 *   swipe left all the way (endFull)     → commits the tray's full-swipe action
 *
 * Axis locking (see math.ts) leaves vertical scrolling to the browser; the front layer uses
 * `touch-action: pan-y pinch-zoom`. The front layer follows the finger without re-rendering,
 * springs back with a slight overshoot, and a haptic tick marks every threshold crossing.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { haptic } from '../../app/haptics';
import { armedAt, crossedThreshold, dragOffset, lockAxis, releaseAction, swipeLimits, type Armed, type SwipeLimits, type SwipeRelease } from './math';
import { EASE_OUT, EASE_SPRING, MOTION, prefersReducedMotion } from './motion';

export interface UseSwipeOptions {
  /** Full right swipe. */
  onStart?: () => void;
  /** Width of the tray revealed by a left swipe (0 = none). */
  endReveal?: number;
  /** Full left swipe. */
  onEndFull?: () => void;
  enabled?: boolean;
}

interface Gesture {
  id: number;
  x: number;
  y: number;
  base: number;
  axis: 'pending' | 'x' | 'y';
  offset: number;
  armed: Armed;
  limits: SwipeLimits;
  lastX: number;
  lastT: number;
  v: number;
}

export function useSwipe(opts: UseSwipeOptions) {
  const { endReveal = 0, enabled = true } = opts;
  const root = useRef<HTMLElement | null>(null);
  const front = useRef<HTMLDivElement | null>(null);
  const g = useRef<Gesture | null>(null);
  const suppressClick = useRef(false);
  const [open, setOpen] = useState(false);
  const openRef = useRef(false);
  const optsRef = useRef(opts);
  optsRef.current = opts;

  const paint = useCallback((x: number, mode: 'none' | 'out' | 'spring') => {
    const el = front.current;
    const host = root.current;
    if (!el) return;
    const reduce = prefersReducedMotion();
    el.style.transition = mode === 'none' || reduce ? 'none' : `transform ${mode === 'spring' ? 260 : MOTION.base}ms ${mode === 'spring' ? EASE_SPRING : EASE_OUT}`;
    el.style.transform = x ? `translate3d(${x}px,0,0)` : '';
    if (host) {
      host.style.setProperty('--swipe-x', `${x}px`);
      host.dataset.swipe = x > 0 ? 'start' : x < 0 ? 'end' : '';
      if (!x) delete host.dataset.swipe;
    }
  }, []);

  const setArmed = (a: Armed) => {
    const host = root.current;
    if (!host) return;
    if (a === 'none') delete host.dataset.armed;
    else host.dataset.armed = a;
  };

  const setOpenState = useCallback((v: boolean) => {
    openRef.current = v;
    setOpen(v);
  }, []);

  const close = useCallback(() => {
    paint(0, 'spring');
    setOpenState(false);
    const host = root.current;
    if (host) delete host.dataset.armed;
  }, [paint, setOpenState]);

  // Tap anywhere else (or scroll) closes an open tray.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) close();
    };
    document.addEventListener('pointerdown', onDown, true);
    return () => document.removeEventListener('pointerdown', onDown, true);
  }, [open, close]);

  const settle = (r: SwipeRelease, gs: Gesture) => {
    const host = root.current;
    const width = host?.offsetWidth ?? 320;
    const o = optsRef.current;
    if (r === 'commit-start') {
      haptic('success');
      paint(0, 'spring');
      setArmed('none');
      setOpenState(false);
      o.onStart?.();
      return;
    }
    if (r === 'commit-end') {
      haptic('warning');
      paint(-width, 'out');
      setOpenState(false);
      window.setTimeout(() => {
        o.onEndFull?.();
        // If the row is still there (nothing removed it), bring it back.
        window.setTimeout(() => {
          if (root.current?.isConnected) {
            paint(0, 'none');
            setArmed('none');
          }
        }, 700);
      }, prefersReducedMotion() ? 0 : MOTION.base);
      return;
    }
    if (r === 'open-end') {
      if (!openRef.current) haptic('selection');
      paint(-gs.limits.endOpen, 'spring');
      setArmed('end-open');
      setOpenState(true);
      return;
    }
    close();
  };

  const onPointerDown = (e: React.PointerEvent) => {
    if (!enabled || e.pointerType === 'mouse' || !e.isPrimary) return;
    const width = root.current?.offsetWidth ?? 320;
    const limits = swipeLimits(width, { start: !!optsRef.current.onStart, endReveal, endFull: !!optsRef.current.onEndFull });
    const base = openRef.current ? -limits.endOpen : 0;
    g.current = { id: e.pointerId, x: e.clientX, y: e.clientY, base, axis: 'pending', offset: base, armed: openRef.current ? 'end-open' : 'none', limits, lastX: e.clientX, lastT: e.timeStamp, v: 0 };
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const s = g.current;
    if (!s || s.id !== e.pointerId || s.axis === 'y') return;
    const dx = e.clientX - s.x;
    const dy = e.clientY - s.y;
    if (s.axis === 'pending') {
      s.axis = lockAxis(dx, dy);
      if (s.axis !== 'x') return;
      try {
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      } catch {
        /* synthetic or already released pointer */
      }
    }
    const dt = e.timeStamp - s.lastT;
    if (dt > 0) s.v = 0.8 * ((e.clientX - s.lastX) / dt) + 0.2 * s.v;
    s.lastX = e.clientX;
    s.lastT = e.timeStamp;
    s.offset = dragOffset(dx, s.base, s.limits);
    const armed = armedAt(s.offset, s.limits);
    if (crossedThreshold(s.armed, armed)) haptic('selection');
    if (armed !== s.armed) setArmed(armed);
    s.armed = armed;
    paint(s.offset, 'none');
  };

  const finish = (e: React.PointerEvent, cancelled: boolean) => {
    const s = g.current;
    if (!s || s.id !== e.pointerId) return;
    g.current = null;
    if (s.axis !== 'x') {
      // A plain tap on an open row closes it instead of activating the row.
      if (s.axis === 'pending' && openRef.current && !cancelled) {
        suppressClick.current = true;
        window.setTimeout(() => { suppressClick.current = false; }, 350);
        close();
      }
      return;
    }
    suppressClick.current = true;
    window.setTimeout(() => { suppressClick.current = false; }, 350);
    if (cancelled) {
      close();
      return;
    }
    settle(releaseAction(s.offset, s.v, s.limits), s);
  };

  const handlers = {
    onPointerDown,
    onPointerMove,
    onPointerUp: (e: React.PointerEvent) => finish(e, false),
    onPointerCancel: (e: React.PointerEvent) => finish(e, true),
    onClickCapture: (e: React.MouseEvent) => {
      if (suppressClick.current) {
        e.preventDefault();
        e.stopPropagation();
      }
    },
    onKeyDown: (e: React.KeyboardEvent) => {
      if (e.key === 'Escape' && openRef.current) {
        e.stopPropagation();
        close();
      }
    },
  };

  return { root, front, handlers, open, close };
}
