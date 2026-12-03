/**
 * Pure gesture math shared by the pointer hooks in this folder. No DOM access, so every
 * threshold, axis-lock and snapping rule is unit-tested in isolation (math.test.ts).
 */

/** Distance in px a pointer must travel before a gesture commits to an axis. */
export const AXIS_SLOP = 10;
/** Horizontal movement must beat vertical movement by this factor to count as a swipe. */
export const AXIS_BIAS = 1.2;

export type Axis = 'pending' | 'x' | 'y';

/**
 * Axis locking. Undecided while both deltas are inside the slop; horizontal only when it clearly
 * dominates; anything ambiguous is treated as vertical so page scrolling is never hijacked.
 */
export function lockAxis(dx: number, dy: number, slop = AXIS_SLOP, bias = AXIS_BIAS): Axis {
  const ax = Math.abs(dx);
  const ay = Math.abs(dy);
  if (ax < slop && ay < slop) return 'pending';
  if (ax >= slop && ax >= ay * bias) return 'x';
  if (ay >= slop || ay * bias > ax) return 'y';
  return 'pending';
}

/** Rubber band beyond `limit`: travel past it is damped by `factor`. */
export function rubberBand(x: number, limit: number, factor = 0.35): number {
  const ax = Math.abs(x);
  if (ax <= limit) return x;
  return Math.sign(x) * (limit + (ax - limit) * factor);
}

export const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

// ---------------------------------------------------------------------------------------------
// Row swipe actions
// ---------------------------------------------------------------------------------------------

export interface SwipeLimits {
  /** Distance for the full right swipe (start action). 0 = no start action. */
  startCommit: number;
  /** Width of the revealed action tray on a left swipe. 0 = no tray. */
  endOpen: number;
  /** Distance for the full left swipe (commits the tray's full-swipe action). 0 = none. */
  endCommit: number;
}

export function swipeLimits(width: number, opts: { start: boolean; endReveal: number; endFull: boolean }): SwipeLimits {
  const w = Math.max(width, 240);
  const startCommit = opts.start ? clamp(Math.round(w * 0.3), 72, 140) : 0;
  const endOpen = Math.max(0, opts.endReveal);
  const endCommit = opts.endFull ? Math.max(endOpen + 64, Math.round(w * 0.62)) : 0;
  return { startCommit, endOpen, endCommit };
}

/** Offset of the row's front layer for a drag of `dx` starting at `base` (the open offset, ≤ 0). */
export function dragOffset(dx: number, base: number, l: SwipeLimits): number {
  const raw = base + dx;
  if (raw > 0) {
    if (!l.startCommit) return rubberBand(raw, 0, 0.12);
    return rubberBand(raw, l.startCommit + 24);
  }
  if (raw < 0) {
    if (!l.endOpen && !l.endCommit) return rubberBand(raw, 0, 0.12);
    const limit = l.endCommit ? l.endCommit + 24 : l.endOpen;
    return rubberBand(raw, limit);
  }
  return 0;
}

export type Armed = 'none' | 'start' | 'end-open' | 'end-commit';

/** Which action would run if the finger lifted now (drives colours and the haptic tick). */
export function armedAt(offset: number, l: SwipeLimits): Armed {
  if (l.startCommit && offset >= l.startCommit) return 'start';
  if (l.endCommit && offset <= -l.endCommit) return 'end-commit';
  if (l.endOpen && offset <= -l.endOpen) return 'end-open';
  return 'none';
}

/** True when a drag step moves into a new armed state (haptic tick). Leaving an armed state is silent. */
export function crossedThreshold(prev: Armed, next: Armed): boolean {
  return prev !== next && next !== 'none';
}

export type SwipeRelease = 'commit-start' | 'commit-end' | 'open-end' | 'close';

/**
 * What happens on release. `velocity` is px/ms (negative = leftwards). A quick fling opens the
 * tray or completes a half-done right swipe, but a destructive full left swipe always requires the
 * distance so it never happens by accident.
 */
export function releaseAction(offset: number, velocity: number, l: SwipeLimits): SwipeRelease {
  if (l.startCommit && offset > 0) {
    if (offset >= l.startCommit) return 'commit-start';
    if (velocity > 0.6 && offset >= l.startCommit * 0.5) return 'commit-start';
    return 'close';
  }
  if (offset < 0) {
    if (l.endCommit && offset <= -l.endCommit) return 'commit-end';
    if (!l.endOpen) return 'close';
    if (velocity > 0.3) return 'close';
    if (offset <= -l.endOpen / 2 || (velocity < -0.4 && offset <= -24)) return 'open-end';
    return 'close';
  }
  return 'close';
}

// ---------------------------------------------------------------------------------------------
// Period swipes (calendar month/week, finance month/year, days)
// ---------------------------------------------------------------------------------------------

export interface PeriodSwipeOptions {
  /** Minimum horizontal distance in px. */
  distance?: number;
  /** Alternatively a fling: minimum px/ms with at least `minFling` px of travel. */
  velocity?: number;
  minFling?: number;
}

/**
 * Direction of a completed period swipe: +1 = next period (finger moved left), -1 = previous
 * (finger moved right), 0 = no change. Vertical-dominant movement never changes the period.
 */
export function periodSwipe(dx: number, dy: number, dtMs: number, o: PeriodSwipeOptions = {}): -1 | 0 | 1 {
  const distance = o.distance ?? 56;
  const velocity = o.velocity ?? 0.45;
  const minFling = o.minFling ?? 28;
  const ax = Math.abs(dx);
  if (ax < Math.abs(dy) * AXIS_BIAS) return 0;
  const fling = dtMs > 0 && ax / dtMs >= velocity && ax >= minFling;
  if (ax < distance && !fling) return 0;
  return dx < 0 ? 1 : -1;
}

// ---------------------------------------------------------------------------------------------
// Long press
// ---------------------------------------------------------------------------------------------

export const LONG_PRESS_MS = 450;
export const LONG_PRESS_TOLERANCE = 10;

export function movedBeyond(start: { x: number; y: number }, cur: { x: number; y: number }, tolerance = LONG_PRESS_TOLERANCE): boolean {
  return Math.hypot(cur.x - start.x, cur.y - start.y) > tolerance;
}

// ---------------------------------------------------------------------------------------------
// Sliders
// ---------------------------------------------------------------------------------------------

function decimals(step: number): number {
  const s = String(step);
  const i = s.indexOf('.');
  return i < 0 ? 0 : s.length - i - 1;
}

/** Snaps to the step grid starting at `min`, without floating point noise (0.1 + 0.2). */
export function snapToStep(v: number, step: number, min = 0, max = Number.POSITIVE_INFINITY): number {
  if (!(step > 0)) return clamp(v, min, max);
  const snapped = Math.round((v - min) / step) * step + min;
  return clamp(Number(snapped.toFixed(Math.max(decimals(step), decimals(min)))), min, max);
}

/**
 * Upper bound for a value slider: twice the target, otherwise 20 steps; always large enough
 * to show the current value, rounded up to the step grid.
 */
export function sliderMax(target: number | undefined, step: number, current = 0): number {
  const s = step > 0 ? step : 1;
  const base = target && target > 0 ? target * 2 : s * 20;
  const want = Math.max(base, current, s);
  return Number((Math.ceil(want / s - 1e-9) * s).toFixed(decimals(s)));
}

/** Number of step boundaries between two slider values (one haptic tick each, throttled). */
export function stepsCrossed(prev: number, next: number, step: number): number {
  if (!(step > 0)) return 0;
  return Math.abs(Math.round(next / step) - Math.round(prev / step));
}

/** True only when the value moves from below the target to at/above it. */
export function reachedTarget(prev: number, next: number, target: number | undefined): boolean {
  return !!target && target > 0 && prev < target - 1e-9 && next >= target - 1e-9;
}

/** Returns a gate that lets one call through per `ms` (for haptic ticks while dragging). */
export function createThrottle(ms: number): (now: number) => boolean {
  let last = Number.NEGATIVE_INFINITY;
  return (now: number) => {
    if (now - last < ms) return false;
    last = now;
    return true;
  };
}
