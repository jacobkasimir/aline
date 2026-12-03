/**
 * List row with swipe actions and an optional long press. Purely an enhancement: every action
 * offered here must also be reachable from a visible button or menu in the row (the tray buttons
 * are only focusable while the tray is open, the start action has no button of its own).
 *
 *   <SwipeActions as="li" className="list-row" start={{ label, icon, onCommit }} end={[…]}>
 *     …row content…
 *   </SwipeActions>
 */
import { forwardRef, useImperativeHandle, useState, type ReactNode } from 'react';
import { useSwipe } from './useSwipe';
import { useLongPress, type LongPressInfo } from './useLongPress';
import '../motion.css';

export type SwipeTone = 'success' | 'accent' | 'neutral' | 'warning' | 'danger';

export interface SwipeStartAction {
  label: string;
  icon?: ReactNode;
  tone?: SwipeTone;
  onCommit: () => void;
}

export interface SwipeTrayAction {
  key: string;
  label: string;
  icon?: ReactNode;
  tone?: SwipeTone;
  onSelect: () => void;
  /** Runs on a full left swipe (at most one per row; typically the destructive one). */
  full?: boolean;
}

export interface SwipeActionsHandle {
  close: () => void;
  element: HTMLElement | null;
}

export const TRAY_BUTTON_W = 74;

interface Props {
  as?: 'li' | 'div';
  className?: string;
  start?: SwipeStartAction;
  end?: SwipeTrayAction[];
  onLongPress?: (info: LongPressInfo) => void;
  /** Plays the list-item enter animation once on mount. */
  enter?: boolean;
  enabled?: boolean;
  children: ReactNode;
  'data-testid'?: string;
}

export const SwipeActions = forwardRef<SwipeActionsHandle, Props>(function SwipeActions(
  { as = 'li', className = '', start, end, onLongPress, enter, enabled = true, children, ...rest },
  ref,
) {
  const full = end?.find((a) => a.full);
  const reveal = (end?.length ?? 0) * TRAY_BUTTON_W;
  const swipe = useSwipe({ onStart: start?.onCommit, endReveal: reveal, onEndFull: full?.onSelect, enabled });
  const lp = useLongPress((info) => onLongPress?.(info), { enabled: enabled && !!onLongPress });
  const [entering] = useState(!!enter);

  useImperativeHandle(ref, () => ({ close: swipe.close, element: swipe.root.current }), [swipe.close, swipe.root]);

  const Tag = as;
  return (
    <Tag
      ref={(el: HTMLElement | null) => { swipe.root.current = el; }}
      className={`swipe-host ${entering ? 'gx-enter' : ''} ${className}`}
      data-open={swipe.open || undefined}
      style={{ ['--swipe-reveal' as string]: `${reveal}px` }}
      data-testid={rest['data-testid']}
    >
      {start && (
        <div className="swipe-under swipe-under-start" data-tone={start.tone ?? 'success'} aria-hidden>
          {start.icon}
          <span>{start.label}</span>
        </div>
      )}
      {end && end.length > 0 && (
        <div className="swipe-tray" aria-hidden={!swipe.open} ref={(el) => { if (el) el.inert = !swipe.open; }}>
          {end.map((a) => (
            <button
              key={a.key}
              type="button"
              className="swipe-tray-btn"
              data-tone={a.tone ?? 'neutral'}
              data-full={a.full || undefined}
              tabIndex={swipe.open ? 0 : -1}
              onClick={() => { swipe.close(); a.onSelect(); }}
            >
              {a.icon}
              <span>{a.label}</span>
            </button>
          ))}
        </div>
      )}
      <div
        ref={swipe.front}
        className="swipe-front"
        onPointerDown={(e) => { swipe.handlers.onPointerDown(e); lp.onPointerDown(e); }}
        onPointerMove={(e) => { swipe.handlers.onPointerMove(e); lp.onPointerMove(e); }}
        onPointerUp={(e) => { swipe.handlers.onPointerUp(e); lp.onPointerUp(e); }}
        onPointerCancel={(e) => { swipe.handlers.onPointerCancel(e); lp.onPointerCancel(e); }}
        onPointerLeave={lp.onPointerLeave}
        onContextMenu={onLongPress ? lp.onContextMenu : undefined}
        onClickCapture={(e) => { swipe.handlers.onClickCapture(e); lp.onClickCapture(e); }}
        onKeyDown={(e) => { swipe.handlers.onKeyDown(e); if (onLongPress) lp.onKeyDown(e); }}
      >
        {children}
      </div>
    </Tag>
  );
});
