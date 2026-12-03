/**
 * Swipe left/right on a calendar or period view to go to the next/previous period. Touch and pen
 * only, axis-locked (vertical scrolling stays native), and always paired with visible prev/next
 * buttons that call `go()` so the same slide animation plays for button presses.
 *
 * The content follows the finger slightly while dragging, then the new period slides in from the
 * side it came from. Swipes starting on form fields, sliders or horizontally scrollable children
 * (and anything marked `data-no-swipe`) are ignored.
 */
import { useCallback, useRef } from 'react';
import { haptic } from '../../app/haptics';
import { lockAxis, periodSwipe, rubberBand } from './math';
import { animateSlideIn, EASE_SPRING, prefersReducedMotion } from './motion';
import '../motion.css';

/** Class for the swipe container: keeps vertical panning and pinch zoom native. */
export const PERIOD_SWIPE_CLASS = 'gx-period';

export interface PeriodSwipeOptions {
  onPrev: () => void;
  onNext: () => void;
  canPrev?: boolean;
  canNext?: boolean;
  enabled?: boolean;
}

function ignoredTarget(target: EventTarget | null, root: HTMLElement): boolean {
  let el = target instanceof Element ? target : null;
  while (el && el !== root) {
    if (el.matches('input, textarea, select, [contenteditable="true"], [data-no-swipe]')) return true;
    if (el instanceof HTMLElement && el.scrollWidth > el.clientWidth + 1) {
      const ox = getComputedStyle(el).overflowX;
      if (ox === 'auto' || ox === 'scroll') return true;
    }
    el = el.parentElement;
  }
  return false;
}

export function usePeriodSwipe<T extends HTMLElement = HTMLDivElement>(opts: PeriodSwipeOptions) {
  const ref = useRef<T | null>(null);
  const optsRef = useRef(opts);
  optsRef.current = opts;
  const g = useRef<{ id: number; x: number; y: number; t: number; axis: 'pending' | 'x' | 'y'; dx: number; armed: boolean } | null>(null);
  const suppressClick = useRef(false);

  const paint = (dx: number, animate: boolean) => {
    const el = ref.current;
    if (!el) return;
    el.style.transition = animate && !prefersReducedMotion() ? `transform 240ms ${EASE_SPRING}, opacity 240ms ease` : 'none';
    el.style.transform = dx ? `translate3d(${dx}px,0,0)` : '';
    el.style.opacity = dx ? String(Math.max(0.55, 1 - Math.abs(dx) / 500)) : '';
  };

  /** Change the period in direction `dir` (+1 next, -1 previous) with the slide animation. */
  const go = useCallback((dir: 1 | -1) => {
    const o = optsRef.current;
    if (dir === 1 ? o.canNext === false : o.canPrev === false) return;
    if (dir === 1) o.onNext();
    else o.onPrev();
    // React flushes the update of a discrete event synchronously; animate the new content.
    requestAnimationFrame(() => animateSlideIn(ref.current, dir));
  }, []);

  const onPointerDown = (e: React.PointerEvent) => {
    if (optsRef.current.enabled === false || e.pointerType === 'mouse' || !e.isPrimary || !ref.current) return;
    if (ignoredTarget(e.target, ref.current)) return;
    g.current = { id: e.pointerId, x: e.clientX, y: e.clientY, t: e.timeStamp, axis: 'pending', dx: 0, armed: false };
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
        /* synthetic pointer */
      }
    }
    const o = optsRef.current;
    const blocked = dx < 0 ? o.canNext === false : o.canPrev === false;
    s.dx = dx;
    const armed = !blocked && Math.abs(dx) >= 56;
    if (armed && !s.armed) haptic('selection');
    s.armed = armed;
    paint(blocked ? rubberBand(dx, 0, 0.15) : rubberBand(dx * 0.45, 48), false);
  };

  const finish = (e: React.PointerEvent, cancelled: boolean) => {
    const s = g.current;
    if (!s || s.id !== e.pointerId) return;
    g.current = null;
    if (s.axis !== 'x') return;
    suppressClick.current = true;
    window.setTimeout(() => { suppressClick.current = false; }, 350);
    const dir = cancelled ? 0 : periodSwipe(s.dx, e.clientY - s.y, e.timeStamp - s.t);
    const o = optsRef.current;
    if (dir === 0 || (dir === 1 ? o.canNext === false : o.canPrev === false)) {
      paint(0, true);
      return;
    }
    paint(0, false);
    go(dir);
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
  };

  return { ref, handlers, go };
}
