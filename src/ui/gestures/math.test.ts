import { describe, expect, it } from 'vitest';
import {
  armedAt, createThrottle, crossedThreshold, dragOffset, lockAxis, movedBeyond, periodSwipe, reachedTarget,
  releaseAction, rubberBand, sliderMax, snapToStep, stepsCrossed, swipeLimits,
} from './math';

describe('lockAxis', () => {
  it('stays pending inside the slop', () => {
    expect(lockAxis(0, 0)).toBe('pending');
    expect(lockAxis(9, -9)).toBe('pending');
  });
  it('locks horizontally only when x clearly dominates', () => {
    expect(lockAxis(12, 2)).toBe('x');
    expect(lockAxis(-30, 10)).toBe('x');
    expect(lockAxis(11, 10)).toBe('y'); // ambiguous → never hijack scrolling
    expect(lockAxis(10, 9)).toBe('y');
  });
  it('locks vertically for scroll gestures', () => {
    expect(lockAxis(2, 12)).toBe('y');
    expect(lockAxis(-5, -40)).toBe('y');
  });
});

describe('rubberBand', () => {
  it('is linear inside the limit and damped beyond', () => {
    expect(rubberBand(50, 100)).toBe(50);
    expect(rubberBand(200, 100)).toBeCloseTo(135);
    expect(rubberBand(-200, 100)).toBeCloseTo(-135);
  });
});

describe('row swipe', () => {
  const l = swipeLimits(375, { start: true, endReveal: 222, endFull: true });
  it('computes limits from the row width', () => {
    expect(l.startCommit).toBe(113);
    expect(l.endOpen).toBe(222);
    expect(l.endCommit).toBe(Math.max(222 + 64, Math.round(375 * 0.62)));
    expect(swipeLimits(375, { start: false, endReveal: 0, endFull: false })).toEqual({ startCommit: 0, endOpen: 0, endCommit: 0 });
  });
  it('resists directions without an action', () => {
    const none = swipeLimits(375, { start: false, endReveal: 0, endFull: false });
    expect(Math.abs(dragOffset(100, 0, none))).toBeLessThan(15);
    expect(Math.abs(dragOffset(-100, 0, none))).toBeLessThan(15);
  });
  it('continues from the open tray position', () => {
    expect(dragOffset(20, -222, l)).toBe(-202);
  });
  it('arms thresholds and ticks only when entering a state', () => {
    expect(armedAt(50, l)).toBe('none');
    expect(armedAt(120, l)).toBe('start');
    expect(armedAt(-230, l)).toBe('end-open');
    expect(armedAt(-300, l)).toBe('end-commit');
    expect(crossedThreshold('none', 'start')).toBe(true);
    expect(crossedThreshold('start', 'start')).toBe(false);
    expect(crossedThreshold('start', 'none')).toBe(false);
    expect(crossedThreshold('end-open', 'end-commit')).toBe(true);
  });
  it('decides the release action', () => {
    expect(releaseAction(120, 0, l)).toBe('commit-start');
    expect(releaseAction(60, 0.8, l)).toBe('commit-start'); // fling
    expect(releaseAction(40, 0.1, l)).toBe('close');
    expect(releaseAction(-120, 0, l)).toBe('open-end');
    expect(releaseAction(-60, -0.6, l)).toBe('open-end'); // fling opens the tray
    expect(releaseAction(-60, 0, l)).toBe('close');
    expect(releaseAction(-300, 0, l)).toBe('commit-end');
    expect(releaseAction(-200, -2, { ...l, endCommit: 0 })).toBe('open-end'); // destructive needs distance
    expect(releaseAction(-150, 0.5, l)).toBe('close'); // flinging back closes
  });
});

describe('periodSwipe', () => {
  it('needs distance or a fling, and a horizontal movement', () => {
    expect(periodSwipe(-80, 5, 300)).toBe(1);
    expect(periodSwipe(80, 5, 300)).toBe(-1);
    expect(periodSwipe(-30, 0, 400)).toBe(0);
    expect(periodSwipe(-30, 0, 40)).toBe(1); // fling
    expect(periodSwipe(-80, 90, 300)).toBe(0); // vertical wins
  });
});

describe('long press', () => {
  it('cancels after moving beyond the tolerance', () => {
    expect(movedBeyond({ x: 0, y: 0 }, { x: 6, y: 6 })).toBe(false);
    expect(movedBeyond({ x: 0, y: 0 }, { x: 8, y: 8 })).toBe(true);
  });
});

describe('slider math', () => {
  it('snaps without float noise', () => {
    expect(snapToStep(0.30000000000000004, 0.1)).toBe(0.3);
    expect(snapToStep(2.26, 0.25)).toBe(2.25);
    expect(snapToStep(17, 5, 0, 15)).toBe(15);
    expect(snapToStep(-3, 1)).toBe(0);
  });
  it('picks a sensible maximum', () => {
    expect(sliderMax(8, 1)).toBe(16);
    expect(sliderMax(2.5, 0.25)).toBe(5);
    expect(sliderMax(undefined, 1)).toBe(20);
    expect(sliderMax(8, 1, 30)).toBe(30);
    expect(sliderMax(3, 0.5, 7.2)).toBe(7.5);
  });
  it('counts step crossings and target arrival', () => {
    expect(stepsCrossed(1, 3, 1)).toBe(2);
    expect(stepsCrossed(1, 1.2, 1)).toBe(0);
    expect(reachedTarget(7, 8, 8)).toBe(true);
    expect(reachedTarget(8, 9, 8)).toBe(false);
    expect(reachedTarget(9, 7, 8)).toBe(false);
    expect(reachedTarget(0, 5, undefined)).toBe(false);
  });
  it('throttles haptic ticks', () => {
    const gate = createThrottle(40);
    expect(gate(0)).toBe(true);
    expect(gate(20)).toBe(false);
    expect(gate(45)).toBe(true);
  });
});
