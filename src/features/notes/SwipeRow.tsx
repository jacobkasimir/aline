/**
 * List row with touch swipe actions (Apple-Notes style): swipe left for the "end" action
 * (Löschen), swipe right for the "start" action (Anheften). Only touch and pen start a swipe;
 * mouse and keyboard users get the same actions from the row's menu.
 */
import { useRef, type ReactNode } from 'react';

const THRESHOLD = 88;
const DECIDE = 10;

interface Action {
  label: string;
  icon: ReactNode;
  run: () => void;
  tone?: 'danger' | 'accent';
}

export function SwipeRow({ start, end, children, className = '', color }: { start?: Action; end?: Action; children: ReactNode; className?: string; color?: string }) {
  const content = useRef<HTMLDivElement>(null);
  const row = useRef<HTMLLIElement>(null);
  const g = useRef<{ id: number; x: number; y: number; dx: number; state: 'pending' | 'swipe' | 'scroll' } | null>(null);
  const suppressClick = useRef(false);

  const setX = (dx: number, animate: boolean) => {
    const el = content.current;
    if (!el) return;
    el.style.transition = animate ? 'transform 180ms var(--ease)' : 'none';
    el.style.transform = dx ? `translateX(${dx}px)` : '';
    row.current?.setAttribute('data-swipe', dx > 0 ? 'start' : dx < 0 ? 'end' : '');
    row.current?.toggleAttribute('data-armed', Math.abs(dx) >= THRESHOLD);
  };

  const onPointerDown = (e: React.PointerEvent) => {
    if (e.pointerType === 'mouse' || !e.isPrimary) return;
    g.current = { id: e.pointerId, x: e.clientX, y: e.clientY, dx: 0, state: 'pending' };
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const s = g.current;
    if (!s || s.id !== e.pointerId || s.state === 'scroll') return;
    const dx = e.clientX - s.x;
    const dy = e.clientY - s.y;
    if (s.state === 'pending') {
      if (Math.abs(dy) > DECIDE && Math.abs(dy) > Math.abs(dx)) {
        s.state = 'scroll';
        return;
      }
      if (Math.abs(dx) < DECIDE || Math.abs(dx) < Math.abs(dy) * 1.2) return;
      s.state = 'swipe';
      try {
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      } catch {
        /* not capturable (synthetic or already released pointer): moves still arrive while over the row */
      }
    }
    let x = dx;
    if ((x > 0 && !start) || (x < 0 && !end)) x = 0;
    // Rubber band beyond the threshold.
    if (Math.abs(x) > THRESHOLD) x = Math.sign(x) * (THRESHOLD + (Math.abs(x) - THRESHOLD) * 0.35);
    s.dx = x;
    setX(x, false);
  };

  const finish = (e: React.PointerEvent, cancelled: boolean) => {
    const s = g.current;
    if (!s || s.id !== e.pointerId) return;
    g.current = null;
    if (s.state !== 'swipe') return;
    suppressClick.current = true;
    window.setTimeout(() => { suppressClick.current = false; }, 400);
    setX(0, true);
    if (cancelled) return;
    if (s.dx >= THRESHOLD) start?.run();
    else if (s.dx <= -THRESHOLD) end?.run();
  };

  return (
    <li ref={row} className={`swipe-row ${className}`} data-color={color}>
      {start && <div className="swipe-bg swipe-bg-start" data-tone={start.tone ?? 'accent'} aria-hidden>{start.icon}<span>{start.label}</span></div>}
      {end && <div className="swipe-bg swipe-bg-end" data-tone={end.tone ?? 'danger'} aria-hidden><span>{end.label}</span>{end.icon}</div>}
      <div
        ref={content}
        className="swipe-content"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={(e) => finish(e, false)}
        onPointerCancel={(e) => finish(e, true)}
        onClickCapture={(e) => {
          if (suppressClick.current) {
            e.preventDefault();
            e.stopPropagation();
          }
        }}
      >
        {children}
      </div>
    </li>
  );
}
