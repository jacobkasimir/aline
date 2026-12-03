/**
 * Touch-friendly value slider built on a native <input type="range"> (keyboard, screen reader and
 * pointer support come for free). Adds a large thumb, a live value bubble, a target marker,
 * throttled haptic ticks per step and a success haptic when the target is reached.
 *
 * The live value is local while dragging; `onCommit` runs on the native `change` event (release,
 * or each arrow-key step), so storage is not written on every pixel.
 */
import { useEffect, useRef, useState } from 'react';
import { haptic } from '../../app/haptics';
import { createThrottle, reachedTarget, snapToStep, stepsCrossed } from './math';
import '../motion.css';

export interface RangeSliderProps {
  id?: string;
  label: string;
  value: number;
  min?: number;
  max: number;
  step: number;
  target?: number;
  format: (v: number) => string;
  onCommit: (v: number) => void;
  disabled?: boolean;
}

export function RangeSlider({ id, label, value, min = 0, max, step, target, format, onCommit, disabled }: RangeSliderProps) {
  const [live, setLive] = useState(value);
  const [active, setActive] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const prev = useRef(value);
  const throttle = useRef(createThrottle(45));
  const commitRef = useRef(onCommit);
  commitRef.current = onCommit;

  // Value handed to onCommit that the saved `value` prop has not caught up with yet. Until it
  // arrives, the slider keeps its own value — otherwise fast key presses or drags would snap
  // back to the stale saved value between commits and steps would be lost.
  const pending = useRef<{ v: number; at: number } | null>(null);

  // Follow outside changes (stepper, number field, other device) while not dragging.
  useEffect(() => {
    if (active) return;
    const p = pending.current;
    if (p) {
      if (Math.abs(value - p.v) < 1e-9 || performance.now() - p.at > 2000) pending.current = null;
      else return;
    }
    setLive(value);
    prev.current = value;
  }, [value, active]);

  // React's onChange is the `input` event for ranges; the native `change` marks the end of a drag.
  useEffect(() => {
    const el = input.current;
    if (!el) return;
    const onChange = () => {
      setActive(false);
      const v = snapToStep(Number(el.value), step, min, max);
      pending.current = { v, at: performance.now() };
      commitRef.current(v);
    };
    el.addEventListener('change', onChange);
    return () => el.removeEventListener('change', onChange);
  }, [step, min, max]);

  const onInput = (raw: number) => {
    const next = snapToStep(raw, step, min, max);
    const before = prev.current;
    if (reachedTarget(before, next, target)) haptic('success');
    else if (stepsCrossed(before, next, step) > 0 && throttle.current(performance.now())) haptic('selection');
    prev.current = next;
    setLive(next);
  };

  const pct = max > min ? ((live - min) / (max - min)) * 100 : 0;
  const targetPct = target && max > min ? Math.min(100, ((target - min) / (max - min)) * 100) : null;
  const met = !!target && live >= target - 1e-9;

  return (
    <div className="gx-slider" data-active={active || undefined} data-met={met || undefined} style={{ ['--pct' as string]: `${pct}%` }}>
      <output className="gx-slider-bubble" htmlFor={id} aria-hidden style={{ left: `calc(${pct}% + ${(0.5 - pct / 100) * 30}px)` }}>{format(live)}</output>
      <div className="gx-slider-track-wrap">
        {targetPct !== null && <span className="gx-slider-target" style={{ left: `calc(${targetPct}% + ${(0.5 - targetPct / 100) * 30}px)` }} aria-hidden />}
        <input
          ref={input}
          id={id}
          type="range"
          className="gx-slider-input"
          min={min}
          max={max}
          step={step}
          value={live}
          disabled={disabled}
          aria-label={label}
          aria-valuetext={`${format(live)}${target ? ` von ${format(target)}` : ''}`}
          data-no-swipe
          onPointerDown={() => setActive(true)}
          onChange={(e) => onInput(Number(e.target.value))}
          onBlur={() => setActive(false)}
        />
      </div>
      <div className="gx-slider-scale xs muted" aria-hidden>
        <span>{format(min)}</span>
        {target ? <span>Ziel {format(target)}</span> : <span />}
        <span>{format(max)}</span>
      </div>
    </div>
  );
}
