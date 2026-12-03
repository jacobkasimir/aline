/**
 * Small motion helpers built on the Web Animations API. Everything is subtle (150–250 ms), skipped
 * under prefers-reduced-motion, and degrades to "no animation" where the API is missing (jsdom,
 * old browsers), so callers can always await the result.
 */
import { flushSync } from 'react-dom';

export const MOTION = { fast: 150, base: 200, slow: 250 } as const;
export const EASE_OUT = 'cubic-bezier(0.2, 0, 0, 1)';
/** Slight overshoot for spring-back. */
export const EASE_SPRING = 'cubic-bezier(0.2, 0.9, 0.3, 1.12)';

export function prefersReducedMotion(): boolean {
  try {
    return typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

function canAnimate(el: Element | null | undefined): el is HTMLElement {
  return !!el && typeof (el as HTMLElement).animate === 'function' && !prefersReducedMotion();
}

/** Collapses an element's height and fades it out (list item exit). Resolves when done. */
export async function animateCollapse(el: HTMLElement | null | undefined, duration: number = MOTION.base): Promise<void> {
  if (!canAnimate(el)) return;
  const h = el.getBoundingClientRect().height;
  const a = el.animate(
    [
      { height: `${h}px`, opacity: 1, overflow: 'hidden' },
      { height: '0px', opacity: 0, overflow: 'hidden', paddingTop: '0px', paddingBottom: '0px', borderBottomWidth: '0px' },
    ],
    { duration, easing: EASE_OUT, fill: 'forwards' },
  );
  try {
    await a.finished;
  } catch {
    /* cancelled: fine */
  }
}

/** Removes a `fill: forwards` collapse again (e.g. when the item did not disappear after all). */
export function resetAnimations(el: HTMLElement | null | undefined): void {
  if (!el || typeof el.getAnimations !== 'function') return;
  for (const a of el.getAnimations()) a.cancel();
}

/** New period content slides in from the side it came from: dir +1 = next (from the right). */
export function animateSlideIn(el: HTMLElement | null | undefined, dir: 1 | -1, distance = 28): void {
  if (!canAnimate(el)) return;
  el.animate(
    [
      { transform: `translateX(${dir * distance}px)`, opacity: 0.35 },
      { transform: 'translateX(0)', opacity: 1 },
    ],
    { duration: MOTION.base, easing: EASE_OUT },
  );
}

type DocWithVT = Document & { startViewTransition?: (cb: () => void) => { finished: Promise<void> } };

/**
 * Runs a React state update inside a View Transition where supported (cross-fade of the changed
 * region, default 250 ms). Without support or with reduced motion it just runs the update.
 */
export function withViewTransition(update: () => void): void {
  const doc = typeof document !== 'undefined' ? (document as DocWithVT) : undefined;
  if (!doc?.startViewTransition || prefersReducedMotion()) {
    update();
    return;
  }
  try {
    doc.startViewTransition(() => {
      flushSync(update);
    });
  } catch {
    update();
  }
}
